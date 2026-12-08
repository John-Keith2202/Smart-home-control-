// ES-Wagen Homes: the weather outside, for the header's glass tile.
//
// The node has no internet and no outdoor sensor, so the phone asks Open-Meteo (free, no key, no account) for
// the city the owner typed in once. Only that city's name (to find it) and its coordinates (for the forecast)
// leave the phone; no GPS. The last answer is kept, so the tile still shows something on the node's own Wi-Fi.
//
//   Weather.current()    { temp, code, cloud, isDay, rad, at } or null; at is a Date
//   Weather.city()       { name, country, lat, lon } or null
//   Weather.state()      'none' (no city) | 'loading' | 'ok' | 'stale' (old answer, no internet) | 'error'
//   Weather.describe(c)  { word, kind } for a WMO weather code
//   Weather.icon(kind, isDay)   an SVG, drawn
//   Weather.onChange(fn)
(() => {
  'use strict';
  const KEY = 'eswagen.weather';
  const EVERY = 15 * 60e3, OLD = 90 * 60e3;
  let saved = load(), state = saved?.city ? (saved.data ? 'ok' : 'loading') : 'none', busy = false;
  const fns = [];

  function load() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } }
  function save() { try { saved ? localStorage.setItem(KEY, JSON.stringify(saved)) : localStorage.removeItem(KEY); } catch {} }
  const changed = () => fns.forEach((f) => f());
  const round = (n) => Math.round(n * 100) / 100;   // a city's centre, to about a kilometre

  async function find(name) {
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=en&format=json`);
    if (!r.ok) throw new Error('search');
    const hit = (await r.json()).results?.[0];
    if (!hit) return null;
    return { name: hit.name, country: hit.country || '', lat: round(hit.latitude), lon: round(hit.longitude) };
  }

  async function refresh(force) {
    const c = saved?.city;
    if (!c || busy) return;
    if (!force && saved.data && Date.now() - saved.data.at < EVERY) return;
    busy = true;
    try {
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lon}&current=temperature_2m,weather_code,cloud_cover,is_day,shortwave_radiation&timezone=auto`);
      if (!r.ok) throw new Error(String(r.status));
      const cur = (await r.json()).current;
      if (saved?.city !== c) return;   // the city changed while asking
      saved.data = { temp: cur.temperature_2m, code: cur.weather_code, cloud: cur.cloud_cover, isDay: !!cur.is_day, rad: cur.shortwave_radiation, at: Date.now() };
      state = 'ok';
      save();
    } catch {
      state = saved?.data ? 'stale' : 'error';
    } finally { busy = false; changed(); }
  }

  async function setCity(name) {
    const c = await find(name);           // throws when there is no internet
    if (!c) return null;
    saved = { city: c, data: null };
    state = 'loading'; save(); changed();
    await refresh(true);
    return c;
  }
  function forget() { saved = null; state = 'none'; save(); changed(); }

  function current() {
    const d = saved?.data;
    if (!d) return null;
    if (state === 'ok' && Date.now() - d.at > OLD) state = 'stale';
    return { ...d, at: new Date(d.at) };
  }

  // WMO weather codes, as Open-Meteo gives them
  function describe(code) {
    const c = Number(code);
    if (c === 0) return { word: 'Clear', kind: 'clear' };
    if (c === 1) return { word: 'Mostly clear', kind: 'partly' };
    if (c === 2) return { word: 'Partly cloudy', kind: 'partly' };
    if (c === 3) return { word: 'Overcast', kind: 'cloudy' };
    if (c === 45 || c === 48) return { word: 'Fog', kind: 'fog' };
    if (c >= 51 && c <= 57) return { word: 'Drizzle', kind: 'drizzle' };
    if (c === 61 || c === 80) return { word: 'Light rain', kind: 'rain' };
    if (c === 65 || c === 82) return { word: 'Heavy rain', kind: 'rain' };
    if ((c >= 61 && c <= 67) || c === 81) return { word: 'Rain', kind: 'rain' };
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return { word: 'Snow', kind: 'snow' };
    if (c >= 95) return { word: 'Thunderstorm', kind: 'storm' };
    return { word: 'Cloudy', kind: 'cloudy' };
  }

  // ---- the icons: a glossy sun or moon, soft clouds, and what falls out of them (48 × 48)
  const DEFS = `<defs>
    <radialGradient id="wx-sun" cx="0.38" cy="0.34" r="0.7"><stop offset="0" stop-color="#fff2b0"/><stop offset="0.45" stop-color="#ffc847"/><stop offset="1" stop-color="#f28a1e"/></radialGradient>
    <radialGradient id="wx-glow"><stop offset="0" stop-color="#ffb43c" stop-opacity="0.55"/><stop offset="1" stop-color="#ffb43c" stop-opacity="0"/></radialGradient>
    <radialGradient id="wx-moon" cx="0.4" cy="0.35" r="0.75"><stop offset="0" stop-color="#fbf6ea"/><stop offset="1" stop-color="#b9bfd0"/></radialGradient>
    <linearGradient id="wx-cloud" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#cfd5df"/></linearGradient>
    <linearGradient id="wx-dark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#dfe3ea"/><stop offset="1" stop-color="#8f98a8"/></linearGradient>
    <linearGradient id="wx-drop" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9fe9ff"/><stop offset="1" stop-color="#3aa6e0"/></linearGradient>
  </defs>`;
  const CLOUD = 'M15 38h20.5a8.5 8.5 0 0 0 1.4-16.9A11.5 11.5 0 0 0 15.2 19 9.5 9.5 0 0 0 15 38z';
  const cloud = (dx, dy, s, fill) =>
    `<g transform="translate(${dx} ${dy}) scale(${s})"><path d="${CLOUD}" fill="#000" opacity="0.18" transform="translate(0 2.2)"/><path d="${CLOUD}" fill="url(#${fill})"/><path d="M17.5 22.5a8 8 0 0 1 9-3.8" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity="0.9"/></g>`;
  const sun = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r * 1.9}" fill="url(#wx-glow)"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#wx-sun)"/>`;
  const moon = (cx, cy, r) => `<path d="M${cx + r * 0.2} ${cy - r}a${r} ${r} 0 1 0 ${r * 0.8} ${r * 1.55}A${r * 0.82} ${r * 0.82} 0 0 1 ${cx + r * 0.2} ${cy - r}z" fill="url(#wx-moon)"/>`;
  const sky = (isDay, cx, cy, r) => (isDay ? sun(cx, cy, r) : moon(cx, cy, r));
  const drops = (n) => Array.from({ length: n }, (_, i) => `<path d="M${17 + i * 7} ${41 + (i % 2) * 2}q-1.6 3 0 4.2q1.6-1.2 0-4.2z" fill="url(#wx-drop)"/>`).join('');
  const flakes = () => [17, 24, 31].map((x, i) => `<circle cx="${x}" cy="${43 + (i % 2) * 2}" r="1.6" fill="#f4f8ff"/>`).join('');
  function icon(kind, isDay = true) {
    const body = {
      clear: isDay ? sun(24, 24, 11) : moon(23, 24, 12),
      partly: sky(isDay, 30, 16, 9) + cloud(-2, 2, 0.95, 'wx-cloud'),
      cloudy: cloud(6, -4, 0.75, 'wx-dark') + cloud(-1, 2, 0.95, 'wx-cloud'),
      fog: cloud(0, -4, 0.95, 'wx-cloud') + '<path d="M10 39h22M15 44h24" stroke="#d9dee7" stroke-width="2.4" stroke-linecap="round"/>',
      drizzle: cloud(0, -6, 0.95, 'wx-cloud') + drops(2),
      rain: cloud(0, -6, 0.95, 'wx-dark') + drops(3),
      snow: cloud(0, -6, 0.95, 'wx-cloud') + flakes(),
      storm: cloud(0, -6, 0.95, 'wx-dark') + '<path d="M25 33l-5 8h5l-3 7 8-10h-5l3-5z" fill="#ffd24a"/>',
    }[kind] || cloud(0, 0, 0.95, 'wx-cloud');
    return `<svg class="wx" viewBox="0 0 48 48" aria-hidden="true">${DEFS}${body}</svg>`;
  }

  // keep it fresh while the app is open, and when it comes back to the front
  setInterval(() => refresh(false), 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(false); });
  if (saved?.city) setTimeout(() => refresh(false), 0);

  window.Weather = { current, city: () => saved?.city || null, state: () => state, setCity, forget, refresh, describe, icon, onChange: (f) => fns.push(f) };
})();
