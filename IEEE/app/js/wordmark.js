// ES-Wagen Homes: the "ES-Wagen" wordmark on the sign-in screen: thick, rounded glass letters, each one a little
// terrarium. Soil and moss settle in the bottoms, ferns, leaves and flowers grow up inside, vines trail out and
// blossoms push out of the tops. The glass is real glassmorphism: an HTML layer shaped like the letters blurs
// and brightens the photo behind them (backdrop-filter), and the SVG over it draws the plants, the walls'
// thickness, the rims, the specular edges and a slow glint. Seeded, so it is the same drawing every visit.
// On first show the glass appears, then everything grows in, letter by letter; reduced motion skips straight
// to the finished picture.
(() => {
  'use strict';
  const host = document.querySelector('.auth-word');
  if (!host) return;

  const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = rng(1208);
  const f = (n) => Math.round(n * 100) / 100;
  const pick = (a) => a[Math.floor(r() * a.length)];
  const between = (a, b) => a + r() * (b - a);

  // ------------------------------------------------------------------ the letters
  // Centrelines, stroked 24 wide with round ends: capitals fill 0…100, lowercase 36…100, the g drops to 132.
  // crown: [x, y, size] flowers pushing out of the top; vines: [x, y, length] trailing out of the bottom.
  const SW = 24;
  const GLYPHS = [
    { w: 70, d: ['M58,12 H30 Q12,12 12,30 V70 Q12,88 30,88 H58', 'M12,50 H48'],
      crown: [[16, 6, 13]], vines: [[8, 96, 46]] },
    { w: 70, d: ['M58,22 Q53,12 36,12 H32 Q12,12 12,31 Q12,50 32,50 H38 Q58,50 58,69 Q58,88 38,88 H30 Q14,88 10,78'],
      crown: [[54, 16, 9]], vines: [[44, 98, 64]] },
    { w: 40, d: ['M12,60 H28'], crown: [[30, 48, 7]], vines: [] },
    { w: 100, d: ['M12,12 V68 Q12,88 31,88 Q50,88 50,68 V44', 'M50,68 Q50,88 69,88 Q88,88 88,68 V12'],
      crown: [[50, 38, 12], [88, 4, 10]], vines: [[28, 98, 40], [92, 90, 72]] },
    { w: 64, d: ['M52,68 A20,20 0 1 1 12,68 A20,20 0 1 1 52,68', 'M52,48 V88'],
      crown: [[52, 42, 9]], vines: [[30, 99, 34]] },
    { w: 64, d: ['M52,68 A20,20 0 1 1 12,68 A20,20 0 1 1 52,68', 'M52,48 V108 Q52,120 36,120 H24'],
      crown: [], vines: [[22, 128, 30]], pot: true },
    { w: 64, d: ['M14,68 H52 A20,20 0 1 0 46.1,82.1'],
      crown: [[34, 44, 10]], vines: [] },
    { w: 64, d: ['M12,48 V88', 'M12,68 Q12,48 32,48 Q52,48 52,68 V88'],
      crown: [[12, 40, 11]], vines: [[52, 96, 56]] },
  ];
  const GAP = 10;
  let x = 0;
  GLYPHS.forEach((g) => { g.x = x; x += g.w + GAP; });
  const W = x - GAP;
  const VB = [-18, -36, W + 36, 214];   // room for blossoms above and vines below

  // every letter's centrelines, placed, with the given stroke attributes
  const word = (attrs, dx = 0, dy = 0) => GLYPHS.map((g) =>
    `<g transform="translate(${f(g.x + dx)} ${dy})">${g.d.map((d) => `<path d="${d}" ${attrs}/>`).join('')}</g>`).join('');
  const round = 'fill="none" stroke-linecap="round" stroke-linejoin="round"';
  const solid = (w, c = '#fff') => `${round} stroke="${c}" stroke-width="${w}"`;

  // ------------------------------------------------------------------ plants
  const GREENS = ['g1', 'g1', 'g2', 'g2', 'g3', 'g4'];
  const leafPath = (L, w) => `M0,0 C${f(w)},${f(-L * 0.22)} ${f(w * 0.95)},${f(-L * 0.72)} 0,${f(-L)} C${f(-w * 0.95)},${f(-L * 0.72)} ${f(-w)},${f(-L * 0.22)} 0,0Z`;
  const at = (px, py, rot, inner) => `<g transform="translate(${f(px)} ${f(py)}) rotate(${f(rot)})">${inner}</g>`;

  function leaf(L, w, grad, rib = true) {
    return `<path d="${leafPath(L, w)}" fill="url(#ew-${grad})"/>`
      + (rib ? `<path d="M0,-1 Q${f(w * 0.12)},${f(-L * 0.5)} 0,${f(-L * 0.92)}" stroke="#d9f5c0" stroke-opacity="0.55" stroke-width="0.6" fill="none"/>` : '');
  }
  const stem = (h, bend, c = '#2d6b2a', w = 1.3) => `<path d="M0,0 Q${f(bend)},${f(-h * 0.55)} ${f(bend * 0.4)},${f(-h)}" stroke="${c}" stroke-width="${w}" fill="none" stroke-linecap="round"/>`;

  // a fern frond: a bending rib with paired leaflets, shrinking toward the tip
  function fern(h) {
    const bend = between(-14, 14), grad = pick(['g1', 'g2', 'g3']);
    let s = `<path d="M0,0 Q${f(bend * 0.5)},${f(-h * 0.5)} ${f(bend)},${f(-h)}" stroke="#2c6a2c" stroke-width="1" fill="none"/>`;
    const n = Math.round(h / 4.2);
    for (let i = 2; i < n; i++) {
      const t = i / n, px = bend * t * t, py = -h * t, dir = Math.atan2(-h, 2 * bend * t) * 180 / Math.PI + 90;
      const L = (h * 0.24) * Math.sin(Math.PI * (0.25 + t * 0.75)) + 1.5;
      s += at(px, py, dir - 62, leaf(L, L * 0.22, grad, false)) + at(px, py, dir + 62, leaf(L, L * 0.22, grad, false));
    }
    return s;
  }

  // a broad monstera-like leaf with splits, on its stem
  function monstera(h) {
    const L = h * 0.55, lean = between(-35, 35);
    const s = stem(h * 0.5, lean * 0.15, '#2a6430', 1.6);
    let blade = leaf(L, L * 0.55, pick(['g1', 'g3', 'g2']));
    for (let k = 1; k <= 4; k++) {
      const y = -L * (0.2 + k * 0.16), wHere = L * 0.55 * Math.sin(Math.PI * (0.2 + k * 0.16)) * 0.95;
      blade += `<path d="M${f(wHere * 0.35)},${f(y)} L${f(wHere)},${f(y - 3)} M${f(-wHere * 0.35)},${f(y)} L${f(-wHere)},${f(y - 3)}" stroke="#123d1b" stroke-opacity="0.55" stroke-width="0.9" stroke-linecap="round"/>`;
    }
    return s + at(lean * 0.06, -h * 0.5, lean, blade);
  }

  // a clump of plain leaves fanning out from the soil
  function clump(h) {
    let s = '';
    const n = 3 + Math.floor(r() * 3), grad = pick(GREENS);
    for (let i = 0; i < n; i++) {
      const a = -55 + (110 * i) / (n - 1) + between(-8, 8), L = h * between(0.55, 1);
      s += at(0, 0, a, leaf(L, L * between(0.16, 0.26), i % 2 ? grad : pick(GREENS)));
    }
    return s;
  }

  // a purple-and-green patterned leaf, like a calathea
  function calathea(h) {
    let s = '';
    for (const a of [-30, 8, 38]) {
      const L = Math.min(26, h * between(0.32, 0.45));
      s += at(0, 0, a + between(-6, 6), leaf(L, L * 0.3, 'gp') + `<path d="${leafPath(L * 0.8, L * 0.2)}" fill="none" stroke="#e3d6ff" stroke-opacity="0.45" stroke-width="0.7" transform="translate(0 ${f(-L * 0.08)})"/>`);
    }
    return s;
  }

  const FLOWERS = [['fo', '#ffd36b'], ['fp', '#ffe29a'], ['fl', '#fff3c4'], ['fy', '#c9781e'], ['fw', '#ffcf4d'], ['fr', '#ffd36b']];

  // a star-shaped tropical bloom, like the bromeliad in the reference
  function star(size, grad = 'fo') {
    let s = '';
    const n = 8;
    for (let i = 0; i < n; i++) s += at(0, 0, -100 + (200 * i) / (n - 1) + between(-6, 6), `<path d="${leafPath(size * between(0.8, 1.05), size * 0.2)}" fill="url(#ew-${grad})"/>`);
    for (let i = 0; i < 5; i++) s += at(0, 0, -60 + i * 30, `<path d="${leafPath(size * 0.5, size * 0.13)}" fill="url(#ew-${grad})" opacity="0.9"/>`);
    return s + `<circle r="${f(size * 0.13)}" fill="#ffe08a"/>`;
  }

  // a round-petalled flower head
  function blossom(size, [grad, eye] = pick(FLOWERS)) {
    const n = 5 + Math.floor(r() * 3), rot = r() * 360;
    let s = '';
    for (let i = 0; i < n; i++) s += `<ellipse cx="0" cy="${f(-size * 0.42)}" rx="${f(size * 0.27)}" ry="${f(size * 0.45)}" fill="url(#ew-${grad})" transform="rotate(${f(rot + (360 * i) / n)})"/>`;
    return s + `<circle r="${f(size * 0.2)}" fill="${eye}"/><circle r="${f(size * 0.08)}" cx="${f(-size * 0.05)}" cy="${f(-size * 0.05)}" fill="#fff" fill-opacity="0.6"/>`;
  }

  // a flower on a stem with a leaf or two
  function flowerStem(h) {
    const bend = between(-10, 10);
    return stem(h, bend) + at(bend * 0.2, -h * 0.4, between(25, 55), leaf(h * 0.3, h * 0.07, 'g2'))
      + at(bend * 0.4, -h, 0, `<g class="ew-bloom">${blossom(between(10, 15))}</g>`);
  }

  // a spike of tiny blossoms
  function spike(h) {
    const c = pick([['#ff7fb0', '#ffc2da'], ['#a57bff', '#d9c6ff'], ['#ff8a5c', '#ffd0a6']]), bend = between(-6, 6);
    let s = stem(h, bend, '#3b6b2a', 1.1);
    for (let i = 0; i < 16; i++) {
      const t = 0.45 + (i / 16) * 0.55, px = bend * 0.4 * t + between(-1.6, 1.6), py = -h * t;
      s += `<circle cx="${f(px)}" cy="${f(py)}" r="${f(2.2 * (1.15 - t))}" fill="${i % 3 ? c[0] : c[1]}"/>`;
    }
    return s;
  }

  // the soil and moss along the bottom of a letter, and the plants rooted in it
  function terrarium(g, gi) {
    const base = g.w === 40 ? 67 : 92;   // the hyphen's floor is its own bottom edge
    let ground = `<rect x="-14" y="${base - 1}" width="${g.w + 28}" height="${g.pot ? 50 : 14}" fill="url(#ew-soil)"/>`;
    for (let px = -4; px < g.w + 4; px += 3.2) {
      ground += `<circle cx="${f(px + between(-1, 1))}" cy="${f(base - between(-1, 4))}" r="${f(between(2.2, 4.2))}" fill="${pick(['#2f6a24', '#3f8a2c', '#56a338', '#284f1c'])}"/>`;
    }
    if (g.pot) {   // the g's tail is its own little pot
      for (let px = 14; px < 64; px += 3.2) ground += `<circle cx="${f(px)}" cy="${f(between(117, 121))}" r="${f(between(2, 3.6))}" fill="${pick(['#2f6a24', '#3f8a2c', '#56a338'])}"/>`;
    }
    let plants = '', j = 0;
    const kinds = [[fern, 3], [clump, 2], [monstera, 2], [calathea, 1], [flowerStem, 7], [spike, 3], ['star', 4]];
    const total = kinds.reduce((a, k) => a + k[1], 0);
    for (let px = between(2, 8); px < g.w - 2; px += between(8, 14)) {
      let roll = r() * total, kind = kinds[0][0];
      for (const [k, wgt] of kinds) { if ((roll -= wgt) < 0) { kind = k; break; } }
      const h = g.w === 40 ? between(10, 16) : between(34, 96);
      const inner = kind === 'star' ? at(0, -h * 0.25, 0, `<g class="ew-bloom">${star(between(12, 17), pick(['fo', 'fr']))}</g>`) + clump(h * 0.35) : kind(h);
      plants += `<g class="ew-plant" style="--j:${j++}">${at(px, base, between(-8, 8), inner)}</g>`;
    }
    return `<g transform="translate(${g.x} 0)" style="--i:${gi}">${ground}${plants}</g>`;
  }

  // ------------------------------------------------------------------ what grows out of the glass
  function vine([vx, vy, len]) {
    const sway = between(-14, 14), p = [[vx, vy], [vx + sway, vy + len * 0.35], [vx - sway * 0.8, vy + len * 0.7], [vx + between(-5, 5), vy + len]];
    const pt = (t) => { const u = 1 - t; return [0, 1].map((i) => u * u * u * p[0][i] + 3 * u * u * t * p[1][i] + 3 * u * t * t * p[2][i] + t * t * t * p[3][i]); };
    let s = `<path d="M${p[0].map(f)} C${p.slice(1).map((q) => q.map(f).join(',')).join(' ')}" fill="none" stroke="#3a6b26" stroke-width="1.1" stroke-linecap="round"/>`;
    const n = Math.round(len / 4.5);
    for (let i = 1; i <= n; i++) {
      const t = i / (n + 0.5), [lx, ly] = pt(t), side = i % 2 ? 1 : -1, sz = between(1.6, 2.8) * (1 - t * 0.35);
      s += `<circle cx="${f(lx + side * sz)}" cy="${f(ly)}" r="${f(sz)}" fill="${pick(['#4f9a32', '#6cb43e', '#3c7f2a', '#86c552'])}"/>`;
      if (r() < 0.16) s += `<g transform="translate(${f(lx - side * 2)} ${f(ly + 1)})">${blossom(4.2, pick(FLOWERS))}</g>`;
    }
    return `<g class="ew-vine">${s}</g>`;
  }

  function crown([cx, cy, size]) {
    let s = '';
    for (let i = 0; i < 4; i++) s += at(cx + between(-size * 0.6, size * 0.6), cy + size * 0.4, between(-70, 70), leaf(size * between(0.9, 1.4), size * 0.28, pick(GREENS)));
    s += at(cx, cy, 0, `<g class="ew-bloom">${size > 11 ? star(size * 1.1, pick(['fo', 'fr'])) : blossom(size)}</g>`);
    if (size > 9) s += at(cx + size * 0.9, cy + size * 0.2, 0, `<g class="ew-bloom" style="--k:1">${blossom(size * 0.55)}</g>`);
    return `<g class="ew-crown">${s}</g>`;
  }

  // petals that drift down past the glass now and then
  const petals = Array.from({ length: 7 }, () => {
    const [grad] = pick(FLOWERS);
    return `<g class="ew-petal" style="--d:${f(between(0, 9))}s;--t:${f(between(7, 11))}s;--sx:${f(between(-30, 30))}px">`
      + `<ellipse cx="${f(between(10, W - 10))}" cy="${f(between(-30, 10))}" rx="2.6" ry="4.2" fill="url(#ew-${grad})"/></g>`;
  }).join('');

  // ------------------------------------------------------------------ the glass
  const ring = (id, outer, inner, dx = 0, dy = 0, blur = '') => `<mask id="${id}" maskUnits="userSpaceOnUse" x="${VB[0]}" y="${VB[1]}" width="${VB[2]}" height="${VB[3]}">`
    + word(solid(outer)) + `<g ${blur}>${word(solid(inner, '#000'), dx, dy)}</g></mask>`;
  const full = (fill, mask, extra = '') => `<rect x="${VB[0]}" y="${VB[1]}" width="${VB[2]}" height="${VB[3]}" fill="${fill}" mask="url(#${mask})" ${extra}/>`;

  const leafGrad = (id, a, b) => `<linearGradient id="ew-${id}" x1="0" y1="1" x2="0.2" y2="0"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;

  const svg = `<svg class="ew" viewBox="${VB.join(' ')}" role="img" aria-label="ES-Wagen">
  <defs>
    ${leafGrad('g1', '#1d5a26', '#79c44c')}${leafGrad('g2', '#22704f', '#a3dc78')}${leafGrad('g3', '#123f1d', '#3f9a3c')}${leafGrad('g4', '#4d8a1f', '#c8e86a')}
    ${leafGrad('gp', '#3e2470', '#a98be6')}
    ${leafGrad('fo', '#ffcf6a', '#ff5436')}${leafGrad('fr', '#ffb07a', '#e8304a')}${leafGrad('fp', '#ffc1db', '#ff5c9d')}
    ${leafGrad('fl', '#e6d9ff', '#9566ff')}${leafGrad('fy', '#fff2a8', '#ffc61f')}${leafGrad('fw', '#ffffff', '#ffe3ef')}
    <linearGradient id="ew-soil" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a3420"/><stop offset="1" stop-color="#22170e"/></linearGradient>
    <linearGradient id="ew-rim" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="0.5" stop-color="#e4fff6"/><stop offset="1" stop-color="#b6efe0"/></linearGradient>
    <linearGradient id="ew-tint" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f4fffb" stop-opacity="0.34"/><stop offset="0.5" stop-color="#d6fff0" stop-opacity="0.1"/><stop offset="1" stop-color="#c2f5e6" stop-opacity="0.24"/></linearGradient>
    <linearGradient id="ew-glint" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <filter id="ew-soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.6"/></filter>
    <filter id="ew-shadow" x="-10%" y="-30%" width="120%" height="160%"><feGaussianBlur stdDeviation="6"/></filter>
    <mask id="ew-body" maskUnits="userSpaceOnUse" x="${VB[0]}" y="${VB[1]}" width="${VB[2]}" height="${VB[3]}">${word(solid(SW - 1))}</mask>
    ${ring('ew-wall', SW, SW - 10, 0, 0, 'filter="url(#ew-soft)"')}
    ${ring('ew-edge', SW, SW - 3)}
    ${ring('ew-inner', SW - 8, SW - 9.4)}
    ${ring('ew-spec', SW - 1.5, SW - 1.5, 1.6, 2.2)}
    ${ring('ew-dark', SW, SW, -1.8, -2.2)}
    ${ring('ew-back', SW, SW - 2.6)}
  </defs>
  <g class="ew-shade" transform="translate(-5 11)" filter="url(#ew-shadow)" opacity="0.32">${word(solid(SW, '#0b1f1c'))}</g>
  <g class="ew-glass">
    <g transform="translate(3.2 4.4)" opacity="0.32">${full('#ffffff', 'ew-back')}</g>
    <g mask="url(#ew-body)">
      ${full('url(#ew-tint)', 'ew-body')}
      ${GLYPHS.map(terrarium).join('')}
      ${full('#ffffff', 'ew-wall', 'opacity="0.42"')}
      <g opacity="0.75"><rect class="ew-sweep" x="-60" y="${VB[1]}" width="46" height="${VB[3]}" fill="url(#ew-glint)" transform="skewX(-22)"/></g>
      <rect x="${VB[0]}" y="-14" width="${VB[2]}" height="30" fill="#fff" opacity="0.12"/>
    </g>
    ${full('#0d3a35', 'ew-dark', 'opacity="0.45"')}
    ${full('url(#ew-rim)', 'ew-edge', 'opacity="0.92"')}
    ${full('#ffffff', 'ew-inner', 'opacity="0.5"')}
    ${full('#ffffff', 'ew-spec')}
  </g>
  <g class="ew-flora">
    ${GLYPHS.map((g, i) => `<g transform="translate(${g.x} 0)" style="--i:${i}">${g.vines.map(vine).join('')}${g.crown.map(crown).join('')}</g>`).join('')}
  </g>
  <g class="ew-petals">${petals}</g>
</svg>`;

  // the frosted layer: the photo behind, blurred and brightened, cut to the letters' shape
  const maskSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VB.join(' ')}">${word(solid(SW))}</svg>`;
  host.innerHTML = `<div class="ew-frost"></div>${svg}`;
  const frost = host.firstElementChild, url = `url("data:image/svg+xml,${encodeURIComponent(maskSvg)}")`;
  frost.style.webkitMaskImage = url; frost.style.maskImage = url;

  // grow in once, the first time the screen is drawn
  requestAnimationFrame(() => requestAnimationFrame(() => host.classList.add('ew-on')));
})();
