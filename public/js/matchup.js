// The matchup (two places + a start date) is the app's only configuration.
// Format is shared with the scoreboard: ?a=Name|lat|lon&b=Name|lat|lon&since=YYYY-MM-DD
// Precedence: share link in the URL → last matchup on this device → none (ask).

const STORE_KEY = 'scoreboard.matchup';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

const round4 = (v) => Math.round(v * 1e4) / 1e4;
export const encodeCity = (c) => `${c.name}|${round4(c.lat)}|${round4(c.lon)}`;

export function decodeCity(s) {
  if (!s) return null;
  const [name, lat, lon] = s.split('|');
  const la = Number(lat), lo = Number(lon);
  if (!name || !Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
  return { name: name.slice(0, 80), lat: la, lon: lo };
}

const validSince = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

export function fromParams(params) {
  const a = decodeCity(params.get('a')), b = decodeCity(params.get('b'));
  if (!a || !b) return null;
  const since = params.get('since');
  return { a, b, since: validSince(since) ? since : defaultSince() };
}

export function defaultSince() {
  if (typeof window.TwoSkies?.defaultSince === 'function') return window.TwoSkies.defaultSince();
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

export function toParams(m) {
  return new URLSearchParams({ a: encodeCity(m.a), b: encodeCity(m.b), since: m.since });
}

export function initialMatchup() {
  const fromUrl = fromParams(new URLSearchParams(location.search));
  if (fromUrl) return { matchup: fromUrl, fromLink: true };
  try {
    const saved = fromParams(new URLSearchParams(store.get(STORE_KEY) || ''));
    if (saved) return { matchup: saved, fromLink: false };
  } catch { /* ignore */ }
  return { matchup: null, fromLink: false };
}

export function shareUrl(m) {
  const url = new URL(location.href);
  url.search = toParams(m).toString();
  url.hash = 'scoreboard';
  return url.toString();
}

export function sameCity(x, y) { return !!x && !!y && encodeCity(x) === encodeCity(y); }

/** Persist + reflect in the address bar + tell everyone (scoreboard listens). */
export function commitMatchup(m) {
  store.set(STORE_KEY, toParams(m).toString());
  const url = new URL(location.href);
  url.search = toParams(m).toString();
  history.replaceState(null, '', url);
  document.dispatchEvent(new CustomEvent('twoskies:matchup', { detail: m }));
}

/** "Gray Court, SC" → { short: 'Gray Court', region: 'SC' } */
export function splitName(name) {
  const i = name.indexOf(',');
  return i < 0 ? { short: name, region: '' } : { short: name.slice(0, i).trim(), region: name.slice(i + 1).trim() };
}
