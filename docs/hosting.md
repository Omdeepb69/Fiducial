# Hosting Fiducial for a team

```sh
npm ci && npm run build
FIDUCIAL_DATA=/var/lib/fiducial npm run host -- --port 4600 --host 127.0.0.1
```

Put it behind a reverse proxy that provides HTTPS and passes WebSocket upgrades on `/api/live`. Keep the `Host` header as the browser sent it: requests from another origin are refused.

In hosted mode people sign up with a handle and a password. Projects are private until their owner publishes them, and members are owners, editors, reviewers or viewers. Serial ports, firmware builds and flashing are switched off, because they would run on the server. People use them in the desktop app.

| Setting | Meaning |
|---|---|
| `PORT`, `--port`, `--host`, `--data` | where it listens and stores data |
| `FIDUCIAL_DATA` | database, project files, sealed provider keys |
| `FIDUCIAL_CACHE` | 3D models, builds, tools; safe to delete |
| `FIDUCIAL_LIBRARY` | another part library file |
| `FIDUCIAL_COMPANION_PORT` | port for paired phones on a personal computer, 7443 by default |
| `FIDUCIAL_SECURE_COOKIE` | set to `0` only to try hosting without HTTPS; the session cookie is otherwise sent over HTTPS alone |

Back up the data folder. It holds the key that unseals the stored provider keys, so treat a copy as a secret.

`node scripts/ingest-kicad.ts symbols.tgz footprints.tgz` builds the part library again from two archives of the KiCad symbol and footprint repositories, version 9.0.0.
