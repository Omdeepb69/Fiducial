# Third-party material

| What | Where | Licence |
|---|---|---|
| KiCad symbol and footprint libraries 9.0.0 | `data/library.sqlite`, converted by `scripts/ingest-kicad.ts` | CC BY-SA 4.0 with the KiCad exception: `KiCad-libraries.md`, `CC-BY-SA-4.0.txt` |
| KiCad 3D models (packages3D) | downloaded when a board first needs them, into the cache folder | the same |
| Geist typeface | web bundle | SIL Open Font License 1.1: `Geist-OFL.txt` |
| JetBrains Mono typeface | web bundle | SIL Open Font License 1.1: `JetBrainsMono-OFL.txt` |
| Archivo typeface | `apps/android/app/src/main/res/font` (three fixed cuts of the variable font) | SIL Open Font License 1.1: `Archivo-OFL.txt` |
| Commit Mono typeface | the same folder | SIL Open Font License 1.1: `CommitMono-OFL.txt` |
| OpenCascade, through `replicad-opencascadejs` | npm package, loaded as a separate WASM file (`cad.wasm` in the Android app) | LGPL 2.1: `LGPL-2.1.txt` |
| ngspice, through `eecircuit-engine` | npm package, run as WASM | wrapper MIT, ngspice mostly BSD, see the package |
| Clipper, through `clipper-lib` | npm package | Boost Software License |
| Everything else in `package.json` | npm packages | MIT or Apache 2.0 |

KiCad's exception means boards you design with these libraries stay yours: the share-alike terms do not reach your designs or fabrication files. Passing on the library itself does carry them, so keep this folder next to `data/library.sqlite`.

The changes made to the KiCad data: symbols and footprints were converted to a compact JSON form in SQLite and indexed for search. Ratings shown in the app are not from KiCad. They were read from manufacturers' datasheets, and each one names its source.

Fiducial's own code has no licence yet. Choose one before you publish it.
