// HomeNode app: talks to one ESP32 node over its local HTTP + WebSocket API (docs/API.md).
//
// Connection model:
//   1. Work out the node's address: the saved one, or the page's own host when the node served this page.
//   2. Open a WebSocket to ws://<node>/ws. The node answers with "hello" + the full state, then pushes
//      "telemetry" every 2 s, "state" whenever an output changes (with who changed it), "sample" every 30 s
//      on nodes with a sensor, and "voice" events on nodes with on-chip voice control.
//   3. Nodes with a sensor: load the last hour of readings once over HTTP (GET /api/history).
//   4. Commands go over the WebSocket ("set", acknowledged with "ack"); if the socket is down they fall back
//      to HTTP POST /api/outputs/:id. Every command is shown at once and rolled back if the node does not confirm.
//   5. A "ping" every 10 s measures the round trip. A dropped socket reconnects with back-off (1 s → 10 s).
//   6. On connecting, the app says who is using it ("identify": a name typed on this phone, the kind of device,
//      and the time, so a node without internet still knows the clock). The node tells every app who is here
//      ("people") and keeps the automations, which run on the node and remember who added them ("automations").
//
// The screen adapts to what the node has: a sensor (temperature tiles, chart), voice (voice tiles and panel),
// and any number of outputs (one control row each). An RGB LED (an output of kind "rgb") gets a colour picker,
// and while it's on, the app's background takes the colour the board shows, on every phone at once.
(() => {
  'use strict';

  const PING_MS = 10_000, ACK_TIMEOUT_MS = 4000, HTTP_TIMEOUT_MS = 4000, STALE_MS = 8000;
  const $ = (sel, root = document) => root.querySelector(sel);
  const bind = (name) => $(`[data-bind="${name}"]`);
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const nf1 = new Intl.NumberFormat('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const nf0 = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
  const MINUS = '−', NB = ' '; // true minus, no-break space between a figure and its unit
  const signed = (v) => (v < 0 ? MINUS + nf0.format(-v) : nf0.format(v));
  const clock = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const clockS = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const quote = (s) => `“${s}”`;

  // ------------------------------------------------------------------ app state (one source for every block)
  const app = {
    conn: 'connecting',          // connecting | live | offline | unset
    state: null,                 // last full state from the node
    history: null,               // { interval_s, samples: [[temp, hum], …], endedAt }
    rtt: null,                   // last round trip, ms
    lastData: null,              // Date of the last message from the node
    offlineSince: null,
    via: null,                   // 'WebSocket' | 'HTTP'
    pending: new Map(),          // req → { id, prev, t0, timer, via }
    ownReqs: new Set(),          // requests this app sent, so the node's echo of them is not logged twice
    rowError: new Map(),         // output id → message
    log: [],                     // activity, newest first
    you: null,                   // the node's id for this app's connection, to mark "You" among the people
    waiters: new Map(),          // req → { resolve, reject, timer } for requests that wait for the node's answer
  };

  // who is using this phone: a name tag the person types, not a login (there is no password yet)
  const stored = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
  const me = { name: stored('homenode.name').trim(), device: deviceLabel(), key: browserKey() };
  // a random id for this browser, so a reload takes over its old place in "Who's here" instead of showing twice
  function browserKey() {
    try {
      let k = localStorage.getItem('homenode.key');
      if (!k) { k = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('homenode.key', k); }
      return k;
    } catch { return ''; }
  }
  function deviceLabel() {
    const ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
    if (/CrOS/.test(ua)) return 'Chromebook';
    if (/Macintosh/.test(ua)) return 'Mac';
    if (/Windows/.test(ua)) return 'Windows PC';
    if (/Linux/.test(ua)) return 'Linux computer';
    return 'Browser';
  }

  // ------------------------------------------------------------------ what this node has
  const S = () => app.state;
  const hasSensor = () => !!S()?.sensors && S().node?.sensor !== 'none';
  const voiceOf = () => S()?.voice || null;
  const comfortOf = () => S()?.comfort || { min_c: 20, max_c: 26 };
  const roomName = () => S()?.node?.name || 'Your room';
  // the room the temperature sensor sits in (the node says; living room if it doesn't), and a reading to show
  const sensorRoom = () => (ROOMS[S()?.sensors?.room] ? S().sensors.room : 'living');
  const sensorRoomName = () => ROOMS[sensorRoom()].name;
  const hasReading = () => hasSensor() && Number.isFinite(S().sensors?.temperature_c);

  // ------------------------------------------------------------------ where is the node?
  const saved = () => (localStorage.getItem('homenode.address') || '').trim();
  function nodeHost() {
    const a = saved();
    if (a) return a.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    if (location.protocol.startsWith('http') && !window.Capacitor) return location.host;
    return null; // opened from file://, or the Android app (its page is localhost), with no address saved
  }
  // Served over https (e.g. through a tunnel) by the node itself: talk back to that same host over https/wss.
  // A node at a saved address is still plain http, which an https page can't reach (see connect()).
  const sameSecureHost = () => location.protocol === 'https:' && !saved();
  const httpBase = () => `${sameSecureHost() ? 'https' : 'http'}://${nodeHost()}`;
  const wsUrl = () => `${sameSecureHost() ? 'wss' : 'ws'}://${nodeHost()}/ws`;

  // ------------------------------------------------------------------ transport
  let ws = null, retry = 0, retryTimer = null, pingTimer = null, reqSeq = 0;
  const nextReq = () => `r${++reqSeq}`;

  function connect() {
    clearTimeout(retryTimer);
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
    if (!nodeHost()) { setConn('unset'); return; }
    if (location.protocol === 'https:' && !sameSecureHost()) {
      // Browsers block ws:// and http:// calls from an https page (mixed content).
      setConn('offline', 'This page is on https, so the browser blocks calls to the node. Open the app from the node itself.');
      return;
    }
    setConn(app.state ? 'offline' : 'connecting');
    let sock;
    try { sock = new WebSocket(wsUrl()); } catch { scheduleRetry(); return; }
    ws = sock;
    sock.onopen = () => {
      retry = 0;
      app.via = 'WebSocket';
      setConn('live');
      addLog(app.log.length ? 'Reconnected' : 'Connected', `WebSocket to ${nodeHost()}`, false, 'link');
      identify();
      ping();
      clearInterval(pingTimer);
      pingTimer = setInterval(ping, PING_MS);
    };
    sock.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      app.lastData = new Date();
      onMessage(msg);
    };
    sock.onclose = () => {
      clearInterval(pingTimer);
      if (ws !== sock) return;
      ws = null;
      if (app.conn === 'live') addLog('Link dropped', 'Trying again', true, 'link');
      setConn('offline');
      scheduleRetry();
    };
    sock.onerror = () => {}; // onclose follows
  }

  function scheduleRetry() {
    const wait = Math.min(10_000, 1000 * 2 ** retry++);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, wait);
  }

  function send(obj) { if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(obj)); return true; } return false; }
  function ping() { send({ type: 'ping', req: nextReq(), t: performance.now() }); }
  const identify = () => send({ type: 'identify', name: me.name, device: me.device, key: me.key, time: Date.now(), tz_min: -new Date().getTimezoneOffset() });

  // a request that waits for the node's "ack": resolves with it, or fails with the node's reason
  function ask(obj) {
    return new Promise((resolve, reject) => {
      const req = nextReq();
      if (!send({ ...obj, req })) { reject(new Error('Not connected to the node')); return; }
      const timer = setTimeout(() => { app.waiters.delete(req); reject(new Error('No reply from the node')); }, ACK_TIMEOUT_MS);
      app.waiters.set(req, { resolve, reject, timer });
    });
  }

  async function http(path, opts = {}) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), opts.timeout || HTTP_TIMEOUT_MS);
    try {
      const res = await fetch(httpBase() + path, { ...opts, signal: ctl.signal, headers: { 'Content-Type': 'application/json' } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      return body;
    } finally { clearTimeout(t); }
  }

  async function loadHistory() {
    try {
      const h = await http('/api/history');
      app.history = { interval_s: h.interval_s, samples: h.samples, endedAt: new Date() };
      renderChart();
    } catch { /* the chart keeps its empty frame; the next sample fills it */ }
  }

  // ------------------------------------------------------------------ messages from the node
  // "_ago_s" figures from the node become clock times here, once, when they arrive (the node has no clock)
  function absorbState(st) {
    const now = Date.now();
    for (const o of st.outputs || []) o.changedAt = new Date(now - (o.changed_ago_s ?? 0) * 1000);
    st.outputs = [...(st.outputs || []), ...localDevices(st).filter((o) => !(st.outputs || []).some((n) => n.id === o.id))];
    if (st.voice?.last) st.voice.last.at = new Date(now - (st.voice.last.ago_s ?? 0) * 1000);
    if (st.node) st.node.bootedAt = new Date(now - (st.node.uptime_s ?? 0) * 1000);
    if (st.people) absorbPeople(st.people);
    if (st.automations) absorbAutomations(st.automations);
    return st;
  }
  const back = (s) => new Date(Date.now() - (s ?? 0) * 1000);
  function absorbPeople(list) {
    for (const p of list) {
      p.sinceAt = back(p.since_ago_s);
      if (p.seen_ago_s != null) p.seenAt = back(p.seen_ago_s);
      for (const a of p.actions || []) a.at = back(a.ago_s);
    }
    return list;
  }
  function absorbAutomations(list) {
    for (const a of list) {
      a.createdAt = back(a.created_ago_s);
      if (a.last_run_ago_s != null) a.lastRunAt = back(a.last_run_ago_s);
      if (a.taken_over_s != null) a.takenUntil = new Date(Date.now() + a.taken_over_s * 1000);   // "keep N lux": someone took over
    }
    return list;
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'hello':
        app.you = msg.you || null;
        // falls through
      case 'state': {
        const firstState = !app.state;
        app.state = absorbState(msg.state);
        if (msg.change) logChange(msg.change);
        if (hasSensor() && (firstState || msg.type === 'hello') && !app.history) loadHistory();
        render();
        break;
      }
      case 'telemetry':
        if (!app.state) return;
        if (msg.sensors) app.state.sensors = msg.sensors;
        if (msg.light) app.state.light = { ...app.state.light, ...msg.light };
        Object.assign(app.state.node, msg.node);
        renderReadout(); renderFacts(); renderRoom(); renderClimate(); renderRoomGlance();
        break;
      case 'sample':
        if (!app.history) app.history = { interval_s: msg.interval_s, samples: [] };
        app.history.samples.push(msg.sample);
        if (app.history.samples.length > 120) app.history.samples.shift();
        app.history.endedAt = new Date();
        renderChart();
        break;
      case 'voice':
        onVoice(msg);
        break;
      case 'people':
        if (!app.state) return;
        app.state.people = absorbPeople(msg.people || []);
        renderPeople();
        renderUsers();
        break;
      case 'automations':
        if (!app.state) return;
        app.state.automations = absorbAutomations(msg.automations || []);
        if (msg.change) logAutomation(msg.change);
        renderAutomations();
        break;
      case 'pong':
        app.rtt = Math.round(performance.now() - msg.t);
        renderLink();
        break;
      case 'ack': {
        const w = app.waiters.get(msg.req);
        if (w) {
          clearTimeout(w.timer);
          app.waiters.delete(msg.req);
          if (msg.ok) w.resolve(msg); else w.reject(new Error(msg.error || 'The node said no'));
          break;
        }
        settle(msg.req, msg.ok, msg.error, msg.output);
        break;
      }
      case 'error':
        addLog('Node refused a message', msg.error, true, 'link');
        break;
    }
  }

  // wake word, command heard, back to waiting: the state that follows carries the truth, this is for speed
  function onVoice(msg) {
    if (msg.event === 'wake') VoiceFx.listening(true);
    if (msg.event === 'timeout') VoiceFx.listening(false);
    if (msg.event === 'command') { VoiceFx.listening(true); if (msg.phrase) VoiceFx.said(msg.phrase); }
    const v = voiceOf();
    if (!v) return;
    if (msg.event === 'wake') v.listening = true;
    if (msg.event === 'timeout') v.listening = false;
    if (msg.event === 'command') { v.heard = (v.heard || 0) + 1; v.last = { phrase: msg.phrase, at: new Date() }; }
    renderReadout(); renderVoice();
  }

  // ---- the board heard its wake word: every open app's screen edge glows (blue-teal, like the board's RGB LED while
  // it listens) until it stops listening. A command it understood comes up in the middle in glass letters, letter by
  // letter, holds, then dissolves. Nothing to click: it never gets in the way. Reduced motion: plain fades.
  const VoiceFx = (() => {
    const aura = document.createElement('div'), said = document.createElement('div');
    aura.className = 'voice-aura'; aura.setAttribute('aria-hidden', 'true');
    said.className = 'voice-said'; said.setAttribute('role', 'status'); said.setAttribute('aria-live', 'polite');
    document.body.append(aura, said);
    let auraTimer = 0, saidTimer = 0;
    function listening(on) {
      clearTimeout(auraTimer);
      if (on && !aura.classList.contains('on')) { aura.classList.remove('wake'); void aura.offsetWidth; aura.classList.add('wake'); }   // flares up once
      aura.classList.toggle('on', on);
      if (on) auraTimer = setTimeout(() => aura.classList.remove('on'), 15000);   // in case the "timeout" never comes
    }
    function show(phrase) {
      clearTimeout(saidTimer);
      let i = 0;
      const words = String(phrase).trim().split(/\s+/).map((w) => `<span class="vs-word">${[...w].map((ch) => `<span class="vs-ch" style="--i:${i++}">${esc(ch)}</span>`).join('')}</span>`);
      said.innerHTML = `<span class="vs-sr">Heard ${esc(quote(phrase))}</span><p class="vs-line" aria-hidden="true">${words.join(' ')}</p>`;
      said.style.setProperty('--n', String(i));
      said.dataset.state = 'in';
      saidTimer = setTimeout(() => {                   // held long enough to read, then out, and gone
        said.dataset.state = 'out';
        saidTimer = setTimeout(() => { said.dataset.state = ''; said.innerHTML = ''; }, 700 + i * 18);
      }, 2300 + i * 35);
    }
    return { listening, said: show };
  })();

  const BY_WORDS = { voice: 'by voice', button: 'with the button on the board', app: 'from the app', automation: 'by an automation', restored: 'as it was before a power cut', boot: 'at start-up' };
  const automationName = (id) => S()?.automations?.find((a) => a.id === id)?.name;
  function logChange(ch) {
    if (ch.req && app.ownReqs.has(ch.req)) return;          // our own command: its ack logs it, with the round trip
    const out = S()?.outputs.find((o) => o.id === ch.output);
    const what = ch.color && ch.on ? `${out?.name || ch.output} is ${ch.color.toUpperCase()}` : `${out?.name || ch.output} switched ${ch.on ? 'on' : 'off'}`;
    const v = voiceOf();
    const how = ch.by === 'voice' && v?.last ? `By voice: ${quote(v.last.phrase)}`
      : ch.by === 'button' ? 'With the BOOT button on the board'
      : ch.by === 'app' ? 'From another phone or app'
      : ch.by === 'automation' ? `By automation ${quote(automationName(ch.rule) || ch.rule || '')}`
      : `${BY_WORDS[ch.by] || ch.by}`.replace(/^./, (c) => c.toUpperCase());
    addLog(what, how, false, ch.by);
  }

  // an automation was added, removed, paused or resumed, on this phone or another
  function logAutomation(ch) {
    if (ch.op === 'ran') return;                       // the output change it made is logged on its own
    const name = ch.name || automationName(ch.id) || 'An automation';
    if (ch.op === 'add') addLog(`New automation ${quote(name)}`, `Added by ${ch.by}`, false, 'automation');
    else if (ch.op === 'remove') addLog(`Automation removed`, `${quote(name)}, by ${ch.by}`, false, 'automation');
    else if (ch.op === 'enable') addLog(`${quote(name)} ${ch.enabled ? 'resumed' : 'paused'}`, `By ${ch.by}`, false, 'automation');
    else if (ch.op === 'taken') addLog(`${quote(name)} waits 30 minutes`, 'The light was switched by hand', false, 'automation');
    else if (ch.op === 'resumed') addLog(`${quote(name)} is back in charge`, 'Keeping the light level again', false, 'automation');
  }

  // ------------------------------------------------------------------ commands
  function setOutput(id, patch) {
    const out = S()?.outputs.find((o) => o.id === id);
    if (!out) return;
    const prev = { on: out.on, level: out.level, color: out.color, by: out.by, changedAt: out.changedAt };
    Object.assign(out, patch, { by: 'app', changedAt: new Date() });   // show it at once
    if (patch.level !== undefined && patch.on === undefined) out.on = patch.level > 0;
    if (patch.color !== undefined && patch.on === undefined && patch.level === undefined) out.on = true;   // picking a colour lights it
    if (patch.tone !== undefined && patch.on === undefined) out.on = true;                                    // and so does a tone
    app.rowError.delete(id);
    if (out.local) {                                   // kept on this phone: it switches here, in the app only
      if (out.kind !== 'switch' && out.on && !out.level) out.level = 100;
      saveLocal();
      renderOutputs();
      addLog(describe(out, patch), 'On this phone', false, 'app');
      return;
    }
    const req = nextReq();
    app.ownReqs.add(req);
    const entry = { id, prev, patch, t0: performance.now(), via: 'WebSocket' };
    app.pending.set(req, entry);
    renderOutputs();

    if (send({ type: 'set', req, output: id, ...patch })) {
      entry.timer = setTimeout(() => settle(req, false, 'No reply from the node'), ACK_TIMEOUT_MS);
    } else {
      entry.via = 'HTTP';
      http(`/api/outputs/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(patch) })
        .then((r) => settle(req, true, null, r.output))
        .catch((e) => settle(req, false, e.name === 'AbortError' ? 'No reply from the node' : e instanceof TypeError ? 'The node is not reachable' : e.message));
    }
  }

  function settle(req, ok, error, confirmed) {
    const p = app.pending.get(req);
    if (!p) return;
    clearTimeout(p.timer);
    app.pending.delete(req);
    const out = S()?.outputs.find((o) => o.id === p.id);
    const ms = Math.round(performance.now() - p.t0);
    if (ok) {
      if (out && confirmed) { const { changed_ago_s, ...rest } = confirmed; Object.assign(out, rest); }
      addLog(describe(out, p.patch), `From this app, ${nf0.format(ms)} ms`, false, 'app');
    } else {
      if (out) Object.assign(out, p.prev);          // roll back
      app.rowError.set(p.id, `${error || 'Failed'}. Try again.`);
      addLog(`${out?.name || p.id}: not changed`, error || 'Failed', true, 'app');
    }
    renderOutputs();
  }

  function describe(out, patch) {
    if (!out) return 'Output changed';
    if (patch.color !== undefined) return `${out.name} set to ${patch.color.toUpperCase()}`;
    if (patch.tone !== undefined) return `${out.name} set to ${TONE_WORD[patch.tone] || patch.tone}`;
    if (patch.level !== undefined) return `${out.name} set to ${patch.level} %`;
    return `${out.name} switched ${out.on ? 'on' : 'off'}`;
  }
  const isPending = (id) => [...app.pending.values()].some((p) => p.id === id);

  // ------------------------------------------------------------------ devices kept on this phone
  // A node whose firmware can't store appliances still lets people add them: they're kept in this browser, one list
  // per node, and switch in the app only (no port drives them, so they aren't sent to the node). They show with
  // the node's own outputs, in their rooms, with their light; their cards say they're on this phone.
  const localKey = (st = S()) => `homenode.devices.${st?.node?.id || 'node'}`;
  const localLists = new Map();
  function localDevices(st = S()) {
    const k = localKey(st);
    if (!localLists.has(k)) {
      let list = [];
      try { list = JSON.parse(localStorage.getItem(k) || '[]'); } catch { /* none yet */ }
      localLists.set(k, (Array.isArray(list) ? list : []).filter((o) => o && typeof o.id === 'string' && ROOMS[o.room])
        .map((o) => ({ ...o, local: true, added: true, pin: null, changedAt: new Date(o.changedAt || Date.now()) })));
    }
    return localLists.get(k);
  }
  function saveLocal() {
    try { localStorage.setItem(localKey(), JSON.stringify(localDevices().map(({ changedAt, pins, ...o }) => ({ ...o, changedAt: +changedAt })))); } catch { /* this visit only */ }
  }
  // the same answers the node gives to "appliance" (docs/API.md), for a device kept here
  function localAppliance(op, id, a = {}) {
    const list = localDevices(), outs = S().outputs;
    if (op === 'add') {
      let n = 1;
      while (outs.some((o) => o.id === `phone${n}`)) n++;
      const nid = a.fixture ? `phone${n}` : a.id;
      if (outs.some((o) => o.id === nid)) throw new Error('That one is already connected');
      const o = { id: nid, name: a.name, kind: a.kind, pin: null, room: a.room, ...(a.fixture ? { fixture: a.fixture } : {}), on: false,
        ...(a.kind !== 'switch' ? { level: 100 } : {}), ...(a.kind === 'rgb' ? { color: '#ff4fa3' } : {}),
        local: true, added: true, added_by: me.name || 'You', by: 'app', changedAt: new Date() };
      list.push(o); outs.push(o);
    } else {
      const o = list.find((x) => x.id === id);
      if (!o) throw new Error('It isn’t on this phone any more');
      if (op === 'remove') { list.splice(list.indexOf(o), 1); outs.splice(outs.indexOf(o), 1); }
      if (op === 'update') {
        const { fixture, pin, pins, ...rest } = a;
        Object.assign(o, rest);
        if (fixture) o.fixture = { ...o.fixture, x: fixture.x, y: fixture.y };
        if (o.kind === 'switch') delete o.level; else if (o.level === undefined) o.level = 100;
      }
    }
    saveLocal();
    renderOutputs();
    return { ok: true };
  }
  // add, change or remove a device: on the node when it keeps them (and for its own outputs), else on this phone
  function applianceOp(op, id, appliance) {
    const o = id ? S()?.outputs.find((x) => x.id === id) : null;
    if (o?.local || (op === 'add' && !nodeStores())) {
      try { return Promise.resolve(localAppliance(op, id, appliance)); } catch (err) { return Promise.reject(err); }
    }
    return ask({ type: 'appliance', op, ...(id ? { id } : {}), ...(appliance ? { appliance } : {}) });
  }

  // ------------------------------------------------------------------ connection state
  let connNote = null;
  function setConn(conn, note = null) {
    if (conn === 'offline' && app.conn !== 'offline') app.offlineSince = new Date();
    if (conn === 'live') app.offlineSince = null;
    app.conn = conn;
    connNote = note;
    render();
  }

  // kind picks the chip's icon: voice | button | app | restored | link
  function addLog(what, how, err = false, kind = 'app') {
    app.log.unshift({ what, how, err, kind, at: new Date() });
    app.log.length = Math.min(app.log.length, 6);
    if (err) showToast(what, how);
  }

  // ------------------------------------------------------------------ icons (24×24 outline)
  const ICON = {
    temp: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 10v6"/><path d="M17 6h3M17 9h2"/>',
    drop: '<path d="M12 3.5s6 6.4 6 10.5a6 6 0 0 1-12 0c0-4.1 6-10.5 6-10.5z"/><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>',
    bulb: '<path d="M9 17h6M10 20.5h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5.9 1.2.9 2V17h5.4v-1.2c0-.8.3-1.5.9-2A6 6 0 0 0 12 3z"/>',
    pendant: '<path d="M12 2v5"/><path d="M5 15a7 7 0 0 1 14 0z"/><path d="M10 18a2 2 0 0 0 4 0"/>',
    floorlamp: '<path d="M8 3h8l2.5 7h-13z"/><path d="M12 10v10M8.5 21h7"/>',
    strip: '<path d="M3 5h18v3H3z"/><path d="M6.5 8v1M10 8v1M14 8v1M17.5 8v1"/><path d="M5 13l-1.5 3M9.5 13l-.5 3M14.5 13l.5 3M19 13l1.5 3"/><path d="M4 20h16"/>',
    fan: '<circle cx="12" cy="10" r="1.4"/><path d="M12 8.6C12 5 13.5 3 15.5 3.6 17.4 4.2 16 7.6 13.2 9.2M13.3 10.6c3.1 1.8 4 4.2 2.6 5.6-1.4 1.4-3.9-1.2-4-4.4M10.7 10.6C7.6 12.4 5 12 4.6 10c-.4-2 3.3-2.6 6-1"/><path d="M12 11.5V20M8.5 21h7"/>',
    plug: '<path d="M9 3v5M15 3v5M6.5 8h11v3a5.5 5.5 0 0 1-11 0z"/><path d="M12 16.5V21"/>',
    hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10.5V4.5a1.5 1.5 0 0 1 3 0V11M14 10.5V6a1.5 1.5 0 0 1 3 0v8.5a6.5 6.5 0 0 1-13 0V11a1.5 1.5 0 0 1 3 0"/>',
    phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    link: '<path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.2a9.5 9.5 0 0 1 13 0M8.6 15.3a5 5 0 0 1 6.8 0"/><circle cx="12" cy="18.6" r="1" fill="currentColor"/>',
    restore: '<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/>',
    auto: '<circle cx="12" cy="13.5" r="7"/><path d="M12 10v3.5l2.5 2"/><path d="M9.5 3h5M12 3v3.5"/>',
    person: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    up: '<path d="m6 15 6-6 6 6"/>',
    stairs: '<path d="M3.5 20.5h4.5v-4h4v-4h4v-4h4.5"/><path d="M3.5 20.5v-2.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    hood: '<path d="M9.5 3.5h5v5h-5zM4 12.5 9.5 8.5h5l5.5 4z"/><path d="M8 16.5v3M12 16.5v4M16 16.5v3"/>',
    kettle: '<path d="M6.5 9.5h10l-1 10h-8z"/><path d="M8 9.5 9 6h5l1 3.5M16.5 11.5h1.5a2 2 0 0 1 0 4h-1.9"/><path d="M10 3.5h3"/>',
    garage: '<path d="M3 20V9l9-5 9 5v11"/><path d="M6.5 20v-8h11v8M6.5 14.5h11M6.5 17h11"/>',
    ac: '<rect x="3" y="5" width="18" height="7" rx="2"/><path d="M6.5 9.5h11M8 15.5l-1 3M12 15.5v3.5M16 15.5l1 3"/>',
    tablelamp: '<path d="M8 4h8l3 8H5z"/><path d="M12 12v6M8.5 20h7"/>',
    desklamp: '<path d="M5 20h8M9 20l3-8 5 2"/><path d="m15.5 5.5 4 4-3 2.5-4-4z"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    tune: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    vacuum: '<circle cx="12" cy="12.5" r="8.5"/><path d="M5.6 8.6a8.5 8.5 0 0 1 12.8 0"/><circle cx="12" cy="13.5" r="2.2"/>',
    grip: '<circle cx="9" cy="6" r="1.2" fill="currentColor"/><circle cx="15" cy="6" r="1.2" fill="currentColor"/><circle cx="9" cy="12" r="1.2" fill="currentColor"/><circle cx="15" cy="12" r="1.2" fill="currentColor"/><circle cx="9" cy="18" r="1.2" fill="currentColor"/><circle cx="15" cy="18" r="1.2" fill="currentColor"/>',
    trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/><path d="M10 11v5.5M14 11v5.5"/>',
    flood: '<path d="M3 4.5v7M3 8h2.5"/><path d="M5.5 5h9.5a2 2 0 0 1 2 2v3.5H5.5z"/><path d="M8 14l-1.5 5M11.5 14v5.5M15 14l1.5 5"/>',
    sconce: '<path d="M4 6v8M4 10h5"/><path d="M9 7.5h5l3 6H6z"/><path d="M8.5 16.5l-1 3M11.5 16.5v3.5M14.5 16.5l1 3"/>',
    curtains: '<path d="M3 4h18"/><path d="M5 4v16h4c-.6-4.5.2-9 2-16M19 4v16h-4c.6-4.5-.2-9-2-16"/><path d="M7 8v8M17 8v8"/>',
    rgblamp: '<circle cx="12" cy="9" r="6"/><path d="M12 15v4.5M8 20.5h8"/><path d="M9.3 6.6A3.2 3.2 0 0 1 12 5.2"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name] || ICON.plug}</svg>`;
  const GLYPH_FOR = { light: 'pendant', lamp: 'strip', fan: 'fan', dining_light: 'pendant', kitchen_light: 'pendant', hood: 'hood', kettle: 'kettle',
    garage_door: 'garage', garage_light: 'strip', bed1_light: 'tablelamp', bed1_ac: 'ac', bed2_light: 'pendant', bed2_lamp: 'desklamp', bed3_light: 'pendant', bed3_ac: 'ac', bath_light: 'strip', stair_lights: 'stairs', nook_light: 'strip', nook_lamps: 'sconce', security_lights: 'flood', carport_light: 'flood', curtains: 'curtains' };
  const FIXTURE_GLYPH = { pendant: 'pendant', lamp: 'floorlamp', strip: 'strip', rgblamp: 'rgblamp', vacuum: 'vacuum', fan: 'fan', socket: 'plug', curtains: 'curtains' };
  const glyphOf = (o) => GLYPH_FOR[o.id] || (o.fixture && FIXTURE_GLYPH[o.fixture.type]) || (o.kind === 'dimmer' ? 'floorlamp' : 'bulb');
  // what a card's glyph glows like when it's on: warm for a light, teal for a fan or a vacuum, its colour for an RGB LED
  const rowKind = (o) => (o.id === 'fan' || /_ac$/.test(o.id) || o.fixture?.type === 'fan' || o.fixture?.type === 'vacuum' || Rooms.opens(o, Rooms.ROOMS[Scene.roomOf(o)]) ? 'fan' : o.kind);
  // Anyone can add a device once the node is there. A node that stores them ("appliances" in features) keeps them
  // for every phone; on any other node they're kept on this phone (below: devices kept on this phone).
  const canAdd = () => !!S();
  const nodeStores = () => !!S()?.features?.includes('appliances');
  // The node's output pins are its ports, named by their GPIO number: "GPIO 8" is the pad marked 8 on the board,
  // the same one on every phone.
  const portNo = (pin) => pin;
  const portWord = (pin) => (pin == null ? 'GPIO ?' : `GPIO ${pin}`);
  const portsOf = (o) => (o.pins?.length ? o.pins : o.pin != null ? [o.pin] : []);
  const portOption = (p, sel) => `<option value="${p}" title="GPIO ${p}"${sel ? ' selected' : ''}>${portWord(p)}</option>`;
  // which room an output is in (rooms.js); what its two states are called
  const { ROOMS, ORDER } = Rooms;
  const roomOf = (o) => Scene.roomOf(o);
  // "outside" isn't a room you can open: it's the front of the house (the security lights, exterior.js). Lists
  // show it after the rooms.
  const AREAS = [...ORDER, 'outside'];
  const areaName = (id) => (id === 'outside' ? 'Outside' : ROOMS[id].name);
  // The order of the appliances in each room, as arranged on the Appliances screen: kept on this phone, per node
  // (the node doesn't keep an order). Every list of them uses it: the Appliances screen, each room, the panel.
  // Ones it doesn't know yet (just added) come after the rest of their room.
  const orderKey = () => `homenode.order.${S()?.node?.id || 'node'}`;
  let orderCache = { key: '', ids: [] };
  function savedOrder() {
    const k = orderKey();
    if (orderCache.key !== k) {
      let ids = [];
      try { ids = JSON.parse(localStorage.getItem(k) || '[]'); } catch { /* none yet */ }
      orderCache = { key: k, ids: Array.isArray(ids) ? ids : [] };
    }
    return orderCache.ids;
  }
  function saveOrder(ids) {
    orderCache = { key: orderKey(), ids };
    try { localStorage.setItem(orderKey(), JSON.stringify(ids)); } catch { /* this visit only */ }
  }
  function ordered(list) {
    const ids = savedOrder();
    if (!ids.length) return list;
    const at = new Map(ids.map((id, i) => [id, i]));
    return list.map((o, i) => [o, at.has(o.id) ? at.get(o.id) : ids.length + i]).sort((a, b) => a[1] - b[1]).map(([o]) => o);
  }
  // every output, room by room, each room in its arranged order
  const groupedOutputs = (outs = S()?.outputs || []) => AREAS.map((id) => [id, ordered(outs.filter((o) => roomOf(o) === id))]).filter(([, l]) => l.length);
  const roomOutputs = (id) => (S()?.outputs || []).filter((o) => roomOf(o) === id);
  const stateWord = (o, on) => (Rooms.opens(o, ROOMS[roomOf(o)]) ? (on ? 'open' : 'closed') : on ? 'on' : 'off');
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  let roomId = 'living';             // the room the room view shows
  const inRoom = (id) => ROOMS[id].phrase || (/\d$/.test(ROOMS[id].name) ? ROOMS[id].name.toLowerCase() : `the ${ROOMS[id].name.toLowerCase()}`);   // "in bedroom 1", "in the kitchen"
  const KIND_ICON = { voice: 'mic', button: 'hand', app: 'phone', restored: 'restore', link: 'link', boot: 'restore', automation: 'auto' };

  // a dotted bar: n dots, the first `filled` of them lit
  const dots = (n, filled, cls = '') => `<span class="dots ${cls}" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i${i < filled ? ' class="on"' : ''}></i>`).join('')}</span>`;
  const unit = (v, u) => `${v}<small>${u}</small>`;

  // ------------------------------------------------------------------ rendering
  function render() {
    applyPanel();
    renderTop();
    renderRoom();
    renderReadout();
    renderScene();
    renderSky();
    renderControls();
    renderFacts();
    renderLink();
    renderClimate();
    renderChart();
    renderVoice();
    renderPeople();
    renderAutomations();
    renderUsers();
    renderHow();
    renderAppliances();
    hintCommand();
  }
  function renderOutputs() { renderControls(); renderScene(); renderReadout(); renderLed(); renderAppliances(); hintCommand(); }   // renderControls also does the room view's list
  // the command box's example: a colour tone, when there's a light with tones ("Make the lamp warm")
  function hintCommand() {
    const t = S()?.outputs.find((o) => o.tones), box = bind('cmdText');
    box.placeholder = t ? `Make the ${/^[a-z ]+$/i.test(t.name) && !/tone/i.test(t.name) ? t.name.toLowerCase() : 'lamp'} warm` : 'Dim the nook to 40';
  }

  // how an output got to where it is: "On by voice, 18:52"
  function provenance(o) {
    if (!o.by || o.by === 'boot') return `${cap(stateWord(o, o.on))} since start-up`;
    return `${cap(stateWord(o, o.on))} ${BY_WORDS[o.by] || o.by}, ${clock(o.changedAt || new Date())}`;
  }

  // ---- the header's glass: the time and the weather outside, the living room's temperature, the daylight
  const greet = (h) => (h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening');
  const firstName = () => (me.name || '').split(/\s+/)[0];
  // how much daylight there is outside, 0…100: measured sunlight from the weather when it is fresh, otherwise
  // the sun's height from the clock, dimmed by the cloud cover if we know it
  function daylightPct(info) {
    const w = Weather.current(), fresh = w && Weather.state() === 'ok' && !info.preview;
    if (fresh && w.rad != null) return Math.min(100, Math.round(w.rad / 9.5));
    const clouds = w && !info.preview ? 1 - 0.75 * Math.pow((w.cloud ?? 0) / 100, 3.4) : 1;
    return Math.round(100 * info.day * (0.04 + 0.96 * info.height) * clouds);
  }
  const LIGHT_WORD = (p) => (p < 1 ? 'Dark outside' : p < 12 ? 'Dim outside' : p < 40 ? 'Soft light' : p < 75 ? 'Bright' : 'Full sun');
  // a point on the arc (centre 32,34, radius 26, from the left end over the top to the right end)
  const arcAt = (t) => [32 - 26 * Math.cos(Math.PI * t), 34 - 26 * Math.sin(Math.PI * t)];

  function renderTop() {
    const now = Daylight.now(), info = Daylight.at(now);
    bind('today').textContent = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    bind('today').setAttribute('datetime', now.toISOString().slice(0, 10));
    bind('clock').textContent = clock(now);
    const who = firstName();
    bind('greeting').textContent = who ? `${greet(now.getHours())}, ${who}` : greet(now.getHours());
    renderWeather();
    renderRoomGlance();
    // daylight
    const pct = daylightPct(info), t = pct / 100, [kx, ky] = arcAt(t);
    bind('lightArc').style.strokeDasharray = `${pct} 200`;   // the gap is longer than the path: no dot at its far end at 0 %
    bind('lightKnob').setAttribute('cx', kx.toFixed(1)); bind('lightKnob').setAttribute('cy', ky.toFixed(1));
    bind('lightPct').innerHTML = `${pct}<small>%</small>`;
    const sky = bind('sky');
    sky.dataset.phase = info.phase;
    sky.textContent = info.preview ? `Preview · ${info.label}` : pct < 1 ? info.label : LIGHT_WORD(pct);
    bind('lightGlance').setAttribute('aria-label', `Daylight outside ${pct} %, ${info.label}${info.preview ? ' (preview time)' : ''}`);
    bind('lightGlance').title = `Daylight outside: ${pct} % of full sun · ${info.label}\n${renderTheme()}`;
  }

  function renderWeather() {
    const el = bind('weather'), st = Weather.state(), w = Weather.current(), c = Weather.city();
    el.dataset.state = st;
    if (st === 'none') {
      el.innerHTML = `${Weather.icon('partly', true)}<span class="g-wx-text"><span class="g-wx-add">Add your city</span><span class="g-label">for the weather</span></span>`;
      el.setAttribute('aria-label', 'Add your city for the weather outside');
      return;
    }
    if (!w) {
      el.innerHTML = `${Weather.icon('cloudy', true)}<span class="g-wx-text"><span class="g-wx-temp">–</span><span class="g-label">${st === 'error' ? 'No internet' : 'Asking…'}</span></span>`;
      el.setAttribute('aria-label', `Weather in ${c.name}: ${st === 'error' ? 'no answer, the phone may have no internet' : 'loading'}`);
      return;
    }
    const d = Weather.describe(w.code), old = st === 'stale' ? ` · ${clock(w.at)}` : '';
    el.innerHTML = `${Weather.icon(d.kind, w.isDay)}<span class="g-wx-text"><span class="g-wx-temp num">${Math.round(w.temp)}<small>°C</small></span><span class="g-label">${esc(d.word)}<span class="on-wide"> · ${esc(c.name)}${old}</span></span></span>`;
    el.setAttribute('aria-label', `Outside in ${c.name}: ${Math.round(w.temp)} °C, ${d.word}${old ? `, as of ${clock(w.at)}` : ''}. Change the city`);
  }

  function renderRoomGlance() {
    const el = bind('roomGlance');
    el.hidden = !hasSensor();
    if (el.hidden) return;
    const s = S().sensors, c = comfortOf(), where = sensorRoomName();
    if (!hasReading()) {                          // fitted, but no reading yet: say so instead of a number
      el.dataset.tone = 'ok';
      el.innerHTML = `<div class="g-text"><span class="g-value num">–<small>°C</small></span>
        <span class="g-label">${esc(where)} · sensor not answering</span></div>`;
      el.title = `${where}: the temperature sensor isn’t answering. Check its wiring.`;
      el.setAttribute('aria-label', el.title);
      return;
    }
    const temp = s.temperature_c;
    // the dial runs 10…35 °C over three quarters of a turn; inside the comfort band it is teal
    const t = Math.min(1, Math.max(0, (temp - 10) / 25));
    const tone = temp < c.min_c ? 'cool' : temp > c.max_c ? 'warm' : 'ok';
    const a = (0.75 + 1.5 * t) * Math.PI, kx = 22 + 16 * Math.cos(a), ky = 22 + 16 * Math.sin(a);
    const word = !s.ok ? 'Sensor not answering' : tone === 'cool' ? 'Cool' : tone === 'warm' ? 'Warm' : 'Comfortable';
    el.dataset.tone = tone;
    el.innerHTML = `<svg class="g-dial" viewBox="0 0 44 44" aria-hidden="true">
        <path class="g-dial-track" d="M10.7 33.3A16 16 0 1 1 33.3 33.3"/>
        <path class="g-dial-fill" d="M10.7 33.3A16 16 0 1 1 33.3 33.3" pathLength="100" style="stroke-dasharray:${(t * 100).toFixed(1)} 200"/>
        <circle class="g-arc-knob" r="3.2" cx="${kx.toFixed(1)}" cy="${ky.toFixed(1)}"/>
      </svg>
      <div class="g-text">
        <span class="g-value num">${temp.toFixed(1)}<small>°C</small></span>
        <span class="g-label"><span class="on-wide">${esc(where)} · ${Math.round(s.humidity_pct)} % humidity${s.ok ? '' : ' · last reading'}</span><span class="on-phone">${esc(where)}</span></span>
      </div>`;
    el.title = `${where}: ${temp.toFixed(1)} °C, ${Math.round(s.humidity_pct)} % humidity. ${word} (comfort ${c.min_c}–${c.max_c} °C).`;
    el.setAttribute('aria-label', `${where} ${temp.toFixed(1)} °C, ${Math.round(s.humidity_pct)} % humidity, ${word}`);
  }

  // the weather's city: a small form that pops out of the weather tile
  {
    const form = bind('weatherForm'), input = bind('weatherCity'), status = bind('weatherStatus'), forget = bind('weatherForget');
    form.addEventListener('toggle', (e) => {
      if (e.newState !== 'open') return;
      // under the weather tile, kept on screen
      const b = bind('weather').getBoundingClientRect(), w = form.offsetWidth;
      form.style.top = `${Math.round(b.bottom + 10)}px`;
      form.style.left = `${Math.round(Math.max(16, Math.min(innerWidth - w - 16, b.left + b.width / 2 - w / 2)))}px`;
      const c = Weather.city();
      input.value = c ? c.name : '';
      status.textContent = c ? `Showing ${c.name}${c.country ? `, ${c.country}` : ''}.` : '';
      status.className = 'g-pop-status';
      forget.hidden = !c;
      input.focus(); input.select();
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) { status.textContent = 'Type a city or town.'; status.className = 'g-pop-status err'; return; }
      status.textContent = 'Looking…'; status.className = 'g-pop-status';
      try {
        const c = await Weather.setCity(name);
        if (!c) { status.textContent = `No place called “${name}”. Check the spelling, or try a bigger town nearby.`; status.className = 'g-pop-status err'; return; }
        form.hidePopover();
      } catch {
        status.textContent = 'No answer from Open-Meteo. The phone needs internet for the weather; try again on mobile data.';
        status.className = 'g-pop-status err';
      }
    });
    forget.addEventListener('click', () => { Weather.forget(); form.hidePopover(); });
    Weather.onChange(renderTop);
  }

  // ---- time of day: the room's light and the glow behind it
  const mixHex = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');
  function renderSky() {
    const info = Daylight.at(Daylight.now());
    Scene.setDaylight(info);
    House.setDaylight(info);
    const warm = info.golden * info.day;
    skyGlow = [mixHex(mixHex('#5a2c17', '#6d4428', info.day), '#86401b', warm), mixHex(mixHex('#2f1a12', '#3a2619', info.day), '#40210f', warm)];
    renderLed();
    // the glass tiles get smokier as the room behind them brightens, so their text keeps its contrast
    document.documentElement.style.setProperty('--day', info.day.toFixed(3));
    PanelSky.set(info);
  }

  // ---- the RGB LED on the board: while it's on, the background takes its colour (and its brightness).
  // It follows the node's state, so every phone changes together, whoever (or whatever) set the colour.
  // The glow is held dark enough that white text on it keeps at least 4.5:1.
  let skyGlow = ['#5a2c17', '#2f1a12'];   // the time of day's glow, shown while the LED is off
  const lumaOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).reduce((y, v, k) => y + v * [0.2126, 0.7152, 0.0722][k], 0);
  const capLuma = (hex, max) => { const y = lumaOf(hex); return y <= max ? hex : mixHex('#000000', hex, max / y); };
  const ledColour = () => {
    const lit = (S()?.outputs || []).filter((x) => x.kind === 'rgb' && x.on && /^#[0-9a-f]{6}$/i.test(x.color || ''));
    const o = lit.find((x) => !x.added) || lit[0];      // the board's own LED first, then an RGB lamp added from the app
    return o ? mixHex('#000000', o.color.toLowerCase(), Math.max(0.15, (o.level ?? 100) / 100)) : null;
  };
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  function renderLed() {
    const frame = document.querySelector('.panel-frame'), root = document.documentElement, led = ledColour();
    frame.style.setProperty('--glow-a', led ? capLuma(mixHex('#171210', led, 0.7), 100) : skyGlow[0]);
    frame.style.setProperty('--glow-b', led ? capLuma(mixHex('#171210', led, 0.38), 50) : skyGlow[1]);
    frame.style.setProperty('--glow-c', led ? capLuma(mixHex('#171210', led, 0.16), 26) : '#171210');
    const light = root.dataset.theme === 'light';
    const paper = '#efe8e0', bg = light ? (led ? mixHex(paper, led, 0.14) : paper) : led ? capLuma(mixHex('#0c0908', led, 0.12), 20) : '#0c0908';
    root.style.setProperty('--bg', bg);
    root.dataset.led = led ? 'on' : 'off';
    themeMeta?.setAttribute('content', light ? bg : led ? bg : '#120e0c');
  }

  // ---- light or dark. The room's light sensor (the board's BH1750) decides while it gives readings: dark below
  // light.dark_below_lux, light above light.light_above_lux (set in the board's board.h). Without a reading, the
  // daylight outside decides instead (the weather's measured sun, or else the clock): dark below 8 %, light above
  // 20 %. Between the two thresholds it stays as it is, so it doesn't flicker at dusk.
  //   ?theme=light | ?theme=dark   pins it, for testing
  const themePin = /^(light|dark)$/.test(new URLSearchParams(location.search).get('theme') || '') ? new URLSearchParams(location.search).get('theme') : null;
  let theme = null;
  function themeInput() {
    const L = S()?.light;
    if (L?.ok && Number.isFinite(L.lux)) {
      return { from: 'sensor', v: L.lux, dark: L.dark_below_lux ?? 30, light: L.light_above_lux ?? 80, why: `${Math.round(L.lux)} lux in the room` };
    }
    const info = Daylight.at(Daylight.now()), pct = daylightPct(info);
    const fromWeather = Weather.state() === 'ok' && Weather.current()?.rad != null && !info.preview;
    const lost = L?.sensor && L.sensor !== 'none' ? ' (the light sensor isn’t answering)' : '';
    return { from: fromWeather ? 'weather' : 'clock', v: pct, dark: 8, light: 20, why: `${pct} % daylight outside, from the ${fromWeather ? 'weather' : 'clock'}${lost}` };
  }
  function renderTheme() {
    const t = themeInput(), root = document.documentElement;
    const next = themePin || (t.v < t.dark ? 'dark' : t.v > t.light ? 'light' : theme || (t.v < (t.dark + t.light) / 2 ? 'dark' : 'light'));
    root.dataset.themeFrom = themePin ? 'pinned' : t.from;
    if (next !== theme) { theme = next; root.dataset.theme = next; renderLed(); }
    return `${next === 'light' ? 'Light' : 'Dark'} theme: ${themePin ? `pinned by ?theme=${themePin}` : t.why}`;
  }

  function renderRoom() {
    const n = S()?.node;
    bind('roomName').textContent = n ? roomName() : 'Your room';
    bind('roomSub').textContent = n ? `${nodeHost()} · up ${uptime(n.uptime_s)}` : nodeHost() || 'No node address yet';
  }

  // ---- the frosted readout: one line on the room, its readings, and the one thing to do
  function renderReadout() {
    const h = bind('headline'), rows = bind('readings'), f = bind('finding'), btn = bind('findingAction');
    btn.hidden = true;
    rows.innerHTML = '';
    if (app.conn === 'unset') {
      h.textContent = 'Tell the app where your node is.';
      f.textContent = 'Add its IP address or hostname under Connection.';
      Object.assign(btn, { hidden: false, textContent: 'Set the address' });
      btn.onclick = () => { location.hash = '#/connection'; };
      return;
    }
    if (!S()) {
      h.textContent = app.conn === 'offline' ? 'The node is not answering.' : 'Connecting to your node…';
      f.textContent = connNote || (app.conn === 'offline' ? `Tried ${nodeHost()}. Retrying on its own.` : `Looking for ${nodeHost()}.`);
      return;
    }
    if (hasSensor() && roomId === sensorRoom()) readoutForSensor(h, rows, f, btn);   // where the sensor is
    else if (roomId !== 'living') readoutForRoom(h, rows, f, btn);
    else readoutForOutputs(h, rows, f, btn);
    if (app.conn !== 'live') f.innerHTML += ` <span class="warn">Offline since ${clock(app.offlineSince || new Date())}; showing the last state.</span>`;
  }

  const reading = ({ ic, name, sub, value, bar, tone, warn }) => `
    <div class="reading ${tone || ''}">
      ${icon(ic)}
      <span class="r-name">${esc(name)}</span>
      <span class="r-value num">${value}</span>
      <span class="r-sub${warn ? ' warn' : ''}">${esc(sub)}</span>
      ${bar || ''}
    </div>`;

  function readoutForSensor(h, rows, f, btn) {
    const s = S().sensors, c = comfortOf();
    const fan = S().outputs.find((o) => o.id === 'fan');
    if (!s?.ok) {
      h.textContent = 'The sensor isn’t answering.';
      f.textContent = 'Check the sensor wiring. Controls still work.';
      return;
    }
    const t = s.temperature_c, hu = s.humidity_pct;
    // the bars run 10–35 °C and 0–100 %, 12 dots each
    const tDots = Math.round(Math.min(1, Math.max(0, (t - 10) / 25)) * 12), hDots = Math.round(Math.min(1, hu / 100) * 12);
    const hot = t > c.max_c, cold = t < c.min_c, damp = hu > 60, dry = hu < 30;
    rows.innerHTML = reading({ ic: 'temp', name: 'Temperature', sub: hot || cold ? `Outside ${nf0.format(c.min_c)}–${nf0.format(c.max_c)} °C` : `Comfortable: ${nf0.format(c.min_c)}–${nf0.format(c.max_c)} °C`, warn: hot || cold, value: unit(nf1.format(t), '°C'), bar: dots(12, tDots, 'warm'), tone: 'r-warm' })
      + reading({ ic: 'drop', name: 'Humidity', sub: damp ? 'Damp: over 60 %' : dry ? 'Dry: under 30 %' : 'Healthy: 30–60 %', warn: damp || dry, value: unit(nf1.format(hu), '%'), bar: dots(12, hDots), tone: 'r-teal' });
    if (hot) {
      h.textContent = 'A little warm in here.';
      f.innerHTML = `<span class="warn">${nf1.format(t - c.max_c)}${NB}°C above your ${nf0.format(c.max_c)}${NB}°C limit.</span>`;
      if (fan && !fan.on) { Object.assign(btn, { hidden: false, textContent: 'Switch the fan on' }); btn.onclick = () => setOutput('fan', { on: true }); }
      else if (fan) f.innerHTML += ' The fan is already on.';
    } else if (cold) {
      h.textContent = 'A little cool in here.';
      f.innerHTML = `<span class="warn">${nf1.format(c.min_c - t)}${NB}°C below your ${nf0.format(c.min_c)}${NB}°C floor.</span>`;
      if (fan && fan.on) { Object.assign(btn, { hidden: false, textContent: 'Switch the fan off' }); btn.onclick = () => setOutput('fan', { on: false }); }
    } else {
      h.textContent = 'The room is comfortable.';
      f.textContent = `Inside your ${nf0.format(c.min_c)}–${nf0.format(c.max_c)}${NB}°C band.`;
    }
  }

  // no sensor: the room is its outputs; with voice, how to say it
  function readoutForOutputs(h, rows, f, btn) {
    const outs = roomOutputs('living'), on = outs.filter((o) => o.on), v = voiceOf();
    const parts = [];
    if (v) {
      const status = !v.ready ? 'Not running' : v.listening ? 'Listening' : 'Waiting';
      parts.push(reading({ ic: 'mic', name: 'Voice', value: esc(status), tone: v.listening ? 'r-teal' : '', warn: !v.ready,
        sub: !v.ready ? 'Speech model not found on the board' : `${nf0.format(v.heard || 0)} ${v.heard === 1 ? 'command' : 'commands'} heard since start-up` }));
    }
    if (outs.length === 1) {
      const o = outs[0];
      parts.push(reading({ ic: glyphOf(o), name: o.name, value: o.on ? 'On' : 'Off', tone: o.on ? 'r-warm' : '', sub: provenance(o) }));
      h.textContent = `The ${o.name.toLowerCase()} is ${o.on ? 'on' : 'off'}.`;
      const p = v?.ready && (v.phrases || []).find((x) => x.does === (o.on ? 'off' : 'on'));
      f.textContent = p ? `Say ${quote(v.wake_word)}, then ${quote(p.phrase)}, or:` : 'Switch it from here:';
      Object.assign(btn, { hidden: false, textContent: o.on ? 'Switch it off' : 'Switch it on' });
      btn.onclick = () => setOutput(o.id, { on: !o.on });
    } else {
      h.textContent = on.length ? `${on.length} of ${outs.length} switched on.` : 'Everything is off.';
      f.textContent = on.length ? `On: ${on.map((o) => o.name).join(', ')}.` : 'Switch something on from the list.';
    }
    rows.innerHTML = parts.join('');
  }

  // any room but the living room: what's on, and the one thing to do about it
  function readoutForRoom(h, rows, f, btn) {
    const r = ROOMS[roomId], outs = roomOutputs(roomId), on = outs.filter((o) => o.on);
    const names = (list) => list.length === 1 ? list[0].name : `${list.slice(0, -1).map((o) => o.name).join(', ')} and ${list[list.length - 1].name}`;
    if (!outs.length) {
      h.textContent = `Nothing in ${inRoom(roomId)} is connected yet.`;
      if (canAdd()) {
        f.textContent = 'Add a light, an RGB lamp, a vacuum or another device, and place it in the room.';
        Object.assign(btn, { hidden: false, textContent: 'Add a device' });
        btn.onclick = () => openAddForm();
      } else f.textContent = `Give an output the room "${roomId}" in the node’s config.h, and it appears here.`;
      return;
    }
    const door = outs.find((o) => o.id === 'garage_door');
    if (door?.on) {
      h.textContent = 'The garage door is open.';
      f.textContent = provenance(door) + '.';
      Object.assign(btn, { hidden: false, textContent: 'Close the garage door' });
      btn.onclick = () => setOutput('garage_door', { on: false });
      return;
    }
    if (!on.length) {
      h.textContent = `Everything’s off in ${inRoom(roomId)}.`;
      f.textContent = `${outs.length} ${outs.length === 1 ? 'appliance' : 'appliances'}: switch one from the room, or below.`;
      return;
    }
    h.textContent = `${names(on)} ${on.length === 1 ? 'is' : 'are'} on.`;
    f.textContent = `${on.length} of ${outs.length} on in ${inRoom(roomId)}.`;
    Object.assign(btn, { hidden: false, textContent: on.length === 1 ? `Switch the ${on[0].name.toLowerCase()} off` : 'Switch them all off' });
    btn.onclick = () => on.forEach((o) => setOutput(o.id, { on: false }));
  }

  // ---- the room drawing, and the whole house
  let sceneMounted = false;
  function renderScene() {
    if (!sceneMounted) {
      Scene.mount(bind('scene'), {
        onToggle: (id) => { const o = S()?.outputs.find((x) => x.id === id); if (o) setOutput(id, { on: !o.on }); },
        onHold: (id) => askDelete(id, document.activeElement?.closest?.('.dev') ? document.activeElement : null),   // hold, right-click or Delete
        canHold: (id) => canDelete(S()?.outputs.find((x) => x.id === id)),
      });
      House.mount(bind('house'), {
        onRoom: (id) => { location.hash = `#/room/${id}`; },
        onToggle: (id) => { const o = S()?.outputs.find((x) => x.id === id); if (o) setOutput(id, { on: !o.on }); },   // the security lights
      });
      sceneMounted = true;
      Scene.show(roomId);
      if (view?.name === 'overview') House.reset();
    }
    Scene.update(S()?.outputs || []);
    House.update(S()?.outputs || []);
  }

  // ---- device cards, built once per set of outputs and updated in place (a level being dragged is never replaced)
  const built = new WeakMap();      // list → the outputs its cards were built for
  function renderControls() {
    if (!S()) return;
    const outs = S().outputs;
    // the panel: every output, under its room's name
    const byRoom = groupedOutputs(outs);
    fillDevices(bind('controls'), byRoom.flatMap(([, l]) => l), byRoom.length > 1 ? byRoom.map(([id, l]) => [areaName(id), l[0].id]) : []);
    bind('outputCount').textContent = `${outs.filter((o) => o.on).length} of ${outs.length} on`;
    renderRoomView();
  }
  // the room view: its tabs, and its appliances
  // a room with a 3D model to look at gets a button that opens it, with its author's credit
  const model3d = bind('model3d');
  function syncModel3d() { bind('model3dBtn').hidden = !ROOMS[roomId]?.model3d; }
  bind('model3dBtn').addEventListener('click', () => {
    const m = ROOMS[roomId].model3d;
    bind('model3dTitle').textContent = `${ROOMS[roomId].name} in 3D`;
    bind('model3dFrame').innerHTML = `<iframe title="${esc(m.title)}" src="${esc(m.src)}" allow="autoplay; fullscreen; xr-spatial-tracking" allowfullscreen></iframe>`;
    bind('model3dCredit').innerHTML = `<a href="${esc(m.url)}" target="_blank" rel="noopener nofollow">${esc(m.title)}</a> by <a href="${esc(m.authorUrl)}" target="_blank" rel="noopener nofollow">${esc(m.author)}</a> on Sketchfab. It needs an internet connection, and your switches light the drawing, not this model.`;
    model3d.showModal();
  });
  bind('model3dClose').addEventListener('click', () => model3d.close());
  model3d.addEventListener('click', (e) => { if (e.target === model3d) model3d.close(); });
  model3d.addEventListener('close', () => { bind('model3dFrame').innerHTML = ''; bind('model3dBtn').focus(); });   // stops the viewer

  function renderRoomView() {
    syncModel3d();
    const outs = S()?.outputs || [];
    bind('roomTabs').innerHTML = ORDER.map((id) => {
      const n = outs.filter((o) => roomOf(o) === id && o.on).length;
      return `<a class="room-tab" href="#/room/${id}"${id === roomId ? ' aria-current="page"' : ''}>${esc(ROOMS[id].name)}${n ? `<span class="room-on" aria-label="${n} on">${n}</span>` : ''}</a>`;
    }).join('');
    bind('roomsLink').setAttribute('href', `#/room/${roomId}`);
    const list = bind('roomDevices');
    if (!S()) { list.innerHTML = ''; return; }
    const mine = ordered(roomOutputs(roomId));
    if (!mine.length && !canAdd()) { built.delete(list); list.innerHTML = `<li class="users-empty">No appliances in ${esc(inRoom(roomId))} yet.</li>`; return; }
    fillDevices(list, mine, [], { room: true });
  }
  // groups: [heading, id of the first output under it]
  // inRoom: the room view's row, where appliances added from the app can be removed and new ones added
  function fillDevices(list, outs, groups, { room = false } = {}) {
    const adding = room && canAdd();
    const key = outs.map((o) => `${o.id}:${o.kind}:${o.added ? 1 : 0}:${o.tones ? 1 : 0}`).join('|') + '#' + groups.map((g) => g[0]).join('|') + (adding ? '+' : '');
    if (built.get(list) !== key) {
      built.set(list, key);
      const head = new Map(groups.map(([name, first]) => [first, name]));
      list.innerHTML = outs.map((o) => `${head.has(o.id) ? `<li class="dev-group">${esc(head.get(o.id))}</li>` : ''}
        <li class="device" data-id="${esc(o.id)}" data-kind="${esc(rowKind(o))}">
          <span class="dev-glyph">${icon(glyphOf(o))}</span>
          <div>
            <div class="dev-name">${esc(o.name)}</div>
            <div class="dev-sub"></div>
            ${room && canDelete(o) ? `<button class="dev-del" type="button" data-remove aria-label="Delete ${esc(o.name)}">${icon('trash')}Delete</button>` : ''}
          </div>
          <input class="switch" type="checkbox" role="switch" aria-label="${esc(o.name)}${roomOf(o) !== 'living' ? `, ${esc(areaName(roomOf(o)))}` : ''}">
          ${o.kind === 'dimmer' || o.kind === 'rgb' ? `
          <div class="level">
            ${o.kind === 'rgb' ? `<label class="swatch" title="Colour"><input type="color" aria-label="${esc(o.name)} colour"></label>` : ''}
            <div class="level-track">
              <input type="range" min="0" max="100" step="5" aria-label="${esc(o.name)} brightness">
              ${o.kind === 'rgb' ? dots(16, 0, 'led') : dots(24, 0, 'warm')}
            </div>
            <output class="num"></output>
          </div>` : ''}
          ${o.tones ? toneBar(o) : ''}
        </li>`).join('') + (adding ? `<li class="add-tile"><button class="add-btn" type="button" data-add>${icon('plus')}<span>Add a device</span></button></li>` : '');
      list.querySelectorAll('.device').forEach((row) => {
        const id = row.dataset.id;
        row.querySelector('.switch').addEventListener('change', (e) => setOutput(id, { on: e.target.checked }));
        const r = row.querySelector('.level-track input');
        if (r) {
          let last = 0;
          r.addEventListener('input', () => {
            paintLevel(row, Number(r.value));
            const now = performance.now();
            if (now - last > 150) { last = now; setOutput(id, { level: Number(r.value) }); } // live while dragging, ~7 per second
          });
          r.addEventListener('change', () => setOutput(id, { level: Number(r.value) }));
        }
        const tb = row.querySelector('.tone');
        if (tb) wireTone(tb, id);
        const c = row.querySelector('.swatch input');
        if (c) {
          let last = 0;
          c.addEventListener('input', () => {
            row.style.setProperty('--led', c.value);
            const now = performance.now();
            if (now - last > 150) { last = now; setOutput(id, { color: c.value }); }   // live while picking
          });
          c.addEventListener('change', () => setOutput(id, { color: c.value }));
        }
      });
    }
    for (const o of outs) {
      const row = list.querySelector(`[data-id="${CSS.escape(o.id)}"]`);
      if (!row) continue;
      row.dataset.on = String(!!o.on);
      const sw = row.querySelector('.switch');
      sw.checked = !!o.on;
      sw.disabled = app.conn === 'unset';
      const r = row.querySelector('.level-track input');
      if (r && document.activeElement !== r) { r.value = o.level ?? 0; paintLevel(row, o.level ?? 0); }
      const c = row.querySelector('.swatch input');
      if (c && o.color && document.activeElement !== c) { c.value = o.color; row.style.setProperty('--led', o.color); }
      const tb = row.querySelector('.tone');
      if (tb && !tb.classList.contains('dragging')) paintTone(tb, o.tone);
      if (o.tones) row.dataset.tone = o.tone || 'cool';
      const sub = row.querySelector('.dev-sub');
      const err = app.rowError.get(o.id);
      sub.classList.toggle('err', !!err);
      const hw = o.local ? 'On this phone: switches in the app only' : o.pin == null ? 'Not wired yet: switches in the app only'
        : o.kind === 'rgb' ? `RGB, GPIO ${portsOf(o).map(portNo).join(' / ')}` : o.tones ? `3 tones, relay, ${portWord(o.pin)}` : `${o.kind === 'dimmer' ? 'Dimmer' : 'Relay'}, ${portWord(o.pin)}`;
      sub.textContent = err || (isPending(o.id) ? 'Sending…' : o.added && o.by === 'app' && !o.on && Date.now() - (o.changedAt || 0) < 60000 ? `Added by ${o.added_by || 'someone'} · ${hw}` : o.by && o.by !== 'boot' ? `${provenance(o)}` : hw);
    }
  }
  // ---- the 3-tone light: one bar from warm to cool; the glow slides along it and settles on a tone
  const TONES = ['warm', 'neutral', 'cool'];
  const TONE_WORD = { warm: 'warm white', neutral: 'neutral white', cool: 'cool white' };
  function toneBar(o) {
    return `<div class="tone" role="radiogroup" aria-label="${esc(o.name)} colour">
        <span class="tone-glow" aria-hidden="true"></span>
        ${TONES.map((t) => `<button type="button" role="radio" data-tone="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}
      </div>`;
  }
  function paintTone(bar, tone, at) {             // at: 0-2 while dragging (in between too); else the tone's place
    const i = at ?? Math.max(0, TONES.indexOf(tone || 'cool'));
    bar.style.setProperty('--at', String(i));
    bar.querySelectorAll('[role="radio"]').forEach((b, k) => {
      const on = k === Math.round(i);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
  }
  function wireTone(bar, id) {
    const pick = (t) => { const o = S()?.outputs.find((x) => x.id === id); if (o && (o.tone !== t || !o.on)) setOutput(id, { tone: t }); };
    const atX = (x) => { const r = bar.getBoundingClientRect(); return Math.min(2, Math.max(0, ((x - r.left) / r.width) * 3 - 0.5)); };
    let drag = null;
    bar.addEventListener('pointerdown', (e) => {
      drag = { id: e.pointerId, x: e.clientX, moved: false };
      bar.setPointerCapture(e.pointerId);
    });
    bar.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return;
      drag.moved = true; bar.classList.add('dragging');
      paintTone(bar, null, atX(e.clientX));        // follows the finger, between tones too
      const row = bar.closest('[data-tone]'); if (row) row.dataset.tone = TONES[Math.round(atX(e.clientX))];   // and takes the nearest tone's colour
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const t = TONES[Math.round(atX(e.clientX))];
      drag = null; bar.classList.remove('dragging');
      paintTone(bar, t);                            // settles on the nearest tone
      pick(t);
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', (e) => { drag = null; bar.classList.remove('dragging'); const o = S()?.outputs.find((x) => x.id === id); paintTone(bar, o?.tone); });
    bar.addEventListener('click', (e) => {        // Enter or Space on a tone (a tap is handled by pointerup)
      const b = e.target.closest('[data-tone]');
      if (b && e.detail === 0) { paintTone(bar, b.dataset.tone); pick(b.dataset.tone); }
    });
    bar.addEventListener('keydown', (e) => {      // arrows move between the tones
      const o = S()?.outputs.find((x) => x.id === id), i = Math.max(0, TONES.indexOf(o?.tone || 'cool'));
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const t = TONES[Math.min(2, Math.max(0, i + d))];
      paintTone(bar, t); pick(t); bar.querySelector(`[data-tone="${t}"]`).focus();
    });
  }

  function paintLevel(row, level) {
    const all = row.querySelectorAll('.level .dots i'), lit = Math.round((level / 100) * all.length);
    all.forEach((d, i) => d.classList.toggle('on', i < lit));
    row.querySelector('.level output').textContent = `${level} %`;
  }

  function renderFacts() {
    const n = S()?.node;
    const rows = [
      ['Address', nodeHost() || '—'],
      ['Firmware', n?.fw || '—'],
      ['Wi-Fi signal', n?.rssi != null ? `${signed(n.rssi)} dBm` : n ? 'Own access point' : '—'],
      n?.board ? ['Board', n.board] : ['Sensor', n?.sensor === 'simulated' ? 'Simulated' : n?.sensor === 'none' ? 'None' : n?.sensor ? n.sensor.toUpperCase() : '—'],
    ];
    bind('facts').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  }
  function uptime(s) {
    s = s || 0;
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
  }

  // ---- connection: the pill at the top (press it to reconnect)
  function renderLink() {
    const live = app.conn === 'live';
    bind('pill').dataset.conn = app.conn;
    bind('pillLink').textContent = live ? (app.rtt != null ? `Live · ${nf0.format(app.rtt)} ms` : 'Live') : app.conn === 'unset' ? 'No address' : app.conn === 'connecting' ? 'Connecting…' : 'Offline';
    bind('pillLink').setAttribute('aria-label', live ? `Connected to ${nodeHost()}. Press to reconnect.` : 'Reconnect to the node');
  }

  // the chart is drawn into a fresh child each time, so the old one's resize watcher has nothing to draw into
  function renderChart() {
    const host = bind('chart'), meta = bind('chartMeta');
    const h = app.history;
    if (!hasSensor() || !h || h.samples.length < 2 || widgetEl('climate').hidden) return;
    const n = h.samples.length, end = h.endedAt || new Date();
    const labels = h.samples.map((_, i) => clock(new Date(end - (n - 1 - i) * h.interval_s * 1000)));
    const temps = h.samples.map((s) => s[0]);
    const c = comfortOf();
    const lo = Math.floor(Math.min(...temps, c.max_c) - 1), hi = Math.ceil(Math.max(...temps, c.max_c) + 1);
    meta.textContent = `Every ${h.interval_s} s`;
    const el = document.createElement('div');
    el.className = 'chart';
    host.replaceWith(el);
    el.dataset.bind = 'chart';
    Charts.line(el, {
      labels,
      series: [{ name: 'Temperature', values: temps }],
      format: (v) => `${nf1.format(v)} °C`,
      tickFormat: (v) => `${nf0.format(v)}°`,
      yTicks: ticksBetween(lo, hi),
      reference: { value: c.max_c, label: `Limit ${nf0.format(c.max_c)} °C` },
      endLabel: true,
      xAt: quarterHours(labels, 30),
      height: 150,
    });
  }
  // the first sample of each half hour, so the axis keeps one step
  function quarterHours(labels, every) {
    const out = [];
    let lastSlot = null;
    labels.forEach((l, i) => {
      const [hh, mm] = l.split(':').map(Number), slot = hh * 60 + Math.floor(mm / every) * every;
      if (lastSlot !== null && slot !== lastSlot) out.push(i);
      lastSlot = slot;
    });
    return out;
  }
  function ticksBetween(lo, hi) {
    const step = hi - lo > 8 ? 2 : 1, out = [];
    for (let v = lo; v <= hi; v += step) out.push(v);
    return out;
  }

  // ---- the voice panel: is it listening, what it last heard, and every phrase the board understands
  const DOES = { on: 'Switch on', off: 'Switch off', toggle: 'Toggle', ask: 'Ask', fun: 'Just for fun' };
  function renderVoice() {
    const v = voiceOf();
    if (!v) return;
    const status = bind('voiceStatus');
    status.dataset.state = !v.ready ? 'error' : v.listening ? 'listening' : 'waiting';
    status.textContent = !v.ready ? 'The speech engine is not running.' : v.listening ? 'Listening for a command…' : `Waiting for ${quote(v.wake_word)}`;
    bind('voiceLast').textContent = !v.ready ? 'Flash srmodels.bin to 0x310000, then restart the board.'
      : v.last ? `Last heard ${quote(v.last.phrase)} at ${clock(v.last.at || new Date())}.` : 'Nothing heard since start-up.';
    const groups = {};
    for (const p of v.phrases || []) (groups[p.does] ||= []).push(p.phrase);
    bind('phrases').innerHTML = Object.entries(groups).map(([does, list]) => `
      <div class="phrase-group">
        <h3>${esc(DOES[does] || does)}</h3>
        <ul>${list.map((p) => `<li>${esc(quote(p))}</li>`).join('')}</ul>
      </div>`).join('');
  }

  // ---- something failed: a short message at the bottom, gone after a few seconds
  let toastTimer = 0;
  function showToast(what, how) {
    const t = bind('toast');
    t.innerHTML = `<b>${esc(what)}</b>${how ? `<span>${esc(how)}</span>` : ''}`;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
  }

  // ---- one card per person logged in: who they are, and what they switched from their app
  // (the node keeps each person's last activations, so a phone that connects later sees them too;
  // changes by voice, the button or an automation belong to nobody and aren't on a card)
  function actionText(a) {
    if (a.kind === 'output') {
      const o = S()?.outputs.find((x) => x.id === a.output);
      const where = o && roomOf(o) !== 'living' ? ` · ${areaName(roomOf(o))}` : '';
      const name = o?.name || a.output;
      return (a.level != null && a.on ? `${name} to ${nf0.format(a.level)}${NB}%` : `${name} ${o ? stateWord(o, a.on) : a.on ? 'on' : 'off'}`) + where;
    }
    if (a.kind === 'appliance') return `${a.op === 'add' ? 'Added' : a.op === 'update' ? 'Changed' : 'Removed'} ${quote(a.name || 'an appliance')}`;
    const q = quote(a.name || 'an automation');
    return a.op === 'add' ? `Added ${q}` : a.op === 'remove' ? `Removed ${q}` : `${a.enabled ? 'Resumed' : 'Paused'} ${q}`;
  }
  const actionIcon = (a) => {
    if (a.kind === 'automation') return icon('auto');
    if (a.kind === 'appliance') return icon('plus');
    const o = S()?.outputs.find((x) => x.id === a.output);
    return icon(o ? glyphOf(o) : GLYPH_FOR[a.output] || 'phone');
  };
  function renderUsers() {
    const list = bind('users');
    if (!S()) { list.innerHTML = `<li class="users-empty">${app.conn === 'offline' ? 'Not connected to the node.' : 'Waiting for the node.'}</li>`; return; }
    const online = (S().people || []).filter((p) => p.online)
      .sort((a, b) => (b.id === app.you) - (a.id === app.you) || a.sinceAt - b.sinceAt);
    list.dataset.count = online.length;
    if (!online.length) { list.innerHTML = '<li class="users-empty">Nobody is logged in.</li>'; return; }
    list.innerHTML = online.map((p) => {
      const you = p.id === app.you, acts = (p.actions || []).slice(0, 3), n = p.action_count || 0;
      const name = p.name || (you ? 'You' : 'Unnamed');
      return `<li class="user-card tile" data-id="${esc(p.id)}">
        <header class="u-head">
          <span class="avatar" data-online="true">${p.name ? esc(p.name[0]) : icon('person')}</span>
          <div class="u-who">
            <div class="u-name"><span>${esc(name)}</span>${you ? '<span class="badge">You</span>' : ''}</div>
            <div class="u-sub">${esc(p.device)}</div>
            <div class="u-sub">Logged in ${esc(clock(p.sinceAt))}</div>
          </div>
          <div class="u-count"><b class="num">${nf0.format(n)}</b><span>${n === 1 ? 'activation' : 'activations'}</span></div>
        </header>
        ${acts.length ? `<ol class="u-acts">${acts.map((a) => `
          <li data-kind="${esc(a.kind)}"><span class="u-ico" aria-hidden="true">${actionIcon(a)}</span><span class="u-what">${esc(actionText(a))}</span><time datetime="${a.at.toISOString()}">${clock(a.at)}</time></li>`).join('')}</ol>`
          : `<p class="u-none">${you && !p.name ? 'Nothing switched yet. Add your name in the room panel.' : 'Nothing switched yet.'}</p>`}
      </li>`;
    }).join('');
  }

  function renderHow() {
    const host = nodeHost() || '<node>';
    const rows = [
      ['Live updates', `WebSocket at ws://${host}/ws. The node pushes every change the moment it happens, whoever made it.`],
      ['Commands', 'Sent over the WebSocket and confirmed by the node; over HTTP POST when the socket is down.'],
    ];
    if (hasSensor()) rows.push(['History', `GET http://${host}/api/history, the last hour kept in the node's memory.`]);
    if (voiceOf()) rows.push(['Voice', 'Recognised on the chip itself (ESP-SR); the app only hears about it afterwards, so voice works with the phone off.']);
    rows.push(['Finding the node', 'Its hostname (.local) or the IP your router gave it. Reserve that IP in the router so it never changes.']);
    bind('how').innerHTML = rows.map(([b, p]) => `<li><b>${esc(b)}</b><p>${esc(p)}</p></li>`).join('');
  }

  // ------------------------------------------------------------------ the room panel
  // Glass, off to the right. It opens when the pointer reaches the right edge (and closes when it leaves),
  // on a swipe in from the right edge, or from the tab; it can be pinned open. Which widgets it shows, and
  // in which order, is chosen in "Customise" and kept on this phone.
  const WIDGETS = { climate: 'Temperature', people: "Who's here", automations: 'Automations', devices: 'Devices', voice: 'Voice', node: 'Node' };
  const WIDGET_NOTE = { climate: 'Temperature, humidity, the last hour', people: 'Who has the app open', automations: 'What runs on its own, and who set it up', devices: 'Switches and dimmers', voice: 'What the board listens for', node: 'Address, firmware, signal' };
  const PANEL_KEY = 'homenode.panel';
  const panelDefaults = () => ({ order: Object.keys(WIDGETS), hidden: ['node'], pinned: false });
  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(PANEL_KEY) || 'null');
      if (p && Array.isArray(p.order)) {
        const order = p.order.filter((id) => WIDGETS[id]);
        for (const id of Object.keys(WIDGETS)) if (!order.includes(id)) order.push(id);
        return { order, hidden: (p.hidden || []).filter((id) => WIDGETS[id]), pinned: !!p.pinned };
      }
    } catch { /* fall back to the defaults */ }
    return panelDefaults();
  }
  let prefs = loadPrefs();
  const savePrefs = () => { try { localStorage.setItem(PANEL_KEY, JSON.stringify(prefs)); } catch { /* kept for this visit only */ } };
  const available = (id) => id !== 'voice' || !!voiceOf();
  const widgetEl = (id) => document.querySelector(`[data-widget="${id}"]`);

  let panelKey = '';
  function applyPanel(force = false) {
    const key = JSON.stringify([prefs.order, prefs.hidden, !!voiceOf()]);
    if (key === panelKey && !force) return;
    panelKey = key;
    const body = bind('widgets');
    for (const id of prefs.order) {
      const el = widgetEl(id);
      if (body.lastElementChild !== el) body.appendChild(el);
      el.hidden = prefs.hidden.includes(id) || !available(id);
    }
    renderCustomise();
  }

  function renderCustomise() {
    bind('custList').innerHTML = prefs.order.map((id, i) => {
      const can = available(id), shown = can && !prefs.hidden.includes(id), name = esc(WIDGETS[id]);
      return `<li data-id="${id}">
        <div><div class="cust-name">${name}</div><div class="cust-sub">${esc(can ? WIDGET_NOTE[id] : 'Not on this node')}</div></div>
        <button class="icon-btn" type="button" data-move="-1"${i === 0 ? ' disabled' : ''} aria-label="Move ${name} up">${icon('up')}</button>
        <button class="icon-btn" type="button" data-move="1"${i === prefs.order.length - 1 ? ' disabled' : ''} aria-label="Move ${name} down">${icon('down')}</button>
        <input class="switch" type="checkbox" role="switch"${shown ? ' checked' : ''}${can ? '' : ' disabled'} aria-label="Show ${name}">
      </li>`;
    }).join('');
  }
  bind('custList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-move]');
    if (!b) return;
    const id = b.closest('li').dataset.id, i = prefs.order.indexOf(id), j = i + Number(b.dataset.move);
    if (j < 0 || j >= prefs.order.length) return;
    [prefs.order[i], prefs.order[j]] = [prefs.order[j], prefs.order[i]];
    savePrefs();
    applyPanel(true);
    const again = bind('custList').querySelector(`[data-id="${id}"] [data-move="${b.dataset.move}"]`);
    (again && !again.disabled ? again : bind('custList').querySelector(`[data-id="${id}"] .switch`)).focus();
  });
  bind('custList').addEventListener('change', (e) => {
    if (!e.target.matches('.switch')) return;
    const id = e.target.closest('li').dataset.id;
    prefs.hidden = prefs.hidden.filter((x) => x !== id);
    if (!e.target.checked) prefs.hidden.push(id);
    savePrefs();
    applyPanel(true);
    bind('custList').querySelector(`[data-id="${id}"] .switch`).focus();
    if (id === 'climate') renderChart();
  });
  const setEditing = (on) => {
    bind('customise').hidden = !on;
    bind('panelEdit').setAttribute('aria-pressed', String(on));
    if (on) bind('custList').querySelector('button:not(:disabled), input:not(:disabled)')?.focus();
  };
  bind('panelEdit').addEventListener('click', () => setEditing(bind('customise').hidden));
  bind('customiseDone').addEventListener('click', () => { setEditing(false); bind('panelEdit').focus(); });
  bind('customiseReset').addEventListener('click', () => { prefs = { ...panelDefaults(), pinned: prefs.pinned }; savePrefs(); applyPanel(true); renderChart(); });

  // ---- opening and closing
  const panel = bind('panel'), tab = bind('panelTab');
  let panelOpen = false, openTimer = 0, closeTimer = 0;
  const drop = bind('edgeDrop');
  PanelSky.mount(bind('panelSky'));
  let dropY = innerHeight / 2;                     // where the cursor met the edge: the tiles grow out of there
  // the light bending at the glass edges works in Chromium only; elsewhere the tiles are plain frosted glass
  if (navigator.userAgentData?.brands?.some((b) => /Chromium/.test(b.brand))) document.documentElement.classList.add('refract');

  // each visible tile's order (for the stagger) and its offset from the drop (for where it grows out of)
  function placeTiles() {
    const body = bind('widgets');
    const tiles = [...panel.querySelectorAll('.tile')].filter((t) => !t.hidden);
    tiles.forEach((t, i) => {
      const top = t.offsetTop - (body.contains(t) ? body.scrollTop : 0);
      t.style.setProperty('--i', i);
      t.style.setProperty('--dy', `${Math.round(dropY - (top + t.offsetHeight / 2))}px`);
    });
    panel.style.setProperty('--n', tiles.length);
  }

  function setPanel(open, focus = false) {
    if (prefs.pinned) open = true;
    if (document.body.classList.contains('auth-on')) open = false;     // not on the sign-in page
    clearTimeout(openTimer); clearTimeout(closeTimer);
    if (open === panelOpen) return;
    panelOpen = open;
    placeTiles();
    if (open) {
      drop.dataset.state = 'burst';                // the drop bursts as the tiles come out of it
      setTimeout(() => { if (panelOpen) drop.dataset.state = ''; }, 450);
    } else {
      drop.dataset.state = '';
    }
    panel.style.setProperty('--drop-y', `${Math.round(dropY)}px`);   // the galaxy / trees open out of the drop too
    panel.dataset.open = String(open);
    panel.inert = !open;
    PanelSky.active(open);
    tab.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('panel-open', open);
    if (open) { renderChart(); if (focus) bind('panelClose').focus(); }
    else if (panel.contains(document.activeElement)) tab.focus();
  }
  // don't morph away from someone typing, or from an open form
  const busy = () => (panel.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox]):not([type=range]), select'))
    || !bind('autoForm').hidden || !bind('customise').hidden;
  const closeSoon = () => { if (prefs.pinned) return; clearTimeout(closeTimer); closeTimer = setTimeout(() => { if (!busy()) setPanel(false); }, 650); };
  function setPinned(on) {
    prefs.pinned = on;
    savePrefs();
    bind('panelPin').setAttribute('aria-pressed', String(on));
    bind('panelPin').title = on ? 'Let the panel go' : 'Keep the panel open';
    document.body.classList.toggle('panel-pinned', on);
    if (on) setPanel(true);
  }

  // ---- the cursor: near the right edge the drop swells at its height; touching the edge opens the tiles
  const NEAR = 140;                                // px from the edge where the drop starts to show
  const overview = () => document.body.dataset.view !== 'connection';
  let moveFrame = 0, lastX = 0, lastY = 0;
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    lastX = e.clientX; lastY = e.clientY;
    if (moveFrame) return;
    moveFrame = requestAnimationFrame(() => {
      moveFrame = 0;
      if (!panelOpen && overview()) {
        const p = Math.max(0, Math.min(1, 1 - (innerWidth - lastX) / NEAR));
        dropY = Math.max(90, Math.min(innerHeight - 90, lastY));
        drop.style.setProperty('--p', (p * p).toFixed(3));
        drop.style.setProperty('--y', `${dropY}px`);
      }
      // light on the glass follows the cursor
      const tile = panelOpen && document.elementFromPoint(lastX, lastY)?.closest('.panel .tile');
      if (tile) {
        const r = tile.getBoundingClientRect();
        tile.style.setProperty('--mx', `${lastX - r.left}px`);
        tile.style.setProperty('--my', `${lastY - r.top}px`);
      }
    });
  });
  const reach = () => { if (!overview()) return; clearTimeout(openTimer); openTimer = setTimeout(() => setPanel(true), 90); };
  bind('edgeZone').addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') reach(); });
  bind('edgeZone').addEventListener('pointerleave', () => clearTimeout(openTimer));
  // a fast flick can leave the window across the right edge without touching the strip
  document.documentElement.addEventListener('mouseleave', (e) => {
    if (!panelOpen && e.clientX >= innerWidth - 40) { dropY = Math.max(90, Math.min(innerHeight - 90, e.clientY)); setPanel(true); }
    else if (!panelOpen) drop.style.setProperty('--p', 0);
  });
  // touch screens show a small drop at the edge: tap it, or swipe in from the edge
  drop.addEventListener('click', () => { dropY = drop.getBoundingClientRect().top + drop.offsetHeight / 2; setPanel(true); });

  panel.addEventListener('pointerenter', () => clearTimeout(closeTimer));
  panel.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'mouse') return;
    dropY = Math.max(90, Math.min(innerHeight - 90, e.clientY));   // they melt back towards where the cursor left
    closeSoon();
  });
  tab.addEventListener('click', (e) => setPanel(!panelOpen, e.detail === 0));
  bind('panelClose').addEventListener('click', () => { if (prefs.pinned) setPinned(false); setPanel(false); });
  bind('panelPin').addEventListener('click', () => setPinned(!prefs.pinned));
  document.addEventListener('pointerdown', (e) => {
    if (panelOpen && !prefs.pinned && !panel.contains(e.target) && !tab.contains(e.target) && !bind('edgeZone').contains(e.target)) setPanel(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !panelOpen) return;
    if (!bind('autoForm').hidden) { closeAutoForm(); return; }
    if (!bind('customise').hidden) { setEditing(false); return; }
    if (!prefs.pinned) setPanel(false);
  });
  // touch: swipe in from the right edge to open, swipe the tiles to the right to close
  let swipe = null;
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    if (!panelOpen && t.clientX > innerWidth - 28) swipe = { x: t.clientX, y: t.clientY, opening: true };
    else if (panelOpen && panel.contains(e.target)) swipe = { x: t.clientX, y: t.clientY, opening: false };
    else swipe = null;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!swipe) return;
    const t = e.touches[0], dx = t.clientX - swipe.x;
    if (Math.abs(t.clientY - swipe.y) > 40) { swipe = null; return; }
    dropY = t.clientY;
    if (swipe.opening && dx < -36) { setPanel(true); swipe = null; }
    else if (!swipe.opening && dx > 70 && !prefs.pinned) { setPanel(false); swipe = null; }
  }, { passive: true });

  // ---- temperature
  function renderClimate() {
    const host = bind('climate'), chart = bind('chart'), meta = bind('chartMeta');
    chart.hidden = true;
    meta.textContent = '';
    if (!S()) { host.innerHTML = '<p class="empty-line">Waiting for the node.</p>'; return; }
    if (!hasSensor()) {
      host.innerHTML = '<p class="empty-line">This board has no temperature sensor. A DHT11, DHT22 or SHT31 on a free pin would show the room’s temperature and humidity here.</p>';
      return;
    }
    const s = S().sensors, c = comfortOf();
    if (!s?.ok) { host.innerHTML = `<p class="empty-line">The sensor in the ${esc(sensorRoomName().toLowerCase())} isn’t answering. Check its wiring; the controls still work.</p>`; return; }
    const t = s.temperature_c, hu = s.humidity_pct, hot = t > c.max_c, cold = t < c.min_c;
    const note = hot ? `${nf1.format(t - c.max_c)}${NB}°C above your ${nf0.format(c.max_c)}${NB}°C limit`
      : cold ? `${nf1.format(c.min_c - t)}${NB}°C below your ${nf0.format(c.min_c)}${NB}°C floor`
      : `Comfortable: ${nf0.format(c.min_c)}–${nf0.format(c.max_c)}${NB}°C`;
    host.innerHTML = `<div class="climate">
      <p class="where">${icon('temp')}${esc(sensorRoomName())}</p>
      <div><div class="big warm num">${unit(nf1.format(t), '°C')}</div><div class="lbl">Temperature</div></div>
      <div><div class="big teal num">${unit(nf1.format(hu), '%')}</div><div class="lbl">Humidity</div></div>
      <p class="note${hot || cold ? ' warn' : ''}">${note}</p>
    </div>`;
    chart.hidden = false;
    meta.textContent = 'Last hour';
  }

  // ---- who's here
  const ago = (d) => {
    const s = Math.max(0, (Date.now() - d) / 1000);
    return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  };
  const dayTime = (d) => (new Date().toDateString() === d.toDateString() ? `today ${clock(d)}` : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${clock(d)}`);
  let editingMe = false;
  function renderMe() {
    const host = bind('me');
    if (host.contains(document.activeElement) && document.activeElement.matches('input')) return;   // they are typing
    if (me.account && !me.account.guest) {      // the name comes with the account
      host.innerHTML = `<p>You’re <b>${esc(me.name)}</b> on this ${esc(me.device)}, signed in${me.account.email ? ` as ${esc(me.account.email)}` : ''}.</p>`;
      return;
    }
    host.innerHTML = me.name && !editingMe
      ? `<p>You’re <b>${esc(me.name)}</b> on this ${esc(me.device)}.</p><button class="text-btn" type="button" data-act="change">Change</button>`
      : `<form data-act="save"><label for="me-name">${me.name ? 'Your name' : `Who’s using this ${esc(me.device)}?`}</label>
          <input class="input" id="me-name" name="name" maxlength="24" autocomplete="nickname" placeholder="Your name" value="${esc(me.name)}">
          <button class="btn primary" type="submit">Save</button></form>`;
  }
  bind('me').addEventListener('click', (e) => {
    if (!e.target.closest('[data-act="change"]')) return;
    editingMe = true; renderMe(); document.getElementById('me-name').focus();
  });
  bind('me').addEventListener('submit', (e) => {
    e.preventDefault();
    me.name = e.target.elements.name.value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24);
    try { me.name ? localStorage.setItem('homenode.name', me.name) : localStorage.removeItem('homenode.name'); } catch { /* this visit only */ }
    editingMe = false;
    document.activeElement.blur();
    identify();
    renderMe();
  });
  function renderPeople() {
    renderMe();
    const list = bind('people');
    const ppl = (S()?.people || []).slice().sort((a, b) => (b.online - a.online) || ((b.seenAt || b.sinceAt) - (a.seenAt || a.sinceAt)));
    bind('peopleMeta').textContent = S() ? `${ppl.filter((p) => p.online).length} online` : '';
    if (!ppl.length) { list.innerHTML = `<li class="empty-line" style="display:block">${S() ? 'Nobody has said who they are yet.' : 'Waiting for the node.'}</li>`; return; }
    list.innerHTML = ppl.map((p) => {
      const when = p.online ? `here since ${clock(p.sinceAt)}` : `left ${ago(p.seenAt || p.sinceAt)}`;
      return `<li>
        <span class="avatar" data-online="${!!p.online}">${p.name ? esc(p.name[0]) : icon('person')}</span>
        <span class="p-name">${esc(p.name || 'Unnamed')}</span>
        ${p.id === app.you ? '<span class="badge">You</span>' : '<span></span>'}
        <span class="p-sub">${esc(p.device)} · ${esc(when)}</span>
      </li>`;
    }).join('');
  }

  // ---- automations: kept and run on the node; each says who added it
  const hhmm = (h) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
  const outName = (id) => S()?.outputs.find((o) => o.id === id)?.name || id;
  // the kinds of "when" (the node's protocol, docs/API.md): the key, the words in the form, the unit, and the sensor
  const WHENS = {
    at: { label: 'At a time' },
    above: { key: 'above_c', label: 'Warmer than', unit: '°C', sensor: 'temp' },
    below: { key: 'below_c', label: 'Cooler than', unit: '°C', sensor: 'temp' },
    hum_above: { key: 'above_pct', label: 'More humid than', unit: '% humidity', sensor: 'humidity' },
    hum_below: { key: 'below_pct', label: 'Drier than', unit: '% humidity', sensor: 'humidity' },
    lux_below: { key: 'below_lux', label: 'Darker than', unit: 'lux', sensor: 'lux' },
    lux_above: { key: 'above_lux', label: 'Brighter than', unit: 'lux', sensor: 'lux' },
    keep: { key: 'keep_lux', label: 'Keep the room at', unit: 'lux', sensor: 'lux' },
  };
  const hasLux = () => !!S()?.light?.sensor && S().light.sensor !== 'none';
  const sensorOn = (k) => (k === 'temp' || k === 'humidity' ? hasSensor() : k === 'lux' ? hasLux() : true);
  const whenKind = (w) => Object.keys(WHENS).find((k) => WHENS[k].key && w[WHENS[k].key] != null) || 'at';
  const whenValue = (w) => w[WHENS[whenKind(w)].key];
  const unitText = (k, v) => (WHENS[k].unit === '°C' ? `${nf1.format(v)}${NB}°C` : `${nf0.format(v)}${NB}${WHENS[k].unit}`);
  function whenText(w) {
    const k = whenKind(w);
    if (k === 'at') return `Every day at ${w.at}`;
    if (k === 'keep') return `Keep the room at ${unitText(k, w.keep_lux)}`;
    const words = { above: 'above', below: 'below', hum_above: 'above', hum_below: 'below', lux_below: 'darker than', lux_above: 'brighter than' }[k];
    return k.startsWith('lux') ? `When it’s ${words} ${unitText(k, whenValue(w))}` : `When it’s ${words} ${unitText(k, whenValue(w))}`;
  }
  // what the room reads now, for the form's hint
  function readingNow(sensor) {
    if (sensor === 'lux') { const L = S()?.light; return L?.ok && Number.isFinite(L.lux) ? `${nf0.format(L.lux)}${NB}lux now` : 'the light sensor isn’t answering'; }
    const se = S()?.sensors;
    if (!se || se.temperature_c == null) return 'no reading yet';
    return sensor === 'humidity' ? `${Math.round(se.humidity_pct)}${NB}% now` : `${nf1.format(se.temperature_c)}${NB}°C now`;
  }
  function renderAutomations() {
    const list = bind('autos');
    if (!S()) { list.innerHTML = '<li class="empty-line" style="display:block">Waiting for the node.</li>'; return; }
    const autos = S().automations || [];
    if (!autos.length) { list.innerHTML = '<li class="empty-line" style="display:block">None yet. An automation runs on the node itself, so it works with every phone off.</li>'; return; }
    list.innerHTML = autos.map((a) => `
      <li data-id="${esc(a.id)}" data-enabled="${a.enabled}">
        <div class="a-name">${esc(a.name)}</div>
        <div class="a-rule">${esc(whenText(a.when))} → <b>${esc(outName(a.then.output))}${a.when.keep_lux != null ? '' : ` ${a.then.on ? 'on' : 'off'}`}</b>${
          a.when.keep_lux != null ? ` <span class="a-note">${a.takenUntil > new Date() ? `switched by hand · back at ${esc(clock(a.takenUntil))}` : 'turned up and down as daylight changes'}</span>` : ''}</div>
        <div class="a-by"><span class="avatar" aria-hidden="true">${esc((a.by || '?')[0])}</span><span>Added by ${esc(a.by || 'someone')}, ${esc(dayTime(a.createdAt))}${a.lastRunAt ? ` · ran ${esc(dayTime(a.lastRunAt))}` : ''}</span></div>
        <div class="a-side">
          <input class="switch" type="checkbox" role="switch"${a.enabled ? ' checked' : ''} aria-label="${esc(a.name)}: ${a.enabled ? 'on' : 'paused'}">
          <button class="a-remove" type="button">Remove</button>
        </div>
      </li>`).join('');
  }
  bind('autos').addEventListener('change', (e) => {
    if (!e.target.matches('.switch')) return;
    const id = e.target.closest('li').dataset.id;
    ask({ type: 'automation', op: 'enable', id, enabled: e.target.checked })
      .catch((err) => { addLog('Automation not changed', err.message, true, 'automation'); renderAutomations(); });
  });
  bind('autos').addEventListener('click', (e) => {
    const b = e.target.closest('.a-remove');
    if (!b) return;
    if (b.dataset.confirm !== 'true') {                // two steps, so a stray tap removes nothing
      b.dataset.confirm = 'true'; b.textContent = 'Tap again to remove';
      setTimeout(() => { if (b.isConnected) { b.dataset.confirm = 'false'; b.textContent = 'Remove'; } }, 3500);
      return;
    }
    ask({ type: 'automation', op: 'remove', id: b.closest('li').dataset.id })
      .catch((err) => addLog('Automation not removed', err.message, true, 'automation'));
  });

  const autoForm = bind('autoForm');
  function openAutoForm() {
    if (!S()) return;
    const f = autoForm.elements;
    f.when.innerHTML = Object.entries(WHENS).filter(([, w]) => sensorOn(w.sensor)).map(([k, w]) => `<option value="${k}">${esc(w.label)}</option>`).join('');
    delete f.output.dataset.html;                       // filled by syncAutoForm: what the node has (not what only this phone knows)
    f.temp.value = comfortOf().max_c;
    delete f.temp.dataset.kind;
    f.name.value = '';
    delete bind('autoQuick').dataset.for;               // its chips: filled by syncAutoForm
    f.at.value = hhmm(Daylight.SUNSET);
    bind('autoStatus').textContent = '';
    autoForm.hidden = false;
    syncAutoForm();
    f.when.focus();
  }
  function closeAutoForm() { autoForm.hidden = true; bind('autoNew').focus(); }
  function formAutomation() {
    const f = autoForm.elements, kind = f.when.value, v = f.temp.value === '' ? NaN : Number(f.temp.value);
    const when = kind === 'at' ? { at: f.at.value } : { [WHENS[kind].key]: v };
    return { when, then: kind === 'keep' ? { output: f.output.value } : { output: f.output.value, on: f.on.value === 'on' } };
  }
  // light levels people ask for (lux at the sensor), as one-tap choices
  const LUX_PRESETS = [['Relaxing', 100], ['Living', 200], ['Reading', 400], ['Working', 500]];
  function syncAutoForm() {
    const f = autoForm.elements, kind = f.when.value, w = WHENS[kind] || WHENS.at, timed = kind === 'at', keep = kind === 'keep';
    f.at.hidden = !timed; f.temp.hidden = timed; f.on.hidden = keep;
    bind('autoUnit').hidden = timed; bind('autoUnit').textContent = timed ? '' : w.unit;
    // the number: its range, step and a sensible start for this kind (kept while the kind stays the same)
    if (f.temp.dataset.kind !== kind && !timed) {
      f.temp.dataset.kind = kind;
      const R = { '°C': [0, 50, 0.5], '% humidity': [0, 100, 1], lux: keep ? [5, 2000, 5] : [0, 65000, 5] }[w.unit];
      [f.temp.min, f.temp.max, f.temp.step] = R.map(String);
      f.temp.setAttribute('aria-label', `${w.label} (${w.unit})`);
      const L = S()?.light?.lux;
      f.temp.value = w.unit === '°C' ? (kind === 'below' ? comfortOf().min_c : comfortOf().max_c)
        : kind === 'hum_above' ? 70 : kind === 'hum_below' ? 35 : keep ? 300 : kind === 'lux_below' ? 50 : Math.max(500, Math.round((L || 0) * 1.5 / 50) * 50);
    }
    // "keep the room at": the lights only (a dimmer is turned up and down; a plain light switched)
    const outs = S().outputs.filter((o) => !o.local && (!keep || isLight(o)));
    const had = f.output.value;
    const html = outs.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}${keep && (o.kind === 'dimmer' || o.kind === 'rgb') ? ' (dims)' : ''}</option>`).join('');
    if (f.output.dataset.html !== html) { f.output.innerHTML = html; f.output.dataset.html = html; if (outs.some((o) => o.id === had)) f.output.value = had; }
    // quick choices: a time of day, or light levels; and what the sensor reads now
    const quick = bind('autoQuick');
    quick.hidden = !(timed || keep || kind.startsWith('lux'));
    const wantQuick = timed ? 'at' : 'lux';
    if (quick.dataset.for !== wantQuick) {
      quick.dataset.for = wantQuick;
      quick.innerHTML = timed
        ? [['Sunset', Daylight.SUNSET], ['Sunrise', Daylight.SUNRISE], ['Bedtime', 23]].map(([label, h]) => `<button class="chip-btn" type="button" data-at="${hhmm(h)}">${label} ${hhmm(h)}</button>`).join('')
        : LUX_PRESETS.map(([label, lx]) => `<button class="chip-btn" type="button" data-lux="${lx}">${label} ${lx}${NB}lux</button>`).join('');
    }
    bind('autoReading').hidden = timed;
    bind('autoReading').textContent = timed ? '' : keep
      ? `The room reads ${readingNow('lux')}. A dimmable light is turned up and down to hold this level; a plain one goes on below it and off once daylight is enough. Switching it yourself pauses it for 30 minutes.`
      : `The sensor reads ${readingNow(w.sensor)}.`;
    const a = formAutomation(), v = whenValue(a.when);
    f.name.placeholder = keep ? `${outName(a.then.output)} keeps ${Number.isFinite(v) ? v : '…'} lux`
      : `${outName(a.then.output)} ${a.then.on ? 'on' : 'off'} ${timed ? `at ${a.when.at}` : `${{ above: 'above', below: 'below', hum_above: 'above', hum_below: 'below', lux_below: 'below', lux_above: 'above' }[kind]} ${Number.isFinite(v) ? v : '…'} ${w.unit === '°C' ? '°C' : w.unit}`}`;
  }
  autoForm.addEventListener('input', syncAutoForm);
  autoForm.addEventListener('change', syncAutoForm);
  bind('autoQuick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-at], [data-lux]');
    if (!b) return;
    if (b.dataset.at) autoForm.elements.at.value = b.dataset.at; else autoForm.elements.temp.value = b.dataset.lux;
    syncAutoForm();
  });
  bind('autoNew').addEventListener('click', () => (autoForm.hidden ? openAutoForm() : closeAutoForm()));
  bind('autoCancel').addEventListener('click', closeAutoForm);
  autoForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const a = formAutomation(), status = bind('autoStatus');
    if (a.when.at !== undefined && !/^\d{2}:\d{2}$/.test(a.when.at)) { status.textContent = 'Pick a time.'; status.className = 'form-status err'; return; }
    if (a.when.at === undefined && !Number.isFinite(whenValue(a.when))) { status.textContent = `Enter the ${WHENS[autoForm.elements.when.value].unit === '°C' ? 'temperature' : WHENS[autoForm.elements.when.value].unit === 'lux' ? 'light level' : 'humidity'}.`; status.className = 'form-status err'; return; }
    if (!a.then.output) { status.textContent = 'Pick what it switches.'; status.className = 'form-status err'; return; }
    a.name = autoForm.elements.name.value.trim() || autoForm.elements.name.placeholder;
    status.textContent = 'Saving on the node…'; status.className = 'form-status';
    try {
      await ask({ type: 'automation', op: 'add', automation: a });
      closeAutoForm();
    } catch (err) {
      status.textContent = `${err.message}.`; status.className = 'form-status err';
    }
  });

  // ------------------------------------------------------------------ adding a device to a room
  // Pick the room and what it is (a light: ceiling light, floor lamp, LED strip or RGB lamp; an appliance: robot
  // vacuum, fan or anything plugged in; or one of the room's own fittings that isn't connected yet), name it, and
  // say which port drives it (an RGB lamp takes three: red, green, blue). A placed one is then put down by tapping
  // the room's floor. The node stores it, or this phone does when the node can't.
  const addForm = bind('addForm'), addWrap = document.querySelector('.roomview .scene-wrap');
  const { FIXTURES } = Rooms;
  const GROUP_HEAD = { light: 'Lights', appliance: 'Appliances', own: 'This room’s own fittings' };
  const RGB_PORTS = ['pin_r', 'pin_g', 'pin_b'];
  function addChoices() {
    const r = ROOMS[roomId], outs = S()?.outputs || [];
    const placed = Object.entries(FIXTURES).map(([type, f]) => ({ value: `fx:${type}`, label: f.label, glyph: FIXTURE_GLYPH[type], kinds: f.kinds, group: f.group }));
    const fittings = Object.entries(r.devices).filter(([id]) => !outs.some((o) => o.id === id))
      .map(([id, d]) => ({ value: `fit:${id}`, label: d.label, glyph: GLYPH_FOR[id] || 'bulb', kinds: d.light ? ['switch', 'dimmer'] : ['switch'], group: 'own' }));
    return [...placed, ...fittings];
  }
  const chosen = () => addChoices().find((c) => c.value === addForm.elements.what?.value) || addChoices()[0];
  const isRgb = (c) => c.kinds[0] === 'rgb';
  // draft: what was filled in before the room was changed ({ what, name, kind, focus })
  function openAddForm(draft = {}) {
    if (!S() || !canAdd()) return;
    Scene.stopPlacing();
    moving = null;
    const f = addForm.elements, choices = addChoices(), pick = choices.find((c) => c.value === draft.what) || choices[0];
    bind('addTitle').textContent = `Add a device to ${inRoom(roomId)}`;
    bind('addRoom').innerHTML = ORDER.map((id) => `<option value="${id}"${id === roomId ? ' selected' : ''}>${esc(ROOMS[id].name)}</option>`).join('');
    let group = '';
    bind('addWhat').innerHTML = choices.map((c) => {
      const head = c.group !== group ? `<p class="what-head">${esc(GROUP_HEAD[c.group])}</p>` : '';
      group = c.group;
      return `${head}<label class="what-opt"><input type="radio" name="what" value="${esc(c.value)}"${c === pick ? ' checked' : ''}>${icon(c.glyph)}<span>${esc(c.label)}</span></label>`;
    }).join('');
    // the free ports (none when this phone keeps it: the board doesn't drive what it doesn't store)
    const free = nodeStores() ? S().free_pins || [] : [];
    const options = free.map((p) => portOption(p)).join('') + `<option value="">${nodeStores() ? 'Not wired yet' : 'Kept on this phone'}</option>`;
    for (const name of ['pin', ...RGB_PORTS]) { f[name].innerHTML = options; f[name].disabled = !nodeStores(); }
    f.pin.value = free.length ? String(free[0]) : '';
    RGB_PORTS.forEach((name, i) => { f[name].value = free.length >= 3 ? String(free[i]) : ''; });
    f.name.value = draft.name || '';
    delete f.kind.dataset.for;
    setAddStep('details');
    addForm.hidden = false;
    addWrap.classList.add('adding');
    syncAddForm();
    if (draft.kind && [...f.kind.options].some((o) => o.value === draft.kind)) f.kind.value = draft.kind;
    (draft.focus ? f[draft.focus] : addForm.querySelector('input[name="what"]:checked'))?.focus();
  }
  function closeAddForm(focusBack = true) {
    Scene.stopPlacing();
    moving = null;
    addForm.hidden = true;
    addWrap.classList.remove('adding');
    if (focusBack) document.querySelector('.room-devices [data-add]')?.focus();
  }
  function setAddStep(step) {
    addForm.dataset.step = step;
    bind('addDetails').hidden = step !== 'details';
    bind('addGo').hidden = step !== 'details';
    bind('addHint').hidden = step !== 'place';
    bind('addCancel').textContent = step === 'place' ? 'Back' : 'Cancel';
    if (step === 'details') bind('addStatus').textContent = '';
  }
  function syncAddForm() {
    const c = chosen(), f = addForm.elements, rgb = isRgb(c);
    f.name.placeholder = c.label;
    // how it's controlled: a light can be dimmable; an RGB lamp is a colour light; anything else switches on and off
    if (f.kind.dataset.for !== c.value) {
      f.kind.dataset.for = c.value;
      f.kind.innerHTML = c.kinds.map((k) => `<option value="${k}">${esc(KIND_WORD[k])}</option>`).join('');
    }
    bind('addKindWrap').hidden = c.kinds.length < 2;
    bind('addPortWrap').hidden = rgb;
    bind('addRgbWrap').hidden = !rgb;
    bind('addGo').textContent = c.value.startsWith('fx:') ? 'Place it in the room' : 'Add it';
    bind('addPinNote').textContent = addPortNote();
  }
  function addPortNote() {
    const f = addForm.elements;
    if (!nodeStores()) return 'This board can’t store new devices yet, so this phone keeps it: it shows in the room and switches in the app.';
    if (!isRgb(chosen())) return f.pin.value === '' ? 'It switches in the app only, until it’s wired.' : `The node switches ${portWord(Number(f.pin.value))}.`;
    const v = RGB_PORTS.map((n) => f[n].value);
    if (v.every((x) => x === '')) return 'It switches in the app only, until it’s wired.';
    if (v.some((x) => x === '')) return 'Choose a port for each colour, or none.';
    if (new Set(v).size < 3) return 'Each colour needs its own port.';
    return `Red on ${portWord(+v[0])}, green on ${portWord(+v[1])}, blue on ${portWord(+v[2])}.`;
  }
  function addDetails() {
    const f = addForm.elements, c = chosen(), rgb = isRgb(c);
    const base = { name: f.name.value.trim() || c.label, kind: rgb ? 'rgb' : f.kind.value || c.kinds[0], room: roomId };
    if (!nodeStores()) return { ...base, pin: null };
    if (!rgb) return { ...base, pin: f.pin.value === '' ? null : Number(f.pin.value) };
    const v = RGB_PORTS.map((n) => f[n].value);
    if (v.every((x) => x === '')) return { ...base, pin: null, pins: null };
    if (v.some((x) => x === '') || new Set(v).size < 3) return { error: addPortNote() };
    return { ...base, pin: Number(v[0]), pins: v.map(Number) };
  }
  const wiringWord = (a, local) => (local ? 'kept on this phone' : a.pins?.length ? `GPIO ${a.pins.map(portNo).join(', ')}` : a.pin == null ? 'not wired yet' : portWord(a.pin));
  async function saveAppliance(appliance) {
    const status = bind('addStatus'), local = !nodeStores();
    status.textContent = local ? 'Saving on this phone…' : 'Saving on the node…'; status.className = 'form-status';
    try {
      const wiring = wiringWord(appliance, local);      // before it's added: its ports are still free ones
      await applianceOp('add', null, appliance);
      addLog(`Added ${quote(appliance.name)}`, `In ${inRoom(roomId)}, ${wiring}`, false, 'app');
      closeAddForm();
    } catch (err) {
      setAddStep('details');
      status.textContent = `${err.message}.`; status.className = 'form-status err';
    }
  }
  addForm.addEventListener('change', syncAddForm);
  addForm.addEventListener('input', syncAddForm);
  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const c = chosen(), details = addDetails();
    if (details.error) { const st = bind('addStatus'); st.textContent = details.error; st.className = 'form-status err'; return; }
    if (c.value.startsWith('fit:')) { saveAppliance({ ...details, id: c.value.slice(4) }); return; }
    const type = c.value.slice(3);
    setAddStep('place');
    bind('addHint').textContent = `${FIXTURES[type].hint || `Tap the floor where the ${FIXTURES[type].label.toLowerCase()} goes`}. Arrow keys and Enter work too.`;
    Scene.place(type, {
      onPlace: (x, y) => saveAppliance({ ...details, fixture: { type, x, y } }),
      onCancel: () => { setAddStep('details'); addForm.querySelector('input[name="what"]:checked')?.focus(); },
    });
  });
  // another room: go there, and carry on with what was filled in
  bind('addRoom').addEventListener('change', (e) => {
    const to = e.target.value, f = addForm.elements;
    if (to === roomId || !ROOMS[to]) return;
    const draft = { what: f.what?.value, name: f.name.value, kind: f.kind.value, focus: 'room' };
    afterRoute = () => openAddForm(draft);
    location.hash = `#/room/${to}`;
  });
  bind('addCancel').addEventListener('click', () => {
    if (moving) closeAddForm();
    else if (addForm.dataset.step === 'place') { Scene.stopPlacing(); setAddStep('details'); addForm.querySelector('input[name="what"]:checked')?.focus(); }
    else closeAddForm();
  });
  addForm.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeAddForm(); } });
  bind('roomDevices').addEventListener('click', (e) => {
    if (e.target.closest('[data-add]')) { addForm.hidden ? openAddForm() : closeAddForm(); return; }
    const b = e.target.closest('[data-remove]');
    if (b) askDelete(b.closest('.device').dataset.id, b);
  });

  // ------------------------------------------------------------------ deleting a device added from the app
  // From its row in the room, its card on the Appliances screen, or the room drawing (hold it, right-click it, or
  // press Delete on it). Always asks first. Only what was added from the app can go: the node's own outputs are
  // part of its firmware. On the node it goes for every phone (and its automations with it); one kept on this
  // phone goes from this phone.
  const canDelete = (o) => !!o?.added && (o.local || nodeStores());
  const delDialog = bind('delDialog');
  let deleting = null;                                   // { id, back: the button to focus again if it's kept }
  function askDelete(id, back = null) {
    const o = S()?.outputs.find((x) => x.id === id);
    if (!canDelete(o)) return;
    deleting = { id, back };
    const rules = (S().automations || []).filter((a) => a.then?.output === id).length;
    bind('delTitle').textContent = `Delete ${quote(o.name)}?`;
    bind('delText').textContent = `It comes out of ${inRoom(roomOf(o))}${o.local ? ' and off this phone' : ', off the board and off every phone'}.`
      + (rules ? ` ${rules === 1 ? 'Its automation goes' : `Its ${rules} automations go`} with it.` : '')
      + ' You can add it again later.';
    bind('delStatus').textContent = '';
    bind('delGo').disabled = false;
    bind('delGo').textContent = 'Delete';
    delDialog.showModal();
    bind('delKeep').focus();                             // the safe choice has the focus
  }
  async function confirmDelete() {
    const o = S()?.outputs.find((x) => x.id === deleting?.id);
    if (!o) { delDialog.close(); return; }
    const status = bind('delStatus'), go = bind('delGo');
    go.disabled = true; go.textContent = 'Deleting…';
    try {
      await applianceOp('remove', o.id);
      addLog(`Deleted ${quote(o.name)}`, `From ${inRoom(roomOf(o))}`, false, 'app');
      if (applEditing === o.id) { applEditing = null; applKey = ''; renderAppliances(); }
      deleting.back = null;
      delDialog.close();
    } catch (err) {
      go.disabled = false; go.textContent = 'Delete';
      status.textContent = `${err.message}.`; status.className = 'form-status err';
    }
  }
  bind('delGo').addEventListener('click', confirmDelete);
  bind('delKeep').addEventListener('click', () => delDialog.close());
  delDialog.addEventListener('click', (e) => { if (e.target === delDialog) delDialog.close(); });
  delDialog.addEventListener('close', () => { const b = deleting?.back; deleting = null; if (b?.isConnected) b.focus(); });

  // ------------------------------------------------------------------ the Appliances screen (#/appliances)
  // Every output, room by room, each with its switch. "Add a device" asks which room, then that room's own add
  // form takes over (so a new light can be placed in the drawing). The sliders button on a card configures it
  // (op "update"): any output can be renamed; one added from the app can also change how it's controlled and which
  // port drives it, and, if it was placed on a floor, where it stands and in which room (placed again by tapping).
  // On a node that can't store appliances, only the devices kept on this phone can be set up here.
  let applEditing = null, applKey = '', afterRoute = null, moving = null;
  let applSel = null, modelKey = '', arranging = false, dragging = null;   // the appliance shown on the right; arranging the cards
  const KIND_WORD = { switch: 'On and off', dimmer: 'Dimmable', rgb: 'Colour light' };
  const isLight = (o) => (o.fixture ? !!FIXTURES[o.fixture.type]?.light : !!ROOMS[roomOf(o)]?.devices?.[o.id]?.light);
  const wiredTo = (o) => (o.local ? 'No port' : o.pins?.length ? `GPIO ${o.pins.map(portNo).join(', ')}` : o.pin == null ? 'Not wired yet' : portWord(o.pin));
  const applMeta = (o) => [KIND_WORD[o.kind] || o.kind, wiredTo(o), o.local ? 'Kept on this phone' : o.added ? (o.added_by ? `Added by ${o.added_by}` : 'Added from the app') : 'From the node’s setup'].join(' · ');
  const fixed = (text, why) => `<p class="appl-fixed">${esc(text)}${why ? `<small>${esc(why)}</small>` : ''}</p>`;
  const pinNote = (v) => (v === '' ? 'It switches in the app only, until it’s wired.' : `The node switches ${portWord(Number(v))}.`);
  // the ports an RGB lamp's form chose: [] for none, null when only some are chosen or two are the same
  function formPins(f) {
    const v = RGB_PORTS.map((n) => f[n]?.value ?? '');
    if (v.every((x) => x === '')) return [];
    return v.some((x) => x === '') || new Set(v).size < 3 ? null : v.map(Number);
  }
  function rgbNote(f) {
    const p = formPins(f);
    return !p ? 'Choose a port for each colour, or none.' : !p.length ? 'It switches in the app only, until it’s wired.' : `Red on ${portWord(p[0])}, green on ${portWord(p[1])}, blue on ${portWord(p[2])}.`;
  }

  function applForm(o) {
    const fid = `cfg-${o.id}`, room = roomOf(o), canMove = o.added && !!o.fixture;
    const pins = [...new Set([...portsOf(o), ...(S().free_pins || [])])].sort((a, b) => a - b);
    const roomField = canMove
      ? `<label class="f-label" for="${fid}-room">Room</label><select class="input" id="${fid}-room" name="room">${ORDER.map((id) => `<option value="${id}"${id === room ? ' selected' : ''}>${esc(ROOMS[id].name)}</option>`).join('')}</select>`
      : `<span class="f-label">Room</span>${fixed(areaName(room), o.added ? 'One of the room’s own fittings' : 'Set in the node’s config.h')}`;
    const kindField = o.added && isLight(o) && o.kind !== 'rgb'
      ? `<label class="f-label" for="${fid}-kind">Control</label><select class="input" id="${fid}-kind" name="kind">${['switch', 'dimmer'].map((k) => `<option value="${k}"${k === o.kind ? ' selected' : ''}>${KIND_WORD[k]}</option>`).join('')}</select>`
      : `<span class="f-label">Control</span>${fixed(KIND_WORD[o.kind] || o.kind, o.kind === 'rgb' ? 'Brightness and colour' : o.added ? 'Not a light, so on and off' : '')}`;
    const none = `<option value=""${o.pin == null ? ' selected' : ''}>Not wired yet</option>`;
    const pinField = o.local ? `<span class="f-label">Port</span>${fixed('None', 'This board can’t store devices yet, so this phone keeps it')}`
      : o.added && o.kind === 'rgb'
      ? `<span class="f-label" id="${fid}-ports">GPIO pins: red, green, blue</span><div class="rgb-ports" role="group" aria-labelledby="${fid}-ports">${RGB_PORTS.map((n, i) => `<select class="input" name="${n}" aria-label="${['Red', 'Green', 'Blue'][i]} port" aria-describedby="${fid}-note">${pins.map((p) => portOption(p, p === o.pins?.[i])).join('')}${none}</select>`).join('')}</div>`
      : o.added
      ? `<label class="f-label" for="${fid}-pin">GPIO pin</label><select class="input" id="${fid}-pin" name="pin" aria-describedby="${fid}-note">${pins.map((p) => portOption(p, p === o.pin)).join('')}${none}</select>`
      : `<span class="f-label">Port</span>${fixed(wiredTo(o), '')}`;
    const note = o.local ? 'It shows in its room and switches in this app. You can rename it, move it, or remove it.'
      : o.added ? (o.kind === 'rgb' ? (o.pins?.length ? `Red on ${portWord(o.pins[0])}, green on ${portWord(o.pins[1])}, blue on ${portWord(o.pins[2])}.` : pinNote('')) : pinNote(o.pin == null ? '' : String(o.pin)))
      : 'Its room, control and wiring are part of the node’s firmware. You can rename it here.';
    return `<form class="appl-form" id="${fid}" data-for="${esc(o.id)}" novalidate aria-label="Configure ${esc(o.name)}">
      <div class="appl-fields">
        <div class="wide"><label class="f-label" for="${fid}-name">Name</label><input class="input" id="${fid}-name" name="name" maxlength="40" autocomplete="off" value="${esc(o.name)}"></div>
        <div>${roomField}</div><div>${kindField}</div><div${o.kind === 'rgb' && o.added && !o.local ? ' class="wide"' : ''}>${pinField}</div>
      </div>
      <p class="appl-note" id="${fid}-note">${esc(note)}</p>
      <p class="form-status" role="status"></p>
      <div class="f-actions">
        <button class="btn primary" type="submit" data-save>Save</button>
        <button class="btn" type="button" data-cfg-cancel>Cancel</button>
        ${canMove ? '<button class="btn" type="button" data-move>Move it in the room</button>' : ''}
        ${canDelete(o) ? `<button class="dev-del" type="button" data-remove>${icon('trash')}Delete</button>` : ''}
      </div>
    </form>`;
  }

  function applCard(o, can, pos) {
    const open = applEditing === o.id, kind = rowKind(o);
    can = can || !!o.local;                                // a device kept on this phone is set up here, whatever the node
    // arranging: a handle to drag it by, and arrows to move it up or down its room (pos: [index, count] in the room)
    const [i, n] = pos || [0, 1];
    return `<li class="appl" data-id="${esc(o.id)}" data-kind="${esc(kind)}">
      <div class="appl-row">
        ${arranging ? `<span class="appl-grip" data-grip title="Drag to move">${icon('grip')}</span>` : ''}
        <button class="appl-pick" type="button" data-pick aria-pressed="false" aria-controls="appl-model-h" title="Show what it looks like and its pin">
          <span class="dev-glyph">${icon(glyphOf(o))}</span>
          <span class="appl-text"><span class="dev-name">${esc(o.name)}</span><span class="appl-meta">${esc(applMeta(o))}</span></span>
        </button>
        ${arranging ? `<span class="appl-moves">
          <button class="icon-btn" type="button" data-move-by="-1"${i === 0 ? ' disabled' : ''} title="Move up">${icon('up')}<span class="sr">Move ${esc(o.name)} up</span></button>
          <button class="icon-btn" type="button" data-move-by="1"${i === n - 1 ? ' disabled' : ''} title="Move down">${icon('down')}<span class="sr">Move ${esc(o.name)} down</span></button>
        </span>` : `
        <input class="switch" type="checkbox" role="switch" aria-label="${esc(o.name)}, ${esc(areaName(roomOf(o)))}">
        ${can ? `<button class="icon-btn appl-cfg" type="button" data-cfg aria-expanded="${open}" aria-controls="cfg-${esc(o.id)}" title="Configure">${icon('tune')}<span class="sr">Configure ${esc(o.name)}</span></button>` : ''}
        ${canDelete(o) ? `<button class="icon-btn appl-del" type="button" data-remove title="Delete">${icon('trash')}<span class="sr">Delete ${esc(o.name)}</span></button>` : ''}`}
      </div>
      ${open && !arranging ? applForm(o) : ''}
    </li>`;
  }

  function renderAppliances() {
    const list = bind('applList');
    if (!list || dragging) return;                       // a card being dragged isn't rebuilt under the finger
    const st = S(), can = nodeStores();
    bind('applAdd').disabled = !st;
    if (!st) setRoomPicker(false);
    if (!st) {
      applKey = '';
      list.innerHTML = `<p class="users-empty">${app.conn === 'unset' ? 'Give the node’s address under Connection first.' : 'Connecting to the node…'}</p>`;
      return;
    }
    const outs = st.outputs;
    if (applEditing && !outs.some((o) => o.id === applEditing)) applEditing = null;
    const on = outs.filter((o) => o.on).length;
    bind('applSub').textContent = (outs.length ? `${outs.length} ${outs.length === 1 ? 'device' : 'devices'}, ${on} on.` : 'Nothing is connected yet.')
      + (can ? ' Add one, or use the sliders on a card to set it up.' : ' This board can’t store new devices yet, so the ones you add are kept on this phone.');
    const key = outs.map((o) => [o.id, o.name, o.kind, o.pin, (o.pins || []).join('/'), o.room, o.added ? 1 : 0, o.local ? 1 : 0, o.added_by, o.fixture ? `${o.fixture.x},${o.fixture.y}` : ''].join(':')).join('|')
      + `#${can}#${applEditing}#${applEditing ? (st.free_pins || []).join(',') : ''}#${arranging}#${savedOrder().join(',')}`;
    if (key !== applKey) {
      applKey = key;
      // a form being filled in keeps what was typed if the list is rebuilt under it (another phone changed something)
      const old = list.querySelector('.appl-form'), kept = old && old.dataset.for === applEditing ? Object.fromEntries(new FormData(old)) : null;
      const focused = document.activeElement?.closest?.('.appl-form') ? document.activeElement.name : null;
      const groups = groupedOutputs(outs);
      list.innerHTML = groups.map(([rid, l]) => `<section class="appl-room" aria-labelledby="ar-${rid}">
          <header class="appl-room-head"><h3 id="ar-${rid}">${esc(areaName(rid))}</h3><a class="card-link" href="${rid === 'outside' ? '#/' : `#/room/${rid}`}">${rid === 'outside' ? 'See the house' : 'Open the room'}</a></header>
          <ul class="appl-cards" data-room="${rid}">${l.map((o, i) => applCard(o, can, [i, l.length])).join('')}</ul>
        </section>`).join('') || '<p class="users-empty">Nothing is connected yet. Add your first device.</p>';
      const form = list.querySelector('.appl-form');
      if (form && kept) {
        for (const [k, v] of Object.entries(kept)) if (form.elements[k] && [...(form.elements[k].options || [{ value: v }])].some((x) => x.value === v)) form.elements[k].value = v;
        syncApplForm(form);
        if (focused) form.elements[focused]?.focus();
      }
    }
    if (!outs.some((o) => o.id === applSel)) applSel = groupedOutputs(outs)[0]?.[1][0]?.id || null;
    for (const o of outs) {
      const card = list.querySelector(`.appl[data-id="${CSS.escape(o.id)}"]`);
      if (!card) continue;
      card.dataset.on = String(!!o.on);
      card.dataset.sel = String(o.id === applSel);
      card.querySelector('[data-pick]').setAttribute('aria-pressed', String(o.id === applSel));
      if (o.color) card.style.setProperty('--led', o.color);
      const sw = card.querySelector('.switch');
      if (sw) { sw.checked = !!o.on; sw.disabled = app.conn === 'unset'; }
    }
    renderModel();
  }

  // ------------------------------------------------------------------ the chosen appliance, on the right
  // What it looks like: its own drawing from its room (rooms.js; the security lights from exterior.js), on its own,
  // lit the way it is now. And what it's wired to: its GPIO pin(s), among all the board's output pins.
  const MODEL_DAY = 0.45;                                 // dusk: the materials read, and a light's glow shows
  function modelParts(o) {
    if (Exterior.LIGHTS.some((l) => l.id === o.id)) { const f = Exterior.model(o.id); return { pool: f.light, body: f.body, ext: true }; }
    const r = ROOMS[roomOf(o)];
    let def = r ? Rooms.deviceOf(o, r) : null;
    if (!def) {                                           // nothing drawn for it in its room: something that looks like it
      const type = o.kind === 'rgb' ? 'rgblamp' : o.kind === 'dimmer' ? 'lamp' : 'socket';
      def = Rooms.fixture({ id: o.id, fixture: { type, x: 3, y: 3 } }, { w: 6, d: 6 });
    }
    const d = def?.draw({ house: false, H: Rooms.H }) || {};
    return { pool: d.pool, body: (d.back || '') + (d.body || '') };   // (not its wash over the room's walls: there are none here)
  }
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const levelWord = (o) => (o.kind === 'switch' || !o.on ? '' : ` at ${o.level ?? 100} %`);
  function renderModel() {
    const box = bind('applModel'), st = S(), o = st?.outputs.find((x) => x.id === applSel);
    box.hidden = !o;
    if (!o) { modelKey = ''; return; }
    const art = bind('applArt');
    // the picture: built when it's a different appliance (or it moved), and only while it can be measured
    const key = [o.id, o.kind, roomOf(o), JSON.stringify(o.fixture || null), art.clientWidth, art.clientHeight].join('|');
    if (key !== modelKey && art.clientWidth) {
      const p = modelParts(o);
      art.innerHTML = `<svg role="img" aria-label="${esc(`What ${o.name} looks like`)}"><defs>${Iso.DEFS}${p.ext ? Exterior.DEFS : ''}</defs>
        <g class="wash">${p.pool || ''}</g><g class="dev" data-id="${esc(o.id)}">${p.body || ''}</g></svg>`;
      const svg = art.querySelector('svg');
      Iso.paint(svg, MODEL_DAY);
      if (p.ext) Exterior.paint(svg, { day: MODEL_DAY, golden: 0 });
      const b = svg.querySelector('.dev').getBBox();
      if (b.width || b.height) {
        modelKey = key;
        const aspect = art.clientWidth / Math.max(1, art.clientHeight);
        const h = Math.max(b.height, b.width / aspect) * 1.6, w = h * aspect;   // it fills about two thirds of the frame
        svg.setAttribute('viewBox', [b.x + b.width / 2 - w / 2, b.y + b.height / 2 - h / 2, w, h].map(r3).join(' '));
      }
    }
    // lit as it is now
    const svg = art.querySelector('svg');
    if (svg) {
      const level = o.kind === 'dimmer' || o.kind === 'rgb' ? (o.level ?? 100) / 100 : 1, on = !!o.on && level > 0, strength = on ? 0.3 + 0.7 * level : 0;
      svg.style.setProperty(`--rgb-${o.id}`, o.color || '#ff4fa3');
      const dev = svg.querySelector('.dev');
      dev.dataset.on = String(on);
      dev.style.setProperty('--level', String(strength));
      svg.querySelectorAll('.wash').forEach((w) => { w.dataset.on = String(on); w.style.opacity = String(strength); });
    }
    // what it is, and its switch
    bind('applModelKicker').textContent = `${areaName(roomOf(o))} · ${KIND_WORD[o.kind] || o.kind}`;
    bind('applModelName').textContent = o.name;
    const sw = bind('applModelSwitch');
    sw.checked = !!o.on; sw.disabled = app.conn === 'unset';
    sw.setAttribute('aria-label', `${o.name}, ${stateWord(o, o.on)}`);
    bind('applModelState').textContent = `${cap(stateWord(o, o.on))}${levelWord(o)}${o.kind === 'rgb' && o.on && o.color ? `, ${o.color.toUpperCase()}` : ''}`;
    // what it's wired to: the pin(s) by name, and where they are among the board's output pins
    const mine = o.local ? [] : portsOf(o), COLS = ['#ff5a5a', '#4fdc7a', '#5a8cff'];
    const colourOf = (p) => (o.kind === 'rgb' && mine.length === 3 ? COLS[mine.indexOf(p)] : null);
    bind('applWire').innerHTML = o.local ? 'No pin' : !mine.length ? 'Not wired yet'
      : mine.map((p) => `<span class="chip"${colourOf(p) ? ` style="--c:${colourOf(p)}"` : ''}><i></i>GPIO ${p}</span>`).join('');
    bind('applWireSub').textContent = o.local ? 'This board can’t store devices yet, so this phone keeps it: it switches in the app only.'
      : !mine.length ? (o.added ? 'It switches in the app only until it’s given a pin: Set it up.' : 'The node’s firmware gives it no pin.')
      : o.kind === 'rgb' ? 'Three PWM channels: red, green and blue, in that order.'
      : o.kind === 'dimmer' ? 'PWM: the brightness is how long each pulse stays on.'
      : 'On and off: a relay, or a transistor, on that pin.';
    const all = [...new Set([...(st.free_pins || []), ...st.outputs.filter((x) => !x.local).flatMap(portsOf)])].sort((a, b) => a - b);
    const free = new Set(st.free_pins || []);
    bind('applPads').innerHTML = all.map((p) => `<span class="pad" data-state="${mine.includes(p) ? 'mine' : free.has(p) ? 'free' : 'used'}"${colourOf(p) ? ` style="--c:${colourOf(p)}"` : ''} title="GPIO ${p}">${p}</span>`).join('');
    bind('applPads').hidden = bind('applPadsKey').hidden = !all.length;
    bind('applModelBy').textContent = o.local ? 'Kept on this phone' : o.added ? `Added from the app${o.added_by ? ` by ${o.added_by}` : ''}` : 'Part of the node’s own setup (its firmware)';
    bind('applModelCfg').hidden = !(nodeStores() || o.local) || arranging;
    const room = bind('applModelRoom'), area = roomOf(o);
    room.href = area === 'outside' ? '#/' : `#/room/${area}`;
    room.textContent = area === 'outside' ? 'See it on the house' : `Open ${inRoom(area)}`;
  }
  bind('applModelSwitch').addEventListener('change', (e) => { if (applSel) setOutput(applSel, { on: e.target.checked }); });
  bind('applModelCfg').addEventListener('click', () => {
    const card = bind('applList').querySelector(`.appl[data-id="${CSS.escape(applSel)}"]`), btn = card?.querySelector('[data-cfg]');
    if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.click();
    else card?.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  });
  new ResizeObserver(() => { modelKey = ''; if (!document.querySelector('.appliances').hidden) renderModel(); }).observe(bind('applArt'));

  // ------------------------------------------------------------------ arranging the appliances
  // "Arrange" turns the cards into handles and arrows; the order is saved on this phone as it changes.
  function setArranging(onOff) {
    arranging = onOff;
    if (onOff) applEditing = null;
    bind('applArrange').setAttribute('aria-pressed', String(onOff));
    bind('applArrangeText').textContent = onOff ? 'Done' : 'Arrange';
    bind('applArrangeHint').hidden = !onOff;
    applKey = '';
    renderAppliances();
  }
  bind('applArrange').addEventListener('click', () => setArranging(!arranging));
  // the whole order, with one room's ids replaced by a new order for that room
  const orderWith = (room, ids) => groupedOutputs().flatMap(([id, l]) => (id === room ? ids : l.map((o) => o.id)));
  function moveBy(id, by) {
    const o = S()?.outputs.find((x) => x.id === id);
    if (!o) return;
    const room = roomOf(o), ids = ordered(S().outputs.filter((x) => roomOf(x) === room)).map((x) => x.id);
    const i = ids.indexOf(id), j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    saveOrder(orderWith(room, ids));
    applKey = '';
    renderOutputs();
    bind('applLive').textContent = `${o.name}: ${j + 1} of ${ids.length} in ${areaName(room)}.`;
    // keep the focus on the arrow that was pressed (or the other one, at the end of the room)
    const card = bind('applList').querySelector(`.appl[data-id="${CSS.escape(id)}"]`);
    (card?.querySelector(`[data-move-by="${by}"]:not(:disabled)`) || card?.querySelector('[data-move-by]:not(:disabled)'))?.focus();
  }
  // dragging a card by its handle, within its room: it moves past a card when the pointer goes over that card
  const applListEl = bind('applList');
  applListEl.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('[data-grip]');
    if (!grip || !arranging || e.button > 0) return;
    e.preventDefault();
    const card = grip.closest('.appl');
    dragging = { card, ul: card.parentNode, id: card.dataset.id, pointer: e.pointerId };
    grip.setPointerCapture(e.pointerId);
    card.classList.add('dragging');
    document.querySelector('.appliances').classList.add('drag-on');
  });
  applListEl.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== dragging.pointer) return;
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.appl');
    if (!over || over === dragging.card || over.parentNode !== dragging.ul) return;
    const cards = [...dragging.ul.children], after = cards.indexOf(over) > cards.indexOf(dragging.card);
    dragging.ul.insertBefore(dragging.card, after ? over.nextSibling : over);
  });
  const endDrag = (e) => {
    if (!dragging || e.pointerId !== dragging.pointer) return;
    const { card, ul, id } = dragging;
    dragging = null;
    card.classList.remove('dragging');
    document.querySelector('.appliances').classList.remove('drag-on');
    const ids = [...ul.children].map((c) => c.dataset.id);
    saveOrder(orderWith(ul.dataset.room, ids));
    applKey = '';
    renderOutputs();
    const name = S()?.outputs.find((x) => x.id === id)?.name || 'It';
    bind('applLive').textContent = `${name}: ${ids.indexOf(id) + 1} of ${ids.length}.`;
  };
  applListEl.addEventListener('pointerup', endDrag);
  applListEl.addEventListener('pointercancel', endDrag);

  function syncApplForm(form) {
    const o = S()?.outputs.find((x) => x.id === form.dataset.for), f = form.elements;
    if (!o) return;
    const moveTo = f.room && f.room.value !== roomOf(o) ? f.room.value : null;
    form.querySelector('[data-save]').textContent = moveTo ? `Save, then place it in ${ROOMS[moveTo].name.replace(/^the /, '')}` : 'Save';
    if (f.pin) form.querySelector('.appl-note').textContent = pinNote(f.pin.value);
    if (f.pin_r) form.querySelector('.appl-note').textContent = rgbNote(f);
  }
  function closeEditor(focusBack = true) {
    const id = applEditing;
    applEditing = null; applKey = '';
    renderAppliances();
    if (focusBack && id) bind('applList').querySelector(`.appl[data-id="${CSS.escape(id)}"] [data-cfg]`)?.focus();
  }
  async function saveConfig(form) {
    const o = S()?.outputs.find((x) => x.id === form.dataset.for);
    if (!o) return;
    const f = form.elements, status = form.querySelector('.form-status'), name = f.name.value.trim();
    if (!name) { status.textContent = 'Give it a name.'; status.className = 'form-status err'; f.name.focus(); return; }
    const changes = {};
    if (name !== o.name) changes.name = name;
    if (f.kind && f.kind.value !== o.kind) changes.kind = f.kind.value;
    if (f.pin) { const pin = f.pin.value === '' ? null : Number(f.pin.value); if (pin !== (o.pin ?? null)) changes.pin = pin; }
    if (f.pin_r) {
      const pins = formPins(f);
      if (!pins) { status.textContent = rgbNote(f); status.className = 'form-status err'; return; }
      if (pins.join() !== (o.pins || []).join()) changes.pins = pins.length ? pins : null;
    }
    if (f.room && f.room.value !== roomOf(o)) { startMove(o, changes, f.room.value); return; }
    if (!Object.keys(changes).length) { closeEditor(); return; }
    status.textContent = 'Saving on the node…'; status.className = 'form-status';
    try {
      await applianceOp('update', o.id, changes);
      const what = [changes.name && `renamed from ${quote(o.name)}`, changes.kind && KIND_WORD[changes.kind].toLowerCase(),
        'pin' in changes && (changes.pin == null ? 'not wired yet' : `on ${portWord(changes.pin)}`),
        'pins' in changes && (changes.pins ? `on GPIO ${changes.pins.map(portNo).join(', ')}` : 'not wired yet')].filter(Boolean).join(', ');
      addLog(`Changed ${quote(name)}`, cap(what), false, 'app');
      closeEditor();
    } catch (err) {
      status.textContent = `${err.message}.`; status.className = 'form-status err';
    }
  }

  // moving a placed appliance: go to the room (its own, or the new one), then tap where it stands
  function startMove(o, changes = {}, toRoom = roomOf(o)) {
    applEditing = null; applKey = '';
    const go = () => placeAgain(o.id, changes);
    if (view?.name === 'room' && roomId === toRoom) go();
    else { afterRoute = go; location.hash = `#/room/${toRoom}`; }
  }
  function placeAgain(id, changes) {
    const o = S()?.outputs.find((x) => x.id === id);
    if (!o?.fixture || !canAdd()) return;
    Scene.stopPlacing();
    const label = changes.name || o.name, here = roomOf(o) === roomId;
    moving = { id, changes };
    bind('addTitle').textContent = `Move ${label}`;
    setAddStep('place');
    bind('addCancel').textContent = 'Cancel';
    addForm.hidden = false;
    addWrap.classList.add('adding');
    bind('addHint').textContent = `Tap the floor where ${quote(label)} goes${here ? '' : ` in ${inRoom(roomId)}`}. Arrow keys and Enter work too.`;
    Scene.place(o.fixture.type, {
      ...(here ? { x: o.fixture.x, y: o.fixture.y } : {}),
      onPlace: async (x, y) => {
        const status = bind('addStatus');
        status.textContent = 'Saving on the node…'; status.className = 'form-status';
        try {
          await applianceOp('update', id, { ...changes, fixture: { x, y }, ...(here ? {} : { room: roomId }) });
          addLog(`Moved ${quote(label)}`, here ? `Within ${inRoom(roomId)}` : `To ${inRoom(roomId)}`, false, 'app');
          closeAddForm(false);
        } catch (err) {
          placeAgain(id, changes);                          // stay in placing, so another tap can try again
          status.textContent = `${err.message}.`; status.className = 'form-status err';
        }
      },
      onCancel: () => closeAddForm(false),
    });
  }

  // "Add an appliance": which room? then that room's add form
  function setRoomPicker(open) {
    const box = bind('applRooms');
    if (!box) return;
    box.hidden = !open;
    bind('applAdd').setAttribute('aria-expanded', String(open));
    if (!open) return;
    const outs = S()?.outputs || [];
    bind('applRoomGrid').innerHTML = ORDER.map((id) => {
      const n = outs.filter((o) => roomOf(o) === id).length;
      return `<button class="appl-room-btn" type="button" data-room="${id}">${esc(ROOMS[id].name)}<span>${n ? `${n} ${n === 1 ? 'appliance' : 'appliances'}` : 'Nothing yet'}</span></button>`;
    }).join('');
    bind('applRoomGrid').querySelector('button')?.focus();
  }
  bind('applAdd').addEventListener('click', () => setRoomPicker(bind('applRooms').hidden));
  bind('applRooms').addEventListener('click', (e) => {
    const b = e.target.closest('[data-room]');
    if (!b) return;
    setRoomPicker(false);
    afterRoute = () => openAddForm();
    location.hash = `#/room/${b.dataset.room}`;
  });
  bind('applRooms').addEventListener('keydown', (e) => { if (e.key === 'Escape') { setRoomPicker(false); bind('applAdd').focus(); } });

  const applList = bind('applList');
  applList.addEventListener('change', (e) => {
    const sw = e.target.closest('.switch');
    if (sw) { setOutput(sw.closest('.appl').dataset.id, { on: sw.checked }); return; }
    const form = e.target.closest('.appl-form');
    if (form) syncApplForm(form);
  });
  applList.addEventListener('input', (e) => { const form = e.target.closest('.appl-form'); if (form) form.querySelector('.form-status').textContent = ''; });
  applList.addEventListener('submit', (e) => { e.preventDefault(); saveConfig(e.target); });
  applList.addEventListener('keydown', (e) => { if (e.key === 'Escape' && e.target.closest('.appl-form')) { e.preventDefault(); closeEditor(); } });
  applList.addEventListener('click', (e) => {
    const card = e.target.closest('.appl'), id = card?.dataset.id;
    if (!id) return;
    const by = e.target.closest('[data-move-by]');
    if (by) { moveBy(id, Number(by.dataset.moveBy)); return; }
    if (e.target.closest('[data-pick]')) {             // show it on the right (on a phone: above the list)
      applSel = id;
      renderAppliances();
      if (!matchMedia('(min-width: 1180px)').matches) bind('applModel').scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
      return;
    }
    if (e.target.closest('[data-cfg]')) {
      if (applEditing === id) { closeEditor(); return; }
      applEditing = id; applKey = '';
      renderAppliances();
      const input = applList.querySelector('.appl-form input[name="name"]');
      input?.focus({ preventScroll: true }); input?.select();
      input?.closest('.appl').scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
      return;
    }
    if (e.target.closest('[data-cfg-cancel]')) { closeEditor(); return; }
    const o = S()?.outputs.find((x) => x.id === id);
    if (e.target.closest('[data-move]') && o) {
      const form = card.querySelector('.appl-form'), name = form.elements.name.value.trim();
      startMove(o, name && name !== o.name ? { name } : {});
      return;
    }
    const b = e.target.closest('[data-remove]');
    if (b && o) askDelete(id, b);
  });

  // ------------------------------------------------------------------ typed or spoken commands
  // The phone understands what it can (js/intent.js: no network, no cost). A sentence it can't place goes to
  // the PC, which asks Claude (mock-esp: POST /api/command), when the node says it can ("ai_commands").
  // Either way the result is a list of the node's own messages, checked here and sent the usual way.
  const cmdForm = bind('cmdForm'), cmdText = bind('cmdText'), cmdMic = bind('cmdMic');
  const roomNames = { ...Object.fromEntries(Object.entries(ROOMS).map(([id, r]) => [id, r.name])), outside: 'Outside' };
  const canAsk = () => !!S()?.features?.includes('ai_commands');
  const TRY = ['What’s on?', 'Dim the nook to 40', 'Lights off', 'Turn off the desk lamp at 10 pm'];
  function cmdIntro() {
    bind('cmdNote').textContent = (canAsk() ? 'Understood on this phone. Anything it can’t place goes to Claude on your PC.' : 'Understood on this phone, with no internet.')
      + (cmdMic.hidden ? ' Speaking needs Chrome on https or localhost; typing works everywhere.' : '');
    bind('cmdTry').innerHTML = TRY.map((t) => `<button type="button">${esc(t)}</button>`).join('');
  }
  cmdForm.addEventListener('toggle', (e) => { if (e.newState === 'open') { cmdIntro(); cmdText.focus(); } else stopListening(); });
  bind('cmdTry').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { cmdText.value = b.textContent; runCommand(b.textContent); } });
  cmdForm.addEventListener('submit', (e) => { e.preventDefault(); if (cmdText.value.trim()) runCommand(cmdText.value.trim()); });

  // what came back from the PC is checked against the house before anything is sent
  function checkAi(ai) {
    const outs = S().outputs, actions = [], lines = [];
    for (const a of Array.isArray(ai.actions) ? ai.actions : []) {
      const o = outs.find((x) => x.id === a.output);
      if (!o) continue;
      if (a.type === 'schedule' && /^([01]\d|2[0-3]):[0-5]\d$/.test(a.at || '')) {
        actions.push({ type: 'automation', automation: { name: `${o.name} ${a.on !== false ? 'on' : 'off'} at ${a.at}`, when: { at: a.at }, then: { output: o.id, on: a.on !== false } } });
        lines.push(`${o.name} ${a.on !== false ? 'on' : 'off'} every day at ${a.at}`);
      } else if (a.type === 'set') {
        const patch = { on: a.on !== false };
        if (patch.on && Number.isFinite(a.level) && (o.kind === 'dimmer' || o.kind === 'rgb')) patch.level = Math.min(100, Math.max(1, Math.round(a.level)));
        if (patch.on && o.kind === 'rgb' && /^#[0-9a-f]{6}$/i.test(a.color || '')) patch.color = a.color;
        actions.push({ type: 'set', output: o.id, ...patch });
        lines.push(`${o.name} ${patch.on ? (patch.level != null ? `on at ${patch.level}%` : 'on') : 'off'}`);
      }
    }
    return { actions, lines, reply: ai.reply || null, understood: actions.length > 0 || !!ai.reply };
  }

  let cmdBusy = false;
  async function runCommand(text) {
    if (cmdBusy) return;
    const status = bind('cmdStatus'), done = bind('cmdDone');
    const say = (msg, err = false) => { status.textContent = msg; status.className = `g-pop-status${err ? ' err' : ''}`; };
    done.innerHTML = '';
    bind('cmdTry').innerHTML = '';
    if (!S()) { say('Not connected to the node yet.', true); return; }
    const ctx = { outputs: S().outputs, rooms: roomNames, roomId: view?.name === 'room' ? roomId : null, now: new Date(), sensors: S().sensors };
    let r = Intent.parse(text, ctx), via = 'phone';
    if ((!r.understood || r.partial) && canAsk()) {
      cmdBusy = true; say('Asking Claude on your PC…');
      try {
        const ai = await http('/api/command', { method: 'POST', body: JSON.stringify({ text, room: ctx.roomId, rooms: roomNames }), timeout: 30000 });
        const checked = checkAi(ai);
        if (checked.understood) { r = checked; via = 'Claude'; }
      } catch (e) {
        if (!r.understood) { say(`Claude couldn’t help: ${e.name === 'AbortError' ? 'no answer from the PC' : e.message}.`, true); cmdBusy = false; return; }
      } finally { cmdBusy = false; }
    }
    if (!r.understood) {
      say(r.reply || 'I didn’t catch which thing to switch. Try “turn on the kitchen lights” or “dim the nook to 40”.', !r.reply);
      if (!r.reply) cmdIntro();
      return;
    }
    say(r.reply || (r.actions.length ? '' : 'Nothing to do.'));
    done.innerHTML = r.lines.map((l) => `<li>${esc(l)}<span class="via">${via === 'Claude' ? 'by Claude' : ''}</span></li>`).join('');
    for (const a of r.actions) {
      if (a.type === 'set') { const { type, output, ...patch } = a; setOutput(output, patch); }
      else if (a.type === 'automation') ask({ type: 'automation', op: 'add', automation: a.automation }).catch((e) => {
        const li = document.createElement('li'); li.className = 'err'; li.textContent = `${a.automation.name}: ${e.message}`; done.append(li);
      });
    }
    if (r.actions.length) addLog(`Said “${text}”`, r.lines.join(', ') + (via === 'Claude' ? ' (understood by Claude)' : ''), false, 'app');
    cmdText.select();
  }

  // speaking: the browser's own speech recognition, where there is one (Chrome, on https or localhost)
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  cmdMic.hidden = !(Speech && window.isSecureContext);
  function stopListening() { if (rec) { rec.onend = null; rec.abort(); rec = null; } cmdMic.setAttribute('aria-pressed', 'false'); }
  cmdMic.addEventListener('click', () => {
    if (rec) { stopListening(); return; }
    rec = new Speech();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = true;
    rec.onresult = (e) => {
      const said = [...e.results].map((x) => x[0].transcript).join(' ');
      cmdText.value = said;
      if (e.results[e.results.length - 1].isFinal) { stopListening(); runCommand(said); }
    };
    rec.onerror = (e) => { stopListening(); if (e.error !== 'aborted' && e.error !== 'no-speech') bind('cmdStatus').textContent = e.error === 'not-allowed' ? 'The browser wasn’t allowed to use the microphone.' : 'Couldn’t hear that. Try again, or type it.'; };
    rec.onend = () => stopListening();
    cmdMic.setAttribute('aria-pressed', 'true');
    bind('cmdStatus').textContent = 'Listening…';
    rec.start();
  });

  // ------------------------------------------------------------------ routes
  //   #/             the whole house       #/room/<id>   one room       #/appliances       #/connection
  // House → room: the camera flies into the room first, then the room's own view takes over.
  // Room → house: the house starts on that room and flies back out.
  const views = { overview: 'Home', room: 'Room', appliances: 'Appliances', connection: 'Connection' };
  let view = null, routing = 0;
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  function parseRoute() {
    const m = location.hash.match(/^#\/room\/([a-z0-9_]+)$/);
    if (m && ROOMS[m[1]] && !ROOMS[m[1]].passive) return { name: 'room', room: m[1] };
    return { name: location.hash === '#/connection' ? 'connection' : location.hash === '#/appliances' ? 'appliances' : 'overview' };
  }
  function showView(name) {
    // (the body carries data-view too, for the styles: it's not one of the views)
    document.querySelectorAll('[data-view]').forEach((v) => { if (v !== document.body) v.hidden = !v.dataset.view.split(' ').includes(name); });
    document.querySelectorAll('[data-route]').forEach((a) => (a.dataset.route === name ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    document.body.dataset.view = name;
  }
  async function route() {
    const next = parseRoute(), prev = view, token = ++routing;
    if (next.name === 'room' && prev?.name === 'overview' && sceneMounted && !reducedMotion() && !document.hidden) {
      document.body.classList.add('flying');
      await House.zoomIn(next.room);
      document.body.classList.remove('flying');
      if (token !== routing) return;              // they went somewhere else meanwhile
    }
    if (addForm && !addForm.hidden && (next.name !== 'room' || next.room !== roomId)) closeAddForm(false);
    if (next.name === 'room' && next.room !== roomId) { roomId = next.room; if (sceneMounted) Scene.show(roomId); }
    showView(next.name);
    view = next;
    document.title = `${next.name === 'room' ? ROOMS[next.room].name : views[next.name]} · ES-Wagen Homes`;
    bind('roomTop').textContent = next.name === 'room' ? ROOMS[next.room].name : views[next.name];
    if (next.name === 'room') {
      const sec = document.querySelector('.roomview');
      sec.classList.remove('arrive'); void sec.offsetWidth; sec.classList.add('arrive');
      renderReadout(); renderRoomView();
      requestAnimationFrame(renderChart);
      if (afterRoute) { const then = afterRoute; afterRoute = null; then(); }   // from the Appliances screen: add, or place again
    } else afterRoute = null;
    if (next.name === 'appliances') renderAppliances();
    else setRoomPicker(false);
    if (next.name === 'overview' && sceneMounted) {
      if (prev?.name === 'room') House.zoomOut(prev.room); else House.reset();
    }
  }
  window.addEventListener('hashchange', route);

  bind('pillLink').addEventListener('click', () => { retry = 0; addLog('Reconnecting', 'Asked from the app', false, 'link'); connect(); });

  const form = bind('addressForm'), input = $('#address'), status = bind('addressStatus');
  input.value = saved();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = input.value.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
    if (v) localStorage.setItem('homenode.address', v); else localStorage.removeItem('homenode.address');
    if (!nodeHost()) { status.textContent = 'Enter an address: this page was not opened from the node.'; status.className = 'form-status err'; return; }
    status.textContent = `Checking ${nodeHost()}…`; status.className = 'form-status';
    try {
      const st = await http('/api/state');
      status.textContent = `Found ${quote(st.node.name)}, firmware ${st.node.fw}.`;
      app.state = null; app.history = null; builtFor = '';
      retry = 0; connect();
    } catch {
      status.textContent = `No answer from ${nodeHost()}. Is the phone on the same Wi-Fi?`;
      status.className = 'form-status err';
    }
  });

  // the clock ticks; a socket that has gone quiet is closed, so the reconnect logic takes over
  // ?cycle=N plays a day in N seconds, so the room is redrawn ten times a second instead
  if (Daylight.preview && new URLSearchParams(location.search).has('cycle')) setInterval(() => { renderTop(); renderSky(); }, 100);
  setInterval(() => {
    renderTop();
    renderSky();
    if (app.conn === 'live' && app.lastData && Date.now() - app.lastData > STALE_MS) { ws?.close(); }
  }, 2000);

  // ------------------------------------------------------------------ the account (js/auth.js)
  function renderAccount() {
    const u = me.account, box = bind('account');
    box.hidden = !u;
    if (!u) return;
    // a chosen avatar first, then the Google photo, then the first letter of the name
    const btn = bind('accountBtn'), initial = esc((u.name || u.email || 'G')[0].toUpperCase());
    btn.innerHTML = Avatars.get(u.avatar) ? Avatars.html(u.avatar) : u.photo ? `<img src="${esc(u.photo)}" alt="" referrerpolicy="no-referrer">` : initial;
    btn.querySelector('img')?.addEventListener('error', () => { btn.textContent = initial; });
    btn.setAttribute('aria-label', `Account: ${u.name || u.email || (u.guest ? 'guest' : 'not signed in')}`);
    bind('accountName').textContent = u.guest ? u.name || 'Guest' : u.name || u.email;
    bind('accountMail').textContent = u.guest ? 'Guest on this phone, no account.' : u.offline ? `${u.email} (offline)` : u.email;
    bind('signOut').textContent = u.guest ? 'Leave guest mode' : 'Sign out';
    Avatars.picker(bind('accountAvatars'), u.avatar, (id) => Auth.setAvatar(id));
  }
  function setAccountMenu(open) {
    bind('accountMenu').hidden = !open;
    bind('accountBtn').setAttribute('aria-expanded', String(open));
  }
  bind('accountBtn').addEventListener('click', () => setAccountMenu(bind('accountMenu').hidden));
  document.addEventListener('click', (e) => { if (!e.target.closest('[data-bind="account"]')) setAccountMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !bind('accountMenu').hidden) { setAccountMenu(false); bind('accountBtn').focus(); } });
  bind('signOut').addEventListener('click', () => Auth.signOut());

  setPinned(prefs.pinned);
  route();
  render();
  // nothing talks to the node until someone is signed in, so the sign-in page never shows up as an
  // unnamed person on the others' screens
  let started = false;
  Auth.start((user) => {
    document.body.classList.toggle('auth-on', !user);
    me.account = user;
    renderAccount();
    if (!user) return;
    if (prefs.pinned) setPinned(true);           // a pinned panel opens once the sign-in page has gone
    if (user.name) { me.name = user.name.slice(0, 24); try { localStorage.setItem('homenode.name', me.name); } catch { /* this visit only */ } }
    renderMe();
    if (!started) { started = true; connect(); } else identify();
  });
})();
