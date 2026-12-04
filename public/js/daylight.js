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

  // ---------- Sun path (altitude through the selected day) ----------
  drawArc(rebuild) {
    const host = this.arcHost;
    const W = Math.max(300, host.clientWidth);
    const H = Math.round(Math.min(260, Math.max(180, W * 0.46)));
    const pad = { l: 8, r: 8, t: 18, b: 26 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const x = (i) => pad.l + (i / (SAMPLES - 1)) * iw;
    const y = (alt) => pad.t + ((ALT_MAX - alt) / (ALT_MAX - ALT_MIN)) * ih;
    const row = this.rows[this.selected];
    const target = altitudeSamples(this.city, row);

    if (rebuild || !this.arcSvg || this.arcW !== W) {
      this.arcW = W;
      host.innerHTML = '';
      const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'arc-svg', role: 'img' }, host);
      this.arcSvg = svg;
      const defs = el('defs', {}, svg);
      const sky = el('linearGradient', { id: 'arcSky', x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
      [['0%', 'var(--day-hi)', 0.55], ['100%', 'var(--day-lo)', 0.12]].forEach(([o, c, op]) =>
        el('stop', { offset: o, style: `stop-color:${c};stop-opacity:${op}` }, sky));
      const stroke = el('linearGradient', { id: 'arcStroke', x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
      [['0%', 'var(--sunrise)'], ['50%', 'var(--sun)'], ['100%', 'var(--sunrise)']]
        .forEach(([o, c]) => el('stop', { offset: o, style: `stop-color:${c}` }, stroke));
      const clipAbove = el('clipPath', { id: 'clipAbove' }, defs);
      el('rect', { x: 0, y: 0, width: W, height: y(0) }, clipAbove);
      const clipBelow = el('clipPath', { id: 'clipBelow' }, defs);
      el('rect', { x: 0, y: y(0), width: W, height: H }, clipBelow);
      const glow = el('filter', { id: 'sunGlow', x: '-100%', y: '-100%', width: '300%', height: '300%' }, defs);
      el('feGaussianBlur', { stdDeviation: 6 }, glow);

      // twilight bands below the horizon
      const bands = [[0, -6, 'civil'], [-6, -12, 'nautical'], [-12, -18, 'astro'], [-18, ALT_MIN, 'night']];
      bands.forEach(([a, b, cls]) => el('rect', { x: pad.l, width: iw, y: y(a), height: y(b) - y(a), class: `band band-${cls}`, rx: 0 }, svg));
      const lbl = (txt, alt) => { const t = el('text', { x: W - pad.r - 6, y: (y(alt) + y(alt - 6)) / 2 + 4, 'text-anchor': 'end', class: 'band-label' }, svg); t.textContent = txt; };
      if (W >= 520) { lbl('civil twilight', 0); lbl('nautical', -6); lbl('astronomical', -12); }

      // hour grid
      const g = el('g', { class: 'arc-grid' }, svg);
      for (let h = 0; h <= 24; h += 3) {
        const gx = pad.l + (h / 24) * iw;
        el('line', { x1: gx, x2: gx, y1: pad.t, y2: H - pad.b }, g);
        if (h % 6 === 0 && h < 24) {
          const t = el('text', { x: gx, y: H - 8, 'text-anchor': h === 0 ? 'start' : 'middle' }, g);
          t.textContent = h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`;
        }
      }
      this.fill = el('path', { class: 'arc-fill', fill: 'url(#arcSky)', 'clip-path': 'url(#clipAbove)' }, svg);
      this.curveNight = el('path', { class: 'arc-curve-night', 'clip-path': 'url(#clipBelow)' }, svg);
      this.curve = el('path', { class: 'arc-curve', stroke: 'url(#arcStroke)', 'clip-path': 'url(#clipAbove)' }, svg);
      el('line', { x1: pad.l, x2: W - pad.r, y1: y(0), y2: y(0), class: 'horizon' }, svg);
      this.riseMark = el('g', { class: 'arc-mark' }, svg);
      el('circle', { r: 3.5 }, this.riseMark); this.riseText = el('text', { x: -8, y: -8, 'text-anchor': 'end' }, this.riseMark);
      this.setMark = el('g', { class: 'arc-mark' }, svg);
      el('circle', { r: 3.5 }, this.setMark); this.setText = el('text', { x: 8, y: -8, 'text-anchor': 'start' }, this.setMark);
      this.sunG = el('g', { class: 'arc-sun' }, svg);
      el('circle', { r: 13, class: 'arc-sun-glow', filter: 'url(#sunGlow)' }, this.sunG);
      el('circle', { r: 7, class: 'arc-sun-core' }, this.sunG);
      this.geom = { x, y, pad, iw, ih, W, H };
      this.samples = null;
    }

    const from = this.samples || target.map(() => 0);
    const apply = (vals) => {
      const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(Math.max(ALT_MIN, v)).toFixed(1)}`);
      this.curve.setAttribute('d', `M${pts.join('L')}`);
      this.curveNight.setAttribute('d', `M${pts.join('L')}`);
      this.fill.setAttribute('d', `M${x(0)},${y(0)}L${pts.join('L')}L${x(SAMPLES - 1)},${y(0)}Z`);
    };
    cancelAnimationFrame(this.arcAnim);
    if (reduceMotion() || (this.playing && this.samples)) { apply(target); }
    else {
      const t0 = performance.now(), dur = this.samples ? 420 : 1100;
      const step = (t) => {
        const k = ease(Math.min(1, (t - t0) / dur));
        apply(target.map((v, i) => from[i] + (v - from[i]) * k));
        if (k < 1) this.arcAnim = requestAnimationFrame(step);
      };
      this.arcAnim = requestAnimationFrame(step);
    }
    this.samples = target;

    // sunrise/sunset markers + sun
    const minX = (m) => pad.l + (m / 1440) * iw;
    this.riseMark.setAttribute('transform', `translate(${minX(row.sunrise)},${y(0)})`);
    this.setMark.setAttribute('transform', `translate(${minX(row.sunset)},${y(0)})`);
    this.riseText.textContent = minutesToClock(row.sunrise);
    this.setText.textContent = minutesToClock(row.sunset);

    const isToday = this.selected === this.todayIndex;
    const nowMin = isToday ? minutesOfDay(Date.now(), this.city.tz) : (row.sunrise + row.sunset) / 2;
    const nowAlt = isToday ? sunAltitude(Date.now(), this.city.lat, this.city.lng) : row.noonAlt;
    this.sunG.setAttribute('transform', `translate(${minX(nowMin)},${y(Math.max(ALT_MIN + 2, nowAlt))})`);
    this.sunG.classList.toggle('is-down', nowAlt < -0.833);
    this.sunG.classList.toggle('is-noon', !isToday);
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
    const other = this.otherRows ? this.otherRows[this.selected] : null;

    this.root.querySelector('[data-sel-date]').textContent = isToday ? `Today, ${dateLabel.split(', ')[1]}` : dateLabel;
    this.todayBtn.hidden = isToday;
    this.readout.innerHTML = `
      <div class="ro-item"><span class="ro-label">Sunrise</span><span class="ro-val">${minutesToClock(r.sunrise)}</span></div>
      <div class="ro-item"><span class="ro-label">Sunset</span><span class="ro-val">${minutesToClock(r.sunset)}</span></div>
      <div class="ro-item ro-wide"><span class="ro-label">Daylight</span><span class="ro-val">${fmtDuration(r.dayLength)}</span>
        <span class="ro-delta ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲' : '▼'} ${fmtDuration(Math.abs(delta), { seconds: true })} vs day before</span></div>
      ${isToday ? '' : `<div class="ro-item ro-wide"><span class="ro-label">Compared with today</span><span class="ro-val ${vsToday >= 0 ? 'up' : 'down'}">${vsToday >= 0 ? '+' : ''}${fmtDuration(vsToday)}</span></div>`}
      ${other ? `<div class="ro-item ro-wide ro-other"><span class="ro-label">${this.other.short}</span><span class="ro-val">${fmtDuration(other.dayLength)}</span>
        <span class="ro-delta">${other.dayLength >= r.dayLength ? '+' : '−'}${fmtDuration(Math.abs(other.dayLength - r.dayLength))} ${other.dayLength >= r.dayLength ? 'more' : 'less'}</span></div>` : ''}`;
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
