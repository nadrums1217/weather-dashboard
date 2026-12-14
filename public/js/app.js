import { sunAltitude, zonedTimeToUtc, zonedParts, zonedDateKey } from './solar.js';
import { weatherIcon, condition } from './icons.js';
import { renderChart } from './charts.js';
import { DaylightViz, fmtDuration } from './daylight.js';
import { setupOnboarding, share } from './onboarding.js';

import { initialMatchup, commitMatchup, shareUrl, splitName, defaultSince } from './matchup.js';

// Slot keys: 'a' is the first place, 'b' the second. CITIES is filled from the matchup.
const K1 = 'a', K2 = 'b';
const CITIES = {};
const SLOT_COLORS = ['#5ed3c3', '#c3a6ff'];
const otherOf = (key) => (key === K1 ? K2 : K1);
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const bind = (name) => $(`[data-bind="${name}"]`);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

// ---------------------------------------------------------------- data

const API = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
const UNITS = 'temperature_unit=fahrenheit&precipitation_unit=inch&wind_speed_unit=mph&timezone=auto';
const HOURLY = 'temperature_2m,precipitation,sunshine_duration,is_day,wind_speed_10m,wind_direction_10m,relative_humidity_2m,dew_point_2m,apparent_temperature,weather_code,uv_index';
const DAILY = 'weather_code,precipitation_sum,precipitation_probability_max';

/** fetch JSON with a short session cache so flipping back and forth is instant. */
async function fetchJSON(url, ttlMin = 20) {
  const key = `ts:${url}`;
  try {
    const hit = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (hit && Date.now() - hit.at < ttlMin * 6e4) return hit;
  } catch { /* ignore */ }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  const out = { json: await res.json(), at: Date.now() };
  try { sessionStorage.setItem(key, JSON.stringify(out)); } catch { /* quota */ }
  return out;
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Turn Open-Meteo hourly arrays into row objects with real UTC timestamps. */
function hourlyRows(data) {
  const h = data.hourly;
  const tz = data.timezone;
  return h.time.map((t, i) => {
    const [d, hm] = t.split('T');
    const [y, mo, da] = d.split('-').map(Number);
    const [hh, mm] = hm.split(':').map(Number);
    return {
      t: zonedTimeToUtc(y, mo, da, hh, mm, tz), date: d, hour: hh,
      temp: h.temperature_2m[i], feels: h.apparent_temperature[i], precip: h.precipitation[i],
      sun: h.sunshine_duration[i], isDay: h.is_day[i] === 1, wind: h.wind_speed_10m[i],
      windDir: h.wind_direction_10m[i], humidity: h.relative_humidity_2m[i], dew: h.dew_point_2m[i],
      code: h.weather_code[i], uv: h.uv_index[i],
    };
  });
}

function dailyFromHourly(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.date)) by.set(r.date, []);
    by.get(r.date).push(r);
  }
  return [...by.entries()].map(([date, hs]) => {
    const temps = hs.map((h) => h.temp).filter(Number.isFinite);
    const sum = (k) => hs.reduce((a, h) => a + (h[k] || 0), 0);
    const avg = (k) => sum(k) / hs.length;
    return {
      date, hours: hs.length,
      hi: Math.max(...temps), lo: Math.min(...temps), mean: temps.reduce((a, b) => a + b, 0) / temps.length,
      precip: sum('precip'), sunHours: sum('sun') / 3600, wind: avg('wind'), humidity: avg('humidity'),
      uv: Math.max(...hs.map((h) => h.uv || 0)),
    };
  });
}

async function loadCity(key) {
  const city = CITIES[key];
  const loc = `latitude=${city.lat}&longitude=${city.lng}`;
  const [f, y] = await Promise.all([
    fetchJSON(`${API}?${loc}&hourly=${HOURLY}&daily=${DAILY}&${UNITS}&past_days=31&forecast_days=16`),
    // Archive data lags a few days; a year of daily means is enough for the monthly chart.
    fetchJSON(`${ARCHIVE}?${loc}&daily=temperature_2m_mean,precipitation_sum,sunshine_duration&${UNITS}&start_date=${isoDay(Date.now() - 371 * 864e5)}&end_date=${isoDay(Date.now() - 6 * 864e5)}`, 720).catch(() => null),
  ]);
  if (!f.json?.hourly?.time?.length) throw new Error(`No hourly forecast for ${city.fullName}`);
  const tz = f.json.timezone || 'UTC';
  city.tz = tz;
  const rows = hourlyRows(f.json);
  const dailyApi = f.json.daily;
  const daily = dailyFromHourly(rows).map((d) => {
    const i = dailyApi.time.indexOf(d.date);
    return i < 0 ? d : { ...d, code: dailyApi.weather_code[i], pop: dailyApi.precipitation_probability_max[i], precipApi: dailyApi.precipitation_sum[i] };
  });
  return { city, tz, fetchedAt: f.at, hourly: rows, daily, history: daily, yearly: y ? y.json.daily : null };
}

// ---------------------------------------------------------------- helpers

const fmtTemp = (v) => (Number.isFinite(v) ? Math.round(v) : '--');
const uvLabel = (uv) => (uv < 3 ? 'Low' : uv < 6 ? 'Moderate' : uv < 8 ? 'High' : uv < 11 ? 'Very high' : 'Extreme');
const hourLabel = (h) => (h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`);
const clockFmt = (tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', hour: 'numeric', minute: '2-digit' });

function currentIndex(rows, now = Date.now()) {
  let idx = 0;
  for (let i = 0; i < rows.length; i++) { if (rows[i].t <= now) idx = i; else break; }
  return idx;
}

function countTo(node, to, { duration = 900, decimals = 0 } = {}) {
  if (!node) return;
  let from = parseFloat(node.dataset.value ?? 'NaN');
  node.dataset.value = to;
  if (!Number.isFinite(to)) { node.textContent = '--'; return; }
  if (!Number.isFinite(from)) from = to - Math.sign(to || 1) * Math.min(12, Math.abs(to));
  if (reduceMotion() || from === to) { node.textContent = to.toFixed(decimals); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / duration);
    const e = 1 - Math.pow(1 - k, 4);
    node.textContent = (from + (to - from) * e).toFixed(decimals);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function summarize(rows, idx) {
  const next = rows.slice(idx, idx + 12);
  const wet = next.find((r) => r.precip >= 0.01);
  if (wet) {
    const kind = condition(wet.code).kind;
    const word = kind === 'snow' ? 'Snow' : kind === 'sleet' ? 'Wintry mix' : kind === 'storm' ? 'Storms' : 'Rain';
    if (wet === next[0]) {
      const dry = next.find((r) => r.precip < 0.01);
      return dry ? `${word} now, easing around ${hourLabel(dry.hour)}.` : `${word} continuing for the next 12 hours.`;
    }
    return `${word} likely around ${hourLabel(wet.hour)}.`;
  }
  const temps = next.map((r) => r.temp);
  const max = Math.max(...temps), min = Math.min(...temps);
  const trend = temps[temps.length - 1] - temps[0];
  if (Math.abs(trend) >= 6) return `Dry for the next 12 hours, ${trend > 0 ? 'warming' : 'cooling'} to ${Math.round(trend > 0 ? max : min)}°.`;
  return 'Dry for the next 12 hours.';
}

// ---------------------------------------------------------------- sky theme

function applySky(data) {
  const now = Date.now();
  const alt = sunAltitude(now, data.city.lat, data.city.lng);
  const sky = alt < -12 ? 'night' : alt < -0.8 ? 'twilight' : alt < 8 ? 'golden' : 'day';
  const idx = currentIndex(data.hourly, now);
  const kind = condition(data.hourly[idx].code).kind;
  const wx = ['rain', 'drizzle', 'sleet', 'storm'].includes(kind) ? 'rain' : kind === 'snow' ? 'snow' : ['cloudy', 'fog'].includes(kind) ? 'cloudy' : kind === 'partly' ? 'partly' : 'clear';
  document.body.dataset.sky = sky;
  document.body.dataset.wx = wx;
  const meta = $('meta[name="theme-color"]');
  meta.content = '#111318';
}

// ---------------------------------------------------------------- render: hero

function renderHero(data) {
  const rows = data.hourly;
  const idx = currentIndex(rows);
  const cur = rows[idx];
  const today = data.daily.find((d) => d.date === zonedDateKey(Date.now(), data.tz)) || data.daily[0];

  bind('city').textContent = data.city.name;
  bind('region').textContent = data.city.region;
  bind('clock').textContent = clockFmt(data.tz).format(new Date());
  bind('icon').innerHTML = weatherIcon(cur.code, cur.isDay, 112);
  bind('cond').textContent = condition(cur.code).label;
  countTo(bind('temp'), Math.round(cur.temp));
  bind('hi').textContent = fmtTemp(today.hi);
  bind('lo').textContent = fmtTemp(today.lo);
  bind('feels').textContent = fmtTemp(cur.feels);
  bind('summary').textContent = summarize(rows, idx);

  bind('wind').textContent = Math.round(cur.wind);
  bind('windDir').style.transform = `rotate(${(cur.windDir + 180) % 360}deg)`;
  bind('windDir').setAttribute('aria-label', `from ${Math.round(cur.windDir)} degrees`);
  bind('humidity').textContent = Math.round(cur.humidity);
  bind('humidityBar').style.setProperty('--v', cur.humidity / 100);
  bind('uv').textContent = (Math.round(cur.uv * 10) / 10).toString();
  bind('uvLabel').textContent = uvLabel(cur.uv);
  bind('uvBar').style.setProperty('--v', Math.min(1, cur.uv / 11));
  const p24 = rows.slice(idx, idx + 24).reduce((a, r) => a + r.precip, 0);
  bind('precip24').textContent = p24 < 0.005 ? '0' : p24.toFixed(2);

  renderHourly(rows, idx, data);
}

function renderHourly(rows, idx, data) {
  const track = bind('hourly');
  const next = rows.slice(idx, idx + 25);
  const temps = next.map((r) => r.temp);
  const min = Math.min(...temps), max = Math.max(...temps);
  const colW = 60, h = 46;
  const pts = next.map((r, i) => [i * colW + colW / 2, 6 + (1 - (r.temp - min) / Math.max(1, max - min)) * (h - 12)]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  const width = next.length * colW;

  // Sunrise / sunset markers inside the next 24h
  const sunEvents = [];
  for (let i = 1; i < next.length; i++) {
    if (next[i].isDay !== next[i - 1].isDay) sunEvents.push({ i, rise: next[i].isDay });
  }

  track.style.setProperty('--cols', next.length);
  track.innerHTML = `
    <svg class="hourly-curve" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="hcGrad" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--sun)" stop-opacity=".35"/><stop offset="1" stop-color="var(--sun)" stop-opacity="0"/></linearGradient></defs>
      <path d="${d}L${width - colW / 2},${h}L${colW / 2},${h}Z" fill="url(#hcGrad)"/>
      <path d="${d}" class="hourly-line" pathLength="1"/>
    </svg>
    ${next.map((r, i) => {
      const ev = sunEvents.find((e) => e.i === i);
      return `<div class="hour${i === 0 ? ' is-now' : ''}${ev ? ' is-sun-event' : ''}" style="--i:${i}">
        <span class="hour-time">${i === 0 ? 'Now' : hourLabel(r.hour)}</span>
        <span class="hour-temp">${fmtTemp(r.temp)}°</span>
        <span class="hour-icon">${weatherIcon(r.code, r.isDay, 30)}</span>
        <span class="hour-precip">${r.precip >= 0.01 ? r.precip.toFixed(2) + '″' : ev ? (ev.rise ? 'sunrise' : 'sunset') : ''}</span>
      </div>`;
    }).join('')}`;
}

// ---------------------------------------------------------------- render: 10 day

function renderDays(data) {
  const todayKey = zonedDateKey(Date.now(), data.tz);
  const days = data.daily.filter((d) => d.date >= todayKey && d.hours >= 20).slice(0, 10);
  const lo = Math.min(...days.map((d) => d.lo)), hi = Math.max(...days.map((d) => d.hi));
  const span = Math.max(1, hi - lo);
  const curTemp = data.hourly[currentIndex(data.hourly)].temp;
  bind('days').innerHTML = days.map((d, i) => {
    const date = new Date(`${d.date}T12:00:00Z`);
    const name = i === 0 ? 'Today' : date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    const start = ((d.lo - lo) / span) * 100, end = ((d.hi - lo) / span) * 100;
    const dot = i === 0 ? `<i class="range-now" style="left:${((curTemp - lo) / span) * 100}%"></i>` : '';
    const pop = d.pop ?? 0;
    return `<li class="day" style="--i:${i}">
      <span class="day-name">${name}<small>${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}</small></span>
      <span class="day-icon">${weatherIcon(d.code ?? 2, true, 30)}<small class="${pop >= 30 ? 'pop' : 'pop is-dim'}">${pop >= 20 ? pop + '%' : ''}</small></span>
      <span class="day-lo">${fmtTemp(d.lo)}°</span>
      <span class="range" style="--a:${start}%;--b:${end}%;--lo:${d.lo};--hi:${d.hi}"><i class="range-fill"></i>${dot}</span>
      <span class="day-hi">${fmtTemp(d.hi)}°</span>
    </li>`;
  }).join('');
  // Color the range bars by absolute temperature (cold blue → warm orange)
  $$('.range-fill', bind('days')).forEach((fill, i) => {
    const d = days[i];
    fill.style.background = `linear-gradient(90deg, ${tempColor(d.lo)}, ${tempColor(d.hi)})`;
  });
}

function tempColor(f) {
  const stops = [[0, [129, 140, 248]], [32, [96, 165, 250]], [50, [94, 234, 212]], [65, [190, 242, 100]], [78, [251, 191, 36]], [90, [249, 115, 22]], [100, [239, 68, 68]]];
  if (f <= stops[0][0]) return `rgb(${stops[0][1]})`;
  for (let i = 1; i < stops.length; i++) {
    if (f <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i];
      const k = (f - a) / (b - a);
      return `rgb(${ca.map((c, j) => Math.round(c + (cb[j] - c) * k)).join(',')})`;
    }
  }
  return `rgb(${stops.at(-1)[1]})`;
}

// ---------------------------------------------------------------- render: compare

function renderCompare(all, viz) {
  const a = all[K1], b = all[K2];
  const nowA = a.hourly[currentIndex(a.hourly)], nowB = b.hourly[currentIndex(b.hourly)];
  const todayKey = zonedDateKey(Date.now(), a.tz);
  const tA = a.daily.find((d) => d.date === todayKey), tB = b.daily.find((d) => d.date === todayKey);
  const next7 = (d) => d.daily.filter((x) => x.date >= todayKey).slice(0, 7);
  const past = (d) => d.history.filter((x) => x.date < todayKey && x.hours >= 20).slice(-30);
  const sum = (arr, k) => arr.reduce((s, x) => s + (x[k] ?? 0), 0);
  const mean = (arr, k) => sum(arr, k) / Math.max(1, arr.length);
  const count = (arr, test) => arr.filter(test).length;
  const dayLen = (key) => {
    const rows = viz.yearFor(CITIES[key]);
    const p = zonedParts(Date.now(), CITIES[key].tz);
    const i = Math.round((Date.UTC(p.year, p.month - 1, p.day) - Date.UTC(p.year, 0, 1)) / 864e5);
    return rows[i].dayLength;
  };

  const metrics = [
    { label: 'Temperature now', a: nowA.temp, b: nowB.temp, f: (v) => `${Math.round(v)}°` },
    { label: 'Today’s high', a: tA?.hi, b: tB?.hi, f: (v) => `${Math.round(v)}°` },
    { label: 'Daylight today', a: dayLen(K1), b: dayLen(K2), f: (v) => fmtDuration(v) },
    { label: 'Rain, next 7 days', a: sum(next7(a), 'precipApi'), b: sum(next7(b), 'precipApi'), f: (v) => `${v.toFixed(2)}″` },
    { label: 'Sunshine, last 30 days', a: sum(past(a), 'sunHours'), b: sum(past(b), 'sunHours'), f: (v) => `${Math.round(v)} h` },
    { label: 'Avg temp, last 30 days', a: mean(past(a), 'mean'), b: mean(past(b), 'mean'), f: (v) => `${Math.round(v)}°` },
    { label: 'Rainy days, last 30 days', a: count(past(a), (d) => d.precip >= 0.01), b: count(past(b), (d) => d.precip >= 0.01), f: (v) => `${v}` },
    { label: 'Rain, last 30 days', a: sum(past(a), 'precip'), b: sum(past(b), 'precip'), f: (v) => `${v.toFixed(2)}″` },
    { label: 'Avg wind, last 30 days', a: mean(past(a), 'wind'), b: mean(past(b), 'wind'), f: (v) => `${Math.round(v)} mph` },
    { label: 'Avg humidity, last 30 days', a: mean(past(a), 'humidity'), b: mean(past(b), 'humidity'), f: (v) => `${Math.round(v)}%` },
    { label: 'Peak UV today', a: tA?.uv, b: tB?.uv, f: (v) => `${Math.round(v)}` },
  ];

  bind('vs').innerHTML = metrics.map((m, i) => {
    const max = Math.max(Math.abs(m.a), Math.abs(m.b)) || 1;
    const wa = (Math.abs(m.a) / max) * 100, wb = (Math.abs(m.b) / max) * 100;
    const lead = Math.abs(m.a - m.b) < 1e-9 ? '' : m.a > m.b ? 'a' : 'b';
    return `<li class="vs-row" style="--i:${i}">
      <span class="vs-val vs-a ${lead === 'a' ? 'is-lead' : ''}">${Number.isFinite(m.a) ? m.f(m.a) : '--'}</span>
      <span class="vs-mid">
        <span class="vs-label">${m.label}</span>
        <span class="vs-bars"><span class="vs-bar vs-bar-a" style="--w:${wa}%"></span><span class="vs-bar vs-bar-b" style="--w:${wb}%"></span></span>
      </span>
      <span class="vs-val vs-b ${lead === 'b' ? 'is-lead' : ''}">${Number.isFinite(m.b) ? m.f(m.b) : '--'}</span>
    </li>`;
  }).join('');
}

// ---------------------------------------------------------------- render: trends

const METRICS = {
  temp: { caption: 'Daily range (band) and average (line), °F', type: 'line', band: true, key: 'mean', f: (v, i, s) => `${Math.round(s.band[0][i])}–${Math.round(s.band[1][i])}°`, axis: (v) => `${Math.round(v)}°` },
  precip: { caption: 'Total rain and melted snow per day, inches', type: 'bar', key: 'precip', f: (v) => `${v.toFixed(2)}″`, axis: (v) => v.toFixed(1) },
  sun: { caption: 'Hours of direct sunshine per day', type: 'bar', key: 'sunHours', f: (v) => `${v.toFixed(1)} h`, axis: (v) => `${Math.round(v)}h` },
  wind: { caption: 'Average wind speed per day, mph', type: 'line', key: 'wind', f: (v) => `${Math.round(v)} mph`, axis: (v) => Math.round(v) },
  humidity: { caption: 'Average relative humidity per day, %', type: 'line', key: 'humidity', f: (v) => `${Math.round(v)}%`, axis: (v) => `${Math.round(v)}%` },
};

function renderTrend(all, metric) {
  const m = METRICS[metric];
  const todayKey = zonedDateKey(Date.now(), all[K1].tz);
  const past = (d) => d.history.filter((x) => x.date < todayKey && x.hours >= 20).slice(-30);
  const a = past(all[K1]), b = past(all[K2]);
  const n = Math.min(a.length, b.length);
  const A = a.slice(-n), B = b.slice(-n);
  const labels = A.map((d) => new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }));
  const short = A.map((d) => new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', timeZone: 'UTC' }));
  const series = [
    { name: CITIES[K1].name, color: SLOT_COLORS[0], values: A.map((d) => d[m.key]), band: m.band ? [A.map((d) => d.lo), A.map((d) => d.hi)] : null },
    { name: CITIES[K2].name, color: SLOT_COLORS[1], values: B.map((d) => d[m.key]), band: m.band ? [B.map((d) => d.lo), B.map((d) => d.hi)] : null },
  ];
  bind('metricCaption').textContent = m.caption;
  renderChart(bind('trendChart'), { type: m.type, labels, shortLabels: short, series, format: m.f, axisFormat: m.axis, height: 220 });
}

function renderMonthly(all) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // Group a year of archive days by month: { 'YYYY-MM': { temp: [], rain: [], sun: [] } }
  const agg = (yearly) => {
    const map = new Map();
    yearly.time.forEach((t, i) => {
      const k = t.slice(0, 7);
      if (!map.has(k)) map.set(k, { temp: [], rain: [], sun: [] });
      const m = map.get(k);
      const temp = yearly.temperature_2m_mean?.[i], rain = yearly.precipitation_sum?.[i], sun = yearly.sunshine_duration?.[i];
      if (Number.isFinite(temp)) m.temp.push(temp);
      if (Number.isFinite(rain)) m.rain.push(rain);
      if (Number.isFinite(sun)) m.sun.push(sun / 3600);
    });
    return map;
  };
  const block = bind('yearBlock');
  if (!all[K1].yearly || !all[K2].yearly) { block.hidden = true; return; }
  block.hidden = false;
  const A = agg(all[K1].yearly), B = agg(all[K2].yearly);
  const keys = [...A.keys()].filter((k) => B.has(k) && A.get(k).temp.length >= 10 && B.get(k).temp.length >= 10).sort().slice(-12);
  const avg = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : NaN);
  const total = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) : NaN);
  const labels = keys.map((k) => `${months[+k.slice(5) - 1]} ${k.slice(0, 4)}`);
  const shortLabels = keys.map((k) => months[+k.slice(5) - 1]);
  const series = (field, fn) => [
    { name: CITIES[K1].name, color: SLOT_COLORS[0], values: keys.map((k) => fn(A.get(k)[field])) },
    { name: CITIES[K2].name, color: SLOT_COLORS[1], values: keys.map((k) => fn(B.get(k)[field])) },
  ];
  renderChart(bind('monthlyChart'), {
    type: 'line', height: 190, labels, shortLabels, series: series('temp', avg),
    format: (v) => `${Math.round(v)}°`, axisFormat: (v) => `${Math.round(v)}°`,
  });
  renderChart(bind('monthlyRain'), {
    type: 'bar', height: 170, labels, shortLabels, series: series('rain', total),
    format: (v) => `${v.toFixed(2)}″`, axisFormat: (v) => `${+v.toFixed(1)}″`,
  });
  renderChart(bind('monthlySun'), {
    type: 'bar', height: 170, labels, shortLabels, series: series('sun', total),
    format: (v) => `${Math.round(v)} h`, axisFormat: (v) => `${Math.round(v)}h`,
  });
}

// ---------------------------------------------------------------- interactions

function setupNav() {
  const links = $$('.nav-link');
  const sections = links.map((l) => document.getElementById(l.dataset.nav));
  links.forEach((l) => l.addEventListener('click', (e) => {
    e.preventDefault();
    const target = document.getElementById(l.dataset.nav);
    target.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
    history.replaceState(null, '', `#${l.dataset.nav}`);
  }));
  const setActive = (id) => links.forEach((l) => {
    const on = l.dataset.nav === id;
    l.classList.toggle('is-active', on);
    if (on) l.setAttribute('aria-current', 'true'); else l.removeAttribute('aria-current');
  });
  const onScroll = () => {
    const line = window.innerHeight * 0.35;
    let current = sections[0].id;
    for (const s of sections) if (s.getBoundingClientRect().top <= line) current = s.id;
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = sections.at(-1).id;
    setActive(current);
    document.body.classList.toggle('is-scrolled', window.scrollY > 8);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}

function setupReveal() {
  const items = $$('[data-reveal]');
  if (reduceMotion() || !('IntersectionObserver' in window)) { items.forEach((i) => i.classList.add('in')); return; }
  const io = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }), { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
  items.forEach((i) => io.observe(i));
}

function updatedLabel(at) {
  const mins = Math.round((Date.now() - at) / 6e4);
  return `Updated ${mins < 2 ? 'just now' : `${mins} min ago`}`;
}

function toast(msg) {
  const t = bind('toast');
  t.textContent = msg; t.hidden = false;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.classList.remove('show'); setTimeout(() => (t.hidden = true), 300); }, 3200);
}

function cityFrom(c, key) {
  const { short, region } = splitName(c.name);
  return { key, name: short, short, region, fullName: c.name, lat: c.lat, lng: c.lon, tz: 'UTC' };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function labelMatchup() {
  const [c1, c2] = [CITIES[K1], CITIES[K2]];
  $$('.city-btn').forEach((b, i) => {
    const c = i === 0 ? c1 : c2;
    b.dataset.city = c.key;
    b.innerHTML = `<span class="city-name">${escapeHtml(c.name)}</span>${c.region ? `<small>${escapeHtml(c.region)}</small>` : ''}`;
    b.title = c.fullName;
  });
  $$('.c-one').forEach((n) => (n.textContent = c1.name));
  $$('.c-two').forEach((n) => (n.textContent = c2.name));
  $('#compare-title').textContent = `${c1.name} vs ${c2.name}`;
  document.title = `${c1.name} vs ${c2.name} · Two Skies`;
}

// ---------------------------------------------------------------- boot

let matchup = null;
let all = null;
let cityKey = K1;
let metric = 'temp';
let viz = null;
let loadToken = 0;

function updateSun() {
  if (!viz?.city) return;
  const s = viz.liveStats();
  bind('sunHeadline').textContent = s.headline;
  bind('sunSub').textContent = `${s.sub} · Solar noon ${s.solarNoon}, sun peaks at ${s.noonAlt}°`;
}

function renderCity(key, animate) {
  const run = () => {
    cityKey = key;
    store.set('ts-slot', key);
    const data = all[key];
    const otherKey = otherOf(key);
    $$('.city-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.city === key)));
    document.body.dataset.slot = key === K1 ? 'one' : 'two';
    applySky(data);
    renderHero(data);
    renderDays(data);
    viz.setCity(CITIES[key], CITIES[otherKey]);
    bind('otherCity').textContent = CITIES[otherKey].name;
    updateSun();
  };
  if (animate && document.startViewTransition && !reduceMotion()) document.startViewTransition(run);
  else run();
}

async function loadMatchup(m) {
  const token = ++loadToken;
  matchup = m;
  CITIES[K1] = cityFrom(m.a, K1);
  CITIES[K2] = cityFrom(m.b, K2);
  labelMatchup();
  document.body.classList.remove('has-error', 'is-empty');
  document.body.classList.add('is-loading');
  let loaded;
  try {
    loaded = await Promise.all([loadCity(K1), loadCity(K2)]);
  } catch (err) {
    if (token !== loadToken) return;
    console.error(err);
    document.body.classList.remove('is-loading');
    document.body.classList.add('has-error');
    bind('cond').textContent = 'Couldn’t load the weather.';
    bind('summary').innerHTML = '<button class="ghost-btn" type="button" data-retry>Try again</button>';
    $('[data-retry]').onclick = () => loadMatchup(matchup);
    return;
  }
  if (token !== loadToken) return; // a newer matchup was picked meanwhile
  all = { [K1]: loaded[0], [K2]: loaded[1] };
  viz.selected = null;
  renderCity(cityKey in all ? cityKey : K1, false);
  renderCompare(all, viz);
  renderTrend(all, metric);
  renderMonthly(all);
  bind('updated').textContent = updatedLabel(Math.min(loaded[0].fetchedAt, loaded[1].fetchedAt));
  document.body.classList.remove('is-loading');
  document.body.classList.add('is-ready');
}

function setMatchup(m) {
  commitMatchup(m);
  loadMatchup(m);
}

async function main() {
  setupReveal();
  setupNav();
  viz = new DaylightViz($('#daylight'));
  cityKey = store.get('ts-slot') === K2 ? K2 : K1;

  const init = initialMatchup();
  let onboarding = null;

  // Public API shared with the scoreboard (js/scoreboard.js).
  window.TwoSkies = Object.assign(window.TwoSkies || {}, {
    getMatchup: () => matchup,
    setMatchup: (m) => setMatchup(m),
    changeCities: () => onboarding?.open('edit'),
  });
  matchup = init.matchup;

  onboarding = setupOnboarding({
    getMatchup: () => matchup,
    fromLink: init.fromLink,
    onCommit: (a, b) => setMatchup({ a, b, since: defaultSince() }),
    onShare: () => matchup && share(`${CITIES[K1].name} vs ${CITIES[K2].name}`, shareUrl(matchup), toast),
  });

  $$('.city-btn').forEach((b) => b.addEventListener('click', () => all && b.dataset.city !== cityKey && renderCity(b.dataset.city, true)));
  $('.city-switch').addEventListener('keydown', (e) => {
    if (!all || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const next = otherOf(cityKey);
    renderCity(next, true);
    $(`.city-btn[data-city="${next}"]`).focus();
  });
  let sx = null, sy = null;
  const hero = $('#now');
  hero.addEventListener('touchstart', (e) => { if (e.target.closest('.hourly')) return; sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  hero.addEventListener('touchend', (e) => {
    if (sx == null || !all) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      const next = dx < 0 ? K2 : K1;
      if (next !== cityKey) renderCity(next, true);
    }
  });
  $$('[data-metric]').forEach((b) => b.addEventListener('click', () => {
    metric = b.dataset.metric;
    $$('[data-metric]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    if (all) renderTrend(all, metric);
  }));

  if (init.matchup) {
    if (init.fromLink) commitMatchup(init.matchup); // remember a shared matchup on this device
    loadMatchup(init.matchup);
  } else {
    document.body.classList.remove('is-loading');
    document.body.classList.add('is-empty');
  }

  setInterval(() => {
    if (!all) return;
    const data = all[cityKey];
    bind('clock').textContent = clockFmt(data.tz).format(new Date());
    updateSun();
    applySky(data);
    if (viz.selected === viz.todayIndex && !viz.playing) viz.drawArc(false);
  }, 30000);
}

main();
