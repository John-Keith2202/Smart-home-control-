#!/usr/bin/env node
// HomeNode mock: pretends to be an ESP32 so the app can be built and tested without hardware.
// It speaks the same protocol as the firmware (docs/API.md):
//   GET  /api/state            full state
//   GET  /api/history          the last hour of temperature/humidity samples (empty without a sensor)
//   POST /api/outputs/:id      {"on":true} or {"level":40}
//   WS   /ws                   live push + commands, who is here ("identify"), automations ("automation")
//   POST /api/command          {"text":"…","room":"hall","rooms":{id:name}} → {"actions":[…],"reply":"…"}, understood by
//                              Claude; only with the Anthropic SDK installed (see "commands in plain words")
// and serves ../app as the web app, the way the ESP serves it.
//
// Two profiles:
//   PROFILE=home         (default) firmware/home-node: DHT22, ceiling light, desk-lamp dimmer, fan
//   PROFILE=voice-light  "IEEE Group 1" PCB, firmware voice_light_app: one 230 V lamp relay, the BOOT
//                        button and on-chip voice commands ("Hi ESP", then "Turn on the light")
//
// Zero dependencies (Node 18+).   node mock-esp/server.mjs            → http://localhost:8080
//                                 PROFILE=voice-light node mock-esp/server.mjs
// Other options (env): PORT=8080  LATENCY_MS=30 (delay on every reply)  NAME="Living room"
//                      APPLIANCES=0  act out a board whose firmware can't store appliances (the app then keeps
//                                    the devices people add on their phone)
//
// voice-light only, to act out what would happen at the board:
//   in this terminal  w = "Hi ESP"   1 = "Turn on the light"   0 = "Turn off the light"
//                     t = "Toggle the light"   b = press BOOT   q = quit
//   or over HTTP      POST /mock/say {"phrase":"Lights on"}  (says "Hi ESP" first)   POST /mock/button

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 8080);
const LATENCY_MS = Number(process.env.LATENCY_MS || 30);
const PROFILE = process.env.PROFILE || 'home';
const STORES_APPLIANCES = process.env.APPLIANCES !== '0';
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../app');
const PROTO = 1;
const HISTORY_INTERVAL_S = 30;   // same as the firmware: one sample every 30 s
const HISTORY_LEN = 120;         // 120 × 30 s = the last hour
const TELEMETRY_MS = 2000;       // live push
const VOICE_TIMEOUT_MS = 6000;   // ESP-SR goes back to waiting for the wake word after ~6 s of silence

if (!['home', 'voice-light'].includes(PROFILE)) { console.error(`Unknown PROFILE "${PROFILE}" (home | voice-light)`); process.exit(1); }
const VOICE = PROFILE === 'voice-light';

// ---------------------------------------------------------------- simulated node
const bootedAt = Date.now();
const node = VOICE
  ? { id: 'voicelight-9a41c2', name: process.env.NAME || 'Living room', fw: '0.2.0-mock', board: 'IEEE Group 1 PCB', ip: '127.0.0.1', rssi: -61, sensor: 'none' }
  : { id: 'homenode-3c71bf', name: process.env.NAME || 'Living room', fw: '0.1.0-mock', ip: '127.0.0.1', rssi: -58, sensor: 'simulated' };

// every output carries who changed it last ("boot" | "app" | "voice" | "button" | "restored") and when
// The room node acts out a whole house: every output says which room it is in (docs/API.md, "room").
// A real node drives what its config.h lists; this is the house the app is designed around.
const outputs = (VOICE
  ? [{ id: 'lamp', name: 'Surround lighting', kind: 'switch', pin: 8, room: 'living', on: false }]
  : [
      { id: 'light', name: 'Ceiling light', kind: 'switch', pin: 26, room: 'living', on: true },
      { id: 'lamp', name: 'Surround lighting', kind: 'dimmer', pin: 25, room: 'living', on: true, level: 60 },
      { id: 'fan', name: 'Fan', kind: 'switch', pin: 27, room: 'living', on: false },
      { id: 'rgb', name: 'Mood light', kind: 'rgb', pin: 16, pins: [16, 17, 14], room: 'living', on: false, level: 100, color: '#35dfc5' },
      { id: 'dining_light', name: 'Pendant', kind: 'dimmer', pin: 14, room: 'dining', on: false, level: 70 },
      { id: 'kitchen_light', name: 'Island lights', kind: 'switch', pin: 12, room: 'kitchen', on: true },
      { id: 'hood', name: 'Cooker hood', kind: 'switch', pin: 13, room: 'kitchen', on: false },
      { id: 'kettle', name: 'Kettle', kind: 'switch', pin: 15, room: 'kitchen', on: false },
      { id: 'garage_door', name: 'Garage door', kind: 'switch', pin: 16, room: 'garage', on: false },
      { id: 'garage_light', name: 'Garage light', kind: 'switch', pin: 17, room: 'garage', on: false },
      { id: 'bed1_light', name: 'Bedside lamps', kind: 'dimmer', pin: 18, room: 'bed1', on: false, level: 40 },
      { id: 'bed1_ac', name: 'Air conditioner', kind: 'switch', pin: 19, room: 'bed1', on: false },
      { id: 'bed2_light', name: 'Ceiling light', kind: 'switch', pin: 21, room: 'bed2', on: false },
      { id: 'bed2_lamp', name: 'Desk lamp', kind: 'switch', pin: 22, room: 'bed2', on: true },
      { id: 'bed3_light', name: 'Ceiling light', kind: 'switch', pin: 23, room: 'bed3', on: false },
      { id: 'bed3_ac', name: 'Air conditioner', kind: 'switch', pin: 32, room: 'bed3', on: false },
      { id: 'bath_light', name: 'Bathroom light', kind: 'switch', pin: 33, room: 'bath', on: false },
      { id: 'stair_lights', name: 'Step lights', kind: 'switch', pin: 2, room: 'hall', on: true },
      { id: 'nook_light', name: 'Nook LED strip', kind: 'dimmer', pin: 4, room: 'hall', on: true, level: 80 },
      { id: 'nook_lamps', name: 'Reading lights', kind: 'switch', pin: 3, room: 'hall', on: false },
      { id: 'security_lights', name: 'Security lights', kind: 'switch', pin: 5, room: 'outside', on: false },   // the floodlights on the front
      { id: 'carport_light', name: 'Carport security lamp', kind: 'switch', pin: 34, room: 'outside', on: false },   // the lamp over the cars
    ]).map((o) => ({ ...o, by: 'boot', changedAt: bootedAt }));
const comfort = { min_c: 20, max_c: 26 };

// the voice-light's command table, as in the firmware: several phrases per action
const PHRASES = [
  { phrase: 'Turn on the light', does: 'on' }, { phrase: 'Switch on the light', does: 'on' }, { phrase: 'Lights on', does: 'on' },
  { phrase: 'Turn off the light', does: 'off' }, { phrase: 'Switch off the light', does: 'off' }, { phrase: 'Lights off', does: 'off' },
  { phrase: 'Toggle the light', does: 'toggle' },
];
const voice = { ready: true, wake_word: 'Hi ESP', listening: false, heard: 0, last: null, lastAt: 0 };
let voiceTimer = null;

let temperature = 26.9, humidity = 61.4;
function stepSensors(dt) {
  node.rssi = Math.round((VOICE ? -61 : -58) + (Math.random() - 0.5) * 4);
  if (VOICE) return;
  // a slow warm afternoon: drifts up, the fan pulls it down, a little sensor noise
  const fan = outputs.find((o) => o.id === 'fan').on;
  temperature += ((fan ? 23.2 : 27.6) - temperature) * 0.004 * dt + (Math.random() - 0.5) * 0.03;
  humidity += ((fan ? 54 : 62) - humidity) * 0.003 * dt + (Math.random() - 0.5) * 0.08;
}
const r1 = (v) => Math.round(v * 10) / 10;

// an hour of history, so the chart has something real-looking on first load
const history = [];
if (!VOICE) {
  let t = 25.4, h = 58.9;
  for (let i = 0; i < HISTORY_LEN; i++) {
    t += (27.0 - t) * 0.03 + (Math.random() - 0.5) * 0.08;
    h += (61.5 - h) * 0.03 + (Math.random() - 0.5) * 0.2;
    history.push([r1(t), r1(h)]);
  }
  temperature = history.at(-1)[0];
  humidity = history.at(-1)[1];
}

const agoS = (t) => Math.max(0, Math.round((Date.now() - t) / 1000));
const sensors = () => ({ temperature_c: r1(temperature), humidity_pct: r1(humidity), ok: true, room: 'living' });
const nodeInfo = () => ({ ...node, uptime_s: agoS(bootedAt), heap_free: (VOICE ? 96512 : 201344) - Math.floor(Math.random() * 2048) });
const outputJson = ({ changedAt, ...o }) => ({ ...o, changed_ago_s: agoS(changedAt) });
const voiceJson = () => ({
  ready: voice.ready, wake_word: voice.wake_word, listening: voice.listening, heard: voice.heard,
  last: voice.last ? { phrase: voice.last, ago_s: agoS(voice.lastAt) } : null,
  phrases: PHRASES,
});
// ---------------------------------------------------------------- the room's light sensor (a BH1750 on the S3 board)
// The app's light/dark theme follows it: dark below 30 lux, light above 80 (the firmware's board.h). Act it out from
// this terminal: d = dark room, l = bright room, m = in between (the theme stays as it was), u = unplug / plug back in.
// LUX=250 sets where it starts; LUX=off starts unplugged (the app then follows the daylight outside).
const light = { lux: Number(process.env.LUX) || 250, plugged: process.env.LUX !== 'off' };
// what the sensor reads: the daylight (light.lux) plus the lights on in its room, each up to 150 lux, so "keep N lux"
// automations have something to steer
const isLamp = (o) => o.kind !== 'switch' || /light|lamp|strip|pendant/.test(o.id) || ['pendant', 'lamp', 'strip', 'rgblamp'].includes(o.fixture?.type);
const measuredLux = () => light.lux + outputs.filter((o) => (o.room || 'living') === 'living' && o.on && isLamp(o))
  .reduce((sum, o) => sum + 150 * (o.kind === 'switch' ? 1 : (o.level ?? 100) / 100), 0);
const lightJson = (full) => ({
  ok: light.plugged, ...(light.plugged ? { lux: Math.round(measuredLux()) } : {}),
  ...(full ? { sensor: 'bh1750', dark_below_lux: 30, light_above_lux: 80 } : {}),
});
function setLight(lux, plugged = light.plugged) {
  light.lux = lux; light.plugged = plugged;
  log(plugged ? `light sensor: ${Math.round(lux)} lux` : 'light sensor unplugged: the app follows the daylight outside');
  broadcast({ type: 'telemetry', node: { rssi: node.rssi, uptime_s: agoS(bootedAt) }, light: lightJson(false) });
}

function state() {
  const s = { proto: PROTO, node: nodeInfo() };
  s.light = lightJson(true);
  if (!VOICE) { s.sensors = sensors(); s.comfort = comfort; }   // no sensor: no "sensors" key at all
  s.outputs = outputs.map(outputJson);
  if (VOICE) s.voice = voiceJson();
  s.people = people.map(personJson);
  s.automations = automations.map(automationJson);
  s.features = [...(STORES_APPLIANCES ? ['appliances'] : []), ...(claude ? ['ai_commands'] : [])];   // appliances added from the app; commands Claude understands (below)
  if (STORES_APPLIANCES) s.free_pins = freePins();
  s.clock = { synced: true };      // the mock uses this computer's clock; a board learns it from NTP or from the app
  return s;
}

// Change an output, from any source. Same rules as the firmware: unknown id → error; level 0–100;
// a dimmer with level > 0 is on; "on" on a dimmer keeps its last level (or 100 if that was 0, so it lights).
// "color" ("#rrggbb") is for the RGB LED only, and without "on" it switches the LED on.
function applyCommand(id, body, by = 'app', req = undefined, rule = undefined) {
  const out = outputs.find((o) => o.id === id);
  if (!out) return { ok: false, error: `no output "${id}"` };
  if (body.on === undefined && body.level === undefined && body.color === undefined) return { ok: false, error: 'send "on", "level" or "color"' };
  if (body.color !== undefined) {
    if (out.kind !== 'rgb') return { ok: false, error: `"${id}" has no colour` };
    if (typeof body.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(body.color)) return { ok: false, error: 'color must be "#rrggbb"' };
  }
  if (body.level !== undefined) {
    if (out.kind === 'switch') return { ok: false, error: `"${id}" is not a dimmer` };
    const lv = Math.round(Number(body.level));
    if (!Number.isFinite(lv) || lv < 0 || lv > 100) return { ok: false, error: 'level must be 0–100' };
    out.level = lv;
    if (body.on === undefined) out.on = lv > 0;
  }
  if (body.color !== undefined) { out.color = body.color.toLowerCase(); if (body.on === undefined && body.level === undefined) out.on = true; }
  if (typeof body.on === 'boolean') out.on = body.on;
  if (out.kind !== 'switch' && out.on && !out.level) out.level = 100;   // "on" after being slid to 0: light up
  out.by = by;
  out.changedAt = Date.now();
  log(`${id} ${out.on ? 'ON' : 'OFF'}${out.level !== undefined ? ` ${out.level}%` : ''}${out.color ? ` ${out.color}` : ''} (${by})`);
  broadcast({ type: 'state', state: state(), change: { output: id, on: out.on, ...(out.color ? { color: out.color } : {}), by, ...(req ? { req } : {}), ...(rule ? { rule } : {}) } });
  return { ok: true, output: outputJson(out) };
}

// ---------------------------------------------------------------- the voice-light's board, acted out
function wake() {
  if (!VOICE) return;
  voice.listening = true;
  log('voice: wake word "Hi ESP", listening');
  broadcast({ type: 'voice', event: 'wake' });
  clearTimeout(voiceTimer);
  voiceTimer = setTimeout(() => {
    voice.listening = false;
    log('voice: timeout, waiting for "Hi ESP"');
    broadcast({ type: 'voice', event: 'timeout' });
  }, VOICE_TIMEOUT_MS);
}
function say(phrase) {
  const p = PHRASES.find((x) => x.phrase.toLowerCase() === String(phrase).toLowerCase());
  if (!p) return { ok: false, error: `not a command: ${phrase}` };
  if (!voice.listening) wake();
  voice.heard += 1;
  voice.last = p.phrase;
  voice.lastAt = Date.now();
  broadcast({ type: 'voice', event: 'command', phrase: p.phrase, does: p.does });
  const lamp = outputs.find((o) => o.id === 'lamp');
  applyCommand('lamp', { on: p.does === 'toggle' ? !lamp.on : p.does === 'on' }, 'voice');
  wake(); // a follow-up command is allowed before the timeout, as in the firmware
  return { ok: true };
}
const pressButton = () => applyCommand('lamp', { on: !outputs.find((o) => o.id === 'lamp').on }, 'button');

// ---------------------------------------------------------------- who is here
// Each app says who is using it ("identify": a name typed on that phone, and the kind of device).
// There is no password: this is a name tag, not a login. The node keeps the last 8, online or gone.
const MAX_PEOPLE = 8;
const people = [];      // { id, name, device, key, online, since, seen }; key (a random id kept by that browser) is never sent out
let clientSeq = 0;
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
// what each person did from their app: the last 6 activations, newest first, and how many in all
const actionJson = (a) => ({ kind: a.kind, ...(a.kind === 'output' ? { output: a.output, on: a.on, ...(a.level !== undefined ? { level: a.level } : {}) } : { op: a.op, name: a.name, ...(a.enabled !== undefined ? { enabled: a.enabled } : {}) }), ago_s: agoS(a.at) });
const personJson = (p) => ({ id: p.id, name: p.name, device: p.device, online: p.online, since_ago_s: agoS(p.since), ...(p.online ? {} : { seen_ago_s: agoS(p.seen) }),
  action_count: p.count || 0, actions: (p.actions || []).map(actionJson) });
function record(socket, action) {
  const p = people.find((x) => x.id === socket.cid);
  if (!p) return;                                  // an app that never said who it is
  p.actions = [{ ...action, at: Date.now() }, ...(p.actions || [])].slice(0, 6);
  p.count = (p.count || 0) + 1;
  broadcastPeople();
}
const broadcastPeople = () => broadcast({ type: 'people', people: people.map(personJson) });

function identify(socket, msg) {
  const name = clean(msg.name, 24), device = clean(msg.device, 24) || 'Unknown device', key = clean(msg.key, 32);
  let p = people.find((x) => x.id === socket.cid);
  if (!p) {
    // the same browser reconnecting (a reload, Wi-Fi back) takes over its old place, even before the old socket is noticed gone;
    // failing that, the same name on the same kind of device that had left
    p = (key && people.find((x) => x.key === key)) || people.find((x) => !x.online && x.name === name && x.device === device);
    if (p) { if (!p.online) p.since = Date.now(); p.id = socket.cid; }
    else { p = { id: socket.cid, since: Date.now() }; people.unshift(p); }
  }
  Object.assign(p, { name, device, key: key || p.key, online: true, seen: Date.now() });
  while (people.length > MAX_PEOPLE) {
    const gone = people.map((x, i) => [x, i]).filter(([x]) => !x.online).sort((a, b) => a[0].seen - b[0].seen)[0];
    if (!gone) break;
    people.splice(gone[1], 1);
  }
  log(`here: ${name || 'Unnamed'} (${device})`);
  broadcastPeople();
}
function leave(socket) {
  const p = people.find((x) => x.id === socket.cid);
  if (p && p.online) { p.online = false; p.seen = Date.now(); broadcastPeople(); }
}
const whoIs = (socket) => people.find((x) => x.id === socket.cid)?.name || 'Someone';

// ---------------------------------------------------------------- automations
// Stored and run on the node, so they work with every phone off. Each remembers who added it.
//   when: { at: "HH:MM" } every day at that time (node's local time)
//         { above_c: 26 } / { below_c: 20 } when the temperature crosses it (nodes with a sensor; 0.5 °C hysteresis)
//         { above_pct: 70 } / { below_pct: 35 } when the humidity crosses it (3 % hysteresis, 10 s steady)
//         { above_lux: 800 } / { below_lux: 50 } when the light sensor crosses it (10 % hysteresis, 5 s steady)
//         { keep_lux: 300 } keep the room at that light level with a light (then: { output }, no "on"): a dimmer is
//                           turned up and down; a plain light goes on below it and off once daylight is enough.
//                           Someone switching it by hand takes over for 30 minutes (taken_over_s in the list)
//   then: { output: "lamp", on: true }
const MAX_AUTOMATIONS = 8;
const automations = [];  // { id, name, when, then, enabled, by, created, lastRun, armed, lastKey }
let autoSeq = 0;
const automationJson = (a) => ({ id: a.id, name: a.name, when: a.when, then: a.then, enabled: a.enabled, by: a.by,
  created_ago_s: agoS(a.created), ...(a.lastRun ? { last_run_ago_s: agoS(a.lastRun) } : {}),
  ...(a.overrideUntil > Date.now() ? { taken_over_s: Math.round((a.overrideUntil - Date.now()) / 1000) } : {}) });
const broadcastAutomations = (change) => broadcast({ type: 'automations', automations: automations.map(automationJson), change });

function checkAutomation(a) {
  const name = clean(a?.name, 40);
  const w = a?.when || {}, t = a?.then || {};
  let when;
  if (typeof w.at === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(w.at)) when = { at: w.at };
  else if (Number.isFinite(w.above_c) || Number.isFinite(w.below_c)) {
    if (VOICE) return { error: 'This board has no temperature sensor' };
    const v = Number(w.above_c ?? w.below_c);
    if (v < 0 || v > 50) return { error: 'Temperature must be 0–50 °C' };
    when = Number.isFinite(w.above_c) ? { above_c: Math.round(v * 2) / 2 } : { below_c: Math.round(v * 2) / 2 };
  } else if (Number.isFinite(w.above_pct) || Number.isFinite(w.below_pct)) {
    if (VOICE) return { error: 'This board has no humidity sensor' };
    const v = Number(w.above_pct ?? w.below_pct);
    if (v < 0 || v > 100) return { error: 'Humidity must be 0-100 %' };
    when = Number.isFinite(w.above_pct) ? { above_pct: Math.round(v) } : { below_pct: Math.round(v) };
  } else if (Number.isFinite(w.above_lux) || Number.isFinite(w.below_lux) || Number.isFinite(w.keep_lux)) {
    const keep = Number.isFinite(w.keep_lux), v = Number(w.keep_lux ?? w.above_lux ?? w.below_lux);
    if (keep ? v < 5 || v > 2000 : v < 0 || v > 65000) return { error: keep ? 'The light level to keep must be 5-2000 lux' : 'Light must be 0-65000 lux' };
    when = keep ? { keep_lux: Math.round(v) } : Number.isFinite(w.above_lux) ? { above_lux: Math.round(v) } : { below_lux: Math.round(v) };
  } else return { error: 'Say when: a time ("at"), a temperature ("above_c" / "below_c"), humidity ("above_pct" / "below_pct") or light ("above_lux" / "below_lux" / "keep_lux")' };
  if (!outputs.some((o) => o.id === t.output)) return { error: `no output "${t.output}"` };
  if (when.keep_lux !== undefined) return { name, when, then: { output: t.output, on: true } };
  if (typeof t.on !== 'boolean') return { error: 'Say whether to switch it on or off' };
  return { name, when, then: { output: t.output, on: t.on } };
}

function onAutomation(socket, msg) {
  const by = whoIs(socket), op = msg.op;
  if (op === 'add') {
    if (automations.length >= MAX_AUTOMATIONS) return { ok: false, error: `The node holds ${MAX_AUTOMATIONS} automations; remove one first` };
    const c = checkAutomation(msg.automation);
    if (c.error) return { ok: false, error: c.error };
    const a = { id: `a${++autoSeq}`, ...c, enabled: true, by, created: Date.now(), lastRun: 0, armed: true, lastKey: '', steady: 0, lastLevel: -1, lastAdjust: 0, overrideUntil: 0 };
    if (!a.name) a.name = autoName(a);
    automations.push(a);
    log(`automation added by ${by}: ${a.name}`);
    record(socket, { kind: 'automation', op, name: a.name });
    broadcastAutomations({ op, id: a.id, by });
    return { ok: true, id: a.id };
  }
  const a = automations.find((x) => x.id === msg.id);
  if (!a) return { ok: false, error: `no automation "${msg.id}"` };
  if (op === 'remove') {
    automations.splice(automations.indexOf(a), 1);
    log(`automation removed by ${by}: ${a.name}`);
    record(socket, { kind: 'automation', op, name: a.name });
    broadcastAutomations({ op, id: a.id, by, name: a.name });
    return { ok: true };
  }
  if (op === 'enable') {
    if (typeof msg.enabled !== 'boolean') return { ok: false, error: 'send "enabled": true or false' };
    a.enabled = msg.enabled;
    if (a.enabled) Object.assign(a, { armed: true, steady: 0, overrideUntil: 0, lastLevel: -1 });
    log(`automation ${a.enabled ? 'resumed' : 'paused'} by ${by}: ${a.name}`);
    record(socket, { kind: 'automation', op, name: a.name, enabled: a.enabled });
    broadcastAutomations({ op, id: a.id, by, enabled: a.enabled });
    return { ok: true };
  }
  return { ok: false, error: `unknown op "${op}"` };
}
function autoName(a) {
  const out = outputs.find((o) => o.id === a.then.output)?.name || a.then.output;
  const w = a.when;
  if (w.keep_lux !== undefined) return `${out} keeps ${w.keep_lux} lux`;
  const when = w.at ? `at ${w.at}` : w.above_c !== undefined ? `above ${w.above_c} °C` : w.below_c !== undefined ? `below ${w.below_c} °C`
    : w.above_pct !== undefined ? `above ${w.above_pct} % humidity` : w.below_pct !== undefined ? `below ${w.below_pct} % humidity`
    : w.above_lux !== undefined ? `above ${w.above_lux} lux` : `below ${w.below_lux} lux`;
  return `${out} ${a.then.on ? 'on' : 'off'} ${when}`;
}

// ---------------------------------------------------------------- appliances added from the app
// The app can add an output to a room: one of the room's own fittings that isn't connected yet (by its id, e.g.
// "stair_lights"), or a fixture placed on its floor ({ type, x, y } in room units). It drives a free GPIO (the app
// calls them ports), three for an RGB lamp (kind "rgb", pins [r, g, b]), or no pin yet ("pin": null: it is switched
// in the app only, until it's wired). Each remembers who added it.
// firmware/home-node-s3 does the same, kept in flash; firmware/home-node doesn't take them yet (docs/API.md).
const ROOM_IDS = ['living', 'dining', 'kitchen', 'garage', 'hall', 'bed1', 'bed2', 'bed3', 'bath'];
const FIXTURE_TYPES = ['pendant', 'lamp', 'strip', 'rgblamp', 'vacuum', 'fan', 'socket', 'curtains'];
const RGB_FIXTURES = ['rgblamp'];                        // these are colour lights: kind "rgb", three pins
// output-capable pins: ESP32 (room node) without the strapping and flash pins; for the voice-light (ESP32-S3) an
// assumed set beside the mic, relay, LED and BOOT pins (check the PCB before wiring)
const OUTPUT_PINS = VOICE ? [4, 5, 6, 7, 15, 16, 17, 18] : [2, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33];
const MAX_ADDED = 12;
const freePins = (except = null) => OUTPUT_PINS.filter((p) => !outputs.some((o) => o !== except && (o.pin === p || o.pins?.includes(p))));
// the pins an appliance asks for: one pin or none; an RGB lamp three different ones, or none
function checkPins(kind, a, except = null) {
  const free = freePins(except);
  if (kind === 'rgb') {
    if (a.pins === null || a.pins === undefined) return { pin: null, pins: null };
    const pins = Array.isArray(a.pins) ? a.pins.map(Number) : [];
    if (pins.length !== 3 || new Set(pins).size !== 3) return { error: 'an RGB lamp needs three different ports: red, green and blue' };
    if (!pins.every((p) => free.includes(p))) return { error: 'one of those ports isn\'t free any more' };
    return { pin: pins[0], pins };
  }
  const pin = a.pin === null || a.pin === undefined ? null : Number(a.pin);
  if (pin !== null && !free.includes(pin)) return { error: 'that port isn\'t free any more' };
  return { pin };
}
let applianceSeq = 0;
function checkAppliance(a) {
  const room = String(a?.room ?? '');
  if (!ROOM_IDS.includes(room)) return { error: `no room "${room}"` };
  const kind = a.kind === undefined ? 'switch' : a.kind;
  if (!['switch', 'dimmer', 'rgb'].includes(kind)) return { error: 'kind must be "switch", "dimmer" or "rgb"' };
  if ((kind === 'rgb') !== RGB_FIXTURES.includes(a.fixture?.type)) return { error: kind === 'rgb' ? 'only an RGB lamp has a colour' : 'an RGB lamp is kind "rgb"' };
  const wiring = checkPins(kind, a);
  if (wiring.error) return wiring;
  let id, fixture;
  if (a.fixture) {
    const f = a.fixture;
    if (!FIXTURE_TYPES.includes(f.type)) return { error: `unknown fixture "${f.type}"` };
    if (![f.x, f.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 30)) return { error: 'say where it goes: x and y in the room' };
    fixture = { type: f.type, x: Math.round(f.x * 10) / 10, y: Math.round(f.y * 10) / 10 };
    do id = `added${++applianceSeq}`; while (outputs.some((o) => o.id === id));
  } else {
    id = String(a.id ?? '');
    if (!/^[a-z][a-z0-9_]{1,23}$/.test(id)) return { error: 'give the id of one of the room\'s fittings, or a fixture' };
    if (outputs.some((o) => o.id === id)) return { error: `"${id}" is already connected` };
  }
  const name = clean(a.name, 40);
  if (!name) return { error: 'give it a name' };
  return { id, name, kind, pin: wiring.pin, ...(wiring.pins ? { pins: wiring.pins } : {}), room, ...(fixture ? { fixture } : {}) };
}
function onAppliance(socket, msg) {
  const by = whoIs(socket);
  if (msg.op === 'add') {
    if (outputs.filter((o) => o.added).length >= MAX_ADDED) return { ok: false, error: `The node holds ${MAX_ADDED} added appliances; remove one first` };
    const c = checkAppliance(msg.appliance);
    if (c.error) return { ok: false, error: c.error };
    const o = { ...c, on: false, ...(c.kind !== 'switch' ? { level: 100 } : {}), ...(c.kind === 'rgb' ? { color: '#ff4fa3' } : {}), added: true, added_by: by, by: 'app', changedAt: Date.now() };
    outputs.push(o);
    log(`appliance added by ${by}: ${o.name} in ${o.room}, ${o.pin === null ? 'not wired yet' : `GPIO ${(o.pins || [o.pin]).join('/')}`}`);
    record(socket, { kind: 'appliance', op: 'add', name: o.name });
    broadcast({ type: 'state', state: state() });
    return { ok: true, id: o.id };
  }
  if (msg.op === 'remove') {
    const o = outputs.find((x) => x.id === msg.id);
    if (!o) return { ok: false, error: `no output "${msg.id}"` };
    if (!o.added) return { ok: false, error: `"${o.name}" is set in the node's config.h, not added from the app` };
    outputs.splice(outputs.indexOf(o), 1);
    const gone = automations.filter((a) => a.then.output === o.id);       // an automation can't switch what isn't there
    for (const a of gone) automations.splice(automations.indexOf(a), 1);
    log(`appliance removed by ${by}: ${o.name}${gone.length ? ` (and ${gone.length} automation${gone.length > 1 ? 's' : ''})` : ''}`);
    record(socket, { kind: 'appliance', op: 'remove', name: o.name });
    broadcast({ type: 'state', state: state() });
    return { ok: true };
  }
  if (msg.op === 'update') return updateAppliance(socket, msg.id, msg.appliance || {});
  return { ok: false, error: `unknown op "${msg.op}"` };
}
// Configure an output: every output can be renamed; one added from the app can also change how it's controlled,
// which pin drives it, and (a fixture placed on a floor) its room and place. Checked whole before anything changes.
function updateAppliance(socket, id, a) {
  const o = outputs.find((x) => x.id === id);
  if (!o) return { ok: false, error: `no output "${id}"` };
  const next = {};
  if (a.name !== undefined) {
    next.name = clean(a.name, 40);
    if (!next.name) return { ok: false, error: 'give it a name' };
  }
  const only = (what) => ({ ok: false, error: `"${o.name}" is set in the node's config.h: only its name can change from the app (not its ${what})` });
  if (a.kind !== undefined && a.kind !== o.kind) {
    if (!o.added) return only('control');
    if (o.kind === 'rgb' || a.kind === 'rgb') return { ok: false, error: 'an RGB lamp stays a colour light' };
    if (a.kind !== 'switch' && a.kind !== 'dimmer') return { ok: false, error: 'kind must be "switch" or "dimmer"' };
    next.kind = a.kind;
  }
  if (o.kind === 'rgb' ? a.pins !== undefined : a.pin !== undefined && a.pin !== o.pin) {
    if (!o.added) return only('wiring');
    const w = checkPins(o.kind, a, o);
    if (w.error) return { ok: false, error: w.error };
    next.pin = w.pin;
    if (o.kind === 'rgb') next.pins = w.pins;
  }
  if (a.room !== undefined && a.room !== o.room) {
    if (!o.added) return only('room');
    if (!o.fixture) return { ok: false, error: `"${o.name}" is one of ${o.room}'s own fittings, so it stays in that room` };
    if (!ROOM_IDS.includes(a.room)) return { ok: false, error: `no room "${a.room}"` };
    if (!a.fixture) return { ok: false, error: 'say where it goes in the new room: fixture x and y' };
    next.room = a.room;
  }
  if (a.fixture !== undefined) {
    if (!o.fixture) return { ok: false, error: `"${o.name}" isn't placed on the floor, so it can't move` };
    const f = a.fixture;
    if (![f.x, f.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 30)) return { ok: false, error: 'say where it goes: x and y in the room' };
    next.fixture = { type: o.fixture.type, x: Math.round(f.x * 10) / 10, y: Math.round(f.y * 10) / 10 };
  }
  if (!Object.keys(next).length) return { ok: true };
  const was = o.name;
  Object.assign(o, next);
  if (o.pins === null) delete o.pins;
  if (next.kind === 'dimmer' && o.level === undefined) o.level = 100;
  if (next.kind === 'switch') delete o.level;
  const what = Object.keys(next).map((k) => ({ name: 'name', kind: 'control', pin: 'wiring', pins: 'wiring', room: 'room', fixture: 'place' })[k]);
  log(`appliance changed by ${whoIs(socket)}: ${was}${o.name !== was ? ` → ${o.name}` : ''} (${[...new Set(what)].join(', ')})`);
  record(socket, { kind: 'appliance', op: 'update', name: o.name });
  broadcast({ type: 'state', state: state() });
  return { ok: true };
}

// every second: time rules fire once in their minute; temperature, humidity and light rules when the reading crosses
// the line; "keep N lux" steers its light (the same as firmware/home-node/people_automations.h)
function runAutomations() {
  const now = new Date(), hm = now.toTimeString().slice(0, 5), today = now.toDateString(), ms = Date.now();
  const lux = light.plugged ? measuredLux() : NaN;
  for (const a of automations) {
    if (!a.enabled) continue;
    const w = a.when;
    let fire = false, body = { on: a.then.on }, quiet = false;
    if (w.at) {
      const key = `${today} ${hm}`;
      if (hm === w.at && a.lastKey !== key) { a.lastKey = key; fire = true; }
    } else if (w.keep_lux !== undefined) {
      const o = outputs.find((x) => x.id === a.then.output);
      if (!o || !Number.isFinite(lux)) continue;
      const dim = o.kind !== 'switch', cur = dim ? (o.on ? o.level ?? 100 : 0) : (o.on ? 100 : 0), target = w.keep_lux;
      if (a.lastLevel >= 0 && cur !== a.lastLevel) {
        a.overrideUntil = ms + 30 * 60 * 1000; a.lastLevel = -1; a.steady = 0;
        log(`automation ${a.name}: switched by hand, so it waits 30 minutes`);
        broadcastAutomations({ op: 'taken', id: a.id });
      }
      if (a.overrideUntil) {
        if (ms < a.overrideUntil) continue;
        a.overrideUntil = 0;
        broadcastAutomations({ op: 'resumed', id: a.id });
      }
      if (a.lastLevel < 0) a.lastLevel = cur;
      let level = -1;
      if (dim) {
        if (ms - a.lastAdjust < 2000) continue;
        const err = target - lux;
        if (Math.abs(err) <= Math.max(3, target * 0.08)) continue;
        let step = Math.max(-12, Math.min(12, Math.round(err / target * 30))) || (err > 0 ? 1 : -1);
        let nl = Math.max(0, Math.min(100, cur + step));
        if (cur === 0 && err > 0 && nl < 15) nl = 15;
        if (err < 0 && nl < 8) nl = 0;
        if (nl === cur) continue;
        level = nl; a.lastAdjust = ms; quiet = cur > 0 && nl > 0;
      } else if (cur === 0) {
        a.steady = lux < target * 0.9 ? a.steady + 1 : 0;
        if (a.steady >= 5) { level = 100; a.baseLux = lux; a.measureAt = ms + 3000; a.contrib = NaN; }
      } else {
        if (a.measureAt && ms >= a.measureAt) { a.contrib = Math.max(0, lux - a.baseLux); a.measureAt = 0; }
        const bright = a.measureAt ? false : Number.isNaN(a.contrib ?? NaN) ? lux > target * 3 : lux - a.contrib > target * 1.15;
        a.steady = bright ? a.steady + 1 : 0;
        if (a.steady >= 10) level = 0;
      }
      if (level < 0) continue;
      a.steady = 0; a.lastLevel = level; fire = true;
      body = level === 0 ? { on: false } : dim ? { on: true, level } : { on: true };
    } else {
      const hum = w.above_pct !== undefined || w.below_pct !== undefined, lx = w.above_lux !== undefined || w.below_lux !== undefined;
      if (VOICE && !lx) continue;
      const v = hum ? humidity : lx ? lux : temperature;
      if (!Number.isFinite(v)) continue;
      const above = w.above_c !== undefined || w.above_pct !== undefined || w.above_lux !== undefined;
      const line = w.above_c ?? w.below_c ?? w.above_pct ?? w.below_pct ?? w.above_lux ?? w.below_lux;
      const band = hum ? 3 : lx ? Math.max(5, line * 0.1) : 0.5, need = hum ? 10 : lx ? 5 : 0;
      const past = above ? v > line : v < line, back = above ? v < line - band : v > line + band;
      if (past && a.armed) { a.steady = (a.steady || 0) + 1; if (a.steady > need) { a.armed = false; a.steady = 0; fire = true; } }
      else { a.steady = 0; if (back) a.armed = true; }
    }
    if (fire) {
      a.lastRun = Date.now();
      if (!quiet) log(`automation ran: ${a.name}`);
      applyCommand(a.then.output, body, 'automation', undefined, a.id);
      if (!quiet) broadcastAutomations({ op: 'ran', id: a.id });
    }
  }
}
setInterval(runAutomations, 1000);
// the app pings every 10 s: a connection silent for 30 s is gone (a phone that slept or lost Wi-Fi)
setInterval(() => { for (const c of clients) if (Date.now() - c.heard > 30000) c.destroy(); }, 5000);

// ---------------------------------------------------------------- HTTP
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };
const later = (fn) => setTimeout(fn, LATENCY_MS);

function sendJson(res, code, obj) {
  later(() => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  });
}
function readJson(req, cb) {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => { try { cb(null, JSON.parse(raw || '{}')); } catch { cb(new Error('body is not JSON')); } });
}

// ---------------------------------------------------------------- commands in plain words, understood by Claude
// The app understands most commands itself (app/js/intent.js). What it can't place it sends here, and this PC asks
// Claude to turn it into the node's own actions; the app checks them and sends them the usual way.
// Optional: it needs the Anthropic SDK (in IEEE/: npm install @anthropic-ai/sdk) and credentials on this PC
// (ant auth login, or ANTHROPIC_API_KEY). Without the SDK the node simply doesn't offer it.
// CLAUDE_MODEL=… picks another model (the default is Claude Opus 5.5).
const AI_MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
let claude = null;
try {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  claude = { Anthropic, client: new Anthropic() };
} catch (e) {
  if (e?.code !== 'ERR_MODULE_NOT_FOUND') console.warn(`Claude commands are off: ${e.message}`);
}
const aiCalls = [];                 // a light limit, so a stuck page can't run up a bill
const AI_PER_MINUTE = 20;

async function understand(text, roomId, roomNames = {}) {
  const now = new Date(), pad = (n) => String(n).padStart(2, '0');
  const control = (o) => (o.kind === 'dimmer' ? 'dimmable, 1–100%' : o.kind === 'rgb' ? 'colour light, dimmable, takes "#rrggbb"' : 'on/off only');
  const house = outputs.map((o) => `- ${o.id}: "${o.name}", ${roomNames[o.room] || o.room}, ${control(o)}, now ${o.on ? `on${o.kind !== 'switch' ? ` at ${o.level}%` : ''}` : 'off'}`).join('\n');
  const nullable = (type) => ({ anyOf: [{ type }, { type: 'null' }] });
  const schema = {
    type: 'object', additionalProperties: false, required: ['actions', 'reply'],
    properties: {
      actions: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['type', 'output', 'on', 'level', 'color', 'at'],
          properties: {
            type: { type: 'string', enum: ['set', 'schedule'] },
            output: { type: 'string', enum: outputs.map((o) => o.id) },
            on: { type: 'boolean' }, level: nullable('integer'), color: nullable('string'), at: nullable('string'),
          },
        },
      },
      reply: { type: 'string' },
    },
  };
  const system = `You turn what someone said to their smart home into actions for its controller.
Each action switches one output from the list you're given:
- "set": switch it now. "on" true or false. "level" 1–100 only for dimmable outputs, else null. "color" "#rrggbb" only for colour lights, else null. "at" null.
- "schedule": switch it every day at "at" ("HH:MM", 24-hour, local time). The controller has no one-off timers: if they ask for "in 10 minutes" or "once", don't schedule; say so in "reply".
Read loose phrasing for what they mean: "it's dark on the stairs" means light the stairs; "I'm cooking" can mean the kitchen lights; "make it cosy" can mean warm, dim lights.
Use the room they are in when they don't name one. Leave doors and gates alone unless they name them. Use only output ids from the list.
If you can't tell what they want, or nothing fits, return no actions and ask a short question in "reply".
"reply" is one short sentence, said back to them. No actions for questions: answer from the list instead.`;
  const user = `The house (id: name, room, control, state):\n${house}\n\nThey are ${roomId ? `in ${roomNames[roomId] || roomId}` : 'looking at the whole house'}. Local time ${pad(now.getHours())}:${pad(now.getMinutes())}.\n\nThey said: ${text}`;
  const fallback = AI_MODEL.startsWith('claude-haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };
  const msg = await claude.client.beta.messages.create({
    model: AI_MODEL,
    max_tokens: 4000,
    ...fallback,
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    system,
    messages: [{ role: 'user', content: user }],
  });
  if (msg.stop_reason === 'refusal') return { actions: [], reply: 'Claude won’t do that one.' };
  if (msg.stop_reason === 'max_tokens') throw new Error('the answer was cut short');
  const block = msg.content.find((b) => b.type === 'text');
  const out = JSON.parse(block?.text || '{}');
  const ids = new Set(outputs.map((o) => o.id));
  out.actions = (out.actions || []).filter((a) => ids.has(a.output));     // the app checks again
  return out;
}

function aiError(e) {
  const A = claude.Anthropic;
  if (e instanceof A.AuthenticationError) return [502, 'Claude has no credentials on this PC: run “ant auth login”, or set ANTHROPIC_API_KEY'];
  if (e instanceof A.PermissionDeniedError) return [502, 'this Claude account can’t use that model'];
  if (e instanceof A.RateLimitError) return [429, 'Claude is busy; try again in a moment'];
  if (e instanceof A.APIConnectionError) return [502, 'the PC can’t reach Claude (is it online?)'];
  if (e instanceof A.APIError) return [502, `Claude said: ${e.message}`];
  return [500, e.message];
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
    return res.end();
  }
  if (url.pathname === '/api/state' && req.method === 'GET') return sendJson(res, 200, state());
  if (url.pathname === '/api/history' && req.method === 'GET') return sendJson(res, 200, { interval_s: VOICE ? 0 : HISTORY_INTERVAL_S, samples: history });
  const m = url.pathname.match(/^\/api\/outputs\/([\w-]+)$/);
  if (m && req.method === 'POST') {
    return readJson(req, (err, body) => {
      if (err) return sendJson(res, 400, { ok: false, error: err.message });
      const r = applyCommand(m[1], body, 'app');
      sendJson(res, r.ok ? 200 : 400, r);
    });
  }
  // the mock only: act out the board's voice from the PC, so the app's "Hey Nova" glow and glass letters can be seen
  // without the board.  curl -X POST localhost:8080/api/mock/voice -d '{"phrase":"turn on the reading lights"}'
  // (no phrase: the wake word only). In the voice-light profile a known phrase also switches the lamp.
  if (url.pathname === '/api/mock/voice' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', () => {
      let phrase = null;
      try { phrase = JSON.parse(body || '{}').phrase || null; } catch { /* the wake word only */ }
      if (VOICE && phrase && say(phrase).ok) return sendJson(res, 200, { ok: true });
      broadcast({ type: 'voice', event: 'wake' });
      log(`voice (mock): wake${phrase ? `, "${phrase}"` : ''}`);
      if (phrase) setTimeout(() => broadcast({ type: 'voice', event: 'command', phrase, does: /\boff\b/.test(phrase) ? 'off' : 'on' }), 1200);
      setTimeout(() => broadcast({ type: 'voice', event: 'timeout' }), phrase ? 1200 + VOICE_TIMEOUT_MS : VOICE_TIMEOUT_MS);
      sendJson(res, 200, { ok: true });
    });
    return;
  }
  if (url.pathname === '/api/command' && req.method === 'POST') {
    if (!claude) return sendJson(res, 501, { ok: false, error: 'this node has no language model' });
    const t = Date.now();
    while (aiCalls.length && t - aiCalls[0] > 60000) aiCalls.shift();
    if (aiCalls.length >= AI_PER_MINUTE) return sendJson(res, 429, { ok: false, error: 'too many commands this minute' });
    aiCalls.push(t);
    return readJson(req, async (err, body) => {
      if (err) return sendJson(res, 400, { ok: false, error: err.message });
      const text = String(body?.text || '').trim().slice(0, 300);
      if (!text) return sendJson(res, 400, { ok: false, error: 'say something' });
      try {
        const r = await understand(text, typeof body.room === 'string' ? body.room : null, body.rooms && typeof body.rooms === 'object' ? body.rooms : {});
        console.log(`Claude: "${text}" → ${r.actions.map((a) => `${a.type} ${a.output} ${a.on ? 'on' : 'off'}${a.level != null ? ` ${a.level}%` : ''}${a.at ? ` at ${a.at}` : ''}`).join(', ') || '(no actions)'}${r.reply ? ` · ${r.reply}` : ''}`);
        sendJson(res, 200, { ok: true, ...r });
      } catch (e) {
        const [code, msg] = aiError(e);
        console.warn(`Claude command failed: ${msg}`);
        sendJson(res, code, { ok: false, error: msg });
      }
    });
  }
  if (VOICE && url.pathname === '/mock/say' && req.method === 'POST') {
    return readJson(req, (err, body) => { const r = err ? { ok: false, error: err.message } : say(body.phrase); sendJson(res, r.ok ? 200 : 400, r); });
  }
  if (VOICE && url.pathname === '/mock/button' && req.method === 'POST') return sendJson(res, 200, pressButton());
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/mock/')) return sendJson(res, 404, { ok: false, error: 'not found' });

  // static app
  const file = path.join(APP_DIR, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(APP_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// ---------------------------------------------------------------- WebSocket (RFC 6455, text frames only)
const clients = new Set();

server.on('upgrade', (req, socket) => {
  if (new URL(req.url, 'http://x').pathname !== '/ws') return socket.destroy();
  const key = req.headers['sec-websocket-key'];
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  socket.cid = `c${++clientSeq}`;
  clients.add(socket);
  log(`ws client connected (${clients.size})`);
  send(socket, { type: 'hello', you: socket.cid, state: state() });

  let buf = Buffer.alloc(0);
  socket.heard = Date.now();
  const drop = () => { if (clients.delete(socket)) { log(`ws client gone (${clients.size})`); leave(socket); } };
  socket.on('data', (chunk) => {
    socket.heard = Date.now();
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const f = readFrame(buf);
      if (!f) break;
      buf = buf.subarray(f.length);
      if (f.opcode === 0x8) { socket.end(frame(Buffer.alloc(0), 0x8)); drop(); return; }
      if (f.opcode === 0x9) { socket.write(frame(f.payload, 0xA)); continue; }
      if (f.opcode === 0x1) onMessage(socket, f.payload.toString('utf8'));
    }
  });
  socket.on('close', drop);
  socket.on('error', drop);
});

function readFrame(b) {
  if (b.length < 2) return null;
  const opcode = b[0] & 0x0f, masked = b[1] & 0x80;
  let len = b[1] & 0x7f, off = 2;
  if (len === 126) { if (b.length < 4) return null; len = b.readUInt16BE(2); off = 4; }
  else if (len === 127) { if (b.length < 10) return null; len = Number(b.readBigUInt64BE(2)); off = 10; }
  const maskOff = off; if (masked) off += 4;
  if (b.length < off + len) return null;
  const payload = Buffer.from(b.subarray(off, off + len));
  if (masked) for (let i = 0; i < len; i++) payload[i] ^= b[maskOff + (i % 4)];
  return { opcode, payload, length: off + len };
}

function frame(payload, opcode = 0x1) {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len])
    : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff])
    : (() => { const h = Buffer.alloc(10); h[0] = 0x80 | opcode; h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2); return h; })();
  return Buffer.concat([head, payload]);
}

function send(socket, obj) { later(() => { if (!socket.destroyed) socket.write(frame(Buffer.from(JSON.stringify(obj)))); }); }
function broadcast(obj) { for (const s of clients) send(s, obj); }

function onMessage(socket, text) {
  let msg;
  try { msg = JSON.parse(text); } catch { return send(socket, { type: 'error', error: 'message is not JSON' }); }
  if (msg.type === 'ping') return send(socket, { type: 'pong', req: msg.req, t: msg.t });
  if (msg.type === 'get') return send(socket, { type: 'state', state: state() });
  if (msg.type === 'set') {
    const { output, req: rq, type, ...body } = msg;
    const r = applyCommand(output, body, 'app', rq);
    send(socket, { type: 'ack', req: rq, ...r });
    if (r.ok) record(socket, { kind: 'output', output, on: r.output.on, ...(r.output.kind !== 'switch' && body.level !== undefined ? { level: r.output.level } : {}) });
    return;
  }
  if (msg.type === 'identify') return identify(socket, msg);
  if (msg.type === 'automation') return send(socket, { type: 'ack', req: msg.req, ...onAutomation(socket, msg) });
  if (msg.type === 'appliance') return send(socket, { type: 'ack', req: msg.req, ...(STORES_APPLIANCES ? onAppliance(socket, msg) : { ok: false, error: 'this node can\'t store appliances' }) });
  send(socket, { type: 'error', req: msg.req, error: `unknown type "${msg.type}"` });
}

// ---------------------------------------------------------------- clocks
let last = Date.now();
setInterval(() => {
  const now = Date.now();
  stepSensors((now - last) / 1000);
  last = now;
  const t = { type: 'telemetry', node: { rssi: node.rssi, uptime_s: agoS(bootedAt) } };
  if (!VOICE) t.sensors = sensors();
  if (light.plugged) light.lux = Math.max(0, light.lux * (1 + (Math.random() - 0.5) * 0.04));   // a little flicker
  t.light = lightJson(false);
  broadcast(t);
}, TELEMETRY_MS);

if (!VOICE) {
  setInterval(() => {
    const s = [r1(temperature), r1(humidity)];
    history.push(s);
    if (history.length > HISTORY_LEN) history.shift();
    broadcast({ type: 'sample', interval_s: HISTORY_INTERVAL_S, sample: s });
  }, HISTORY_INTERVAL_S * 1000);
}

// keyboard, to act out the board from this terminal
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.on('data', (k) => {
    const c = k.toString();
    if (c === 'q' || c === '\u0003') process.exit(0);
    if (c === 'd') setLight(12, true);
    if (c === 'l') setLight(320, true);
    if (c === 'm') setLight(55, true);
    if (c === 'u') setLight(light.lux, !light.plugged);
    if (!VOICE) return;
    if (c === 'w') wake();
    if (c === '1') say('Turn on the light');
    if (c === '0') say('Turn off the light');
    if (c === 't') say('Toggle the light');
    if (c === 'b') pressButton();
  });
}

function log(s) { console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`); }

server.listen(PORT, () => {
  log(`${VOICE ? 'Voice-light' : 'HomeNode'} mock on http://localhost:${PORT}  (app + /api + /ws, ${LATENCY_MS} ms simulated latency)`);
  if (VOICE) log('keys: w = "Hi ESP", 1 = lights on, 0 = lights off, t = toggle, b = BOOT button, q = quit');
  log('light sensor keys: d = dark room, l = bright room, m = in between, u = unplug / plug back in');
  log(claude ? `Commands the app can't place go to Claude (${AI_MODEL})` : 'Claude commands off (to turn on: npm install @anthropic-ai/sdk, then ant auth login)');
});
