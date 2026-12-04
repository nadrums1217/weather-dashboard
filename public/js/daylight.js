// Daylight visualizer: today's sun path plus a year-long daylight ribbon with a scrubber.
import { sunAltitude, sunTimes, minutesOfDay, zonedTimeToUtc, zonedParts } from './solar.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (name, attrs = {}, parent) => {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (t) => 1 - Math.pow(1 - t, 3);

export const fmtDuration = (ms, { seconds = false } = {}) => {
  const neg = ms < 0;
  let s = Math.round(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const parts = [];
  if (h) parts.push(`${h}h`);
  if (m || (!h && !(seconds && s))) parts.push(`${m}m`);
  if (seconds && !h && s) parts.push(`${s}s`);
  return (neg ? '−' : '') + parts.join(' ');
};

const ALT_MIN = -24;
const ALT_MAX = 80;
const SAMPLES = 145; // every 10 minutes

/** Precompute a year of sun events (local clock minutes) for a city. */
export function buildYear(city, year) {
  const start = Date.UTC(year, 0, 1);
  const days = Math.round((Date.UTC(year + 1, 0, 1) - start) / 864e5);
  const rows = [];
  for (let i = 0; i < days; i++) {
    const dt = new Date(start + i * 864e5);
    const noon = zonedTimeToUtc(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), 12, 0, city.tz);
    const t = sunTimes(noon, city.lat, city.lng);
    // Near the poles an event may not happen at all (midnight sun / polar night):
    // treat it as all-day light or all-day dark so the charts stay drawable.
    const up = t.noonAltitude > 0;
    const m = (ms, isRise) => (Number.isFinite(ms) ? minutesOfDay(ms, city.tz) : up ? (isRise ? 0 : 1440) : 720);
    rows.push({
      date: dt, noonUtc: noon, times: t,
      sunrise: m(t.sun.rise, true), sunset: m(t.sun.set, false),
      civilDawn: m(t.civil.rise, true), civilDusk: m(t.civil.set, false),
      nautDawn: m(t.nautical.rise, true), nautDusk: m(t.nautical.set, false),
      astroDawn: m(t.astronomical.rise, true), astroDusk: m(t.astronomical.set, false),
      dayLength: Number.isFinite(t.dayLengthMs) ? t.dayLengthMs : up ? 864e5 : 0, noonAlt: t.noonAltitude,
    });
  }
  return rows;
}

function altitudeSamples(city, row) {
  const p = zonedParts(row.noonUtc, city.tz);
  const midnight = zonedTimeToUtc(p.year, p.month, p.day, 0, 0, city.tz);
  return Array.from({ length: SAMPLES }, (_, i) => sunAltitude(midnight + i * 10 * 6e4, city.lat, city.lng));
}

const clockFmt = (tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
const minutesToClock = (min) => {
  const h = Math.floor(min / 60) % 24, m = Math.round(min % 60);
  const hh = ((h + 11) % 12) + 1;
  return `${hh}:${String(m === 60 ? 59 : m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

export class DaylightViz {
  constructor(root) {
    this.root = root;
    this.arcHost = root.querySelector('[data-sun-arc]');
    this.ribbonHost = root.querySelector('[data-ribbon]');
    this.range = root.querySelector('[data-day-range]');
    this.playBtn = root.querySelector('[data-play]');
    this.todayBtn = root.querySelector('[data-today]');
    this.readout = root.querySelector('[data-readout]');
    this.insightsHost = root.querySelector('[data-insights]');
    this.stats = root.querySelector('[data-sun-stats]');
    this.samples = null;
    this.years = new Map();

    this.range.addEventListener('input', () => this.select(+this.range.value));
    this.todayBtn.addEventListener('click', () => { this.stop(); this.select(this.todayIndex); });
    this.playBtn.addEventListener('click', () => (this.playing ? this.stop() : this.play()));
    new ResizeObserver(() => this.city && this.drawAll()).observe(this.ribbonHost);
  }

  yearFor(city) {
    const key = `${city.lat},${city.lng},${city.tz}-${this.year}`;
    if (!this.years.has(key)) this.years.set(key, buildYear(city, this.year));
    return this.years.get(key);
  }

  setCity(city, other) {
    this.city = city;
    this.other = other;
    const now = Date.now();
    const p = zonedParts(now, city.tz);
    this.year = p.year;
    this.rows = this.yearFor(city);
    this.otherRows = other ? this.yearFor(other) : null;
    this.todayIndex = Math.round((Date.UTC(p.year, p.month - 1, p.day) - Date.UTC(p.year, 0, 1)) / 864e5);
    this.range.max = this.rows.length - 1;
    if (this.selected == null) this.selected = this.todayIndex;
    this.range.value = this.selected;
    this.syncRange();
    this.samples = null;
    this.drawAll();
  }

  drawAll() {
    this.drawRibbon();
    this.drawArc(true);
    this.updateReadout();
  }

  syncRange() {
    this.range.style.setProperty('--p', `${(this.selected / Math.max(1, this.rows.length - 1)) * 100}%`);
  }

  select(i) {
    this.selected = Math.max(0, Math.min(this.rows.length - 1, i));
    this.range.value = this.selected;
    this.syncRange();
    this.moveCursor();
    this.drawArc(false);
    this.updateReadout();
  }

  play() {
    this.playing = true;
    this.playBtn.setAttribute('aria-pressed', 'true');
    this.playBtn.querySelector('span').textContent = 'Pause';
    let last = performance.now();
    const speed = reduceMotion() ? 0 : 60; // days per second
    const tick = (t) => {
      if (!this.playing) return;
      if (speed === 0) { this.select((this.selected + 7) % this.rows.length); setTimeout(() => requestAnimationFrame(tick), 300); return; }
      const dt = (t - last) / 1000; last = t;
      this.acc = (this.acc || 0) + dt * speed;
      if (this.acc >= 1) {
        const stepDays = Math.floor(this.acc); this.acc -= stepDays;
        this.select((this.selected + stepDays) % this.rows.length);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  stop() {
    this.playing = false;
    this.playBtn.setAttribute('aria-pressed', 'false');
    this.playBtn.querySelector('span').textContent = 'Play the year';
  }

  // ---------- Sun dial: one arc from sunrise to sunset, the sun riding along it ----------
  drawArc(rebuild) {
    const host = this.arcHost;
    const W = Math.max(280, host.clientWidth);
    const H = Math.round(Math.min(200, Math.max(160, W * 0.46)));
    const padX = 16, hy = H - 4, cx = W / 2, rx = (W - 2 * padX) / 2, maxRy = H - 30;
    const row = this.rows[this.selected];

    if (rebuild || !this.arcSvg || this.arcW !== W) {
      this.arcW = W;
      host.innerHTML = '';
      host.style.setProperty('--dial-pad', `${padX}px`);
      const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'dial-svg', role: 'img' }, host);
      this.arcSvg = svg;
      const defs = el('defs', {}, svg);
      const stroke = el('linearGradient', { id: 'dialStroke', x1: 0, x2: 1, y1: 0, y2: 0 }, defs);
      [['0%', 'var(--sunrise)'], ['50%', 'var(--sun)'], ['100%', 'var(--sunrise)']]
        .forEach(([o, c]) => el('stop', { offset: o, style: `stop-color:${c}` }, stroke));
      const fill = el('linearGradient', { id: 'dialFill', x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
      [['0%', 'var(--sun)', 0.14], ['100%', 'var(--sun)', 0.02]]
        .forEach(([o, c, op]) => el('stop', { offset: o, style: `stop-color:${c};stop-opacity:${op}` }, fill));
      const glow = el('filter', { id: 'dialGlow', x: '-100%', y: '-100%', width: '300%', height: '300%' }, defs);
      el('feGaussianBlur', { stdDeviation: 6 }, glow);

      el('line', { x1: 0, x2: W, y1: hy, y2: hy, class: 'dial-horizon' }, svg);
      this.dTrack = el('path', { class: 'dial-track' }, svg);
      this.dFill = el('path', { class: 'dial-fill', fill: 'url(#dialFill)' }, svg);
      this.dDone = el('path', { class: 'dial-done', stroke: 'url(#dialStroke)' }, svg);
      this.dRise = el('circle', { r: 4, cx: cx - rx, cy: hy, class: 'dial-end' }, svg);
      this.dSet = el('circle', { r: 4, cx: cx + rx, cy: hy, class: 'dial-end' }, svg);
      this.sunG = el('g', { class: 'arc-sun' }, svg);
      el('circle', { r: 13, class: 'arc-sun-glow', filter: 'url(#dialGlow)' }, this.sunG);
      el('circle', { r: 7, class: 'arc-sun-core' }, this.sunG);

      this.dialCenter = document.createElement('div');
      this.dialCenter.className = 'dial-center';
      host.appendChild(this.dialCenter);
      this.dialEnds = document.createElement('div');
      this.dialEnds.className = 'dial-ends';
      host.appendChild(this.dialEnds);
      this.dialGeom = { W, H, hy, cx, rx, maxRy };
      this.dialState = null;
    }

    // Target state: arc height follows the sun's noon altitude, so winter arcs are low and summer arcs tall.
    const isToday = this.selected === this.todayIndex;
    const ry = maxRy * (0.55 + 0.45 * Math.max(0, Math.min(1, row.noonAlt / 75)));
    let p = 0.5, done = 1;
    const allDay = row.dayLength >= 864e5, noDay = row.dayLength <= 0;
    if (isToday) {
      const now = minutesOfDay(Date.now(), this.city.tz);
      p = allDay ? now / 1440 : noDay ? -1 : (now - row.sunrise) / Math.max(1, row.sunset - row.sunrise);
      done = Math.max(0, Math.min(1, p));
    }
    if (noDay) done = 0;
    const target = { ry: noDay ? maxRy * 0.5 : ry, p, done };

    const g = this.dialGeom;
    const pt = (t, r) => [g.cx - g.rx * Math.cos(Math.PI * t), g.hy - r * Math.sin(Math.PI * t)];
    const path = (a, b, r) => {
      const n = Math.max(2, Math.ceil((b - a) * 64));
      return Array.from({ length: n + 1 }, (_, k) => pt(a + ((b - a) * k) / n, r))
        .map(([x, y], k) => `${k ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
    };
    const apply = (s) => {
      this.dTrack.setAttribute('d', path(0, 1, s.ry));
      const d = s.done > 0.001 ? path(0, s.done, s.ry) : '';
      this.dDone.setAttribute('d', d);
      this.dFill.setAttribute('d', `${path(0, 1, s.ry)}Z`);
      const down = s.p < 0 || s.p > 1 || noDay;
      const [sx, sy] = down ? pt(s.p > 1 ? 1 : 0, 0) : pt(s.p, s.ry);
      this.sunG.setAttribute('transform', `translate(${sx.toFixed(1)},${sy.toFixed(1)})`);
      this.sunG.classList.toggle('is-down', down);
    };
    cancelAnimationFrame(this.arcAnim);
    const from = this.dialState || { ry: 0, p: 0, done: 0 };
    if (reduceMotion() || (this.playing && this.dialState)) apply(target);
    else {
      const t0 = performance.now(), dur = this.dialState ? 420 : 1100;
      const step = (t) => {
        const k = ease(Math.min(1, (t - t0) / dur));
        apply({ ry: from.ry + (target.ry - from.ry) * k, p: from.p + (target.p - from.p) * k, done: from.done + (target.done - from.done) * k });
        if (k < 1) this.arcAnim = requestAnimationFrame(step);
      };
      this.arcAnim = requestAnimationFrame(step);
    }
    this.dialState = target;

    this.arcSvg.setAttribute('aria-label',
      `Sun path for ${row.date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}: rises ${minutesToClock(row.sunrise)}, sets ${minutesToClock(row.sunset)}, peaks at ${Math.round(row.noonAlt)} degrees.`);
  }

  // ---------- Year ribbon ----------
  drawRibbon() {
    const host = this.ribbonHost;
    host.innerHTML = '';
    const W = Math.max(300, host.clientWidth);
    const H = W < 600 ? 220 : 260;
    const pad = { l: 34, r: 8, t: 8, b: 24 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const n = this.rows.length;
    const x = (i) => pad.l + (i / (n - 1)) * iw;
    const y = (min) => pad.t + (min / 1440) * ih;
    this.ribbonGeom = { x, y, pad, iw, ih, W, H };

    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'ribbon-svg', 'aria-hidden': 'true' }, host);
    const defs = el('defs', {}, svg);
    const dayGrad = el('linearGradient', { id: 'ribbonDay', x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
    [['0%', 'var(--sunrise)'], ['50%', 'var(--sun)'], ['100%', 'var(--sunrise)']].forEach(([o, c]) => el('stop', { offset: o, style: `stop-color:${c}` }, dayGrad));

    el('rect', { x: pad.l, y: pad.t, width: iw, height: ih, class: 'band-night', rx: 10 }, svg);
    const area = (topKey, botKey) => {
      const top = this.rows.map((r, i) => `${x(i).toFixed(1)},${y(r[topKey]).toFixed(1)}`);
      const bot = this.rows.map((r, i) => `${x(i).toFixed(1)},${y(r[botKey]).toFixed(1)}`).reverse();
      return `M${top.join('L')}L${bot.join('L')}Z`;
    };
    const clip = el('clipPath', { id: 'ribbonClip' }, defs);
    el('rect', { x: pad.l, y: pad.t, width: iw, height: ih, rx: 10 }, clip);
    const g = el('g', { 'clip-path': 'url(#ribbonClip)' }, svg);
    el('path', { d: area('astroDawn', 'astroDusk'), class: 'band-astro' }, g);
    el('path', { d: area('nautDawn', 'nautDusk'), class: 'band-nautical' }, g);
    el('path', { d: area('civilDawn', 'civilDusk'), class: 'band-civil' }, g);
    el('path', { d: area('sunrise', 'sunset'), fill: 'url(#ribbonDay)', class: 'band-day' }, g);

    // other city's sunrise / sunset for comparison
    if (this.otherRows) {
      const line = (key) => `M${this.otherRows.map((r, i) => `${x(i).toFixed(1)},${y(r[key]).toFixed(1)}`).join('L')}`;
      el('path', { d: line('sunrise'), class: 'ribbon-other' }, g);
      el('path', { d: line('sunset'), class: 'ribbon-other' }, g);
    }

    // hour labels
    const axis = el('g', { class: 'ribbon-axis' }, svg);
    [0, 6, 12, 18, 24].forEach((h) => {
      const t = el('text', { x: pad.l - 6, y: y(h * 60) + 4, 'text-anchor': 'end' }, axis);
      t.textContent = h === 0 || h === 24 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`;
      if (h > 0 && h < 24) el('line', { x1: pad.l, x2: W - pad.r, y1: y(h * 60), y2: y(h * 60), class: 'ribbon-hour' }, svg);
    });
    // month labels
    const months = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
    const monthsLong = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    this.rows.forEach((r, i) => {
      if (r.date.getUTCDate() === 1) {
        const t = el('text', { x: x(i) + 2, y: H - 7, class: 'ribbon-month' }, axis);
        t.textContent = W < 520 ? months[r.date.getUTCMonth()] : monthsLong[r.date.getUTCMonth()];
      }
    });
    // solstices: longest and shortest days
    let maxI = 0, minI = 0;
    this.rows.forEach((r, i) => { if (r.dayLength > this.rows[maxI].dayLength) maxI = i; if (r.dayLength < this.rows[minI].dayLength) minI = i; });
    [[maxI, 'Longest day'], [minI, 'Shortest day']].forEach(([i, label]) => {
      const m = el('g', { class: 'ribbon-solstice', transform: `translate(${x(i)},${y((this.rows[i].sunrise + this.rows[i].sunset) / 2)})` }, svg);
      el('circle', { r: 3 }, m);
      el('title', {}, m).textContent = `${label}: ${fmtDuration(this.rows[i].dayLength)}`;
    });
    this.solstices = { maxI, minI };

    // today + selected cursor
    el('line', { x1: x(this.todayIndex), x2: x(this.todayIndex), y1: pad.t, y2: pad.t + ih, class: 'ribbon-today' }, svg);
    this.cursor = el('g', { class: 'ribbon-cursor' }, svg);
    el('line', { x1: 0, x2: 0, y1: pad.t - 2, y2: pad.t + ih + 2 }, this.cursor);
    this.cursorRise = el('circle', { r: 4 }, this.cursor);
    this.cursorSet = el('circle', { r: 4 }, this.cursor);

    // Pointer scrubbing directly on the ribbon
    const toIndex = (e) => {
      const rect = svg.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * W;
      return Math.round(((px - pad.l) / iw) * (n - 1));
    };
    let dragging = false;
    svg.addEventListener('pointerdown', (e) => { dragging = true; svg.setPointerCapture(e.pointerId); this.stop(); this.select(toIndex(e)); });
    svg.addEventListener('pointermove', (e) => dragging && this.select(toIndex(e)));
    svg.addEventListener('pointerup', () => { dragging = false; });
    svg.addEventListener('pointercancel', () => { dragging = false; });
    this.moveCursor();
  }

  moveCursor() {
    if (!this.cursor) return;
    const { x, y } = this.ribbonGeom;
    const r = this.rows[this.selected];
    this.cursor.setAttribute('transform', `translate(${x(this.selected)},0)`);
    this.cursorRise.setAttribute('cy', y(r.sunrise));
    this.cursorSet.setAttribute('cy', y(r.sunset));
  }

  updateReadout() {
    const r = this.rows[this.selected];
    const today = this.rows[this.todayIndex];
    const isToday = this.selected === this.todayIndex;
    const prev = this.rows[(this.selected - 1 + this.rows.length) % this.rows.length];
    const delta = r.dayLength - prev.dayLength;
    const vsToday = r.dayLength - today.dayLength;
    const dateLabel = r.date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

    this.root.querySelector('[data-sel-date]').textContent = isToday ? `Today, ${dateLabel.split(', ')[1]}` : dateLabel;
    this.todayBtn.hidden = isToday;
    const polar = r.dayLength >= 864e5 ? 'Sun up all day' : r.dayLength <= 0 ? 'Sun stays down' : '';
    if (this.dialCenter) {
      this.dialCenter.innerHTML = `<span class="dial-dur">${fmtDuration(r.dayLength)}</span>
        <span class="dial-sub ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲' : '▼'} ${fmtDuration(Math.abs(delta), { seconds: true })} vs day before</span>`;
      this.dialEnds.innerHTML = polar ? `<span class="dial-polar">${polar}</span>` : `
        <span class="dial-time"><small>Sunrise</small>${minutesToClock(r.sunrise)}</span>
        <span class="dial-time is-end"><small>Sunset</small>${minutesToClock(r.sunset)}</span>`;
    }
    this.readout.hidden = isToday;
    this.readout.innerHTML = isToday ? '' : `<span class="${vsToday >= 0 ? 'up' : 'down'}">${vsToday >= 0 ? '+' : '−'}${fmtDuration(Math.abs(vsToday))}</span> daylight compared with today`;
    this.renderInsights();
  }

  /** Plain-language comparisons between the two places for the selected day. */
  renderInsights() {
    const host = this.insightsHost;
    if (!host) return;
    const list = insights(this);
    host.hidden = !list.length;
    host.innerHTML = list.length ? `<h3 class="mini-title">Side by side</h3><ul class="ins-list">${list
      .map((it) => `<li class="ins"><span class="ins-icon" aria-hidden="true">${ICONS[it.icon]}</span><p>${it.html}</p></li>`).join('')}</ul>` : '';
  }

  /** Live stats for the "now" strip (countdown, golden hour). */
  liveStats() {
    const now = Date.now();
    const t = this.rows[this.todayIndex].times;
    const fmt = clockFmt(this.city.tz);
    const alt = sunAltitude(now, this.city.lat, this.city.lng);
    if (!Number.isFinite(t.sun.rise) || !Number.isFinite(t.sun.set)) {
      const up = t.noonAltitude > 0;
      return { headline: up ? 'The sun doesn’t set today' : 'The sun doesn’t rise today', sub: up ? 'Midnight sun' : 'Polar night', alt, solarNoon: fmt.format(t.noon), noonAlt: Math.round(t.noonAltitude) };
    }
    let headline, sub;
    if (now < t.sun.rise) { headline = `Sunrise in ${fmtDuration(t.sun.rise - now)}`; sub = `First light ${fmt.format(t.civil.rise)}`; }
    else if (now < t.sun.set) { headline = `Sunset in ${fmtDuration(t.sun.set - now)}`; sub = `Golden hour from ${fmt.format(goldenStart(t, this.city))}`; }
    else {
      const tomorrow = this.rows[(this.todayIndex + 1) % this.rows.length].times;
      headline = `Sunrise in ${fmtDuration(tomorrow.sun.rise - now)}`;
      sub = now < t.civil.set ? `Twilight until ${fmt.format(t.civil.set)}` : `Dark since ${fmt.format(t.astronomical.set)}`;
    }
    return { headline, sub, alt, solarNoon: fmt.format(t.noon), noonAlt: Math.round(t.noonAltitude) };
  }
}

function goldenStart(t, city) {
  // When the sun drops below 6° in the afternoon: binary search between noon and sunset.
  let lo = t.noon, hi = t.sun.set;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (sunAltitude(mid, city.lat, city.lng) > 6) lo = mid; else hi = mid;
  }
  return lo;
}


// ---------------------------------------------------------------- insights

const ICONS = {
  gap: '<svg viewBox="0 0 24 24"><path d="M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/><circle cx="12" cy="12" r="4"/></svg>',
  shift: '<svg viewBox="0 0 24 24"><path d="M3 18h18M6 18a6 6 0 0 1 12 0"/><path d="M8 8l-3-3 3-3M5 5h6M16 8l3-3-3-3M19 5h-6" transform="translate(0 2)"/></svg>',
  flip: '<svg viewBox="0 0 24 24"><path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7"/></svg>',
  trend: '<svg viewBox="0 0 24 24"><path d="M3 17l6-6 4 4 8-8M15 7h6v6"/></svg>',
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dayLabel = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).replace(' ', '\u00a0');
const mins = (m) => fmtDuration(Math.abs(m) * 6e4);
const MIN = 6e4;

/**
 * Build up to four sentences comparing the selected city (A) with the other one (B)
 * on the selected day. Sunrise and sunset compare local clock times, which is what
 * people actually feel.
 */
export function insights(v) {
  if (!v.otherRows || !v.other) return [];
  const i = v.selected, A = v.rows[i], B = v.otherRows[i];
  if (!A || !B) return [];
  const a = `<b class="ins-a">${esc(v.city.short || v.city.name)}</b>`;
  const b = `<b class="ins-b">${esc(v.other.short || v.other.name)}</b>`;
  const when = i === v.todayIndex ? 'today' : `on ${dayLabel(A.date)}`;
  const out = [];
  const polar = (r) => r.dayLength <= 0 || r.dayLength >= 864e5;

  // 1. Who gets more daylight
  const gap = B.dayLength - A.dayLength;
  if (Math.abs(gap) < MIN) out.push({ icon: 'gap', html: `${a} and ${b} get the same daylight ${when}, about <strong>${fmtDuration(A.dayLength)}</strong>.` });
  else out.push({ icon: 'gap', html: `${gap > 0 ? b : a} gets <strong>${fmtDuration(Math.abs(gap))} more daylight</strong> than ${gap > 0 ? a : b} ${when}.` });

  // 2. Sunrise and sunset shift, by each place's own clock
  if (!polar(A) && !polar(B)) {
    const dr = Math.round(B.sunrise - A.sunrise), ds = Math.round(B.sunset - A.sunset);
    const local = v.city.tz !== v.other.tz ? ' (local time)' : '';
    const part = (d, verb) => (Math.abs(d) < 1 ? `${verb} at the same time` : `${verb} <strong>${mins(d)} ${d < 0 ? 'earlier' : 'later'}</strong>`);
    if (Math.abs(dr) >= 1 || Math.abs(ds) >= 1) {
      out.push({ icon: 'shift', html: Math.abs(dr - ds) < 1
        ? `The whole day is shifted: the sun rises and sets <strong>${mins(dr)} ${dr < 0 ? 'earlier' : 'later'}</strong> in ${b}${local}.`
        : `In ${b}, the sun ${part(dr, 'rises')} and ${part(ds, 'sets')} than in ${a}${local}.` });
    } else out.push({ icon: 'shift', html: `The sun rises and sets at the same clock time in ${a} and ${b}.` });
  }

  // 3. Where the year takes the gap: the next time the lead flips, or the biggest gap ahead
  const n = v.rows.length;
  const gapAt = (k) => v.otherRows[k].dayLength - v.rows[k].dayLength;
  let flip = -1;
  for (let k = 1; k < n; k++) {
    const g = gapAt((i + k) % n);
    if (Math.abs(g) >= MIN && Math.sign(g) !== Math.sign(gap) && Math.abs(gap) >= MIN) { flip = (i + k) % n; break; }
  }
  if (flip >= 0) {
    // the extreme of the opposite sign, so the sentence names the peak of the other side's lead
    let peak = flip;
    for (let k = 0; k < n; k++) { const j = (flip + k) % n; if (Math.sign(gapAt(j)) !== Math.sign(gapAt(flip))) break; if (Math.abs(gapAt(j)) > Math.abs(gapAt(peak))) peak = j; }
    const g = gapAt(peak);
    out.push({ icon: 'flip', html: `The lead flips around <strong>${dayLabel(v.rows[flip].date)}</strong>. By ${dayLabel(v.rows[peak].date)}, ${g > 0 ? b : a} gets <strong>${fmtDuration(Math.abs(g))} more</strong>.` });
  } else {
    let peak = 0;
    for (let k = 0; k < n; k++) if (Math.abs(gapAt(k)) > Math.abs(gapAt(peak))) peak = k;
    const g = gapAt(peak);
    if (Math.abs(g) >= 2 * MIN) out.push({ icon: 'flip', html: `The biggest gap of the year is on <strong>${dayLabel(v.rows[peak].date)}</strong>, when ${g > 0 ? b : a} gets <strong>${fmtDuration(Math.abs(g))} more</strong>.` });
  }

  // 4. How fast the days are changing in each place
  const prev = (i - 1 + n) % n;
  const dA = A.dayLength - v.rows[prev].dayLength, dB = B.dayLength - v.otherRows[prev].dayLength;
  const rate = (d) => `${d >= 0 ? 'growing' : 'shrinking'} <strong>${fmtDuration(Math.abs(d), { seconds: true })}</strong>`;
  if (Math.abs(dA) >= 1000 || Math.abs(dB) >= 1000) {
    out.push({ icon: 'trend', html: Math.sign(dA) === Math.sign(dB)
      ? `Days are ${dA >= 0 ? 'growing' : 'shrinking'} in both: <strong>${fmtDuration(Math.abs(dA), { seconds: true })}</strong> a day in ${a}, <strong>${fmtDuration(Math.abs(dB), { seconds: true })}</strong> in ${b}.`
      : `Days are ${rate(dA)} a day in ${a} but ${rate(dB)} in ${b}.` });
  }
  return out;
}
