import { Link, NavLink } from 'react-router-dom';
import { api } from '../api.js';

export default function Header({ me, setMe }) {
  async function logout() {
    await api('/logout', { method: 'POST' }).catch(() => { });
    localStorage.removeItem('laf_token');
    setMe(null);
  }

  return (
    <div className="header-inner">
      <Link to="/" className="brand">
        <span className="brand-mark">📌</span>
<span>Campus<em>Noticeboard</em><small>Lost &amp; Found Portal</small></span>
      </Link>
      <nav className="nav">
        <NavLink to="/" end>Home</NavLink>
        <NavLink to="/activity">My Activity</NavLink>
        <Link to="/post" className="btn btn-primary btn-sm">Post Item</Link>
        {me ? (
          <>
            <span className="user-chip">
  <span className="avatar">{me.name.trim().charAt(0).toUpperCase()}</span>
  {me.name.split(' ')[0]}
</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={logout}>Logout</button>
          </>
        ) : (
          <Link to="/login" className="btn btn-outline btn-sm">Login</Link>
        )}
      </nav>
    </div>
  );
}