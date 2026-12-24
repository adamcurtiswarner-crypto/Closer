# App Check integration checklist

App Check is **not** enforced in this change. TestFlight build 75 does not
ship an App Check client, and hard enforcement would lock those installs
out of `acceptInvite`, `createInvite`, and other callables.

Keep `ENFORCE_APP_CHECK` unset or any value other than `true` until every
step below is done.

## Firebase Console

1. Open [Firebase Console](https://console.firebase.google.com/) and select project `stoke-5f762`.
2. Go to **Build > App Check**.
3. Register the iOS app `io.getstoke.app`.
4. Choose **App Attest** with DeviceCheck fallback.
5. Leave enforcement **off** for Cloud Functions, Cloud Firestore, and Cloud Storage.
6. Add a debug token only for local emulator / development devices. Do not add debug tokens for TestFlight or production.
7. Confirm the iOS app in Project Settings still matches `GoogleService-Info.plist`.

## Client (requires a new native build)

App Check needs a native module. It cannot ship as an OTA on runtime `2.0.0`.

1. Add the Firebase App Check client for the web SDK already used by the app (`firebase/app-check`).
2. Initialize App Check after `initializeApp`, using App Attest on device and the debug provider only when `__DEV__` is true.
3. Confirm callable requests send an App Check token.
4. Bump `runtimeVersion` because this is a native change.
5. Cut a new TestFlight build and confirm pairing, photo upload, and Today still work.

## Server opt-in

Cloud Functions read `ENFORCE_APP_CHECK`. Enforcement stays off unless that
value is exactly `true`.

1. Deploy functions with `ENFORCE_APP_CHECK` unset.
2. After the new native build is the live TestFlight binary, set `ENFORCE_APP_CHECK=true` on the functions runtime.
3. Redeploy functions.
4. Watch `acceptInvite` and `createInvite` for `failed-precondition` / `App Check token missing`.
5. If build 75 is still installed anywhere, turn enforcement back off.

## Do not

- Do not enable Console enforcement for Firestore or Storage while build 75 is live.
- Do not set `ENFORCE_APP_CHECK=true` before the App Check client is in a shipped binary.
- Do not deploy on Sunday near 18:00 PT, when the weekly recap runs.
