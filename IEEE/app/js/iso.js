// ES-Wagen Homes: the isometric drawing kit shared by the house and its rooms (SVG strings).
//
// Scale: 1 unit = 0.5 m. x runs down-right, y down-left, z up; the viewer looks from the +x +y corner,
// so the walls at x = 0 and y = 0 are the far walls, and a box shows its top, its y + d face (front-left)
// and its x + w face (front-right).
//
// Surfaces are materials with a night colour and a day colour; paint(svg, day) blends them into CSS
// variables on that <svg> (--m-wood for a top, --m-wood-l and --m-wood-r for the shaded sides).
(() => {
  'use strict';
  const C = Math.cos(Math.PI / 6);
  const P = (x, y, z = 0) => [(x - y) * C, (x + y) * 0.5 - z];
  const n3 = (v) => +v.toFixed(3);
  const pts = (...ps) => ps.map((p) => p.map(n3).join(',')).join(' ');

  // ------------------------------------------------------------------ materials: [night, day]
  const MATERIALS = {
    floor: ['#4a3a2f', '#c9a680'], board: ['#3f3128', '#b48f69'],
    slabL: ['#241a14', '#6f5541'], slabR: ['#1c140f', '#5c4636'],
    wallL: ['#2c231d', '#d8ccbe'], wallR: ['#372b23', '#ece2d6'], wallEnd: ['#1d1612', '#a29182'], cap: ['#5d4c40', '#f5eee6'],
    coveDark: ['#2a211b', '#c8bbac'], coveL: ['#3a2e26', '#dfd4c7'], coveR: ['#41342b', '#f0e7dc'],
    frame: ['#5a4b40', '#f3ebe1'], sill: ['#6a594c', '#eee5da'], rod: ['#7a6a5c', '#8c7b68'],
    curtain: ['#7d6b5c', '#d9c8b4'], fold: ['#56493e', '#bba893'],
    door: ['#43362d', '#b99979'], doorPanel: ['#3b2f27', '#a8896a'], knob: ['#b9a893', '#6f5e4c'], plate: ['#cbbfb1', '#fbf7f1'],
    skirting: ['#4f4137', '#f2eae0'], rug: ['#4f3a2e', '#b59d85'], rugIn: ['#5a4334', '#c7af96'],
    soil: ['#2a201a', '#4a3a2c'], pot: ['#7b6a5c', '#e7dbcc'], stem: ['#4a3b2c', '#6b5a40'],
    leaf0: ['#2f4a3a', '#4e7a55'], leaf1: ['#3a5a46', '#5f8f63'], leaf2: ['#33503f', '#558259'], leaf3: ['#406650', '#6e9f6e'],
    tv: ['#202020', '#2b2b2b'], screen: ['#0b1115', '#1b252b'], screenHi: ['#121b20', '#3a4b54'],
    wood: ['#4d3b2e', '#a6815d'], woodDark: ['#2c221b', '#6e5440'], woodLine: ['#2e231b', '#7d6047'], handle: ['#8f7d6a', '#5e4c3b'], metal: ['#22201f', '#3d3936'],
    fabric: ['#5b4a3f', '#a79080'], fabricLight: ['#6a5749', '#b8a191'],
    vase: ['#8a7a6a', '#bcae9e'], mug: ['#d8cfc4', '#f5efe8'], case: ['#d3c8bb', '#f1ece5'],
    // the rest of the house
    tile: ['#3b3733', '#d6d0c6'], tileLine: ['#2e2a27', '#bfb7ab'], tileLight: ['#44413e', '#e9e7e2'], tileLightLine: ['#383532', '#cfcbc4'],
    concrete: ['#363230', '#a8a29a'], concreteLine: ['#2b2826', '#948d84'],
    cabinet: ['#33403d', '#7d978f'], counter: ['#5c554f', '#ece7df'], steel: ['#4f5254', '#c5c9cc'], hobGlass: ['#121212', '#1d1d1d'],
    white: ['#8a857f', '#f4f1ec'], bedding: ['#6b625a', '#ebe5db'], pillow: ['#7b7169', '#faf7f2'], throw: ['#5b3f33', '#b4775a'],
    chair: ['#4a3a2f', '#8d6e55'], seat: ['#5e4c40', '#c2a993'],
    car: ['#28343b', '#4e6d80'], carDark: ['#1a2329', '#33495a'], carGlass: ['#11181c', '#2b3c46'], tyre: ['#141211', '#1f1c1a'],
    porcelain: ['#8f8a85', '#f7f5f2'], water: ['#2c4650', '#9fd0de'], mirror: ['#26343a', '#b4ccd4'],
    shelf: ['#3b3836', '#8c8782'], crate0: ['#5b4a37', '#b08e63'], crate1: ['#3e4a50', '#7d97a3'], crate2: ['#5a3d34', '#a8735f'],
    stair: ['#4d3c30', '#c09a74'], rail: ['#5d5148', '#d9d1c7'], well: ['#140f0c', '#3d3128'],
    acBody: ['#8f8a84', '#f2f0ec'], laptop: ['#3c3c3e', '#9ea2a6'],
    // outside (exterior.js): travertine cladding, white render, a charcoal frame, wood, glass, the garden
    stone: ['#4b4239', '#e6dbc9'], stoneLine: ['#3b342e', '#cfc1ab'], render: ['#57524c', '#f6f3ee'],
    charcoal: ['#1f2328', '#3d4652'], woodClad: ['#4a3022', '#a0663f'], woodCladLine: ['#3a251a', '#7f4f30'],
    extGlass: ['#151c21', '#86a9bd'], garageDoor: ['#2d2f31', '#6a7076'], garageLine: ['#232527', '#565b60'],
    lawn: ['#1f2d1b', '#74b04c'], lawnStripe: ['#233320', '#82bd57'], earth: ['#2a211b', '#7a5f45'],
    paver: ['#4a4743', '#e9e5dd'], paverLine: ['#3a3835', '#cfcac0'], gravel: ['#3a3733', '#c9c3b8'],
    solar: ['#121924', '#2a3c58'], solarLine: ['#2a3442', '#6f86a6'], trunk: ['#3b2d22', '#7b5b3e'],
    carWhite: ['#77726c', '#f0efeb'],
    // the hall and its stairs: light oak, white risers, blush walls, a cream upholstered nook, brass
    oak: ['#4a3a2c', '#d3b48e'], oakLine: ['#3d3025', '#bf9c74'], tread: ['#5a4535', '#d9b78c'], riser: ['#5f5852', '#f3eee7'],
    trim: ['#6e6862', '#fbf8f3'], blush: ['#3b2c28', '#ebd0c6'], lining: ['#7a6f64', '#f6efe4'], seam: ['#5b5148', '#dccdbb'],
    nookWall: ['#5d534b', '#f3e9dc'], cushion: ['#80746a', '#f8f1e7'], brass: ['#7a6038', '#d6aa5e'],
    pinkPillow: ['#6c4943', '#e6a796'], creamPillow: ['#7a6e62', '#f1e6d6'], peachPillow: ['#74574b', '#eab9a2'],
    roof: ['#30271f', '#e2d5c6'], beam: ['#463527', '#b48a60'],
    shag: ['#6a6058', '#f0e8dd'], shagFleck: ['#776d64', '#fdf9f3'], print: ['#6e645b', '#f5eee3'], gold: ['#6e5733', '#caa064'],
  };
  const BOOKS = ['#6b4a35', '#3f5b57', '#8a5a3c', '#5d4a3e', '#2f4a44', '#7a6248', '#4e3b30', '#9a8468'];
  const mul = (hex, k) => '#' + [1, 3, 5].map((i) => Math.round(Math.min(255, parseInt(hex.slice(i, i + 2), 16) * k)).toString(16).padStart(2, '0')).join('');
  BOOKS.forEach((c, i) => { MATERIALS['book' + i] = [c, mul(c, 1.75)]; });
  const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');

  // a material's face: 'floor' is the lit top, 'floor-l' the front-left side, 'floor-r' the front-right side
  const M = (name) => (name.startsWith('#') || name === 'transparent' ? name : `var(--m-${name})`);
  const poly = (fill, ...ps) => `<polygon style="fill:${M(fill)}" points="${pts(...ps)}"/>`;
  const seg = (stroke, w, a, b, extra = '') => `<line x1="${n3(a[0])}" y1="${n3(a[1])}" x2="${n3(b[0])}" y2="${n3(b[1])}" style="stroke:${M(stroke)}" stroke-width="${w}" stroke-linecap="round" ${extra}/>`;
  const circle = (fill, [cx, cy], r, extra = '') => `<circle cx="${n3(cx)}" cy="${n3(cy)}" r="${r}" style="fill:${M(fill)}" ${extra}/>`;

  // a box with its three visible faces. m is a material name, or { top, left, right } with one per face
  function box(x, y, z, w, d, h, m) {
    const c = typeof m === 'string' ? { top: m, left: m + '-l', right: m + '-r' } : m;
    return poly(c.left, P(x, y + d, z), P(x + w, y + d, z), P(x + w, y + d, z + h), P(x, y + d, z + h))
      + poly(c.right, P(x + w, y, z), P(x + w, y + d, z), P(x + w, y + d, z + h), P(x + w, y, z + h))
      + poly(c.top, P(x, y, z + h), P(x + w, y, z + h), P(x + w, y + d, z + h), P(x, y + d, z + h));
  }
  const legs = (x, y, w, d, h, s, m) => box(x + 0.05, y + 0.05, 0, s, s, h, m) + box(x + w - s - 0.05, y + 0.05, 0, s, s, h, m)
    + box(x + 0.05, y + d - s - 0.05, 0, s, s, h, m) + box(x + w - s - 0.05, y + d - s - 0.05, 0, s, s, h, m);
  // a flat rectangle on the floor (or at height z)
  const rect = (m, x, y, w, d, z = 0.01) => poly(m, P(x, y, z), P(x + w, y, z), P(x + w, y + d, z), P(x, y + d, z));
  // a rectangle on the wall x = 0 (y from y0 to y1, z from z0 to z1), or on the wall y = 0
  const onWallX = (m, y0, y1, z0, z1, x = 0) => poly(m, P(x, y0, z0), P(x, y1, z0), P(x, y1, z1), P(x, y0, z1));
  const onWallY = (m, x0, x1, z0, z1, y = 0) => poly(m, P(x0, y, z0), P(x1, y, z0), P(x1, y, z1), P(x0, y, z1));

  // a small seeded random, so the same room comes out the same on every load
  let s = 7;
  const seed = (v) => { s = v; };
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);

  // a gradient whose lines of equal colour run along a wall, so light fades straight down it
  //   wall x = 0 (and the floor beside it) fades along (0.5, cos30); wall y = 0 along (−0.5, cos30)
  function wash(id, from, side, depth, stops, color = '#ffc27a') {
    const k = depth * C, dx = side * 0.5 * k, dy = C * k;
    return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n3(from[0])}" y1="${n3(from[1])}" x2="${n3(from[0] + dx)}" y2="${n3(from[1] + dy)}">${
      stops.map(([o, a]) => `<stop offset="${o}" stop-color="${color}" stop-opacity="${a}"/>`).join('')}</linearGradient>`;
  }
  // an LED strip: a soft glow and a bright core over the dark strip itself. The glow and the bright core are
  // drawn as one dash the length of the strip (pathLength 1), so switching on can run the light along it
  const strip = (a, b) => seg('#ffb862', 0.32, a, b, 'class="strip-glow" filter="url(#hn-soft)" pathLength="1"')
    + seg('#6b5a4e', 0.06, a, b, 'class="strip-core"') + seg('#fff2d6', 0.06, a, b, 'class="strip-lit" pathLength="1"');
  // a pool of light on the floor around (x, y)
  const pool = (x, y, r) => { const [cx, cy] = P(x, y); return `<ellipse cx="${n3(cx)}" cy="${n3(cy)}" rx="${n3(r * C * 1.15)}" ry="${n3(r * 0.62)}" fill="url(#hn-glow)"/>`; };

  // a pendant: a cord from the ceiling (zTop) to a shade at zShade, over (x, y)
  function pendant(x, y, zTop, zShade, size = 0.75) {
    const top = P(x, y, zTop), [sx, sy] = P(x, y, zShade);
    return {
      body: `${seg('#6b5a4e', 0.04, top, [sx, sy - size * 0.8])}
        <circle class="halo" cx="${n3(sx)}" cy="${n3(sy)}" r="${n3(size * 1.7)}" fill="url(#hn-halo)"/>
        <path class="shade" d="M ${n3(sx - size)} ${n3(sy)} C ${n3(sx - size * 0.93)} ${n3(sy - size)}, ${n3(sx + size * 0.93)} ${n3(sy - size)}, ${n3(sx + size)} ${n3(sy)} Z"/>
        <ellipse class="bulb" cx="${n3(sx)}" cy="${n3(sy)}" rx="${n3(size)}" ry="${n3(size * 0.27)}"/>`,
      at: [sx + size + 0.3, sy - size * 0.6],
    };
  }

  // draw flat things on a plane in its own 2D coordinates (rects, circles, rounded corners all work):
  //   onPlaneX(x): u = y, v = z (up), on the plane at that x      onPlaneY(y): u = x, v = z, on the plane at that y
  const onPlaneX = (x) => { const [e, f] = P(x, 0, 0); return `matrix(${n3(-C)} 0.5 0 -1 ${n3(e)} ${n3(f)})`; };
  const onPlaneY = (y) => { const [e, f] = P(0, y, 0); return `matrix(${n3(C)} 0.5 0 -1 ${n3(e)} ${n3(f)})`; };
  const onPlaneZ = (z) => `matrix(${n3(C)} 0.5 ${n3(-C)} 0.5 0 ${n3(-z)})`;   // u = x, v = y, at that height

  // a polygon with rounded corners, as points: pts are [u, v], radii one per corner
  function rounded(ps, radii, steps = 10) {
    const out = [];
    ps.forEach((v, i) => {
      const a = ps[(i + ps.length - 1) % ps.length], b = ps[(i + 1) % ps.length];
      const la = Math.hypot(a[0] - v[0], a[1] - v[1]), lb = Math.hypot(b[0] - v[0], b[1] - v[1]);
      const t = Math.min(radii[i], la * 0.45, lb * 0.45);
      const t1 = [v[0] + (a[0] - v[0]) / la * t, v[1] + (a[1] - v[1]) / la * t], t2 = [v[0] + (b[0] - v[0]) / lb * t, v[1] + (b[1] - v[1]) / lb * t];
      for (let k = 0; k <= steps; k++) {
        const s = k / steps, q = 1 - s;
        out.push([q * q * t1[0] + 2 * q * s * v[0] + s * s * t2[0], q * q * t1[1] + 2 * q * s * v[1] + s * s * t2[1]]);
      }
    });
    return out;
  }
  // points every `step` along a closed outline
  function along(ps, step) {
    const out = []; let carry = 0;
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i], b = ps[(i + 1) % ps.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let d = carry;
      while (d < len) { out.push([a[0] + (b[0] - a[0]) * d / len, a[1] + (b[1] - a[1]) * d / len]); d += step; }
      carry = d - len;
    }
    return out;
  }

  // convex hull of screen points (monotone chain), for the shaft of light from a window to the floor
  function hull(ps) {
    const p = ps.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (const q of p.reverse()) { while (up.length > 1 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }

  // the gradients and filters every drawing uses
  const DEFS = `<radialGradient id="hn-glow"><stop offset="0" stop-color="#ffb862" stop-opacity="0.5"/><stop offset="0.55" stop-color="#ff9a3c" stop-opacity="0.14"/><stop offset="1" stop-color="#ff9a3c" stop-opacity="0"/></radialGradient>
    <radialGradient id="hn-halo"><stop offset="0" stop-color="#ffd9a0" stop-opacity="0.55"/><stop offset="1" stop-color="#ffb862" stop-opacity="0"/></radialGradient>
    <radialGradient id="hn-cool"><stop offset="0" stop-color="#9fe3ff" stop-opacity="0.45"/><stop offset="1" stop-color="#9fe3ff" stop-opacity="0"/></radialGradient>
    <linearGradient id="hn-up" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb862" stop-opacity="0.12"/><stop offset="0.55" stop-color="#ffc47a" stop-opacity="0.42"/><stop offset="1" stop-color="#ffe2b0" stop-opacity="0.85"/></linearGradient>
    <linearGradient id="hn-down" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffcf8f" stop-opacity="0.65"/><stop offset="1" stop-color="#ffb862" stop-opacity="0"/></linearGradient>
    <filter id="hn-soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="0.22"/></filter>
    <filter id="hn-sunsoft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="0.12"/></filter>`;

  // blend every material for this time of day into CSS variables on el; side faces are less shaded by day
  function paint(el, d) {
    const kl = 0.74 + 0.12 * d, kr = 0.6 + 0.14 * d;
    for (const [name, [night, day]] of Object.entries(MATERIALS)) {
      const c = mix(night, day, d);
      el.style.setProperty(`--m-${name}`, c);
      el.style.setProperty(`--m-${name}-l`, mul(c, kl));
      el.style.setProperty(`--m-${name}-r`, mul(c, kr));
    }
  }

  // rendered pictures in a drawing (<g class="pic"><image/></g><g class="pic-fallback">drawing</g>): if one
  // doesn't load, its drawn stand-in shows instead (css: .pic.failed)
  function pictures(svg) {
    svg.querySelectorAll('.pic image').forEach((im) => im.addEventListener('error', () => im.parentNode.classList.add('failed'), { once: true }));
  }

  window.Iso = { pictures, C, P, n3, pts, M, poly, seg, circle, box, legs, rect, onWallX, onWallY, onPlaneX, onPlaneY, onPlaneZ, rounded, along, seed, rnd, wash, strip, pool, pendant, hull, mix, mul, BOOKS, DEFS, paint };
})();
