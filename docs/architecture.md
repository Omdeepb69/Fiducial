# How it fits together

```
packages/core      the project model and all engineering code; no I/O, runs anywhere
packages/server    HTTP, live updates, storage, worker threads, hardware, AI, phone access
packages/mcp       the same tools over MCP
apps/web           React studio and web platform
apps/desktop       Electron window that runs the server as a child process
packages/phone     the same engine, built to run inside the Android app
apps/android       Kotlin and Compose
data               the part library
```

**One model, changed in one way.** A project is a plain object: components, nets, board, firmware files, requirements, simulations, enclosure. Every change is a list of operations applied by `applyOps` in `packages/core/src/ops.ts`. It checks them, and either all of them apply or none do. The studio, the phone, an agent and an MCP client all send the same operations.

**Revisions.** Each accepted change is a new revision. Going back makes a new revision too, so history is never rewritten. A client says which revision it worked from, and gets a conflict if somebody was faster.

**Proposals.** Agents and MCP clients never write to a project. Their operations collect in a draft, the checks run on it, and the result waits for a person as a proposal. `applyOps`, the electrical rules and the design rules are ordinary code: a model cannot talk its way past them.

**The netlist is the truth.** Schematic wires are drawn from it, so the picture cannot disagree with the connections. Firmware pin names come from it as well, which is how a rewired pin is found in the code.

**Heavy work** (routing, checks, pours, ngspice, OpenCascade) runs in a pool of worker threads. Node runs the TypeScript directly, so the code may only use syntax that can be erased.

**Storage** is SQLite plus a folder of files. `FIDUCIAL_DATA` sets where; `FIDUCIAL_CACHE` holds what can be downloaded or built again.
