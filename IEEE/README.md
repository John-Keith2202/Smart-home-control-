# ES-Wagen Homes: control your home from an ESP32

(The project started as HomeNode: the boards still answer at `homenode.local`, and the firmware keeps that name inside.)

A home controller: an ESP32 reads temperature and humidity and switches the appliances around the
house; a web app on your phone shows the whole two-storey house, and flies into a room when you want to
control something in it, all live over Wi-Fi. You sign in with an account (email or Google, through
Firebase). Glass tiles morph out of the right edge with the temperature, who has the app open, and the
automations the node runs on its own (and who added each one).

```
app/            the web app (plain HTML/CSS/JS, installable as a PWA; no build step)
firmware/       ESP32 Arduino sketch: Wi-Fi, sensor, relays, PWM, HTTP + WebSocket API
mock-esp/       a fake ESP32 in Node.js, so the app can be developed without hardware
docs/API.md     the protocol between app and node
docs/FIREBASE.md       setting up sign-in (Firebase project, Google sign-in, Firestore rules)
docs/ROADMAP.md        the phases of the whole-house + accounts work, each with its checks
firebase/       Firestore security rules and an example app/firebase-config.json
docs/ARCHITECTURE.md   how the connection works, the options, and what to decide next
tools/sync-app.sh      copies app/ into the home-node firmware's data/ folder for upload
tools/bundle-app.mjs   packs app/ into a C header for the voice-light firmware (run after app changes)
tools/test-commands.mjs checks the app and the ESP32 firmware agree: outputs, rooms, and what every command does
```

The same app also runs on the **IEEE Group 1 voice-light PCB**: its firmware
(`../IEEE Group 1/firmware/voice_light_app`) serves this app, so the 230 V lamp can be switched by
voice ("Hi ESP" → "Turn on the light"), by its BOOT button or from the phone. The app works out what
each board has and shows the right blocks: temperature and a chart for a room node, the voice panel for
the voice light.

## Try it without hardware

```sh
node mock-esp/server.mjs                          # a room node. Node 18+, no npm install needed
PROFILE=voice-light node mock-esp/server.mjs      # the voice-light PCB
# open http://localhost:8080
```

The mock speaks exactly the same protocol as the firmware. With `PROFILE=voice-light`, act out the
board from the terminal: `w` = "Hi ESP", `1` = lights on, `0` = lights off, `t` = toggle, `b` = BOOT button.
When the board hears "Hey Nova", every open app's screen edge glows while it listens, and the command it understood
comes up in glass letters, then fades. To see it without the board:
`curl -X POST localhost:8080/api/mock/voice -d '{"phrase":"turn on the reading lights"}'` (no phrase: the wake word only).
`LATENCY_MS=120` simulates a slower network; stop the mock while the app is open to see the offline
and reconnect states.

### Signing in

The app opens on the ES-Wagen sign-in page: log in or sign up with email and password, or with Google.
It needs `app/firebase-config.json` from your Firebase project; **docs/FIREBASE.md** walks through it.
Without that file the page says sign-in isn't set up and offers **Continue without an account**, so the
app can be developed without a project. Signing in needs the internet (Firebase comes from Google);
once signed in, the house is controlled over the home Wi-Fi only. Your name on the user cards is your
account's name. Sign out from the account button at the top right.

### The house and its rooms

You land on the whole house as one building, seen from the front lawn: a modern two-storey house (white
roof slab, travertine, a carport with two cars, a charcoal frame with a wood soffit round the glass
balcony, a wood front door, palms and stepping stones). The garage, living room and bedrooms 1 and 3 face
the street, so their names sit on their part of the front; the kitchen, dining room, bedroom 2 and
bathroom are at the back, so their names sit in a row above the roof (dashed). Each name says how many of
the room's appliances are on. The sky and colours follow the time of day; at night a room's windows glow
when its lights are on, and the garage door opens when the real one does. **Floor plans**, top right,
shows both floors cut open instead (the choice is remembered). Choose a room (click, tap, or Tab + Enter on its tag) and the camera
flies into it; the room's own drawing takes over, with its appliances under it, tabs to go from room
to room, and **Whole house** to fly back out. Click an appliance in the drawing, or use its card, to
switch it. Rooms have addresses: `#/room/kitchen`, `#/room/bed1` … With "reduce motion" on, there is no
flight: the room just appears.

**Security lights**: four floodlights on the front (two under the carport slab, one high on the white wall,
one by the front door). Switch them with the *Security lights* button beside the house or by tapping a
fitting; on, they throw cool white light down onto the drive, the lawn and the steps (strong after dark, faint
by day). They're the output `security_lights` with room `outside`, and show under *Outside* in the lists and
in typed commands ("turn on the lights outside"). A board needs that output in its config to drive them; the
mock has it.

**The carport security lamp**: a long LED floodlight under the carport slab, over the two cars. Tap it or its
*Carport lamp* tag: it flickers on, as floodlights do, and pours cool white light over both cars and onto the drive.
It's the output `carport_light` (room `outside`): "turn on the carport lamp", "light up the cars", and by voice
"Hey Nova, turn on the carport lamp". The HomeNode S3 has it, not wired yet (no pin is free): see its README.

Which room an appliance is in comes from the node (`room` on each output, see docs/API.md and
`firmware/home-node/config.h`). The mock has a whole house of them; a real board shows its outputs in
the rooms you give them, and the living room for any without one.

### Appliances

The **Appliances** key in the rail (a plug with a plus) lists everything the node switches, room by room,
each with its switch. **Add a device** asks which room it goes in, then opens that room's add form (the
room can be changed there too), where you pick what it is, name it, choose the port it's wired to and tap
the floor to place it:

- **Lights**: ceiling light, floor lamp, LED strip (each on-and-off or dimmable), and the **RGB lamp**, a
  colour light on three ports (red, green, blue) with a colour picker. Each light lights its room in the
  drawing; the RGB lamp's light, on the floor, the wall and through the room, is its colour, and while it's
  on the app's background takes that colour too (the board's own RGB LED comes first).
- **Appliances**: the **robot vacuum**, which drives round the floor in lanes while it's on and goes back
  to its spot when it's off; a fan; anything plugged in.
- The room's own fittings that aren't connected yet.

Pins are called **ports** in the app: Port 1, 2, 3 … in pin order over the board's output pins (docs/API.md).
The sliders button on a card configures it: any appliance can be renamed; one added from the app can also
be made dimmable or on-and-off, moved to other ports (or "not wired yet"), moved within its room or to
another room (you tap the new spot).

**The Appliances screen** shows, on the right (above the list on a phone), the device you tap: its own drawing from
its room, lit the way it is now, its switch, and the GPIO pin(s) it's wired to, among all the board's output pins
(this one, in use, free). An RGB lamp shows its three pins in red, green and blue. **Arrange** turns the cards into
handles and arrows: drag a card, or use the arrows, to change the order in its room. The order is kept on the phone
(`homenode.order.<node id>` in localStorage) and every list of devices uses it, the rooms' lists included.

**Deleting a device you added**: its **Delete** button (a bin) on its row in the room or on its card on the
Appliances screen, or in the room's drawing hold it (touch), right-click it, or focus it and press Delete. The
app asks first, saying which room it leaves and which automations go with it. Only devices added from the app
can be deleted: the node's own outputs are part of its firmware.

A node that offers `"appliances"` stores them for every phone (the mock does; see `appliance` in
docs/API.md). On a node that doesn't, you can still add devices: they're kept on that phone, shown in their
rooms and switched in the app, but no port drives them. `APPLIANCES=0 node mock-esp/server.mjs` acts out such
a board.

### The cars and the garage

The cars in the carport (a red BMW M4 and a black Toyota Fortuner), the Batmobile in the garage and the
armoury on the garage wall are pictures of real 3D models, rendered in Blender from the drawings' own
cameras, so they line up with the house and the room, shadows included. Outside, the night picture is the
day one in the drawing's night colours; in the garage the room's own night dimming applies. If a picture is
missing, simple drawn stand-ins show instead.

1. Download the models from Sketchfab (free account) as **glTF** into `~/Downloads/cars/` (the cars) and
   `~/Downloads/Inventory/` (the wall kit). The file names the scripts look for are in
   `tools/render-cars.sh` and `tools/cars/garage.py` (KIT, CAR).
2. `tools/render-cars.sh` (the carport, ~3 min) and `tools/render-garage.sh` (the garage, ~7 min). They write
   `app/img/cars-*.webp` and `app/img/garage-*.webp`; the garage script also writes where its pictures go
   into `app/js/rooms.js` (`GARAGE_ART`). A car the wrong way round: `FLIP_LEFT=1` / `FLIP_RIGHT=1`.
3. Rebuild the bundles (`node tools/bundle-app.mjs`, `./tools/sync-app.sh`).

Credits, all CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), from sketchfab.com, rendered (and
for the wall kit, arranged) for this app:
- "BMW M4 Red Eyes" by VTDAT23; "Toyota Fortuner Gen 3 OffRoad MOD @knitro_builds" by knitro_builds;
  "Bat_Mobile" by ivinjob.
- "GM6 Lynx" by Mortavex; "Zaku Rocket Launch Rigged" by SomeGuyUsingBlender; "Rocket Launcher" by
  Ivan008; "AKMN" by suspensy; "Gun" by Dries Deryckere; "Modern Tactical Vest / Plate Carrier" by
  Exactly; "Quad Rocket Launcher (XM222)" by Vaportrash.
- Sky lighting: "Kloofendal 48d Partly Cloudy (Pure Sky)" from Poly Haven (CC0).

Car makes, badges and the Batmobile are their owners' trademarks; fine for a private demo, not for selling.

### The header

Frosted tiles in the look of the reference the team picked: the clock and date with the weather outside, the
living room's temperature on a dial (teal inside your comfort band, amber above, blue below), and how much
daylight there is outside on an arc.

- **Weather:** tap the weather tile and type your city once. The phone asks [Open-Meteo](https://open-meteo.com)
  (free, no key, no account): only the city name, then its coordinates, leave the phone; no GPS. It refreshes
  every 15 minutes; the last answer is kept, so on the node's Wi-Fi (no internet) it shows that, with its time.
  Weather data by Open-Meteo.com (CC BY 4.0).
- **Daylight:** measured sunlight from the weather when it's fresh (`shortwave_radiation`, 950 W/m² = 100 %);
  otherwise the sun's height from the clock, dimmed by the cloud cover. With `?time=` or `?cycle=` it follows
  the preview time.

### Time of day

The room follows the phone's clock: night, sunrise, daylight with sun through the window, golden hour,
sunset. Sunrise and sunset default to 06:30 and 18:30 (`app/js/daylight.js`). Add to the address:

| | |
| --- | --- |
| `?cycle=60` | play a whole day in 60 seconds, from 05:00 (good for a demo) |
| `?time=17:45` | hold the room at that time |
| `?sunrise=06:40&sunset=18:50` | your own sunrise and sunset |

### Who's logged in

Along the bottom of the Room page is one glass card for each person who has the app open: their name,
their device, when they logged in, and the things they switched from their app (the last three, and how
many in all). A card appears when someone opens the app and goes when they leave. The node keeps this,
so a phone that connects later sees everyone's activations too. Changes made by voice, the button or an
automation aren't anyone's, so they aren't on a card. To reconnect, press "Live" in the pill at the top.

### The room panel

Bring the pointer towards the right edge of the screen: a drop of glass swells out of the edge at the
pointer's height, and when the pointer touches the edge it bursts into separate glass tiles. They melt
back into the edge when the pointer leaves; the pin keeps them open. While they're out, the room moves
aside to make space (below 1600 px wide the reading card steps out too, since the Temperature tile shows
the same numbers; on tablets and phones the tiles float over a dimmed room instead).
Behind the tiles is a window onto the sky that follows the time of day (`app/js/backdrop.js`): a galaxy
with twinkling stars at night, trees with swaying leaves and sunlight by day, tree silhouettes against the
first stars at dusk, and a warm glow at golden hour. Try `?cycle=60` to watch it change. On a phone, tap the small drop at the
right edge or swipe in from it. With a keyboard, Tab to "Open room panel".
**Customise** (the sliders icon) picks which blocks it shows and in which order; that is kept on each phone.

- **Temperature**: the reading, humidity and the last hour (room nodes; the voice light has no sensor).
- **Who's here**: everyone with the app open, and who left recently. You type your name once per phone.
  It is a name tag, not a login: there is no password, so anyone on your Wi-Fi can type any name.
- **Automations**: "every day at 18:30, surround lighting on", or "when it's above 27 °C, fan on". They
  are stored and run on the node, so they work with every phone off, and each says who added it.
  The node needs the time for time rules: it gets it from the internet, or from the first phone that connects.
- **Devices**, **Voice** (voice light only) and **Node** (hidden at first).

To try it with two people, open the app in two browsers (or on your phone and your laptop) and give each
a different name.

## Put it on an ESP32

1. **Arduino IDE 2**, Boards Manager: install **esp32 by Espressif** (version 3.x). Board: *ESP32 Dev Module*.
2. Library Manager: install **ESP Async WebServer** and **Async TCP** (both by ESP32Async),
   **ArduinoJson** (v7). For a real DHT22 also **DHT sensor library** and **Adafruit Unified Sensor**.
3. `cp firmware/home-node/secrets.example.h firmware/home-node/secrets.h` and fill in your Wi-Fi.
4. Edit `firmware/home-node/config.h`: pins, relay polarity, `SENSOR_TYPE` (`SENSOR_SIMULATED` works on
   a bare board).
5. Upload the sketch.
6. `./tools/sync-app.sh`, then upload the `data/` folder to LittleFS (the *arduino-littlefs-upload*
   plugin: Ctrl+Shift+P → "Upload LittleFS to Pico/ESP8266/ESP32").
7. Open the serial monitor at 115200 to see the node's address, then open `http://homenode.local` or that IP
   on your phone. Add it to the home screen to use it like an app.

### Default wiring

| Part | GPIO | Notes |
| --- | --- | --- |
| DHT22 data | 4 | 10 kΩ pull-up to 3.3 V if your module has none |
| Relay: ceiling light | 26 | active-low by default (`RELAY_ACTIVE_LOW`) |
| Relay: fan | 27 | |
| Surround lighting, 12 V LED strip (PWM) | 25 | through a logic-level MOSFET, never straight from the pin |
| Relay: dining room pendant | 33 | |
| Relay: kitchen island lights | 13 | |
| Relay: garage light | 18 | |
| Relay: hall step lights | 19 | |
| Relay: bedroom 1 bedside lamps | 21 | |
| Relay: bedroom 2 ceiling light | 22 | |
| Relay: bedroom 3 ceiling light | 23 | |
| Relay: bathroom light | 32 | |
| RGB LED (common cathode): red / green / blue | 16 / 17 / 14 | each leg through its own ~220 Ω resistor, common leg to GND. The app's background follows its colour |

One board drives every room: each output in `config.h` says which room it's in, and the app shows it
there. Drop the ones you haven't wired, or change their pins. The RGB LED's pins are `RGB_PIN_R/G/B` in
`config.h` (set `RGB_COMMON_ANODE` for a common-anode LED); GPIO 16 and 17 aren't on WROVER modules, so move it
there. GPIO 14 pulses at boot, so the blue leg may blink once on reset.

Mains wiring through relays is dangerous: use proper relay modules and enclosures, and test with
low-voltage loads (LEDs, a 12 V fan) first.

## Status

- App and mock: working and tested together (sign-in page, the house and every room, controls, live
  readings, history chart, reconnects).
- Sign-in: done and tested against a stand-in for Firebase. With the real project it waits on
  **Authentication → Get started** in the Firebase console (see docs/FIREBASE.md).
- The node doesn't check accounts yet: the sign-in gates the app, but anyone on your Wi-Fi can still
  reach the node's API directly (docs/ROADMAP.md, phase 7).
- Firmware (both boards): written against the same protocol but **not yet compiled for the ESP32 or run on a
  board**. Expect to fix small things the first time it's flashed. The part shared by both,
  `people_automations.h`, has been compiled and exercised on a PC against stand-ins for the ESP32 libraries.
