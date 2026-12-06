#!/usr/bin/env node
// HomeNode mock — pretends to be the ESP32 so the app can be built and tested without hardware.
// It speaks exactly the same protocol as firmware/home-node (see docs/API.md):
//   GET  /api/state            full state
//   GET  /api/history          the last hour of temperature/humidity samples
//   POST /api/outputs/:id      {"on":true} or {"level":40}
//   WS   /ws                   live push + commands
// and serves ../app as the web app, the way the ESP serves it from LittleFS.
//
// Zero dependencies (Node 18+). Run:   node mock-esp/server.mjs   then open http://localhost:8080
// Options (env):  PORT=8080  LATENCY_MS=30 (extra delay on every reply)  NAME="Living room"

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 8080);
const LATENCY_MS = Number(process.env.LATENCY_MS || 30);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../app');
const PROTO = 1;
const HISTORY_INTERVAL_S = 30;   // same as the firmware: one sample every 30 s
const HISTORY_LEN = 120;         // 120 × 30 s = the last hour
const TELEMETRY_MS = 2000;       // live sensor push

// ---------------------------------------------------------------- simulated node
const bootedAt = Date.now();
const node = {
  id: 'homenode-3c71bf',
  name: process.env.NAME || 'Living room',
  fw: '0.1.0-mock',
  ip: '127.0.0.1',
  rssi: -58,
  sensor: 'simulated',
};
const outputs = [
  { id: 'light', name: 'Ceiling light', kind: 'switch', pin: 26, on: true },
  { id: 'lamp', name: 'Desk lamp', kind: 'dimmer', pin: 25, on: true, level: 60 },
  { id: 'fan', name: 'Fan', kind: 'switch', pin: 27, on: false },
];
const comfort = { min_c: 20, max_c: 26 };
let temperature = 26.9, humidity = 61.4;

// a slow warm afternoon: drifts up, the fan pulls it down, a little sensor noise
function stepSensors(dt) {
  const fan = outputs.find((o) => o.id === 'fan').on;
  const target = fan ? 23.2 : 27.6;
  temperature += (target - temperature) * 0.004 * dt + (Math.random() - 0.5) * 0.03;
  humidity += ((fan ? 54 : 62) - humidity) * 0.003 * dt + (Math.random() - 0.5) * 0.08;
  node.rssi = Math.round(-58 + (Math.random() - 0.5) * 4);
}
const r1 = (v) => Math.round(v * 10) / 10;

// an hour of history, so the chart has something real-looking on first load
const history = [];
{
  let t = 25.4, h = 58.9;
  for (let i = 0; i < HISTORY_LEN; i++) {
    t += (27.0 - t) * 0.03 + (Math.random() - 0.5) * 0.08;
    h += (61.5 - h) * 0.03 + (Math.random() - 0.5) * 0.2;
    history.push([r1(t), r1(h)]);
  }
  temperature = history.at(-1)[0];
  humidity = history.at(-1)[1];
}

const sensors = () => ({ temperature_c: r1(temperature), humidity_pct: r1(humidity), ok: true });
const nodeInfo = () => ({ ...node, uptime_s: Math.floor((Date.now() - bootedAt) / 1000), heap_free: 201344 - Math.floor(Math.random() * 2048) });
const state = () => ({ proto: PROTO, node: nodeInfo(), sensors: sensors(), outputs, comfort });

// Apply a command. Same rules as the firmware: unknown id → error; level 0–100; a dimmer
// with level > 0 is on; "on" on a dimmer keeps its last level.
function applyCommand(id, body) {
  const out = outputs.find((o) => o.id === id);
  if (!out) return { ok: false, error: `no output "${id}"` };
  if (typeof body.on === 'boolean') out.on = body.on;
  if (body.level !== undefined) {
    if (out.kind !== 'dimmer') return { ok: false, error: `"${id}" is not a dimmer` };
    const lv = Math.round(Number(body.level));
    if (!Number.isFinite(lv) || lv < 0 || lv > 100) return { ok: false, error: 'level must be 0–100' };
    out.level = lv;
    if (body.on === undefined) out.on = lv > 0;
  }
  log(`set ${id} → ${JSON.stringify(out)}`);
  broadcast({ type: 'state', state: state() });
  return { ok: true, output: out };
}

// ---------------------------------------------------------------- HTTP
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon' };
const later = (fn) => setTimeout(fn, LATENCY_MS);

function sendJson(res, code, obj) {
  later(() => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
    return res.end();
  }
  if (url.pathname === '/api/state' && req.method === 'GET') return sendJson(res, 200, state());
  if (url.pathname === '/api/history' && req.method === 'GET') return sendJson(res, 200, { interval_s: HISTORY_INTERVAL_S, samples: history });
  const m = url.pathname.match(/^\/api\/outputs\/([\w-]+)$/);
  if (m && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'body is not JSON' }); }
      const r = applyCommand(m[1], body);
      sendJson(res, r.ok ? 200 : 400, r);
    });
    return;
  }
  if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: 'not found' });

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
  clients.add(socket);
  log(`ws client connected (${clients.size})`);
  send(socket, { type: 'hello', state: state() });

  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const f = readFrame(buf);
      if (!f) break;
      buf = buf.subarray(f.length);
      if (f.opcode === 0x8) { socket.end(frame(Buffer.alloc(0), 0x8)); return; }
      if (f.opcode === 0x9) { socket.write(frame(f.payload, 0xA)); continue; }
      if (f.opcode === 0x1) onMessage(socket, f.payload.toString('utf8'));
    }
  });
  const drop = () => { if (clients.delete(socket)) log(`ws client gone (${clients.size})`); };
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
    const r = applyCommand(output, body);
    return send(socket, { type: 'ack', req: rq, ...r });
  }
  send(socket, { type: 'error', req: msg.req, error: `unknown type "${msg.type}"` });
}

// ---------------------------------------------------------------- clocks
let last = Date.now();
setInterval(() => {
  const now = Date.now();
  stepSensors((now - last) / 1000);
  last = now;
  broadcast({ type: 'telemetry', sensors: sensors(), node: { rssi: node.rssi, uptime_s: nodeInfo().uptime_s } });
}, TELEMETRY_MS);

setInterval(() => {
  const s = [r1(temperature), r1(humidity)];
  history.push(s);
  if (history.length > HISTORY_LEN) history.shift();
  broadcast({ type: 'sample', interval_s: HISTORY_INTERVAL_S, sample: s });
}, HISTORY_INTERVAL_S * 1000);

function log(s) { console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`); }

server.listen(PORT, () => {
  log(`HomeNode mock on http://localhost:${PORT}  (app + /api + /ws, ${LATENCY_MS} ms simulated latency)`);
});
