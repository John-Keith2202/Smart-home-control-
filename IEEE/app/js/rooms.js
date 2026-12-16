// ES-Wagen Homes: the house. Two floors, every room with its furniture and the appliances the node drives.
//
// Plan (1 unit = 0.5 m; each floor 12 × 10 m, x along the right-hand wall, y along the left-hand one):
//
//   ground floor                         first floor
//   ┌──────────┬───────────┐             ┌──────────┬───────────┐
//   │ garage   │ kitchen   │             │ bedroom 1│ bedroom 2 │
//   ├────────┬─┴─┬─────────┤             ├────────┬─┴─┬─────────┤
//   │ living │hall│ dining  │             │bedroom 3│land│ bathroom│
//   └────────┴───┴─────────┘             └────────┴───┴─────────┘
//
// Each room draws itself in its own coordinates (its far corner at 0, 0):
//   shell(ctx)      floor finish, rugs and, in the room's own view, what's on its far walls (windows, doors)
//   furniture(ctx)  back to front
//   devices         the outputs this room can draw, by id: { light: true?, weight, glow: [x, y, r], draw(ctx) }
//                   draw returns { wash, pool, body, at }: under the furniture, over it, the object, the hotspot
// ctx.house is true when it's drawn small inside the whole house: walls are cut low there, so nothing
// that hangs on a wall or from the ceiling is drawn.
(() => {
  'use strict';
  const { C, P, n3, pts, poly, seg, circle, box, legs, rect, onWallX, onWallY, onPlaneX, onPlaneY, onPlaneZ, rounded, along, seed, rnd, wash, strip, pool, pendant, BOOKS } = Iso;
  const H = 5.4;            // wall height, 2.7 m
  const ROOMS = {};

  // ------------------------------------------------------------------ pieces most rooms use
  function boards(w, d) {
    let s = '';
    for (let y = 0.9; y < d; y += 0.9) s += seg('board', 0.03, P(0, y), P(w, y));
    for (let row = 0; row * 0.9 < d; row++) {
      const y0 = row * 0.9, off = (row * 3.7) % 4;
      for (let x = off + 1; x < w; x += 4) s += seg('board', 0.03, P(x, y0), P(x, Math.min(d, y0 + 0.9)));
    }
    return s;
  }
  function tiles(w, d, step, line) {
    let s = '';
    for (let y = step; y < d; y += step) s += seg(line, 0.025, P(0, y), P(w, y));
    for (let x = step; x < w; x += step) s += seg(line, 0.025, P(x, 0), P(x, d));
    return s;
  }
  // a window in a far wall: 'x' is the wall x = 0 (a0..a1 along y), 'y' the wall y = 0 (a0..a1 along x)
  function windowIn(axis, a0, a1, z0, z1) {
    const on = axis === 'x' ? onWallX : onWallY, mid = (a0 + a1) / 2;
    const pane = (b0, b1) => {
      const q = axis === 'x' ? [P(0, b0, z0 + 0.12), P(0, b1, z0 + 0.12), P(0, b1, z1 - 0.12), P(0, b0, z1 - 0.12)]
        : [P(b0, 0, z0 + 0.12), P(b1, 0, z0 + 0.12), P(b1, 0, z1 - 0.12), P(b0, 0, z1 - 0.12)];
      return `<polygon class="sky" points="${pts(...q)}"/>`;
    };
    return on('frame', a0, a1, z0, z1) + pane(a0 + 0.12, mid - 0.06) + pane(mid + 0.06, a1 - 0.12)
      + (axis === 'x' ? box(0, a0 - 0.15, z0 - 0.1, 0.3, a1 - a0 + 0.3, 0.1, 'sill') : box(a0 - 0.15, 0, z0 - 0.1, a1 - a0 + 0.3, 0.3, 0.1, 'sill'));
  }
  // a door in a far wall, 0.9 × 2.1 m
  function doorIn(axis, a0, a1) {
    const on = axis === 'x' ? onWallX : onWallY, dz = 4.2;
    const knob = axis === 'x' ? P(0, a1 - 0.2, 2.05) : P(a1 - 0.2, 0, 2.05);
    return on('frame', a0 - 0.12, a1 + 0.12, 0, dz + 0.12) + on('door', a0, a1, 0, dz)
      + on('doorPanel', a0 + 0.25, a1 - 0.25, 0.35, 1.9) + on('doorPanel', a0 + 0.25, a1 - 0.25, 2.2, 3.85)
      + circle('knob', knob, 0.07);
  }
  // an opening through a far wall into the next room (darker, no door)
  function openingIn(axis, a0, a1, top = 4.4) {
    const on = axis === 'x' ? onWallX : onWallY;
    return on('frame', a0 - 0.12, a1 + 0.12, 0, top + 0.12) + on('well', a0, a1, 0, top);
  }
  // skirting along both far walls, stopping at doors: gaps are [from, to] along each wall
  function skirting(w, d, gapsX = [], gapsY = []) {
    const runs = (len, gaps) => {
      const out = []; let a = 0.06;
      for (const [g0, g1] of gaps.slice().sort((p, q) => p[0] - q[0])) { if (g0 - 0.12 > a) out.push([a, g0 - 0.12]); a = g1 + 0.12; }
      if (len > a) out.push([a, len]);
      return out;
    };
    return runs(d, gapsX).map(([a, b]) => box(0, a, 0, 0.06, b - a, 0.18, 'skirting')).join('')
      + runs(w, gapsY).map(([a, b]) => box(a, 0, 0, b - a, 0.06, 0.18, 'skirting')).join('');
  }
  const plant = (x, y) => {
    let s = box(x, y, 0, 0.75, 0.75, 0.9, { top: 'soil', left: 'pot', right: 'pot-l' });
    s += seg('stem', 0.06, P(x + 0.37, y + 0.37, 0.9), P(x + 0.37, y + 0.37, 2.9));
    [[1.4, -40], [1.7, 35], [2.0, -25], [2.3, 40], [2.55, -10], [2.85, 15]].forEach(([z, a], i) => {
      const [cx, cy] = P(x + 0.37, y + 0.37, z), ex = cx + (a < 0 ? -0.3 : 0.3);
      s += `<ellipse cx="${n3(ex)}" cy="${n3(cy)}" rx="0.34" ry="0.2" transform="rotate(${a} ${n3(ex)} ${n3(cy)})" style="fill:var(--m-leaf${i % 4})"/>`;
    });
    return s;
  };
  // a bed with its head against the wall y = 0
  function bed(x, w, len, duvet = 'bedding', headboard = 'fabric') {
    let s = box(x - 0.1, 0, 0, w + 0.2, 0.3, 2.3, headboard);
    s += box(x, 0.3, 0, w, len, 0.8, 'woodDark');
    s += box(x + 0.05, 0.35, 0.8, w - 0.1, len - 0.1, 0.4, 'bedding');
    const pw = w > 2.5 ? (w - 0.6) / 2 : w - 0.4;
    s += box(x + 0.2, 0.5, 1.2, pw, 0.7, 0.25, 'pillow');
    if (w > 2.5) s += box(x + 0.4 + pw, 0.5, 1.2, pw, 0.7, 0.25, 'pillow');
    s += box(x, 1.5, 1.0, w, len - 1.2, 0.28, duvet);
    return s;
  }
  // a table lamp standing on something at height z: base, a shade that lights up, a halo
  function tableLamp(x, y, z) {
    const [bx, by] = P(x, y, z + 0.55), [sx, sy] = P(x, y, z + 1.05);
    return box(x - 0.15, y - 0.15, z, 0.3, 0.3, 0.55, 'vase')
      + `<circle class="halo" cx="${n3(sx)}" cy="${n3(sy)}" r="1.1" fill="url(#hn-halo)"/>`
      + `<path class="shade" d="M ${n3(bx - 0.42)} ${n3(by)} L ${n3(sx - 0.28)} ${n3(sy - 0.25)} L ${n3(sx + 0.28)} ${n3(sy - 0.25)} L ${n3(bx + 0.42)} ${n3(by)} Z"/>`
      + `<ellipse class="bulb" cx="${n3(bx)}" cy="${n3(by)}" rx="0.42" ry="0.12"/>`;
  }
  // an air conditioner high on the wall y = 0, from x0 to x1; cool air drifts down when it's on
  function aircon(x0, x1) {
    const z = 4.35, mid = (x0 + x1) / 2;
    let air = '';
    for (const [k, dx] of [[0, -0.7], [1, 0], [2, 0.7]]) {
      const a = P(mid + dx, 0.6, z), b = P(mid + dx + 0.2, 1.8, z - 0.6), c = P(mid + dx + 0.1, 3.0, z - 1.6);
      air += `<path class="air" style="--i:${k}" d="M ${n3(a[0])} ${n3(a[1])} Q ${n3(b[0])} ${n3(b[1])} ${n3(c[0])} ${n3(c[1])}"/>`;
    }
    const led = P(x1 - 0.3, 0.56, z + 0.15);
    return {
      body: box(x0, 0, z, x1 - x0, 0.55, 0.65, 'acBody') + seg('metal', 0.03, P(x0 + 0.2, 0.55, z + 0.12), P(x1 - 0.2, 0.55, z + 0.12))
        + `<circle class="led" cx="${n3(led[0])}" cy="${n3(led[1])}" r="0.05"/>` + air,
      at: (() => { const [hx, hy] = P(x1, 0.55, z + 0.6); return [hx + 0.55, hy - 0.2]; })(),
    };
  }
  // motorised curtains in front of a window in a far wall ('x' is the wall x = 0, 'y' the wall y = 0), their outer
  // edges at a0 and a1 along it and their heading at `top`. Two pleated panels hang from a rod; on (open) each one
  // folds back towards its end of the rod, its pleats bunching deeper as it goes (css: .cur-panel, .cur-deep).
  // Drawn behind the furniture (back), so a chair by the window stays in front of them.
  const CUR_PLANE = 0.34;                // in front of the sill
  function curtains(axis, a0, a1, top) {
    const plane = axis === 'x' ? onPlaneX(CUR_PLANE) : onPlaneY(CUR_PLANE);
    const W = (a1 - a0) / 2, v0 = 0.12, N = 7, pw = W / N;
    let pleats = '', deep = '';
    for (let i = 0; i < N; i++) {
      const u0 = i * pw, um = u0 + pw * 0.55, u1 = u0 + pw;
      pleats += `<path d="M ${n3(u0)} ${n3(top)} H ${n3(um)} V ${n3(v0 + 0.02)} Q ${n3((u0 + um) / 2)} ${n3(v0 - 0.07)} ${n3(u0)} ${n3(v0)} Z" style="fill:var(--m-curtain)"/>`
        + `<path d="M ${n3(um)} ${n3(top)} H ${n3(u1)} V ${n3(v0)} Q ${n3((um + u1) / 2)} ${n3(v0 + 0.05)} ${n3(um)} ${n3(v0 + 0.02)} Z" style="fill:var(--m-curtain-r)"/>`;
      deep += `<rect x="${n3(um - pw * 0.06)}" y="${n3(v0 + 0.03)}" width="${n3(pw * 0.3)}" height="${n3(top - v0 - 0.05)}" style="fill:var(--m-fold)"/>`;
    }
    const panel = `<g class="cur-panel">${pleats}<g class="cur-deep">${deep}</g>`
      + `<rect x="0" y="${n3(top - 0.16)}" width="${n3(W)}" height="0.16" style="fill:var(--m-fold-r)"/></g>`;
    const rod = `<rect x="${n3(a0 - 0.2)}" y="${n3(top + 0.02)}" width="${n3(a1 - a0 + 0.4)}" height="0.07" rx="0.035" style="fill:var(--m-rod)"/>`
      + `<circle cx="${n3(a0 - 0.22)}" cy="${n3(top + 0.055)}" r="0.09" style="fill:var(--m-rod-r)"/><circle cx="${n3(a1 + 0.22)}" cy="${n3(top + 0.055)}" r="0.09" style="fill:var(--m-rod-r)"/>`;
    const back = `<g transform="${plane}">${rod}<g transform="translate(${n3(a0)} 0)">${panel}</g><g transform="translate(${n3(a1)} 0) scale(-1 1)">${panel}</g></g>`;
    const [hx, hy] = axis === 'x' ? P(CUR_PLANE, a1, top) : P(a1, CUR_PLANE, top);
    return { back, at: axis === 'x' ? [hx - 0.45, hy - 0.45] : [hx + 0.45, hy - 0.45] };
  }
  const notHouse = (ctx, s) => (ctx.house ? '' : s);

  // ------------------------------------------------------------------ the living room (5 × 5 m)
  // Sofa 2.2 × 0.9 m with a 0.9 m back, coffee table 1.2 × 0.6 m at 0.42 m, TV 65" at 1 m, door 0.9 × 2.1 m,
  // window sill at 0.9 m, light switch at 1.1 m.
  const COVE = 4.95;      // underside of the ceiling bulkhead that hides the cove LEDs
  const WIN = { y0: 2.4, y1: 5.6, z0: 1.8, z1: 4.4 };   // window in the left wall: 1.6 m wide, sill 0.9 m, head 2.2 m
  ROOMS.living = {
    name: 'Living room', floor: 0, at: [0, 10], w: 10, d: 10, floorMat: 'floor', gapsY: [[7.6, 9.4]],
    sun: WIN, windows: [{ axis: 'x', a0: WIN.y0, a1: WIN.y1, z0: WIN.z0, z1: WIN.z1, sun: true }],
    shell(ctx) {
      let s = boards(10, 10);
      if (!ctx.house) {
        const { y0: wy0, y1: wy1, z0: wz0, z1: wz1 } = WIN;
        s += poly('frame', P(0, wy0, wz0), P(0, wy1, wz0), P(0, wy1, wz1), P(0, wy0, wz1));
        s += `<polygon class="sky" points="${pts(P(0, wy0 + 0.12, wz0 + 0.12), P(0, 3.94, wz0 + 0.12), P(0, 3.94, wz1 - 0.12), P(0, wy0 + 0.12, wz1 - 0.12))}"/>`;
        s += `<polygon class="sky" points="${pts(P(0, 4.06, wz0 + 0.12), P(0, wy1 - 0.12, wz0 + 0.12), P(0, wy1 - 0.12, wz1 - 0.12), P(0, 4.06, wz1 - 0.12))}"/>`;
        s += `<polygon class="sky-hi" points="${pts(P(0, 2.7, 3.3), P(0, 3.1, 4.1), P(0, 3.35, 4.1), P(0, 2.95, 3.3))}"/>`;
        s += `<polygon class="sky-hi" points="${pts(P(0, 4.4, 2.2), P(0, 5.0, 3.2), P(0, 5.2, 3.2), P(0, 4.6, 2.2))}"/>`;
        const moon = P(0, 5.0, 3.85);
        s += `<circle class="moon" cx="${n3(moon[0])}" cy="${n3(moon[1])}" r="0.14" fill="#d9d2c0"/>`;
        s += box(0, wy0 - 0.15, wz0 - 0.1, 0.3, wy1 - wy0 + 0.3, 0.1, 'sill');
        s += seg('rod', 0.05, P(0.2, 1.6, 4.85), P(0.2, 6.4, 4.85));
        for (const [y0, y1] of [[1.75, 2.35], [5.65, 6.25]]) {
          s += box(0, y0, 0.1, 0.25, y1 - y0, 4.7, 'curtain');
          for (let k = 1; k < 4; k++) s += seg('fold', 0.025, P(0.25, y0 + k * (y1 - y0) / 4, 0.15), P(0.25, y0 + k * (y1 - y0) / 4, 4.75));
        }
        s += doorIn('y', 7.6, 9.4);
        s += poly('plate', P(7.05, 0, 2.1), P(7.3, 0, 2.1), P(7.3, 0, 2.38), P(7.05, 0, 2.38));
        s += box(0, 0, 0, 0.06, 10, 0.18, 'skirting');
        s += box(0.06, 0, 0, 7.6 - 0.18, 0.06, 0.18, 'skirting');
        s += box(9.4 + 0.12, 0, 0, 10 - 9.4 - 0.12, 0.06, 0.18, 'skirting');
      }
      s += poly('rug', P(2.4, 3.8, 0.01), P(7.2, 3.8, 0.01), P(7.2, 7.6, 0.01), P(2.4, 7.6, 0.01));
      s += poly('rugIn', P(2.6, 4.0, 0.02), P(7.0, 4.0, 0.02), P(7.0, 7.4, 0.02), P(2.6, 7.4, 0.02));
      if (!ctx.house) {
        s += box(0, 0, COVE, 0.4, 10, H - COVE, { top: 'cap', left: 'coveDark', right: 'coveL' });
        s += box(0.4, 0, COVE, 9.6, 0.4, H - COVE, { top: 'cap', left: 'coveR', right: 'coveDark' });
      }
      return s;
    },
    furniture(ctx) {
      let s = plant(0.35, 0.35);
      if (!ctx.house) {
        s += box(3.2, 0, 2.0, 3.0, 0.1, 1.7, 'tv');
        s += poly('screen', P(3.27, 0.1, 2.07), P(6.13, 0.1, 2.07), P(6.13, 0.1, 3.63), P(3.27, 0.1, 3.63));
        s += poly('screenHi', P(4.9, 0.1, 3.63), P(5.5, 0.1, 3.63), P(4.6, 0.1, 2.07), P(4.0, 0.1, 2.07));
      }
      s += legs(2.8, 0.1, 3.8, 0.9, 0.14, 0.1, 'metal');
      s += box(2.8, 0.1, 0.14, 3.8, 0.9, 0.86, 'wood');
      for (const x of [4.07, 5.33]) s += seg('woodLine', 0.03, P(x, 1.0, 0.2), P(x, 1.0, 0.94));
      for (const x of [3.95, 4.2, 5.2, 5.45]) s += seg('handle', 0.05, P(x, 1.0, 0.75), P(x, 1.0, 0.85));
      s += box(3.1, 0.35, 1.0, 0.7, 0.45, 0.08, 'book0') + box(3.15, 0.38, 1.08, 0.6, 0.4, 0.07, 'book1');
      s += box(5.7, 0.4, 1.0, 0.5, 0.45, 0.16, 'case');
      const led = P(5.95, 0.85, 1.08);
      s += `<circle cx="${n3(led[0])}" cy="${n3(led[1])}" r="0.045" fill="#35dfc5"/>`;
      // armchair by the window
      s += legs(0.3, 3.3, 1.6, 1.7, 0.15, 0.1, 'woodDark');
      s += box(0.3, 3.3, 0.15, 1.6, 1.7, 0.55, 'fabric');
      s += box(0.3, 3.3, 0.15, 1.6, 0.32, 1.0, 'fabric');
      s += box(0.3, 3.62, 0.7, 0.42, 1.06, 1.15, 'fabric');
      s += box(0.72, 3.62, 0.7, 1.15, 1.06, 0.2, 'fabricLight');
      s += box(0.3, 4.68, 0.15, 1.6, 0.32, 1.0, 'fabric');
      // coffee table, with a vase and a mug
      s += legs(3.5, 5.0, 2.4, 1.2, 0.74, 0.1, 'woodDark');
      s += box(3.5, 5.0, 0.74, 2.4, 1.2, 0.1, 'wood');
      s += box(3.8, 5.25, 0.84, 0.3, 0.3, 0.5, 'vase') + box(5.2, 5.5, 0.84, 0.2, 0.2, 0.2, 'mug');
      // bookcase against the left wall, 1.1 m wide, 1.9 m tall
      s += box(0, 6.6, 0, 0.8, 0.08, 3.8, 'wood');
      seed(7);
      for (const z of [0.2, 1.12, 2.04, 2.96]) {
        s += box(0, 6.68, z - 0.06, 0.8, 2.04, 0.06, 'wood');
        let y = 6.72;
        while (y < 8.55) {
          const bw = 0.1 + rnd() * 0.1, bh = 0.45 + rnd() * 0.3;
          if (rnd() < 0.12) { y += 0.2; continue; }
          if (y + bw > 8.68) break;
          s += box(0.1, y, z, 0.6, bw, bh, 'book' + Math.floor(rnd() * BOOKS.length));
          y += bw;
        }
      }
      s += box(0, 6.68, 3.74, 0.8, 2.04, 0.06, 'wood');
      s += box(0, 8.72, 0, 0.8, 0.08, 3.8, 'wood');
      // sofa, three seats, facing the TV
      const sx = 2.6, sy = 7.0;
      s += legs(sx, sy, 4.4, 1.8, 0.2, 0.12, 'woodDark');
      s += box(sx, sy, 0.2, 4.4, 1.8, 0.55, 'fabric');
      s += box(sx, sy, 0.2, 0.45, 1.8, 1.0, 'fabric');
      for (let i = 0; i < 3; i++) s += box(sx + 0.45 + i * 1.167, sy + 0.05, 0.75, 1.15, 1.3, 0.22, 'fabricLight');
      s += box(sx + 0.45, sy + 1.35, 0.75, 3.5, 0.45, 1.05, 'fabric');
      s += box(sx + 3.95, sy, 0.2, 0.45, 1.8, 1.0, 'fabric');
      return s;
    },
    devices: {
      // surround lighting: LED strips in the ceiling cove, along the skirting and behind the TV
      lamp: { light: true, weight: 1, glow: [3, 3, 6], draw() {
        const WALL = [[0, 0.62], [0.18, 0.34], [0.5, 0.12], [1, 0]], FLOOR = [[0, 0.5], [0.25, 0.2], [1, 0]];
        const defs = wash('hn-wl', P(0, 0, COVE), 1, 4.6, WALL) + wash('hn-wr', P(0, 0, COVE), -1, 4.6, WALL)
          + wash('hn-fl', P(0, 0, 0), 1, 2.6, FLOOR) + wash('hn-fr', P(0, 0, 0), -1, 2.6, FLOOR);
        const a = P(0.4, 0, COVE), b = P(0.4, 10, COVE), c = P(0.4, 0.4, COVE), d = P(10, 0.4, COVE);
        return {
          wash: `<defs>${defs}</defs>
            <polygon fill="url(#hn-wl)" points="${pts(P(0, 0, 0), P(0, 10, 0), P(0, 10, COVE), P(0, 0, COVE))}"/>
            <polygon fill="url(#hn-wr)" points="${pts(P(0, 0, 0), P(10, 0, 0), P(10, 0, COVE), P(0, 0, COVE))}"/>
            <polygon fill="url(#hn-fl)" points="${pts(P(0, 0), P(2.6, 0), P(2.6, 10), P(0, 10))}"/>
            <polygon fill="url(#hn-fr)" points="${pts(P(0, 0), P(10, 0), P(10, 2.6), P(0, 2.6))}"/>
            <polygon filter="url(#hn-soft)" fill="#ffc27a" opacity="0.55" points="${pts(P(2.8, 0, 1.6), P(6.6, 0, 1.6), P(6.6, 0, 4.1), P(2.8, 0, 4.1))}"/>
            ${strip(P(0.08, 0.2, 0.2), P(0.08, 10, 0.2))}${strip(P(0.2, 0.08, 0.2), P(7.4, 0.08, 0.2))}`,
          body: `${strip(a, b)}${strip(c, d)}${seg('transparent', 0.7, a, b, 'class="hit"')}${seg('transparent', 0.7, c, d, 'class="hit"')}`,
          at: P(7.2, 0.4, COVE - 0.55),
        };
      } },
      // pendant over the coffee table, about 1 m above it
      light: { light: true, weight: 0.5, glow: [4.7, 5.6, 4], draw() {
        const p = pendant(4.7, 5.6, H, 3.0), [fx, fy] = P(4.7, 5.6, 0);
        return { pool: `<ellipse cx="${n3(fx)}" cy="${n3(fy)}" rx="4.2" ry="2.3" fill="url(#hn-glow)"/>`, body: p.body, at: p.at };
      } },
      // the window's curtains, on a motor: on = open (folded back to the ends of the rod, where the room's own
      // drawing has them gathered), off = drawn across the window
      curtains: { opens: true, curtains: true, blocksSun: true, draw(ctx) { return ctx.house ? null : curtains('x', 1.75, 6.25, 4.8); } },
      // standing fan, 1.2 m tall with a 40 cm head
      fan: { draw() {
        const [bx, by] = P(8.8, 5.8, 0), [hx, hy] = P(8.8, 5.8, 2.4);
        const blades = [0, 120, 240].map((a) => `<ellipse cx="0" cy="-0.34" rx="0.17" ry="0.34" fill="#8d7d70" transform="rotate(${a})"/>`).join('');
        return {
          body: `<ellipse cx="${n3(bx)}" cy="${n3(by)}" rx="0.5" ry="0.26" fill="#2a201a"/>
            ${seg('#7a6a5c', 0.09, [bx, by], [hx, hy + 0.3])}
            <circle cx="${n3(hx)}" cy="${n3(hy)}" r="0.8" fill="#211a16" stroke="#6b5a4e" stroke-width="0.05"/>
            <g transform="translate(${n3(hx)} ${n3(hy)})"><g class="blades">${blades}</g></g>
            <circle cx="${n3(hx)}" cy="${n3(hy)}" r="0.11" fill="#b7a89a"/>`,
          at: [hx + 1.05, hy - 0.55], house: true,
        };
      } },
    },
  };

  // ------------------------------------------------------------------ the dining room (5 × 5 m)
  // table 1.8 × 0.9 m at 0.78 m, chairs with seats at 0.45 m, sideboard 1.7 m
  ROOMS.dining = {
    name: 'Dining room', floor: 0, at: [14, 10], w: 10, d: 10, floorMat: 'floor', gapsX: [[1.0, 3.0]], gapsY: [[1.0, 4.6]],
    shell(ctx) {
      let s = boards(10, 10);
      if (!ctx.house) {
        s += openingIn('x', 1.0, 3.0) + openingIn('y', 1.0, 4.6);
        // a picture over the sideboard
        s += onWallY('frame', 5.6, 8.0, 2.6, 4.2) + onWallY('#7c5b45', 5.75, 7.85, 2.75, 4.05) + onWallY('#c69a63', 6.2, 7.0, 3.0, 3.8);
        s += skirting(10, 10, [[1.0, 3.0]], [[1.0, 4.6]]);
      }
      s += rect('rug', 1.6, 2.6, 6.8, 5.8) + rect('rugIn', 1.8, 2.8, 6.4, 5.4, 0.02);
      return s;
    },
    furniture() {
      let s = '';
      s += legs(5.0, 0, 3.4, 1.0, 0.3, 0.1, 'woodDark') + box(5.0, 0, 0.3, 3.4, 1.0, 1.4, 'wood');
      for (const x of [6.13, 7.27]) s += seg('woodLine', 0.03, P(x, 1.0, 0.35), P(x, 1.0, 1.65));
      s += box(5.4, 0.3, 1.7, 0.35, 0.35, 0.7, 'vase') + box(7.2, 0.25, 1.7, 0.7, 0.5, 0.1, 'book2');
      s += plant(8.9, 0.3);
      const chair = (x, front) => {
        const y = front ? 6.3 : 3.3;
        let c = legs(x, y, 0.9, 0.8, 0.9, 0.08, 'chair') + box(x, y, 0.9, 0.9, 0.8, 0.12, 'seat');
        return front ? c + box(x, y + 0.7, 0.9, 0.9, 0.12, 1.15, 'chair') : box(x, y - 0.1, 0.9, 0.9, 0.12, 1.15, 'chair') + c;
      };
      for (const x of [3.3, 4.6, 5.9]) s += chair(x, false);
      s += legs(3.0, 4.2, 4.0, 2.0, 1.45, 0.14, 'woodDark') + box(3.0, 4.2, 1.45, 4.0, 2.0, 0.12, 'wood');
      s += box(4.6, 4.95, 1.57, 0.8, 0.5, 0.14, 'vase');
      for (const x of [3.3, 4.6, 5.9]) s += chair(x, true);
      return s;
    },
    devices: {
      dining_light: { light: true, weight: 1, glow: [5, 5.2, 4], draw() {
        const p = pendant(5.0, 5.2, H, 3.4, 1.0);
        return { pool: pool(5.0, 5.2, 4.4), body: p.body, at: p.at };
      } },
    },
  };

  // ------------------------------------------------------------------ the kitchen (6 × 5 m)
  // worktop at 0.9 m, 0.6 m deep; fridge 1.85 m; island 2.5 × 1 m with three stools
  ROOMS.kitchen = {
    name: 'Kitchen', floor: 0, at: [12, 0], w: 12, d: 10, floorMat: 'tile', gapsX: [[7.0, 8.8]],
    windows: [{ axis: 'y', a0: 8.2, a1: 10.8, z0: 2.7, z1: 4.5 }],
    shell(ctx) {
      let s = tiles(12, 10, 2, 'tileLine');
      if (!ctx.house) {
        s += onWallY('tileLight', 1.95, 11.85, 1.84, 3.4);                    // splashback
        s += windowIn('y', 8.2, 10.8, 2.7, 4.5);
        s += doorIn('x', 7.0, 8.8);
        s += skirting(12, 10, [[7.0, 8.8]], [[0, 12]]);
      }
      return s;
    },
    furniture(ctx) {
      let s = box(0.2, 0.2, 0, 1.6, 1.4, 3.7, 'steel');
      s += seg('metal', 0.03, P(0.2, 1.6, 2.5), P(1.8, 1.6, 2.5)) + seg('metal', 0.06, P(1.6, 1.6, 2.8), P(1.6, 1.6, 3.4)) + seg('metal', 0.06, P(1.6, 1.6, 1.4), P(1.6, 1.6, 2.2));
      s += box(2.0, 0, 0, 9.8, 1.3, 1.7, 'cabinet');
      for (let x = 3.2; x < 11.8; x += 1.22) s += seg('#00000033', 0.03, P(x, 1.3, 0.1), P(x, 1.3, 1.6));
      for (let x = 2.6; x < 11.8; x += 1.22) s += seg('steel', 0.05, P(x, 1.3, 1.45), P(x + 0.3, 1.3, 1.45));
      s += box(1.95, 0, 1.7, 9.9, 1.42, 0.14, 'counter');
      // hob: black glass, four rings
      s += rect('hobGlass', 5.2, 0.22, 1.8, 1.0, 1.845);
      for (const [x, y] of [[5.65, 0.47], [6.55, 0.47], [5.65, 0.97], [6.55, 0.97]]) { const [cx, cy] = P(x, y, 1.85); s += `<ellipse cx="${n3(cx)}" cy="${n3(cy)}" rx="0.3" ry="0.17" fill="none" stroke="#4a4a4a" stroke-width="0.03"/>`; }
      // sink and tap
      s += rect('steel', 8.6, 0.25, 1.8, 0.95, 1.845) + rect('metal', 8.75, 0.35, 1.5, 0.75, 1.85);
      s += box(9.45, 0.08, 1.84, 0.12, 0.12, 0.65, 'steel') + seg('steel', 0.08, P(9.5, 0.14, 2.45), P(9.5, 0.6, 2.45));
      if (!ctx.house) s += box(2.0, 0, 3.4, 2.9, 0.75, 1.5, 'cabinet') + seg('#00000033', 0.03, P(3.45, 0.75, 3.45), P(3.45, 0.75, 4.85));
      // island, with a fruit bowl, and three stools on our side
      s += box(3.6, 5.0, 0, 5.0, 2.0, 1.66, 'cabinet');
      s += box(3.5, 4.9, 1.66, 5.2, 2.2, 0.14, 'counter');
      s += box(4.0, 5.5, 1.8, 0.9, 0.9, 0.18, 'vase') + circle('#d9822b', P(4.35, 5.85, 2.06), 0.16) + circle('#c4b23a', P(4.6, 6.0, 2.04), 0.15);
      for (const x of [4.2, 5.75, 7.3]) s += legs(x, 7.5, 0.7, 0.7, 1.25, 0.07, 'metal') + box(x, 7.5, 1.25, 0.7, 0.7, 0.12, 'seat');
      return s;
    },
    devices: {
      kettle: { draw() {
        const steam = [0, 1, 2].map((k) => { const [x0, y0] = P(3.25 + k * 0.12, 0.55, 2.55); return `<path class="steam" style="--i:${k}" d="M ${n3(x0)} ${n3(y0)} q -0.2 -0.35 0 -0.7 t 0 -0.7"/>`; }).join('');
        const led = P(3.55, 0.95, 1.95);
        return {
          body: box(3.1, 0.4, 1.84, 0.55, 0.55, 0.62, 'steel') + box(3.2, 0.5, 2.46, 0.35, 0.35, 0.06, 'metal')
            + seg('metal', 0.07, P(3.65, 0.6, 2.35), P(3.85, 0.6, 2.1)) + `<circle class="led" cx="${n3(led[0])}" cy="${n3(led[1])}" r="0.05"/>` + steam,
          at: (() => { const [x, y] = P(3.4, 0.7, 2.6); return [x + 0.8, y - 0.9]; })(), house: true,
        };
      } },
      hood: { draw(ctx) {
        if (ctx.house) return null;
        const air = [0, 1, 2].map((k) => { const a = P(6.0, 0.25, 4.15 + k * 0.35); return `<path class="air" style="--i:${k}" d="M ${n3(a[0] - 0.25)} ${n3(a[1])} q 0.25 -0.15 0.5 0"/>`; }).join('');
        const [lx, ly] = P(6.1, 0.72, 1.86);
        return {
          wash: `<ellipse class="hob-light" cx="${n3(lx)}" cy="${n3(ly)}" rx="1.1" ry="0.45" fill="url(#hn-halo)"/>`,
          body: box(5.6, 0, 4.05, 0.8, 0.55, H - 4.05, 'steel') + box(5.0, 0, 3.7, 2.2, 1.15, 0.35, 'steel') + air,
          at: (() => { const [x, y] = P(7.2, 1.15, 4.05); return [x + 0.5, y - 0.2]; })(),
        };
      } },
      kitchen_light: { light: true, weight: 1, glow: [6.1, 6, 4.5], draw() {
        const ps = [4.6, 6.1, 7.6].map((x) => pendant(x, 6.0, H, 3.7, 0.45));
        return { pool: pool(6.1, 6.0, 5), body: ps.map((p) => p.body).join(''), at: ps[2].at };
      } },
    },
  };

  // ------------------------------------------------------------------ the garage (6 × 5 m)
  // up-and-over door 2.4 × 2.1 m in the far left wall. On the far right wall the armoury: a dark slat panel
  // with the owner's kit; in the middle the Batmobile. Both are pictures of 3D models rendered in Blender from
  // this drawing's own isometric camera (tools/render-garage.sh, which also writes where they go, here).
  // If the pictures are missing, the drawn shelving and car stand in (scene.js / house.js: .pic.failed).
  const GARAGE_ART = {"wall":[0.249, -5.05, 9.75, 9.75], "car":[-6.057, -1.3, 13.659, 11.929]};   // written by tools/render-garage.sh
  const pic = (file, [x, y, w, h], fallback) => `<g class="pic"><image href="img/${file}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none"/></g><g class="pic-fallback">${fallback}</g>`;
  ROOMS.garage = {
    name: 'Garage', floor: 0, at: [0, 0], w: 12, d: 10, floorMat: 'concrete',
    shell(ctx) {
      let s = tiles(12, 10, 4, 'concreteLine');
      if (!ctx.house) {
        s += onWallX('frame', 2.45, 7.55, 0, 4.4) + `<polygon class="sky" points="${pts(P(0, 2.6, 0), P(0, 7.4, 0), P(0, 7.4, 4.25), P(0, 2.6, 4.25))}"/>`;
        s += onWallX('#3a3a36', 2.6, 7.4, 0, 0.9);                              // the drive, seen through the door
        s += seg('metal', 0.06, P(0.1, 2.6, 4.3), P(5.0, 2.6, 4.3)) + seg('metal', 0.06, P(0.1, 7.4, 4.3), P(5.0, 7.4, 4.3));   // tracks
        s += skirting(12, 10, [[2.45, 7.55]], []);
      }
      s += rect('#b48a2a55', 1.0, 3.0, 0.12, 4.4) + rect('#b48a2a55', 1.0, 2.95, 9.6, 0.1);   // painted parking lines
      return s;
    },
    furniture(ctx = {}) {
      let s = '';
      // shelving on the far right wall, with crates (stands in for the armoury picture)
      s += box(6.4, 0, 0, 0.1, 1.0, 3.8, 'shelf');
      seed(11);
      for (const z of [0.3, 1.3, 2.3, 3.3]) {
        s += box(6.4, 0, z, 5.2, 1.0, 0.08, 'shelf');
        for (let x = 6.6; x < 11.2;) {
          const w = 0.8 + rnd() * 0.6;
          if (x + w > 11.4) break;
          if (rnd() > 0.25 && z < 3.3) s += box(x, 0.12, z + 0.08, w, 0.75, 0.5 + rnd() * 0.35, 'crate' + Math.floor(rnd() * 3));
          x += w + 0.15;
        }
      }
      s += box(11.5, 0, 0, 0.1, 1.0, 3.8, 'shelf');
      // the armoury is taller than the cut-open walls of the floor plans: there, just the car
      const wall = ctx.house ? '' : pic('garage-wall.webp', GARAGE_ART.wall, s);
      s = '';
      // the car (stand-in): far tyres, body, cabin, near tyres
      s += box(2.6, 3.4, 0, 1.3, 0.4, 1.05, 'tyre') + box(8.0, 3.4, 0, 1.3, 0.4, 1.05, 'tyre');
      s += box(1.4, 3.5, 0.45, 9.0, 3.4, 1.35, 'car');
      s += box(3.5, 3.8, 1.8, 4.6, 2.8, 1.05, { top: 'carDark', left: 'carGlass', right: 'carGlass' });
      s += seg('carDark', 0.03, P(5.8, 6.6, 1.85), P(5.8, 6.6, 2.8)) + seg('carDark', 0.03, P(5.8, 6.9, 0.55), P(5.8, 6.9, 1.75));
      s += poly('#c4392d', P(10.4, 3.8, 1.35), P(10.4, 4.5, 1.35), P(10.4, 4.5, 1.6), P(10.4, 3.8, 1.6)) + poly('#c4392d', P(10.4, 5.9, 1.35), P(10.4, 6.6, 1.35), P(10.4, 6.6, 1.6), P(10.4, 5.9, 1.6));
      s += box(2.6, 6.7, 0, 1.3, 0.4, 1.05, 'tyre') + box(8.0, 6.7, 0, 1.3, 0.4, 1.05, 'tyre');
      return wall + pic('garage-car.webp', GARAGE_ART.car, s);
    },
    devices: {
      // on = open: the panel swings up under the ceiling and you see out to the drive
      garage_door: { draw(ctx) {
        if (ctx.house) return null;
        let closed = onWallX('door', 2.6, 7.4, 0, 4.25, 0.02);
        for (let z = 0.53; z < 4.2; z += 0.53) closed += seg('doorPanel', 0.04, P(0.03, 2.6, z), P(0.03, 7.4, z));
        const open = poly('door', P(0.05, 2.6, 4.35), P(4.6, 2.6, 4.35), P(4.6, 7.4, 4.35), P(0.05, 7.4, 4.35));
        return { body: `<g class="when-off">${closed}</g><g class="when-on">${open}</g>`, at: (() => { const [x, y] = P(0, 7.4, 4.25); return [x - 0.2, y - 0.7]; })() };
      } },
      garage_light: { light: true, weight: 0.8, glow: [6, 5.2, 5], draw(ctx) {
        if (ctx.house) return null;
        const a = P(2.5, 5.2, H - 0.25), b = P(9.5, 5.2, H - 0.25);
        return { pool: pool(6, 5.2, 5.5), body: strip(a, b) + seg('transparent', 0.6, a, b, 'class="hit"'), at: [b[0] + 0.5, b[1] - 0.3] };
      } },
    },
  };

  // ------------------------------------------------------------------ the hall and the stairs (2 × 5 m)
  // After the owner's reference photo: a straight flight of 14 steps along the left-hand wall, 1 m wide, rising
  // away from the front door, with lit treads and a glass balustrade with a brass rail. Under it, an upholstered
  // reading nook: a rounded opening with a rolled cushion edge, a channelled seat, cushions and framed prints, lit
  // by an LED strip hidden along its top that washes the back wall. Treads 25 cm, risers 19 cm, the nook 40 cm deep.
  // (Seen from above, a deeper nook would show only its floor.)
  const STEPS = 14, TREAD = 0.5, RISE = H / STEPS, SW = 2.0, S_BOT = 9.0, S_TOP = S_BOT - STEPS * TREAD;
  const stairZ = (y) => (S_BOT - y) / TREAD * RISE;             // under the nosings, along the flight
  const ND = 0.8, NX = SW - ND;
  const nookTop = (y) => stairZ(y) - 0.6;
  const NOOK = rounded([[2.6, 0.45], [2.6, nookTop(2.6)], [S_BOT - 1.05 / RISE * TREAD, 0.45]], [0.4, 1.3, 0.75]);   // [y, z] on the side of the flight
  const nookFront = () => NOOK.map(([u, v]) => P(SW, u, v));
  const local = (ps) => ps.map((p) => p.map(n3).join(',')).join(' ');
  const NOOK_LAMPS = [[3.05, 2.85], [4.45, 2.4]];                   // [u, v]: over the big print, and over the cushions
  // a cushion standing on the seat, in the plane just in front of the nook's back wall (u along the flight, v up)
  function cushion(u, w, h, m, tilt, extra = '') {
    return `<g transform="rotate(${tilt} ${n3(u)} 0.85)"><rect x="${n3(u - w / 2)}" y="0.85" width="${n3(w)}" height="${n3(h)}" rx="0.17" style="fill:var(--m-${m}-r)"/>`
      + `<rect x="${n3(u - w / 2 + 0.06)}" y="${n3(0.85 + h - 0.16)}" width="${n3(w - 0.12)}" height="0.1" rx="0.05" style="fill:var(--m-${m})" opacity="0.6"/>${extra}</g>`;
  }
  ROOMS.hall = {
    name: 'Hall & stairs', phrase: 'the hall', floor: 0, at: [10, 10], w: 4, d: 10, floorMat: 'floor', gapsX: [[0.2, 1.8]],
    shell(ctx) {
      let s = boards(4, 10);
      if (!ctx.house) {
        s += onWallX('blush', 0, 10, 0, H) + onWallY('blush', 0, 4, 0, H);
        s += openingIn('x', 0.2, 1.8);
        // a botanical print in a thin gold frame over the plant at the end of the hall
        s += onWallY('gold', 2.3, 3.7, 2.2, 4.6) + onWallY('print', 2.38, 3.62, 2.28, 4.52);
        s += `<g transform="${onPlaneY(0.01)}">${seg('pinkPillow-r', 0.025, [3.0, 2.75], [3.0, 3.95])}${[[2.85, 3.0, -35], [3.15, 3.2, 35], [2.8, 3.4, -30], [3.2, 3.6, 30], [2.92, 3.78, -20], [3.08, 3.95, 15]]
          .map(([u, v, a]) => `<ellipse cx="${u}" cy="${v}" rx="0.17" ry="0.07" transform="rotate(${a} ${u} ${v})" style="fill:var(--m-pinkPillow-r)"/>`).join('')}
          <rect x="2.62" y="4.12" width="0.76" height="0.05" style="fill:var(--m-seam-r)"/><rect x="2.75" y="4.22" width="0.5" height="0.04" style="fill:var(--m-seam-r)"/></g>`;
        s += skirting(4, 10, [[0.2, 1.8]], []);
      }
      // a deep cream rug down the hall
      s += rect('shag', 2.3, 1.1, 1.5, 8.2, 0.02);
      seed(23);
      for (let k = 0; k < 34; k++) s += circle('shagFleck', P(2.4 + rnd() * 1.3, 1.25 + rnd() * 7.9, 0.025), n3(0.02 + rnd() * 0.025), 'opacity="0.7"');
      return s;
    },
    furniture(ctx) {
      const k = ctx.house ? 'h' : 's';
      let s = plant(3.05, 0.25);
      // the flight, top step first: tread, riser, the shadow line under the nosing
      for (let i = STEPS - 1; i >= 0; i--) {
        const y0 = S_BOT - (i + 1) * TREAD, y1 = S_BOT - i * TREAD, z = (i + 1) * RISE;
        s += rect('tread', 0, y0, SW, TREAD, z);
        s += poly('riser-l', P(0, y1, z - RISE), P(SW, y1, z - RISE), P(SW, y1, z), P(0, y1, z));
        s += seg('tread-l', 0.07, P(0, y1, z - 0.02), P(SW, y1, z - 0.02));
      }
      s += '<g class="slot" data-slot="steps"></g>';
      // the side of the flight: oak boards, with a white band along the steps
      const side = [P(SW, S_BOT, 0)];
      for (let i = 0; i < STEPS; i++) side.push(P(SW, S_BOT - i * TREAD, (i + 1) * RISE), P(SW, S_BOT - (i + 1) * TREAD, (i + 1) * RISE));
      side.push(P(SW, S_TOP, 0));
      s += `<defs><clipPath id="hn-side-${k}"><polygon points="${pts(...side)}"/></clipPath><clipPath id="hn-nook-${k}"><polygon points="${pts(...nookFront())}"/></clipPath></defs>`;
      s += `<polygon style="fill:var(--m-oak-r)" points="${pts(...side)}"/><g clip-path="url(#hn-side-${k})">`;
      for (let y = S_TOP + 0.3; y < S_BOT; y += 0.3) s += seg('oakLine-r', 0.025, P(SW, y, 0), P(SW, y, H));
      s += `<polyline fill="none" style="stroke:var(--m-trim-r)" stroke-width="0.3" points="${pts(...side.slice(1, -1))}"/></g>`;
      // the nook: the lining shows where the back wall doesn't, its channels run from the rolled edge inwards
      const F = nookFront(), B = NOOK.map(([u, v]) => P(NX, u, v));
      s += `<polygon style="fill:var(--m-lining-l)" points="${pts(...F)}"/><g clip-path="url(#hn-nook-${k})">`;
      for (const [u, v] of along(NOOK, 0.26)) s += seg('seam', 0.03, P(SW, u, v), P(NX, u, v));
      s += `<polygon style="fill:var(--m-nookWall-r)" points="${pts(...B)}"/>`;
      // two framed prints on the back wall
      s += `<g transform="${onPlaneX(NX)}">
        <rect x="2.78" y="1.62" width="0.56" height="0.76" style="fill:var(--m-gold-r)"/><rect x="2.83" y="1.67" width="0.46" height="0.66" style="fill:var(--m-print-r)"/>
        ${[[3.0, 2.08, 0.1], [3.12, 2.12, 0.08], [3.06, 1.98, 0.07]].map(([u, v, r]) => `<circle cx="${u}" cy="${v}" r="${r}" style="fill:var(--m-peachPillow-r)"/>`).join('')}
        <line x1="3.06" y1="1.76" x2="3.06" y2="1.96" style="stroke:var(--m-leaf1)" stroke-width="0.02"/><rect x="2.9" y="2.22" width="0.32" height="0.035" style="fill:var(--m-seam-r)"/>
        <rect x="3.45" y="1.58" width="0.4" height="0.5" style="fill:var(--m-gold-r)"/><rect x="3.49" y="1.62" width="0.32" height="0.42" style="fill:var(--m-print-r)"/>
        <rect x="3.55" y="1.9" width="0.2" height="0.03" style="fill:var(--m-seam-r)"/><rect x="3.53" y="1.82" width="0.24" height="0.03" style="fill:var(--m-seam-r)"/><rect x="3.56" y="1.74" width="0.18" height="0.03" style="fill:var(--m-seam-r)"/>
      </g>`;
      s += '<g class="slot" data-slot="nook"></g>';
      // two brass reading lights on the back wall, over the seat: a wall plate, an arm, a shade that points down
      for (const [u, v] of NOOK_LAMPS) {
        const [wx, wy] = P(NX, u, v), [sx, sy] = P(NX + 0.34, u, v + 0.02);
        s += `<g transform="${onPlaneX(NX + 0.005)}"><rect x="${n3(u - 0.08)}" y="${n3(v - 0.12)}" width="0.16" height="0.24" rx="0.03" style="fill:var(--m-brass-r)"/></g>`;
        s += seg('brass', 0.05, [wx, wy], [sx, sy - 0.08]);
        s += `<path d="M ${n3(sx - 0.08)} ${n3(sy - 0.12)} L ${n3(sx + 0.08)} ${n3(sy - 0.12)} L ${n3(sx + 0.17)} ${n3(sy + 0.14)} L ${n3(sx - 0.17)} ${n3(sy + 0.14)} Z" style="fill:var(--m-brass)"/>`;
      }
      // the seat: one long channelled cushion
      s += box(NX, 2.75, 0.45, ND, 4.4, 0.4, 'cushion');
      for (let y = 3.1; y < 7.1; y += 0.34) s += seg('seam', 0.025, P(NX, y, 0.852), P(SW, y, 0.852)) + seg('seam-r', 0.025, P(SW, y, 0.5), P(SW, y, 0.82));
      // cushions: a flower, blush, cream bouclé, a peach check
      const petals = Array.from({ length: 6 }, (_, j) => { const a = j * Math.PI / 3; return `<circle cx="${n3(3.14 + 0.19 * Math.cos(a))}" cy="${n3(1.22 + 0.19 * Math.sin(a))}" r="0.16" style="fill:var(--m-creamPillow-r);stroke:var(--m-seam-r)" stroke-width="0.015"/>`; }).join('');
      let check = '';
      for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if ((a + b) % 2) check += `<rect x="${n3(4.97 + a * 0.13)}" y="${n3(0.98 + b * 0.13)}" width="0.13" height="0.13" style="fill:var(--m-pinkPillow-r)" opacity="0.7"/>`;
      let boucle = ''; seed(5);
      for (let j = 0; j < 14; j++) boucle += `<circle cx="${n3(4.3 + rnd() * 0.5)}" cy="${n3(0.98 + rnd() * 0.48)}" r="0.025" style="fill:var(--m-creamPillow)"/>`;
      s += `<g transform="${onPlaneX(NX + 0.22)}">
        ${cushion(3.85, 0.74, 0.7, 'pinkPillow', 4)}${cushion(4.55, 0.7, 0.64, 'creamPillow', -3, boucle)}${cushion(5.23, 0.66, 0.6, 'peachPillow', 5, check)}
        ${petals}<circle cx="3.14" cy="1.22" r="0.1" style="fill:var(--m-peachPillow-r)"/>
      </g>`;
      s += '<g class="slot" data-slot="nookOver"></g></g>';
      // the rolled edge round the opening
      s += `<polygon fill="none" style="stroke:var(--m-seam)" stroke-width="0.44" stroke-linejoin="round" points="${pts(...F)}"/>`;
      for (const [u, v] of along(NOOK, 0.33)) {
        const [cx, cy] = P(SW, u, v);
        s += `<circle cx="${n3(cx)}" cy="${n3(cy)}" r="0.2" style="fill:var(--m-lining);stroke:var(--m-seam)" stroke-width="0.025"/><circle cx="${n3(cx - 0.05)}" cy="${n3(cy - 0.07)}" r="0.075" style="fill:var(--m-trim)" opacity="0.55"/>`;
      }
      // glass balustrade on the open side, a brass rail, a brass post at the foot
      const gz = (y) => stairZ(y) + RISE + 0.05, GH = 1.9;
      const yRail = S_BOT - (H - RISE - 0.05 - GH) / RISE * TREAD, yGlass = S_BOT - (H - RISE - 0.05) / RISE * TREAD, gx = SW + 0.05;
      s += `<polygon class="glass" points="${pts(P(gx, S_BOT, gz(S_BOT)), P(gx, S_BOT, gz(S_BOT) + GH), P(gx, yRail, H), P(gx, yGlass, H))}"/>`;
      for (let y = S_BOT - 1.75; y > yGlass; y -= 1.75) s += `<line class="glass-edge" x1="${n3(P(gx, y, gz(y))[0])}" y1="${n3(P(gx, y, gz(y))[1])}" x2="${n3(P(gx, y, Math.min(H, gz(y) + GH))[0])}" y2="${n3(P(gx, y, Math.min(H, gz(y) + GH))[1])}"/>`;
      s += box(gx - 0.07, S_BOT - 0.07, 0, 0.14, 0.14, gz(S_BOT) + GH + 0.1, 'brass');
      s += seg('brass', 0.12, P(gx, S_BOT, gz(S_BOT) + GH), P(gx, yRail, H)) + seg('#ffe7b5', 0.03, P(gx, S_BOT, gz(S_BOT) + GH + 0.04), P(gx, yRail, H + 0.04), 'opacity="0.45"');
      return s;
    },
    devices: {
      // an LED under every nosing: the riser beneath it glows, and the tread below
      stair_lights: { light: true, weight: 0.6, glow: [1.0, 5.5, 3.6], draw(ctx) {
        if (ctx.house) return null;
        let glow = '', leds = '';
        for (let i = 0; i < STEPS; i++) {
          const y1 = S_BOT - i * TREAD, z = (i + 1) * RISE;
          glow += `<g class="cascade" style="--i:${i}"><rect transform="${onPlaneY(y1 + 0.005)}" x="0.04" y="${n3(z - RISE)}" width="${SW - 0.08}" height="${n3(RISE - 0.03)}" fill="url(#hn-up)"/>`
            + (i > 0 ? `<rect transform="${onPlaneZ((i) * RISE + 0.005)}" x="0.04" y="${n3(y1)}" width="${SW - 0.08}" height="${TREAD}" fill="url(#hn-down)"/>` : '') + '</g>';
          const a = P(0.12, y1 + 0.02, z - 0.06), b = P(SW - 0.12, y1 + 0.02, z - 0.06);
          leds += seg('#6b5a4e', 0.035, a, b, 'class="strip-core"') + seg('#ffe2b0', 0.035, a, b, `class="strip-lit" pathLength="1" style="--i:${i}"`);
        }
        const hit = `<polygon class="hit" fill="transparent" points="${pts(P(0, S_BOT, RISE), P(SW, S_BOT, RISE), P(SW, S_TOP, H), P(0, S_TOP, H))}"/>`;
        const [ax, ay] = P(SW + 0.05, 7.4, stairZ(7.4) + 2.6);
        return { slots: { steps: glow }, pool: pool(2.9, 8.4, 2.4), body: hit + leds, at: [ax + 0.3, ay] };
      } },
      // the strip is out of sight along the top of the nook; its light falls down the back wall and onto the seat
      nook_light: { light: true, weight: 0.5, glow: [2.6, 4.8, 2.6], draw(ctx) {
        if (ctx.house) return null;
        const k = RISE / TREAD, u0 = 4.4, v0 = nookTop(u0) - 1.3, nl = Math.hypot(k, 1), du = -k / nl * 2.6, dv = -1 / nl * 2.6;
        const grad = (id, a0, a1) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n3(u0)}" y1="${n3(v0)}" x2="${n3(u0 + du)}" y2="${n3(v0 + dv)}"><stop offset="0" stop-color="#ffd9a0" stop-opacity="${a0}"/><stop offset="0.45" stop-color="#ffb862" stop-opacity="${a1}"/><stop offset="1" stop-color="#ffb862" stop-opacity="0"/></linearGradient>`;
        const F = nookFront();
        return {
          slots: {
            nook: `<defs>${grad('hn-nookwash', 0.95, 0.4)}${grad('hn-nookover', 0.5, 0.18)}</defs><polygon transform="${onPlaneX(NX + 0.01)}" points="${local(NOOK)}" fill="url(#hn-nookwash)"/>`,
            nookOver: `<polygon transform="${onPlaneX(NX + 0.3)}" points="${local(NOOK)}" fill="url(#hn-nookover)"/>`,
          },
          pool: pool(2.8, 4.9, 2.2),
          body: `<polygon class="hit" fill="transparent" points="${pts(...F)}"/>`,
          at: (() => { const [x, y] = P(SW, 4.2, nookTop(4.2)); return [x + 0.2, y - 0.75]; })(),
        };
      } },
      // the two reading lights: each bulb lights, a cone of warm light pours down onto the seat and pools on the
      // cushion, the wall round the lamp glows; motes drift slowly in the beams while they're on
      nook_lamps: { light: true, weight: 0.35, glow: [1.6, 3.8, 1.8], draw(ctx) {
        if (ctx.house) return null;
        const RX = C * Math.SQRT2, RY = Math.SQRT1_2;
        let wall = '', beams = '', bulbs = '';
        NOOK_LAMPS.forEach(([u, v], i) => {
          const [sx, sy] = P(NX + 0.34, u, v + 0.02), my = sy + 0.14;
          const [px, py] = P(NX + 0.42, u, 0.87), r = 0.46;
          wall += `<g transform="${onPlaneX(NX + 0.01)}"><ellipse cx="${n3(u)}" cy="${n3(v - 0.15)}" rx="0.75" ry="0.6" fill="url(#hn-readwall)"/></g>`;
          let motes = '';
          for (let k = 0; k < 3; k++) motes += `<circle class="mote" style="--k:${k}" cx="${n3(sx + (k - 1) * 0.12)}" cy="${n3(py - 0.25 - k * 0.35)}" r="0.025"/>`;
          beams += `<g style="--i:${i}"><polygon class="pour" points="${pts([sx - 0.16, my], [sx + 0.16, my], [px + r * RX, py], [px - r * RX, py])}" fill="url(#hn-readbeam)"/>`
            + `<ellipse class="puddle" cx="${n3(px)}" cy="${n3(py)}" rx="${n3(r * RX)}" ry="${n3(r * RY)}" fill="url(#hn-readpool)"/>${motes}</g>`;
          bulbs += `<circle class="halo" cx="${n3(sx)}" cy="${n3(my)}" r="0.55" fill="url(#hn-halo)"/><ellipse class="bulb" cx="${n3(sx)}" cy="${n3(my)}" rx="0.16" ry="0.05"/>`;
        });
        const defs = `<defs><radialGradient id="hn-readwall"><stop offset="0" stop-color="#ffd9a0" stop-opacity="0.7"/><stop offset="1" stop-color="#ffb862" stop-opacity="0"/></radialGradient>
          <linearGradient id="hn-readbeam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe2b0" stop-opacity="0.6"/><stop offset="1" stop-color="#ffb862" stop-opacity="0.08"/></linearGradient>
          <radialGradient id="hn-readpool"><stop offset="0" stop-color="#ffe2b0" stop-opacity="0.85"/><stop offset="1" stop-color="#ffb862" stop-opacity="0"/></radialGradient></defs>`;
        const [hx, hy] = P(NX + 0.34, NOOK_LAMPS[0][0], NOOK_LAMPS[0][1]), [kx, ky] = P(NX + 0.34, NOOK_LAMPS[1][0], NOOK_LAMPS[1][1]);
        return {
          slots: { nook: defs + wall, nookOver: beams },
          pool: pool(2.7, 3.8, 1.4),
          body: bulbs + `<polygon class="hit" fill="transparent" points="${pts([hx - 0.35, hy - 0.4], [kx + 0.35, ky - 0.4], [kx + 0.35, ky + 0.5], [hx - 0.35, hy + 0.5])}"/>`,
          at: (() => { const [x, y] = P(SW, 6.3, 1.3); return [x + 0.45, y + 0.1]; })(),   // the low end of the nook, clear of the strip's
        };
      } },
    },
  };

  // ------------------------------------------------------------------ first floor
  ROOMS.bed1 = {
    name: 'Bedroom 1', floor: 1, at: [0, 0], w: 12, d: 10, floorMat: 'floor',
    windows: [{ axis: 'y', a0: 9.3, a1: 11.5, z0: 1.9, z1: 3.9 }],
    shell(ctx) {
      let s = boards(12, 10);
      if (!ctx.house) s += windowIn('y', 9.3, 11.5, 1.9, 3.9) + skirting(12, 10);
      s += rect('rug', 3.4, 3.6, 5.2, 3.8) + rect('rugIn', 3.6, 3.8, 4.8, 3.4, 0.02);
      return s;
    },
    furniture() {
      let s = box(0, 1.5, 0, 1.3, 6, 4.4, 'wood');
      for (const y of [3.0, 4.5, 6.0]) s += seg('woodLine', 0.03, P(1.3, y, 0.1), P(1.3, y, 4.3)) + seg('handle', 0.06, P(1.3, y - 0.18, 2.0), P(1.3, y - 0.18, 2.4)) + seg('handle', 0.06, P(1.3, y + 0.18, 2.0), P(1.3, y + 0.18, 2.4));
      s += box(3.0, 0.2, 0, 1.1, 1.0, 1.1, 'wood');
      s += bed(4.3, 3.4, 4.2, 'bedding', 'fabric') + box(4.3, 3.6, 1.28, 3.4, 0.8, 0.05, 'throw');
      s += box(4.6, 5.0, 0, 2.8, 0.9, 0.9, 'fabricLight');
      s += box(7.9, 0.2, 0, 1.1, 1.0, 1.1, 'wood');
      return s;
    },
    devices: {
      bed1_light: { light: true, weight: 0.8, glow: [6, 1.6, 4], draw() {
        const at = P(8.45, 0.7, 2.2);
        return { pool: pool(3.55, 1.6, 2.4) + pool(8.45, 1.6, 2.4), body: tableLamp(3.55, 0.7, 1.1) + tableLamp(8.45, 0.7, 1.1), at: [at[0] + 0.8, at[1] - 0.2] };
      } },
      bed1_ac: { draw(ctx) { return ctx.house ? null : aircon(8.8, 11.6); } },
    },
  };
  // Bedroom 2 is under the roof: a knee wall 0.6 m high on the left, the roof rising at 62° to full height
  // 1.1 m into the room, a roof window over the bed, which lies with its head against the knee wall.
  const ATTIC = { knee: 1.2, run: 2.2 }, roofZ = (x) => ATTIC.knee + (H - ATTIC.knee) * Math.min(1, x / ATTIC.run);
  ROOMS.bed2 = {
    name: 'Bedroom 2', floor: 1, at: [12, 0], w: 12, d: 10, floorMat: 'floor', attic: ATTIC,
    model3d: {
      title: 'Bedroom under the roof - baking', author: 'RaynaudL',
      src: 'https://sketchfab.com/models/c8fa5b3416fc4419a93a3ffd0d533246/embed?autostart=1&ui_theme=dark',
      url: 'https://sketchfab.com/3d-models/bedroom-under-the-roof-baking-c8fa5b3416fc4419a93a3ffd0d533246',
      authorUrl: 'https://sketchfab.com/fts_ltx',
    },
    shell(ctx) {
      let s = boards(12, 10);
      if (!ctx.house) {
        // the roof window, on the slope over the bed
        const on = (x, y) => P(x, y, roofZ(x) - 0.02), x0 = 0.45, x1 = 1.95, y0 = 3.4, y1 = 6.0;
        s += `<polygon style="fill:var(--m-frame)" points="${pts(on(x0, y0), on(x1, y0), on(x1, y1), on(x0, y1))}"/>`;
        s += `<polygon class="sky" points="${pts(on(x0 + 0.18, y0 + 0.16), on(x1 - 0.18, y0 + 0.16), on(x1 - 0.18, y1 - 0.16), on(x0 + 0.18, y1 - 0.16))}"/>`;
        s += seg('frame', 0.08, on(x0 + 0.15, (y0 + y1) / 2), on(x1 - 0.15, (y0 + y1) / 2));
        s += seg('metal', 0.06, on(x0 + 0.05, (y0 + y1) / 2 - 0.3), on(x0 + 0.05, (y0 + y1) / 2 + 0.3));     // the handle at its foot
        s += onWallY('frame', 4.3, 5.9, 2.3, 4.3) + onWallY('#3f5b57', 4.45, 5.75, 2.45, 4.15) + onWallY('#d9a441', 4.8, 5.4, 2.9, 3.5);   // a poster
        s += skirting(12, 10);
      }
      s += rect('rug', 3.4, 2.6, 4.6, 4.6) + rect('rugIn', 3.6, 2.8, 4.2, 4.2, 0.02);
      return s;
    },
    furniture(ctx) {
      // a low double bed, 1.5 × 2.1 m, head to the knee wall
      const by = 3.1, bw = 3.0, bl = 4.2;
      let s = box(0.05, by - 0.1, 0, 0.25, bw + 0.2, 1.15, 'fabric');
      s += box(0.3, by, 0, bl, bw, 0.5, 'woodDark') + box(0.35, by + 0.05, 0.5, bl - 0.1, bw - 0.1, 0.4, 'bedding');
      s += box(0.5, by + 0.2, 0.9, 0.7, 1.2, 0.25, 'pillow') + box(0.5, by + 1.6, 0.9, 0.7, 1.2, 0.25, 'pillow');
      s += box(1.5, by, 0.7, bl - 1.2, bw, 0.28, 'fabricLight') + box(3.6, by, 0.98, 0.7, bw, 0.08, 'bedding');
      // a side table with a jar candle, and a low shelf along the knee wall
      s += box(0.35, 1.5, 0, 1.0, 1.0, 0.9, 'wood') + box(0.65, 1.8, 0.9, 0.3, 0.3, 0.3, 'vase');
      s += box(0.05, 7.0, 0, 0.9, 2.6, 0.7, 'wood');
      seed(23);
      let y = 7.1;
      while (y < 9.4) { const bw2 = 0.1 + rnd() * 0.1; s += box(0.25, y, 0.7, 0.55, bw2, 0.3 + rnd() * 0.2, 'book' + Math.floor(rnd() * BOOKS.length)); y += bw2 + 0.02; }
      if (!ctx.house) s += plant(1.2, 0.3);
      // the desk under the poster's neighbour, a chair, the tall bookcase
      s += legs(6.0, 0, 3.6, 1.4, 1.45, 0.1, 'metal') + box(6.0, 0, 1.45, 3.6, 1.4, 0.1, 'wood');
      s += rect('laptop', 6.7, 0.5, 1.2, 0.8, 1.56) + poly('screen', P(6.7, 0.5, 1.56), P(7.9, 0.5, 1.56), P(7.9, 0.45, 2.3), P(6.7, 0.45, 2.3));
      s += box(10.2, 0, 0, 1.6, 0.9, 3.4, 'wood');
      seed(19);
      for (const z of [0.15, 1.25, 2.35]) {
        let x = 10.3;
        while (x < 11.55) { const bw2 = 0.1 + rnd() * 0.1; if (x + bw2 > 11.7) break; s += box(x, 0.1, z, bw2, 0.6, 0.5 + rnd() * 0.3, 'book' + Math.floor(rnd() * BOOKS.length)); x += bw2; }
        s += box(10.2, 0, z + 0.9, 1.6, 0.9, 0.06, 'wood');
      }
      s += legs(7.2, 1.9, 1.0, 0.9, 0.9, 0.07, 'metal') + box(7.2, 1.9, 0.9, 1.0, 0.9, 0.12, 'seat') + box(7.2, 2.7, 0.9, 1.0, 0.12, 1.1, 'seat');
      return s;
    },
    devices: {
      bed2_lamp: { light: true, weight: 0.4, glow: [8.6, 0.9, 2.5], draw() {
        const base = P(9.1, 0.4, 1.55), elbow = P(9.1, 0.4, 2.6), [hx, hy] = P(8.6, 0.8, 2.45);
        return {
          pool: pool(8.4, 1.0, 1.8),
          body: `<ellipse cx="${n3(base[0])}" cy="${n3(base[1])}" rx="0.25" ry="0.12" fill="#2b2522"/>` + seg('#5d5148', 0.05, base, elbow) + seg('#5d5148', 0.05, elbow, [hx, hy - 0.1])
            + `<circle class="halo" cx="${n3(hx)}" cy="${n3(hy + 0.2)}" r="0.9" fill="url(#hn-halo)"/>`
            + `<path class="shade" d="M ${n3(hx - 0.28)} ${n3(hy + 0.12)} L ${n3(hx - 0.12)} ${n3(hy - 0.18)} L ${n3(hx + 0.12)} ${n3(hy - 0.18)} L ${n3(hx + 0.28)} ${n3(hy + 0.12)} Z"/>`
            + `<ellipse class="bulb" cx="${n3(hx)}" cy="${n3(hy + 0.12)}" rx="0.28" ry="0.08"/>`,
          at: [hx + 0.75, hy - 0.4],
        };
      } },
      bed2_light: { light: true, weight: 1, glow: [6, 5, 4.5], draw() { const p = pendant(6, 5.2, H, H - 0.55, 0.6); return { pool: pool(6, 5.2, 5.5), body: p.body, at: p.at }; } },
    },
  };
  ROOMS.bed3 = {
    name: 'Bedroom 3', floor: 1, at: [0, 10], w: 10, d: 10, floorMat: 'floor',
    sun: { y0: 3.2, y1: 6.0, z0: 1.8, z1: 4.3 }, windows: [{ axis: 'x', a0: 3.2, a1: 6.0, z0: 1.8, z1: 4.3, sun: true }],
    shell(ctx) {
      let s = boards(10, 10);
      if (!ctx.house) s += windowIn('x', 3.2, 6.0, 1.8, 4.3) + skirting(10, 10);
      s += rect('rug', 2.6, 4.6, 5.0, 3.2) + rect('rugIn', 2.8, 4.8, 4.6, 2.8, 0.02);
      return s;
    },
    furniture() {
      let s = plant(0.3, 0.3);
      s += bed(3.4, 3.2, 4.0, 'bedding', 'fabricLight') + box(3.4, 3.3, 1.28, 3.2, 0.7, 0.05, 'fabric');
      s += box(7.0, 0.2, 0, 1.0, 1.0, 1.1, 'wood');
      s += box(0, 6.6, 0, 1.2, 3.0, 4.2, 'wood') + seg('woodLine', 0.03, P(1.2, 8.1, 0.1), P(1.2, 8.1, 4.1));
      return s;
    },
    devices: {
      bed3_light: { light: true, weight: 1, glow: [5, 5, 4], draw() { const p = pendant(5, 5.4, H, H - 0.6, 0.6); return { pool: pool(5, 5.4, 5), body: p.body, at: p.at }; } },
      bed3_ac: { draw(ctx) { return ctx.house ? null : aircon(7.2, 9.8); } },
    },
  };
  ROOMS.landing = {
    name: 'Landing', floor: 1, at: [10, 10], w: 4, d: 10, floorMat: 'floor', gapsX: [[0.2, 1.8]], gapsY: [[0.3, 1.7], [2.3, 3.7]], passive: true,
    shell() { return boards(4, 10) + rect('well', 0.05, S_TOP, SW - 0.05, S_BOT - S_TOP, 0.02); },
    furniture() {
      // glass round the stairwell, as on the flight below, with a brass rail
      const gx = SW + 0.05, gh = 1.9;
      return `<polygon class="glass" points="${pts(P(gx, S_TOP, 0), P(gx, S_BOT, 0), P(gx, S_BOT, gh), P(gx, S_TOP, gh))}"/>`
        + `<polygon class="glass" points="${pts(P(0.05, S_BOT, 0), P(gx, S_BOT, 0), P(gx, S_BOT, gh), P(0.05, S_BOT, gh))}"/>`
        + seg('brass', 0.1, P(gx, S_TOP, gh), P(gx, S_BOT, gh)) + seg('brass', 0.1, P(0.05, S_BOT, gh), P(gx, S_BOT, gh));
    },
    devices: {},
  };
  ROOMS.bath = {
    name: 'Bathroom', floor: 1, at: [14, 10], w: 10, d: 10, floorMat: 'tileLight', gapsX: [[7.0, 8.8]],
    windows: [{ axis: 'y', a0: 7.6, a1: 9.4, z0: 2.7, z1: 4.4 }],
    shell(ctx) {
      let s = tiles(10, 10, 1.6, 'tileLightLine');
      if (!ctx.house) {
        s += onWallX('tileLight', 0, 10, 0, 2.6) + onWallY('tileLight', 0, 10, 0, 2.6);
        s += onWallX('frame', 4.05, 6.95, 2.55, 4.45) + onWallX('mirror', 4.2, 6.8, 2.7, 4.3, 0.02);
        s += windowIn('y', 7.6, 9.4, 2.7, 4.4);
        s += doorIn('x', 7.0, 8.8);
      }
      s += rect('rug', 1.4, 2.9, 2.8, 1.2);
      return s;
    },
    furniture() {
      let s = box(0.4, 0.1, 0, 6.2, 2.4, 1.2, 'porcelain') + rect('water', 0.75, 0.45, 5.5, 1.7, 1.205);
      s += box(3.3, 0.12, 1.2, 0.3, 0.2, 0.4, 'steel');
      s += box(0, 2.9, 0, 0.5, 1.0, 1.9, 'porcelain') + box(0.5, 3.0, 0, 1.1, 0.8, 0.85, 'porcelain') + rect('white', 0.6, 3.1, 0.9, 0.6, 0.86);
      s += box(0, 4.2, 0, 1.3, 2.6, 1.6, 'wood') + rect('porcelain', 0.2, 4.6, 0.95, 1.8, 1.61);
      { const [cx, cy] = P(0.65, 5.5, 1.62); s += `<ellipse cx="${n3(cx)}" cy="${n3(cy)}" rx="0.5" ry="0.3" style="fill:var(--m-white-r)"/>`; }
      s += box(0.12, 5.4, 1.6, 0.12, 0.12, 0.5, 'steel');
      s += box(7.3, 0, 1.0, 0.08, 0.15, 1.7, 'steel') + box(8.5, 0, 1.0, 0.08, 0.15, 1.7, 'steel');
      for (const z of [1.2, 1.7, 2.2, 2.6]) s += box(7.3, 0, z, 1.28, 0.12, 0.06, 'steel');
      s += box(7.5, 0.12, 1.3, 0.9, 0.12, 1.2, 'fabricLight');
      s += plant(8.9, 0.4);
      return s;
    },
    devices: {
      bath_light: { light: true, weight: 1, glow: [4, 4.5, 4.5], draw() {
        const a = P(0.12, 4.3, 4.65), b = P(0.12, 6.7, 4.65);
        return { pool: pool(2.2, 5.5, 4.2), body: strip(a, b) + seg('transparent', 0.6, a, b, 'class="hit"'), at: [b[0] + 0.4, b[1] - 0.7] };
      } },
    },
  };

  // ------------------------------------------------------------------ what each room's own fittings are called
  // (offered when someone adds an appliance and the room has a drawing for it that isn't connected yet)
  const LABELS = {
    light: 'Ceiling light', lamp: 'Surround lighting', fan: 'Fan', dining_light: 'Pendant', kitchen_light: 'Island lights', hood: 'Cooker hood',
    kettle: 'Kettle', garage_door: 'Garage door', garage_light: 'Garage light', bed1_light: 'Bedside lamps', bed1_ac: 'Air conditioner',
    bed2_light: 'Ceiling light', bed2_lamp: 'Desk lamp', bed3_light: 'Ceiling light', bed3_ac: 'Air conditioner', bath_light: 'Bathroom light',
    stair_lights: 'Step lights', nook_light: 'Nook LED strip', nook_lamps: 'Reading lights', curtains: 'Curtains',
  };
  for (const r of Object.values(ROOMS)) for (const [id, d] of Object.entries(r.devices)) d.label = LABELS[id] || id;

  // ------------------------------------------------------------------ appliances added from the app
  // An output added from the app carries fixture: { type, x, y }: what it is, and the spot on the floor of its
  // room it was placed on (room units). fixture(output, room) gives the same kind of definition as a room's own
  // devices, so it is drawn, lit and switched like them.
  //   kinds   how it can be controlled (the first is the default); "rgb" takes three ports and has a colour
  //   group   where the add form lists it: lights, or other appliances
  const FIXTURES = {
    pendant: { label: 'Ceiling light', light: true, kinds: ['switch', 'dimmer'], group: 'light' },
    lamp: { label: 'Floor lamp', light: true, kinds: ['switch', 'dimmer'], group: 'light' },
    strip: { label: 'LED strip', light: true, kinds: ['switch', 'dimmer'], group: 'light' },
    rgblamp: { label: 'RGB lamp', light: true, kinds: ['rgb'], group: 'light' },
    vacuum: { label: 'Robot vacuum', kinds: ['switch'], group: 'appliance' },
    fan: { label: 'Fan', kinds: ['switch'], group: 'appliance' },
    socket: { label: 'Plug-in appliance', kinds: ['switch'], group: 'appliance' },
    curtains: { label: 'Curtains', kinds: ['switch'], group: 'appliance', opens: true, hint: 'Tap the floor by the window the curtains go on' },
  };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, Number(v) || 0));
  const RX = C * Math.SQRT2, RY = Math.SQRT1_2;   // a circle of radius 1 on the floor, as an ellipse on screen
  // an RGB lamp's colour: each drawing sets --rgb-<id> on its <svg> from the output's colour (scene.js, house.js)
  const rgbVar = (id) => `var(--rgb-${id}, #ff4fa3)`;
  function fixture(o, r) {
    const f = o.fixture, t = f && FIXTURES[f.type];
    if (!t || !r) return null;
    const x = clamp(f.x, 0.4, r.w - 0.4), y = clamp(f.y, 0.4, r.d - 0.4);
    const alongX = x <= y;                 // the nearer far wall: x = 0 (true) or y = 0
    // an RGB lamp: a glass globe on a stand. Its light is its colour: on the floor round it, on the nearer wall,
    // and a faint tint over the whole room
    if (f.type === 'rgblamp') return { light: true, rgb: true, weight: 0.55, glow: [x, y, 3.4], label: t.label, draw(ctx) {
      const k = ctx.house ? 'h' : 's', c = rgbVar(o.id), g = `hn-rgb${k}-${o.id}`, gw = `${g}-w`;
      const stops = (a) => a.map(([off, op]) => `<stop offset="${off}" style="stop-color:${c}" stop-opacity="${op}"/>`).join('');
      const defs = `<radialGradient id="${g}">${stops([[0, 0.9], [0.4, 0.38], [1, 0]])}</radialGradient>`
        + `<linearGradient id="${gw}" x1="0" y1="0" x2="0" y2="1">${stops([[0, 0.6], [0.4, 0.26], [1, 0.03]])}</linearGradient>`;
      const [bx, by] = P(x, y, 0), [sx, sy] = P(x, y, 1.1), [gx, gy] = P(x, y, 1.6);
      const body = `<defs>${defs}</defs>
        <ellipse cx="${n3(bx)}" cy="${n3(by)}" rx="${n3(0.32 * RX)}" ry="${n3(0.32 * RY)}" fill="#2b2522"/>${seg('#8c7b68', 0.07, [bx, by], [sx, sy])}
        <ellipse cx="${n3(sx)}" cy="${n3(sy)}" rx="0.26" ry="0.1" fill="#6b5a4e"/>
        <circle class="halo" cx="${n3(gx)}" cy="${n3(gy)}" r="1.7" fill="url(#${g})"/>
        <circle class="rgb-globe" style="--c:${c}" cx="${n3(gx)}" cy="${n3(gy)}" r="0.52"/>
        <ellipse cx="${n3(gx - 0.16)}" cy="${n3(gy - 0.2)}" rx="0.15" ry="0.09" fill="#fff" opacity="0.35"/>`;
      if (ctx.house) return { body, at: [gx + 0.8, gy - 0.4], house: true };
      const near = (cx, cy, rr) => { const [ex, ey] = P(cx, cy); return `<ellipse cx="${n3(ex)}" cy="${n3(ey)}" rx="${n3(rr * RX)}" ry="${n3(rr * RY)}" fill="url(#${g})"/>`; };
      const span = 3.4, wall = alongX
        ? (() => { const a = Math.max(0.2, y - span), b = Math.min(r.d - 0.2, y + span); return `<rect transform="${onPlaneX(0.02)}" x="${n3(a)}" y="0" width="${n3(b - a)}" height="${n3(H - 0.4)}" fill="url(#${gw})"/>`; })()
        : (() => { const a = Math.max(0.2, x - span), b = Math.min(r.w - 0.2, x + span); return `<rect transform="${onPlaneY(0.02)}" x="${n3(a)}" y="0" width="${n3(b - a)}" height="${n3(H - 0.4)}" fill="url(#${gw})"/>`; })();
      return {
        wash: wall + `<g opacity="0.55">${near(r.w / 2, r.d / 2, Math.max(r.w, r.d) * 0.8)}</g>`,
        pool: near(x, y, 3.4),
        body, at: [gx + 0.8, gy - 0.4],
      };
    } };
    // a robot vacuum: it sits on its spot, and while it's on it cleans the floor round it in lanes, then comes back
    if (f.type === 'vacuum') return { label: t.label, draw(ctx) {
      const rr = 0.36, h = 0.2, [cx, cy] = P(x, y, 0), rx = rr * RX, ry = rr * RY;
      // the lanes, in floor units, and as moves on screen from where it sits
      const x0 = Math.max(0.7, x - 3.2), x1 = Math.min(r.w - 0.7, x + 3.2), y0 = Math.max(0.7, y - 3), y1 = Math.min(r.d - 0.7, y + 3);
      const way = [[x, y]];
      for (let yy = y0, k = 0; yy <= y1 + 1e-6; yy += 1.2, k++) way.push(k % 2 ? [x1, yy] : [x0, yy], k % 2 ? [x0, yy] : [x1, yy]);
      way.push([x, y]);
      let len = 0;
      const at = way.map((p, i) => { if (i) len += Math.hypot(p[0] - way[i - 1][0], p[1] - way[i - 1][1]); return len; });
      const name = `vac-${o.id}-${Math.round(x * 10)}-${Math.round(y * 10)}`;
      const frames = way.map(([px, py], i) => { const [ex, ey] = P(px, py); return `${n3((at[i] / len) * 100)}%{transform:translate(${n3(ex - cx)}px,${n3(ey - cy)}px)}`; }).join('');
      const side = `M ${n3(cx - rx)} ${n3(cy - 0.02)} A ${n3(rx)} ${n3(ry)} 0 0 0 ${n3(cx + rx)} ${n3(cy - 0.02)} L ${n3(cx + rx)} ${n3(cy - h)} A ${n3(rx)} ${n3(ry)} 0 0 0 ${n3(cx - rx)} ${n3(cy - h)} Z`;
      return {
        body: `<style>@keyframes ${name}{${frames}}</style>
          <ellipse class="vac-home" cx="${n3(cx)}" cy="${n3(cy)}" rx="${n3(rx * 1.35)}" ry="${n3(ry * 1.35)}"/>
          <g class="vac-bot" style="animation-name:${name};--vac-s:${n3(len / 1.3 + 2)}s">
            <ellipse cx="${n3(cx)}" cy="${n3(cy + 0.03)}" rx="${n3(rx * 1.08)}" ry="${n3(ry * 1.08)}" fill="#000" opacity="0.28"/>
            <path d="${side}" fill="#1d1916"/>
            <ellipse cx="${n3(cx)}" cy="${n3(cy - h)}" rx="${n3(rx)}" ry="${n3(ry)}" fill="#3b3430" stroke="#5d544d" stroke-width="0.03"/>
            <ellipse cx="${n3(cx)}" cy="${n3(cy - h)}" rx="${n3(rx * 0.62)}" ry="${n3(ry * 0.62)}" fill="#2a2420"/>
            <ellipse cx="${n3(cx)}" cy="${n3(cy - h - 0.07)}" rx="${n3(rx * 0.24)}" ry="${n3(ry * 0.24)}" fill="#4a423c"/>
            <circle class="vac-led" cx="${n3(cx + rx * 0.55)}" cy="${n3(cy - h + 0.02)}" r="0.05"/>
          </g>`,
        at: [cx + rx + 0.45, cy - 0.55], house: true,
      };
    } };
    if (f.type === 'pendant') return { light: true, weight: 0.7, glow: [x, y, 4], label: t.label, draw(ctx) {
      if (ctx.house) return null;
      const p = pendant(x, y, H, H - 2.0, 0.6);
      return { pool: pool(x, y, 4.2), body: p.body, at: p.at };
    } };
    if (f.type === 'lamp') return { light: true, weight: 0.45, glow: [x, y, 3], label: t.label, draw(ctx) {
      const [bx, by] = P(x, y, 0), [lx, ly] = P(x, y, 2.9), [hx, hy] = P(x, y, 3.6);
      const body = `<ellipse cx="${n3(bx)}" cy="${n3(by)}" rx="0.42" ry="0.22" fill="#2b2522"/>` + seg('#6b5a4e', 0.06, [bx, by], [lx, ly])
        + `<circle class="halo" cx="${n3(lx)}" cy="${n3(ly - 0.2)}" r="1.3" fill="url(#hn-halo)"/>`
        + `<path class="shade" d="M ${n3(lx - 0.5)} ${n3(ly)} L ${n3(hx - 0.36)} ${n3(hy)} L ${n3(hx + 0.36)} ${n3(hy)} L ${n3(lx + 0.5)} ${n3(ly)} Z"/>`
        + `<ellipse class="bulb" cx="${n3(lx)}" cy="${n3(ly)}" rx="0.5" ry="0.13"/>`;
      return { pool: ctx.house ? '' : pool(x, y, 2.8), body, at: [hx + 0.75, hy - 0.1], house: true };
    } };
    if (f.type === 'strip') return { light: true, weight: 0.6, glow: alongX ? [1.2, y, 3.2] : [x, 1.2, 3.2], label: t.label, draw(ctx) {
      if (ctx.house) return null;
      const z = H - 0.35, len = 2.4;
      if (alongX) {
        const y0 = Math.max(0.3, y - len), y1 = Math.min(r.d - 0.3, y + len), a = P(0.1, y0, z), b = P(0.1, y1, z);
        return {
          wash: `<rect transform="${onPlaneX(0.02)}" x="${n3(y0)}" y="0" width="${n3(y1 - y0)}" height="${n3(z)}" fill="url(#hn-up)" opacity="0.8"/>`,
          pool: pool(1.6, y, 2.6),
          body: strip(a, b) + seg('transparent', 0.6, a, b, 'class="hit"'), at: [b[0] - 0.2, b[1] - 0.55],
        };
      }
      const x0 = Math.max(0.3, x - len), x1 = Math.min(r.w - 0.3, x + len), a = P(x0, 0.1, z), b = P(x1, 0.1, z);
      return {
        wash: `<rect transform="${onPlaneY(0.02)}" x="${n3(x0)}" y="0" width="${n3(x1 - x0)}" height="${n3(z)}" fill="url(#hn-up)" opacity="0.8"/>`,
        pool: pool(x, 1.6, 2.6),
        body: strip(a, b) + seg('transparent', 0.6, a, b, 'class="hit"'), at: [b[0] + 0.45, b[1] - 0.35],
      };
    } };
    if (f.type === 'fan') return { label: t.label, draw() {
      const [bx, by] = P(x, y, 0), [hx, hy] = P(x, y, 2.4);
      const blades = [0, 120, 240].map((a) => `<ellipse cx="0" cy="-0.34" rx="0.17" ry="0.34" fill="#8d7d70" transform="rotate(${a})"/>`).join('');
      return {
        body: `<ellipse cx="${n3(bx)}" cy="${n3(by)}" rx="0.5" ry="0.26" fill="#2a201a"/>${seg('#7a6a5c', 0.09, [bx, by], [hx, hy + 0.3])}
          <circle cx="${n3(hx)}" cy="${n3(hy)}" r="0.8" fill="#211a16" stroke="#6b5a4e" stroke-width="0.05"/>
          <g transform="translate(${n3(hx)} ${n3(hy)})"><g class="blades">${blades}</g></g><circle cx="${n3(hx)}" cy="${n3(hy)}" r="0.11" fill="#b7a89a"/>`,
        at: [hx + 1.05, hy - 0.55], house: true,
      };
    } };
    // curtains: over the room's window nearest the spot (or, in a room without one, a window of their own on the
    // nearer wall); on = open
    if (f.type === 'curtains') {
      const dist = (w) => (w.axis === 'x' ? Math.hypot(x, y - (w.a0 + w.a1) / 2) : Math.hypot(x - (w.a0 + w.a1) / 2, y));
      const win = (r.windows || []).slice().sort((a, b) => dist(a) - dist(b))[0];
      let axis, a0, a1, top, wall = '';
      if (win) {
        axis = win.axis; a0 = win.a0 - 0.45; a1 = win.a1 + 0.45; top = Math.min(H - 0.4, win.z1 + 0.45);
      } else {
        axis = alongX ? 'x' : 'y';
        const len = axis === 'x' ? r.d : r.w, c = Math.max(Math.min(2.3, len / 2), Math.min(len - 2.3, axis === 'x' ? y : x));
        a0 = Math.max(0.2, c - 1.9); a1 = Math.min(len - 0.2, c + 1.9); top = 4.75;
        wall = windowIn(axis, a0 + 0.45, a1 - 0.45, 1.9, 4.3);
      }
      return { label: t.label, opens: true, curtains: true, blocksSun: !!win?.sun, draw(ctx) {
        if (ctx.house) return null;
        const c = curtains(axis, a0, a1, top);
        return { back: wall + c.back, at: c.at };
      } };
    }
    if (f.type === 'socket') return { label: t.label, draw(ctx) {
      if (ctx.house) return null;
      const [cx, cy] = alongX ? P(0.02, y, 0.62) : P(x, 0.02, 0.62);
      const plate = alongX ? onWallX('plate', y - 0.2, y + 0.2, 0.42, 0.82, 0.02) : onWallY('plate', x - 0.2, x + 0.2, 0.42, 0.82, 0.02);
      return { body: plate + `<circle class="led" cx="${n3(cx)}" cy="${n3(cy - 0.12)}" r="0.05"/>`, at: [cx + 0.5, cy - 0.5] };
    } };
    return null;
  }
  // the definition for an output in a room: the room's own drawing for its id, else its fixture
  const deviceOf = (o, r) => (r && r.devices[o.id]) || fixture(o, r);
  // an output whose two states are open and closed (the garage door, curtains) rather than on and off
  const opens = (o, r) => o.id === 'garage_door' || !!(o.fixture ? FIXTURES[o.fixture.type]?.opens : r?.devices?.[o.id]?.opens);

  // ------------------------------------------------------------------ the floors
  const FLOORS = [
    { name: 'Ground floor', rooms: ['garage', 'living', 'kitchen', 'hall', 'dining'], W: 24, D: 20, backGapsX: [[2.6, 7.4]], frontGapsY: [[12.2, 13.85]] },
    { name: 'First floor', rooms: ['bed1', 'bed3', 'bed2', 'landing', 'bath'], W: 24, D: 20, backGapsX: [], frontGapsY: [] },
  ];
  for (const [id, r] of Object.entries(ROOMS)) r.id = id;
  const ORDER = ['living', 'dining', 'kitchen', 'garage', 'hall', 'bed1', 'bed2', 'bed3', 'bath'];   // the rooms you can open, in tab order

  window.Rooms = { ROOMS, FLOORS, ORDER, H, FIXTURES, fixture, deviceOf, opens, boxWalls: null };
})();
