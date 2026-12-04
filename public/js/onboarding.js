// First-run welcome (which is also where you pick your two places), the
// "Change places" sheet, the Share button and one-time coach marks.

import { cityField } from './picker.js';
import { sameCity } from './matchup.js';

const KEY_WELCOME = 'ts-welcome-v1';
const KEY_COACH_SHARE = 'ts-coach-share-v1';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

window.TwoSkies = window.TwoSkies || {};

export async function share(matchupLabel, fallbackUrl, notify) {
  const api = window.TwoSkies;
  try {
    if (typeof api.share === 'function') return await api.share();
    const url = typeof api.getShareUrl === 'function' ? await api.getShareUrl() : fallbackUrl;
    const data = { title: `${matchupLabel} · Two Skies`, text: `Weather, daylight and a running score for ${matchupLabel}`, url };
    if (navigator.share && (!navigator.canShare || navigator.canShare(data))) { await navigator.share(data); return; }
    await navigator.clipboard.writeText(url);
    notify('Link copied. Anyone who opens it sees this matchup and its score.');
  } catch (err) {
    if (err && err.name === 'AbortError') return; // user closed the share sheet
    notify('Couldn’t share from this browser. Copy the address bar instead.');
  }
}

/**
 * opts: { getMatchup(), onCommit(a, b), onShare(), fromLink }
 */
export function setupOnboarding(opts) {
  const dlg = document.querySelector('[data-welcome]');
  const shareBtn = document.querySelector('[data-share]');
  const slides = [...dlg.querySelectorAll('.wl-slide')];
  const dots = [...dlg.querySelectorAll('.wl-dot')];
  const dotsWrap = dlg.querySelector('.wl-dots');
  const next = dlg.querySelector('[data-wl-next]');
  const back = dlg.querySelector('[data-wl-back]');
  const skip = dlg.querySelector('[data-wl-skip]');
  const shareNow = dlg.querySelector('[data-wl-share]');
  const hint = dlg.querySelector('[data-wl-hint]');
  let i = 0;
  let mode = 'tour'; // 'first' | 'tour' | 'edit'

  const draft = { a: null, b: null };
  const ready = () => draft.a && draft.b && !sameCity(draft.a, draft.b);
  const updateNext = () => {
    if (i !== 0) return;
    next.disabled = !ready();
    hint.textContent = draft.a && draft.b && sameCity(draft.a, draft.b) ? 'Pick two different places.'
      : ready() ? '' : 'Pick two places to compare. You can change them any time.';
  };
  const fields = {};
  fields.a = cityField(dlg.querySelector('[data-field-a]'), {
    label: 'First place', slot: 'one',
    onChange: (c) => { draft.a = c; updateNext(); if (c && !draft.b) setTimeout(() => fields.b.focus(), 50); },
  });
  fields.b = cityField(dlg.querySelector('[data-field-b]'), {
    label: 'Second place', slot: 'two',
    onChange: (c) => { draft.b = c; updateNext(); },
  });

  const lastIndex = () => (mode === 'edit' ? 0 : slides.length - 1);
  const go = (to) => {
    if (to > 0 && !ready()) return;
    i = Math.max(0, Math.min(lastIndex(), to));
    slides.forEach((s, n) => { s.classList.toggle('is-active', n === i); s.setAttribute('aria-hidden', String(n !== i)); s.inert = n !== i; });
    dots.forEach((d, n) => { d.classList.toggle('is-active', n === i); d.setAttribute('aria-current', n === i ? 'step' : 'false'); });
    dlg.style.setProperty('--step', i);
    dlg.dataset.step = i;
    back.hidden = i === 0;
    const last = i === lastIndex();
    next.textContent = mode === 'edit' ? 'Save' : last ? 'Explore' : 'Next';
    next.disabled = false;
    shareNow.hidden = !(last && mode !== 'edit');
    updateNext();
  };

  const commitDraft = () => {
    const cur = opts.getMatchup();
    if (ready() && !(cur && sameCity(cur.a, draft.a) && sameCity(cur.b, draft.b))) opts.onCommit(draft.a, draft.b);
  };
  const shareTip = () => coach(shareBtn, KEY_COACH_SHARE, 'Share this matchup', 'Send the link to family so you all see the same places and the same score.');

  const close = ({ commit }) => {
    if (commit) commitDraft();
    if (!opts.getMatchup()) return; // never leave the user with nothing to look at
    const wasEdit = mode === 'edit';
    if (!wasEdit) store.set(KEY_WELCOME, '1');
    const done = () => { dlg.close(); dlg.classList.remove('is-closing'); if (!wasEdit) setTimeout(shareTip, 600); };
    if (reduceMotion()) return done();
    dlg.classList.add('is-closing');
    setTimeout(done, 320);
  };

  next.addEventListener('click', () => (i === lastIndex() ? close({ commit: true }) : go(i + 1)));
  back.addEventListener('click', () => go(i - 1));
  dots.forEach((d, n) => d.addEventListener('click', () => go(n)));
  skip.addEventListener('click', () => close({ commit: mode !== 'edit' }));
  shareNow.addEventListener('click', () => { store.set(KEY_COACH_SHARE, '1'); close({ commit: true }); setTimeout(opts.onShare, 400); });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close({ commit: false }); });
  dlg.addEventListener('keydown', (e) => {
    if (e.target.matches('input')) return;
    if (e.key === 'ArrowRight') go(i + 1);
    if (e.key === 'ArrowLeft') go(i - 1);
  });
  let sx = null;
  dlg.addEventListener('touchstart', (e) => { if (e.target.closest('.cf')) return; sx = e.touches[0].clientX; }, { passive: true });
  dlg.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx; sx = null;
    if (Math.abs(dx) > 50) go(i + (dx < 0 ? 1 : -1));
  });

  const open = (m) => {
    mode = m;
    dlg.dataset.mode = m;
    const cur = opts.getMatchup();
    draft.a = cur?.a || null; draft.b = cur?.b || null;
    fields.a.set(draft.a); fields.b.set(draft.b);
    skip.hidden = !cur;
    skip.textContent = m === 'edit' ? 'Cancel' : 'Skip';
    dotsWrap.hidden = m === 'edit';
    dlg.querySelector('[data-wl-eyebrow]').textContent = m === 'edit' ? 'Change places' : 'Welcome to Two Skies';
    dlg.querySelector('[data-wl-title0]').textContent = m === 'edit' ? 'Pick two places' : 'Two places, one glance';
    go(0);
    if (!dlg.open) dlg.showModal();
    // Focus the sheet itself (not a button) so no focus ring shows on touch devices.
    if (!draft.a && matchMedia('(pointer: fine)').matches) fields.a.focus(); else dlg.focus({ preventScroll: true });
  };

  shareBtn.addEventListener('click', () => { store.set(KEY_COACH_SHARE, '1'); shareBtn.classList.remove('is-coached'); dismissCoach(); opts.onShare(); });
  document.querySelectorAll('[data-open-welcome]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); open('tour'); }));
  document.querySelectorAll('[data-change-places]').forEach((b) => b.addEventListener('click', () => open('edit')));

  const params = new URLSearchParams(location.search);
  if (!opts.getMatchup()) setTimeout(() => open('first'), 250);
  else if (params.has('welcome') || (!opts.fromLink && !store.get(KEY_WELCOME))) setTimeout(() => open('tour'), 350);
  else if (!opts.fromLink) setTimeout(shareTip, 1500);

  return { open };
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
