import { useEffect, useState } from 'react';

export default function Toast() {
  const [text, setText] = useState('');

  useEffect(() => {
    let timer;
    function show(e) {
      setText(e.detail);
      clearTimeout(timer);
      timer = setTimeout(() => setText(''), 3000);
    }
    window.addEventListener('toast', show);
    return () => window.removeEventListener('toast', show);
  }, []);

  return <div id="toast" className={text ? 'show' : ''}>{text}</div>;
}