import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const db = new DatabaseSync(path.join(__dirname, 'data.db'));
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('lost','found')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  location TEXT NOT NULL,
  date_text TEXT NOT NULL,
  image TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','claimed','returned')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected')),
  meeting_place TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (item_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`);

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
  return { id: row.id, name: row.name, email: row.email, phone: row.phone };
}

function requestToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return parseCookies(req).laf_session || null;
}

function createSession(res, userId) {
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(token, userId, now());
  res.cookie('laf_session', token, {
    httpOnly: true,
    sameSite: 'lax',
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

function runInTransaction(fn) {
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/* ------------------------------ seed data ------------------------------ */

function seed() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0) return;

  const t = Date.now();
  const ago = (hours) => new Date(t - hours * 3600 * 1000).toISOString();

  const demoId = db
    .prepare('INSERT INTO users (name, email, phone, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('Demo Student', 'demo@college.edu', '9876543210', hashPassword('demo1234'), ago(72)).lastInsertRowid;

  const items = [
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

  const insert = db.prepare(
    `INSERT INTO items (user_id, type, title, description, category, location, date_text, image, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'open', ?)`
  );
  for (const it of items) {
    insert.run(demoId, it.type, it.title, it.description, it.category, it.location, it.date_text, ago(it.hours));
  }
}

seed();

/* ------------------------------ app ------------------------------ */

const app = express();
app.use(express.json({ limit: '6mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Attach the logged-in user (if any) to every request.
// The token can come from the Authorization header (works inside iframes
// where cookies are blocked) or from the session cookie.
app.use((req, res, next) => {
  req.user = null;
  const token = requestToken(req);
  if (token) {
    const row = db
      .prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?')
      .get(token);
    if (row) req.user = row;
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

app.post('/api/register', (req, res) => {
  const name = clean(req.body.name, 60);
  const email = clean(req.body.email, 120).toLowerCase();
  const phoneRaw = clean(req.body.phone, 20);
  const phone = normalizePhone(phoneRaw);
  const password = typeof req.body.password === 'string' ? req.body.password : '';

  if (name.length < 2) return fail(res, 400, 'Please enter your full name.');
  if (!isValidEmail(email)) return fail(res, 400, 'Please enter a valid email address.');
  if (!/^[0-9+\-\s]{7,15}$/.test(phoneRaw) || phone.length < 7 || phone.length > 15) {
    return fail(res, 400, 'Please enter a valid phone number.');
  }
  if (password.length < 6) return fail(res, 400, 'Password must be at least 6 characters.');

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return fail(res, 409, 'An account with this email already exists. Please log in.');

  const id = db
    .prepare('INSERT INTO users (name, email, phone, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(name, email, phone, hashPassword(password), now()).lastInsertRowid;
  const token = createSession(res, id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  res.status(201).json({ user: publicUser(user), token });
});

app.post('/api/login', rateLimit('login', 10, 15 * 60 * 1000), (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return fail(res, 401, 'Wrong email or password.');
  }
  clearRateLimit(res);
  const token = createSession(res, user.id);
  res.json({ user: publicUser(user), token });
});

app.post('/api/forgot-password', rateLimit('forgot', 5, 15 * 60 * 1000), async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  if (!isValidEmail(email)) return fail(res, 400, 'Please enter a valid email address.');

  const generic = { ok: true, message: 'If this email is registered, we sent a 6-digit code. Check your inbox and spam folder.' };
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  // Same reply for an unknown email, so nobody can check which emails have accounts.
  if (!user) {
    return res.json({ ...generic, email_sent: false });
  }

  const previous = db.prepare('SELECT created_at FROM password_resets WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(user.id);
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
    result = await sendResetCodeEmail(email, code);
  } catch (err) {
    console.error('Reset email failed:', err.message);
    return fail(res, 502, 'Could not send the email right now. Please try again in a moment.');
  }

  runInTransaction(() => {
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    db.prepare(
      'INSERT INTO password_resets (user_id, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, 0, ?)'
    ).run(user.id, `${salt}:${hashResetCode(salt, code)}`, expiresAt, createdAt);
  });

  // Without an email service key the code is shown to the user and logged on the server.
  // With RESEND_API_KEY set, the code never leaves the email.
  res.json({ ...generic, email_sent: result.sent, ...(result.sent ? {} : { dev_code: code }) });
});

app.post('/api/reset-password', rateLimit('reset', 10, 15 * 60 * 1000), (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const code = clean(req.body.code, 10).replace(/\D/g, '');
  const password = typeof req.body.password === 'string' ? req.body.password : '';

  if (!isValidEmail(email)) return fail(res, 400, 'Please enter a valid email address.');
  if (!/^\d{6}$/.test(code)) return fail(res, 400, 'Please enter the 6-digit code from your email.');
  if (password.length < 6) return fail(res, 400, 'Password must be at least 6 characters.');

  const invalid = 'This code is wrong or has expired. Please ask for a new code.';
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user) return fail(res, 400, invalid);

  const row = db.prepare('SELECT * FROM password_resets WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(user.id);
  if (!row) return fail(res, 400, invalid);
  if (new Date(row.expires_at).getTime() <= Date.now() || row.attempts >= RESET_CODE_MAX_ATTEMPTS) {
    db.prepare('DELETE FROM password_resets WHERE id = ?').run(row.id);
    return fail(res, 400, invalid);
  }

  const [salt, hash] = String(row.code_hash).split(':');
  const expected = Buffer.from(hash || '', 'hex');
  const actual = Buffer.from(hashResetCode(salt, code), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    db.prepare('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    return fail(res, 400, invalid);
  }

  runInTransaction(() => {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
  });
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

function hashResetCode(salt, code) {
  return createHash('sha256').update(`${salt}:${code}`).digest('hex');
}

async function sendResetCodeEmail(email, code) {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.log(`[dev email] Password reset code for ${email}: ${code}`);
    return { sent: false };
  }
  const from = process.env.MAIL_FROM || 'Lost & Found Portal <onboarding@resend.dev>';
  let res;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [email],
        subject: 'Your Lost & Found Portal password reset code',
        text: `Your password reset code is ${code}. It is valid for 10 minutes.\n\nIf you did not ask to reset your password, you can ignore this email.`,
      }),
    });
  } catch (err) {
    throw new Error('could not reach the email service');
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).message || ''; } catch (err) { /* ignore */ }
    throw new Error(`email service answered ${res.status}${detail ? ': ' + detail : ''}`);
  }
  return { sent: true };
}

app.post('/api/logout', (req, res) => {
  const token = requestToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.clearCookie('laf_session', { path: '/' });
  res.json({ ok: true });
});

/* ------------------------------ items ------------------------------ */

app.get('/api/stats', (req, res) => {
  const active = db.prepare("SELECT COUNT(*) AS n FROM items WHERE status IN ('open','claimed')").get().n;
  const returned = db.prepare("SELECT COUNT(*) AS n FROM items WHERE status = 'returned'").get().n;
  res.json({ active, returned, total: active + returned });
});

app.get('/api/items', (req, res) => {
  const type = ['lost', 'found'].includes(req.query.type) ? req.query.type : 'all';
  const status = ['active', 'returned', 'all'].includes(req.query.status) ? req.query.status : 'active';
  const q = clean(req.query.q, 80);

  const where = [];
  const params = [];
  if (type !== 'all') {
    where.push('i.type = ?');
    params.push(type);
  }
  if (status === 'active') where.push("i.status IN ('open','claimed')");
  if (status === 'returned') where.push("i.status = 'returned'");
  if (q) {
    where.push('(i.title LIKE ? OR i.description LIKE ? OR i.location LIKE ? OR i.category LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }

  const sql = `
    SELECT i.*, u.name AS owner_name,
      (SELECT COUNT(*) FROM claims c WHERE c.item_id = i.id AND c.status = 'pending') AS pending_claims
    FROM items i JOIN users u ON u.id = i.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY i.created_at DESC, i.id DESC`;
  const rows = db.prepare(sql).all(...params);
  res.json({
    items: rows.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      description: r.description,
      category: r.category,
      location: r.location,
      date_text: r.date_text,
      image: r.image,
      status: r.status,
      created_at: r.created_at,
      owner_name: r.owner_name,
      pending_claims: r.pending_claims,
    })),
  });
});

// keepImage is used on edit: if the request has no image field at all,
// the old photo stays. Send image: null to remove it.
function readItemPayload(body, keepImage = null) {
  const type = body.type;
  const title = clean(body.title, 80);
  const description = clean(body.description, 1000);
  const category = clean(body.category, 40);
  const location = clean(body.location, 100);
  const dateText = clean(body.date_text, 20);
  const image = body.image === undefined ? keepImage : body.image ?? null;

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
    if (image.length > 5_000_000) return { error: 'The photo is too large. Please choose a smaller one.' };
  }

  return { values: { type, title, description, category, location, dateText, image } };
}

app.post('/api/items', requireAuth, (req, res) => {
  const parsed = readItemPayload(req.body);
  if (parsed.error) return fail(res, 400, parsed.error);
  const { type, title, description, category, location, dateText, image } = parsed.values;

  const info = db
    .prepare(
      `INSERT INTO items (user_id, type, title, description, category, location, date_text, image, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`
    )
    .run(req.user.id, type, title, description, category, location, dateText, image, now());

  res.status(201).json({ item: { id: Number(info.lastInsertRowid) } });
});

// The poster can edit or delete an item only while no claim is accepted.
function loadOwnOpenItem(req, res) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(req.params.id));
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

app.put('/api/items/:id', requireAuth, (req, res) => {
  const item = loadOwnOpenItem(req, res);
  if (!item) return;
  const parsed = readItemPayload(req.body, item.image ?? null);
  if (parsed.error) return fail(res, 400, parsed.error);
  const { type, title, description, category, location, dateText, image } = parsed.values;

  db.prepare(
    `UPDATE items SET type = ?, title = ?, description = ?, category = ?, location = ?,
       date_text = ?, image = ? WHERE id = ?`
  ).run(type, title, description, category, location, dateText, image, item.id);
  res.json({ item: { id: item.id } });
});

app.delete('/api/items/:id', requireAuth, (req, res) => {
  const item = loadOwnOpenItem(req, res);
  if (!item) return;
  db.prepare('DELETE FROM items WHERE id = ?').run(item.id);
  res.json({ ok: true });
});

app.get('/api/items/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return fail(res, 404, 'Item not found.');

  const row = db
    .prepare(
      `SELECT i.*, u.name AS owner_name, u.phone AS owner_phone
       FROM items i JOIN users u ON u.id = i.user_id WHERE i.id = ?`
    )
    .get(id);
  if (!row) return fail(res, 404, 'Item not found.');

  const viewer = req.user;
  const isOwner = !!viewer && viewer.id === row.user_id;
  const accepted = db
    .prepare(
      `SELECT c.*, u.name AS claimer_name, u.phone AS claimer_phone
       FROM claims c JOIN users u ON u.id = c.user_id
       WHERE c.item_id = ? AND c.status = 'accepted'`
    )
    .get(id);
  const isAcceptedClaimer = !!viewer && !!accepted && accepted.user_id === viewer.id;
  const isParticipant = isOwner || isAcceptedClaimer;

  const { owner_name, owner_phone, ...item } = row;
  item.owner = {
    id: row.user_id,
    name: owner_name,
    phone: isOwner || isAcceptedClaimer ? owner_phone : null,
  };

  const claims = isOwner
    ? db
        .prepare(
          `SELECT c.id, c.user_id, c.message, c.status, c.meeting_place, c.created_at,
                  u.name AS claimer_name, u.phone AS claimer_phone
           FROM claims c JOIN users u ON u.id = c.user_id
           WHERE c.item_id = ? ORDER BY c.created_at ASC`
        )
        .all(id)
    : [];

  let myClaim = null;
  if (viewer && !isOwner) {
    myClaim = db
      .prepare('SELECT id, message, status, meeting_place, created_at FROM claims WHERE item_id = ? AND user_id = ?')
      .get(id, viewer.id) || null;
  }

  let messages = [];
  if (isParticipant) {
    messages = db
      .prepare(
        `SELECT m.id, m.sender_id, m.text, m.created_at, u.name AS sender_name
         FROM messages m JOIN users u ON u.id = m.sender_id
         WHERE m.item_id = ? ORDER BY m.created_at ASC, m.id ASC LIMIT 300`
      )
      .all(id);
  }

  res.json({
    item,
    claims,
    myClaim,
    acceptedClaim: isParticipant && accepted
      ? {
          id: accepted.id,
          user_id: accepted.user_id,
          claimer_name: accepted.claimer_name,
          claimer_phone: accepted.claimer_phone,
          meeting_place: accepted.meeting_place,
          created_at: accepted.created_at,
        }
      : null,
    messages,
    viewer: {
      id: viewer ? viewer.id : null,
      name: viewer ? viewer.name : null,
      isOwner,
      isParticipant,
      isAcceptedClaimer,
    },
  });
});

app.post('/api/items/:id/claims', requireAuth, (req, res) => {
  const itemId = Number(req.params.id);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) return fail(res, 404, 'Item not found.');
  if (item.user_id === req.user.id) return fail(res, 400, 'You cannot claim your own post.');
  if (item.status !== 'open') return fail(res, 409, 'This item is no longer open for claims.');

  const message = clean(req.body.message, 500);
  if (message.length < 5) {
    return fail(res, 400, 'Please write a few words that prove this item is yours.');
  }

  const existing = db.prepare('SELECT * FROM claims WHERE item_id = ? AND user_id = ?').get(itemId, req.user.id);
  if (existing) {
    if (existing.status !== 'rejected') {
      return fail(res, 409, 'You already raised a claim for this item.');
    }
    db.prepare("UPDATE claims SET message = ?, status = 'pending', created_at = ? WHERE id = ?").run(
      message,
      now(),
      existing.id
    );
    return res.json({ claim: { id: existing.id, status: 'pending' } });
  }

  const info = db
    .prepare("INSERT INTO claims (item_id, user_id, message, status, created_at) VALUES (?, ?, ?, 'pending', ?)")
    .run(itemId, req.user.id, message, now());
  res.status(201).json({ claim: { id: Number(info.lastInsertRowid), status: 'pending' } });
});

app.post('/api/claims/:id/accept', requireAuth, (req, res) => {
  const claim = db.prepare('SELECT * FROM claims WHERE id = ?').get(Number(req.params.id));
  if (!claim) return fail(res, 404, 'Claim not found.');
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(claim.item_id);
  if (!item) return fail(res, 404, 'Item not found.');
  if (item.user_id !== req.user.id) return fail(res, 403, 'Only the person who posted this item can accept a claim.');
  if (item.status !== 'open') return fail(res, 409, 'This item is already matched or returned.');
  if (claim.status !== 'pending') return fail(res, 409, 'This claim is not pending.');

  runInTransaction(() => {
    db.prepare("UPDATE claims SET status = 'accepted' WHERE id = ?").run(claim.id);
    db.prepare("UPDATE claims SET status = 'rejected' WHERE item_id = ? AND id <> ? AND status = 'pending'").run(
      item.id,
      claim.id
    );
    db.prepare("UPDATE items SET status = 'claimed' WHERE id = ?").run(item.id);
  });
  res.json({ ok: true });
});

app.post('/api/claims/:id/reject', requireAuth, (req, res) => {
  const claim = db.prepare('SELECT * FROM claims WHERE id = ?').get(Number(req.params.id));
  if (!claim) return fail(res, 404, 'Claim not found.');
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(claim.item_id);
  if (!item) return fail(res, 404, 'Item not found.');
  if (item.user_id !== req.user.id) return fail(res, 403, 'Only the person who posted this item can reject a claim.');
  if (claim.status !== 'pending') return fail(res, 409, 'This claim is not pending.');
  db.prepare("UPDATE claims SET status = 'rejected' WHERE id = ?").run(claim.id);
  res.json({ ok: true });
});

app.post('/api/claims/:id/meeting', requireAuth, (req, res) => {
  const claim = db.prepare('SELECT * FROM claims WHERE id = ?').get(Number(req.params.id));
  if (!claim) return fail(res, 404, 'Claim not found.');
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(claim.item_id);
  if (!item) return fail(res, 404, 'Item not found.');
  if (claim.status !== 'accepted') return fail(res, 409, 'Only an accepted claim can set a meeting place.');
  if (item.user_id !== req.user.id && claim.user_id !== req.user.id) {
    return fail(res, 403, 'Only the poster and the claimant can set the meeting place.');
  }
  if (item.status === 'returned') return fail(res, 409, 'This case is already closed.');
  const place = clean(req.body.meeting_place, 120);
  if (place.length < 3) return fail(res, 400, 'Please write a meeting place (at least 3 characters).');
  db.prepare('UPDATE claims SET meeting_place = ? WHERE id = ?').run(place, claim.id);
  res.json({ ok: true, meeting_place: place });
});

app.post('/api/items/:id/returned', requireAuth, (req, res) => {
  const itemId = Number(req.params.id);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) return fail(res, 404, 'Item not found.');
  if (item.user_id !== req.user.id) return fail(res, 403, 'Only the person who posted this item can mark it as returned.');
  if (item.status !== 'claimed') return fail(res, 409, 'Accept a claim first, then mark the item as returned.');
  db.prepare("UPDATE items SET status = 'returned' WHERE id = ?").run(itemId);
  res.json({ ok: true });
});

app.post('/api/items/:id/messages', requireAuth, (req, res) => {
  const itemId = Number(req.params.id);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) return fail(res, 404, 'Item not found.');
  if (item.status !== 'claimed') return fail(res, 409, 'Chat opens after the poster accepts a claim.');
  const accepted = db.prepare("SELECT * FROM claims WHERE item_id = ? AND status = 'accepted'").get(itemId);
  const allowed = req.user.id === item.user_id || (accepted && accepted.user_id === req.user.id);
  if (!allowed) return fail(res, 403, 'Only the poster and the accepted claimant can chat.');

  const text = clean(req.body.text, 1000);
  if (!text) return fail(res, 400, 'Please type a message.');
  const created = now();
  const info = db
    .prepare('INSERT INTO messages (item_id, sender_id, text, created_at) VALUES (?, ?, ?, ?)')
    .run(itemId, req.user.id, text, created);
  res.status(201).json({
    message: {
      id: Number(info.lastInsertRowid),
      sender_id: req.user.id,
      text,
      created_at: created,
      sender_name: req.user.name,
    },
  });
});

/* ------------------------------ my activity ------------------------------ */

app.get('/api/my', requireAuth, (req, res) => {
  const uid = req.user.id;
  const posts = db
    .prepare(
      `SELECT i.*, u.name AS owner_name,
        (SELECT COUNT(*) FROM claims c WHERE c.item_id = i.id AND c.status = 'pending') AS pending_claims,
        (SELECT COUNT(*) FROM claims c WHERE c.item_id = i.id) AS total_claims
       FROM items i JOIN users u ON u.id = i.user_id
       WHERE i.user_id = ? ORDER BY i.created_at DESC, i.id DESC`
    )
    .all(uid);

  const claims = db
    .prepare(
      `SELECT c.id, c.item_id, c.status AS claim_status, c.message, c.created_at,
              i.title, i.type, i.status AS item_status, i.category, i.location,
              u.name AS owner_name
       FROM claims c JOIN items i ON i.id = c.item_id JOIN users u ON u.id = i.user_id
       WHERE c.user_id = ? ORDER BY c.created_at DESC, c.id DESC`
    )
    .all(uid);

  res.json({
    posts: posts.map((p) => ({
      id: p.id,
      type: p.type,
      title: p.title,
      category: p.category,
      location: p.location,
      date_text: p.date_text,
      image: p.image,
      status: p.status,
      created_at: p.created_at,
      pending_claims: p.pending_claims,
      total_claims: p.total_claims,
    })),
    claims,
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

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Lost & Found Portal running on http://localhost:${PORT}`);
});
