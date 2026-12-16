// ES-Wagen Homes: one room of the house in detail (rooms.js), with the node's outputs in it.
//
// The devices come from the node's outputs: an output whose room is this room, and whose id this room
// knows how to draw, appears in it as a button (click, or Enter/Space, toggles it). Every other output
// of the room still has its card under the drawing.
//
// Time of day: every surface blends between a night and a day colour (Iso.paint); the sky shows in the
// windows, and a room with a window in its left wall gets a patch of sunlight on the floor.
//
//   Scene.mount(el, { onToggle(id), onHold(id), canHold(id) })   once; onHold: a device was held (touch), right-clicked
//                                       or had Delete pressed on it, and canHold(id) said it may be deleted
//   Scene.show(roomId)                  draws that room (living room at first)
//   Scene.update(outputs)               on every state change
//   Scene.setDaylight(Daylight.at(t))   whenever the time moves on
//   Scene.place(type, { onPlace(x, y), onCancel })   choose a spot on the floor for a new appliance
//   Scene.stopPlacing()
//
// Lights switch the same way everywhere: the fitting lights first, then its light spreads out from it into the
// room (the washes and pools grow from the light's spot as they fade in) and an LED strip lights along its length;
// off, the light draws back into the fitting and the bulb cools last. Reduced motion: a plain fade.
(() => {
  'use strict';
  const { C, P, n3, pts, box, DEFS, mix, hull } = Iso;
  const { ROOMS, H, deviceOf, fixture, opens } = Rooms;

  let host = null, svg = null, opts = {}, room = ROOMS.living, builtFor = '', outputs = [];
  let lit = 0, shut = 0, sunShut = 0, shadedShut = -1, light = { day: 0, golden: 0, sun: { strength: 0, tan: 1, drift: 0 } }, paintedDay = -1;

  // which room an output is in: its own, or the living room when it has none (or one this house doesn't have)
  const roomOf = (o) => (o.room === 'outside' ? 'outside' : ROOMS[o.room] && !ROOMS[o.room].passive ? o.room : 'living');

  // the room fills the picture: walls full height, a little air around
  function viewBox(r) {
    const x0 = -r.d * C - 1.2, x1 = r.w * C + 0.9, y0 = -H - 1.1, y1 = (r.w + r.d) / 2 + 0.9;
    return [x0, y0, x1 - x0, y1 - y0].map(n3).join(' ');
  }

  // a room under the roof: the left-hand wall is a knee wall, and the roof slopes up from it to full height at
  // x = run. Steeper than 45°, so its underside faces us; rafters show on it, and the back wall follows its line.
  function atticWalls(r) {
    const { knee, run } = r.attic, poly = (m, ...ps) => `<polygon style="fill:var(--m-${m})" points="${pts(...ps)}"/>`;
    let s = box(-0.4, -0.4, 0, 0.4, r.d + 0.4, knee, { top: 'cap', left: 'wallEnd', right: 'wallL' });
    s += poly('wallR', P(0, 0, 0), P(run, 0, 0), P(run, 0, H), P(0, 0, knee));
    s += poly('cap', P(-0.4, -0.4, knee), P(0, 0, knee), P(run, 0, H), P(run, -0.4, H));
    s += box(run, -0.4, 0, r.w - run, 0.4, H, { top: 'cap', left: 'wallR', right: 'wallEnd' });
    s += poly('roof', P(0, 0, knee), P(0, r.d, knee), P(run, r.d, H), P(run, 0, H));
    for (let y = 1.2; y < r.d; y += 1.8) s += `<line x1="${n3(P(0, y, knee)[0])}" y1="${n3(P(0, y, knee)[1])}" x2="${n3(P(run, y, H)[0])}" y2="${n3(P(run, y, H)[1])}" style="stroke:var(--m-beam)" stroke-width="0.2"/>`;
    s += poly('cap', P(0, r.d, knee), P(run, r.d, H), P(run, r.d, H + 0.45), P(-0.3, r.d, knee + 0.4));     // the roof, cut where the room is cut
    return s;
  }

  function draw() {
    const r = room, ctx = { house: false, H };
    const shellWalls = box(-0.4, -0.4, -0.6, r.w + 0.4, r.d + 0.4, 0.6, { top: r.floorMat, left: 'slabL', right: 'slabR' })
      + (r.attic ? atticWalls(r) : box(-0.4, -0.4, 0, 0.4, r.d + 0.4, H, { top: 'cap', left: 'wallEnd', right: 'wallL' })
      + box(0, -0.4, 0, r.w, 0.4, H, { top: 'cap', left: 'wallR', right: 'wallEnd' }));
    host.innerHTML = `<svg viewBox="${viewBox(r)}" role="group" aria-label="The ${r.name.toLowerCase()}, with its devices" data-room="${r.id}">
      <defs>${DEFS}
        <clipPath id="hn-floor"><polygon points="${pts(P(0, 0), P(r.w, 0), P(r.w, r.d), P(0, r.d))}"/></clipPath>
        <clipPath id="hn-inside"><polygon points="${pts(P(0, r.d, 0), P(0, r.d, H), P(0, 0, H), P(r.w, 0, H), P(r.w, 0, 0), P(r.w, r.d, 0))}"/></clipPath>
      </defs>
      <g class="room">${shellWalls}${r.shell(ctx)}</g>
      <g class="sunlight">${r.sun ? '<polygon class="shaft" clip-path="url(#hn-inside)"/><polygon class="beam" clip-path="url(#hn-floor)" filter="url(#hn-sunsoft)"/>' : ''}</g>
      <g class="washes"></g>
      <g class="backs room"></g>
      <g class="room">${r.furniture(ctx)}</g>
      <g class="pools"></g>
      <g class="devices"></g>
      <g class="ghost"></g>
      <polygon class="placing-hit" points="${pts(P(0.3, 0.3), P(r.w - 0.3, 0.3), P(r.w - 0.3, r.d - 0.3), P(0.3, r.d - 0.3))}"/>
    </svg>`;
    svg = host.querySelector('svg');
    Iso.pictures(svg);
    builtFor = '';
    paintedDay = -1;
  }

  function mount(el, options = {}) {
    host = el;
    opts = options;
    if (window.Daylight) light = Daylight.at(Daylight.now());
    draw();
    paint();
  }

  function show(id) {
    if (!ROOMS[id] || ROOMS[id] === room && svg) return;
    finish();
    room = ROOMS[id];
    if (!host) return;
    draw();
    update(outputs);
    paint();
  }

  function update(list) {
    outputs = list || [];
    if (!svg) return;
    const ctx = { house: false, H };
    const known = outputs.filter((o) => roomOf(o) === room.id)
      .map((o) => { const def = deviceOf(o, room); return { o, def, d: def && def.draw(ctx) }; }).filter((p) => p.d);
    const key = room.id + ':' + known.map((p) => p.o.id + (p.o.fixture ? JSON.stringify(p.o.fixture) : '')).join('|');
    if (key !== builtFor) {
      builtFor = key;
      // a light's washes and pools grow from its spot on the floor (wrapped so the scale is about that point)
      const spread = (o, def, part) => {
        const [ox, oy] = def.glow ? P(def.glow[0], def.glow[1]) : [0, 0];
        return `<g class="wash" data-light="${o.id}"><g transform="translate(${n3(ox)} ${n3(oy)})"><g class="spread"><g transform="translate(${n3(-ox)} ${n3(-oy)})">${part}</g></g></g></g>`;
      };
      svg.querySelector('.washes').innerHTML = known.map(({ o, def, d }) => d.wash ? spread(o, def, d.wash) : '').join('');
      svg.querySelector('.pools').innerHTML = known.map(({ o, def, d }) => d.pool ? spread(o, def, d.pool) : '').join('');
      // some lights shine inside the furniture (the nook under the stairs): the room leaves a slot for them
      svg.querySelectorAll('.slot').forEach((g) => { g.innerHTML = ''; });
      for (const { o, d } of known) for (const [name, part] of Object.entries(d.slots || {})) {
        const g = svg.querySelector(`.slot[data-slot="${name}"]`);
        if (g) g.insertAdjacentHTML('beforeend', `<g class="wash" data-light="${o.id}">${part}</g>`);
      }
      // what hangs behind the furniture (curtains): drawn under it, switched with the device
      svg.querySelector('.backs').innerHTML = known.map(({ o, d }) => (d.back ? `<g class="dev-back" data-id="${o.id}">${d.back}</g>` : '')).join('');
      svg.querySelectorAll('.dev-back').forEach((g) => g.addEventListener('click', () => { if (!placing) opts.onToggle && opts.onToggle(g.dataset.id); }));
      svg.querySelector('.devices').innerHTML = known.map(({ o, d }) => `
        <g class="dev" data-id="${o.id}" tabindex="0" role="button">
          ${d.body}
          <g class="hotspot" transform="translate(${n3(d.at[0])} ${n3(d.at[1])})"><circle r="0.42"/><circle class="dot" r="0.16"/></g>
        </g>`).join('');
      svg.querySelectorAll('.dev').forEach((g) => {
        const id = g.dataset.id, canHold = () => !!(opts.onHold && opts.canHold?.(id));
        let timer = 0, held = false;                     // held: the press became a hold, so its click doesn't switch
        const hold = () => { clearTimeout(timer); if (!held) { held = true; opts.onHold(id); } };
        g.addEventListener('click', () => { if (held) { held = false; return; } opts.onToggle && opts.onToggle(id); });
        g.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onToggle && opts.onToggle(id); }
          else if ((e.key === 'Delete' || e.key === 'Backspace') && canHold()) { e.preventDefault(); opts.onHold(id); }
        });
        g.addEventListener('contextmenu', (e) => { if (!canHold()) return; e.preventDefault(); hold(); });
        g.addEventListener('pointerdown', (e) => {
          held = false; clearTimeout(timer);
          if (e.pointerType !== 'mouse' && canHold()) timer = setTimeout(hold, 550);
        });
        for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) g.addEventListener(ev, () => clearTimeout(timer));
      });
    }
    lit = 0; shut = 0; sunShut = 0;
    for (const { o, def } of known) {
      const g = svg.querySelector(`.dev[data-id="${o.id}"]`);
      const level = o.kind === 'dimmer' || o.kind === 'rgb' ? (o.level ?? 100) / 100 : 1;
      if (def.rgb) svg.style.setProperty(`--rgb-${o.id}`, o.color || '#ff4fa3');     // its light, in its colour
      const on = !!o.on && level > 0;
      const strength = on ? 0.3 + 0.7 * level : 0;
      if (on && def.light) lit += (def.weight ?? 1) * level;
      g.dataset.on = String(on);
      g.style.setProperty('--level', String(strength));
      svg.querySelectorAll(`.dev-back[data-id="${o.id}"]`).forEach((b) => { b.dataset.on = String(on); });
      if (def.curtains && !on) shut = 1;                 // curtains drawn: the daylight stays outside
      if (def.blocksSun && !on) sunShut = 1;             // ...and the sun on the floor goes
      g.classList.toggle('is-light', !!def.light);
      const op = opens(o, room);
      const word = op ? (on ? 'open' : 'closed') : on ? 'on' : 'off';
      const next = op ? (on ? 'close' : 'open') : `switch ${on ? 'off' : 'on'}`;
      g.setAttribute('aria-label', `${o.name}, ${word}. Press to ${next}.${opts.canHold?.(o.id) ? ' Delete removes it.' : ''}`);
      svg.querySelectorAll(`.wash[data-light="${o.id}"]`).forEach((w) => { w.style.opacity = String(strength); w.dataset.on = String(on); });
    }
    paint();
  }

  function setDaylight(info) {
    light = info;
    if (svg) paint();
  }

  // a room is dark only when it is night outside, or its curtains are drawn, and no light in it is on
  function shade() {
    const day = light.day * (1 - 0.85 * shut);
    const b = (1 - 0.4 * (1 - day) * (1 - Math.min(1, lit))).toFixed(3);
    // curtains moving: the room darkens (or brightens) as slowly as they draw (css: .cur-panel)
    const slow = shut !== shadedShut && light.day > 0.05;
    shadedShut = shut;
    svg.querySelectorAll('.room').forEach((r) => {
      if (slow) r.style.transition = 'filter 2400ms cubic-bezier(0.5, 0, 0.3, 1)';
      else if (r.style.filter !== `brightness(${b})`) r.style.transition = '';
      r.style.filter = `brightness(${b})`;
    });
  }

  function paint() {
    const d = light.day, g = light.golden;
    if (Math.abs(d - paintedDay) > 0.002) { paintedDay = d; Iso.paint(svg, d); }
    // the sky in the windows: night → (dawn/dusk orange when the sun is low) → blue
    const sky = mix('#121d24', mix('#a9d3ec', '#f2ae7a', g), d);
    svg.style.setProperty('--sky', sky);
    svg.style.setProperty('--sky-hi', mix('#1b2d33', mix(sky, '#ffffff', 0.35), d));
    svg.style.setProperty('--moon', String(Math.max(0, 1 - d * 2) * 0.85));
    // sunlight through a window in the left wall: each corner of it, followed along the sun to the floor
    const s = light.sun, beam = svg.querySelector('.beam'), shaft = svg.querySelector('.shaft');
    if (beam && shaft) {
      const strength = s.strength * (1 - 0.9 * sunShut);  // closed curtains let only a glow through
      if (strength > 0.01) {
        const toFloor = (y, z) => { const t = z / s.tan; return P(t, y + s.drift * t, 0); };
        const { y0, y1, z0, z1 } = room.sun;
        const floor = [toFloor(y0, z0), toFloor(y1, z0), toFloor(y1, z1), toFloor(y0, z1)];
        const win = [P(0, y0, z0), P(0, y1, z0), P(0, y1, z1), P(0, y0, z1)];
        const color = mix('#fff3d8', '#ffae63', g);
        beam.setAttribute('points', pts(...floor));
        shaft.setAttribute('points', pts(...hull([...win, ...floor])));
        beam.style.fill = shaft.style.fill = color;
        beam.style.opacity = (0.6 * strength).toFixed(3);
        shaft.style.opacity = (0.1 * strength).toFixed(3);
      } else {
        beam.style.opacity = shaft.style.opacity = '0';
      }
    }
    shade();
  }

  // ------------------------------------------------------------------ placing a new appliance
  // The floor of the room takes a tap (or arrow keys and Enter); the appliance is drawn where it would go.
  let placing = null;
  function ghost() {
    const g = svg.querySelector('.ghost');
    if (!placing) { g.innerHTML = ''; return; }
    const { type, x, y } = placing, ctx = { house: false, H };
    const d = fixture({ id: 'ghost', fixture: { type, x, y } }, room)?.draw(ctx);
    const [mx, my] = P(x, y);
    g.innerHTML = `<ellipse class="ghost-spot" cx="${n3(mx)}" cy="${n3(my)}" rx="${n3(0.55 * C * 1.15)}" ry="0.32"/>${d ? `<g class="ghost-light">${d.pool || ''}${d.wash || ''}</g>${d.back || ''}${d.body || ''}` : ''}`;
  }
  function toFloor(e) {
    const m = svg.getScreenCTM();
    if (!m) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const a = p.x / C, b = 2 * p.y;              // x − y and x + y on the floor
    return [Math.min(room.w - 0.4, Math.max(0.4, (a + b) / 2)), Math.min(room.d - 0.4, Math.max(0.4, (b - a) / 2))];
  }
  function onMove(e) { const q = toFloor(e); if (q && placing) { [placing.x, placing.y] = q; ghost(); } }
  function onTap(e) { const q = toFloor(e); if (q && placing) { e.preventDefault(); const p = placing; [p.x, p.y] = q; finish(); p.onPlace(...q.map((v) => Math.round(v * 10) / 10)); } }
  function onKey(e) {
    if (!placing) return;
    const step = { ArrowUp: [-0.5, -0.5], ArrowDown: [0.5, 0.5], ArrowLeft: [-0.5, 0.5], ArrowRight: [0.5, -0.5] }[e.key];   // as they look on screen
    if (step) {
      e.preventDefault();
      placing.x = Math.min(room.w - 0.4, Math.max(0.4, placing.x + step[0]));
      placing.y = Math.min(room.d - 0.4, Math.max(0.4, placing.y + step[1]));
      ghost();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault(); const p = placing; finish(); p.onPlace(Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10);
    } else if (e.key === 'Escape') {
      e.preventDefault(); const p = placing; finish(); p.onCancel?.();
    }
  }
  function place(type, handlers) {
    finish();
    if (!svg) return;
    placing = { type, x: room.w / 2, y: room.d / 2, ...handlers };
    host.classList.add('placing');
    const hit = svg.querySelector('.placing-hit');
    hit.addEventListener('pointermove', onMove);
    hit.addEventListener('click', onTap);
    svg.setAttribute('tabindex', '0');
    svg.setAttribute('aria-label', `The ${room.name.toLowerCase()}: choose where the ${(Rooms.FIXTURES[type]?.label || 'appliance').toLowerCase()} goes`);
    svg.addEventListener('keydown', onKey);
    ghost();
    svg.focus({ preventScroll: true });
  }
  function finish() {
    if (!placing || !svg) { placing = null; return; }
    placing = null;
    host.classList.remove('placing');
    const hit = svg.querySelector('.placing-hit');
    hit.removeEventListener('pointermove', onMove);
    hit.removeEventListener('click', onTap);
    svg.removeEventListener('keydown', onKey);
    svg.removeAttribute('tabindex');
    svg.setAttribute('aria-label', `The ${room.name.toLowerCase()}, with its devices`);
    ghost();
  }

  window.Scene = { mount, show, update, setDaylight, roomOf, place, stopPlacing: finish, get placing() { return !!placing; }, get room() { return room.id; } };
})();
