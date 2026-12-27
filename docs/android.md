# The Android app

Android 8 or newer, with an up-to-date Android System WebView (version 111 or newer, from the Play Store).

The app works by itself. Describe a board and it draws the circuit, places and routes it, checks it, simulates it, shows it in 3D, writes the firmware source and makes the factory files, all on the phone and without an account. The whole parts library is inside the app.

| Needs | What |
|---|---|
| nothing | circuits, layout, checks, simulation, parts search, firmware source, factory files, enclosure files |
| internet | 3D models the first time a part is used, research, AI agents (with your own key), reading a marking from a photo (with your own key) |
| a computer | compiling, flashing, the serial monitor, the virtual bench |

## Finding your way

A project has the same six stations as on the computer, at the bottom of the screen: Circuit, Board, 3D, Code, Test and Order. A mark on a station shows whether its checks pass.

- Tap a part to see its value and pins. On the board you can then drag it, turn it, move it to the other side, lock it or take it off.
- The line above the stations takes the same commands as on the computer, for example `rotate R4 90`. Anything else is a question for an agent.
- The pink panel button on the board makes several complete layouts and lets you choose one.
- Undo and redo are at the top. Order holds the open findings, the files, and renaming or deleting the board.

## How it runs on the phone

The phone runs the same engine as the computer, not a second version of it. `packages/phone` bundles the code from `packages/core` and `packages/server`, and `Engine.kt` runs it in a web view that is never shown. That page can load only files from the app. Kotlin gives it a SQLite database, encryption with a key from Android's key store, and network requests. `node tests/phone.mjs` runs the bundle in Chrome and compares its results with the desktop engine.

Boards are stored in the app. On Android 12 and newer, Android's own backup includes them if the phone's screen lock encrypts that backup. Uninstalling the app deletes them.

## Install

Download the APK from the [latest release](https://github.com/Omdeepb69/fiducial/releases/latest), open it on the phone and allow the install.

## Build it yourself

You need Node 24, JDK 17 or newer and the Android SDK (platform 36). Gradle builds the engine first.

```sh
npm ci
cd apps/android
./gradlew :app:assembleDebug
adb install app/build/outputs/apk/debug/app-debug.apk
```

`-PbuildRoot=/some/folder` puts the build output on another disk. How release builds are signed is in [releasing.md](releasing.md). A build of your own has another signature, so remove the released app before you install it.

## Connect a computer

This is optional.

1. On the computer: Settings, turn on phone access, tick what this phone may do, and choose Pair a phone.
2. On the phone: Settings, Connect a computer, then enter the address and the 12-character code.

You can then switch between the boards on the phone and those on the computer, and sync them. Sync copies new and changed boards both ways. If a board changed in both places, the computer's version keeps the name and the phone's version is kept beside it. Deleting a board in one place does not delete it in the other. Proposals, comments and history stay where they were made.

What a phone may do is chosen one by one: look; approve changes; edit and start agents; use connected hardware. Only the computer itself can change settings or pair devices, and you can remove a phone there at any time.

## How the connection is protected

- Phone access is off until you turn it on, and uses its own port (7443) with TLS.
- The code is never sent. Phone and computer each prove that they know it, for the exact certificate the phone saw, so a device in between can neither read nor alter the traffic.
- From then on the phone accepts only that certificate. Its token is stored encrypted, with a key held by Android's key store.
- If the firewall asks, allow port 7443 on private networks only.

## Photos

Reading a part's marking from a photo needs a model that can see images. The result is always shown as an estimate with library parts that may fit. A photo cannot show that a circuit is electrically correct, and the app never says so.

## Test without a phone

`node tests/android.mjs shots` starts a real server, pairs with it, opens every screen and saves pictures of them in `shots`. The 3D view needs a graphics chip, so only its geometry is covered.

`node tests/android-device.mjs app.apk shots` installs an APK in a running emulator, switches its network off, designs and lays out a board there, then pairs it, approves a change and syncs both ways. Every release goes through this.
