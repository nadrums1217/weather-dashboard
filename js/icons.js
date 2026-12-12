// Animated SVG weather icons keyed by WMO weather code.
// One consistent style instead of platform-dependent emoji (Law of Similarity).

export const CONDITIONS = {
  0: ['Clear', 'clear'],
  1: ['Mostly clear', 'partly'],
  2: ['Partly cloudy', 'partly'],
  3: ['Overcast', 'cloudy'],
  45: ['Fog', 'fog'],
  48: ['Freezing fog', 'fog'],
  51: ['Light drizzle', 'drizzle'],
  53: ['Drizzle', 'drizzle'],
  55: ['Heavy drizzle', 'drizzle'],
  56: ['Freezing drizzle', 'sleet'],
  57: ['Freezing drizzle', 'sleet'],
  61: ['Light rain', 'rain'],
  63: ['Rain', 'rain'],
  65: ['Heavy rain', 'rain'],
  66: ['Freezing rain', 'sleet'],
  67: ['Freezing rain', 'sleet'],
  71: ['Light snow', 'snow'],
  73: ['Snow', 'snow'],
  75: ['Heavy snow', 'snow'],
  77: ['Snow grains', 'snow'],
  80: ['Light showers', 'rain'],
  81: ['Showers', 'rain'],
  82: ['Heavy showers', 'rain'],
  85: ['Snow showers', 'snow'],
  86: ['Heavy snow showers', 'snow'],
  95: ['Thunderstorm', 'storm'],
  96: ['Thunderstorm, hail', 'storm'],
  99: ['Thunderstorm, hail', 'storm'],
};

export function condition(code) {
  const [label, kind] = CONDITIONS[code] || ['Unknown', 'partly'];
  return { label, kind };
}

const sun = (cx = 32, cy = 32, r = 11) => `
  <g class="wx-sun">
    <g class="wx-rays" style="transform-origin:${cx}px ${cy}px">
      ${Array.from({ length: 8 }, (_, i) => {
        const a = (i * Math.PI) / 4;
        const x1 = cx + Math.cos(a) * (r + 5), y1 = cy + Math.sin(a) * (r + 5);
        const x2 = cx + Math.cos(a) * (r + 10), y2 = cy + Math.sin(a) * (r + 10);
        return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
      }).join('')}
    </g>
    <circle cx="${cx}" cy="${cy}" r="${r}"/>
  </g>`;

const moon = (cx = 32, cy = 30) => `
  <g class="wx-moon"><path d="M${cx + 6} ${cy - 13}a14 14 0 1 0 8 22a12 12 0 0 1-8-22z"/></g>`;

const cloud = (cls = 'wx-cloud', dx = 0, dy = 0) => `
  <path class="${cls}" transform="translate(${dx} ${dy})"
    d="M20 46h26a10 10 0 0 0 0-20a14 14 0 0 0-27-3a11 11 0 0 0 1 23z"/>`;

const drops = (n = 3, cls = 'wx-drop') => Array.from({ length: n }, (_, i) =>
  `<line class="${cls}" style="animation-delay:${(i * 0.33).toFixed(2)}s" x1="${24 + i * 9}" y1="50" x2="${21 + i * 9}" y2="58"/>`).join('');

const flakes = (n = 3) => Array.from({ length: n }, (_, i) =>
  `<circle class="wx-flake" style="animation-delay:${(i * 0.5).toFixed(2)}s" cx="${24 + i * 9}" cy="54" r="2.2"/>`).join('');

/** Return an inline SVG string for a WMO code. */
export function weatherIcon(code, isDay = true, size = 48) {
  const { kind, label } = condition(code);
  const celestial = isDay ? sun(24, 24, 9) : moon(26, 24);
  let body;
  switch (kind) {
    case 'clear': body = isDay ? sun() : moon(30, 32); break;
    case 'partly': body = celestial + cloud('wx-cloud wx-front', 4, 4); break;
    case 'cloudy': body = cloud('wx-cloud wx-back', 8, -6) + cloud('wx-cloud wx-front', -2, 2); break;
    case 'fog': body = cloud('wx-cloud wx-back', 0, -6) +
      `<g class="wx-fog"><line x1="14" y1="48" x2="50" y2="48"/><line x1="18" y1="55" x2="46" y2="55"/></g>`; break;
    case 'drizzle': body = cloud('wx-cloud wx-front', 0, -4) + drops(3, 'wx-drop wx-light'); break;
    case 'rain': body = cloud('wx-cloud wx-front', 0, -4) + drops(4); break;
    case 'sleet': body = cloud('wx-cloud wx-front', 0, -4) + drops(2) + flakes(1); break;
    case 'snow': body = cloud('wx-cloud wx-front', 0, -4) + flakes(3); break;
    case 'storm': body = cloud('wx-cloud wx-dark', 0, -4) +
      `<path class="wx-bolt" d="M34 46l-6 9h6l-4 8 10-11h-6l4-6z"/>`; break;
    default: body = celestial;
  }
  return `<svg class="wx wx-${kind}" viewBox="0 0 64 64" width="${size}" height="${size}" role="img" aria-label="${label}">${body}</svg>`;
}
