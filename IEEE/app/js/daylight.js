// HomeNode daylight: where the sun is for a given time, from the phone's clock.
//
//   Daylight.now()      the time to show (the real time, or a preview time, see below)
//   Daylight.at(date)   { h, day, golden, height, sun: { strength, tan, drift }, phase, label, preview }
//     day      0 at night … 1 in full daylight (smooth through dawn and dusk)
//     golden   1 when the sun is low (warm light), 0 when it is high
//     height   how high the sun is: 0 on the horizon (and at night), 1 at noon
//     sun      strength of direct sunlight, tan(elevation), and drift (−1 morning … +1 evening)
//
// Sunrise and sunset are fixed (no location is asked for). Change them here, or in the address:
//   ?sunrise=06:40&sunset=18:50
// Preview, for testing and demos:
//   ?time=17:45     hold the room at that time
//   ?cycle=60       play a whole day in 60 seconds, starting at 05:00
(() => {
  'use strict';
  const q = new URLSearchParams(location.search);
  const hm = (s, fallback) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(s || '');
    return m && +m[1] < 24 && +m[2] < 60 ? +m[1] + +m[2] / 60 : fallback;
  };
  const SUNRISE = hm(q.get('sunrise'), 6.5);
  const SUNSET = hm(q.get('sunset'), 18.5);
  const fixed = hm(q.get('time'), null);
  const cycle = Math.max(0, Number(q.get('cycle')) || 0);
  const preview = fixed != null || cycle > 0;
  const t0 = Date.now();

  function now() {
    const d = new Date();
    if (!preview) return d;
    const h = fixed != null ? fixed : (5 + ((Date.now() - t0) / 1000 / cycle) * 24) % 24;
    const s = Math.floor(h * 3600);
    d.setHours(Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, 0);
    return d;
  }

  const clamp = (x) => Math.min(1, Math.max(0, x));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const LABEL = { night: 'Night', sunrise: 'Sunrise', day: 'Daylight', golden: 'Golden hour', sunset: 'Sunset' };

  function at(date) {
    const h = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
    // light outside: ramps up from 35 min before sunrise, down until 35 min after sunset
    const day = smooth(SUNRISE - 0.6, SUNRISE + 0.9, h) * (1 - smooth(SUNSET - 0.9, SUNSET + 0.6, h));
    const p = (h - SUNRISE) / (SUNSET - SUNRISE);          // 0 at sunrise, 1 at sunset
    const height = p > 0 && p < 1 ? Math.sin(Math.PI * p) : 0;   // 0 on the horizon, 1 at noon
    const golden = day > 0 ? 1 - smooth(0.12, 0.42, height) : 0;
    const elev = height * (62 * Math.PI / 180);           // the sun peaks at 62° up
    const sun = {
      strength: day * smooth(0.03, 0.16, height),
      tan: Math.tan(Math.max(elev, 0.14)),
      drift: -0.9 + 1.8 * clamp(p),
    };
    let phase = day < 0.05 ? 'night' : day < 0.95 ? (h < 12 ? 'sunrise' : 'sunset') : golden > 0.5 ? 'golden' : 'day';
    return { h, day, golden, height, sun, phase, label: LABEL[phase], preview };
  }

  window.Daylight = { now, at, preview, SUNRISE, SUNSET };
})();
