# ES-Wagen Homes: roadmap

From a one-room app to a whole-house app with accounts. Each phase ends with checks that must pass
before the next phase starts. A box is ticked only when its check has been run and passed.

Decisions, and why:

- **Accounts live in Firebase** (Authentication, plus a Firestore profile per user). The devices still
  live on the ESP32 node: switching a light never goes through the internet.
- **The app is still served by the node** (`http://homenode.local`). The Firebase SDK loads from Google's
  CDN at sign-in, so signing in needs internet; once signed in, a phone that loses internet keeps working
  on the home Wi-Fi.
- **One node drives the whole house for now.** Each output carries the room it's in (`room` in
  `/api/state`). Several nodes (one board per room) is phase 7.
- **Only user-visible text is renamed.** The hostname `homenode.local`, the firmware's storage
  namespace and the browser's saved settings keep their old names, so nothing already set up breaks.

## Phase 1: the name

- [x] "ES-Wagen Homes" in the page title, header, manifest, rail and README.
- **Check:** no user-visible "HomeNode" left (grep app/); all existing tests pass.

## Phase 2: sign-in and sign-up page (look only)

- [x] Full-screen glass-house photo, with "ES-Wagen" set large across it.
- [x] A round glass card (as in the reference): Log in / Sign up, email, password, "Forgot password?",
      "Continue with Google".
- [x] Sign up also asks for a name. (Instead of typing the password twice, an eye button shows it: fewer
      fields on a phone, and the same protection against typos.)
- **Check:** screenshots at 1440, 768 and 390 px; keyboard only (Tab order, Enter submits); errors shown
  beside the field they belong to; design inspector with no failures; the photo is 120 KB or less (it
  ships inside the ESP32's flash).

## Phase 3: Firebase behind the page

- [x] Email + password sign-up and log-in, Google sign-in (popup, falling back to redirect), password
      reset email, sign out. *(Code done and tested against a stand-in; waiting on the real project, below.)*
- [x] A profile in Firestore at `users/{uid}`: name, email, photo, provider, created, last login.
- [x] Security rules: each user reads and writes only their own profile (`firebase/firestore.rules`).
- [x] The signed-in name is what the node shows on the user cards (replaces typing a name).
- [x] Without `app/firebase-config.json` the page says sign-in isn't set up, and offers to continue
      without an account, so development doesn't stop.
- **Check:** before the project exists: the SDK loads and starts on a plain-http LAN address (the way
  the node serves the app), and bad input gives readable errors. After you send the config: a real
  sign-up, log-in, Google log-in, reset email and sign-out, and the profile document appears in the
  Firestore console.
- [x] A slow connection to Google's CDN is waited for (with a "still connecting" note after 15 s), never
      given up on; only a failed download says "can't reach Google", with **Try again**.
- **Status, 7 Dec:** the config for project `es-wagen` is in `app/firebase-config.json` and is read
  correctly. Google answers `CONFIGURATION_NOT_FOUND`: **Authentication → Get started** hasn't been done
  in the Firebase console yet, so there are no sign-in methods. The real sign-up / log-in / Google /
  reset / profile checks run once that's done.

## Phase 4: the house model

- [x] Outputs gain `room`: `living`, `dining`, `kitchen`, `garage`, `bed1`, `bed2`, `bed3`, `bath`. An output
      without one is in the living room, so the current boards keep working unchanged.
- [x] The simulator becomes a whole house: appliances in every room.
- [x] The room node's `config.h` gets a room per output; API.md documents it.
- **Check:** API.md, simulator and firmware agree (each output has a room; an unknown or missing room is shown in the living room, so a typo never hides a device);
  the firmware tab compiles on the PC.

## Phase 5: the house and its rooms

- [x] Signed in, you land on the whole house: two floors drawn in the same isometric style as the living
      room. Ground floor: living room, dining room, kitchen, garage, hall and stairs. First floor:
      3 bedrooms, bathroom, landing and stairs.
- [x] Each room shows its lights on or off at a glance; hovering a room names it.
- [x] Choosing a room (click, tap or keyboard) zooms the camera into it, and the room's own view takes
      over with its appliances and controls. "Whole house" zooms back out.
- [x] Every room has a detailed view: dining (table, pendant), kitchen (counters, hob, hood, fridge,
      kettle), garage (car, up-and-over door, light), bedrooms (beds, wardrobes, lamps, air-con),
      bathroom (bath, basin, light), and the living room that already exists.
- [x] Rooms can be linked to: `#/room/kitchen`; tabs move from room to room.
- **Check:** screenshots of the house and of every room, by day and by night; the transition recorded
  frame by frame; reduced motion skips the zoom and shows the room straight away; every appliance reachable by
  keyboard; switching in a room changes the node's state (end-to-end test). *Passed: `e2e-house`,
  38 checks.*

## Phase 5b: the house as one building (polish, 7–8 Dec)

- [x] ~~First try (7 Dec): the floor plan as an isometric building from above.~~ The user rejected it
      ("worse than before, not pleasing to look at") and asked for the house in their photo.
- [x] Redone (8 Dec): `app/js/exterior.js` is now a small perspective renderer. The house is in metres,
      seen from the lawn at eye height, as in the photo: white roof slab, travertine box with a big window
      and planter over the carport (two cars, wood garage door), stone column, charcoal L-frame with wood
      soffit and downlights, glass balcony, wood double door with glass panels, stepping stones, clipped
      balls, palms, sky. Soft shadows under every overhang; colours blend night ↔ day (sunset tint).
- [x] Front rooms (garage, living room, bedrooms 1 and 3) are outlined on their part of the front; the
      rooms at the back (kitchen, dining room, bedroom 2, bathroom) are named in a row above the roof,
      dashed, and say "at the back" to screen readers. The camera still flies into the chosen room.
- [x] Lit rooms' windows glow at night (a dimmed lamp still shows); the garage door follows `garage_door`.
- [x] "Outside / Floor plans" toggle, remembered; names never overlap or leave the frame.
- [x] Real cars (user: the drawn ones "just won't cut it"): `tools/render-cars.sh` renders Sketchfab models
      (CC BY, credited in the README) in Blender from the drawing's camera, with shadows; day + night
      WebP pictures fade with the daylight; drawn cars stand in while the pictures are missing. Camera
      match checked with stand-in blocks (outline projected by the drawing's maths lands on the render).
- [x] Real models rendered (8 Dec): the user chose a BMW M4 Red Eyes and a Toyota Fortuner Gen 3 for the
      carport, the Batmobile for inside the garage, and their "Inventory" kit for the garage wall (a slat
      panel armoury). `tools/render-garage.sh` renders the garage with an orthographic camera on the room
      drawing's isometric axis and writes where the pictures go into rooms.js. All CC BY (credits in the
      README); the M4 GT3 EVO they also downloaded is non-commercial, so it isn't used.
- [x] Found on the way: after a camera flight the room names weren't kept inside the frame (the last
      frame ran as "still flying"); five names over the roof on a phone showed it. Fixed in house.js.
- **Check:** passed — `e2e-house` (52 checks, both modes, phone), panel 46, room 15, sign-in; day, sunset,
  night, phone and fly-in screenshots compared with the photo; bundles rebuilt (247 KB).

## Phase 5c: the header at a glance (8 Dec)

- [x] The user asked for the date and the ES-Wagen name area in the look of their glassmorphism reference
      (a big clock with the weather, a temperature dial, a brightness arc). Glass tiles in the header: time and
      date with the weather outside, the living room's temperature and humidity, and daylight outside.
- [x] Weather from Open-Meteo for a city the user types (their choice; no GPS). Cached for offline use on the
      node's Wi-Fi. "Light intensity" means daylight outside (their choice), not the lamps.
- [x] The connection pill keeps only "Live · ms"; the time-of-day phase moved under the daylight arc.
- **Check:** e2e house 55 (new glance check), room 15, panel 46, sign-in 17; screenshots at 1440, 1100 and a
  390 px phone, with and without a city, rain, stale weather and the city form.

## Phase 6: put it together

- [x] Rebuild both boards' app bundles; check they fit the flash. (Voice board: 235 KB of its 3 MB.)
- [x] All end-to-end tests updated and passing; design inspector on every page. (House, room and
      sign-in: no failures. Left as warnings, and why: the isometric drawings count as "many-coloured
      charts"; the 7 % white card borders are measured as solid white.)
- [x] README and the memory notes updated.

## Phase 7: later (needs your call)

- **One board per room:** the app joins several nodes and merges their rooms.
- **The node checks who you are:** today the sign-in gates the app, but anyone on your Wi-Fi can still
  reach the node's API directly. The node would verify each Firebase ID token before accepting a
  command (the ESP32 can check Google's signatures with mbedTLS).
- **Households:** a `homes/{id}` document listing members and roles (owner, family, guest), so the
  owner decides who may control what.
