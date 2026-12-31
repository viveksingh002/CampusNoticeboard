function showSuccess(path, method) {
  const messages = [
    [/^\/(login|otp\/verify)$/, 'Welcome!'],
    [/^\/logout$/, 'You have been logged out.'],
    [/^\/items$/, 'Item posted successfully.'],
    [/^\/items\/\d+$/, method === 'DELETE' ? 'Item deleted.' : 'Changes saved.'],
    [/\/claims$/, 'Claim sent successfully.'],
    [/\/accept$/, 'Claim accepted.'],
    [/\/reject$/, 'Claim rejected.'],
    [/\/meeting$/, 'Meeting place saved.'],
    [/\/returned$/, 'Item marked as returned.'],
  ];
  const match = messages.find(([pattern]) => pattern.test(path));
  if (match) window.dispatchEvent(new CustomEvent('toast', { detail: match[1] }));
}

export async function api(path, options = {}) {
  const headers = {};
  const token = localStorage.getItem('laf_token');
  if (token) headers.Authorization = 'Bearer ' + token;
  if (options.body) headers['Content-Type'] = 'application/json';

  const res = await fetch('/api' + path, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');

  if (options.method && !data.new_user) showSuccess(path, options.method);
  return data;
}