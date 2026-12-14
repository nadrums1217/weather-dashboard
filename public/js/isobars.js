// Background: faint isobars, like the pressure lines on a weather map.
// The pressure field is made up but seeded from the two places in the matchup,
// so every matchup gets its own map. It is drawn once per size or matchup on an
// oversized canvas that CSS drifts slowly; it never redraws per frame.

const SPACING = 3.5;         // field units between isobars
const CELL = 10;            // CSS px per marching-squares cell

const canvas = document.createElement('canvas');
canvas.className = 'isobars';
canvas.setAttribute('aria-hidden', 'true');
document.body.prepend(canvas);
const ctx = canvas.getContext('2d');

let seed = 1;
let drawn = '';

function rng(s) {
  let x = s >>> 0 || 1;
  return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function seedFrom(m) {
  if (!m || !m.a || !m.b) return 1;
  const str = `${m.a.lat},${m.a.lon},${m.b.lat},${m.b.lon}`;
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A few broad highs and lows plus a gentle tilt, like a synoptic chart. */
function makeField(w, h) {
  const r = rng(seed);
  const span = Math.max(w, h);
  const systems = Array.from({ length: 6 }, (_, i) => ({
    x: r() * w, y: r() * h,
    s: span * (0.18 + r() * 0.22),
    a: (i % 2 ? -1 : 1) * (18 + r() * 22),
  }));
  const tx = (r() - 0.5) * 30 / span, ty = (r() - 0.5) * 30 / span;
  const f = (x, y) => {
    let v = 1012 + tx * x + ty * y;
    for (const p of systems) {
      const dx = x - p.x, dy = y - p.y;
      v += p.a * Math.exp(-(dx * dx + dy * dy) / (2 * p.s * p.s));
    }
    return v;
  };
  return { f, systems };
}

function draw() {
  const w = Math.ceil(window.innerWidth * 1.2), h = Math.ceil(window.innerHeight * 1.2);
  const key = `${w}x${h}:${seed}`;
  if (key === drawn) return;
  drawn = key;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = w * dpr; canvas.height = h * dpr;
  canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const { f, systems } = makeField(w, h);
  const cols = Math.ceil(w / CELL) + 1, rows = Math.ceil(h / CELL) + 1;
  const grid = new Float32Array(cols * rows);
  let lo = Infinity, hi = -Infinity;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const v = f(i * CELL, j * CELL);
    grid[j * cols + i] = v;
    if (v < lo) lo = v; if (v > hi) hi = v;
  }

  ctx.lineWidth = 1;
  ctx.lineCap = 'round';
  const start = Math.ceil(lo / SPACING) * SPACING;
  for (let level = start, n = 0; level <= hi; level += SPACING, n++) {
    // Every fourth line is a touch stronger, like the labelled isobars on a chart.
    ctx.strokeStyle = Math.round(level / SPACING) % 4 === 0 ? 'rgba(197, 211, 236, 0.14)' : 'rgba(197, 211, 236, 0.07)';
    ctx.beginPath();
    for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
      const a = grid[j * cols + i], b = grid[j * cols + i + 1];
      const c = grid[(j + 1) * cols + i + 1], d = grid[(j + 1) * cols + i];
      const idx = (a > level) | ((b > level) << 1) | ((c > level) << 2) | ((d > level) << 3);
      if (idx === 0 || idx === 15) continue;
      const x = i * CELL, y = j * CELL;
      const lerp = (p, q) => (level - p) / (q - p);
      const T = [x + CELL * lerp(a, b), y];
      const R = [x + CELL, y + CELL * lerp(b, c)];
      const B = [x + CELL * lerp(d, c), y + CELL];
      const L = [x, y + CELL * lerp(a, d)];
      const seg = (p, q) => { ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); };
      switch (idx) {
        case 1: case 14: seg(L, T); break;
        case 2: case 13: seg(T, R); break;
        case 3: case 12: seg(L, R); break;
        case 4: case 11: seg(R, B); break;
        case 6: case 9: seg(T, B); break;
        case 7: case 8: seg(L, B); break;
        case 5: seg(L, T); seg(R, B); break;
        case 10: seg(T, R); seg(L, B); break;
      }
    }
    ctx.stroke();
  }

  // Mark the centres of the systems that sit on screen with a quiet H or L.
  ctx.font = '600 15px "Roboto Flex", Roboto, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(197, 211, 236, 0.18)';
  for (const p of systems) {
    if (Math.abs(p.a) < 24 || p.x < 40 || p.y < 40 || p.x > w - 40 || p.y > h - 40) continue;
    ctx.fillText(p.a > 0 ? 'H' : 'L', p.x, p.y);
  }
}

function setMatchup(m) {
  seed = seedFrom(m);
  draw();
}

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(draw, 200);
});
document.addEventListener('twoskies:matchup', (e) => setMatchup(e.detail));

// app.js may not have published the matchup yet when this runs.
const initial = () => setMatchup(window.TwoSkies?.getMatchup?.());
if (window.TwoSkies?.getMatchup?.()) initial();
else { draw(); setTimeout(initial, 300); }
