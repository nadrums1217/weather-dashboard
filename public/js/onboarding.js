// First-run welcome, Share button and one-time coach marks.
// Share-link logic belongs to the scoreboard work: if it defines
// window.TwoSkies.share() or window.TwoSkies.getShareUrl(), we use it.

const KEY_WELCOME = 'ts-welcome-v1';
const KEY_COACH_SHARE = 'ts-coach-share-v1';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

window.TwoSkies = window.TwoSkies || {};

export async function share(matchupLabel, notify) {
  const api = window.TwoSkies;
  try {
    if (typeof api.share === 'function') return await api.share();
    const url = typeof api.getShareUrl === 'function' ? await api.getShareUrl() : location.href.split('#')[0];
    const data = { title: `${matchupLabel} · Two Skies`, text: `Weather and daylight for ${matchupLabel}`, url };
    if (navigator.share && (!navigator.canShare || navigator.canShare(data))) { await navigator.share(data); return; }
    await navigator.clipboard.writeText(url);
    notify('Link copied. Send it to anyone who should see this matchup.');
  } catch (err) {
    if (err && err.name === 'AbortError') return; // user closed the share sheet
    notify('Couldn’t share from this browser. Copy the address bar instead.');
  }
}

export function setupOnboarding({ cities, onShare }) {
  const dlg = document.querySelector('[data-welcome]');
  const shareBtn = document.querySelector('[data-share]');
  const slides = [...dlg.querySelectorAll('.wl-slide')];
  const dots = [...dlg.querySelectorAll('.wl-dot')];
  const next = dlg.querySelector('[data-wl-next]');
  const back = dlg.querySelector('[data-wl-back]');
  let i = 0;

  dlg.querySelector('[data-wl-cities]').innerHTML = cities.map((c, n) =>
    `<span class="wl-city wl-city-${n ? 'two' : 'one'}"><b>${c.name}</b>${c.region}</span>`).join('<span class="wl-vs">vs</span>');

  const go = (to) => {
    i = Math.max(0, Math.min(slides.length - 1, to));
    slides.forEach((s, n) => { s.classList.toggle('is-active', n === i); s.setAttribute('aria-hidden', String(n !== i)); s.inert = n !== i; });
    dots.forEach((d, n) => { d.classList.toggle('is-active', n === i); d.setAttribute('aria-current', n === i ? 'step' : 'false'); });
    dlg.style.setProperty('--step', i);
    back.hidden = i === 0;
    const last = i === slides.length - 1;
    next.textContent = last ? 'Explore' : 'Next';
    dlg.querySelector('[data-wl-share]').hidden = !last;
  };

  const close = () => {
    store.set(KEY_WELCOME, '1');
    if (reduceMotion()) { dlg.close(); afterClose(); return; }
    dlg.classList.add('is-closing');
    setTimeout(() => { dlg.close(); dlg.classList.remove('is-closing'); afterClose(); }, 320);
  };
  const afterClose = () => setTimeout(() => coach(shareBtn, KEY_COACH_SHARE,
    'Share this matchup', 'Send the link to family so you both see the same cities and score.'), 500);

  next.addEventListener('click', () => (i === slides.length - 1 ? close() : go(i + 1)));
  back.addEventListener('click', () => go(i - 1));
  dots.forEach((d, n) => d.addEventListener('click', () => go(n)));
  dlg.querySelector('[data-wl-skip]').addEventListener('click', close);
  dlg.querySelector('[data-wl-share]').addEventListener('click', () => { store.set(KEY_COACH_SHARE, '1'); close(); onShare(); });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') go(i + 1);
    if (e.key === 'ArrowLeft') go(i - 1);
  });
  // swipe between slides
  let sx = null;
  dlg.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
  dlg.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx; sx = null;
    if (Math.abs(dx) > 50) go(i + (dx < 0 ? 1 : -1));
  });

  shareBtn.addEventListener('click', () => { store.set(KEY_COACH_SHARE, '1'); shareBtn.classList.remove('is-coached'); dismissCoach(); onShare(); });
  document.querySelectorAll('[data-open-welcome]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); open(); }));

  const open = () => { go(0); dlg.showModal(); next.focus({ preventScroll: true, focusVisible: false }); };
  const params = new URLSearchParams(location.search);
  const forced = params.has('welcome');
  // Someone arriving from a shared matchup link came to see that scoreboard:
  // don't cover it with the welcome. They can still open it from the footer.
  const fromShareLink = params.has('a') && params.has('b');
  if (forced || (!fromShareLink && !store.get(KEY_WELCOME))) setTimeout(open, 350);
  else setTimeout(() => coach(shareBtn, KEY_COACH_SHARE, 'Share this matchup', 'Send the link to family so you both see the same cities and score.'), 1500);
}

// ---------------------------------------------------------------- coach marks

let activeCoach = null;
function dismissCoach() {
  if (!activeCoach) return;
  const c = activeCoach; activeCoach = null;
  c.classList.remove('show');
  setTimeout(() => c.remove(), 250);
  window.removeEventListener('resize', c._place);
}

/** Show a one-time tooltip anchored to `target`. */
export function coach(target, key, title, body) {
  if (!target || store.get(key) || activeCoach) return;
  const tip = document.createElement('div');
  tip.className = 'coach';
  tip.setAttribute('role', 'dialog');
  tip.setAttribute('aria-label', title);
  tip.innerHTML = `<span class="coach-arrow" aria-hidden="true"></span>
    <p class="coach-title">${title}</p><p class="coach-body">${body}</p>
    <button type="button" class="coach-ok">Got it</button>`;
  document.body.appendChild(tip);
  target.classList.add('is-coached');
  const place = () => {
    const r = target.getBoundingClientRect();
    const w = tip.offsetWidth;
    const left = Math.min(window.innerWidth - w - 12, Math.max(12, r.left + r.width / 2 - w / 2));
    tip.style.left = `${left}px`;
    tip.style.top = `${r.bottom + 12}px`;
    tip.style.setProperty('--arrow-x', `${r.left + r.width / 2 - left}px`);
  };
  tip._place = place;
  place();
  window.addEventListener('resize', place);
  requestAnimationFrame(() => tip.classList.add('show'));
  activeCoach = tip;
  const done = () => { store.set(key, '1'); target.classList.remove('is-coached'); dismissCoach(); };
  tip.querySelector('.coach-ok').addEventListener('click', done);
  tip.querySelector('.coach-ok').focus({ preventScroll: true, focusVisible: false });
  tip.addEventListener('keydown', (e) => e.key === 'Escape' && done());
}
