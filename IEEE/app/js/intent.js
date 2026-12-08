// Understands a typed or spoken command, in the browser, with no network and no model.
// It knows the house from the node's state (each output's id, name, room, kind, on, level), so a new
// appliance can be talked to as soon as it's added. What it can't place it says so, and the app can
// then ask the PC's language model (mock-esp, POST /api/command).
//
//   Intent.parse("dim the nook to 40 and turn off the fan", { outputs, rooms, roomId, now })
//   → { actions: [{ type: 'set', output: 'nook_light', on: true, level: 40 }, { type: 'set', output: 'fan', on: false }],
//       lines: ['Nook LED strip on at 40%', 'Fan off'], reply: null, understood: true }
//
// Actions are the node's own messages: { type: 'set', output, on?, level?, color? } and
// { type: 'automation', automation: { name, when: { at: 'HH:MM' }, then: { output, on } } }.
(() => {
  const NUM = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40,
    fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, first: 1, second: 2, third: 3 };
  const COLORS = { red: '#ff3b30', orange: '#ff8a2a', yellow: '#ffd23f', green: '#34c759', teal: '#35dfc5', cyan: '#32d2ff', blue: '#2f6bff',
    purple: '#8e5cff', violet: '#8e5cff', pink: '#ff5fa2', magenta: '#ff3fd0', white: '#ffffff', warm: '#ffb862', amber: '#ffb000' };
  const GENERIC = new Set(['light', 'lights', 'lamp', 'lamps', 'led', 'leds', 'strip', 'bulb', 'bulbs', 'lighting']);
  const STOP = new Set(['the', 'a', 'an', 'my', 'please', 'in', 'on', 'of', 'to', 'at', 'and', 'for', 'room', 'all']);
  // extra names people use for things in this house (output ids from the node)
  const ALIAS = {
    stair_lights: ['stair lights', 'stairs lights', 'staircase lights', 'step lights', 'steps'],
    nook_light: ['nook', 'reading nook', 'nook light'],
    garage_door: ['garage door', 'garage gate'],
  };
  const ROOM_ALIAS = {
    living: ['living room', 'lounge', 'sitting room', 'living'], dining: ['dining room', 'dining'], kitchen: ['kitchen'],
    garage: ['garage'], hall: ['hall', 'hallway', 'stairs', 'staircase', 'stairway', 'entrance'], landing: ['landing', 'upstairs hall'],
    bed1: ['bedroom 1', 'first bedroom', 'main bedroom', 'master bedroom'], bed2: ['bedroom 2', 'second bedroom', 'attic', 'attic bedroom'],
    bed3: ['bedroom 3', 'third bedroom'], bath: ['bathroom', 'bath', 'toilet'],
  };
  const RISKY = (o) => /garage_door|door|gate/.test(o.id);          // never switched by "everything": only when named
  const isLight = (o) => /light|lamp|strip|led|bulb|pendant/i.test(`${o.id} ${o.name}`) || o.kind === 'dimmer' || o.kind === 'rgb' || o.fixture?.type === 'pendant' || o.fixture?.type === 'lamp' || o.fixture?.type === 'strip';
  const sing = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
  const near = (a, b) => {                                          // one typo allowed in longer words
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  };
  const words = (s) => s.split(/\s+/).filter(Boolean);
  const hasPhrase = (text, phrase) => new RegExp(`(^|\\s)${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`).test(text);

  function normalize(raw) {
    let s = ` ${String(raw).toLowerCase()} `
      .replace(/[’']/g, '').replace(/&/g, ' and ').replace(/(\d)\s*%/g, '$1 percent ')
      .replace(/\ba\.?m\.?\b/g, 'am').replace(/\bp\.?m\.?\b/g, 'pm')
      .replace(/[^a-z0-9:#\s]/g, ' ');
    // number words → digits ("twenty five" → 25, "bedroom two" → bedroom 2)
    s = s.replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\s+(one|two|three|four|five|six|seven|eight|nine)\b/g, (_, t, u) => String(NUM[t] + NUM[u]));
    s = s.replace(/\b(bedroom)\s+(one|two|three)\b/g, (_, b, n) => `${b} ${NUM[n]}`);
    s = s.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)\b/g, (w) => String(NUM[w]));
    s = s.replace(/\ba\s+100\b/g, '100').replace(/\bair\s?con(ditioner|ditioning)?\b|\baircon\b|\ba\s?c\b/g, 'air conditioner');
    return s.replace(/\s+/g, ' ').trim();
  }

  // ------------------------------------------------------------------ what a clause says to do
  function verbOf(c) {
    if (/\b(toggle|flip)\b/.test(c)) return { toggle: true };
    if (/\b(off|kill|shut|stop|disable|deactivate|close)\b/.test(c) || /\bturn (it |them )?out\b/.test(c)) return { on: false };
    if (/\b(dim|dimmer|darker|lower|down|softer)\b/.test(c)) return { rel: -30 };
    if (/\b(brighter|brighten|raise|up|more light)\b/.test(c) && !/\b(light up)\b/.test(c)) return { rel: +30 };
    if (/\b(on|start|enable|activate|open|light up|switch|turn)\b/.test(c)) return { on: true };
    return null;
  }
  function levelOf(c) {
    let m = c.match(/\b(\d{1,3})\s*percent\b/) || c.match(/\b(?:to|at)\s+(\d{1,3})\b(?!\s*(?::|am|pm|o clock|oclock))/);
    if (m && !/\b(at)\s+\d{1,2}\s*$/.test(c.slice(0, m.index + m[0].length)) || (m && /percent/.test(m[0]))) return Math.min(100, Math.max(0, Number(m[1])));
    if (/\bhalf( way| brightness)?\b/.test(c)) return 50;
    if (/\b(full|max|maximum|fully|all the way)\b/.test(c)) return 100;
    if (/\b(lowest|minimum)\b/.test(c)) return 10;
    return null;
  }
  function colorOf(c) {
    const m = c.match(/#[0-9a-f]{6}\b/);
    if (m) return m[0];
    for (const [name, hex] of Object.entries(COLORS)) if (hasPhrase(c, name) && !(name === 'warm' && !/\bwarm (white|light|colou?r)\b/.test(c))) return hex;
    return null;
  }
  // "at 10 pm", "at 22:30", "at noon", "in 20 minutes" → "HH:MM"
  function timeOf(c, now) {
    const pad = (n) => String(n).padStart(2, '0');
    if (/\bat (noon|midday)\b/.test(c)) return '12:00';
    if (/\bat midnight\b/.test(c)) return '00:00';
    if (/\bin (\d{1,3}|an?|half an) (minute|min|hour|hr)s?\b/.test(c)) return 'once';
    const m = c.match(/\b(?:at|by|for) (\d{1,2})(?::(\d{2}))?\s*(am|pm|o clock|oclock|tonight|in the (morning|evening|afternoon|night))?\b/);
    if (!m || (!m[2] && !m[3] && !/\bat \d{1,2}\s*$/.test(c) && !/\bat \d{1,2}\b(?! percent)/.test(c))) return null;
    let h = Number(m[1]); const min = Number(m[2] || 0), suf = m[3] || '';
    if (h > 23 || min > 59) return null;
    if (/pm|evening|night|tonight|afternoon/.test(suf) && h < 12) h += 12;
    if (/am|morning/.test(suf) && h === 12) h = 0;
    return `${pad(h)}:${pad(min)}`;
  }

  // ------------------------------------------------------------------ which things a clause is about
  function roomsIn(c, rooms, roomId) {
    const found = new Set();
    for (const [id, names] of Object.entries({ ...Object.fromEntries(Object.keys(rooms).map((id) => [id, [rooms[id].toLowerCase().replace(/&/g, 'and')]])), ...ROOM_ALIAS })) {
      if (!rooms[id]) continue;
      if ((ROOM_ALIAS[id] || []).concat(rooms[id].toLowerCase().replace(/&/g, 'and')).some((n) => hasPhrase(c, n))) found.add(id);
    }
    if (roomId && /\b(here|this room|in here|this place)\b/.test(c)) found.add(roomId);
    // "bedroom" alone means the bedroom you're in, if you're in one
    return [...found];
  }
  function namedIn(c, outputs) {
    const cw = words(c).map(sing), hits = [];
    for (const o of outputs) {
      const alias = (ALIAS[o.id] || []).some((a) => hasPhrase(c, a));
      const toks = words(o.name.toLowerCase().replace(/[^a-z0-9 ]/g, ' ')).map(sing).filter((t) => !STOP.has(t));
      const distinct = toks.filter((t) => !GENERIC.has(t) && !GENERIC.has(t + 's'));
      const all = toks.length && toks.every((t) => cw.some((w) => near(w, t)));
      const some = distinct.length && distinct.some((t) => cw.some((w) => near(w, t)));
      if (alias || all || some) hits.push({ o, score: (alias ? 3 : 0) + (all ? 2 : 0) + (some ? 1 : 0) });
    }
    const best = Math.max(0, ...hits.map((h) => h.score));
    return hits.filter((h) => h.score === best).map((h) => h.o);
  }

  function resolve(c, ctx, memo) {
    const { outputs, rooms, roomId } = ctx;
    const inRooms = roomsIn(c, rooms, roomId);
    const pronoun = /\b(it|them|those|that|these)\b/.test(c);
    const everything = /\b(everything|all|every)\b/.test(c) && !/\ball the way\b/.test(c.replace(/\ball (the )?lights?\b/, ''));
    const lightsWord = /\b(lights?|lamps?|lighting|bulbs?)\b/.test(c);
    let named = namedIn(c, outputs);
    // a room's name inside an output's name ("Bathroom light") is the room, not a device, unless nothing else fits
    if (named.length && inRooms.length && named.every((o) => inRooms.includes(o.room)) && lightsWord) named = named.filter((o) => isLight(o));
    let pick = [];
    if (named.length) {
      pick = named;
      if (inRooms.length) { const f = pick.filter((o) => inRooms.includes(o.room)); if (f.length) pick = f; }
      if (pick.length > 1 && !everything && !/\b(lights|lamps|both)\b/.test(c)) {
        const sameName = new Set(pick.map((o) => o.name.toLowerCase())).size === 1;
        const here = pick.filter((o) => o.room === roomId);
        if (here.length) pick = here;
        else if (sameName) return { ask: `Which ${pick[0].name.toLowerCase()}? ${pick.map((o) => rooms[o.room] || o.room).join(' or ')}.` };
      }
    } else if (inRooms.length) {
      pick = outputs.filter((o) => inRooms.includes(o.room) && !RISKY(o));
      if (!everything) pick = pick.filter(isLight);
    } else if (pronoun && memo.last?.length) {
      pick = memo.last.map((id) => outputs.find((o) => o.id === id)).filter(Boolean);
    } else if (everything || lightsWord) {
      const scope = roomId && !everything && !/\b(house|home|everywhere)\b/.test(c) ? outputs.filter((o) => o.room === roomId) : outputs;
      pick = scope.filter((o) => !RISKY(o) && (everything && !lightsWord ? true : isLight(o)));
      if (!pick.length && roomId) pick = outputs.filter((o) => !RISKY(o) && isLight(o));
      const kind = /\blamps?\b/.test(c) ? /lamp/ : /\b(strips?|leds?)\b/.test(c) ? /strip|led/ : null;
      if (kind) { const k = pick.filter((o) => kind.test(o.name.toLowerCase())); if (k.length) pick = k; }
      const single = /\b(the|a|that) (light|lamp|bulb|strip)\b/.test(c) && !everything && !/\b(lights|lamps|both)\b/.test(c);
      if (single && pick.length > 1) {
        return { ask: pick.length <= 3 ? `Which one? ${pick.map((o) => `${o.name} (${rooms[o.room] || o.room})`).join(' or ')}.` : 'Which one? Say the room too, like "the kitchen light".' };
      }
    }
    return { pick, inRooms };
  }

  // ------------------------------------------------------------------ questions about the house
  function answer(c, ctx) {
    const { outputs, rooms } = ctx;
    const where = (o) => (rooms[o.room] ? ` (${rooms[o.room]})` : '');
    if (/\b(what|which|anything|whats)\b.*\b(on|running)\b/.test(c) || /\bis anything on\b/.test(c)) {
      const on = outputs.filter((o) => o.on);
      return on.length ? `On: ${on.map((o) => `${o.name}${where(o)}${o.level != null && o.kind !== 'switch' ? ` ${o.level}%` : ''}`).join(', ')}.` : 'Everything is off.';
    }
    const { pick } = resolve(c, ctx, {});
    if (pick?.length) return pick.map((o) => `${o.name}${where(o)} is ${o.on ? `on${o.level != null && o.kind !== 'switch' ? ` at ${o.level}%` : ''}` : 'off'}.`).join(' ');
    return null;
  }

  // ------------------------------------------------------------------ the whole command
  const memo = { last: null };
  function parse(text, ctx) {
    const now = ctx.now || new Date();
    const c0 = normalize(text);
    const out = { actions: [], lines: [], reply: null, understood: false, partial: false };
    if (!c0) return out;
    if (/^(is|are|what|which|whats|anything|how many)\b/.test(c0) || /\?\s*$/.test(String(text))) {
      out.reply = answer(c0, ctx); out.understood = !!out.reply; return out;
    }
    if (/\b(good ?night|going to (bed|sleep)|bed ?time|leaving|im (out|off|leaving)|goodbye)\b/.test(c0)) {
      const lights = ctx.outputs.filter((o) => o.on && !RISKY(o) && isLight(o));
      for (const o of lights) { out.actions.push({ type: 'set', output: o.id, on: false }); out.lines.push(`${o.name} off`); }
      out.reply = lights.length ? (/(night|bed|sleep)/.test(c0) ? 'Good night.' : 'See you later.') : 'Everything is already off.';
      out.understood = true; return out;
    }

    // split into clauses; a clause with no verb carries on the one before ("turn on the fan and the lamp")
    const parts = c0.split(/\s*(?:,|;|\band then\b|\bthen\b|\balso\b|\band\b)\s*/).filter(Boolean);
    let carry = null, carryLevel = null, carryColor = null;
    const seen = new Map();
    for (const raw of parts) {
      let c = raw, except = [];
      const ex = c.match(/\b(?:except|but not|apart from|other than|besides)\b(.*)$/);
      if (ex) { c = c.slice(0, ex.index); except = namedIn(ex[1], ctx.outputs).concat(ctx.outputs.filter((o) => roomsIn(ex[1], ctx.rooms, ctx.roomId).includes(o.room))).map((o) => o.id); }
      const verb = verbOf(c) || carry;
      const level = levelOf(c) ?? (verbOf(c) ? null : carryLevel);
      const color = colorOf(c) ?? (verbOf(c) ? null : carryColor);
      const at = timeOf(c, now);
      const r = resolve(c, ctx, memo);
      if (verb) { carry = verb; carryLevel = level; carryColor = color; }
      if (r.ask) { out.reply = r.ask; out.partial = true; continue; }
      let pick = r.pick.filter((o) => !except.includes(o.id));
      if (verb?.rel && level == null && pick.length === 1 && pick[0].kind !== 'dimmer' && pick[0].kind !== 'rgb' && (verb.rel < 0 || pick[0].on)) {
        out.reply = `${pick[0].name} only switches on and off.`; out.understood = true; continue;
      }
      if (verb?.rel && level == null && pick.length > 1) {
        const dims = pick.filter((o) => (o.kind === 'dimmer' || o.kind === 'rgb') && (o.on || verb.rel > 0));
        pick = verb.rel < 0 ? dims : pick.filter((o) => dims.includes(o) || !o.on);
        if (!pick.length) { out.reply = verb.rel < 0 ? 'Nothing that’s on there can be dimmed.' : 'Those are already as bright as they go.'; out.understood = true; continue; }
      }
      if (at === 'once') { out.reply = 'The node can’t do one-off timers yet, only a time every day. Say “turn it on at 9:30 pm” for a daily schedule.'; out.understood = true; continue; }
      if (!pick.length || (!verb && level == null && color == null)) { out.partial = true; continue; }
      carry = verb; carryLevel = level; carryColor = color;
      memo.last = pick.map((o) => o.id);

      for (const o of pick) {
        const dimmable = o.kind === 'dimmer' || o.kind === 'rgb';
        let patch;
        if (verb?.toggle) patch = { on: !o.on };
        else if (verb?.rel) {
          if (!dimmable) patch = { on: verb.rel > 0 ? true : o.on };
          else patch = { on: true, level: level ?? Math.min(100, Math.max(10, (o.on ? o.level ?? 100 : verb.rel > 0 ? 0 : 100) + verb.rel)) };
        } else patch = { on: verb ? verb.on : true };
        if (patch.on !== false && level != null && dimmable && !verb?.rel) patch.level = Math.max(level, 1);
        if (patch.on !== false && level === 0) patch = { on: false };
        if (color && o.kind === 'rgb' && patch.on !== false) patch.color = color;

        if (at) {
          const automation = { name: `${o.name} ${patch.on ? 'on' : 'off'} at ${at}`, when: { at }, then: { output: o.id, on: patch.on !== false } };
          out.actions.push({ type: 'automation', automation });
          out.lines.push(`${o.name} ${patch.on !== false ? 'on' : 'off'} every day at ${at}`);
        } else {
          seen.set(o.id, { type: 'set', output: o.id, ...patch });
        }
      }
    }
    for (const a of seen.values()) {
      const o = ctx.outputs.find((x) => x.id === a.output);
      out.actions.push(a);
      const door = RISKY(o);
      out.lines.push(`${o.name} ${door ? (a.on === false ? 'closing' : 'opening') : a.on === false ? 'off' : a.color ? `on, ${Object.entries(COLORS).find(([, h]) => h === a.color)?.[0] || a.color}` : a.level != null ? `on at ${a.level}%` : 'on'}`);
    }
    out.understood = out.actions.length > 0 || (!!out.reply && !out.partial);
    return out;
  }

  window.Intent = { parse, normalize };
})();
