// ES-Wagen Homes: the whole house, two ways.
//   Outside (the default): the house from its front lawn, in perspective (exterior.js); a room's windows glow
//     when its lights are on.
//   Floor plans: both floors drawn like a doll's house with the walls cut at 1 m, so every room can be seen into;
//     on a wide screen the first floor sits beside the ground floor, on a tall one above it.
// Choosing a room zooms the camera into it; the app then shows that room's own view (scene.js).
// Room names are real buttons laid over the drawing (Tab reaches them; Enter opens the room).
//
//   House.mount(el, { onRoom(id), onToggle(id) })    once; onToggle: a light on the front was tapped (outside):
//                                      the security lights or the carport lamp (Exterior.LIGHTS)
//   House.update(outputs)              on every state change
//   House.setDaylight(info)
//   House.zoomIn(id) → Promise         the camera flies into that room (resolves when it's there)
//   House.zoomOut(id)                  starts inside that room and flies back out to the whole house
//   House.reset()                      the whole house, no animation
(() => {
  'use strict';
  const { C, P, n3, pts, box, rect, pool, DEFS, hull } = Iso;
  const { ROOMS, FLOORS, H, deviceOf } = Rooms;
  const CUT = 2.0;                       // walls cut at 1 m
  const WALL = { top: 'cap', left: 'wallR', right: 'wallL' };
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const roomOf = (o) => (o.room === 'outside' ? 'outside' : ROOMS[o.room] && !ROOMS[o.room].passive ? o.room : 'living');

  let host = null, svg = null, tags = null, opts = {}, wide = true, full = null, vb = null;
  const MODE_KEY = 'eswagen.houseView';
  let mode = (() => { try { return localStorage.getItem(MODE_KEY) === 'plans' ? 'plans' : 'outside'; } catch { return 'outside'; } })();
  let outputs = [], light = { day: 0 }, paintedDay = -1, focus = null, anim = 0, addedKey = '';

  // ------------------------------------------------------------------ drawing
  // straight runs of a wall, leaving gaps (doorways): [from, to] pairs along the run
  function runs(from, to, gaps = []) {
    const out = []; let a = from;
    for (const [g0, g1] of gaps.slice().sort((p, q) => p[0] - q[0])) { if (g0 > a) out.push([a, g0]); a = Math.max(a, g1); }
    if (to > a) out.push([a, to]);
    return out;
  }
  function drawRoom(r) {
    const ctx = { house: true, H: CUT };
    const [ox, oy] = P(r.at[0], r.at[1]);
    let s = rect(r.floorMat, 0, 0, r.w, r.d, 0.005);
    // partitions towards the rooms behind (the floor's outer walls are drawn by the floor)
    if (r.at[0] > 0) s += runs(0, r.d, r.gapsX).map(([a, b]) => box(-0.1, a, 0, 0.2, b - a, CUT, WALL)).join('');
    if (r.at[1] > 0) s += runs(0, r.w, r.gapsY).map(([a, b]) => box(a, -0.1, 0, b - a, 0.2, CUT, WALL)).join('');
    s += r.shell(ctx);
    // light: a glow on the floor for every light in the room
    const glows = Object.entries(r.devices).filter(([, d]) => d.light && d.glow)
      .map(([id, d]) => { const [cx, cy] = P(d.glow[0], d.glow[1]), r = d.glow[2] * 1.3; return `<g class="h-glow" data-light="${id}"><ellipse cx="${n3(cx)}" cy="${n3(cy)}" rx="${n3(r * C * 1.15)}" ry="${n3(r * 0.62)}" fill="url(#hn-hglow)"/></g>`; }).join('');
    s += `<g class="h-glows">${glows}</g>`;
    s += r.furniture(ctx);
    // things that stand on the floor or a worktop are drawn here too (a fan, a kettle)
    for (const [id, d] of Object.entries(r.devices)) {
      const part = d.draw(ctx);
      if (part && part.house) s += `<g class="dev" data-id="${id}">${part.body}</g>`;
    }
    if (!r.passive) {
      const corners = [[0, 0], [r.w, 0], [r.w, r.d], [0, r.d]];
      const solid = hull(corners.flatMap(([x, y]) => [P(x, y, 0), P(x, y, CUT + 0.6)]));
      s += `<polygon class="h-outline" points="${pts(...corners.map(([x, y]) => P(x, y, 0.02)))}"/>`;
      s += `<polygon class="h-hit" data-room="${r.id}" points="${pts(...solid)}"/>`;
    }
    return `<g class="h-room${r.passive ? ' passive' : ''}" data-room="${r.id}" transform="translate(${n3(ox)} ${n3(oy)})">${s}</g>`;
  }
  function drawFloor(f, i) {
    const { W, D } = f;
    let s = box(-0.4, -0.4, -0.6, W + 0.8, D + 0.8, 0.6, { top: 'floor', left: 'slabL', right: 'slabR' });
    s += runs(-0.4, D + 0.4, f.backGapsX).map(([a, b]) => box(-0.4, a, 0, 0.4, b - a, CUT, WALL)).join('');
    s += box(0, -0.4, 0, W, 0.4, CUT, WALL);
    s += f.rooms.map((id) => drawRoom(ROOMS[id])).join('');
    s += runs(-0.4, W, f.frontGapsY).map(([a, b]) => box(a, D, 0, b - a, 0.4, CUT, WALL)).join('');
    s += box(W, -0.4, 0, 0.4, D + 0.8, CUT, WALL);
    return `<g class="h-floor" data-floor="${i}">${s}</g>`;
  }

  // ------------------------------------------------------------------ layout: where each floor goes, and the camera
  const FLOOR_BOX = (f) => ({ x0: -f.D * C - 0.8, x1: f.W * C + 0.8, y0: -CUT - 0.8, y1: (f.W + f.D) / 2 + 3.4 });
  const offsets = () => (wide ? [[0, 0], [43, -4]] : [[0, 0], [0, -30]]);
  function bounds() {
    if (mode === 'outside') {
      const b = Exterior.bounds(host.clientWidth / Math.max(1, host.clientHeight) < 1.05);
      return { x: b.x0 - 0.5, y: b.y0 - 0.5, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 };
    }
    const o = offsets();
    const bs = FLOORS.map((f, i) => { const b = FLOOR_BOX(f); return { x0: b.x0 + o[i][0], x1: b.x1 + o[i][0], y0: b.y0 + o[i][1], y1: b.y1 + o[i][1] }; });
    const x0 = Math.min(...bs.map((b) => b.x0)), x1 = Math.max(...bs.map((b) => b.x1));
    const y0 = Math.min(...bs.map((b) => b.y0)), y1 = Math.max(...bs.map((b) => b.y1));
    return { x: x0 - 0.5, y: y0 - 0.5, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }
  // grow a box to the screen's shape, around its centre, so nothing is stretched
  // (alignX: where spare width goes; the outside view sits right of centre on a wide screen, leaving the
  // garden's empty corner bottom-left for the user cards, which float there)
  function fit(b, alignX = 0.5) {
    const cw = host.clientWidth || 1, ch = host.clientHeight || 1, a = cw / ch;
    if (b.w / b.h < a) { const w = b.h * a; return { x: b.x - (w - b.w) * alignX, y: b.y, w, h: b.h }; }
    const h = b.w / a; return { x: b.x, y: b.y - (h - b.h) / 2, w: b.w, h };
  }
  // the camera on one room: framed like the room's own view, walls full height
  function roomBox(id) {
    if (mode === 'outside') return Exterior.rect(id);    // its part of the front (the whole front for rooms at the back)
    const r = ROOMS[id], o = offsets()[r.floor];
    const [ax, ay] = P(r.at[0], r.at[1]);
    return { x: ax + o[0] - r.d * C - 1.2, y: ay + o[1] - H - 1.1, w: (r.w + r.d) * C + 2.1, h: H + (r.w + r.d) / 2 + 2 };
  }
  function setVb(b) {
    vb = b;
    svg.setAttribute('viewBox', [b.x, b.y, b.w, b.h].map(n3).join(' '));
    placeTags();
  }

  function layout() {
    if (!host || !svg) return;
    const nowWide = host.clientWidth / Math.max(1, host.clientHeight) > 1.15;
    if (nowWide !== wide || !full) {
      wide = nowWide;
      svg.querySelectorAll('.h-floor').forEach((g, i) => { const [x, y] = offsets()[i]; g.setAttribute('transform', `translate(${x} ${y})`); });
    }
    full = fit(bounds(), mode === 'outside' && host.clientWidth / Math.max(1, host.clientHeight) > 1.3 ? 0.72 : 0.5);
    if (!anim) setVb(focus ? fit(roomBox(focus)) : full);
  }

  // ------------------------------------------------------------------ room names over the drawing
  function placeTags() {
    if (!tags || !vb) return;
    const cw = host.clientWidth, ch = host.clientHeight, k = cw / vb.w, o = offsets();
    const placed = [...tags.querySelectorAll('[data-room]')].map((t) => {
      const r = ROOMS[t.dataset.room];
      let x, y, fx = 0, fy = 0;
      if (mode === 'outside') [x, y] = Exterior.anchor(r.id);
      else { [x, y] = P(r.at[0] + r.w / 2, r.at[1] + r.d / 2, 0); [fx, fy] = o[r.floor]; }
      t.classList.toggle('behind', mode === 'outside' && Exterior.behind.has(r.id));
      return { t, x: (x + fx - vb.x) * k, y: (y + fy - vb.y) * k, w: t.offsetWidth, h: t.offsetHeight };
    });
    // names stay inside the frame, and don't sit on each other: a name that overlaps one above it moves down
    // (only at rest: during a flight they're hidden anyway)
    if (!anim) {
      const gap = 4;
      for (const p of placed) p.x = Math.min(cw - p.w / 2 - gap, Math.max(p.w / 2 + gap, p.x));
      placed.sort((a, b) => a.y - b.y);
      for (let i = 0; i < placed.length; i++) for (let j = 0; j < i; j++) {
        const a = placed[j], b = placed[i];
        const overlapX = Math.abs(a.x - b.x) < (a.w + b.w) / 2 + gap, dy = b.y - a.y, need = (a.h + b.h) / 2 + gap;
        if (overlapX && dy < need) b.y = a.y + need;
      }
      for (const p of placed) p.y = Math.min(ch - p.h / 2 - gap, Math.max(p.h / 2 + gap, p.y));
    }
    for (const p of placed) p.t.style.transform = `translate(${n3(p.x)}px, ${n3(p.y)}px) translate(-50%, -50%)`;
    if (mode === 'outside') tags.querySelectorAll('.sec-tag').forEach((sec) => {
      const [x, y] = Exterior.anchor(sec.dataset.id);
      sec.style.transform = `translate(${n3(Math.min(cw - sec.offsetWidth / 2 - 4, Math.max(sec.offsetWidth / 2 + 4, (x - vb.x) * k)))}px, ${n3(Math.min(ch - sec.offsetHeight / 2 - 4, (y - vb.y) * k))}px) translate(-50%, -50%)`;
    });
    tags.querySelectorAll('[data-floor]').forEach((t) => {
      const f = FLOORS[t.dataset.floor], [x, y] = P(f.W, f.D, 0), [fx, fy] = o[t.dataset.floor];
      t.style.transform = `translate(${n3((x + fx - vb.x) * k)}px, ${n3((y + fy + 2.2 - vb.y) * k)}px) translate(-50%, 0)`;
    });
  }
  function hover(id) {
    svg.querySelectorAll('.h-room, .x-room').forEach((g) => g.classList.toggle('hover', g.dataset.room === id));
    tags.querySelectorAll('[data-room]').forEach((t) => t.classList.toggle('hover', t.dataset.room === id));
  }

  function mount(el, options = {}) {
    host = el;
    opts = options;
    host.dataset.mode = mode;
    host.innerHTML = `<svg role="img" aria-label="The house">
        <defs>${DEFS}${Exterior.DEFS}<radialGradient id="hn-hglow"><stop offset="0" stop-color="#ffbe6e" stop-opacity="0.85"/><stop offset="0.45" stop-color="#ffa24a" stop-opacity="0.38"/><stop offset="1" stop-color="#ff9a3c" stop-opacity="0"/></radialGradient></defs>
        <g class="x-outside">${Exterior.svg()}</g>
        <g class="x-plans">${FLOORS.map(drawFloor).join('')}</g></svg>
      <div class="house-mode" role="group" aria-label="Show the house">
        <button type="button" data-mode="outside">Outside</button><button type="button" data-mode="plans">Floor plans</button>
      </div>
      <div class="house-tags">
        ${FLOORS.map((f, i) => `<span class="floor-tag" data-floor="${i}">${f.name}</span>`).join('')}
        ${Object.values(ROOMS).filter((r) => !r.passive).map((r) => `<button class="room-tag" type="button" data-room="${r.id}"><b>${r.name}</b> <span data-bind-count></span></button>`).join('')}
        ${Exterior.LIGHTS.map((l) => `<button class="room-tag sec-tag" type="button" role="switch" aria-checked="false" data-id="${l.id}" hidden><span class="sec-dot" aria-hidden="true"></span><b>${l.label}</b> <span data-bind-sec>off</span></button>`).join('')}
      </div>`;
    svg = host.querySelector('svg');
    Exterior.wire(svg);                    // drawn cars if the car pictures are missing
    Iso.pictures(svg);                     // and drawn stand-ins for missing room pictures
    tags = host.querySelector('.house-tags');
    const go = (id) => opts.onRoom && opts.onRoom(id);
    const toggle = (id) => opts.onToggle && opts.onToggle(id);
    svg.addEventListener('click', (e) => {
      const sec = e.target.closest('.x-sec-live');
      if (sec && mode === 'outside') { toggle(sec.dataset.id); return; }
      const h = e.target.closest('.h-hit'); if (h) go(h.dataset.room);
    });
    tags.querySelectorAll('.sec-tag').forEach((t) => t.addEventListener('click', () => toggle(t.dataset.id)));
    svg.addEventListener('pointerover', (e) => hover(e.target.closest('.h-hit')?.dataset.room || null));
    svg.addEventListener('pointerleave', () => hover(null));
    tags.addEventListener('click', (e) => { const t = e.target.closest('.room-tag[data-room]'); if (t) go(t.dataset.room); });
    tags.addEventListener('pointerover', (e) => hover(e.target.closest('.room-tag')?.dataset.room || null));
    tags.addEventListener('focusin', (e) => hover(e.target.closest('.room-tag')?.dataset.room || null));
    tags.addEventListener('focusout', () => hover(null));
    host.querySelector('.house-mode').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); });
    showMode();
    if (window.Daylight) light = Daylight.at(Daylight.now());
    new ResizeObserver(layout).observe(host);
    layout();
    paint();
  }

  // ------------------------------------------------------------------ outside or floor plans
  function showMode() {
    host.dataset.mode = mode;
    svg.setAttribute('aria-label', mode === 'outside' ? 'The house from outside, in its garden' : 'The house: ground floor and first floor');
    host.querySelectorAll('.house-mode [data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  }
  function setMode(m) {
    if (m === mode || anim) return;
    mode = m;
    try { localStorage.setItem(MODE_KEY, m); } catch { /* this visit only */ }
    showMode();
    full = null;
    layout();
    update(outputs);       // tags' labels say which rooms are at the back
  }

  // ------------------------------------------------------------------ state
  function update(list) {
    outputs = list || [];
    if (!svg) return;
    const lit = {}, on = {}, count = {}, shut = {};
    drawAdded();
    for (const o of outputs) {
      const id = roomOf(o), r = ROOMS[id], def = deviceOf(o, r);
      const level = o.kind === 'dimmer' || o.kind === 'rgb' ? (o.level ?? 100) / 100 : 1, isOn = !!o.on && level > 0;
      if (def?.rgb) svg.style.setProperty(`--rgb-${o.id}`, o.color || '#ff4fa3');
      count[id] = (count[id] || 0) + 1;
      if (isOn) on[id] = (on[id] || 0) + 1;
      if (isOn && def?.light) lit[id] = (lit[id] || 0) + (def.weight ?? 1) * level;
      if (def?.curtains && !isOn) shut[id] = 1;            // its curtains are drawn: dark inside, as at night
      svg.querySelectorAll(`.h-room[data-room="${id}"] [data-light="${o.id}"]`).forEach((g) => { g.style.opacity = isOn ? String(0.35 + 0.65 * level) : '0'; g.dataset.on = String(isOn); });
      svg.querySelectorAll(`.h-room[data-room="${id}"] .dev[data-id="${o.id}"], .x-outside .dev[data-id="${o.id}"]`).forEach((g) => { g.dataset.on = String(isOn); });
    }
    // outside: a lit room's windows glow, and throw light on the ground (barely, by day)
    const night = 1 - 0.8 * (light.day ?? 0);
    svg.querySelectorAll('.x-glow, .x-spill').forEach((g) => { const l = lit[g.dataset.room] || 0; g.style.opacity = (l ? Math.min(1, 0.5 + l) * night : 0).toFixed(3); });   // a dimmed lamp still shows
    svg.style.setProperty('--day', String(light.day ?? 0));
    for (const g of svg.querySelectorAll('.h-room')) {
      const id = g.dataset.room, b = 1 - 0.42 * (1 - (light.day ?? 0) * (shut[id] ? 0.15 : 1)) * (1 - Math.min(1, lit[id] || 0));
      g.style.filter = `brightness(${b.toFixed(3)})`;
    }
    // the lights on the front (the security lights, the lamp over the cars): their switches, when the node has them
    for (const secTag of tags.querySelectorAll('.sec-tag')) {
      const sec = outputs.find((o) => o.id === secTag.dataset.id), g = svg.querySelector(`.x-sec[data-id="${secTag.dataset.id}"]`);
      secTag.hidden = !sec;
      g?.classList.toggle('x-sec-live', !!sec);
      if (!sec) continue;
      secTag.dataset.on = String(!!sec.on);
      secTag.setAttribute('aria-checked', String(!!sec.on));
      secTag.querySelector('[data-bind-sec]').textContent = sec.on ? 'on' : 'off';
      secTag.setAttribute('aria-label', `${sec.name}, ${sec.on ? 'on' : 'off'}. Press to switch ${sec.on ? 'off' : 'on'}.`);
    }
    tags.querySelectorAll('.room-tag[data-room]').forEach((t) => {
      const id = t.dataset.room, n = count[id] || 0, k = on[id] || 0;
      t.querySelector('[data-bind-count]').textContent = n ? (k ? `${k} on` : 'all off') : 'no devices';
      t.dataset.on = String(k > 0);
      t.setAttribute('aria-label', `${ROOMS[id].name}${t.classList.contains('behind') ? (id === 'hall' ? ' (inside)' : ' (at the back)') : ''}: ${n ? `${k} of ${n} on` : 'no devices yet'}. Open the room.`);
    });
    placeTags();           // their widths changed with their counts
  }
  // appliances added from the app: their glow on the floor, and what stands on the floor (a lamp, a fan)
  function drawAdded() {
    const added = outputs.filter((o) => o.fixture);
    const key = added.map((o) => `${o.id}:${o.room}:${JSON.stringify(o.fixture)}`).join('|');
    if (key === addedKey) return;
    addedKey = key;
    svg.querySelectorAll('.h-added').forEach((g) => g.remove());
    const ctx = { house: true, H: CUT };
    for (const o of added) {
      const r = ROOMS[roomOf(o)], def = deviceOf(o, r), room = svg.querySelector(`.h-room[data-room="${r.id}"]`);
      if (!def || !room) continue;
      if (def.light && def.glow) {
        const [cx, cy] = P(def.glow[0], def.glow[1]), rr = def.glow[2] * 1.3;
        room.querySelector('.h-glows').insertAdjacentHTML('beforeend', `<g class="h-glow h-added" data-light="${o.id}"><ellipse cx="${n3(cx)}" cy="${n3(cy)}" rx="${n3(rr * C * 1.15)}" ry="${n3(rr * 0.62)}" fill="url(#${def.rgb ? `hn-rgbh-${o.id}` : 'hn-hglow'})"/></g>`);
      }
      const part = def.draw(ctx);
      if (part && part.house) room.insertAdjacentHTML('beforeend', `<g class="dev h-added" data-id="${o.id}">${part.body}</g>`);
    }
  }
  function setDaylight(info) { light = info; if (svg) { paint(); update(outputs); } }
  function paint() {
    if (Math.abs(light.day - paintedDay) > 0.002) { paintedDay = light.day; Iso.paint(svg, light.day); }
    Exterior.paint(svg, light);
  }

  // ------------------------------------------------------------------ the camera
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  function fly(from, to, ms) {
    cancelAnimationFrame(anim);
    return new Promise((done) => {
      if (ms <= 0) { anim = 0; setVb(to); done(); return; }
      const t0 = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - t0) / ms), e = ease(t);
        if (t >= 1) anim = 0;      // landed: the last frame places the names properly (kept in the frame, apart)
        setVb({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e, h: from.h + (to.h - from.h) * e });
        if (t < 1) anim = requestAnimationFrame(step); else done();
      };
      anim = requestAnimationFrame(step);
    });
  }
  function setFocus(id) {
    focus = id;
    host.dataset.focus = id || '';
    const floor = id ? ROOMS[id].floor : null;
    svg.querySelectorAll('.h-room').forEach((g) => g.classList.toggle('dim', !!id && g.dataset.room !== id));
    svg.querySelectorAll('.h-floor').forEach((g, i) => g.classList.toggle('dim', id != null && i !== floor));
    svg.querySelectorAll('.x-room').forEach((g) => g.classList.toggle('focus', g.dataset.room === id));
  }
  function zoomIn(id) {
    if (!svg || !ROOMS[id]) return Promise.resolve();
    layout();
    setFocus(id);
    hover(null);
    return fly(vb || full, fit(roomBox(id)), reduced() ? 0 : 700);
  }
  function zoomOut(id) {
    if (!svg) return Promise.resolve();
    layout();
    if (!id || !ROOMS[id] || reduced()) { setFocus(null); setVb(full); return Promise.resolve(); }
    setFocus(id);
    setVb(fit(roomBox(id)));
    requestAnimationFrame(() => setFocus(null));
    return fly(vb, full, 650);
  }
  function reset() { if (!svg) return; cancelAnimationFrame(anim); anim = 0; setFocus(null); layout(); setVb(full); }

  window.House = { mount, update, setDaylight, zoomIn, zoomOut, reset, setMode, get mode() { return mode; } };
})();
