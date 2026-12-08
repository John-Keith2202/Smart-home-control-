// The window behind the glass tiles: a galaxy at night, trees by day, blended through dusk and dawn.
// Drawn once (seeded, so it looks the same every visit); only the stars twinkle, and only while the tiles are out.
//   PanelSky.mount(el)      build it inside el
//   PanelSky.set(daylight)  follow the time of day (Daylight.at(): day 0…1, golden 0…1)
//   PanelSky.active(on)     animate only while the panel is open
(() => {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  let host, canvas, ctx, stars = [], night = 1, running = false, frame = 0, last = 0, shooting = null, nextShot = 0;

  // ------------------------------------------------------------------ night: stars on a canvas over CSS nebulae
  function makeStars(w, h) {
    const r = rng(7);
    stars = [];
    // the Milky Way: a band from bottom-left to top-right, dense with faint stars
    const ax = -0.1 * w, ay = 0.95 * h, bx = 1.1 * w, by = 0.05 * h;
    const len = Math.hypot(bx - ax, by - ay), nx = -(by - ay) / len, ny = (bx - ax) / len;
    for (let i = 0; i < 520; i++) {
      const t = r(), g = (r() + r() + r() - 1.5) * 0.16 * w;          // roughly normal across the band
      stars.push({ x: ax + (bx - ax) * t + nx * g, y: ay + (by - ay) * t + ny * g, s: 0.35 + r() * 0.6, a: 0.25 + r() * 0.5, sp: 0.5 + r() * 2, ph: r() * 6.3, hue: r() });
    }
    for (let i = 0; i < 260; i++) stars.push({ x: r() * w, y: r() * h, s: 0.4 + r() * 0.9, a: 0.35 + r() * 0.6, sp: 0.4 + r() * 1.8, ph: r() * 6.3, hue: r() });
    // a few bright ones: these are what still glint through the frosted glass
    for (let i = 0; i < 22; i++) stars.push({ x: r() * w, y: r() * h, s: 1.3 + r() * 1.4, a: 0.9, sp: 0.3 + r(), ph: r() * 6.3, hue: r(), big: true });
  }

  function size() {
    const dpr = Math.min(2, devicePixelRatio || 1), w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    makeStars(w, h);
    draw(performance.now());
  }

  const tint = (hue) => (hue < 0.15 ? '255, 214, 170' : hue > 0.85 ? '170, 200, 255' : '255, 250, 240');   // a few warm, a few blue
  function draw(now) {
    if (!ctx) return;
    const w = host.clientWidth, h = host.clientHeight, t = now / 1000, still = reduced.matches || !running;
    ctx.clearRect(0, 0, w, h);
    if (night < 0.02) return;
    for (const s of stars) {
      const tw = still ? 1 : 0.65 + 0.35 * Math.sin(t * s.sp + s.ph);
      const a = s.a * tw * night;
      ctx.fillStyle = `rgba(${tint(s.hue)}, ${a.toFixed(3)})`;
      if (s.big) {
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.s * 6);
        g.addColorStop(0, `rgba(${tint(s.hue)}, ${(a * 0.55).toFixed(3)})`);
        g.addColorStop(1, `rgba(${tint(s.hue)}, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.s * 6, 0, 6.283); ctx.fill();
        ctx.fillStyle = `rgba(255, 255, 255, ${a.toFixed(3)})`;
      }
      ctx.beginPath(); ctx.arc(s.x, s.y, s.s, 0, 6.283); ctx.fill();
    }
    // now and then, a shooting star
    if (!still) {
      if (!shooting && now > nextShot) { const r = Math.random; shooting = { x: w * (0.3 + r() * 0.7), y: h * r() * 0.4, t0: now, dx: -(160 + r() * 120), dy: 90 + r() * 80 }; }
      if (shooting) {
        const k = (now - shooting.t0) / 900;
        if (k >= 1) { shooting = null; nextShot = now + 9000 + Math.random() * 9000; }
        else {
          const x = shooting.x + shooting.dx * k, y = shooting.y + shooting.dy * k;
          const g = ctx.createLinearGradient(x, y, x - shooting.dx * 0.25, y - shooting.dy * 0.25);
          g.addColorStop(0, `rgba(255, 255, 255, ${(0.9 * (1 - k) * night).toFixed(3)})`); g.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.strokeStyle = g; ctx.lineWidth = 1.4; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - shooting.dx * 0.25, y - shooting.dy * 0.25); ctx.stroke();
        }
      }
    }
  }

  function loop(now) {
    frame = 0;
    if (!running) return;
    if (now - last > 33) { last = now; draw(now); }           // ~30 fps is plenty for a twinkle
    frame = requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------------ day: trees, drawn as SVG
  function el(name, attrs, parent) {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function trees() {
    const r = rng(42);
    const svg = el('svg', { viewBox: '0 0 400 900', preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': 'true' });
    const defs = el('defs', {}, svg);
    const grad = (id, stops, attrs = {}) => { const g = el('linearGradient', { id, ...attrs }, defs); stops.forEach(([o, c, a = 1]) => el('stop', { offset: o, 'stop-color': c, 'stop-opacity': a }, g)); };
    grad('ts-sky', [[0, '#a9d6ef'], [0.55, '#d8ecd9'], [1, '#eef3d6']], { x2: 0, y2: 1 });
    grad('ts-ray', [[0, '#fffbe6', 0.55], [1, '#fffbe6', 0]], { x1: 1, y1: 0, x2: 0.2, y2: 1 });
    grad('ts-bark', [[0, '#3d2f23'], [0.5, '#5a4532'], [1, '#33271d']]);
    const blur = (id, sd) => el('feGaussianBlur', { stdDeviation: sd }, el('filter', { id, x: '-30%', y: '-30%', width: '160%', height: '160%' }, defs));
    blur('ts-far', 7); blur('ts-mid', 1.2); blur('ts-bokeh', 5);

    el('rect', { class: 'ts-light', width: 400, height: 900, fill: 'url(#ts-sky)' }, svg);
    el('circle', { class: 'ts-light', cx: 330, cy: 70, r: 160, fill: '#fff7d6', 'fill-opacity': 0.55, filter: 'url(#ts-far)' }, svg);   // the sun, through leaves

    // leaf = an oval pointing outwards from the cluster's middle (round = soft blobs, for far trees)
    const cluster = (g, cx, cy, rad, n, colors, rmin, rmax, round = false) => {
      for (let i = 0; i < n; i++) {
        const a = r() * 6.283, d = Math.sqrt(r()) * rad, size = rmin + r() * (rmax - rmin);
        const x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d * 0.8, fill = colors[Math.floor(r() * colors.length)];
        if (round) { el('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: size.toFixed(1), fill }, g); continue; }
        const deg = (a * 180) / Math.PI + (r() - 0.5) * 50;
        el('ellipse', { cx: x.toFixed(1), cy: y.toFixed(1), rx: size.toFixed(1), ry: (size * (0.42 + r() * 0.18)).toFixed(1), fill, transform: `rotate(${deg.toFixed(0)} ${x.toFixed(1)} ${y.toFixed(1)})` }, g);
      }
    };
    // far trees: soft, pale
    const far = el('g', { class: 'ts-light', filter: 'url(#ts-far)' }, svg);
    for (let i = 0; i < 9; i++) cluster(far, r() * 400, 380 + r() * 260, 70, 14, ['#9cc79a', '#a9cf9b', '#8dbb8c'], 18, 40, true);

    // two trunks with branches
    const wood = el('g', { fill: 'none', stroke: 'url(#ts-bark)', 'stroke-linecap': 'round' }, svg);
    el('path', { d: 'M40 910 C 52 760, 30 600, 70 430 S 96 210, 70 -10', 'stroke-width': 30 }, wood);
    el('path', { d: 'M62 520 C 120 470, 170 430, 230 300', 'stroke-width': 11 }, wood);
    el('path', { d: 'M74 300 C 120 250, 150 200, 200 120', 'stroke-width': 8 }, wood);
    el('path', { d: 'M372 910 C 360 770, 380 640, 352 500 S 330 300, 360 120', 'stroke-width': 18 }, wood);
    el('path', { d: 'M356 420 C 320 380, 290 350, 250 330', 'stroke-width': 7 }, wood);

    // canopy: clusters along the branches, each swaying gently on its own
    const leaves = [
      [210, 290, 80], [190, 120, 90], [90, 230, 80], [320, 330, 70], [330, 140, 90], [120, 430, 60], [260, 200, 70], [60, 80, 90],
    ];
    leaves.forEach(([x, y, rad], i) => {
      const g = el('g', { class: 'sway', style: `--dur:${(6 + r() * 4).toFixed(1)}s;--delay:-${(r() * 6).toFixed(1)}s;transform-origin:${x}px ${y + rad}px` }, svg);
      cluster(g, x, y, rad, 46, ['#4f8a46', '#5f9a52', '#6fae5b', '#3f7a3c'], 14, 28);
      const hi = el('g', { filter: 'url(#ts-mid)' }, g);
      cluster(hi, x + 12, y - 16, rad * 0.6, 16, ['#9fd27a', '#b7df86'], 7, 15);      // sunlit leaves on top
      if (i % 3 === 0) cluster(el('g', { opacity: 0.85 }, g), x - 10, y + 22, rad * 0.7, 8, ['#2f5a31', '#35663a'], 12, 22);
    });

    // light through the leaves: rays, and soft bokeh spots
    const rays = el('g', { class: 'ts-light ts-rays', style: 'mix-blend-mode:screen' }, svg);
    [[300, 0, 380, 0, 120, 900, 40, 900], [250, 0, 290, 0, 20, 700, -20, 700], [360, 0, 400, 0, 260, 900, 210, 900]].forEach((p) => el('polygon', { points: p.join(' '), fill: 'url(#ts-ray)' }, rays));
    const bokeh = el('g', { class: 'ts-light', filter: 'url(#ts-bokeh)', style: 'mix-blend-mode:screen' }, svg);
    for (let i = 0; i < 26; i++) el('circle', { cx: (r() * 400).toFixed(1), cy: (r() * 620).toFixed(1), r: (5 + r() * 14).toFixed(1), fill: '#fff6cf', opacity: (0.25 + r() * 0.45).toFixed(2) }, bokeh);

    // the floor of the wood: grass at the bottom
    const grass = el('g', {}, svg);
    cluster(grass, 200, 900, 260, 60, ['#4d8a43', '#5c9a4c', '#3f7a3a', '#6aa955'], 14, 32);
    return svg;
  }

  // ------------------------------------------------------------------ public
  function mount(parent) {
    host = parent;
    host.innerHTML = '<div class="sky-galaxy"><canvas></canvas></div><div class="sky-trees"></div><div class="sky-warm"></div>';
    canvas = host.querySelector('canvas');
    ctx = canvas.getContext('2d');
    host.querySelector('.sky-trees').appendChild(trees());
    new ResizeObserver(size).observe(host);
  }
  function set(info) {
    if (!host) return;
    night = Math.max(0, Math.min(1, 1 - info.day * 1.3));     // stars fade out a little before full day
    host.style.setProperty('--sky-day', info.day.toFixed(3));
    host.style.setProperty('--sky-warm', (info.golden * Math.max(info.day, 0.25)).toFixed(3));
    if (!running) draw(performance.now());
  }
  function active(on) {
    running = on && !reduced.matches;
    if (running && !frame) frame = requestAnimationFrame(loop);
    if (!running) { cancelAnimationFrame(frame); frame = 0; draw(performance.now()); }
  }
  window.PanelSky = { mount, set, active };
})();
