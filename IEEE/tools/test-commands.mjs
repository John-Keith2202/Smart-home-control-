#!/usr/bin/env node
// Checks that the app and the ESP32 (HomeNode S3) agree, and that every command does what it should.
//
//   node tools/test-commands.mjs          exits 1 if anything fails (warnings don't)
//
// What it reads: the board's outputs and voice phrases (firmware/home-node-s3/main/board.h, main.cpp), the mock's
// house (mock-esp/server.mjs), and the app's own code, run as it is in the browser (app/js/iso.js, rooms.js,
// intent.js) plus the tables in app.js. Then:
//   1. the board's outputs: each one is drawn in its room in the app, in a room both sides know, of the same kind as
//      the mock's output with that id
//   2. the lists both sides keep: rooms, fixture types, what a phrase "does" (the app's Voice block has a heading
//      for each), a glyph for each output, a matrix picture for each room
//   3. every phrase the board listens for, typed into the app's command box, does what the board does with it
//   4. a table of typed commands on the mock's whole house, each with the actions it must give
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FW = 'firmware/home-node-s3/main';
let failed = 0, warned = 0, passed = 0;
const fail = (msg) => { failed++; console.log(`  FAIL  ${msg}`); };
const warn = (msg) => { warned++; console.log(`  warn  ${msg}`); };
const ok = (cond, msg) => (cond ? passed++ : fail(msg));
const section = (t) => console.log(`\n${t}`);

// ------------------------------------------------------------------ the app, as the browser runs it
const sandbox = vm.createContext({ matchMedia: () => ({ matches: false }), console });
const win = sandbox.window = sandbox;             // in the browser, window is the global object
for (const f of ['app/js/iso.js', 'app/js/rooms.js', 'app/js/exterior.js', 'app/js/intent.js']) vm.runInContext(read(f), sandbox, { filename: f });
const { Rooms, Intent, Exterior } = win;
const appJs = read('app/js/app.js');
const objKeys = (src, name) => {
  const m = src.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\};`));
  return m ? [...m[1].matchAll(/(?:^|[,{\s])([a-z_0-9]+):/g)].map((x) => x[1]) : [];
};
const DOES = objKeys(appJs, 'DOES'), GLYPH_FOR = objKeys(appJs, 'GLYPH_FOR'), FIXTURE_GLYPH = objKeys(appJs, 'FIXTURE_GLYPH');

// ------------------------------------------------------------------ the ESP32: board.h and main.cpp
const boardH = read(`${FW}/board.h`), mainCpp = read(`${FW}/main.cpp`), matrixH = read(`${FW}/matrix.h`);
const cfg = boardH.match(/OUTPUTS_CONFIG\[\] = \{([\s\S]*?)\n\};/)[1];
const KIND = { KIND_SWITCH: 'switch', KIND_DIMMER: 'dimmer', KIND_RGB: 'rgb' };
const board = [...cfg.matchAll(/\{\s*"([^"]+)",\s*"([^"]+)",\s*(KIND_\w+),\s*(\w+),\s*(\w+),\s*"([^"]+)",\s*(?:"([^"]*)"|nullptr),\s*(true|false),\s*(\d+)\s*\}/g)]
  .map((m) => ({ id: m[1], name: m[2], kind: KIND[m[3]], room: m[6], say: m[7] || null, on: false, ...(m[3] !== 'KIND_SWITCH' ? { level: Number(m[9]) || 100 } : {}) }));
const strList = (src, name) => [...(src.match(new RegExp(`${name}\\[\\] = \\{([^}]*)\\}`))?.[1] || '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
const FW_ROOMS = strList(mainCpp, 'ROOM_IDS'), FW_FIXTURES = strList(mainCpp, 'FIXTURE_TYPES');
const BUTTON_OUTPUT = Number(boardH.match(/BUTTON_OUTPUT = (\d+)/)[1]);
// the fixed phrases of buildCommands(): add(<command>, "<phrase>")
const fixed = [...mainCpp.matchAll(/add\((CMD_\w+|2 \* BUTTON_OUTPUT(?: \+ 1)?), "([^"]+)"\)/g)].map((m) => ({ cmd: m[1], phrase: m[2] }));
// what commandDoes() can answer
const fwDoes = [...new Set([...(mainCpp.match(/static const char\* commandDoes[\s\S]*?\n\}/)?.[0] || '').matchAll(/"(\w+)"/g)].map((m) => m[1]))];

// commandDoes() itself, run as JavaScript (its body is plain C: ifs, ==, %, returns), with main.cpp's command ids
const MAX_OUTPUTS = board.length + Number(boardH.match(/#define MAX_ADDED (\d+)/)[1]);
const cmdIds = [...mainCpp.matchAll(/static const int ((?:CMD_\w+ = [^,;]+[,;]\s*)+)/g)].map((m) => m[1]).join(' ').replace(/;/g, ',');
const fwCommandDoes = new Function('MAX_OUTPUTS', 'BUTTON_OUTPUT', `const ${cmdIds.replace(/,\s*$/, '')};
  const ids = { ${[...cmdIds.matchAll(/(CMD_\w+) =/g)].map((m) => m[1]).join(', ')} };
  function commandDoes(id) ${mainCpp.match(/static const char\* commandDoes\(int id\) (\{[\s\S]*?\n\})/)[1]}
  return { commandDoes, ids };`)(MAX_OUTPUTS, BUTTON_OUTPUT);
const cmdId = (cmd) => cmd.startsWith('CMD_') ? fwCommandDoes.ids[cmd] : 2 * BUTTON_OUTPUT + (cmd.endsWith('+ 1') ? 1 : 0);

// the firmware's isLight(), for an output of board.h (main.cpp: not a fan, hood, kettle, garage door or air conditioner)
const fwIsLight = (o) => o.kind !== 'switch' || !(['fan', 'hood', 'kettle', 'garage_door'].includes(o.id) || /_ac$/.test(o.id));

// the mock's house
const mockSrc = read('mock-esp/server.mjs');
const mockHouse = mockSrc.match(/const outputs = \(VOICE[\s\S]*?\n  : \[([\s\S]*?)\n    \]\)/)[1];   // the house, not the voice-light profile
const mock = [...mockHouse.matchAll(/\{ id: '([^']+)', name: '([^']+)', kind: '(\w+)'[^}]*room: '(\w+)'[^}]*\}/g)]
  .map((m) => ({ id: m[1], name: m[2], kind: m[3], room: m[4], on: false, ...(m[3] !== 'switch' ? { level: 60 } : {}) }));
const MOCK_ROOMS = [...(mockSrc.match(/const ROOM_IDS = \[([^\]]*)\]/)?.[1] || '').matchAll(/'([^']+)'/g)].map((m) => m[1]);

const roomNames = { ...Object.fromEntries(Object.entries(Rooms.ROOMS).map(([id, r]) => [id, r.name])), outside: 'Outside' };
const parse = (text, outputs, roomId = null) => Intent.parse(text, { outputs, rooms: roomNames, roomId, now: new Date(2026, 0, 1, 12) });
const fmt = (acts) => acts.map((a) => a.type === 'set' ? `${a.output}:${a.on === false ? 'off' : 'on'}${a.level != null ? `@${a.level}` : ''}${a.color ? ` ${a.color}` : ''}`
  : `every day ${a.automation.when.at} ${a.automation.then.output}:${a.automation.then.on ? 'on' : 'off'}`).sort().join(' ');

// ------------------------------------------------------------------ 1. the board's outputs, in the app
section(`1. board.h's ${board.length} outputs, in the app`);
ok(board.length >= 10, `read only ${board.length} outputs from board.h`);
for (const o of board) {
  const r = Rooms.ROOMS[o.room], ext = o.room === 'outside' && Exterior.LIGHTS.find((l) => l.id === o.id);
  if (o.room === 'outside') ok(ext, `${o.id}: outside, but exterior.js doesn't draw it on the front (Exterior.LIGHTS)`);
  else {
    ok(r && FW_ROOMS.includes(o.room), `${o.id}: room "${o.room}" isn't one the app and the firmware both know`);
    ok(o.kind === 'rgb' || (r && r.devices[o.id]), `${o.id}: the app has no drawing for it in ${o.room} (rooms.js devices)`);
  }
  ok(o.kind === 'rgb' || GLYPH_FOR.includes(o.id), `${o.id}: no glyph in app.js GLYPH_FOR (its card shows a plain bulb)`);
  if (r?.devices[o.id]) ok(r.devices[o.id].label === o.name, `${o.id}: the app calls it "${r.devices[o.id].label}", board.h "${o.name}"`);
  const m = mock.find((x) => x.id === o.id);
  if (!m) warn(`${o.id}: not in the mock's house, so it can't be tried without the board`);
  else {
    ok(m.room === o.room, `${o.id}: room ${o.room} on the board, ${m.room} in the mock`);
    ok(m.name === o.name, `${o.id}: "${o.name}" on the board, "${m.name}" in the mock`);
    if (m.kind !== o.kind) warn(`${o.id}: ${o.kind} on the board, ${m.kind} in the mock (the app handles both)`);
  }
  if (o.say) ok(/^[a-z]+( [a-z]+)*$/.test(o.say), `${o.id}: say "${o.say}" must be lower-case words only (MultiNet spells words)`);
}

// ------------------------------------------------------------------ 2. the lists both sides keep
section('2. lists the app and the firmware share');
const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
ok(same(FW_ROOMS, Rooms.ORDER), `rooms: firmware ${FW_ROOMS} / app ${Rooms.ORDER}`);
ok(same(MOCK_ROOMS, FW_ROOMS), `rooms: mock ${MOCK_ROOMS} / firmware ${FW_ROOMS}`);
ok(same(FW_FIXTURES, Object.keys(Rooms.FIXTURES)), `fixture types: firmware ${FW_FIXTURES} / app ${Object.keys(Rooms.FIXTURES)}`);
ok(Object.keys(Rooms.FIXTURES).every((t) => FIXTURE_GLYPH.includes(t)), 'every fixture type has a glyph (app.js FIXTURE_GLYPH)');
ok(fwDoes.length >= 4, `read only ${fwDoes} from commandDoes()`);
for (const d of fwDoes) ok(DOES.includes(d), `commandDoes() says "${d}", but the app's Voice block has no heading for it (app.js DOES)`);
for (const r of FW_ROOMS) ok(new RegExp(`room, "${r}"\\)|room\\[3\\]|"${r.slice(0, 3)}", 3`).test(matrixH) || r.startsWith('bed'), `matrix.h has no picture for room ${r}`);
for (const id of ['nook', 'stair', 'carport']) ok(matrixH.includes(`strstr(id, "${id}")`), `matrix.h has no picture for the ${id} lights`);

// ------------------------------------------------------------------ 3. every phrase the board knows, typed into the app
section('3. the board\'s voice phrases, typed into the app');
const all = (on) => board.map((o) => ({ ...o, on }));
const phrases = [];
for (const o of board) if (o.say) phrases.push({ text: `turn on the ${o.say}`, does: 'on', want: [`${o.id}:on`] }, { text: `turn off the ${o.say}`, does: 'off', want: [`${o.id}:off`] });
const lights = board.filter(fwIsLight).map((o) => o.id);
const bOut = board[BUTTON_OUTPUT].id;
const FIXED = {   // what runCommand() / drainEvents() do with each command, and how the app should take it
  '2 * BUTTON_OUTPUT': { does: 'on', want: [`${bOut}:on`], room: board[BUTTON_OUTPUT].room },
  '2 * BUTTON_OUTPUT + 1': { does: 'off', want: [`${bOut}:off`], room: board[BUTTON_OUTPUT].room },
  CMD_ALL_ON: { does: 'on', want: lights.map((id) => `${id}:on`) },
  CMD_ALL_OFF: { does: 'off', want: lights.map((id) => `${id}:off`), state: true },
  CMD_GOOD_NIGHT: { does: 'off', want: lights.map((id) => `${id}:off`), state: true },
  CMD_PARTY_ON: { does: 'fun', reply: true }, CMD_PARTY_OFF: { does: 'fun', reply: true },
  CMD_GOOD_MORNING: { does: 'fun', reply: true }, CMD_THANKS: { does: 'fun', reply: true },
  CMD_TEMPERATURE: { does: 'ask', reply: true }, CMD_BRIGHTNESS: { does: 'ask', reply: true },
  CMD_CONNECT: { does: 'ask', reply: true },          // joins the Wi-Fi again, then the matrix shows the address
};
for (const f of fixed) {
  const e = FIXED[f.cmd];
  if (!e) { fail(`main.cpp has "${f.phrase}" (${f.cmd}), which this check doesn't know: add it to FIXED`); continue; }
  phrases.push({ text: f.phrase, ...e });
  ok(fwCommandDoes.commandDoes(cmdId(f.cmd)) === e.does, `"${f.phrase}": commandDoes() tells the app "${fwCommandDoes.commandDoes(cmdId(f.cmd))}", but it ${e.does === 'fun' ? 'switches nothing' : e.does === 'ask' ? 'is a question' : `switches ${e.does}`}`);
}
board.forEach((o, slot) => { if (o.say) for (const [k, d] of [[0, 'on'], [1, 'off']]) ok(fwCommandDoes.commandDoes(2 * slot + k) === d, `"turn ${d} the ${o.say}": commandDoes() says ${fwCommandDoes.commandDoes(2 * slot + k)}`); });
const seen = new Set();
for (const p of phrases) {
  ok(!seen.has(p.text), `the board has "${p.text}" twice`); seen.add(p.text);
  ok(p.text.length < 64, `"${p.text}" is longer than VoiceCmd's 63 characters`);
  const r = parse(p.text, all(!!p.state || p.does === 'off'), p.room || null);
  if (p.reply) ok(r.understood && !r.actions.length && r.reply, `"${p.text}": the board answers it; the app should answer too, and switch nothing (got ${fmt(r.actions) || r.reply || 'not understood'})`);
  else {
    const got = fmt(r.actions.map((a) => ({ type: a.type, output: a.output, on: a.on })));
    ok(got === p.want.slice().sort().join(' '), `"${p.text}"${p.room ? ` (in ${p.room})` : ''}: the board does ${p.want.join(' ')}; the app does ${got || r.reply || 'nothing'}`);
  }
}
console.log(`  ${phrases.length} phrases`);

// ------------------------------------------------------------------ 4. typed commands on the mock's whole house
section(`4. typed commands on the mock's house (${mock.length} outputs)`);
const house = mock.map((o) => ({ ...o, on: ['kitchen_light', 'stair_lights'].includes(o.id) }));
const T = [
  // [text, room the app is showing (or null), expected actions, or a reply that must contain this]
  ['turn on the living room light', null, 'light:on'],
  ['turn on the lamp', null, 'lamp:on'],
  ['turn on the lamp', 'bed2', 'bed2_lamp:on'],
  ['turn on the light', 'living', 'light:on'],
  ['set the lamp to 30 percent', null, 'lamp:on@30'],
  ['turn on the desk lamp', null, 'bed2_lamp:on'],
  ['turn on the bedroom two light', null, 'bed2_light:on'],
  ['turn on the bedroom 2 lights', null, 'bed2_lamp:on bed2_light:on'],
  ['turn the mood light red', null, 'rgb:on #ff3b30'],
  ['turn on the fan', null, 'fan:on'],
  ['toggle the kitchen light', null, 'kitchen_light:off'],
  ['open the garage door', null, 'garage_door:on'],
  ['close the garage door', null, 'garage_door:off'],
  ['turn on the air conditioner in bedroom 1', null, 'bed1_ac:on'],
  ['turn on the stairs', null, 'stair_lights:on'],
  ['turn on the stair lights', null, 'stair_lights:on'],
  // the nook under the stairs (the hang-out zone): the zone is both of its lights, "the nook light" only the strip
  ['dim the nook to 40', null, 'nook_light:on@40'],
  ['turn on the nook', null, 'nook_lamps:on nook_light:on'],
  ['light up the under stair hang out zone', null, 'nook_lamps:on nook_light:on'],
  ['turn on the lights under the stairs', null, 'nook_lamps:on nook_light:on'],
  ['turn on the nook light', null, 'nook_light:on'],
  ['turn on the reading lights', null, 'nook_lamps:on'],
  ['turn on the hall lights except the nook', null, 'stair_lights:on'],
  ['turn on the nook and the fan', null, 'fan:on nook_lamps:on nook_light:on'],
  ['turn on the lights outside', null, 'carport_light:on security_lights:on'],
  ['turn on the security lights', null, 'security_lights:on'],
  ['turn on the carport lamp', null, 'carport_light:on'],
  ['light up the cars', null, 'carport_light:on'],
  ['turn on the security lamp', null, 'carport_light:on'],
  ['turn off the desk lamp at 10 pm', null, 'every day 22:00 bed2_lamp:off'],
  ['lights off', null, 'light:off lamp:off rgb:off dining_light:off kitchen_light:off garage_light:off bed1_light:off bed2_light:off bed2_lamp:off bed3_light:off bath_light:off stair_lights:off nook_light:off nook_lamps:off security_lights:off carport_light:off'],
  ['good night', null, 'kitchen_light:off stair_lights:off'],
  ['what is the temperature', null, { reply: '°C' }],
  ['how bright is it', null, { reply: 'lit to' }],
  ['start the party', null, { reply: 'BOOT' }],
  ['is the nook on', null, { reply: 'Reading lights' }],
];
for (const [text, room, want] of T) {
  const r = Intent.parse(text, { outputs: house, rooms: roomNames, roomId: room, now: new Date(2026, 0, 1, 12), sensors: { ok: true, temperature_c: 24.3, humidity_pct: 55 } });
  if (typeof want === 'object') { ok(r.understood && String(r.reply).includes(want.reply), `"${text}": wanted a reply with "${want.reply}", got ${r.reply || fmt(r.actions) || 'nothing'}`); continue; }
  const exp = want.startsWith('every') ? want : want.split(/ (?=[a-z_0-9]+:)/).sort().join(' ');
  const got = fmt(r.actions);
  ok(got === exp, `"${text}"${room ? ` (in ${room})` : ''}: wanted ${exp}, got ${got || r.reply || 'nothing'}`);
}

console.log(`\n${passed} passed, ${failed} failed, ${warned} warnings`);
process.exit(failed ? 1 : 0);
