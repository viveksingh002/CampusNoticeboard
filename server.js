import express from 'express';
import nodemailer from 'nodemailer';
import { MongoClient } from 'mongodb';
import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Local development reads the .env file. On Vercel the variables come from the project settings.
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch {
  /* no .env file */
}

const PORT = process.env.PORT || 3000;
const ON_VERCEL = Boolean(process.env.VERCEL);

/* ------------------------------ database ------------------------------ */

let dbPromise = null;
let db = null;

// One connection is shared by every request handled by this server instance.
function connectDb() {
  if (!dbPromise) {
    dbPromise = openDb().catch((err) => {
      dbPromise = null; // try again on the next request
      throw err;
    });
  }
  return dbPromise;
}

async function openDb() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set. Add it to .env or to the Vercel project settings.');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    db = client.db();
    await db.collection('users').createIndex({ email: 1 }, { unique: true });
    await db.collection('claims').createIndex({ item_id: 1, user_id: 1 }, { unique: true });
    await db.collection('items').createIndex({ created_at: -1 });
    await db.collection('messages').createIndex({ item_id: 1 });
    if (process.env.SEED_DEMO === 'true') await seed();
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }
}

const users = () => db.collection('users');
const sessions = () => db.collection('sessions');
const items = () => db.collection('items');
const claimsCol = () => db.collection('claims');
const messagesCol = () => db.collection('messages');
const resets = () => db.collection('password_resets');
const otps = () => db.collection('email_otps');

// Numeric ids (1, 2, 3 ...), so the frontend keeps working without any change.
async function nextId(name) {
  const doc = await db
    .collection('counters')
    .findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return doc.seq;
}

async function insert(name, doc) {
  const _id = await nextId(name);
  await db.collection(name).insertOne({ _id, ...doc });
  return _id;
}

// Looks up users once for a list of ids.
async function usersById(ids) {
  const rows = await users().find({ _id: { $in: [...new Set(ids)] } }).toArray();
  return new Map(rows.map((u) => [u._id, u]));
}

// Photos are sent as separate URLs. This keeps list responses small (Vercel limits response size).
const imageUrl = (item) => (item.has_image ? `/api/items/${item._id}/image?v=${item.image_version}` : null);

function publicItem({ _id, image, has_image, image_version, ...rest }) {
  return { id: _id, ...rest, image: imageUrl({ _id, has_image, image_version }) };
}

const withoutImage = { projection: { image: 0 } };

const CATEGORIES = [
  'Electronics',
  'ID Card',
  'Books & Notes',
  'Bag',
  'Wallet',
  'Keys',
  'Clothing',
  'Accessories',
  'Other',
];

const now = () => new Date().toISOString();

/* ------------------------------ helpers ------------------------------ */

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  const actual = scryptSync(password, salt, 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function publicUser(row) {
  return { id: row._id, name: row.name, email: row.email, phone: row.phone };
}

function requestToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return parseCookies(req).laf_session || null;
}

async function createSession(res, userId) {
  const token = randomBytes(32).toString('hex');
  await sessions().insertOne({ _id: token, user_id: userId, created_at: now() });
  res.cookie('laf_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: ON_VERCEL,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
  return token;
}

function fail(res, code, message) {
  return res.status(code).json({ error: message });
}

function clean(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

// Keep only the digits, so "98765 43210", "+91 98765-43210" and "098765 43210"
// all become comparable.
function normalizePhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  else if (digits.length === 13 && digits.startsWith('091')) digits = digits.slice(3);
  return digits;
}

/* Simple in-memory rate limit for login and password reset.
   Keyed by the email in the request (the preview proxy gives every user the
   same IP, so IP alone would block everyone at once). */
const rateBuckets = new Map();

function rateLimit(name, max, windowMs) {
  const prune = (t) => {
    if (rateBuckets.size < 2000) return;
    for (const [k, v] of rateBuckets) if (v.resetAt <= t) rateBuckets.delete(k);
  };
  return (req, res, next) => {
    const email = clean(req.body && req.body.email, 120).toLowerCase();
    const key = `${name}:${email || req.ip}`;
    const t = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= t) {
      bucket = { count: 0, resetAt: t + windowMs };
      rateBuckets.set(key, bucket);
    }
    if (bucket.count >= max) {
      const left = bucket.resetAt - t;
      const mins = Math.max(1, Math.ceil(left / 60000));
      res.set('Retry-After', String(Math.ceil(left / 1000)));
      return fail(res, 429, `Too many attempts. Please try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
    }
    bucket.count++;
    prune(t);
    res.locals.rateKey = key;
    next();
  };
}

function clearRateLimit(res) {
  const key = res.locals.rateKey;
  if (key) rateBuckets.delete(key);
}

/* ------------------------------ seed data ------------------------------ */

async function seed() {
  if (await users().findOne({ email: 'demo@college.edu' })) return;

  const t = Date.now();
  const ago = (hours) => new Date(t - hours * 3600 * 1000).toISOString();

  const demoId = await insert('users', {
    name: 'Demo Student',
    email: 'demo@college.edu',
    phone: '9876543210',
    password_hash: hashPassword('demo1234'),
    created_at: ago(72),
  });

  const samples = [
    {
      type: 'lost',
      title: 'Black Dell Laptop Bag',
      description:
        'Black laptop bag with a blue keychain on the zip. It has my notebook and charger inside. I left it near the reading table on the second floor.',
      category: 'Bag',
      location: 'Central Library, 2nd Floor',
      date_text: '2026-12-26',
      hours: 30,
    },
    {
      type: 'found',
      title: 'College ID Card – Riya Sharma',
      description:
        'Found a student ID card near the canteen counter. Name on the card is Riya Sharma. Please tell me your roll number to claim it.',
      category: 'ID Card',
      location: 'Main Canteen',
      date_text: '2026-12-27',
      hours: 20,
    },
    {
      type: 'lost',
      title: 'Casio Scientific Calculator',
      description:
        'Casio fx-991ES Plus calculator with a small "R" written on the back. Used it for the maths test and forgot it on the desk.',
      category: 'Electronics',
      location: 'Room 204, Science Block',
      date_text: '2026-12-25',
      hours: 50,
    },
    {
      type: 'found',
      title: 'Silver Water Bottle',
      description:
        'Found a silver steel water bottle with a blue cap near the basketball court after the evening practice.',
      category: 'Accessories',
      location: 'Sports Ground',
      date_text: '2026-12-27',
      hours: 8,
    },
    {
      type: 'lost',
      title: 'Bunch of Keys with Red Tag',
      description:
        'Lost my hostel room keys along with a small red tag and a bike key. Last seen near the bus stop inside campus.',
      category: 'Keys',
      location: 'Campus Bus Stop',
      date_text: '2026-12-26',
      hours: 14,
    },
  ];

  for (const { hours, ...sample } of samples) {
    await insert('items', {
      user_id: demoId,
      ...sample,
      image: null,
      has_image: false,
      image_version: 0,
      status: 'open',
      created_at: ago(hours),
    });
  }
}

/* ------------------------------ app ------------------------------ */

const app = express();
if (ON_VERCEL) app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));
app.use((req, res, next) => {
  req.body ??= {};
  next();
});
app.use(express.static(path.join(__dirname, 'public'))); // Vercel serves public/ by itself

// Connect to the database, then attach the logged-in user (if any) to the request.
// The token can come from the Authorization header or from the session cookie.
app.use('/api', async (req, res, next) => {
  await connectDb();
  req.user = null;
  const token = requestToken(req);
  if (token) {
    const session = await sessions().findOne({ _id: token });
    if (session) req.user = await users().findOne({ _id: session.user_id });
    if (req.user) req.user.id = req.user._id;
  }
  next();
});

function requireAuth(req, res, next) {
  if (!req.user) return fail(res, 401, 'Please log in to continue.');
  next();
}

/* ------------------------------ auth ------------------------------ */

app.get('/api/me', (req, res) => {
  res.json({ user: req.user ? publicUser(req.user) : null });
});

// Checks the sign up form. Returns an error message, or the clean values.
function signupDetails(body) {
  const name = clean(body.name, 60);
  const phoneRaw = clean(body.phone, 20);
  const phone = normalizePhone(phoneRaw);
  const password = typeof body.password === 'string' ? body.password : '';
  if (name.length < 2) return { error: 'Please enter your full name.' };
  if (!/^[0-9+\-\s]{7,15}$/.test(phoneRaw) || phone.length < 7) return { error: 'Please enter a valid phone number.' };
  if (password.length < 6) return { error: 'Password must be at least 6 characters.' };
  return { name, phone, password };
}

const EMAIL_TAKEN = 'An account with this email already exists. Please log in.';

// Sign up, step 1: check the form and email a 6-digit OTP.
app.post('/api/otp/send', rateLimit('otp-send', 5, 15 * 60 * 1000), async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  if (!isValidEmail(email)) return fail(res, 400, 'Please enter a valid email address.');
  const details = signupDetails(req.body);
  if (details.error) return fail(res, 400, details.error);
  if (await users().findOne({ email })) return fail(res, 409, EMAIL_TAKEN);
  if (ON_VERCEL && !emailConfigured()) return fail(res, 503, 'Email service is not set up yet.');

  // The limits are kept in the database, so they also work across Vercel instances.
  const previous = await otps().findOne({ _id: email });
  const t = Date.now();
  const sameHour = previous && t - previous.window_start < 60 * 60 * 1000;
  if (previous && t - previous.sent_at < RESET_RESEND_COOLDOWN_MS) {
    return fail(res, 429, 'Please wait one minute before asking for another OTP.');
  }
  if (sameHour && previous.sent_count >= OTP_MAX_PER_HOUR) {
    return fail(res, 429, 'Too many OTP requests. Please try again after an hour.');
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const salt = randomBytes(8).toString('hex');
  let result;
  try {
    result = await sendCodeEmail(email, code, 'sign up OTP');
  } catch (err) {
    console.error('OTP email failed:', err.message);
    return fail(res, 502, 'Could not send the email right now. Please try again.');
  }

  await otps().updateOne(
    { _id: email },
    {
      $set: {
        code_hash: `${salt}:${hashResetCode(salt, code)}`,
        expires_at: t + RESET_CODE_TTL_MS,
        attempts: 0,
        sent_at: t,
        window_start: sameHour ? previous.window_start : t,
        sent_count: sameHour ? previous.sent_count + 1 : 1,
      },
    },
    { upsert: true }
  );
  // Without email settings (only on your own computer) the OTP is shown on screen.
  res.json({ ok: true, ...(result.sent ? {} : { dev_code: code }) });
});

// Sign up, step 2: the account is created only if the OTP is correct.
app.post('/api/otp/verify', rateLimit('otp-verify', 15, 15 * 60 * 1000), async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const code = clean(req.body.code, 10).replace(/\D/g, '');
  const invalid = 'This OTP is wrong or has expired.';
  if (!isValidEmail(email) || !/^\d{6}$/.test(code)) return fail(res, 400, 'Please enter the 6-digit OTP.');

  const row = await otps().findOne({ _id: email });
  if (!row || !row.code_hash || row.expires_at <= Date.now() || row.attempts >= RESET_CODE_MAX_ATTEMPTS) {
    return fail(res, 400, invalid);
  }
  const [salt, hash] = row.code_hash.split(':');
  if (!timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(hashResetCode(salt, code), 'hex'))) {
    await otps().updateOne({ _id: email }, { $inc: { attempts: 1 } });
    return fail(res, 400, invalid);
  }

  const details = signupDetails(req.body);
  if (details.error) return fail(res, 400, details.error);
  if (await users().findOne({ email })) return fail(res, 409, EMAIL_TAKEN);
  const { name, phone, password } = details;
  const id = await insert('users', { name, email, phone, password_hash: hashPassword(password), created_at: now() });
  const user = await users().findOne({ _id: id });

  // The OTP can be used only once.
  await otps().updateOne({ _id: email }, { $unset: { code_hash: '' } });
  clearRateLimit(res);
  const token = await createSession(res, user._id);
  res.status(201).json({ user: publicUser(user), token });
});

app.post('/api/login', rateLimit('login', 10, 15 * 60 * 1000), async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const user = await users().findOne({ email });
  if (!user || !verifyPassword(password, user.password_hash)) {
    return fail(res, 401, 'Wrong email or password.');
  }
  clearRateLimit(res);
  const token = await createSession(res, user._id);
  res.json({ user: publicUser(user), token });
});

app.post('/api/forgot-password', rateLimit('forgot', 5, 15 * 60 * 1000), async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  if (!isValidEmail(email)) return fail(res, 400, 'Please enter a valid email address.');

  // On the public site the code is never shown on screen, so without an email service reset is off.
  if (ON_VERCEL && !emailConfigured()) {
    return fail(res, 503, 'Password reset is not available right now. Please contact the administrator.');
  }

  const generic = { ok: true, message: 'If this email is registered, we sent a 6-digit code. Check your inbox and spam folder.' };
  const user = await users().findOne({ email });
  // Same reply for an unknown email, so nobody can check which emails have accounts.
  if (!user) {
    return res.json({ ...generic, email_sent: false });
  }

  const previous = await resets().findOne({ user_id: user._id }, { sort: { _id: -1 } });
  if (previous) {
    const age = Date.now() - new Date(previous.created_at).getTime();
    if (age < RESET_RESEND_COOLDOWN_MS) {
      const wait = Math.ceil((RESET_RESEND_COOLDOWN_MS - age) / 1000);
      res.set('Retry-After', String(wait));
      return fail(res, 429, `Please wait ${wait} seconds before asking for another code.`);
    }
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const salt = randomBytes(8).toString('hex');
  const createdAt = now();
  const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MS).toISOString();

  let result;
  try {
    result = await sendCodeEmail(email, code, 'password reset code');
  } catch (err) {
    console.error('Reset email failed:', err.message);
    return fail(res, 502, 'Could not send the email right now. Please try again in a moment.');
  }

  await resets().deleteMany({ user_id: user._id });
  await insert('password_resets', {
    user_id: user._id,
    code_hash: `${salt}:${hashResetCode(salt, code)}`,
    expires_at: expiresAt,
    attempts: 0,
    created_at: createdAt,
  });

  // On your own computer, without email settings, the code is shown on screen for testing.
  // With email settings added, the code is only sent by email.
  res.json({ ...generic, email_sent: result.sent, ...(result.sent ? {} : { dev_code: code }) });
});

app.post('/api/reset-password', rateLimit('reset', 10, 15 * 60 * 1000), async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const code = clean(req.body.code, 10).replace(/\D/g, '');
  const password = typeof req.body.password === 'string' ? req.body.password : '';

  if (!isValidEmail(email)) return fail(res, 400, 'Please enter a valid email address.');
  if (!/^\d{6}$/.test(code)) return fail(res, 400, 'Please enter the 6-digit code from your email.');
  if (password.length < 6) return fail(res, 400, 'Password must be at least 6 characters.');

  const invalid = 'This code is wrong or has expired. Please ask for a new code.';
  const user = await users().findOne({ email });
  if (!user) return fail(res, 400, invalid);

  const row = await resets().findOne({ user_id: user._id }, { sort: { _id: -1 } });
  if (!row) return fail(res, 400, invalid);
  if (new Date(row.expires_at).getTime() <= Date.now() || row.attempts >= RESET_CODE_MAX_ATTEMPTS) {
    await resets().deleteOne({ _id: row._id });
    return fail(res, 400, invalid);
  }

  const [salt, hash] = String(row.code_hash).split(':');
  const expected = Buffer.from(hash || '', 'hex');
  const actual = Buffer.from(hashResetCode(salt, code), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    await resets().updateOne({ _id: row._id }, { $inc: { attempts: 1 } });
    return fail(res, 400, invalid);
  }

  await users().updateOne({ _id: user._id }, { $set: { password_hash: hashPassword(password) } });
  await sessions().deleteMany({ user_id: user._id });
  await resets().deleteMany({ user_id: user._id });
  clearRateLimit(res);
  // A user who could not log in and then reset the password must be able to log in at once.
  rateBuckets.delete('login:' + email);
  rateBuckets.delete('forgot:' + email);
  res.clearCookie('laf_session', { path: '/' });
  res.json({ ok: true });
});

/* ---------------------- password reset codes + email ---------------------- */

const RESET_CODE_TTL_MS = 10 * 60 * 1000;
const RESET_CODE_MAX_ATTEMPTS = 5;
const RESET_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_PER_HOUR = 5;

function hashResetCode(salt, code) {
  return createHash('sha256').update(`${salt}:${code}`).digest('hex');
}

// Emails are sent from your Gmail account using a Google "App Password".
function emailConfigured() {
  return Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
}

async function sendCodeEmail(email, code, purpose) {
  if (!emailConfigured()) {
    console.log(`[dev email] ${purpose} for ${email}: ${code}`);
    return { sent: false };
  }
  const mailer = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.GMAIL_USER,
      pass: process.env.GMAIL_APP_PASSWORD.replace(/\s/g, ''),
    },
  });
  await mailer.sendMail({
    from: `Campus Noticeboard <${process.env.GMAIL_USER}>`,
    to: email,
    subject: `Your Campus Noticeboard ${purpose}`,
    text: `Your ${purpose} is ${code}. It is valid for 10 minutes.\n\nIf you did not ask for it, you can ignore this email.`,
  });
  return { sent: true };
}

app.post('/api/logout', async (req, res) => {
  const token = requestToken(req);
  if (token) await sessions().deleteOne({ _id: token });
  res.clearCookie('laf_session', { path: '/' });
  res.json({ ok: true });
});

/* ------------------------------ items ------------------------------ */

app.get('/api/stats', async (req, res) => {
  const active = await items().countDocuments({ status: { $in: ['open', 'claimed'] } });
  const returned = await items().countDocuments({ status: 'returned' });
  res.json({ active, returned, total: active + returned });
});

app.get('/api/items', async (req, res) => {
  const type = ['lost', 'found'].includes(req.query.type) ? req.query.type : 'all';
  const status = ['active', 'returned', 'all'].includes(req.query.status) ? req.query.status : 'active';
  const q = clean(req.query.q, 80);

  const filter = {};
  if (type !== 'all') filter.type = type;
  if (status === 'active') filter.status = { $in: ['open', 'claimed'] };
  if (status === 'returned') filter.status = 'returned';
  if (q) {
    const like = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    filter.$or = [{ title: like }, { description: like }, { location: like }, { category: like }];
  }

  const rows = await items().find(filter, withoutImage).sort({ created_at: -1, _id: -1 }).toArray();
  const owners = await usersById(rows.map((r) => r.user_id));
  const pending = await claimsCol()
    .find({ item_id: { $in: rows.map((r) => r._id) }, status: 'pending' })
    .toArray();

  res.json({
    items: rows.map((r) => ({
      ...publicItem(r),
      owner_name: owners.get(r.user_id)?.name,
      pending_claims: pending.filter((c) => c.item_id === r._id).length,
    })),
  });
});

app.get('/api/items/:id/image', async (req, res) => {
  const item = await items().findOne({ _id: Number(req.params.id) });
  const match = /^data:(image\/[a-z]+);base64,(.*)$/s.exec(item?.image || '');
  if (!match) return fail(res, 404, 'Photo not found.');
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  res.set('X-Content-Type-Options', 'nosniff');
  res.type(match[1]).send(Buffer.from(match[2], 'base64'));
});

// keepImage is used on edit: if the request has no image field at all (or sends back
// the photo's own URL), the old photo stays. Send image: null to remove it.
function readItemPayload(body, keepImage = null) {
  const type = body.type;
  const title = clean(body.title, 80);
  const description = clean(body.description, 1000);
  const category = clean(body.category, 40);
  const location = clean(body.location, 100);
  const dateText = clean(body.date_text, 20);
  const unchanged =
    body.image === undefined || (typeof body.image === 'string' && body.image.startsWith('/api/items/'));
  const image = unchanged ? keepImage : (body.image ?? null);

  if (!['lost', 'found'].includes(type)) return { error: 'Please choose Lost or Found.' };
  if (title.length < 3) return { error: 'Please enter an item title (at least 3 characters).' };
  if (description.length < 10) return { error: 'Please describe the item in at least 10 characters.' };
  if (!CATEGORIES.includes(category)) return { error: 'Please choose a category.' };
  if (location.length < 2) return { error: 'Please enter the place where it was lost or found.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText)) return { error: 'Please choose a valid date.' };

  if (image !== null) {
    if (typeof image !== 'string' || !/^data:image\/(png|jpe?g|webp|gif);base64,/.test(image)) {
      return { error: 'The photo must be a PNG, JPG, WEBP or GIF image.' };
    }
    if (image.length > 3_500_000) return { error: 'The photo is too large. Please choose a smaller one.' };
  }

  return {
    values: { type, title, description, category, location, date_text: dateText, image, has_image: image !== null },
  };
}

app.post('/api/items', requireAuth, async (req, res) => {
  const parsed = readItemPayload(req.body);
  if (parsed.error) return fail(res, 400, parsed.error);

  const id = await insert('items', {
    user_id: req.user.id,
    ...parsed.values,
    image_version: Date.now(),
    status: 'open',
    created_at: now(),
  });
  res.status(201).json({ item: { id } });
});

// The poster can edit or delete an item only while no claim is accepted.
async function loadOwnOpenItem(req, res) {
  const item = await items().findOne({ _id: Number(req.params.id) });
  if (!item) { fail(res, 404, 'Item not found.'); return null; }
  if (item.user_id !== req.user.id) {
    fail(res, 403, 'Only the person who posted this item can change it.');
    return null;
  }
  if (item.status !== 'open') {
    fail(res, 409, 'A claim is already accepted for this item, so it can no longer be edited or deleted.');
    return null;
  }
  return item;
}

app.put('/api/items/:id', requireAuth, async (req, res) => {
  const item = await loadOwnOpenItem(req, res);
  if (!item) return;
  const parsed = readItemPayload(req.body, item.image ?? null);
  if (parsed.error) return fail(res, 400, parsed.error);

  const changes = { ...parsed.values };
  if (parsed.values.image !== item.image) changes.image_version = Date.now();
  await items().updateOne({ _id: item._id }, { $set: changes });
  res.json({ item: { id: item._id } });
});

app.delete('/api/items/:id', requireAuth, async (req, res) => {
  const item = await loadOwnOpenItem(req, res);
  if (!item) return;
  await items().deleteOne({ _id: item._id });
  await claimsCol().deleteMany({ item_id: item._id });
  await messagesCol().deleteMany({ item_id: item._id });
  res.json({ ok: true });
});

app.get('/api/items/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return fail(res, 404, 'Item not found.');

  const row = await items().findOne({ _id: id }, withoutImage);
  if (!row) return fail(res, 404, 'Item not found.');

  const viewer = req.user;
  const isOwner = !!viewer && viewer.id === row.user_id;
  const accepted = await claimsCol().findOne({ item_id: id, status: 'accepted' });
  const isAcceptedClaimer = !!viewer && !!accepted && accepted.user_id === viewer.id;
  const isParticipant = isOwner || isAcceptedClaimer;

  const allClaims = isOwner ? await claimsCol().find({ item_id: id }).sort({ created_at: 1 }).toArray() : [];
  const rawMessages = isParticipant
    ? await messagesCol().find({ item_id: id }).sort({ created_at: 1, _id: 1 }).limit(300).toArray()
    : [];
  const people = await usersById([
    row.user_id,
    ...(accepted ? [accepted.user_id] : []),
    ...allClaims.map((c) => c.user_id),
    ...rawMessages.map((m) => m.sender_id),
  ]);

  const owner = people.get(row.user_id);
  const item = publicItem(row);
  item.owner = { id: row.user_id, name: owner?.name, phone: isParticipant ? owner?.phone : null };

  const claims = allClaims.map((c) => ({
    id: c._id,
    user_id: c.user_id,
    message: c.message,
    status: c.status,
    meeting_place: c.meeting_place ?? null,
    created_at: c.created_at,
    claimer_name: people.get(c.user_id)?.name,
    claimer_phone: people.get(c.user_id)?.phone,
  }));

  let myClaim = null;
  if (viewer && !isOwner) {
    const c = await claimsCol().findOne({ item_id: id, user_id: viewer.id });
    if (c) {
      myClaim = {
        id: c._id,
        message: c.message,
        status: c.status,
        meeting_place: c.meeting_place ?? null,
        created_at: c.created_at,
      };
    }
  }

  res.json({
    item,
    claims,
    myClaim,
    acceptedClaim: isParticipant && accepted
      ? {
          id: accepted._id,
          user_id: accepted.user_id,
          claimer_name: people.get(accepted.user_id)?.name,
          claimer_phone: people.get(accepted.user_id)?.phone,
          meeting_place: accepted.meeting_place ?? null,
          created_at: accepted.created_at,
        }
      : null,
    messages: rawMessages.map((m) => ({
      id: m._id,
      sender_id: m.sender_id,
      text: m.text,
      created_at: m.created_at,
      sender_name: people.get(m.sender_id)?.name,
    })),
    viewer: {
      id: viewer ? viewer.id : null,
      name: viewer ? viewer.name : null,
      isOwner,
      isParticipant,
      isAcceptedClaimer,
    },
  });
});

app.post('/api/items/:id/claims', requireAuth, async (req, res) => {
  const itemId = Number(req.params.id);
  const item = await items().findOne({ _id: itemId }, withoutImage);
  if (!item) return fail(res, 404, 'Item not found.');
  if (item.user_id === req.user.id) return fail(res, 400, 'You cannot claim your own post.');
  if (item.status !== 'open') return fail(res, 409, 'This item is no longer open for claims.');

  const message = clean(req.body.message, 500);
  if (message.length < 5) {
    return fail(res, 400, 'Please write a few words that prove this item is yours.');
  }

  const already = 'You already raised a claim for this item.';
  const existing = await claimsCol().findOne({ item_id: itemId, user_id: req.user.id });
  if (existing) {
    if (existing.status !== 'rejected') return fail(res, 409, already);
    await claimsCol().updateOne({ _id: existing._id }, { $set: { message, status: 'pending', created_at: now() } });
    return res.json({ claim: { id: existing._id, status: 'pending' } });
  }

  let id;
  try {
    id = await insert('claims', {
      item_id: itemId,
      user_id: req.user.id,
      message,
      status: 'pending',
      meeting_place: null,
      created_at: now(),
    });
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, already);
    throw err;
  }
  res.status(201).json({ claim: { id, status: 'pending' } });
});

// Finds a claim and its item, or sends a 404.
async function loadClaim(req, res) {
  const claim = await claimsCol().findOne({ _id: Number(req.params.id) });
  if (!claim) { fail(res, 404, 'Claim not found.'); return null; }
  const item = await items().findOne({ _id: claim.item_id }, withoutImage);
  if (!item) { fail(res, 404, 'Item not found.'); return null; }
  return { claim, item };
}

app.post('/api/claims/:id/accept', requireAuth, async (req, res) => {
  const found = await loadClaim(req, res);
  if (!found) return;
  const { claim, item } = found;
  if (item.user_id !== req.user.id) return fail(res, 403, 'Only the person who posted this item can accept a claim.');
  if (item.status !== 'open') return fail(res, 409, 'This item is already matched or returned.');
  if (claim.status !== 'pending') return fail(res, 409, 'This claim is not pending.');

  // Changing the item first, only if it is still open, stops two claims being accepted together.
  const locked = await items().updateOne({ _id: item._id, status: 'open' }, { $set: { status: 'claimed' } });
  if (!locked.modifiedCount) return fail(res, 409, 'This item is already matched or returned.');
  await claimsCol().updateOne({ _id: claim._id }, { $set: { status: 'accepted' } });
  await claimsCol().updateMany(
    { item_id: item._id, _id: { $ne: claim._id }, status: 'pending' },
    { $set: { status: 'rejected' } }
  );
  res.json({ ok: true });
});

app.post('/api/claims/:id/reject', requireAuth, async (req, res) => {
  const found = await loadClaim(req, res);
  if (!found) return;
  const { claim, item } = found;
  if (item.user_id !== req.user.id) return fail(res, 403, 'Only the person who posted this item can reject a claim.');
  if (claim.status !== 'pending') return fail(res, 409, 'This claim is not pending.');
  await claimsCol().updateOne({ _id: claim._id }, { $set: { status: 'rejected' } });
  res.json({ ok: true });
});

app.post('/api/claims/:id/meeting', requireAuth, async (req, res) => {
  const found = await loadClaim(req, res);
  if (!found) return;
  const { claim, item } = found;
  if (claim.status !== 'accepted') return fail(res, 409, 'Only an accepted claim can set a meeting place.');
  if (item.user_id !== req.user.id && claim.user_id !== req.user.id) {
    return fail(res, 403, 'Only the poster and the claimant can set the meeting place.');
  }
  if (item.status === 'returned') return fail(res, 409, 'This case is already closed.');
  const place = clean(req.body.meeting_place, 120);
  if (place.length < 3) return fail(res, 400, 'Please write a meeting place (at least 3 characters).');
  await claimsCol().updateOne({ _id: claim._id }, { $set: { meeting_place: place } });
  res.json({ ok: true, meeting_place: place });
});

app.post('/api/items/:id/returned', requireAuth, async (req, res) => {
  const itemId = Number(req.params.id);
  const item = await items().findOne({ _id: itemId }, withoutImage);
  if (!item) return fail(res, 404, 'Item not found.');
  if (item.user_id !== req.user.id) return fail(res, 403, 'Only the person who posted this item can mark it as returned.');
  if (item.status !== 'claimed') return fail(res, 409, 'Accept a claim first, then mark the item as returned.');
  await items().updateOne({ _id: itemId }, { $set: { status: 'returned' } });
  res.json({ ok: true });
});

app.post('/api/items/:id/messages', requireAuth, async (req, res) => {
  const itemId = Number(req.params.id);
  const item = await items().findOne({ _id: itemId }, withoutImage);
  if (!item) return fail(res, 404, 'Item not found.');
  if (item.status !== 'claimed') return fail(res, 409, 'Chat opens after the poster accepts a claim.');
  const accepted = await claimsCol().findOne({ item_id: itemId, status: 'accepted' });
  const allowed = req.user.id === item.user_id || (accepted && accepted.user_id === req.user.id);
  if (!allowed) return fail(res, 403, 'Only the poster and the accepted claimant can chat.');

  const text = clean(req.body.text, 1000);
  if (!text) return fail(res, 400, 'Please type a message.');
  const created = now();
  const id = await insert('messages', { item_id: itemId, sender_id: req.user.id, text, created_at: created });
  res.status(201).json({
    message: { id, sender_id: req.user.id, text, created_at: created, sender_name: req.user.name },
  });
});

/* ------------------------------ my activity ------------------------------ */

app.get('/api/my', requireAuth, async (req, res) => {
  const uid = req.user.id;
  const posts = await items().find({ user_id: uid }, withoutImage).sort({ created_at: -1, _id: -1 }).toArray();
  const postClaims = await claimsCol().find({ item_id: { $in: posts.map((p) => p._id) } }).toArray();

  const mine = await claimsCol().find({ user_id: uid }).sort({ created_at: -1, _id: -1 }).toArray();
  const claimedItems = await items().find({ _id: { $in: mine.map((c) => c.item_id) } }, withoutImage).toArray();
  const itemById = new Map(claimedItems.map((i) => [i._id, i]));
  const owners = await usersById(claimedItems.map((i) => i.user_id));

  res.json({
    posts: posts.map((p) => {
      const { description, user_id, ...post } = publicItem(p);
      const own = postClaims.filter((c) => c.item_id === p._id);
      return { ...post, pending_claims: own.filter((c) => c.status === 'pending').length, total_claims: own.length };
    }),
    claims: mine
      .filter((c) => itemById.has(c.item_id))
      .map((c) => {
        const item = itemById.get(c.item_id);
        return {
          id: c._id,
          item_id: c.item_id,
          claim_status: c.status,
          message: c.message,
          created_at: c.created_at,
          title: item.title,
          type: item.type,
          item_status: item.status,
          category: item.category,
          location: item.location,
          owner_name: owners.get(item.user_id)?.name,
        };
      }),
  });
});

/* ------------------------------ fallback + errors ------------------------------ */

app.use('/api', (req, res) => fail(res, 404, 'Not found.'));

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return fail(res, 413, 'The data is too large. Please choose a smaller photo.');
  }
  if (err && err.type === 'entity.parse.failed') {
    return fail(res, 400, 'Invalid request.');
  }
  console.error(err);
  fail(res, 500, 'Something went wrong. Please try again.');
});

// Vercel uses the exported app. On your own computer the app listens on a port.
if (!ON_VERCEL) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Campus Noticeboard running on http://localhost:${PORT}`);
    connectDb()
      .then(() => console.log('Connected to MongoDB'))
      .catch((err) => console.error('MongoDB connection failed:', err.message));
  });
}

export default app;