import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { EMOJI, formatDate, timeAgo } from '../utils.js';
import { api } from '../api.js';

const STATUS_LABEL = { open: 'Searching', claimed: 'Matched', returned: 'Returned' };

export default function ItemDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [claimText, setClaimText] = useState('');
  const [chatText, setChatText] = useState('');
  const chatRef = useRef(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => api('/items/' + id).then(setData).catch((e) => setError(e.message)),
    [id]
  );

  // Load the item, then refresh it every 3 seconds
  useEffect(() => {
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [load]);

  // Keep the chat scrolled to the latest message
  useEffect(() => {
    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight;
  }, [data?.messages.length]);

  // Runs an API action and reloads the item
  async function run(path, method = 'POST', body) {
    setError('');
    setBusy(true);
    try {
      await api(path, { method, body });
      await load();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function sendClaim(e) {
    e.preventDefault();
    if (await run(`/items/${id}/claims`, 'POST', { message: claimText.trim() })) setClaimText('');
  }

  async function sendMessage(e) {
    e.preventDefault();
    if (!chatText.trim()) return;
    if (await run(`/items/${id}/messages`, 'POST', { text: chatText.trim() })) setChatText('');
  }

  function saveMeeting(e) {
    e.preventDefault();
    const place = e.target.place.value.trim();
    run(`/claims/${data.acceptedClaim.id}/meeting`, 'POST', { meeting_place: place });
  }

  async function deleteItem() {
    if (!window.confirm('Delete this item? This cannot be undone.')) return;
    try {
      await api('/items/' + id, { method: 'DELETE' });
      navigate('/');
    } catch (e) {
      setError(e.message);
    }
  }

  function markReturned() {
    if (window.confirm('Mark this item as returned and close the case?')) {
      run(`/items/${id}/returned`);
    }
  }

  if (!data) return <section className="page"><p>{error || 'Loading…'}</p></section>;

  const { item, claims, myClaim, acceptedClaim, messages, viewer } = data;
  const other = viewer.isOwner
    ? { name: acceptedClaim?.claimer_name, phone: acceptedClaim?.claimer_phone }
    : item.owner;

  return (
    <section className="page">
      <Link to="/" className="back-link">← Back to all items</Link>
      <div className="detail-layout">
        <article className="detail-card">
          <div className="detail-media">
            {item.image && <img src={item.image} alt={item.title} />}
            <span className={`badge badge-${item.type}`}>{item.type}</span>
          </div>
          <div className="detail-body">
            <div className="detail-title-row">
              <h1>{item.title}</h1>
              <span className={`status-pill s-${item.status}`}>{STATUS_LABEL[item.status]}</span>
            </div>
            <p className="detail-desc">{item.description}</p>
            <div className="info-grid">
              <div><span className="label">Category</span><span className="val">{EMOJI[item.category]} {item.category}</span></div>
              <div><span className="label">Place</span><span className="val">{item.location}</span></div>
              <div><span className="label">Date</span><span className="val">{formatDate(item.date_text)}</span></div>
              <div><span className="label">Posted by</span><span className="val">{item.owner.name}</span></div>
            </div>
          </div>
        </article>

        <div className="detail-side">
          {error && <div className="alert warn">{error}</div>}

          {viewer.isOwner && item.status === 'open' && (
            <>
              <div className="panel">
                <h3>Your post</h3>
                <div className="claim-actions">
                  <Link to={`/edit/${item.id}`} className="btn btn-outline btn-sm">Edit item</Link>
                  <button type="button" className="btn btn-danger btn-sm" onClick={deleteItem}>Delete item</button>
                </div>
              </div>
              <div className="panel">
                <h3>Claims on your item</h3>
                {claims.length === 0 && <p className="panel-sub">No claims yet.</p>}
                <div className="claim-list">
                  {claims.map((c) => (
                    <div key={c.id} className={`claim-card ${c.status}`}>
                      <strong>{c.claimer_name}</strong> <span className="muted small">{timeAgo(c.created_at)}</span>
                      <p className="claim-msg">{c.message}</p>
                      {c.status === 'pending' ? (
                        <div className="claim-actions">
                          <button type="button" className="btn btn-primary btn-sm" onClick={() => run(`/claims/${c.id}/accept`)}>Accept</button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => run(`/claims/${c.id}/reject`)}>Reject</button>
                        </div>
                      ) : <span className="claim-status">{c.status}</span>}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {!viewer.isOwner && item.status === 'open' && (
            <div className="panel claim-cta">
              <h3>Is this yours?</h3>
              {!viewer.id ? (
                <Link to="/login" className="btn btn-primary">Log in to claim this item</Link>
              ) : myClaim?.status === 'pending' ? (
                <p className="panel-sub">Your claim is pending approval.</p>
              ) : (
                <form className="claim-form" onSubmit={sendClaim}>
                  {myClaim?.status === 'rejected' && <p>Your earlier claim was declined. Please add clearer proof.</p>}
                  <textarea value={claimText} onChange={(e) => setClaimText(e.target.value)}
                    placeholder="Share a detail only the owner would know" minLength={5} maxLength={500} required />
                  <button type="submit" className="btn btn-primary" disabled={busy}>
  {busy ? 'Sending…' : 'Yes, this is mine'}
</button>
                </form>
              )}
            </div>
          )}

          {item.status !== 'open' && !viewer.isParticipant && (
            <div className="panel">
              <p>{item.status === 'returned' ? 'This case is closed.' : 'This item is already matched with another person.'}</p>
            </div>
          )}

          {viewer.isParticipant && acceptedClaim && (
            <div className="panel chat-panel">
              <h3>Chat with {other.name}</h3>
              {other.phone && <div className="contact-row"><a href={`tel:${other.phone}`}>📞 {other.phone}</a></div>}

              {item.status === 'claimed' ? (
                <form className="meeting-form" onSubmit={saveMeeting}>
                  <label htmlFor="place">Meeting place</label>
                  <div className="meeting-row">
                    <input id="place" name="place" type="text" key={acceptedClaim.meeting_place}
                      defaultValue={acceptedClaim.meeting_place || ''} minLength={3} maxLength={120} required />
                    <button type="submit" className="btn btn-outline btn-sm">Save</button>
                  </div>
                </form>
              ) : (
                <p>This case is closed. The chat is read-only.</p>
              )}

              <div className="chat-messages" ref={chatRef}>
                {messages.length === 0 && <div className="chat-empty">No messages yet.</div>}
                {messages.map((m) => (
                  <div key={m.id} className={`bubble ${m.sender_id === viewer.id ? 'mine' : ''}`}>{m.text}</div>
                ))}
              </div>

              {item.status === 'claimed' && (
                <form className="chat-form" onSubmit={sendMessage}>
                 <textarea
  value={chatText}
  onChange={(e) => setChatText(e.target.value)}
  onKeyDown={(e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!busy) e.target.form.requestSubmit();
    }
  }}
  placeholder="Type a message…"
  rows="1"
  maxLength={1000}
/>
                  <button type="submit" className="btn btn-primary">Send</button>
                </form>
              )}

              {viewer.isOwner && item.status === 'claimed' && (
                <button type="button" className="btn btn-success btn-sm" onClick={markReturned}>Mark as returned</button>
              )}
            </div>
          )}
                    {item.status === 'returned' && (
            <div className="panel">
              <h3>🎉 Case Closed</h3>
              <p className="panel-sub">This item is back with its owner.</p>

              <div className="alert success" style={{ marginTop: 14 }}>
                <span>✅</span>
                <span>The handover is complete. Thank you for helping your campus community.</span>
              </div>

              {acceptedClaim?.meeting_place && (
                <div className="meeting-display" style={{ marginTop: 12 }}>
                  <span className="label">Handover place</span>
                  <strong>📍 {acceptedClaim.meeting_place}</strong>
                </div>
              )}

              <div className="claim-actions">
                <Link to="/" className="btn btn-outline btn-sm">Browse items</Link>
                <Link to="/post" className="btn btn-primary btn-sm">+ Pin a Notice</Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}