import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { EMOJI } from '../utils.js';

const TYPES = [
  ['lost', '😟', 'I lost this item', 'I am looking for my item.'],
  ['found', '🤝', 'I found this item', 'I have an item and want to return it.'],
];

const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD

// Resizes and compresses the photo before upload
async function shrinkImage(file) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82);
}

export default function PostItem() {
  const { id } = useParams(); // Edit mode if an id is present
  const navigate = useNavigate();
  const fileRef = useRef(null);
  const [form, setForm] = useState({
    type: 'lost', title: '', category: 'Electronics',
    date_text: today, location: '', description: '', image: null,
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    api('/items/' + id).then((d) => setForm(d.item)).catch((e) => setError(e.message));
  }, [id]);

  if (!localStorage.getItem('laf_token')) return <Navigate to="/login" />;

  const back = id ? `/item/${id}` : '/';

  function change(e) {
    setForm({ ...form, [e.target.name]: e.target.value });
  }

  async function pickPhoto(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const image = await shrinkImage(file);
      setForm((old) => ({ ...old, image }));
    } catch {
      setError('Unable to read this image. Please choose another photo.');
    }
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await api(id ? '/items/' + id : '/items', {
        method: id ? 'PUT' : 'POST',
        body: form,
      });
      navigate('/item/' + data.item.id);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <section className="page narrow">
      <Link to={back} className="back-link">← {id ? 'Back to item' : 'Back to home'}</Link>
      <h1 className="page-title">{id ? 'Edit your post' : 'Report a lost or found item'}</h1>
      <p className="page-sub">Give clear details. A photo and the exact place help the real owner find it fast.</p>

      <form className="form-card" onSubmit={submit}>
        {error && <div className="alert warn">{error}</div>}

        <div className="field">
          <label>What happened?</label>
          <div className="type-toggle">
            {TYPES.map(([value, emoji, title, text]) => (
              <div key={value} style={{ display: 'contents' }}>
                <input type="radio" name="type" id={`type-${value}`} value={value}
                       checked={form.type === value} onChange={change} />
                <label className={`type-option t-${value}`} htmlFor={`type-${value}`}>
                  <span className="emoji">{emoji}</span>
                  <span><strong>{title}</strong><span>{text}</span></span>
                </label>
              </div>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="title">Item title</label>
          <input id="title" name="title" type="text" value={form.title} onChange={change}
                 placeholder="e.g. Black laptop bag with blue keychain"
                 minLength={3} maxLength={80} required />
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="category">Category</label>
            <select id="category" name="category" value={form.category} onChange={change}>
              {Object.entries(EMOJI).map(([name, emoji]) => (
                <option key={name} value={name}>{emoji} {name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="date_text">Date <span className="hint">when it was lost / found</span></label>
            <input id="date_text" name="date_text" type="date" value={form.date_text}
                   onChange={change} max={today} required />
          </div>
        </div>

        <div className="field">
          <label htmlFor="location">Place <span className="hint">where it was lost / found</span></label>
          <input id="location" name="location" type="text" value={form.location} onChange={change}
                 placeholder="e.g. Central Library, 2nd floor" minLength={2} maxLength={100} required />
        </div>

        <div className="field">
          <label htmlFor="description">Description</label>
          <textarea id="description" name="description" value={form.description} onChange={change}
                    placeholder="Colour, brand, marks, what is inside… Add enough detail so the real owner can prove it is theirs."
                    minLength={10} maxLength={1000} required />
        </div>

        <div className="field">
          <label>Photo <span className="hint">optional, but very helpful</span></label>
          <div className="upload-zone">
            <div className="upload-preview">
              {form.image ? <img src={form.image} alt="Preview" /> : '📷'}
            </div>
            <div className="upload-actions">
              <button type="button" className="btn btn-outline btn-sm"
                      onClick={() => fileRef.current.click()}>Choose photo</button>
              {form.image && (
                <button type="button" className="btn btn-ghost btn-sm"
                        onClick={() => setForm({ ...form, image: null })}>Remove photo</button>
              )}
              <span className="muted small">JPG, PNG or WEBP. It will be resized automatically.</span>
            </div>
            <input ref={fileRef} type="file" accept="image/*" onChange={pickPhoto} hidden />
          </div>
        </div>

        <div className="form-actions">
          <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>
            {busy ? 'Saving…' : id ? 'Save changes' : 'Post item'}
          </button>
          <Link to={back} className="btn btn-ghost">Cancel</Link>
        </div>
      </form>
    </section>
  );
}