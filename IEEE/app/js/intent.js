// Understands a typed or spoken command, in the browser, with no network and no model.
// It knows the house from the node's state (each output's id, name, room, kind, on, level), so a new
// appliance can be talked to as soon as it's added. What it can't place it says so, and the app can
// then ask the PC's language model (mock-esp, POST /api/command).
//
//   Intent.parse("dim the nook to 40 and turn off the fan", { outputs, rooms, roomId, now, sensors })
//   → { actions: [{ type: 'set', output: 'nook_light', on: true, level: 40 }, { type: 'set', output: 'fan', on: false }],
//       lines: ['Nook LED strip on at 40%', 'Fan off'], reply: null, understood: true }
//
// Actions are the node's own messages: { type: 'set', output, on?, level?, color?, tone? } and
// { type: 'automation', automation: { name, when: { at: 'HH:MM' }, then: { output, on } } }.
(() => {
  const NUM = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40,
    fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, first: 1, second: 2, third: 3 };
  const COLORS = { red: '#ff3b30', orange: '#ff8a2a', yellow: '#ffd23f', green: '#34c759', teal: '#35dfc5', cyan: '#32d2ff', blue: '#2f6bff',
    purple: '#8e5cff', violet: '#8e5cff', pink: '#ff5fa2', magenta: '#ff3fd0', white: '#ffffff', warm: '#ffb862', amber: '#ffb000' };
  const GENERIC = new Set(['light', 'lights', 'lamp', 'lamps', 'led', 'leds', 'strip', 'bulb', 'bulbs', 'lighting']);
  const STOP = new Set(['the', 'a', 'an', 'my', 'please', 'in', 'on', 'of', 'to', 'at', 'and', 'for', 'room', 'all']);
  // extra names people use for things in this house (output ids from the node). The board's own voice phrases
  // (`say` in firmware/home-node-s3/main/board.h) are here too, so a typed command does what the spoken one does.
  // An alias made only of generic words ("lamp") counts for less than a name, and only outside other rooms.
  const ALIAS = {
    lamp: ['lamp', 'surround lighting', 'surround lights', 'surround light'],
    stair_lights: ['stair lights', 'stair light', 'stairs lights', 'staircase lights', 'step lights', 'steps', 'stairs', 'staircase'],
    nook_light: ['nook light', 'nook strip', 'nook led strip', 'nook led', 'nook leds', 'nook led light'],
    nook_lamps: ['reading lights', 'reading light', 'reading lamps', 'reading lamp', 'nook lamps', 'nook lamp', 'wall lights', 'sconces'],
    rgb: ['mood light', 'mood lamp', 'rgb light', 'rgb led'],
    carport_light: ['carport lamp', 'carport light', 'carport lights', 'carport security lamp', 'carport floodlight', 'security lamp',
      'cars', 'lamp over the cars', 'light over the cars', 'lights over the cars', 'car park light', 'carport'],
    garage_door: ['garage door', 'garage gate'],
    curtains: ['curtains', 'curtain', 'drapes', 'window curtains'],
  };
  // a part of a room with lights of its own: "the nook" is every light in it, "the nook light" only the strip
  const ZONES = {
    nook: { ids: /^nook_/, names: ['nook', 'reading nook', 'under the stairs', 'under the stair', 'under stairs', 'under stair', 'understairs',
      'under the staircase', 'hangout', 'hang out', 'hangout zone', 'hang out zone', 'hangout area', 'hang out area', 'hangout spot', 'hang out spot',
      'chill zone', 'chill out zone', 'chillout zone'] },
  };
  const ROOM_ALIAS = {
    living: ['living room', 'lounge', 'sitting room', 'living'], dining: ['dining room', 'dining'], kitchen: ['kitchen'],
    outside: ['outside', 'outdoors', 'garden', 'yard', 'driveway', 'drive', 'front of the house'], garage: ['garage'], hall: ['hall', 'hallway', 'stairs', 'staircase', 'stairway', 'entrance'], landing: ['landing', 'upstairs hall'],
    bed1: ['bedroom 1', 'first bedroom', 'main bedroom', 'master bedroom'], bed2: ['bedroom 2', 'second bedroom', 'attic', 'attic bedroom'],
    bed3: ['bedroom 3', 'third bedroom'], bath: ['bathroom', 'bath', 'toilet'],
  };
  const RISKY = (o) => /garage_door|door|gate|curtain/.test(o.id) || o.fixture?.type === 'curtains';          // never switched by "everything": only when named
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
  // a light with colour tones (the 3-tone bulb): warm, neutral or cool white, warmer/cooler, or the next one
  const TONE_ORDER = ['warm', 'neutral', 'cool'];                 // warm → cool, for "warmer" and "cooler"
  const BULB_NEXT = { cool: 'warm', warm: 'neutral', neutral: 'cool' };   // the order the bulb steps through them
  function toneOf(c) {
    if (/\b(warmer|less (cool|cold|white|blue))\b/.test(c)) return { rel: -1 };
    if (/\b(cooler|colder|whiter|bluer|less warm|less yellow)\b/.test(c)) return { rel: +1 };
    if (/\b(neutral|natural|in ?between|middle|medium|normal) ?(white|light|colou?r|tone)?\b/.test(c)) return { tone: 'neutral' };
    if (/\b(warm|yellow(ish)?|cosy|cozy|soft white|candle ?light|evening)\b/.test(c)) return { tone: 'warm' };
    if (/\b(cool|cold|daylight|day light|bright white|blue(ish)?|white)\b/.test(c)) return { tone: 'cool' };
    if (/\b(change|switch|next|cycle|another|different|other)\b.*\b(colou?r|tone|shade|texture)\b|\b(colou?r|tone)\b.*\b(change|next)\b/.test(c)) return { next: true };
    return null;
  }
  const toneFor = (o, t) => (t.tone ? t.tone : t.next ? BULB_NEXT[o.tone || 'cool']
    : TONE_ORDER[Math.min(2, Math.max(0, TONE_ORDER.indexOf(o.tone || 'cool') + t.rel))]);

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
  // the outputs a clause names, best match only; .best is how well (alias 3, every word of the name 2, a word of it 1)
  function namedIn(c, outputs, roomId = null, zonePhrases = []) {
    const cw = words(c).map(sing), hits = [];
    for (const o of outputs) {
      let alias = 0;
      for (const a of ALIAS[o.id] || []) {
        if (!hasPhrase(c, a) || zonePhrases.some((z) => hasPhrase(z, a))) continue;   // "under the stairs" isn't "the stairs"
        const weak = words(a).every((w) => GENERIC.has(w));          // "lamp": what a lamp in the room you're in is called too
        if (weak && roomId && roomId !== o.room) continue;
        alias = Math.max(alias, weak ? 1.5 : 3);
      }
      const toks = words(o.name.toLowerCase().replace(/[^a-z0-9 ]/g, ' ')).map(sing).filter((t) => !STOP.has(t));
      const distinct = toks.filter((t) => !GENERIC.has(t) && !GENERIC.has(t + 's'));
      const all = toks.length && toks.every((t) => cw.some((w) => near(w, t)));
      const some = distinct.length && distinct.some((t) => cw.some((w) => near(w, t)));
      if (alias || all || some) hits.push({ o, score: alias + (all ? 2 : 0) + (some ? 1 : 0) });
    }
    const best = Math.max(0, ...hits.map((h) => h.score));
    return Object.assign(hits.filter((h) => h.score === best).map((h) => h.o), { best });
  }
  // the zone a clause is about ("under the stairs"): its outputs, and the phrases that named it; null when none
  function zoneIn(c, outputs) {
    for (const z of Object.values(ZONES)) {
      const said = z.names.filter((n) => hasPhrase(c, n));
      const outs = outputs.filter((o) => z.ids.test(o.id));
      if (said.length && outs.length) return Object.assign(outs, { said });
    }
    return null;
  }
  // a room's main light: "the kitchen light" is kitchen_light, "the living room light" the ceiling light
  const isMain = (o) => o.id === `${o.room}_light` || (o.id === 'light' && o.room === 'living');

  function resolve(c, ctx, memo) {
    const { outputs, rooms, roomId } = ctx;
    const inRooms = roomsIn(c, rooms, roomId);
    const pronoun = /\b(it|them|those|that|these)\b/.test(c);
    const everything = /\b(everything|all|every)\b/.test(c) && !/\ball the way\b/.test(c.replace(/\ball (the )?lights?\b/, ''));
    const lightsWord = /\b(lights?|lamps?|lighting|bulbs?)\b/.test(c);
    const zone = zoneIn(c, outputs);
    let named = namedIn(c, outputs, roomId, zone?.said);
    if (zone && named.best < 2) named = [];          // "the nook": all of it, not only the strip with "nook" in its name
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
    } else if (zone) {
      pick = zone.filter((o) => !RISKY(o) && (everything || isLight(o)));
    } else if (inRooms.length) {
      pick = outputs.filter((o) => inRooms.includes(o.room) && !RISKY(o));
      if (!everything) pick = pick.filter(isLight);
      // one light ("the bedroom 2 light"): the room's main light, when it has one
      if (!everything && /\blight\b/.test(c) && !/\b(lights|lamps?|lighting|both)\b/.test(c)) {
        const main = pick.filter(isMain);
        if (main.length) pick = main;
      }
    } else if (pronoun && memo.last?.length) {
      pick = memo.last.map((id) => outputs.find((o) => o.id === id)).filter(Boolean);
    } else if (everything || lightsWord) {
      const scope = roomId && !everything && !/\b(house|home|everywhere)\b/.test(c) ? outputs.filter((o) => o.room === roomId) : outputs;
      pick = scope.filter((o) => !RISKY(o) && (everything && !lightsWord ? true : isLight(o)));
      if (!pick.length && roomId) pick = outputs.filter((o) => !RISKY(o) && isLight(o));
      const kind = /\blamps?\b/.test(c) ? /lamp/ : /\b(strips?|leds?)\b/.test(c) ? /strip|led/ : null;
      if (kind) { const k = pick.filter((o) => kind.test(o.name.toLowerCase())); if (k.length) pick = k; }
      const single = /\b(the|a|that) (light|lamp|bulb|strip)\b/.test(c) && !everything && !/\b(lights|lamps|both)\b/.test(c);
      const main = pick.filter(isMain);
      if (single && pick.length > 1 && main.length === 1 && /\blight\b/.test(c)) pick = main;   // "the light" in the living room: its ceiling light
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
    // the board's own questions ("Hey Nova, what is the temperature", "how bright is it"), answered the same way
    if (/\b(temperature|how (hot|warm|cold))\b/.test(c)) {
      const t = ctx.sensors?.ok !== false ? ctx.sensors?.temperature_c : null;
      return Number.isFinite(t) ? `It’s ${Math.round(t * 10) / 10} °C${Number.isFinite(ctx.sensors.humidity_pct) ? `, ${Math.round(ctx.sensors.humidity_pct)}% humidity` : ''}.`
        : 'The node has no temperature sensor.';
    }
    if (/\bhow (bright|dark|lit)\b|\blight level\b|\bhow much light\b/.test(c)) {
      const lights = outputs.filter((o) => isLight(o) && !RISKY(o)), on = lights.filter((o) => o.on);
      if (!lights.length) return 'There are no lights to measure.';
      const pct = Math.round(on.reduce((sum, o) => sum + (o.kind === 'switch' ? 100 : o.level ?? 100), 0) / lights.length);
      return `The house is lit to ${pct}%: ${on.length} of ${lights.length} lights on.`;
    }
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
    if (/^(is|are|what|which|whats|anything|how)\b/.test(c0) || /\?\s*$/.test(String(text))) {
      out.reply = answer(c0, ctx); out.understood = !!out.reply; return out;
    }
    // the board's phrases for fun: they switch nothing there either, so here they only get an answer
    if (/^(thank you|thanks|cheers)\b/.test(c0)) { out.reply = 'Anytime.'; out.understood = true; return out; }
    if (/^good morning\b/.test(c0)) { out.reply = 'Good morning.'; out.understood = true; return out; }
    if (/\b(party mode|(start|stop|end) the party|party time)\b/.test(c0)) {
      out.reply = 'Party mode runs on the board: say “Hey Nova, start the party” (or “stop the party”), or hold its BOOT button for a second.';
      out.understood = true; return out;
    }
    if (/\b(good ?night|going to (bed|sleep)|bed ?time|leaving|im (out|off|leaving)|goodbye)\b/.test(c0)) {
      const lights = ctx.outputs.filter((o) => o.on && !RISKY(o) && isLight(o));
      for (const o of lights) { out.actions.push({ type: 'set', output: o.id, on: false }); out.lines.push(`${o.name} off`); }
      out.reply = lights.length ? (/(night|bed|sleep)/.test(c0) ? 'Good night.' : 'See you later.') : 'Everything is already off.';
      out.understood = true; return out;
    }

    // split into clauses; a clause with no verb carries on the one before ("turn on the fan and the lamp")
    const parts = c0.split(/\s*(?:,|;|\band then\b|\bthen\b|\balso\b|\band\b)\s*/).filter(Boolean);
    let carry = null, carryLevel = null, carryColor = null, carryTone = null;
    const toneLights = ctx.outputs.filter((o) => o.tones);
    const seen = new Map();
    for (const raw of parts) {
      let c = raw, except = [];
      const ex = c.match(/\b(?:except|but not|apart from|other than|besides)\b(.*)$/);
      if (ex) {
        c = c.slice(0, ex.index);
        const exZone = zoneIn(ex[1], ctx.outputs), exNamed = namedIn(ex[1], ctx.outputs, ctx.roomId, exZone?.said);
        except = (exZone && exNamed.best < 2 ? exZone : exNamed).concat(exZone ? [] : ctx.outputs.filter((o) => roomsIn(ex[1], ctx.rooms, ctx.roomId).includes(o.room))).map((o) => o.id);
      }
      const verb = verbOf(c) || carry;
      const level = levelOf(c) ?? (verbOf(c) ? null : carryLevel);
      const color = colorOf(c) ?? (verbOf(c) ? null : carryColor);
      const tone = toneLights.length ? toneOf(c) ?? (verbOf(c) ? null : carryTone) : null;
      const at = timeOf(c, now);
      const r = resolve(c, ctx, memo);
      if (verb) { carry = verb; carryLevel = level; carryColor = color; carryTone = tone; }
      if (r.ask && !tone) { out.reply = r.ask; out.partial = true; continue; }
      let pick = (r.ask ? [] : r.pick).filter((o) => !except.includes(o.id));
      if (tone && !(verb && verb.on === false)) {   // a tone: the light(s) that have tones, named or not
        const named = pick.filter((o) => o.tones);
        if (named.length || !pick.some((o) => o.kind === 'rgb')) pick = named.length ? named : toneLights;
      }
      if (verb?.rel && level == null && pick.length === 1 && pick[0].kind !== 'dimmer' && pick[0].kind !== 'rgb' && (verb.rel < 0 || pick[0].on)) {
        out.reply = `${pick[0].name} only switches on and off.`; out.understood = true; continue;
      }
      if (verb?.rel && level != null && pick.length > 1 && pick.some((o) => o.kind === 'dimmer' || o.kind === 'rgb')) {
        pick = pick.filter((o) => o.kind === 'dimmer' || o.kind === 'rgb');   // "dim the nook to 40": the ones that dim
      }
      if (verb?.rel && level == null && pick.length > 1) {
        const dims = pick.filter((o) => (o.kind === 'dimmer' || o.kind === 'rgb') && (o.on || verb.rel > 0));
        pick = verb.rel < 0 ? dims : pick.filter((o) => dims.includes(o) || !o.on);
        if (!pick.length) { out.reply = verb.rel < 0 ? 'Nothing that’s on there can be dimmed.' : 'Those are already as bright as they go.'; out.understood = true; continue; }
      }
      if (at === 'once') { out.reply = 'The node can’t do one-off timers yet, only a time every day. Say “turn it on at 9:30 pm” for a daily schedule.'; out.understood = true; continue; }
      if (!pick.length || (!verb && level == null && color == null && tone == null)) { out.partial = true; continue; }
      carry = verb; carryLevel = level; carryColor = color; carryTone = tone;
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
        if (tone && o.tones && patch.on !== false) patch.tone = toneFor(o, tone);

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
      out.lines.push(`${o.name} ${door ? (a.on === false ? 'closing' : 'opening') : a.on === false ? 'off' : a.tone ? `on, ${a.tone} white` : a.color ? `on, ${Object.entries(COLORS).find(([, h]) => h === a.color)?.[0] || a.color}` : a.level != null ? `on at ${a.level}%` : 'on'}`);
    }
    out.understood = out.actions.length > 0 || (!!out.reply && !out.partial);
    return out;
  }

  window.Intent = { parse, normalize };
})();
