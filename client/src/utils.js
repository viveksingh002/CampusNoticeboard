export const EMOJI = {
  'Electronics': '💻', 'ID Card': '🪪', 'Books & Notes': '📚', 'Bag': '🎒',
  'Wallet': '👛', 'Keys': '🔑', 'Clothing': '🧥', 'Accessories': '🎧', 'Other': '📦',
};

export function formatDate(value) {
  if (!value) return '';
  return new Date(value + 'T00:00:00').toLocaleDateString('en-IN',
    { day: 'numeric', month: 'short', year: 'numeric' });
}

export function timeAgo(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}