# The Android app

Android 8 or newer. It talks to your own computer over the local network, or to a hosted Fiducial server.

## Install

Download the APK from the [latest release](https://github.com/Omdeepb69/fiducial/releases/latest), open it on the phone and allow the install.

## Build it yourself

You need JDK 17 or newer and the Android SDK (platform 36).

```sh
cd apps/android
./gradlew :app:assembleDebug
adb install app/build/outputs/apk/debug/app-debug.apk
```

`-PbuildRoot=/some/folder` puts the build output on another disk. How release builds are signed is in [releasing.md](releasing.md). A build of your own has another signature, so remove the released app before you install it.

## Pair it

1. On the computer: Settings, turn on phone access, tick what this phone may do, and choose Pair a phone.
2. On the phone: enter the address and the 12-character code.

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

`node tests/android-device.mjs app.apk shots` installs an APK in a running emulator, pairs it and approves a change. Every release goes through this.
