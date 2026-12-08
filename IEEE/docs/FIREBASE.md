# Setting up Firebase for ES-Wagen Homes

The app's accounts (sign up, log in with email or Google, password reset) use Firebase Authentication,
and each person gets a small profile in Firestore. Your devices never go through Firebase: switching a
light still goes straight from the phone to the ESP32 on your Wi-Fi.

It takes about 10 minutes, and the free plan (Spark) is enough.

## 1. Create the project

1. Open <https://console.firebase.google.com> and sign in with your Google account.
2. **Create a project**. Name it, for example, `es-wagen-homes`. Google Analytics isn't needed: switch it off.

## 2. Turn on the ways to sign in

1. In the left menu: **Build → Authentication → Get started**.
2. Tab **Sign-in method**:
   - **Email/Password**: enable the first switch (not "Email link"). Save.
   - **Google**: enable it, pick your email as the "support email". Save.
3. Tab **Settings → Authorized domains**. `localhost` is already there. Add the addresses the app is
   opened from:
   - `homenode.local` (the node's name on your Wi-Fi)
   - the node's IP address, for example `192.168.1.50`, if you open the app that way. If the console
     won't take an IP address, open the app at `http://homenode.local` instead.

   Google sign-in only works from addresses on this list. Email and password works from anywhere.

## 3. Create the database

1. **Build → Firestore Database → Create database**.
2. Pick the location nearest to you (it can't be changed later), then **Start in production mode**.
3. Tab **Rules**: replace everything with the contents of [`firebase/firestore.rules`](../firebase/firestore.rules),
   then **Publish**. These rules let each person read and write only their own profile.

## 4. Register the web app, and send me its settings

1. The gear icon next to "Project overview" → **Project settings** → **General**.
2. Under **Your apps**, press the web icon **`</>`**. Nickname: `ES-Wagen Homes`. Don't tick Firebase
   Hosting (the ESP32 serves the app). **Register app**.
3. It shows a `firebaseConfig = { … }` block. Make a file **`app/firebase-config.json`** with the same
   values, written as JSON (keys in quotes, no trailing comma), like
   [`firebase/firebase-config.example.json`](../firebase/firebase-config.example.json):

   ```json
   {
     "apiKey": "AIza…",
     "authDomain": "es-wagen-homes.firebaseapp.com",
     "projectId": "es-wagen-homes",
     "storageBucket": "es-wagen-homes.firebasestorage.app",
     "messagingSenderId": "1234567890",
     "appId": "1:1234567890:web:abc123…"
   }
   ```

4. Send me that file, or put it in `app/` yourself.

**Which JSON, and which not.** This web config isn't a secret: it only names your project, and every
browser that opens the app downloads it. What protects the accounts is the list of authorized domains
and the Firestore rules. **Never** send or commit the *service account* key (Project settings →
Service accounts → "Generate new private key"): that file is a password to your whole project, and the
app doesn't need it.

## 5. Put it on the boards

```bash
node tools/bundle-app.mjs      # the voice light: the app goes into app_bundle.h
./tools/sync-app.sh            # the room node: copy to firmware/home-node/data, then upload the file system
```

Then upload the sketches as usual.

## 6. Google sign-in in the Android app

Google doesn't allow its sign-in page inside an app's embedded browser, so the Android app (`ES-Wagen.apk`)
uses the phone's own Google account picker instead and hands the result to Firebase. Google only allows this
for a copy of the app it recognises, by its package name and the fingerprint (SHA-1) of the key that signed it.

1. **Project settings → General → Your apps → Add app → Android** (the robot icon).
   - Package name: `com.eswagen.homes`
   - Debug signing certificate SHA-1: the release key's fingerprint,
     `AD:BC:E7:B6:21:A9:72:B1:35:46:A6:52:78:C0:C4:14:50:58:63:AF`
   - **Register app**. You can skip downloading `google-services.json` and the SDK steps: the app doesn't use them.
2. Back on that Android app's card, **Add fingerprint** and add the debug key too, for test builds:
   `C2:4F:9B:B6:D0:19:A5:C3:49:E9:E4:46:C3:3F:2B:52:0C:83:57:7E`
   (each computer has its own debug key: run `keytool -list -v -keystore ~/.android/debug.keystore -storepass android`).
3. **Authentication → Sign-in method → Google** (pencil icon) → open **Web SDK configuration** and copy the
   **Web client ID** (it ends in `.apps.googleusercontent.com`). Use the *Web* one, not an Android one.
4. Put it in `app/firebase-config.json`:
   ```json
   "googleWebClientId": "1234567890-abc….apps.googleusercontent.com"
   ```
5. Rebuild the app: `npx cap sync android && cd android && ./gradlew assembleRelease`.

If the app is ever published on Google Play, Play signs it with its own key: add that SHA-1 too
(Play Console → **App integrity** → **App signing key certificate**).

Google sign-in needs a Google account on the phone (Settings → Accounts). Guests and email/password
need none of this.

## How it behaves

- **Signing in needs internet** (the phone talks to Google). After that the sign-in is kept on the
  phone, and the house works on the home Wi-Fi even if the internet goes down.
- If Google can't be reached and this phone has signed in before, the page offers to continue as that
  person.
- Without `app/firebase-config.json` the page says sign-in isn't set up and offers to continue without an
  account. That's for development: once the file is there, the option goes away.
- On sign-up and on every log-in the app writes `users/{uid}` in Firestore: name, email, photo,
  provider (`password` or `google.com`), `createdAt`, `lastLoginAt`. You can see them under Firestore
  Database → Data.

## What it doesn't do yet

The sign-in decides who gets into the app. The ESP32 itself doesn't check accounts yet: someone on
your Wi-Fi who knows the API could still call it directly. Making the node check each person's Firebase
token is on the roadmap (docs/ROADMAP.md, phase 7).

## When something goes wrong

| The page says | Fix |
|---|---|
| "This address (…) isn't allowed to sign in yet" | Add that address under Authentication → Settings → Authorized domains. |
| "Sign-in isn't switched on in the Firebase project yet" (Firebase's code: `CONFIGURATION_NOT_FOUND`) | Authentication was never started: Build → Authentication → **Get started**, then step 2 below it. |
| "Still connecting to Google…" | The connection to Google's CDN is slow; sign-in carries on by itself when the code arrives. |
| "Google refused this copy of the app" (Android app) | The SHA-1 of the key that signed the installed APK isn't on the Android app in Firebase, or `googleWebClientId` is missing or is an Android client ID. See section 6. |
| "This way of signing in is switched off" | Enable Email/Password or Google under Authentication → Sign-in method. |
| "The Firebase settings in firebase-config.json are wrong" | Copy the values again from Project settings → Your apps. |
| "Can't reach Google" + **Try again** | The download failed outright: no internet, or a broken network route (some networks advertise IPv6 that doesn't work). |
| The profile doesn't appear in Firestore | The database isn't created, or the rules weren't published. The browser's console shows `[auth] profile not saved`. |
