import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { EMOJI, formatDate } from '../utils.js';
import { api } from '../api.js';

const STATUS_LABEL = { open: 'Searching', claimed: 'Matched', returned: 'Returned' };
const TYPES = [['all', 'All'], ['lost', 'Lost'], ['found', 'Found']];
const STATUSES = [['active', 'Active cases'], ['returned', 'Returned'], ['all', 'Show all']];
const STEPS = [
  ['Post the item', 'Add a lost or found item with a photo and the place.'],
  ['Owner claims it', 'The real owner sends a claim and the poster accepts it.'],
  ['Chat and meet', 'Agree on a meeting place in the chat.'],
  ['Hand it over', 'Return the item and close the case.'],
];

export default function Home() {
  const [items, setItems] = useState(null);
  const [stats, setStats] = useState(null);
  const [filters, setFilters] = useState({ type: 'all', status: 'active', q: '' });
  const [error, setError] = useState('');

  useEffect(() => {
    api('/stats').then(setStats).catch(() => {});
  }, []);

  useEffect(() => {
    let ignore = false; // Prevents an older response from replacing a newer one
    api('/items?' + new URLSearchParams(filters))
      .then((d) => { if (!ignore) { setItems(d.items); setError(''); } })
      .catch((e) => { if (!ignore) setError(e.message); });
    return () => { ignore = true; };
  }, [filters]);

  const setFilter = (name, value) => setFilters({ ...filters, [name]: value });

    return (
    <>
      <section className="hero">
        <div className="hero-inner">
          <div className="hero-copy">
            <span className="eyebrow">📌 Campus Lost &amp; Found · Notice Board</span>
            <h1>Lost on campus?<br /><span>We bring it back.</span></h1>
            <p>Post what you lost or found. The real owner claims it, then you chat, meet and hand it over.</p>
            <div className="hero-actions">
              <Link to="/post" className="btn btn-primary btn-lg">+ Report an Item</Link>
              <button type="button" className="btn btn-hero-ghost btn-lg"
                      onClick={() => document.getElementById('items').scrollIntoView()}>Browse Items</button>
            </div>
          </div>
          <div className="hero-stats">
            <div className="hero-stat"><strong>{stats?.active ?? '—'}</strong><span>Active items</span></div>
            <div className="hero-stat"><strong>{stats?.returned ?? '—'}</strong><span>Returned to owners</span></div>
          </div>
        </div>
        <div className="hero-steps">
          {STEPS.map(([title, text], i) => (
            <div key={title} className="step-row">
              <span className="step-num">{i + 1}</span>
              <div><strong>{title}</strong><span>{text}</span></div>
            </div>
          ))}
        </div>
      </section>

      <section className="section" id="items">
        <div className="section-head">
          <div><h2>Browse items</h2><p>If something is yours, open it and claim it.</p></div>
        </div>
        <div className="toolbar">
          <div className="search-box">
            <input type="search" placeholder="Search by item, place or category…"
                   value={filters.q} onChange={(e) => setFilter('q', e.target.value)} />
          </div>
          <div className="segmented">
            {TYPES.map(([value, label]) => (
              <button key={value} type="button" className={filters.type === value ? 'active' : ''}
                      onClick={() => setFilter('type', value)}>{label}</button>
            ))}
          </div>
        </div>
        <div className="chips">
          {STATUSES.map(([value, label]) => (
            <button key={value} type="button" className={`chip ${filters.status === value ? 'active' : ''}`}
                    onClick={() => setFilter('status', value)}>{label}</button>
          ))}
        </div>

        {error && <div className="alert warn">{error}</div>}

        <div className="grid">
          {!items && !error && <div className="loading-wrap"><div className="spinner" /></div>}
          {items?.length === 0 && <div className="empty"><h3>No items found</h3></div>}
          {items?.map((item) => (
            <Link key={item.id} to={`/item/${item.id}`} className="item-card">
              <div className="card-media">
                {item.image ? <img src={item.image} alt={item.title} />
                  : <div className="thumb-fallback">{EMOJI[item.category]}</div>}
                <span className={`badge badge-${item.type}`}>{item.type}</span>
                <span className={`badge status-badge s-${item.status}`}>{STATUS_LABEL[item.status]}</span>
              </div>
              <div className="card-body">
                <span className="cat">{EMOJI[item.category]} {item.category}</span>
                <h3>{item.title}</h3>
                <p className="desc">{item.description}</p>
                <div className="meta"><span>📍 {item.location}</span><span>📅 {formatDate(item.date_text)}</span></div>
                <div className="card-foot">
                  <span className="posted-by">Posted by {item.owner_name}</span>
                  <span className="link">View details →</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}