# The Qotion phone app

`apps/mobile` is one Expo (React Native) app for Android and iOS. It connects to your own Qotion server and shows its phone interface. The app itself handles choosing a server, signing in, links, files, the status bar and the Android back button.

## What your server needs

- A Qotion version with app sign-in: `GET /api/v1/meta` reports `"appSignIn": true`.
- An `https://` address the phone can open. [Tailscale](tailscale.md) gives you one; install Tailscale on the phone too. Plain `http://` works only for `localhost` (see below).

## Try it on Android

Install the APK (see "Build it") on a phone or an emulator:

```sh
adb install qotion.apk
```

To reach a Qotion on the computer the phone or emulator is connected to, forward its port and enter `localhost:4319` (or your `APP_PORT`) in the app:

```sh
adb reverse tcp:4319 tcp:4319
```

## Try it on an iPhone without a Mac

1. Install **Expo Go** from the App Store. Sign in with a free Expo account there, and with the same account on the computer (`npx expo login`, in `apps/mobile`): Expo Go requires both on a real device.
2. Set `EXPO_GO=1` in the server's `.env` and restart it. This lets sign-in return to Expo Go; turn it off again when you are done.
3. On the computer, with the phone on the same Wi-Fi:
   ```sh
   cd apps/mobile
   npm install
   npx expo start
   ```
4. Scan the QR code with the Camera app, then enter your server's `https://` address.

Without an `https://` address, a relay on the computer can let that one phone or tablet in over the home network, for a quick test:

```sh
node scripts/tablet-relay.mjs <computer's address> <phone's address> 4319
```

Then enter `http://<computer's address>:4319` in the app, which accepts it only in Expo Go. Traffic is not encrypted, and with `TEST_AUTH=1` the phone needs no password, so stop the relay when you are done.

Expo Go is for trying the app. It opens only while the computer runs `expo start`.

## Build it

| Target | Command, in `apps/mobile` | Needs |
|---|---|---|
| Android APK | `npx expo prebuild -p android`, then `./gradlew assembleRelease` in `android/` | Android SDK, JDK 17 |
| Android APK, in Expo's cloud | `npx eas-cli build -p android --profile preview` | An Expo account |
| iPhone | `npx eas-cli build -p ios --profile preview` | An Expo account and a paid Apple Developer account |
| iOS simulator | `npx expo run:ios` | A Mac with Xcode |

A local APK is signed with a debug key, which is fine for your own phone. A store release needs your own signing key.

## How sign-in works

Google does not allow sign-in inside an app's web view, so the app uses the phone's browser:

1. The app makes a secret, keeps it, and opens `/app-sign-in` in the browser with a hash of it (PKCE, S256).
2. You sign in there if needed, and confirm which account the app may use. The app never gets a session from a link alone.
3. The server sends the browser to `qotion://auth` with a code that works once, for one minute.
4. The app trades the code and its secret for a session of its own. Another app that caught the link has no secret, so the code is useless to it.

## Limits

- **Push:** the app does not receive push notifications yet. The inbox and email still work.
- **Offline on iOS:** iOS does not run the web app's service worker inside an app, so starting without a connection shows "Can't reach your server".

## Checks

```sh
npm run typecheck
npm test
```
