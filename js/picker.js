// City search field backed by Open-Meteo's free geocoding API.
// Produces cities in the shared matchup format: { name: 'Gray Court, SC', lat, lon }.

const US_STATES = { Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY', 'District of Columbia': 'DC' };

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function placeName(r) {
  if (r.country_code === 'US' && US_STATES[r.admin1]) return `${r.name}, ${US_STATES[r.admin1]}`;
  if (r.country_code === 'US') return `${r.name}, ${r.admin1 || 'US'}`;
  return `${r.name}, ${r.country || r.admin1 || ''}`.replace(/, $/, '');
}

function detail(r, q) {
  // When someone searches by ZIP or postal code, echo the code they typed so the match is obvious.
  const code = /^\d/.test(q) && (r.postcodes || []).find((c) => c.toLowerCase().startsWith(q.toLowerCase()));
  return [r.admin2, r.country_code === 'US' ? r.admin1 : r.country, code].filter(Boolean).join(' · ');
}

const cache = new Map();
async function search(q, signal) {
  const key = q.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en&format=json`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  const data = await res.json();
  const out = (data.results || []).map((r) => ({
    name: placeName(r), detail: detail(r, q), lat: +r.latitude.toFixed(4), lon: +r.longitude.toFixed(4),
  }));
  cache.set(key, out);
  return out;
}

let uid = 0;
/**
 * Mount a city field into `host`.
 * opts: { label, slot: 'one' | 'two', value?: city, onChange(city|null) }
 */
export function cityField(host, { label, slot, value = null, onChange }) {
  const id = `city-${++uid}`;
  host.innerHTML = `
    <label class="cf-label" for="${id}"><i class="cf-dot cf-${slot}"></i>${esc(label)}</label>
    <div class="cf-box">
      <svg class="cf-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <svg class="cf-pin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>
      <input id="${id}" class="cf-input" type="search" autocomplete="off" enterkeyhint="search" spellcheck="false"
        placeholder="City, town or ZIP code" role="combobox" aria-expanded="false" aria-controls="${id}-list" aria-autocomplete="list">
      <button class="cf-clear" type="button" aria-label="Change ${esc(label)}" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </div>
    <ul class="cf-list" id="${id}-list" role="listbox" hidden></ul>
    <p class="cf-status" aria-live="polite"></p>`;
  const input = host.querySelector('input');
  const list = host.querySelector('.cf-list');
  const status = host.querySelector('.cf-status');
  const clear = host.querySelector('.cf-clear');
  let results = [], active = -1, timer, ctrl, current = value;

  const setValue = (city, { silent } = {}) => {
    current = city;
    host.classList.toggle('is-set', !!city);
    input.value = city ? city.name : '';
    input.readOnly = !!city;
    clear.hidden = !city;
    closeList();
    if (!silent) onChange?.(city);
  };
  const closeList = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
  const highlight = (i) => {
    active = i;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    if (i >= 0) input.setAttribute('aria-activedescendant', `${id}-opt-${i}`); else input.removeAttribute('aria-activedescendant');
  };
  const show = (items) => {
    results = items;
    list.innerHTML = items.map((r, i) => `<li id="${id}-opt-${i}" role="option" aria-selected="false" data-i="${i}" style="--i:${i}">
      <b>${esc(r.name)}</b><small>${esc(r.detail)}</small></li>`).join('');
    list.hidden = !items.length;
    input.setAttribute('aria-expanded', String(!!items.length));
    status.textContent = items.length ? '' : /^\d/.test(input.value.trim()) ? 'No place found for that code. Try the town name instead.' : 'No places found. Try a nearby town or add the state.';
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { show([]); status.textContent = ''; return; }
    status.textContent = 'Searching…';
    timer = setTimeout(async () => {
      ctrl?.abort(); ctrl = new AbortController();
      try { show(await search(q, ctrl.signal)); }
      catch (e) { if (e.name !== 'AbortError') status.textContent = 'Search isn’t working right now. Check your connection.'; }
    }, 220);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { highlight(Math.min(results.length - 1, active + 1)); e.preventDefault(); }
    if (e.key === 'ArrowUp') { highlight(Math.max(0, active - 1)); e.preventDefault(); }
    if (e.key === 'Enter') { e.preventDefault(); setValue(results[Math.max(0, active)]); }
    if (e.key === 'Escape') { e.stopPropagation(); closeList(); }
  });
  input.addEventListener('click', () => { if (current) { setValue(null); input.focus(); } });
  list.addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus in the input
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (li) setValue(results[+li.dataset.i]);
  });
  input.addEventListener('blur', () => setTimeout(closeList, 120));
  clear.addEventListener('click', () => { setValue(null); input.focus(); });

  setValue(value, { silent: true });
  return {
    get value() { return current; },
    set(city) { setValue(city, { silent: true }); },
    focus() { input.focus(); },
  };
}
