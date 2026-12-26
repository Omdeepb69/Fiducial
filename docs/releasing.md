# Making a release

On GitHub: Actions, Release, Run workflow. Or:

```sh
gh workflow run release.yml -f bump=patch
```

| Choice | From 0.1.0 | Use it for |
|---|---|---|
| `patch` | 0.1.1 | fixes |
| `minor` | 0.2.0 | new features |
| `major` | 1.0.0 | a change that breaks older projects or phones |
| `current` | 0.1.0 | the number already in `package.json`, if it has no release yet |

The workflow runs every test, builds the downloads, and tries them: the `.deb` is installed on Ubuntu and the zip unpacked on Windows, and each designs a board. The APK is installed in an Android emulator, designs a board there with the network switched off, is paired over TLS, approves a change and syncs both ways. If any of this fails, nothing is published and no version is used up. If it all passes, the workflow commits the new number, tags it and publishes the release.

`package.json` holds the version. The server, the MCP server, the desktop app and the Android app all read it from there, so never write it anywhere else.

## The Android signing key

A phone only installs an update that is signed with the same key as the app it has. The workflow reads the key from two repository secrets:

- `ANDROID_KEYSTORE_BASE64`: the key file, encoded with `base64 -w0`
- `ANDROID_KEYSTORE_PASSWORD`: its password

Keep a copy of both somewhere safe. GitHub does not show secrets again, and without the key every phone has to remove the app before it can install a newer one. Never commit the key.
