import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';

const POINTS = [
  'Post a lost or found item',
  'Say “Yes, this is mine” with proof',
  'Chat and set a meeting place',
  'Return the item and close the case',
];

const BUTTONS = {
  login: 'Log in',
  signup: 'Sign up',
  code: 'Verify email',
  forgot: 'Send reset code',
  reset: 'Reset password',
};

export default function Login({ setMe }) {
  const [mode, setMode] = useState('login'); // 'login' | 'signup' | 'code' | 'forgot' | 'reset'
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '', code: '' });
  const [notice, setNotice] = useState(null); // { type, text }
  const [devCode, setDevCode] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  function switchMode(next) {
    setMode(next);
    setNotice(null);
    setForm((old) => ({ ...old, password: next === 'signup' ? old.password : '', code: '' }));
  }

  async function submit(e) {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      if (mode === 'signup') {
        const data = await api('/otp/send', { method: 'POST', body: form });
        setDevCode(data.dev_code || '');
        setForm((old) => ({ ...old, code: '' }));
        setMode('code'); // the form values are kept for the next step
        setNotice({ type: 'info', text: `OTP sent to ${form.email}. Check the spam folder too.` });
      } else if (mode === 'forgot') {
        const data = await api('/forgot-password', { method: 'POST', body: { email: form.email } });
        setDevCode(data.dev_code || '');
        switchMode('reset');
        setNotice({ type: 'info', text: data.message || 'A reset code has been sent.' });
      } else if (mode === 'reset') {
        await api('/reset-password', { method: 'POST', body: form });
        localStorage.removeItem('laf_token');
        setMe(null);
        switchMode('login');
        setNotice({ type: 'success', text: 'Your password has been reset. Please log in.' });
      } else {
        const path = mode === 'login' ? '/login' : '/otp/verify';
        const data = await api(path, { method: 'POST', body: form });
        localStorage.setItem('laf_token', data.token);
        setMe(data.user);
        navigate('/');
      }
    } catch (err) {
      setNotice({ type: 'warn', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  function field(name, label, type, placeholder, extra = {}, hint = '') {
    return (
      <div className="field">
        <label htmlFor={name}>{label} {hint && <span className="hint">{hint}</span>}</label>
        <input id={name} name={name} type={type} placeholder={placeholder} value={form[name]}
               onChange={(e) => setForm({ ...form, [name]: e.target.value })} required {...extra} />
      </div>
    );
  }

  const tab = (value, label, active = mode === value) => (
    <button type="button" className={active ? 'active' : ''} onClick={() => switchMode(value)}>
      {label}
    </button>
  );

  return (
    <section className="page narrow">
      <div className="auth-card">
        <div className="auth-side">
          <span className="eyebrow" style={{ alignSelf: 'flex-start' }}>Campus Noticeboard</span>
          <h2>Lost something? Someone on campus has it.</h2>
          <p>Sign in with your email. We verify it with a one-time password.</p>
          <ul>
            {POINTS.map((text, i) => (
              <li key={text}><b>{i + 1}</b><span>{text}</span></li>
            ))}
          </ul>
        </div>

        <div className="auth-main">
          <div className="auth-tabs">
            {tab('login', 'Log in', ['login', 'forgot', 'reset'].includes(mode))}
            {tab('signup', 'Sign up', mode === 'signup' || mode === 'code')}
          </div>

          {notice && <div className={`alert ${notice.type}`} style={{ marginBottom: 20 }}>{notice.text}</div>}
          {(mode === 'code' || mode === 'reset') && devCode && (
            <div className="alert warn">Email service is not set up. Test code: <b>{devCode}</b></div>
          )}

          <form onSubmit={submit}>
            {mode === 'signup' && field('name', 'Full name', 'text', 'e.g. Aman Verma', { minLength: 2, maxLength: 60 })}
            {mode === 'signup' && field('phone', 'Phone number', 'tel', '10-digit mobile number', { maxLength: 15 })}
            {(mode === 'login' || mode === 'signup' || mode === 'forgot') &&
              field('email', 'Email', 'email', 'you@college.edu')}
            {mode === 'login' && field('password', 'Password', 'password', 'Your password')}
            {mode === 'signup' && field('password', 'Password', 'password', 'Create a password',
              { minLength: 6 }, 'at least 6 characters')}
            {(mode === 'code' || mode === 'reset') && field('code', '6-digit code', 'text', 'e.g. 123456',
              { maxLength: 6, inputMode: 'numeric', autoComplete: 'one-time-code' })}
            {mode === 'reset' && field('password', 'New password', 'password', 'Create a password',
              { minLength: 6 }, 'at least 6 characters')}

            <button type="submit" className="btn btn-primary btn-lg" style={{ width: '100%' }} disabled={busy}>
              {busy ? 'Please wait…' : BUTTONS[mode]}
            </button>
          </form>

          <p style={{ textAlign: 'center', marginTop: 14 }}>
            {mode === 'login' && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => switchMode('forgot')}>
                Forgot password?
              </button>
            )}
            {(mode === 'forgot' || mode === 'reset') && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => switchMode('login')}>
                Back to log in
              </button>
            )}
            {mode === 'code' && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => switchMode('signup')}>
                Change details or resend OTP
              </button>
            )}
          </p>
        </div>
      </div>
    </section>
  );
}