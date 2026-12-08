// ES-Wagen Homes accounts: sign up, log in (email + password, or Google), reset a password, sign out,
// or carry on as a guest (a name and an avatar, kept on this phone, no account).
//
// Firebase Authentication, plus a profile per user in Firestore at users/{uid} (docs/FIREBASE.md).
// The SDK loads from Google's CDN when the page opens, so signing in needs internet; the node and its
// devices don't. Firebase keeps the sign-in on the phone, so it is asked for once, not on every visit.
//
// The project's settings are read from app/firebase-config.json. Without that file the page says
// sign-in isn't set up and offers "Continue without an account", so work on the rest can go on.
// If Google can't be reached and this phone has signed in before, it offers to continue as that person
// (the house still works on the home Wi-Fi with no internet).
//
// Google: in a browser, Firebase's own Google window. In the Android app (Capacitor) Google refuses to sign in
// inside an embedded web view, so the phone's own account picker is used (the SocialLogin plugin) and its ID
// token is handed to Firebase. That needs "googleWebClientId" in firebase-config.json (docs/FIREBASE.md).
//
//   Auth.start(onUser)   onUser(user | null) now and whenever it changes;
//                        user = { uid, name, email, photo, avatar, provider, guest?, offline? }
//   Auth.setAvatar(id)   choose an avatar (Avatars.list); kept on this phone, and in the profile for an account
//   Auth.signOut()       then the page reloads to the sign-in screen
//   Avatars.html(id, fallback)  the avatar's markup; Avatars.picker(el, selected, onPick) fills a fieldset

// ------------------------------------------------------------------ avatars: an animal on a coloured disc
window.Avatars = (() => {
  const list = [
    ['fox', '🦊', 'Fox', '#ff9a5a', '#e5533a'], ['panda', '🐼', 'Panda', '#d9f2e6', '#7fb89b'], ['koala', '🐨', 'Koala', '#c9d8ff', '#7d93d6'],
    ['tiger', '🐯', 'Tiger', '#ffd66b', '#f08a24'], ['frog', '🐸', 'Frog', '#b9f06a', '#3fa34d'], ['owl', '🦉', 'Owl', '#e2c49a', '#8a5a34'],
    ['penguin', '🐧', 'Penguin', '#a9e4ff', '#3b8fd1'], ['octopus', '🐙', 'Octopus', '#ffb3d1', '#d94c8a'], ['unicorn', '🦄', 'Unicorn', '#f1d4ff', '#a66ee0'],
    ['bee', '🐝', 'Bee', '#fff1a6', '#f2b51d'], ['cat', '🐱', 'Cat', '#ffe0c2', '#e59b5f'], ['lion', '🦁', 'Lion', '#ffcf86', '#c97a1c'],
  ].map(([id, e, label, a, b]) => ({ id, e, label, a, b }));
  const get = (id) => list.find((v) => v.id === id) || null;
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = (id, fallback = '') => {
    const v = get(id);
    return v ? `<span class="av" style="--av-a:${v.a};--av-b:${v.b}" role="img" aria-label="${v.label}">${v.e}</span>` : esc(fallback);
  };
  function picker(el, selected, onPick) {
    const name = `av-${el.dataset.bind || 'pick'}`;
    el.querySelectorAll('.av-opt').forEach((n) => n.remove());
    el.insertAdjacentHTML('beforeend', list.map((v) => `<label class="av-opt" title="${v.label}">
      <input class="sr" type="radio" name="${name}" value="${v.id}"${v.id === selected ? ' checked' : ''}>${html(v.id)}</label>`).join(''));
    el.onchange = (e) => e.target.name === name && onPick?.(e.target.value);
  }
  return { list, get, html, picker };
})();

(() => {
  'use strict';
  const SDK = 'https://www.gstatic.com/firebasejs/13.0.0/';
  const KEY_LAST = 'eswagen.lastUser', KEY_GUEST = 'eswagen.guest', KEY_AVATAR = 'eswagen.avatar.';
  const NATIVE = !!window.Capacitor?.isNativePlatform?.();   // the Android app
  const $ = (s) => document.querySelector(s);
  const bind = (n) => document.querySelector(`[data-bind="${n}"]`);
  const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } };
  const lastUser = () => { try { return JSON.parse(read(KEY_LAST) || 'null'); } catch { return null; } };
  // a guest is kept as { name, avatar }; older versions stored just "1"
  const guestProfile = () => { const v = read(KEY_GUEST); if (!v) return null; try { const g = JSON.parse(v); return g && typeof g === 'object' ? g : {}; } catch { return {}; } };

  let fb = null;              // { A: auth module, F: firestore module, auth, db } once Firebase is up
  let configured = false, sdkFailed = false, slow = false;
  let sdkDone; const sdkReady = new Promise((r) => (sdkDone = r));   // settles once Firebase has loaded, or failed to
  let onUser = () => {}, current = null, mode = 'login', pendingName = '', config = null;

  // ------------------------------------------------------------------ the page
  const root = bind('auth'), form = bind('authForm'), msg = bind('authMsg'), retryBtn = bind('authRetry');
  const field = (n) => form.elements[n];
  function setMode(m) {
    mode = m;
    root.dataset.mode = m;
    const up = m === 'signup';
    bind('authTitle').textContent = up ? 'Create account' : 'Log in';
    bind('authSub').textContent = up ? 'Join ES-Wagen Homes' : 'Welcome back to ES-Wagen Homes';
    bind('authSubmit').textContent = up ? 'Sign up' : 'Log in';
    bind('authSwitchText').textContent = up ? 'Have an account?' : 'New here?';
    bind('authSwitch').textContent = up ? 'Log in' : 'Create an account';
    form.querySelector('[data-field="name"]').hidden = !up;
    bind('authForgotRow').hidden = up;
    field('password').autocomplete = up ? 'new-password' : 'current-password';
    field('password').placeholder = up ? 'Password (8 or more characters)' : 'Password';
    clearErrors();
  }
  function fieldError(name, text) {
    const input = field(name), p = $(`#auth-${name}-err`);
    p.textContent = text || '';
    text ? input.setAttribute('aria-invalid', 'true') : input.removeAttribute('aria-invalid');
  }
  function clearErrors() { ['name', 'email', 'password'].forEach((n) => fieldError(n, '')); say(''); }
  function say(text, tone = '') { msg.textContent = text; msg.dataset.tone = tone; }
  function busy(on) { root.querySelectorAll('.auth-submit, .auth-google').forEach((b) => (b.disabled = on)); }
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // Firebase's error codes, in words, and which field each one belongs to
  function explain(err) {
    const code = String(err?.code || '').replace('auth/', '');
    const T = {
      'invalid-email': ['email', 'That email address doesn’t look right.'],
      'missing-email': ['email', 'Enter your email.'],
      'user-not-found': ['password', 'Wrong email or password.'],
      'wrong-password': ['password', 'Wrong email or password.'],
      'invalid-credential': ['password', 'Wrong email or password.'],
      'invalid-login-credentials': ['password', 'Wrong email or password.'],
      'email-already-in-use': ['email', 'This email has an account: log in.'],
      'weak-password': ['password', 'Use 8 or more characters.'],
      'missing-password': ['password', 'Enter your password.'],
      'too-many-requests': ['', 'Too many tries. Wait a few minutes, or reset your password.'],
      'network-request-failed': ['', 'Can’t reach Google. Check this phone’s internet connection.'],
      'popup-blocked': ['', 'The browser blocked the Google window. Allow pop-ups for this page and try again.'],
      'popup-closed-by-user': ['', ''],
      'cancelled-popup-request': ['', ''],
      'unauthorized-domain': ['', `This address (${location.hostname}) isn’t allowed to sign in yet. Add it under Authentication → Settings → Authorized domains in the Firebase console.`],
      'configuration-not-found': ['', 'Sign-in isn’t switched on in the Firebase project yet. In the Firebase console: Authentication → Get started, then enable Email/Password and Google.'],
      'operation-not-allowed': ['', 'This way of signing in is switched off. Turn it on under Authentication → Sign-in method in the Firebase console.'],
      'api-key-not-valid.-please-pass-a-valid-api-key.': ['', 'The Firebase settings in firebase-config.json are wrong. Copy them again from the Firebase console.'],
      'invalid-api-key': ['', 'The Firebase settings in firebase-config.json are wrong. Copy them again from the Firebase console.'],
      'user-disabled': ['', 'This account has been switched off.'],
    };
    return T[code] || ['', `Couldn’t sign in (${code || err?.message || 'unknown error'}).`];
  }
  function showError(err) {
    const [f, text] = explain(err);
    if (!text) return;
    if (f) fieldError(f, text); else say(text, 'err');
  }

  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'switch') { setMode(mode === 'login' ? 'signup' : 'login'); (mode === 'signup' ? field('name') : field('email')).focus(); }
    if (act === 'eye') {
      const b = e.target.closest('[data-act]'), show = field('password').type === 'password';
      field('password').type = show ? 'text' : 'password';
      b.setAttribute('aria-pressed', String(show));
      b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    }
    if (act === 'forgot') forgot();
    if (act === 'google') google();
    if (act === 'guest') continueWithout();
    if (act === 'guest-start') openGuest();
    if (act === 'guest-back') { root.dataset.state = 'form'; root.querySelector('[data-act="guest-start"]').focus(); }
    if (act === 'retry') location.reload();
  });
  form.addEventListener('input', (e) => { if (e.target.name) fieldError(e.target.name, ''); });
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });

  // pressed before Firebase has loaded (it comes from Google's CDN): wait for it, then carry on
  async function notReady() {
    if (configured && !sdkFailed && !fb) { say(slow ? 'Still connecting to Google: sign-in carries on when it’s ready…' : 'Starting sign-in…'); await sdkReady; if (!sdkFailed) say(''); }
    if (!configured) { say('Sign-in isn’t set up yet: the app needs its Firebase settings (docs/FIREBASE.md).', 'err'); return true; }
    if (sdkFailed) { failed(); return true; }
    return false;
  }

  async function submit() {
    clearErrors();
    const name = field('name').value.replace(/[\u0000-\u001f]/g, '').trim(), email = field('email').value.trim(), pw = field('password').value;
    let bad = false;
    if (mode === 'signup' && !name) { fieldError('name', 'Enter your name.'); bad = true; }
    if (!email) { fieldError('email', 'Enter your email.'); bad = true; } else if (!EMAIL.test(email)) { fieldError('email', 'That email address doesn’t look right.'); bad = true; }
    if (!pw) { fieldError('password', 'Enter your password.'); bad = true; } else if (mode === 'signup' && pw.length < 8) { fieldError('password', 'Use 8 or more characters.'); bad = true; }
    if (bad) { form.querySelector('[aria-invalid="true"]')?.focus(); return; }
    if (await notReady()) return;
    const { A } = fb;
    busy(true);
    try {
      if (mode === 'signup') {
        pendingName = name;
        const cred = await A.createUserWithEmailAndPassword(fb.auth, email, pw);
        await A.updateProfile(cred.user, { displayName: name });
        saveProfile(cred.user, true);
        emit(cred.user);                          // again, now with the name
      } else {
        const cred = await A.signInWithEmailAndPassword(fb.auth, email, pw);
        saveProfile(cred.user, false);
      }
    } catch (err) { showError(err); } finally { busy(false); pendingName = ''; }
  }

  async function google() {
    clearErrors();
    if (await notReady()) return;
    if (NATIVE) { googleNative(); return; }
    const { A } = fb;
    const provider = new A.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    busy(true);
    try {
      const cred = await A.signInWithPopup(fb.auth, provider);
      saveProfile(cred.user, !!A.getAdditionalUserInfo(cred)?.isNewUser);
    } catch (err) {
      console.warn('[auth] Google sign-in:', err?.code || err);
      // some phones' browsers can't open the window: go to Google in this tab instead, and come back
      if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/operation-not-supported-in-this-environment') {
        try { await A.signInWithRedirect(fb.auth, provider); return; } catch (e2) { showError(e2); }
      } else showError(err);
    } finally { busy(false); }
  }

  // the Android app: the phone's own Google account picker, then its ID token signs in to Firebase
  let socialReady = null;
  async function googleNative() {
    const SocialLogin = window.Capacitor?.Plugins?.SocialLogin;
    if (!SocialLogin) { say('Google sign-in isn’t built into this version of the app.', 'err'); return; }
    if (!config.googleWebClientId) { say('Google sign-in isn’t set up in the app yet: firebase-config.json needs the Web client ID (docs/FIREBASE.md).', 'err'); return; }
    const { A } = fb;
    busy(true);
    try {
      // 1. the phone's Google account picker
      let idToken;
      try {
        socialReady ||= SocialLogin.initialize({ google: { webClientId: config.googleWebClientId, mode: 'online', skipAuthOnlyAuthorizationAfterSignIn: true } });
        await socialReady;
        const res = await SocialLogin.login({ provider: 'google', options: {} });
        idToken = res?.result?.idToken;
        if (!idToken) throw new Error('Google gave no ID token');
      } catch (err) {
        socialReady = null;
        explainNative(String(err?.message || err?.code || err));
        return;
      }
      // 2. Firebase, with the token Google gave
      const cred = await A.signInWithCredential(fb.auth, A.GoogleAuthProvider.credential(idToken));
      saveProfile(cred.user, !!A.getAdditionalUserInfo(cred)?.isNewUser);
    } catch (err) { showError(err); } finally { busy(false); }
  }
  // the plugin's errors, in words. They carry the package and the signing SHA-1 the phone actually saw, which
  // is what to compare with Firebase; every other case says what Google said, so nothing is guessed.
  function explainNative(text) {
    console.warn('[auth] Google sign-in (app):', text);
    const sha = (text.match(/signingSha1=([0-9A-Fa-f:]{20,})/) || [])[1];
    if (/cancel/i.test(text) && !/reauth/i.test(text)) return;                       // they closed the picker
    if (/No credentials available/i.test(text)) say('No Google account to choose from. Add one in the phone’s Settings → Accounts (or Passwords & accounts), then try again.', 'err');
    else if (/Developer console|rejected this app|\[10\]|28444/i.test(text)) say(`Google doesn’t recognise this copy of the app${sha ? ` (its key is ${sha})` : ''}. That SHA-1 must be on the Android app in Firebase, and googleWebClientId must be the Web client ID (docs/FIREBASE.md, section 6).`, 'err');
    else if (/reauth/i.test(text)) say('Google asked to confirm that account again and it didn’t go through. If the Google sign-in screen (OAuth consent) is in Testing, add this account as a test user or publish it; or try another account.', 'err');
    else say(`Google sign-in failed: ${text.split(/(?<=\.)\s/)[0].slice(0, 220)}`, 'err');
  }

  async function forgot() {
    clearErrors();
    const email = field('email').value.trim();
    if (!EMAIL.test(email)) { fieldError('email', 'Enter your email first.'); field('email').focus(); return; }
    if (await notReady()) return;
    try {
      await fb.A.sendPasswordResetEmail(fb.auth, email);
      say(`If there’s an account for ${email}, a link to choose a new password is on its way.`);
    } catch (err) { showError(err); }
  }

  // offline, with someone who has signed in on this phone before: carry on as them
  function continueWithout() {
    const cached = lastUser();
    if (configured && cached) { emitPlain({ ...cached, offline: true }); return; }
    openGuest();
  }

  // ------------------------------------------------------------------ guests
  const guestForm = bind('guestForm');
  let guestAvatar = null;
  function openGuest() {
    clearErrors();
    const g = guestProfile() || {};
    guestAvatar = g.avatar || guestAvatar || Avatars.list[Math.floor(Math.random() * Avatars.list.length)].id;
    Avatars.picker(bind('guestAvatars'), guestAvatar, (id) => { guestAvatar = id; });
    guestForm.elements.name.value = g.name || '';
    root.dataset.state = 'guest';
    guestForm.elements.name.focus();
  }
  guestForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = guestForm.elements.name.value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24);
    write(KEY_GUEST, JSON.stringify({ name, avatar: guestAvatar }));
    asGuest();
  });
  function asGuest() {
    const g = guestProfile() || {};
    emitPlain({ uid: 'guest', name: g.name || '', email: '', photo: '', avatar: g.avatar || '', provider: 'none', guest: true });
  }

  // an avatar, chosen now: on this phone at once, and in the account's profile when there is one
  async function setAvatar(id) {
    if (!current || !Avatars.get(id)) return;
    current = { ...current, avatar: id };
    if (current.guest) write(KEY_GUEST, JSON.stringify({ ...(guestProfile() || {}), avatar: id }));
    else {
      write(KEY_AVATAR + current.uid, id);
      write(KEY_LAST, JSON.stringify(current));
      if (fb) {
        try {
          const { F, db } = await fb.store;
          await F.setDoc(F.doc(db, 'users', current.uid), { avatar: id }, { merge: true });
        } catch (err) { console.warn('[auth] avatar not saved in Firestore:', err?.code || err); }
      }
    }
    onUser(current);
  }
  // an account's avatar from its profile, for a phone that hasn't seen it yet (read in the background)
  async function loadAvatar(uid) {
    if (!fb) return;
    try {
      const { F, db } = await fb.store;
      const snap = await F.getDoc(F.doc(db, 'users', uid));
      const id = snap.exists() ? snap.data().avatar : '';
      if (id && Avatars.get(id) && current?.uid === uid && current.avatar !== id) {
        write(KEY_AVATAR + uid, id);
        current = { ...current, avatar: id };
        write(KEY_LAST, JSON.stringify(current));
        onUser(current);
      }
    } catch (err) { console.warn('[auth] profile not read:', err?.code || err); }
  }

  // ------------------------------------------------------------------ Firebase
  // the profile in Firestore: written in the background, so a slow or missing database never blocks sign-in
  async function saveProfile(user, isNew) {
    if (!fb) return;
    let F, db;
    try { ({ F, db } = await fb.store); } catch (err) { console.warn('[auth] Firestore did not load, profile not saved:', err); return; }
    const data = {
      name: user.displayName || pendingName || (user.email || '').split('@')[0],
      email: user.email || '', photoURL: user.photoURL || '',
      provider: user.providerData?.[0]?.providerId || 'password',
      lastLoginAt: F.serverTimestamp(),
    };
    if (isNew) data.createdAt = F.serverTimestamp();
    F.setDoc(F.doc(db, 'users', user.uid), data, { merge: true })
      .catch((err) => console.warn('[auth] profile not saved in Firestore:', err?.code || err));
  }

  function emit(user) {
    if (!user) { current = null; write(KEY_LAST, null); onUser(null); showForm(); return; }
    const u = {
      uid: user.uid,
      name: user.displayName || pendingName || (user.email || '').split('@')[0],
      email: user.email || '', photo: user.photoURL || '', avatar: read(KEY_AVATAR + user.uid) || '',
      provider: user.providerData?.[0]?.providerId || 'password',
    };
    write(KEY_LAST, JSON.stringify(u));
    emitPlain(u);
    loadAvatar(user.uid);
  }
  function emitPlain(u) { current = u; root.dataset.state = 'done'; onUser(u); }
  function showForm() {
    root.dataset.state = 'form';
    const cached = lastUser(), guest = root.querySelector('[data-act="guest"]');
    guest.hidden = !(configured && sdkFailed && cached);
    guest.textContent = cached ? `Continue as ${cached.name || cached.email} (offline)` : '';
    if (!configured) say('Sign-in isn’t set up yet: the app needs its Firebase settings (docs/FIREBASE.md).');
  }

  async function loadConfig() {
    try {
      const r = await fetch('firebase-config.json', { cache: 'no-store' });
      if (!r.ok) return null;
      const c = await r.json();
      return c && c.apiKey && c.authDomain && c.projectId && c.appId ? c : null;
    } catch { return null; }
  }
  const timeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);

  // the SDK couldn't be fetched at all: say so, with a way to try again (and, for a returning user, a way in offline)
  function failed() {
    const cached = lastUser();
    say(cached ? 'Can’t reach Google right now. You can carry on offline: the house works without the internet.' : 'Can’t reach Google to sign in. Check the internet connection and try again.', 'err');
    retryBtn.hidden = false;
  }

  async function start(cb) {
    onUser = cb;
    setMode('login');
    const cached = lastUser();
    root.dataset.state = cached || read(KEY_GUEST) ? 'checking' : 'form';   // a returning user doesn't see the form flash
    config = await loadConfig();
    configured = !!config;
    if (read(KEY_GUEST)) { asGuest(); return; }   // a guest on this phone: no sign-in, and no Google needed
    if (!configured) { showForm(); return; }
    // Firebase comes from Google's CDN. Sign-in needs only app + auth; Firestore (the big one) follows in the
    // background, for the profile. A slow connection is told so after 15 s, and is never given up on:
    // sign-in carries on whenever the code arrives. Only a failed download counts as offline.
    const core = Promise.all([import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js')]);
    const slowTimer = setTimeout(() => {
      slow = true;
      if (!fb && !sdkFailed) say('Still connecting to Google: this connection is slow. Sign-in carries on when it’s ready…');
    }, 15000);
    try {
      const [{ initializeApp }, A] = await core;
      clearTimeout(slowTimer);
      const app = initializeApp(config);
      fb = { A, auth: A.getAuth(app) };
      fb.store = import(SDK + 'firebase-firestore.js').then((F) => ({ F, db: F.getFirestore(app) }));
      fb.store.catch(() => {});        // reported when a profile is saved
      fb.auth.useDeviceLanguage();
      if (slow && msg.dataset.tone !== 'err') say('');
      A.getRedirectResult(fb.auth)
        .then((cred) => cred && saveProfile(cred.user, !!A.getAdditionalUserInfo(cred)?.isNewUser))
        .catch(showError);
      A.onAuthStateChanged(fb.auth, emit);
      sdkDone();
    } catch (err) {
      clearTimeout(slowTimer);
      console.warn('[auth] Firebase did not load:', err);
      sdkFailed = true;
      sdkDone();
      showForm();
      failed();
    }
  }

  async function signOut() {
    write(KEY_GUEST, null); write(KEY_LAST, null);
    if (fb) { try { await fb.A.signOut(fb.auth); } catch { /* signed out locally anyway */ } }
    if (NATIVE && current?.provider === 'google.com') { try { await window.Capacitor.Plugins.SocialLogin.logout({ provider: 'google' }); } catch { /* not signed in there */ } }
    location.reload();
  }

  window.Auth = { start, signOut, setAvatar, ready: sdkReady, get user() { return current; }, get configured() { return configured; } };
})();
