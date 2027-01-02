// Small dependency-free SVG charts with a shared look, touch/mouse scrubbing and
// keyboard support. Replaces Chart.js (one less network request, consistent styling).

const NS = 'http://www.w3.org/2000/svg';
let uid = 0;

const el = (name, attrs = {}, parent) => {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
};

function niceRange(min, max, ticks = 4) {
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const step0 = span / ticks;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0);
  return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step, step };
}

function smoothPath(points) {
  // Monotone-ish Catmull-Rom → Bézier; keeps curves from overshooting too much.
  if (points.length < 2) return '';
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const t = 0.18;
    const c1 = [p1[0] + (p2[0] - p0[0]) * t, p1[1] + (p2[1] - p0[1]) * t];
    const c2 = [p2[0] - (p3[0] - p1[0]) * t, p2[1] - (p3[1] - p1[1]) * t];
    d += `C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

/**
 * Render a chart into `host`.
 * opts: {
 *   type: 'line' | 'bar',
 *   labels: string[],                 // x labels (full, used in tooltip)
 *   shortLabels?: string[],           // x axis labels
 *   series: [{ name, color, values, band?: [lo[], hi[]] }],
 *   format: (v) => string,            // value formatter
 *   height?: number, zero?: boolean
 * }
 */
export function renderChart(host, opts) {
  const id = ++uid;
  const draw = () => {
    host.innerHTML = '';
    const W = Math.max(280, host.clientWidth);
    const H = opts.height || 200;
    const pad = { t: 12, r: 8, b: 26, l: 36 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;
    const n = opts.labels.length;

    const all = opts.series.flatMap((s) => [...s.values, ...(s.band ? [...s.band[0], ...s.band[1]] : [])])
      .filter((v) => Number.isFinite(v));
    let lo = Math.min(...all), hi = Math.max(...all);
    if (opts.zero || opts.type === 'bar') lo = Math.min(0, lo);
    const r = niceRange(lo, hi);
    const y = (v) => pad.t + ih - ((v - r.min) / (r.max - r.min)) * ih;
    const step = iw / (opts.type === 'bar' ? n : Math.max(1, n - 1));
    const x = (i) => pad.l + (opts.type === 'bar' ? step * (i + 0.5) : step * i);

    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'chart-svg', 'aria-hidden': 'true' }, host);
    const defs = el('defs', {}, svg);

    // grid
    const grid = el('g', { class: 'chart-grid' }, svg);
    for (let v = r.min; v <= r.max + 1e-9; v += r.step) {
      el('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }, grid);
      const t = el('text', { x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, grid);
      t.textContent = opts.axisFormat ? opts.axisFormat(v) : +v.toFixed(2);
    }
    const xl = opts.shortLabels || opts.labels;
    const every = Math.ceil(n / Math.max(2, Math.floor(iw / 56)));
    for (let i = 0; i < n; i += every) {
      const t = el('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, grid);
      t.textContent = xl[i];
    }

    const plot = el('g', { class: 'chart-plot' }, svg);
    opts.series.forEach((s, si) => {
      const gid = `g${id}-${si}`;
      const grad = el('linearGradient', { id: gid, x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
      // Flat fills: solid bars, and no shaded area under lines.
      el('stop', { offset: '0%', 'stop-color': s.color, 'stop-opacity': opts.type === 'bar' ? 1 : 0 }, grad);
      el('stop', { offset: '100%', 'stop-color': s.color, 'stop-opacity': opts.type === 'bar' ? 1 : 0 }, grad);

      if (opts.type === 'bar') {
        const groups = opts.series.length;
        const bw = Math.max(2, Math.min(14, (step * 0.72) / groups));
        s.values.forEach((v, i) => {
          if (!Number.isFinite(v)) return;
          const bx = x(i) - (bw * groups) / 2 + si * bw;
          const h = Math.max(v > 0 ? 1.5 : 0, y(r.min > 0 ? r.min : 0) - y(v));
          el('rect', {
            x: bx + 0.5, y: y(r.min > 0 ? r.min : 0) - h, width: bw - 1, height: h, rx: Math.min(3, bw / 2),
            fill: `url(#${gid})`, class: 'chart-bar', style: `--i:${i}`,
          }, plot);
        });
        return;
      }

      if (s.band) {
        const top = s.band[1].map((v, i) => [x(i), y(v)]);
        const bot = s.band[0].map((v, i) => [x(i), y(v)]).reverse();
        const d = smoothPath(top) + 'L' + smoothPath(bot).slice(1) + 'Z';
        el('path', { d, fill: s.color, 'fill-opacity': 0.16, class: 'chart-band' }, plot);
      } else if (opts.area !== false) {
        const pts = s.values.map((v, i) => [x(i), y(v)]);
        el('path', { d: `${smoothPath(pts)}L${x(n - 1)},${y(r.min)}L${x(0)},${y(r.min)}Z`, fill: `url(#${gid})`, class: 'chart-area' }, plot);
      }
      const pts = s.values.map((v, i) => [x(i), y(v)]);
      el('path', { d: smoothPath(pts), stroke: s.color, class: 'chart-line', pathLength: 1 }, plot);
    });

    // crosshair + tooltip
    const cross = el('line', { class: 'chart-cross', y1: pad.t, y2: pad.t + ih }, svg);
    const dots = opts.series.map((s) => el('circle', { r: 4.5, fill: s.color, class: 'chart-dot' }, svg));
    const tip = document.createElement('div');
    tip.className = 'chart-tip';
    host.appendChild(tip);

    const show = (i) => {
      i = Math.max(0, Math.min(n - 1, i));
      host.dataset.active = i;
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i));
      opts.series.forEach((s, si) => {
        const v = s.values[i];
        dots[si].setAttribute('cx', x(i));
        dots[si].setAttribute('cy', Number.isFinite(v) ? y(v) : -10);
      });
      tip.innerHTML = `<b>${opts.labels[i]}</b>` + opts.series.map((s) =>
        `<span><i style="background:${s.color}"></i>${s.name}<em>${opts.format(s.values[i], i, s)}</em></span>`).join('');
      const tx = Math.min(W - tip.offsetWidth - 4, Math.max(4, x(i) - tip.offsetWidth / 2));
      tip.style.transform = `translate(${tx}px, 0)`;
      host.classList.add('is-active');
    };
    const hide = () => host.classList.remove('is-active');
    const idxAt = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const px = ((clientX - rect.left) / rect.width) * W;
      return Math.round(opts.type === 'bar' ? (px - pad.l) / step - 0.5 : (px - pad.l) / step);
    };
    svg.addEventListener('pointermove', (e) => show(idxAt(e.clientX)));
    svg.addEventListener('pointerdown', (e) => show(idxAt(e.clientX)));
    svg.addEventListener('pointerleave', hide);
    host.tabIndex = 0;
    host.onkeydown = (e) => {
      const cur = +(host.dataset.active ?? n - 1);
      if (e.key === 'ArrowRight') { show(cur + 1); e.preventDefault(); }
      if (e.key === 'ArrowLeft') { show(cur - 1); e.preventDefault(); }
      if (e.key === 'Escape') hide();
    };
    host.onblur = hide;
  };

  draw();
  let lastW = host.clientWidth;
  const ro = new ResizeObserver(() => {
    if (Math.abs(host.clientWidth - lastW) > 4) { lastW = host.clientWidth; draw(); }
  });
  ro.observe(host);
}
