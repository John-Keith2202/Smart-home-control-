// ES-Wagen Homes: the house from outside, as in the user's reference photo: a modern two-storey house seen
// from the lawn, close, a little left of centre, eye height 1.3 m, looking straight ahead (verticals stay vertical).
//
// A small perspective renderer: the house is boxes in metres (x right, y up, z towards the camera; the
// facade is around z = 0), projected through a pinhole camera. Each box draws only the faces the camera can
// see; boxes are listed back to front. Surfaces are materials with a day colour; night colours are derived,
// and paint() blends them for the time of day into CSS variables (--e-<name>-f front, -l facing left,
// -r facing right, -t top, -b underside). So the drawing is built once and only repainted as the day turns.
//
// Rooms on the front: garage (the carport and its door), living room (behind the front door), bedroom 1
// (the stone box with the big window), bedroom 3 (the balcony). The kitchen, dining room, bedroom 2 and the
// bathroom are at the back, and the hall is inside: their names float above the roof.
//
//   Exterior.svg()            the drawing (an SVG string)
//   Exterior.paint(el, info)  colours for this time of day (Daylight.at)
//   Exterior.anchor(id)       [x, y] where a room's name goes (drawing coordinates)
//   Exterior.rect(id)         { x, y, w, h } the camera flies to when the room is chosen
//   Exterior.behind           rooms that can't be seen from the front
//   Exterior.SECURITY         the output id of the security lights (drawn on the front, switched like any light)
//   Exterior.CARPORT          the output id of the security lamp over the cars, under the carport slab
//   Exterior.LIGHTS           every light drawn on the front: [{ id, label, at: [x, y, z] (its switch's tag) }]
//   Exterior.floodModel()     one of them on its own: { light, body } (the Appliances screen's picture of it)
//   Exterior.model(id)        the same for any of LIGHTS
//   Exterior.bounds(tight)    { x0, x1, y0, y1 } the picture (tight: just the house, for narrow screens)
(() => {
  'use strict';
  const { n3, mix, mul } = Iso;
  const CAM = { x: 5.2, y: 1.3, z: 13 }, F = 10;
  const depth = (z) => Math.max(0.3, CAM.z - z);
  const pr = (x, y, z) => { const d = depth(z); return [F * (x - CAM.x) / d, -F * (y - CAM.y) / d]; };
  const sc = (z) => F / depth(z);                       // drawing units per metre at that depth
  const pp = (ps) => ps.map((p) => p.map(n3).join(',')).join(' ');
  const fill = (m, k) => (/^(#|url|rgba|none)/.test(m) ? m : `var(--e-${m}-${k})`);
  const poly = (f, ps3, extra = '') => `<polygon points="${pp(ps3.map((p) => pr(...p)))}" style="fill:${f}" ${extra}/>`;
  const line = (stroke, w, a, b, extra = '') => { const [x1, y1] = pr(...a), [x2, y2] = pr(...b); return `<line x1="${n3(x1)}" y1="${n3(y1)}" x2="${n3(x2)}" y2="${n3(y2)}" style="stroke:${stroke}" stroke-width="${w}" ${extra}/>`; };

  // ------------------------------------------------------------------ materials (day colours)
  const MATS = {
    render: '#f4f1eb', stone: '#e3d6c0', stoneLine: '#bba98c', charcoal: '#3b4451', frame: '#2a2e34',
    wood: '#a2643a', woodLine: '#7e4826', door: '#8c522c', doorLine: '#6e3c1e', chrome: '#d6d8db',
    paver: '#e9e5dd', paverLine: '#cbc5b9', step: '#dedad2',
    lawn: '#5aa83a', lawnFar: '#93c165', hedge: '#3c7432', far: '#9fb9a0',
    leaf0: '#2e6a2a', leaf1: '#3f8834', leaf2: '#55a03f', leaf3: '#78bb55', trunk: '#8d6c49',
    carWhite: '#efefec', carDark: '#2b2e33', carGlass: '#26323d', tyre: '#17181a', lamp: '#f4f1e6',
    neighbor: '#e6e3dc', curtain: '#efe5d3', pot: '#d8d5cd',
  };
  const NIGHT = (c) => mix(mul(c, 0.3), '#121826', 0.32);
  const FACE = { f: 1, l: 0.9, r: 0.8, t: 1.04, b: 0.74 };

  function paint(el, info) {
    const d = info.day ?? 0, g = info.golden ?? 0;
    for (const [name, day] of Object.entries(MATS)) {
      const c = mix(NIGHT(day), day, d);
      for (const [k, f] of Object.entries(FACE)) el.style.setProperty(`--e-${name}-${k}`, mul(c, f));
    }
    el.style.setProperty('--e-sky0', mix('#070b17', mix('#4f8fd8', '#5d6fae', g), d));
    el.style.setProperty('--e-sky1', mix('#1a2540', mix('#cfe5f6', '#f5b98c', g), d));
    el.style.setProperty('--e-glass0', mix('#1a2330', mix('#8ea6b6', '#c99a7c', g), d));
    el.style.setProperty('--e-glass1', mix('#0b0f16', '#27323c', d));
  }

  // ------------------------------------------------------------------ pieces
  // a box: only the faces the camera can see. m: a material, or { f, l, r, t, b } per face. o.no: faces to skip
  function box(x0, y0, z0, x1, y1, z1, m, o = {}) {
    const M = typeof m === 'string' ? { f: m, l: m, r: m, t: m, b: m } : { f: m.f, l: m.l ?? m.f, r: m.r ?? m.f, t: m.t ?? m.f, b: m.b ?? m.f };
    const no = o.no || '';
    let s = '';
    if (CAM.x < x0 && !no.includes('l')) s += poly(fill(M.l, 'l'), [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]]);
    if (CAM.x > x1 && !no.includes('r')) s += poly(fill(M.r, 'r'), [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]]);
    if (CAM.y > y1 && !no.includes('t')) s += poly(fill(M.t, 't'), [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]]);
    if (CAM.y < y0 && !no.includes('b')) s += poly(fill(M.b, 'b'), [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]]);
    if (!no.includes('f')) s += poly(fill(M.f, 'f'), [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]);
    return s;
  }
  const quadF = (x0, x1, y0, y1, z) => [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]];
  const front = (m, x0, x1, y0, y1, z, extra = '') => poly(fill(m, 'f'), quadF(x0, x1, y0, y1, z), extra);
  const W = (z) => n3(0.02 * sc(z));                  // a joint's width at that depth

  // stone cladding on a front face: courses 0.6 m, slabs 1.2 m, every other course half a slab along
  function stoneF(x0, x1, y0, y1, z) {
    let s = front('stone', x0, x1, y0, y1, z);
    const c = fill('stoneLine', 'f');
    for (let y = y0 + 0.6; y < y1 - 0.05; y += 0.6) s += line(c, W(z), [x0, y, z], [x1, y, z]);
    let row = 0;
    for (let y = y0; y < y1 - 0.05; y += 0.6, row++) for (let x = x0 + (row % 2 ? 0.6 : 1.2); x < x1 - 0.1; x += 1.2) s += line(c, W(z), [x, y, z], [x, Math.min(y1, y + 0.6), z]);
    return s;
  }
  // stone on a side face (the plane x = x), joints running back
  function stoneS(x, y0, y1, z0, z1, k) {
    let s = poly(fill('stone', k), [[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]]);
    const c = fill('stoneLine', k);
    for (let y = y0 + 0.6; y < y1 - 0.05; y += 0.6) s += line(c, W(z1), [x, y, z0], [x, y, z1]);
    let row = 0;
    for (let y = y0; y < y1 - 0.05; y += 0.6, row++) for (let z = z1 - (row % 2 ? 0.6 : 1.2); z > z0 + 0.1; z -= 1.2) s += line(c, W(z), [x, y, z], [x, Math.min(y1, y + 0.6), z]);
    return s;
  }
  // glass: the sky in it by day, dark by night; curtains behind if asked; a warm glow when the room's lights are on
  function glass(x0, x1, y0, y1, z, room, curtains) {
    const q = quadF(x0, x1, y0, y1, z);
    let s = '';
    if (curtains) {
      s += poly(fill('curtain', 'f'), q);
      for (let x = x0 + 0.18; x < x1 - 0.05; x += 0.22) s += line(fill('stoneLine', 'l'), W(z) * 1.6, [x, y0, z], [x, y1, z], 'stroke-opacity="0.5"');
    }
    s += poly('url(#eg-glass)', q, curtains ? 'fill-opacity="0.5"' : '');
    if (room) s += poly('url(#eg-warm)', q, `class="x-glow" data-room="${room}"`);
    const w = x1 - x0;
    s += poly('#ffffff', [[x0 + w * 0.08, y0, z], [x0 + w * 0.3, y0, z], [x0 + w * 0.62, y1, z], [x0 + w * 0.4, y1, z]], 'class="x-reflect"');
    return s;
  }
  // a window: frame, panes split by mullions
  function windowF(x0, x1, y0, y1, z, panes, room, curtains) {
    const f = 0.07, pw = (x1 - x0 - 2 * f) / panes;
    let s = front('frame', x0, x1, y0, y1, z);
    for (let i = 0; i < panes; i++) s += glass(x0 + f + i * pw + (i ? 0.03 : 0), x0 + f + (i + 1) * pw - (i < panes - 1 ? 0.03 : 0), y0 + f, y1 - f, z + 0.005, room, curtains);
    return s;
  }
  const under = (x0, x1, y1, h, z) => poly('url(#eg-shade)', quadF(x0, x1, y1 - h, y1, z + 0.003), 'class="x-shade"');
  const shadeQ = (ps, o) => poly(`rgba(22,17,12,${o})`, ps, 'class="x-shade"');
  const shadowAt = (x, z, rx, o = 0.28) => { const [cx, cy] = pr(x, 0, z), s = sc(z); return `<ellipse cx="${n3(cx)}" cy="${n3(cy)}" rx="${n3(rx * s)}" ry="${n3(rx * s * 0.22)}" fill="rgba(12,20,8,${o})" filter="url(#eg-blur)"/>`; };
  // a downlight in a soffit: the fitting, and its glow after dark
  function downlight(x, y, z) {
    const [cx, cy] = pr(x, y, z), s = sc(z);
    return `<circle class="x-night" cx="${n3(cx)}" cy="${n3(cy + 0.12 * s)}" r="${n3(0.32 * s)}" fill="url(#eg-halo)"/>`
      + `<ellipse cx="${n3(cx)}" cy="${n3(cy)}" rx="${n3(0.08 * s)}" ry="${n3(0.03 * s)}" fill="#fff6dc"/>`;
  }

  // ------------------------------------------------------------------ plants
  // a palm: a bending trunk, and a crown of feathery fronds (each a rib with leaflets down both sides)
  function palm(x, z, h, lean, seed, size = 1) {
    const s = sc(z), [bx, by] = pr(x, 0, z), [tx, ty] = pr(x + lean, h, z);
    const mx = bx + (tx - bx) * 0.25 + lean * 0.3 * s, my = by + (ty - by) * 0.55;
    let out = shadowAt(x + 0.3, z, 1.2 * size, 0.22);
    out += `<path d="M ${n3(bx)} ${n3(by)} Q ${n3(mx)} ${n3(my)} ${n3(tx)} ${n3(ty)}" style="fill:none;stroke:${fill('trunk', 'f')}" stroke-width="${n3(0.2 * s * size)}" stroke-linecap="round"/>`;
    const n = 12, fronds = [];
    for (let i = 0; i < n; i++) {
      const a = seed + (i / n) * Math.PI * 2, L = (1.5 + ((i * 37 + Math.round(seed * 11)) % 7) / 10) * s * size;
      fronds.push({ a, L, k: Math.sin(a) });
    }
    fronds.sort((p, q) => p.k - q.k);              // the far fronds first
    for (const { a, L, k } of fronds) {
      const ex = tx + Math.cos(a) * L, ey = ty + Math.sin(a) * 0.3 * L + 0.55 * L * (0.55 + 0.45 * Math.abs(Math.cos(a)));
      const cx = tx + Math.cos(a) * L * 0.5, cy = ty + Math.sin(a) * 0.15 * L - 0.32 * L;
      const N = 16, left = [], right = [];
      for (let i = 1; i < N; i++) {
        const t = i / N, u = 1 - t;
        const px = u * u * tx + 2 * u * t * cx + t * t * ex, py = u * u * ty + 2 * u * t * cy + t * t * ey;
        const dx = 2 * u * (cx - tx) + 2 * t * (ex - cx), dy = 2 * u * (cy - ty) + 2 * t * (ey - cy), m = Math.hypot(dx, dy) || 1;
        const nx = -dy / m, ny = dx / m, w = 0.2 * L * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.08)), 0.7), tip = i % 2;
        const ww = tip ? w : w * 0.3, droop = tip ? w * 0.55 : 0;
        left.push([px + nx * ww, py + ny * ww + droop]);
        right.push([px - nx * ww, py - ny * ww + droop]);
      }
      const d = `M ${n3(tx)} ${n3(ty)} ` + left.map(([x, y]) => `L ${n3(x)} ${n3(y)}`).join(' ') + ` L ${n3(ex)} ${n3(ey)} ` + right.reverse().map(([x, y]) => `L ${n3(x)} ${n3(y)}`).join(' ') + ' Z';
      out += `<path d="${d}" style="fill:${fill(`leaf${k < -0.3 ? 0 : k < 0.3 ? 1 : 2}`, 'f')}" stroke-linejoin="round"/>`;
      out += `<path d="M ${n3(tx)} ${n3(ty)} Q ${n3(cx)} ${n3(cy)} ${n3(ex)} ${n3(ey)}" style="fill:none;stroke:${fill('leaf0', 'f')}" stroke-width="${n3(0.025 * s * size)}"/>`;
    }
    return out;
  }
  // spiky plants (the planter, beside the door): blades fanning up
  function spiky(x, y, z, h, n = 9, seed = 0) {
    const s = sc(z), [bx, by] = pr(x, y, z);
    let out = '';
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i / (n - 1) - 0.5) * 2.3 + Math.sin(i * 3 + seed) * 0.12, L = h * s * (0.7 + ((i * 7 + Math.round(seed)) % 5) / 12);
      const ex = bx + Math.cos(a) * L, ey = by + Math.sin(a) * L, w = 0.06 * s;
      const cx = bx + Math.cos(a) * L * 0.5 + w * 2 * Math.sign(Math.cos(a)), cy = by + Math.sin(a) * L * 0.55;
      out += `<path d="M ${n3(bx - w)} ${n3(by)} Q ${n3(cx)} ${n3(cy)} ${n3(ex)} ${n3(ey)} Q ${n3(cx + w)} ${n3(cy)} ${n3(bx + w)} ${n3(by)} Z" style="fill:${fill(`leaf${(i % 3) + 1}`, 'f')}"/>`;
    }
    return out;
  }
  // a clipped round bush
  function bush(x, z, r) {
    const [cx, cy] = pr(x, r * 0.95, z), s = sc(z);
    return shadowAt(x + 0.25, z, r * 1.2, 0.3) + `<circle cx="${n3(cx)}" cy="${n3(cy)}" r="${n3(r * s)}" fill="url(#eg-bush)"/>`;
  }
  // a broad tree in the background
  function tree(x, z, h) {
    const s = sc(z), [bx, by] = pr(x, 0, z), [tx, ty] = pr(x, h * 0.5, z);
    let out = `<path d="M ${n3(bx)} ${n3(by)} L ${n3(tx)} ${n3(ty)}" style="stroke:${fill('trunk', 'f')}" stroke-width="${n3(0.3 * s)}"/>`;
    for (const [dx, dy, r] of [[-1.3, 0.3, 1.9], [1.3, 0.2, 1.8], [0, 1.4, 2.2], [-0.6, -0.4, 1.6], [0.8, 1.0, 1.7], [0.3, -0.2, 1.8]]) {
      out += `<circle cx="${n3(tx + dx * s)}" cy="${n3(ty - (dy + h * 0.18) * s)}" r="${n3(r * s)}" fill="url(#eg-bush)"/>`;
    }
    return out;
  }

  // ------------------------------------------------------------------ cars (facing out of the carport)
  // the side is a profile (z, y) swept across the width; corners are rounded by a stroke in the same colour
  const PROFILE = (zf, zb) => [[zf, 0.32], [zf, 0.74], [zf - 0.12, 0.86], [zf - 1.15, 0.98], [zf - 1.95, 1.42], [zb + 1.15, 1.45], [zb + 0.35, 1.06], [zb, 0.96], [zb, 0.32]];
  const SIDEGLASS = (zf, zb) => [[zf - 1.3, 1.02], [zf - 1.95, 1.37], [zb + 1.2, 1.39], [zb + 0.5, 1.04]];
  function car(x0, zf, body) {
    const L = 4.6, w = 1.82, zb = zf - L, x1 = x0 + w;
    const round = (m, k, sw = 0.06) => `stroke:${fill(m, k)};stroke-width:${n3(sw * sc(zf))};stroke-linejoin:round`;
    const P2 = (x, ps) => ps.map(([z, y]) => [x, y, z]);
    let s = `<polygon points="${pp([[x0 - 0.2, 0, zf + 0.3], [x1 + 0.2, 0, zf + 0.3], [x1 + 0.3, 0, zb - 0.2], [x0 - 0.1, 0, zb - 0.2]].map((p) => pr(...p)))}" fill="rgba(8,10,8,0.5)" filter="url(#eg-blur)"/>`;
    // front wheels, seen under the bumper
    s += front('tyre', x0 + 0.08, x0 + 0.34, 0, 0.45, zf - 0.85) + front('tyre', x1 - 0.34, x1 - 0.08, 0, 0.45, zf - 0.85);
    // the side we can see
    const sx = CAM.x > x1 ? x1 : CAM.x < x0 ? x0 : null, k = CAM.x > x1 ? 'r' : 'l';
    if (sx !== null) {
      s += `<polygon points="${pp(P2(sx, PROFILE(zf, zb)).map((p) => pr(...p)))}" style="fill:${fill(body, k)};${round(body, k)}"/>`;
      s += `<polygon points="${pp(P2(sx + 0.005, SIDEGLASS(zf, zb)).map((p) => pr(...p)))}" style="fill:${fill('carGlass', k)};${round('carGlass', k, 0.03)}"/>`;
      for (const zc of [zf - 0.95, zb + 0.95]) {
        const ring = (r) => Array.from({ length: 14 }, (_, i) => { const a = (i / 14) * Math.PI * 2; return [sx + 0.01, 0.33 + Math.sin(a) * r, zc + Math.cos(a) * r]; });
        s += poly(fill('tyre', k), ring(0.34)) + poly(fill('chrome', k), ring(0.17));
      }
    }
    // bonnet, windscreen, the face
    const nose = [[x0, 0.74, zf], [x1, 0.74, zf], [x1 - 0.04, 0.86, zf - 0.12], [x0 + 0.04, 0.86, zf - 0.12]];
    const bonnet = [[x0 + 0.04, 0.86, zf - 0.12], [x1 - 0.04, 0.86, zf - 0.12], [x1 - 0.1, 0.98, zf - 1.15], [x0 + 0.1, 0.98, zf - 1.15]];
    const screen = [[x0 + 0.12, 0.99, zf - 1.15], [x1 - 0.12, 0.99, zf - 1.15], [x1 - 0.2, 1.42, zf - 1.95], [x0 + 0.2, 1.42, zf - 1.95]];
    s += `<polygon points="${pp(quadF(x0, x1, 0.32, 0.74, zf).map((p) => pr(...p)))}" style="fill:${fill(body, 'f')};${round(body, 'f')}"/>`;
    s += `<polygon points="${pp(nose.map((p) => pr(...p)))}" style="fill:${fill(body, 't')};${round(body, 't', 0.04)}"/>`;
    s += `<polygon points="${pp(bonnet.map((p) => pr(...p)))}" style="fill:${fill(body, 't')};${round(body, 't', 0.04)}"/>`;
    s += `<polygon points="${pp(screen.map((p) => pr(...p)))}" style="fill:${fill('carGlass', 'f')};${round('carGlass', 'f', 0.03)}"/>`;
    s += poly('#ffffff', [[x0 + 0.4, 1.0, zf - 1.17], [x0 + 0.62, 1.0, zf - 1.17], [x0 + 0.8, 1.4, zf - 1.93], [x0 + 0.6, 1.4, zf - 1.93]], 'class="x-reflect"');
    // grille, lamps, number plate, bumper line
    s += front('carDark', x0 + 0.5, x1 - 0.5, 0.46, 0.64, zf + 0.004);
    s += front('lamp', x0 + 0.08, x0 + 0.46, 0.62, 0.71, zf + 0.004) + front('lamp', x1 - 0.46, x1 - 0.08, 0.62, 0.71, zf + 0.004);
    s += front('render', x0 + 0.66, x1 - 0.66, 0.36, 0.45, zf + 0.006);
    s += front('tyre', x0 + 0.05, x1 - 0.05, 0.32, 0.36, zf + 0.004);
    return s;
  }

  // the two cars: rendered pictures of real car models (tools/render-cars.sh renders them in Blender from
  // this very camera, over CAR_RECT, with their shadows; night = the day picture in NIGHT's colours). The day
  // picture fades in over the night one with the daylight. Until they are rendered, drawn cars stand in.
  const CAR_RECT = [-4.1, -0.95, 4.7, 2.15];              // keep in step with tools/cars/render.py RECT
  function cars() {
    const [x, y, w, h] = CAR_RECT, img = (f, cls = '') => `<image href="img/${f}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" ${cls}/>`;
    return `<g class="x-cars-pic">${img('cars-night.webp')}${img('cars-day.webp', 'class="x-day"')}</g>`
      + `<g class="x-cars-drawn">${car(3.4, -0.3, 'carDark') + car(0.75, 0.4, 'carWhite')}</g>`;
  }
  // house.js: show the drawn cars if the pictures aren't there
  function wire(svg) {
    svg.querySelectorAll('.x-cars-pic image').forEach((im) => im.addEventListener('error', () => svg.classList.add('no-car-pics'), { once: true }));
  }

  // ------------------------------------------------------------------ the scene
  // the house, metres: 13 m wide. Left: carport under a cantilevered slab, the stone box (bedroom 1) above it
  // with a white slab over it. Middle: a stone column and wall. Right: the charcoal frame round the balcony
  // (bedroom 3) and the front door (living room).
  const X = { L: -0.3, carport: [0.4, 5.6], col: [5.6, 6.6], mid: [6.0, 7.3], right: [7.3, 12.2], leg: [12.2, 12.85] };
  const Y = { canopy: [2.9, 3.5], bed1Top: 6.6, roof: [6.6, 8.1], balcony: [3.35, 3.95], plate: [6.85, 7.4] };

  function sky() {
    let s = `<rect x="-200" y="-200" width="400" height="200.6" fill="url(#eg-sky)"/>`;
    let st = '';
    for (let i = 0; i < 70; i++) { const x = ((i * 7919) % 2600) / 100 - 13, y = -0.8 - ((i * 104729) % 1100) / 100; st += `<circle cx="${n3(x)}" cy="${n3(y)}" r="${n3(0.012 + (i % 3) * 0.008)}" fill="#fff"/>`; }
    s += `<g class="x-night">${st}</g>`;
    const cloud = (x, y, k) => [[0, 0, 1], [0.9, -0.25, 0.8], [-0.85, 0.05, 0.7], [0.4, 0.2, 0.9], [-0.3, -0.35, 0.65]].map(([dx, dy, r]) => `<ellipse cx="${n3(x + dx * k)}" cy="${n3(y + dy * k)}" rx="${n3(r * k)}" ry="${n3(r * k * 0.55)}"/>`).join('');
    s += `<g class="x-day" fill="#ffffff" fill-opacity="0.85" filter="url(#eg-cloud)">${cloud(-7.2, -4.6, 0.8)}${cloud(-4.6, -3.6, 0.45)}${cloud(9.5, -5.2, 0.6)}</g>`;
    // the far land and a soft tree line on the horizon
    s += poly(fill('far', 'f'), [[-300, 0, -120], [300, 0, -120], [300, 0, -12], [-300, 0, -12]]);
    let hills = 'M -40 0.2';
    for (let x = -40; x <= 40; x += 0.6) hills += ` L ${n3(x)} ${n3(-0.06 - Math.abs(Math.sin(x * 1.7) * 0.2 + Math.sin(x * 0.53) * 0.12))}`;
    s += `<path d="${hills} L 40 0.3 L -40 0.3 Z" style="fill:${fill('far', 'l')}"/>`;
    return s;
  }

  function garden() {
    let s = '';
    s += `<polygon points="${pp([[-200, 0, -12], [200, 0, -12], [200, 0, 12.4], [-200, 0, 12.4]].map((p) => pr(...p)))}" fill="url(#eg-lawn)"/>`;
    s += `<rect x="-200" y="${n3(pr(0, 0, 12.3)[1])}" width="400" height="100" style="fill:${fill('lawn', 't')}"/>`;
    // the neighbours, trees and a hedge: the garden's far edge
    s += `<g class="x-far">${tree(-9, -16, 9) + tree(19, -16, 8) + tree(27, -18, 10)}</g>`;
    s += box(-19, 0, -24, -4.5, 6.6, -11, 'neighbor') + windowF(-11, -6, 3.6, 5.8, -10.99, 3) + windowF(-17, -12.5, 0.4, 2.6, -10.99, 2);
    s += box(16.5, 0, -24, 32, 5.8, -11, 'neighbor') + windowF(18, 23, 3.2, 5.2, -10.99, 3);
    s += box(-40, 0, -10.2, -0.6, 1.4, -9.5, 'hedge') + box(13.3, 0, -10.2, 50, 1.4, -9.5, 'hedge');
    // the drive, paved, running out of the carport and away to the left
    const drive = [[0.2, 0, -5], [5.8, 0, -5], [5.9, 0, 1.5], [5.0, 0, 12.4], [-2.6, 0, 12.4], [-0.4, 0, 1.5]];
    s += poly(fill('paver', 't'), drive);
    for (let z = -4.4; z < 12.4; z += 0.6) { const t = Math.max(0, (z - 1.5) / 10.9); s += line(fill('paverLine', 't'), n3(0.01 * sc(z)), [-0.4 - 2.2 * t + (z < 1.5 ? 0.6 * (1.5 - z) / 6.5 : 0), 0, z], [5.9 - 0.9 * t, 0, z]); }
    return s;
  }

  // the garage door at the back of the carport: wood boards when shut; dark, with the door up, when open
  function garageDoor() {
    const x0 = 1.0, x1 = 5.0, top = 2.45, z = -4.99;
    let shut = front('door', x0, x1, 0, top, z);
    for (let x = x0 + 0.14; x < x1 - 0.05; x += 0.14) shut += line(fill('doorLine', 'f'), W(z) * 0.7, [x, 0, z + 0.001], [x, top, z + 0.001]);
    const open = front('#0f0d0c', x0, x1, 0, top, z) + front('door', x0, x1, top - 0.2, top, z + 0.002);
    return front('frame', x0 - 0.06, x1 + 0.06, 0, top + 0.06, z - 0.001)
      + `<g class="dev" data-id="garage_door"><g class="when-off">${shut}</g><g class="when-on">${open}</g></g>`;
  }

  function house() {
    let s = '';
    const [r0, r1] = X.right, [c0, c1] = X.carport;
    // the mass behind the front, and the stone wall between the two halves
    s += box(-0.3, 0, -14, 12.85, 7.6, -5, 'render', { no: 'lrt' });
    s += box(X.mid[0], 0, -3.2, X.mid[1], 7.0, -0.6, 'stone', { no: 'f' }) + stoneF(X.mid[0], X.mid[1], 0, 7.0, -0.6);
    // ---- the right half: front door (living room) and balcony (bedroom 3) inside the charcoal frame
    s += stoneF(r0, r1, 0, Y.balcony[0], -0.8);
    s += front('frame', 8.75, 10.75, 0.28, 3.05, -0.795);
    for (const [a, b] of [[8.82, 9.74], [9.76, 10.68]]) {
      s += front('door', a, b, 0.3, 3.0, -0.79);
      for (let x = a + 0.15; x < b - 0.05; x += 0.15) s += line(fill('doorLine', 'f'), W(-0.79) * 0.8, [x, 0.3, -0.789], [x, 3.0, -0.789]);
    }
    s += front('chrome', 9.58, 9.64, 0.95, 2.2, -0.785) + front('chrome', 9.86, 9.92, 0.95, 2.2, -0.785);
    s += windowF(7.6, 8.65, 0.3, 3.05, -0.79, 1, 'living', true) + windowF(10.85, 11.75, 0.3, 3.05, -0.79, 1, 'living', true);
    s += under(r0, r1, Y.balcony[0], 1.1, -0.79);
    s += `<polygon class="x-spill" data-room="living" points="${pp([[7.6, 0.31, 1.0], [12.1, 0.31, 1.0], [12.4, 0, 4.2], [7.2, 0, 4.2]].map((p) => pr(...p)))}" fill="url(#eg-spill)"/>`;
    s += box(r0, 0, -0.8, r1, 0.15, 1.9, 'step') + box(r0 + 0.3, 0.15, -0.8, r1, 0.3, 0.8, 'step');
    s += spiky(7.75, 0.3, 0.3, 1.0, 9, 2) + spiky(11.95, 0.3, 0.2, 0.9, 8, 5);
    // the balcony: the bedroom's glass doors with curtains, under the wood soffit of the charcoal frame
    s += front('render', r0, r1, Y.balcony[1], Y.plate[0], -1.41);
    s += windowF(r0 + 0.15, r1 - 0.05, Y.balcony[1], Y.plate[0] - 0.1, -1.4, 3, 'bed3', true);
    s += under(r0, r1, Y.plate[0], 1.3, -1.39);
    // ---- the left half, back to front
    // the carport: back wall and garage door, in the shade of the slab over it
    s += front('render', c0, c1, 0, Y.canopy[0], -5);
    s += garageDoor();
    s += `<polygon class="x-glow" data-room="garage" points="${pp(quadF(c0, c1, 0, Y.canopy[0], -4.98).map((p) => pr(...p)))}" fill="url(#eg-warm)" fill-opacity="0.5"/>`;
    s += shadeQ(quadF(c0, c1, 0, Y.canopy[0], -4.97), 0.22) + under(c0, c1, Y.canopy[0], 1.6, -4.97);
    // the white wall on the left, full height; its inside face is the carport's side wall
    s += box(X.L, 0, -5, c0, 8.1, 1.2, 'render');
    s += shadeQ([[c0, 0, -5], [c0, 0, 1.2], [c0, Y.canopy[0], 1.2], [c0, Y.canopy[0], -5]], 0.2);
    // the stone column the slab rests on
    s += stoneS(X.col[0], 0, Y.canopy[0], -5, 0.4, 'l') + shadeQ([[X.col[0], 0, -5], [X.col[0], 0, 0.4], [X.col[0], Y.canopy[0], 0.4], [X.col[0], Y.canopy[0], -5]], 0.18);
    s += stoneF(X.col[0], X.col[1], 0, Y.canopy[0], 0.4) + under(X.col[0], X.col[1], Y.canopy[0], 0.9, 0.4);
    s += cars();
    // bedroom 1: the stone box, its big window, the dark reveal under the white roof
    s += box(c0, Y.canopy[1], -4, 6.2, Y.bed1Top, 0.6, 'stone', { no: 'fb' }) + stoneF(c0, 6.2, Y.canopy[1], Y.bed1Top, 0.6);
    s += windowF(1.3, 4.7, 3.95, 6.05, 0.605, 2, 'bed1', true);
    s += front('charcoal', c0, 6.2, 6.25, Y.bed1Top, 0.61) + under(c0, 6.2, 6.25, 0.8, 0.61);
    // the cantilevered slab over the carport, dark band along its foot
    s += box(X.L - 0.05, Y.canopy[0], -5, X.col[1], Y.canopy[1], 1.4, 'render');
    s += front('charcoal', X.L - 0.05, X.col[1], Y.canopy[0] - 0.001, Y.canopy[0] + 0.08, 1.401);
    s += `<polygon class="x-glow" data-room="garage" points="${pp([[c0, Y.canopy[0] - 0.01, -5], [c1, Y.canopy[0] - 0.01, -5], [c1, Y.canopy[0] - 0.01, 1.4], [c0, Y.canopy[0] - 0.01, 1.4]].map((p) => pr(...p)))}" fill="url(#eg-warm)" fill-opacity="0.4"/>`;
    // the planter on the slab, along bedroom 1's window
    s += box(0.8, Y.canopy[1], 0.75, 4.95, 3.95, 1.35, 'render');
    for (let x = 1.0; x < 4.85; x += 0.42) s += spiky(x, 3.95, 1.05, 0.8, 8, Math.round(x * 10));
    // the white roof: deep, thick, the highest thing on the front
    s += box(X.L - 0.1, Y.roof[0], -3, 8.4, Y.roof[1], 0.6, 'render', { no: 'bf' });
    s += box(X.L - 0.1, Y.roof[0], 0.6, 8.4, Y.roof[1], 1.5, 'render');
    s += front('stoneLine', X.L - 0.1, 8.4, Y.roof[1] - 0.06, Y.roof[1], 1.501);
    // the charcoal frame: its leg on the right, its top over the balcony (wood soffit, downlights)
    s += box(X.leg[0], 0, -0.8, X.leg[1], Y.plate[1], 1.95, 'charcoal');
    s += box(7.0, Y.plate[0], -1.4, X.leg[0], Y.plate[1], 1.95, { f: 'charcoal', l: 'charcoal', b: 'wood' });
    for (let x = 7.12; x < X.leg[0]; x += 0.16) s += line(fill('woodLine', 'b'), W(0.3) * 0.7, [x, Y.plate[0] - 0.001, -1.4], [x, Y.plate[0] - 0.001, 1.95]);
    for (const x of [8.1, 9.75, 11.4]) s += downlight(x, Y.plate[0] - 0.002, 0.0) + downlight(x, Y.plate[0] - 0.002, 1.2);
    // the balcony slab, its pot plant, frameless glass
    s += box(r0, Y.balcony[0], -1.4, X.leg[0], Y.balcony[1], 1.9, 'render');
    for (const x of [8.4, 10.05, 11.7]) s += downlight(x, Y.balcony[0] - 0.002, 0.6);
    s += box(11.0, Y.balcony[1], 0.6, 11.55, Y.balcony[1] + 0.6, 1.15, 'pot') + spiky(11.27, Y.balcony[1] + 0.6, 0.88, 0.9, 11, 7);
    s += `<polygon class="x-rail" points="${pp([[r0 + 0.02, Y.balcony[1], -1.4], [r0 + 0.02, Y.balcony[1], 1.88], [r0 + 0.02, 5.0, 1.88], [r0 + 0.02, 5.0, -1.4]].map((p) => pr(...p)))}"/>`;
    s += `<polygon class="x-rail" points="${pp(quadF(r0 + 0.02, X.leg[0], Y.balcony[1], 5.0, 1.88).map((p) => pr(...p)))}"/>`;
    return s;
  }

  function foreground() {
    let s = '';
    // the stepping stones: wide white slabs from the steps across the lawn
    for (let i = 7; i >= 0; i--) { const z = 2.5 + i * 0.95, x = 10.3 - i * 0.62; s += box(x - 1.35, 0, z - 0.5, x + 1.35, 0.06, z, 'paver'); }
    // planting at the foot of the house, a palm by the column
    s += spiky(6.4, 0, 0.9, 1.0, 11, 3) + spiky(7.2, 0, 1.4, 0.75, 9, 9) + bush(7.0, 1.7, 0.42);
    s += palm(6.95, 0.8, 3.7, -0.2, 0.4, 0.85);
    s += palm(14.4, -1.5, 5.0, 0.3, 1.3, 0.9);
    s += spiky(12.7, 0, 2.3, 0.8, 9, 4) + spiky(14.6, 0, 3.0, 0.7, 9, 6);
    // clipped balls on the lawn
    for (const [x, z, r] of [[13.4, 3.4, 0.5], [12.0, 5.0, 0.55], [14.2, 5.6, 0.5], [12.9, 6.9, 0.48]]) s += bush(x, z, r);
    // a low palm close by, bottom left, as in the photo
    s += palm(-2.6, 8.4, 0.5, 0.2, 2.1, 0.9);
    return s;
  }

  // ------------------------------------------------------------------ security lights
  // Floodlights on the front: two under the carport slab over the drive, one high on the white wall at the left,
  // one on the charcoal leg by the front door. On, each throws a cone of cool white light down onto the ground
  // (the drive, the lawn, the steps), strong after dark and faint by day. They are one output, "security_lights"
  // (room "outside"); tapping a fitting switches them.
  const SECURITY = 'security_lights';
  const FLOODS = [
    // [x, y, z] where it's fixed, [x, z] where its light lands, radius of the pool (m)
    { at: [0.75, 2.88, 1.42], aim: [0.4, 4.6], r: 2.4 },
    { at: [5.05, 2.88, 1.42], aim: [3.6, 5.4], r: 2.7 },
    { at: [0.05, 5.6, 1.22], aim: [-1.8, 6.6], r: 3.0 },
    { at: [12.52, 3.15, 1.97], aim: [10.6, 5.2], r: 2.8 },
  ];
  function flood({ at: [x, y, z], aim: [tx, tz], r }) {
    const s = sc(z), hw = 0.24, y0 = y - 0.26, y1 = y - 0.07;
    // the light: a pool on the ground, and the cone from the lamp's face down to it
    const [px, py] = pr(tx, 0, tz), rx = r * sc(tz), ry = rx * CAM.y / depth(tz);
    const pool = `<ellipse class="x-pool" cx="${n3(px)}" cy="${n3(py)}" rx="${n3(rx)}" ry="${n3(ry)}" fill="url(#eg-flood)"/>`;
    const [lx, ly] = pr(x - hw, y0, z + 0.2), [rx2, ry2] = pr(x + hw, y0, z + 0.2);
    const beam = `<polygon class="x-beam" points="${pp([[lx, ly], [rx2, ry2], [px + rx * 0.8, py + ry * 0.25], [px - rx * 0.8, py + ry * 0.25]])}" fill="url(#eg-beam)"/>`;
    // the fitting: a bracket on the wall, a dark housing tilted down, its lens underneath
    const fitting = front('frame', x - 0.035, x + 0.035, y1, y + 0.08, z + 0.003)
      + box(x - hw, y0, z + 0.02, x + hw, y1, z + 0.24, 'charcoal', { no: 'b' })
      + poly('#59606b', [[x - hw, y0, z + 0.24], [x + hw, y0, z + 0.24], [x + hw, y0, z + 0.02], [x - hw, y0, z + 0.02]], 'class="x-lens"')
      + front('#59606b', x - hw + 0.03, x + hw - 0.03, y0 + 0.01, y0 + 0.045, z + 0.245, 'class="x-lens"');
    const [cx, cy] = pr(x, y0, z + 0.12);
    return {
      light: pool + beam,
      body: `<circle class="x-flare" cx="${n3(cx)}" cy="${n3(cy)}" r="${n3(0.5 * s)}" fill="url(#eg-flare)"/>${fitting}`
        + `<circle class="x-hit" cx="${n3(cx)}" cy="${n3(cy)}" r="${n3(Math.max(0.38 * s, 0.32))}"/>`,
    };
  }
  // The security lamp over the cars: a long LED floodlight hung under the carport slab, between the two cars and
  // over their bonnets, its lens facing down. On, it starts with a flicker, as floodlights do, then pours cool white
  // light down over both cars (a sheen on their roofs and bonnets) and onto the drive in front of them. Its own
  // output, "carport_light" (room "outside").
  const CARPORT = 'carport_light';
  const LAMP = { x: [2.35, 3.75], y: Y.canopy[0], z: [-1.25, -0.95] };
  function carportLamp() {
    const [x0, x1] = LAMP.x, [z0, z1] = LAMP.z, y = LAMP.y, yb = y - 0.13, xm = (x0 + x1) / 2;
    const lens = [[x0 + 0.05, yb, z1], [x1 - 0.05, yb, z1], [x1 - 0.05, yb, z0], [x0 + 0.05, yb, z0]];
    // the light: a wide cone from the lens down to the floor of the carport, the pool it makes round the cars and on
    // the drive, and the sheen it leaves on the roofs and bonnets (screened over the car pictures)
    const ground = (cx, cz, r, cls, grad) => { const [px, py] = pr(cx, 0, cz), rx = r * sc(cz); return `<ellipse class="${cls}" cx="${n3(px)}" cy="${n3(py)}" rx="${n3(rx)}" ry="${n3(rx * CAM.y / depth(cz))}" fill="url(#${grad})"/>`; };
    const beam = pp([pr(x0, yb, z1), pr(x1, yb, z1), pr(6.0, 0, 1.6), pr(-0.2, 0, 1.6)]);
    const sheen = (cx, cy, cz, r) => { const [px, py] = pr(cx, cy, cz), rx = r * sc(cz); return `<ellipse class="x-sheen" cx="${n3(px)}" cy="${n3(py)}" rx="${n3(rx)}" ry="${n3(rx * 0.32)}" fill="url(#eg-flood)"/>`; };
    const light = ground(xm, -1.6, 3.4, 'x-pool', 'eg-flood') + ground(xm, 2.4, 2.6, 'x-pool', 'eg-flood')
      + `<polygon class="x-beam" points="${beam}" fill="url(#eg-beam)"/>`
      + sheen(1.66, 1.45, -2.3, 0.9) + sheen(4.31, 1.45, -3.0, 0.9);   // on the roofs, under the lamp
    // the fitting: two short hangers from the slab, a slim charcoal housing, the lens underneath
    const body = front('frame', x0 + 0.15, x0 + 0.2, yb, y, z0 + 0.15) + front('frame', x1 - 0.2, x1 - 0.15, yb, y, z0 + 0.15)
      + box(x0, yb, z0, x1, yb + 0.07, z1, 'charcoal', { no: 'b' })
      + poly('#59606b', lens, 'class="x-lens"');
    const [cx, cy] = pr(xm, yb - 0.02, z1), s = sc(z1);
    return {
      light,
      body: `<ellipse class="x-flare" cx="${n3(cx)}" cy="${n3(cy)}" rx="${n3(1.1 * s)}" ry="${n3(0.32 * s)}" fill="url(#eg-flare)"/>${body}`
        + `<ellipse class="x-hit" cx="${n3(cx)}" cy="${n3(cy)}" rx="${n3(0.9 * s)}" ry="${n3(Math.max(0.3 * s, 0.32))}"/>`,
    };
  }
  const LIGHTS = [
    { id: SECURITY, label: 'Security lights', at: [-2.3, 4.3, 1.2] },
    { id: CARPORT, label: 'Carport lamp', at: [-0.9, 1.0, 1.6] },   // on the white wall left of the cars, clear of the garage's name
  ];
  const model = (id) => (id === CARPORT ? carportLamp() : flood(FLOODS[1]));
  function security() {
    const parts = FLOODS.map(flood), lamp = carportLamp();
    return `<g class="dev x-sec" data-id="${SECURITY}" data-on="false">
      <g class="x-sec-light">${parts.map((p) => p.light).join('')}</g>${parts.map((p) => p.body).join('')}</g>
      <g class="dev x-sec x-carport" data-id="${CARPORT}" data-on="false"><g class="x-sec-light">${lamp.light}</g>${lamp.body}</g>`;
  }

  // ------------------------------------------------------------------ rooms
  const FACES = {
    garage: [quadF(X.carport[0], X.carport[1], 0, Y.canopy[1], 1.3)],
    living: [quadF(X.right[0], X.leg[0], 0, Y.balcony[0], 1.9)],
    bed1: [quadF(X.carport[0], 6.2, Y.canopy[1], Y.bed1Top, 0.6)],
    bed3: [quadF(X.right[0], X.leg[0], Y.balcony[0], Y.plate[0], 1.9)],
  };
  const ANCHOR3 = {
    garage: [3.1, 2.25, 1.3], living: [9.7, 2.4, 1.9], bed1: [5.5, 4.6, 0.6], bed3: [9.75, 5.7, 1.9], outside: [-2.3, 4.3, 1.2],
    kitchen: [-1.4, 9.5, 1.5], dining: [1.9, 9.5, 1.5], hall: [5.2, 9.5, 1.5], bed2: [8.5, 9.5, 1.5], bath: [11.8, 9.5, 1.5],
  };
  const behind = new Set(['kitchen', 'dining', 'hall', 'bed2', 'bath']);   // the hall is inside: the front door opens into it
  function rooms() {
    return Object.entries(FACES).map(([id, faces]) => {
      const ps = faces.map((f) => pp(f.map((p) => pr(...p))));
      return `<g class="x-room" data-room="${id}">${ps.map((p) => `<polygon class="x-outline" points="${p}"/>`).join('')}${ps.map((p) => `<polygon class="h-hit" data-room="${id}" points="${p}"/>`).join('')}</g>`;
    }).join('');
  }
  function rect(id) {
    const faces = FACES[id] || [quadF(-0.3, 12.85, 0, 8.1, 1.9)];
    const ps = faces.flat().map((p) => pr(...p)), xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    return { x: x0 - 0.25, y: y0 - 0.25, w: x1 - x0 + 0.5, h: y1 - y0 + 0.5 };
  }

  const DEFS = `<linearGradient id="eg-sky" gradientUnits="userSpaceOnUse" x1="0" y1="-8" x2="0" y2="0.4"><stop offset="0" style="stop-color:var(--e-sky0)"/><stop offset="1" style="stop-color:var(--e-sky1)"/></linearGradient>
    <linearGradient id="eg-lawn" gradientUnits="userSpaceOnUse" x1="0" y1="0.4" x2="0" y2="3.8"><stop offset="0" style="stop-color:var(--e-lawnFar-t)"/><stop offset="1" style="stop-color:var(--e-lawn-t)"/></linearGradient>
    <linearGradient id="eg-glass" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" style="stop-color:var(--e-glass0)"/><stop offset="1" style="stop-color:var(--e-glass1)"/></linearGradient>
    <linearGradient id="eg-warm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe2ab"/><stop offset="1" stop-color="#ffb35c"/></linearGradient>
    <linearGradient id="eg-spill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffc276" stop-opacity="0.55"/><stop offset="1" stop-color="#ffc276" stop-opacity="0"/></linearGradient>
    <radialGradient id="eg-bush" cx="0.5" cy="0.5" r="0.55" fx="0.35" fy="0.28"><stop offset="0" style="stop-color:var(--e-leaf3-f)"/><stop offset="0.55" style="stop-color:var(--e-leaf1-f)"/><stop offset="1" style="stop-color:var(--e-leaf0-f)"/></radialGradient>
    <radialGradient id="eg-flood"><stop offset="0" stop-color="#f2f7ff" stop-opacity="0.75"/><stop offset="0.55" stop-color="#dfe9ff" stop-opacity="0.28"/><stop offset="1" stop-color="#dfe9ff" stop-opacity="0"/></radialGradient>
    <linearGradient id="eg-beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f8ff" stop-opacity="0.42"/><stop offset="1" stop-color="#e4edff" stop-opacity="0.04"/></linearGradient>
    <radialGradient id="eg-flare"><stop offset="0" stop-color="#ffffff" stop-opacity="0.95"/><stop offset="0.3" stop-color="#eef4ff" stop-opacity="0.5"/><stop offset="1" stop-color="#eef4ff" stop-opacity="0"/></radialGradient>
    <radialGradient id="eg-halo"><stop offset="0" stop-color="#ffe7b8" stop-opacity="0.8"/><stop offset="1" stop-color="#ffcf8a" stop-opacity="0"/></radialGradient>
    <linearGradient id="eg-shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c140c" stop-opacity="0.42"/><stop offset="1" stop-color="#1c140c" stop-opacity="0"/></linearGradient>
    <filter id="eg-blur" x="-30%" y="-80%" width="160%" height="260%"><feGaussianBlur stdDeviation="0.04"/></filter>
    <filter id="eg-cloud" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="0.12"/></filter>`;

  const svg = () => `<g class="x-sky">${sky()}</g><g class="x-garden">${garden()}</g><g class="x-building">${house()}</g><g class="x-front">${foreground()}</g><g class="x-rooms">${rooms()}</g>${security()}`;

  const bounds = (tight) => (tight ? { x0: -5.4, x1: 7.4, y0: -8.0, y1: 2.6 } : { x0: -8.4, x1: 10.2, y0: -8.2, y1: 3.0 });

  window.Exterior = { svg, wire, paint, anchor: (id) => pr(...(ANCHOR3[id] || LIGHTS.find((l) => l.id === id).at)), rect, behind, bounds, DEFS, SECURITY, CARPORT, LIGHTS,
    floodModel: () => flood(FLOODS[1]), model };   // floodModel / model: one light on its own, for the Appliances screen
})();
