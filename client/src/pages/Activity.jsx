import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { EMOJI } from '../utils.js';
import { api } from '../api.js';

export default function Activity() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const loggedIn = Boolean(localStorage.getItem('laf_token'));

  useEffect(() => {
    if (loggedIn) api('/my').then(setData).catch((e) => setError(e.message));
  }, [loggedIn]);

  if (!loggedIn) return <Navigate to="/login" />;
  if (!data) return <section className="page"><p>{error || 'Loading…'}</p></section>;

  return (
    <section className="page">
      <h1 className="page-title">My activity</h1>

      <div className="activity-section">
        <h2>Items you posted</h2>
        <div className="activity-list">
          {data.posts.length === 0 && <p>You have not posted any items yet.</p>}
          {data.posts.map((p) => (
            <Link key={p.id} to={`/item/${p.id}`} className="activity-row">
              <div className="activity-thumb">{p.image ? <img src={p.image} alt="" /> : 'EMOJI[p.category]'}</div>
              <div className="activity-info">
                <h3>{p.title}</h3>
                <div className="meta"><span>📍 {p.location}</span><span>{p.type}</span></div>
              </div>
              <div className="activity-side">
                {p.status === 'open' && <span className="pending-pill">{p.pending_claims} pending</span>}
                <span className={`status-pill s-${p.status}`}>{p.status}</span>
              </div>
            </Link>
          ))}
        </div>
      </div>

      <div className="activity-section">
        <h2>Items you claimed</h2>
        <div className="activity-list">
          {data.claims.length === 0 && <p>You have not claimed any items yet.</p>}
          {data.claims.map((c) => (
            <Link key={`${c.item_id}-${c.message}`} to={`/item/${c.item_id}`} className="activity-row">
              <div className="activity-thumb">{EMOJI[c.category]}</div>
              <div className="activity-info">
                <h3>{c.title}</h3>
                <div className="meta"><span>📍 {c.location}</span><span>Posted by {c.owner_name}</span></div>
              </div>
              <div className="activity-side">
                <span className="pending-pill">Claim {c.claim_status}</span>
                <span className={`status-pill s-${c.item_status}`}>{c.item_status}</span>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}