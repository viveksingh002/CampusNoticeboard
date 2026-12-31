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
  login: 'Login',
  register: 'Create account',
  forgot: 'Send reset code',
  reset: 'Reset password',
};

export default function Login({ setMe }) {
  const [mode, setMode] = useState('login'); // 'login' | 'register' | 'forgot' | 'reset'
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '', code: '' });
  const [notice, setNotice] = useState(null); // { type, text }
  const [devCode, setDevCode] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  function switchMode(next) {
    setMode(next);
    setNotice(null);
    setForm((old) => ({ ...old, password: '', code: '' }));
  }

  async function submit(e) {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      if (mode === 'forgot') {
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
        const data = await api('/' + mode, { method: 'POST', body: form });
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
          <p>Create a free account with your college email and phone number.</p>
          <ul>
            {POINTS.map((text, i) => (
              <li key={text}><b>{i + 1}</b><span>{text}</span></li>
            ))}
          </ul>
        </div>

        <div className="auth-main">
          <div className="auth-tabs">
            {tab('login', 'Login')}
            {tab('register', 'Create account')}
            {tab('forgot', 'Forgot password?', mode === 'forgot' || mode === 'reset')}
          </div>

          {notice && <div className={`alert ${notice.type}`}>{notice.text}</div>}
          {mode === 'reset' && devCode && (
            <div className="alert warn">Email service is not set up. Test code: <b>{devCode}</b></div>
          )}

          <form onSubmit={submit}>
            {mode === 'register' && field('name', 'Full name', 'text', 'e.g. Aman Verma', { minLength: 2, maxLength: 60 })}

            {mode === 'register' ? (
              <div className="field-row">
                {field('email', 'College email', 'email', 'you@college.edu')}
                {field('phone', 'Phone number', 'tel', '10-digit mobile number', { maxLength: 15 })}
              </div>
            ) : mode !== 'reset' && field('email', 'Email', 'email', 'you@college.edu')}

            {mode === 'reset' && field('code', '6-digit code', 'text', 'e.g. 123456', { maxLength: 6 })}

            {mode === 'login' && field('password', 'Password', 'password', 'Your password')}
            {(mode === 'register' || mode === 'reset') && field('password',
              mode === 'reset' ? 'New password' : 'Password', 'password', 'Create a password',
              { minLength: 6 }, 'at least 6 characters')}

            <button type="submit" className="btn btn-primary btn-lg" style={{ width: '100%' }} disabled={busy}>
              {busy ? 'Please wait…' : BUTTONS[mode]}
            </button>
          </form>

          <p className="demo-note">
            {/* {mode === 'login' && <>Just looking around? Demo account: <code>demo@college.edu</code> / <code>demo1234</code></>} */}
            {mode === 'register' && 'Your phone number is shown only to the other person after a claim is accepted.'}
            {(mode === 'forgot' || mode === 'reset') && 'We will email you a 6-digit code. It works for 10 minutes.'}
          </p>
        </div>
      </div>
    </section>
  );
}