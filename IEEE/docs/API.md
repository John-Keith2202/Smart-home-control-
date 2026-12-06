# HomeNode API — protocol v1

The contract between the app and a node. The firmware (`firmware/home-node`) and the mock
(`mock-esp/server.mjs`) both implement exactly this; if you change one, change the other and this file.

Everything is JSON. Temperatures are °C, humidity is %, levels are 0–100, times are seconds unless named `_ms`.

## The state object

```json
{
  "proto": 1,
  "node": {
    "id": "homenode-3c71bf", "name": "Living room", "fw": "0.1.0",
    "ip": "192.168.1.42", "rssi": -58, "uptime_s": 5234, "heap_free": 201344,
    "sensor": "dht22"
  },
  "sensors": { "ok": true, "temperature_c": 24.6, "humidity_pct": 58.2 },
  "outputs": [
    { "id": "light", "name": "Ceiling light", "kind": "switch", "pin": 26, "on": true },
    { "id": "lamp",  "name": "Desk lamp",     "kind": "dimmer", "pin": 25, "on": true, "level": 60 },
    { "id": "fan",   "name": "Fan",           "kind": "switch", "pin": 27, "on": false }
  ],
  "comfort": { "min_c": 20, "max_c": 26 }
}
```

- `rssi` is `null` when the node runs its own access point.
- `sensors.ok` is `false` when the sensor stopped answering; the last good reading is kept.
- The app builds its controls from `outputs`, so adding an output in `config.h` needs no app change.

## HTTP

| Method | Path | Body | Reply |
| --- | --- | --- | --- |
| GET | `/api/state` | | the state object |
| GET | `/api/history` | | `{"interval_s":30,"samples":[[24.1,57.9], …]}` oldest first, up to 120 (one hour) |
| POST | `/api/outputs/<id>` | `{"on":true}`, `{"level":40}` or both | `{"ok":true,"output":{…}}`, or `400 {"ok":false,"error":"…"}` |

Rules for a command: `level` is only for dimmers and must be 0–100; a `level` without `on` switches the
dimmer on when it is above 0 and off at 0; `on` on a dimmer keeps its last level.

CORS is open (`Access-Control-Allow-Origin: *`) so an app opened from another address can call the node.

## WebSocket `ws://<node>/ws`

### Node → app

| `type` | When | Fields |
| --- | --- | --- |
| `hello` | right after connecting | `state` |
| `state` | whenever any output changes (from any app or the API) | `state` |
| `telemetry` | every 2 s | `sensors`, `node: { rssi, uptime_s }` |
| `sample` | every 30 s, when a history sample is stored | `interval_s`, `sample: [temp, hum]` |
| `ack` | reply to `set` | `req`, `ok`, `output` or `error` |
| `pong` | reply to `ping` | `req`, `t` (echoed) |
| `error` | a message it couldn't understand | `error`, `req` if there was one |

### App → node

| `type` | Fields | Answer |
| --- | --- | --- |
| `set` | `req`, `output`, and `on` and/or `level` | `ack` to the sender, `state` to everyone |
| `ping` | `req`, `t` (any number; the app sends `performance.now()`) | `pong` with the same `t` |
| `get` | | `state` |

`req` is any string the app chooses; the node echoes it so the app can match replies to requests.

## Versioning

`proto` goes up when a change would break an older app. Adding a field is not a break.
