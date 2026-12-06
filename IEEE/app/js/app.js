// HomeNode app — talks to one ESP32 node over its local HTTP + WebSocket API (docs/API.md).
//
// Connection model (baseline):
//   1. Work out the node's address: the saved one, or the page's own host when the node served this page.
//   2. Open a WebSocket to ws://<node>/ws. The node answers with "hello" + the full state, then pushes
//      "telemetry" every 2 s, "sample" every 30 s and "state" whenever an output changes.
//   3. Load the last hour of readings once over HTTP (GET /api/history).
//   4. Commands go over the WebSocket ("set", acknowledged with "ack"); if the socket is down they fall back
//      to HTTP POST /api/outputs/:id. Every command is shown at once and rolled back if the node does not confirm.
//   5. A "ping" every 10 s measures the round trip. A dropped socket reconnects with back-off (1 s → 10 s).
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
    rowError: new Map(),         // output id → message
    log: [],                     // activity, newest first
  };

  // ------------------------------------------------------------------ where is the node?
  const saved = () => (localStorage.getItem('homenode.address') || '').trim();
  function nodeHost() {
    const a = saved();
    if (a) return a.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    if (location.protocol.startsWith('http')) return location.host;
    return null; // opened from file:// with no address saved
  }
  const httpBase = () => `http://${nodeHost()}`;
  const wsUrl = () => `ws://${nodeHost()}/ws`;

  // ------------------------------------------------------------------ transport
  let ws = null, retry = 0, retryTimer = null, pingTimer = null, reqSeq = 0;
  const nextReq = () => `r${++reqSeq}`;

  function connect() {
    clearTimeout(retryTimer);
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
    if (!nodeHost()) { setConn('unset'); return; }
    if (location.protocol === 'https:') {
      // Browsers block ws:// and http:// calls from an https page (mixed content).
      setConn('offline', 'This page is on https, so the browser blocks calls to the node. Open the app from the node itself.');
      return;
    }
    setConn(app.state ? 'offline' : 'connecting');
    let sock;
    try { sock = new WebSocket(wsUrl()); } catch (e) { scheduleRetry(); return; }
    ws = sock;
    sock.onopen = () => {
      retry = 0;
      app.via = 'WebSocket';
      setConn('live');
      addLog(app.log.length ? 'Reconnected' : 'Connected', `WebSocket to ${nodeHost()}`);
      loadHistory();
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
      if (app.conn === 'live') addLog('Link dropped', 'Trying again', true);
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

  async function http(path, opts = {}) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), HTTP_TIMEOUT_MS);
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
  function onMessage(msg) {
    switch (msg.type) {
      case 'hello':
      case 'state':
        app.state = msg.state;
        // a state from the node is the truth: drop optimistic values no longer pending
        render();
        break;
      case 'telemetry':
        if (!app.state) return;
        app.state.sensors = msg.sensors;
        Object.assign(app.state.node, msg.node);
        renderReadings();
        break;
      case 'sample':
        if (!app.history) app.history = { interval_s: msg.interval_s, samples: [] };
        app.history.samples.push(msg.sample);
        if (app.history.samples.length > 120) app.history.samples.shift();
        app.history.endedAt = new Date();
        renderChart();
        break;
      case 'pong':
        app.rtt = Math.round(performance.now() - msg.t);
        renderLink();
        break;
      case 'ack':
        settle(msg.req, msg.ok, msg.error, msg.output);
        break;
      case 'error':
        addLog('Node refused a message', msg.error, true);
        break;
    }
  }

  // ------------------------------------------------------------------ commands
  function setOutput(id, patch) {
    const out = app.state?.outputs.find((o) => o.id === id);
    if (!out) return;
    const prev = { on: out.on, level: out.level };
    Object.assign(out, patch);                       // show it at once
    if (patch.level !== undefined && patch.on === undefined) out.on = patch.level > 0;
    app.rowError.delete(id);
    const req = nextReq();
    const entry = { id, prev, patch, t0: performance.now(), via: 'WebSocket' };
    app.pending.set(req, entry);
    renderControls(); renderSummary();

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
    const out = app.state?.outputs.find((o) => o.id === p.id);
    const ms = Math.round(performance.now() - p.t0);
    if (ok) {
      if (out && confirmed) Object.assign(out, confirmed);
      addLog(describe(out, p.patch), `${nf0.format(ms)} ms over ${p.via}`);
    } else {
      if (out) Object.assign(out, p.prev);          // roll back
      app.rowError.set(p.id, `${error || 'Failed'}. Try again.`);
      addLog(`${out?.name || p.id}: not changed`, error || 'Failed', true);
    }
    renderControls(); renderSummary();
  }

  function describe(out, patch) {
    if (!out) return 'Output changed';
    if (patch.level !== undefined) return `${out.name} set to ${patch.level} %`;
    return `${out.name} switched ${out.on ? 'on' : 'off'}`;
  }
  const isPending = (id) => [...app.pending.values()].some((p) => p.id === id);

  // ------------------------------------------------------------------ connection state
  let connNote = null;
  function setConn(conn, note = null) {
    if (conn === 'offline' && app.conn !== 'offline') app.offlineSince = new Date();
    if (conn === 'live') app.offlineSince = null;
    app.conn = conn;
    connNote = note;
    render();
  }

  function addLog(what, how, err = false) {
    app.log.unshift({ what, how, err, at: new Date() });
    app.log.length = Math.min(app.log.length, 4);
    renderActivity();
  }

  // ------------------------------------------------------------------ rendering
  function render() {
    renderHeadline();
    renderReadings();
    renderControls();
    renderSummary();
    renderFacts();
    renderLink();
    renderChart();
    renderActivity();
    renderHow();
  }

  const S = () => app.state;
  const comfortOf = () => S()?.comfort || { min_c: 20, max_c: 26 };
  const roomName = () => S()?.node?.name || 'Your room';

  function renderHeadline() {
    const h = bind('headline'), f = bind('finding'), btn = bind('findingAction');
    btn.hidden = true;
    bind('nodeName').textContent = S() ? `${roomName()} node` : 'Your node';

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
    const s = S().sensors, c = comfortOf();
    const fan = S().outputs.find((o) => o.id === 'fan');
    if (!s?.ok) {
      h.textContent = `${roomName()}: the sensor isn't answering.`;
      f.textContent = 'Check the sensor wiring. Controls still work.';
      return;
    }
    const t = s.temperature_c;
    if (t > c.max_c) {
      h.textContent = `${roomName()} is ${nf1.format(t)}${NB}°C, a little warm.`;
      f.innerHTML = `<span class="warn">${nf1.format(t - c.max_c)} °C above your ${nf0.format(c.max_c)} °C limit.</span>`;
      if (fan && !fan.on) { Object.assign(btn, { hidden: false, textContent: 'Switch the fan on' }); btn.onclick = () => setOutput('fan', { on: true }); }
      else if (fan) f.innerHTML += ' The fan is already on.';
    } else if (t < c.min_c) {
      h.textContent = `${roomName()} is ${nf1.format(t)}${NB}°C, a little cool.`;
      f.innerHTML = `<span class="warn">${nf1.format(c.min_c - t)} °C below your ${nf0.format(c.min_c)} °C floor.</span>`;
      if (fan && fan.on) { Object.assign(btn, { hidden: false, textContent: 'Switch the fan off' }); btn.onclick = () => setOutput('fan', { on: false }); }
    } else {
      h.textContent = `${roomName()} is ${nf1.format(t)}${NB}°C and comfortable.`;
      f.textContent = `Inside your ${nf0.format(c.min_c)}–${nf0.format(c.max_c)} °C band.`;
    }
    if (app.conn !== 'live') f.innerHTML += ` <span class="warn">Offline since ${clock(app.offlineSince || new Date())}; showing the last reading.</span>`;
  }

  function renderReadings() {
    if (!S()) return;
    const s = S().sensors, c = comfortOf();
    const ok = s?.ok;
    bind('temp').innerHTML = ok ? `${nf1.format(s.temperature_c)}<small>°C</small>` : '<span class="meta">—</span>';
    const tc = bind('tempCaption');
    tc.textContent = `Comfort ${nf0.format(c.min_c)}–${nf0.format(c.max_c)} °C`;
    tc.classList.toggle('warn', ok && (s.temperature_c > c.max_c || s.temperature_c < c.min_c));
    bind('hum').innerHTML = ok ? `${nf1.format(s.humidity_pct)}<small>%</small>` : '<span class="meta">—</span>';
    const hc = bind('humCaption');
    const h = s?.humidity_pct;
    hc.textContent = !ok ? 'Sensor not answering' : h > 60 ? 'Damp: over 60 %' : h < 30 ? 'Dry: under 30 %' : 'In the healthy 30–60 % range';
    hc.classList.toggle('warn', ok && (h > 60 || h < 30));
    renderFacts();
    renderHeadline();
  }

  function renderSummary() {
    if (!S()) return;
    const outs = S().outputs, on = outs.filter((o) => o.on);
    bind('onCount').innerHTML = `${on.length}<small>of ${outs.length}</small>`;
    bind('onNames').textContent = on.length ? on.map((o) => o.name).join(', ') : 'Everything is off';
    bind('outputCount').textContent = `${outs.length} outputs`;
  }

  // the controls are built once per set of outputs and then updated in place, so a slider being dragged is never replaced
  let builtFor = '';
  function renderControls() {
    if (!S()) return;
    const list = bind('controls'), outs = S().outputs;
    const key = outs.map((o) => `${o.id}:${o.kind}`).join('|');
    if (key !== builtFor) {
      builtFor = key;
      list.innerHTML = outs.map((o) => `
        <li class="control-row${o.kind === 'dimmer' ? ' has-dimmer' : ''}" data-id="${esc(o.id)}">
          <div>
            <div class="name">${esc(o.name)}</div>
            <div class="sub">${o.kind === 'dimmer' ? 'PWM dimmer' : 'Relay'} on GPIO ${esc(o.pin)}</div>
          </div>
          <div class="act">
            ${o.kind === 'dimmer' ? `<label class="dimmer">
              <input class="range" type="range" min="0" max="100" step="1" aria-label="${esc(o.name)} brightness">
              <output class="num"></output></label>` : ''}
            <span class="state-word"></span>
            <input class="switch" type="checkbox" role="switch" aria-label="${esc(o.name)}">
          </div>
        </li>`).join('');
      list.querySelectorAll('.control-row').forEach((row) => {
        const id = row.dataset.id;
        row.querySelector('.switch').addEventListener('change', (e) => setOutput(id, { on: e.target.checked }));
        const r = row.querySelector('.range');
        if (r) {
          let last = 0;
          r.addEventListener('input', () => {
            row.querySelector('output').textContent = `${r.value} %`;
            const now = performance.now();
            if (now - last > 150) { last = now; setOutput(id, { level: Number(r.value) }); } // live while dragging, ~7 per second
          });
          r.addEventListener('change', () => setOutput(id, { level: Number(r.value) }));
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
      row.querySelector('.state-word').textContent = isPending(o.id) ? '…' : o.on ? 'On' : 'Off';
      const r = row.querySelector('.range');
      if (r && document.activeElement !== r) { r.value = o.level ?? 0; row.querySelector('output').textContent = `${o.level ?? 0} %`; }
      const sub = row.querySelector('.sub');
      const err = app.rowError.get(o.id);
      sub.classList.toggle('err', !!err);
      sub.textContent = err || `${o.kind === 'dimmer' ? 'PWM dimmer' : 'Relay'} on GPIO ${o.pin}`;
    }
  }

  function renderFacts() {
    const n = S()?.node;
    const up = n ? uptime(n.uptime_s) : '—';
    const rows = [
      ['Address', nodeHost() || '—'],
      ['Firmware', n?.fw || '—'],
      ['Up for', up],
      ['Wi-Fi signal', n?.rssi != null ? `${signed(n.rssi)} dBm` : '—'],
      ['Sensor', n?.sensor === 'simulated' ? 'Simulated' : n?.sensor ? n.sensor.toUpperCase() : '—'],
    ];
    bind('facts').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  }
  function uptime(s) {
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
  }

  function renderLink() {
    const live = app.conn === 'live';
    bind('rtt').innerHTML = live && app.rtt != null ? `${nf0.format(app.rtt)}<small>ms</small>` : '<span class="meta">—</span>';
    const cap = bind('linkCaption');
    cap.textContent = live ? `Live over ${app.via}` : app.conn === 'unset' ? 'No address set' : app.conn === 'connecting' ? 'Connecting…' : `Offline since ${clock(app.offlineSince || new Date())}`;
    cap.classList.toggle('warn', app.conn === 'offline');
    const sl = bind('sidebarLink');
    sl.dataset.conn = app.conn;
    sl.textContent = live ? `Live · ${nodeHost()}` : app.conn === 'unset' ? 'No node address' : app.conn === 'connecting' ? 'Connecting…' : 'Offline, retrying';
  }

  // the chart is drawn into a fresh child each time, so the old one's resize watcher has nothing to draw into
  function renderChart() {
    const host = bind('chart'), meta = bind('chartMeta');
    const h = app.history;
    if (!h || h.samples.length < 2) { meta.textContent = '—'; return; }
    const n = h.samples.length, end = h.endedAt || new Date();
    const labels = h.samples.map((_, i) => clock(new Date(end - (n - 1 - i) * h.interval_s * 1000)));
    const temps = h.samples.map((s) => s[0]);
    const c = comfortOf();
    const lo = Math.floor(Math.min(...temps, c.max_c) - 1), hi = Math.ceil(Math.max(...temps, c.max_c) + 1);
    meta.textContent = `A reading every ${h.interval_s} s`;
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
      xAt: quarterHours(labels, el.clientWidth < 420 ? 30 : 15),
      height: 240,
    });
  }
  // the first sample of each quarter (or half) hour, so the axis keeps one step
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

  function renderActivity() {
    const ol = bind('activity');
    const items = app.log.map((e) => `<li><span class="what${e.err ? ' err' : ''}">${esc(e.what)}</span><time datetime="${e.at.toISOString()}">${clockS(e.at)}</time><span class="how">${esc(e.how || '')}</span></li>`);
    if (app.log.length < 4) items.push('<li class="fill"><div class="empty">Switch something: the node confirms each command here, with its round trip.</div></li>');
    ol.innerHTML = items.join('');
  }

  function renderHow() {
    const host = nodeHost() || '<node>';
    bind('how').innerHTML = [
      ['Live updates', `WebSocket at ws://${host}/ws. The node pushes readings every 2 s and every change the moment it happens.`],
      ['Commands', 'Sent over the WebSocket and confirmed by the node; over HTTP POST when the socket is down.'],
      ['History', `GET http://${host}/api/history, the last hour kept in the node's memory.`],
      ['Finding the node', 'Its hostname (homenode.local) or the IP your router gave it. Reserve that IP in the router so it never changes.'],
    ].map(([b, p]) => `<li><b>${esc(b)}</b><p>${esc(p)}</p></li>`).join('');
  }

  // ------------------------------------------------------------------ routes and shell
  const views = { overview: 'Overview', connection: 'Connection' };
  function route() {
    const name = location.hash === '#/connection' ? 'connection' : 'overview';
    document.querySelectorAll('[data-view]').forEach((v) => (v.hidden = v.dataset.view !== name));
    document.querySelectorAll('[data-route]').forEach((a) => (a.dataset.route === name ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    bind('screenName').textContent = views[name];
    document.title = `${views[name]} · HomeNode`;
    closeMenu();
    if (name === 'overview') requestAnimationFrame(renderChart);
  }
  const sidebar = $('#sidebar'), toggle = $('.menu-toggle');
  function closeMenu() { sidebar.classList.remove('open'); toggle.setAttribute('aria-expanded', 'false'); }
  toggle.addEventListener('click', () => { sidebar.classList.add('open'); toggle.setAttribute('aria-expanded', 'true'); $('.nav-item', sidebar).focus(); });
  $('.close-menu').addEventListener('click', () => { closeMenu(); toggle.focus(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sidebar.classList.contains('open')) { closeMenu(); toggle.focus(); } });
  window.addEventListener('hashchange', route);

  $('[data-action="reconnect"]').addEventListener('click', () => { retry = 0; addLog('Reconnecting', 'Asked from the Node panel'); connect(); });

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
      status.textContent = `Found “${st.node.name}”, firmware ${st.node.fw}.`;
      app.state = null; app.history = null; builtFor = '';
      retry = 0; connect();
    } catch (err) {
      status.textContent = `No answer from ${nodeHost()}. Is the phone on the same Wi-Fi?`;
      status.className = 'form-status err';
    }
  });

  // refresh the stale-data and uptime wording without waiting for a message
  setInterval(() => {
    if (app.conn === 'live' && app.lastData && Date.now() - app.lastData > STALE_MS) { ws?.close(); }
  }, 2000);

  route();
  render();
  connect();
})();
