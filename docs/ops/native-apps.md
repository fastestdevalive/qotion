# Native phone apps

Two apps without web views: `apps/android` (Kotlin, Jetpack Compose) and `apps/ios` (Swift, SwiftUI, iOS 16 or newer). Both keep pages on the device, edit offline, and sync by themselves when the server is in reach. They replace the web-based app in `apps/mobile`.

Page text is a Yjs document, so both apps share one Rust library for it, `native/qotion-doc`. Lists of a database are filtered, sorted and grouped on the device; `native/fixtures/query.json` checks that both apps answer as the web app does.

## Signing in

The app asks for the address you use in a browser, opens the server's sign-in page, and gets a one-time code back through `qotion://auth`. The server needs https, except on your own network. [Tailscale](tailscale.md) with [Google sign-in](google-oauth.md) is the simplest safe setup. Never open a server with `TEST_AUTH=1` to a network.

## iPhone and iPad

On a Mac with Xcode and Rust:

```sh
native/scripts/ios-library.sh
brew install xcodegen && cd apps/ios && xcodegen generate && open Qotion.xcodeproj
```

An Intel Mac works too. To put the app on your own iPad or iPhone, add your Apple ID in Xcode under Settings > Accounts (a free one is enough), choose it as the team of the Qotion target under Signing & Capabilities, plug the device in, turn on Developer Mode on it under Settings > Privacy & Security, and press Run. If Xcode says the name `app.qotion.ios` is taken, change it in `project.yml` and generate the project again.

Without a Mac, the workflow "Native iOS app" builds an unsigned `Qotion.ipa` and puts it on the `ios-build` pre-release, with pictures from a run in the simulator. A tool such as Sideloadly signs it with your own Apple ID and installs it. With a free Apple ID it stops opening after 7 days until it is installed again.

## Checks

```sh
cd native/qotion-doc && cargo test && cargo build
cd apps/ios/Core && QOTION_SERVER=http://localhost:4319 swift test        # also on Linux
cd apps/android && ./gradlew test -PqotionServer=http://localhost:4319
```

`QOTION_SERVER` and `qotionServer` name a server started with `TEST_AUTH=1`; without them only the checks that need no server run.
