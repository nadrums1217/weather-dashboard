// Solar position and sun-event math.
// Formulas follow the standard low-precision solar model (Meeus / NOAA, as popularised
// by the SunCalc library). Accurate to about a minute at mid latitudes, which is far
// below what the eye can tell apart on a chart.

const RAD = Math.PI / 180;
const DAY_MS = 864e5;
const J1970 = 2440588;
const J2000 = 2451545;
const OBLIQUITY = RAD * 23.4397;
const J0 = 0.0009;

const toJulian = (ms) => ms / DAY_MS - 0.5 + J1970;
const fromJulian = (j) => (j + 0.5 - J1970) * DAY_MS;
const toDays = (ms) => toJulian(ms) - J2000;

const declination = (l) => Math.asin(Math.sin(OBLIQUITY) * Math.sin(l));
const rightAscension = (l) => Math.atan2(Math.sin(l) * Math.cos(OBLIQUITY), Math.cos(l));
const siderealTime = (d, lw) => RAD * (280.16 + 360.9856235 * d) - lw;
const meanAnomaly = (d) => RAD * (357.5291 + 0.98560028 * d);

function eclipticLongitude(M) {
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  return M + C + RAD * 102.9372 + Math.PI;
}

/** Sun altitude in degrees above the horizon at a UTC instant (ms). */
export function sunAltitude(ms, lat, lng) {
  const lw = RAD * -lng;
  const phi = RAD * lat;
  const d = toDays(ms);
  const L = eclipticLongitude(meanAnomaly(d));
  const dec = declination(L);
  const H = siderealTime(d, lw) - rightAscension(L);
  return Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H)) / RAD;
}

// Sun altitude (degrees) that defines each event. Sunrise uses -0.833 to allow for
// refraction and the sun's radius.
export const EVENTS = {
  sun: -0.833,
  civil: -6,
  nautical: -12,
  astronomical: -18,
};

/**
 * Sun events for the day that contains `ms` (any instant that day, ideally local noon).
 * Returns UTC ms for noon and a {rise, set} pair per event (NaN when it never happens).
 */
export function sunTimes(ms, lat, lng) {
  const lw = RAD * -lng;
  const phi = RAD * lat;
  const d = toDays(ms);
  const n = Math.round(d - J0 - lw / (2 * Math.PI));
  const ds = J0 + lw / (2 * Math.PI) + n;
  const M = meanAnomaly(ds);
  const L = eclipticLongitude(M);
  const dec = declination(L);
  const transit = (a) => J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
  const jNoon = transit(ds);

  const out = { noon: fromJulian(jNoon) };
  for (const [name, deg] of Object.entries(EVENTS)) {
    const h = deg * RAD;
    const w = Math.acos((Math.sin(h) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)));
    const jSet = transit(J0 + (w + lw) / (2 * Math.PI) + n);
    const jRise = jNoon - (jSet - jNoon);
    out[name] = { rise: fromJulian(jRise), set: fromJulian(jSet) };
  }
  out.dayLengthMs = out.sun.set - out.sun.rise;
  out.noonAltitude = sunAltitude(out.noon, lat, lng);
  return out;
}

// ---------- Time-zone helpers (city-local clock, independent of the viewer's zone) ----------

const partsCache = new Map();
function partsFormatter(tz) {
  if (!partsCache.has(tz)) {
    partsCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return partsCache.get(tz);
}

/** Wall-clock parts of an instant in a time zone. */
export function zonedParts(ms, tz) {
  const p = {};
  for (const { type, value } of partsFormatter(tz).formatToParts(new Date(ms))) p[type] = value;
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour % 24, minute: +p.minute, second: +p.second,
  };
}

/** Minutes after local midnight for an instant in a time zone. */
export function minutesOfDay(ms, tz) {
  const p = zonedParts(ms, tz);
  return p.hour * 60 + p.minute + p.second / 60;
}

/** Offset (minutes) of a time zone from UTC at an instant. */
export function tzOffsetMinutes(ms, tz) {
  const p = zonedParts(ms, tz);
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUTC - Math.floor(ms / 1000) * 1000) / 6e4);
}

/** UTC ms for a wall-clock time in a time zone. */
export function zonedTimeToUtc(y, m, d, h, min, tz) {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const off1 = tzOffsetMinutes(guess, tz);
  const t = guess - off1 * 6e4;
  const off2 = tzOffsetMinutes(t, tz);
  return off1 === off2 ? t : guess - off2 * 6e4;
}

/** Local calendar date (YYYY-MM-DD) for an instant in a time zone. */
export function zonedDateKey(ms, tz) {
  const p = zonedParts(ms, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
