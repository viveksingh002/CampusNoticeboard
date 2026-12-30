import { useEffect, useState } from 'react';
import { Routes, Route } from 'react-router-dom';
import Header from './components/Header.jsx';
import Home from './pages/Home.jsx';
import Login from './pages/Login.jsx';
import PostItem from './pages/PostItem.jsx';
import ItemDetail from './pages/ItemDetail.jsx';
import Activity from './pages/Activity.jsx';
import Toast from './components/Toast.jsx';
import { api } from './api.js';

export default function App() {
  const [me, setMe] = useState(null);

  useEffect(() => {
    api('/me').then((d) => setMe(d.user)).catch(() => {});
  }, []);

  return (
    <>
      <header id="site-header">
        <Header me={me} setMe={setMe} />
      </header>
      <main id="app">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login setMe={setMe} />} />
          <Route path="/post" element={<PostItem key="new" />} />
          <Route path="/edit/:id" element={<PostItem key="edit" />} />
          <Route path="/activity" element={<Activity />} />
          <Route path="/item/:id" element={<ItemDetail />} />
        </Routes>
      </main>
      <footer className="site-footer">
      
  <div className="footer-inner">
    <span>📌 Campus Noticeboard · Lost &amp; Found</span>
<span>Pin it · Claim it · Chat · Meet · Return</span>
  </div>
</footer>
    </>
  );
}
<Toast />