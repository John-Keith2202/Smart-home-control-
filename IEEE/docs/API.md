# HomeNode API: protocol v1

The contract between the app and a node. Three things implement it and must stay in step with this file:

| Implementation | Board |
| --- | --- |
| `firmware/home-node` | a room node: DHT22, ceiling light, desk-lamp dimmer, fan |
| `../IEEE Group 1/firmware/voice_light_app` | the IEEE Group 1 PCB: one 230 V lamp, BOOT button, on-chip voice |
| `firmware/home-node-s3` | the IEEE Group 1 PCB as a whole-house node: every room's outputs, the RGB mood light, "Hey Nova" voice, appliances added from the app |
| `mock-esp/server.mjs` | both, without hardware (`PROFILE=home` or `PROFILE=voice-light`) |

Everything is JSON. Temperatures are °C, humidity is %, levels are 0–100, durations are seconds.
A node has no clock, so times are given as "seconds ago" (`_ago_s`) and the app turns them into clock times.

## The state object

The app decides what to show from what is present: `sensors` gets temperature tiles and a chart,
`voice` gets the voice tiles and panel, and every entry in `outputs` gets a control.
A node that lets people add appliances from the app also sends `"features": ["appliances"]` and
`"free_pins": [5, 18, …]`, the output pins nothing uses yet (see `appliance` below).

**Ports.** The app never shows GPIO numbers: it calls a node's output pins *ports*, numbered 1, 2, 3 … in
pin order over every pin an output uses (`pin` and `pins`) and every pin in `free_pins`. That set is fixed for
a board, so "Port 3" is the same pad on every phone. (The option's tooltip still gives the GPIO, for wiring.)

**A node without `"appliances"`** can still have devices added in the app: the app keeps them on that phone
(`localStorage`, one list per `node.id`), draws them in their rooms and switches them in the app only. They
are never sent to the node (no `set`, no `appliance`, not offered for automations).

```json
{
  "proto": 1,
  "node": {
    "id": "homenode-3c71bf", "name": "Living room", "fw": "0.1.0", "board": "IEEE Group 1 PCB",
    "ip": "192.168.1.42", "rssi": -58, "uptime_s": 5234, "heap_free": 201344,
    "sensor": "dht22"
  },
  "sensors": { "ok": true, "room": "living", "temperature_c": 24.6, "humidity_pct": 58.2 },
  "comfort": { "min_c": 20, "max_c": 26 },
  "outputs": [
    { "id": "light", "name": "Ceiling light", "kind": "switch", "pin": 26, "room": "living", "on": true,
      "by": "app", "changed_ago_s": 40 },
    { "id": "lamp",  "name": "Surround lighting", "kind": "dimmer", "pin": 25, "room": "living", "on": true, "level": 60,
      "by": "boot", "changed_ago_s": 5234 },
    { "id": "rgb",   "name": "Mood light", "kind": "rgb", "pin": 16, "pins": [16, 17, 14], "room": "living", "on": true,
      "level": 100, "color": "#ff3366", "by": "app", "changed_ago_s": 12 }
  ],
  "voice": {
    "ready": true, "wake_word": "Hi ESP", "listening": false, "heard": 3,
    "last": { "phrase": "Turn on the light", "ago_s": 12 },
    "phrases": [ { "phrase": "Turn on the light", "does": "on" }, { "phrase": "Lights off", "does": "off" } ]
  },
  "people": [
    { "id": "c7", "name": "Alex", "device": "Android phone", "online": true, "since_ago_s": 300,
      "action_count": 2, "actions": [
        { "kind": "output", "output": "lamp", "on": true, "level": 40, "ago_s": 30 },
        { "kind": "automation", "op": "add", "name": "Evening lights", "ago_s": 200 } ] },
    { "id": "c4", "name": "Sam", "device": "iPhone", "online": false, "since_ago_s": 4200, "seen_ago_s": 1800,
      "action_count": 0, "actions": [] }
  ],
  "automations": [
    { "id": "a1", "name": "Evening lights", "when": { "at": "18:30" }, "then": { "output": "lamp", "on": true },
      "enabled": true, "by": "Sam", "created_ago_s": 86400, "last_run_ago_s": 3600 },
    { "id": "a2", "name": "Cool it down", "when": { "above_c": 27 }, "then": { "output": "fan", "on": true },
      "enabled": false, "by": "Alex", "created_ago_s": 600 }
  ],
  "clock": { "synced": true }
}
```

- `node.board` is optional, for nodes on a known board.
- `node.rssi` is `null` when the node runs its own access point.
- `node.sensor` is `"dht11"`, `"dht22"`, `"simulated"` or `"none"`. With `"none"` there is no `sensors` or `comfort` key.
- `sensors.ok` is `false` when the sensor stopped answering; the last good reading is kept (none yet: no
  `temperature_c` or `humidity_pct`).
- `sensors.room` is the room the sensor sits in (`living`, `dining`, `kitchen`, `garage`, `hall`, `bed1`-`bed3`,
  `bath`); the app shows the temperature in that room. Missing: the living room.
- `outputs[].room` is the room of the house the output is in: `living`, `dining`, `kitchen`, `garage`
  (ground floor), `hall` (the stairs), `bed1`, `bed2`, `bed3`, `bath` (first floor), or `outside` (the front of
  the house: listed as "Outside" after the rooms; it has no room view). It's set in the node's config.h; an
  output without one, or with a room the app doesn't know, is shown in the living room. The app's house
  view groups the outputs by room, and some ids get their own drawing in their room: `light`, `lamp`,
  `fan` (living), `dining_light`, `kitchen_light`, `hood`, `kettle`, `garage_door` (on = open),
  `garage_light`, `stair_lights`, `nook_light`, `nook_lamps` (hall: the step lights, and the nook under the stairs: its LED strip and reading lights), `security_lights` and `carport_light` (outside: the floodlights on the front, and the security lamp over the cars), `bed1_light`, `bed1_ac`, `bed2_light`, `bed2_lamp`, `bed3_light`, `bed3_ac`,
  `bath_light`, and `security_lights` (outside: floodlights on the front of the house that light the drive, the
  lawn and the steps; the house view gets a switch for them). Any other output still gets a control in its room.
  The temperature sensor is in the living room.
- `outputs[].kind` is `switch`, `dimmer` or `rgb`. An `rgb` output is an RGB LED: `level` is its brightness,
  `color` is `"#rrggbb"` (lower case), and `pins` are its red, green and blue pins (`pin` is the red one).
- A light with colour tones (a 3-tone mains bulb, `TONE_OUTPUT` in board.h) has `"tone"` (`"warm"`, `"neutral"` or
  `"cool"`) and `"tones": ["warm", "neutral", "cool"]`. It's a `switch`: the board changes its tone by switching its
  power off and on.
  The app gives it a colour picker, and while it's on, the app's background takes its colour (times its
  brightness), so every phone shows the colour the board shows.
- `outputs[].by` says who changed the output last: `boot`, `app`, `voice`, `button`, `automation` or
  `restored` (put back after a power cut). `changed_ago_s` says when.
- `voice` is only present on nodes with voice control. `ready` is `false` when the speech engine did not
  start (usually: the speech model was not flashed). `heard` counts commands since start-up; `last` is
  `null` until the first one. `phrases[].does` is `on`, `off` or `toggle`.
- `people`: who has the app open, or had it open since the node started (the last 8). A name is what the
  person typed on that phone, not a login: there is no password. `id` is the node's id for that
  connection; `seen_ago_s` is only there for people who have left. Not kept across a restart.
  `actions` are that person's last 6 activations from their app, newest first: an output they switched
  (`kind: "output"`, `output`, `on`, and `level` when they set a dimmer's level) or an automation they
  added, removed, paused or resumed (`kind: "automation"`, `op`, `name`, and `enabled` for `enable`), or an
  appliance they added, changed or removed (`kind: "appliance"`, `op`: `add`, `update` or `remove`, `name`).
  `action_count` counts all of them since the node started. Changes by voice, the button, an automation,
  or over HTTP aren't anyone's, so they aren't here. The app shows one card per person online.
- `automations`: rules the node keeps (in flash, so they survive a restart) and runs itself, so they
  work with every phone off. At most 8. `when` is one of `{"at":"HH:MM"}` (every day, node's local time),
  `{"above_c":N}` or `{"below_c":N}` (nodes with a sensor only; fires when the reading crosses N, and
  again only after it has been 0.5 °C back on the other side), `{"above_pct":N}` or `{"below_pct":N}` (humidity;
  3 % back, and it must stay past N for 10 s), `{"above_lux":N}` or `{"below_lux":N}` (the light sensor; 10 % back,
  5 s steady), or `{"keep_lux":N}` (5-2000: keep the room at N lux with a light: a dimmer is turned up and down
  until the sensor reads N ± 8 %; a plain light goes on below N and off once daylight alone gives N). `then` is
  `{output, on}` (for `keep_lux` just `{output}`; `on` comes back `true`). Someone switching a `keep_lux` light
  themselves takes over for 30 minutes: `taken_over_s` says how long is left, and `change.op` is `taken`, then
  `resumed`. `by` is the name of whoever added it. `last_run_ago_s` is missing until it has run.
  Humidity and lux rules need `PA_ENV_SENSORS` boards (home-node-s3); others answer with an error.
- `light` (optional): the room's light sensor, `{ "sensor": "bh1750", "ok": true, "lux": 240, "dark_below_lux": 30,
  "light_above_lux": 80 }`. `lux` is only there while `ok`; `ok` turns `false` when the sensor hasn't answered for 5 s.
  The app's theme follows it: dark below `dark_below_lux`, light above `light_above_lux`, unchanged in between. While
  it isn't `ok` (or there's no `light` at all) the app follows the daylight outside instead (the weather, else the clock).
- `clock.synced` is `false` until the node knows the time (from the internet, or from the first app that
  connects). Time rules don't run before that.

## HTTP

| Method | Path | Body | Reply |
| --- | --- | --- | --- |
| GET | `/api/state` | | the state object |
| GET | `/api/history` | | `{"interval_s":30,"samples":[[24.1,57.9], …]}` oldest first, up to 120 (one hour); empty without a sensor |
| POST | `/api/outputs/<id>` | `{"on":true}`, `{"level":40}`, `{"color":"#ff3366"}`, `{"tone":"warm"}`, or several | `{"ok":true,"output":{…}}`, or `400 {"ok":false,"error":"…"}` |

Rules for a command: `level` is only for dimmers and RGB LEDs and must be 0–100; a `level` without `on` switches the
dimmer on when it is above 0 and off at 0; `on` on a dimmer keeps its last level, or goes to 100 if
that was 0 (so a dimmer slid to 0 and switched on lights up). `color` is only for RGB LEDs and must be
`"#rrggbb"`; a `color` without `on` or `level` switches the LED on. `tone` is only for a light with `tones`; without
`on` it switches the light on in that tone.

CORS is open (`Access-Control-Allow-Origin: *`) so an app opened from another address can call the node.

### Commands in plain words (PC only)

`POST /api/command` with `{"text": "it's dark on the stairs", "room": "hall", "rooms": {"hall": "Hall & stairs", …}}`
answers `{"ok": true, "actions": [{"type": "set", "output": "stair_lights", "on": true, "level": null, "color": null, "at": null}], "reply": "…"}`.
`type` is `set` (now) or `schedule` (every day at `at`, "HH:MM"). The app checks each action against the state and
sends it as a normal `set` or `automation` message; this endpoint switches nothing itself. Only the PC mock offers it
(`"ai_commands"` in `features`), when the Anthropic SDK is installed; it asks Claude, at most 20 times a minute.
The app understands most commands without it (app/js/intent.js) and only sends what it can't place.

## WebSocket `ws://<node>/ws`

### Node → app

| `type` | When | Fields |
| --- | --- | --- |
| `hello` | right after connecting | `state`, `you` (this connection's id in `people`) |
| `state` | whenever an output changes, whoever changed it | `state`, `change: { output, on, color?, by, req?, rule? }` (`color` for an RGB LED; `rule` is the automation's id when `by` is `automation`) |
| `people` | someone connected, said their name, left, or switched something | `people` |
| `automations` | an automation was added, removed, paused, resumed or ran | `automations`, `change: { op, id, by?, name?, enabled? }`; `op` is `add`, `remove`, `enable` or `ran` |
| `telemetry` | every 2 s | `node: { rssi, uptime_s }`, `sensors` on nodes with a sensor, `light: { ok, lux? }` on nodes with a light sensor |
| `sample` | every 30 s, on nodes with a sensor | `interval_s`, `sample: [temp, hum]` |
| `voice` | the wake word was heard, a command was recognised, or listening timed out | `event: "wake" \| "command" \| "timeout"`; with `command` also `phrase` and `does` |
| `ack` | reply to `set` or `automation` | `req`, `ok`, then `output` (set), `id` (automation add) or `error` |
| `pong` | reply to `ping` | `req`, `t` (echoed) |
| `error` | a message it couldn't understand | `error`, `req` if there was one |

`change.req` is the request id of the `set` that caused the change, when it came over the WebSocket.
The app that sent it has already logged the change from its `ack`, so it skips this one; every other
app logs it as a change from another phone. A voice command arrives as a `voice` event followed by a
`state` with `change.by = "voice"`.

### App → node

| `type` | Fields | Answer |
| --- | --- | --- |
| `set` | `req`, `output`, and any of `on`, `level`, `color`, `tone` | `ack` to the sender, `state` with `change` to everyone |
| `ping` | `req`, `t` (any number; the app sends `performance.now()`) | `pong` with the same `t` |
| `get` | | `state` |
| `identify` | `name` (may be empty, ≤ 24 characters), `device` (e.g. `"iPhone"`), `key` (a random id this browser keeps), `time` (ms since 1970), `tz_min` (minutes east of UTC) | `people` to everyone. The app sends it on every connect and when the name changes. A node without a clock sets it from `time` and `tz_min` |
| `automation` | `req`, `op`: `add` with `automation: { name?, when, then }`; `remove` with `id`; `enable` with `id`, `enabled` | `ack` to the sender, `automations` with `change` to everyone. `by` is the sender's `identify` name, or `"Someone"` |
| `appliance` | `req`, `op`: `add` with `appliance: { name, kind: "switch"\|"dimmer"\|"rgb", pin: <one of free_pins> \| null, pins?: [r, g, b] \| null, room, id? , fixture?: { type, x, y } }`; `remove` with `id`; `update` with `id` and `appliance: { name?, kind?, pin?, pins?, room?, fixture?: { x, y } }` | `ack` to the sender, `state` with `change` to everyone. Only on a node whose state has `"appliances"` in `features`. `id` names one of the room's drawn fittings that has no output yet; without it the node makes `added<n>` and the app draws `fixture` at floor position `x`, `y` (the room's half-metre units). Fixture types: lights `pendant` (ceiling light), `lamp` (floor lamp), `strip` (LED strip), `rgblamp` (RGB lamp); appliances `vacuum` (robot vacuum: it drives round the floor in the drawing while it's on), `fan`, `socket` (anything plugged in). An `rgblamp` is `kind: "rgb"` and only it is: it takes `pins`, three different free pins (red, green, blue; `pin` is the red one), or `null`, and starts at `level` 100, `color` `"#ff4fa3"`; its light in the drawing is its colour. `pin: null` means not wired yet: it switches in the app only. Outputs added this way have `added: true` and `added_by`, and only they can be removed. `update` changes only the fields it is given: any output can be renamed; only an added one can change `kind` (`switch` ↔ `dimmer`; an RGB lamp stays `rgb`), `pin` (to one of `free_pins` or `null`; `pins` for an RGB lamp) and, when it is a placed `fixture`, its position, and its `room` (with a position in the new room) |

`req` is any string the app chooses (at most 15 characters on the voice-light board); the node echoes it.

`key` lets a reload take over its old place in `people` instead of showing the same person twice; the
node never sends it out. A connection that has sent nothing for 30 s (the app pings every 10 s) is
dropped and its person shown as left.

## Versioning

`proto` goes up when a change would break an older app. Adding a field is not a break. In v1 so far:
`by`, `changed_ago_s`, `change`, `kind: "rgb"` with `color` and `pins`, `voice`, `node.board`, `sensor: "none"`, `people`, `automations`,
`clock`, `hello.you` and the `identify` and `automation` messages were added after the first version;
an app that ignores them still works, and a node that doesn't know them answers `error`.
