# Fiducial

A workspace for designing electronics in which every tool shares one project. Describe a board in a sentence, and Fiducial draws the circuit, lays it out, simulates it, writes the firmware and prepares the enclosure and the fabrication files. Change one of them and the others follow: move a sensor to another pin in the schematic, and the code that uses the old pin is marked.

A fiducial is the copper dot every machine on an assembly line aligns to. Here that dot is the project model, and four programs line up on it:

| Part | What it is | Start it |
|---|---|---|
| Desktop studio | the main workspace, with serial ports, builds and simulation on your own machine | `npm run desktop` |
| Web platform | the same studio in a browser, for one person or hosted for a team, with a community of shared boards | `npm start` or `npm run host` |
| Android app | works by itself: circuits, layout, checks, simulation, 3D and factory files on the phone, with sync to a computer | see [docs/android.md](docs/android.md) |
| MCP server | 46 tools that let an AI client work on the same projects | see [docs/agents.md](docs/agents.md) |

![The studio on the computer: a finished board with its layers, parts and properties](docs/images/studio.png)

![The project launcher: every board with its size, parts, main chip and state](docs/images/launcher.png)

| Phone: circuit | Phone: board | Phone: comparing layouts |
|---|---|---|
| ![The circuit on the phone](docs/images/phone-circuit.png) | ![The board on the phone](docs/images/phone-board.png) | ![Finished layouts side by side in one panel](docs/images/phone-compare.png) |

## Download

The [latest release](https://github.com/Omdeepb69/fiducial/releases/latest) has a `.deb` for Ubuntu and Debian, a zip for Windows and an APK for Android.

## Run it from the source

You need Node 24 or newer.

```sh
npm install
npm run build
npm start            # http://127.0.0.1:4600
```

`npm run desktop` opens the same thing as a desktop app. The first start downloads Electron (about 115 MB, checked against its published checksum) into `~/.cache/fiducial`. 
The agents need a model. Under Settings, AI, connect OpenAI, Google Gemini, Claude or OpenRouter with your own key, a local model in Ollama or LM Studio, or any other server that speaks the OpenAI chat format. Then choose a model from its list. Everything apart from the agents and photo recognition works without a model.

Firmware builds need `arduino-cli` or PlatformIO with the board package for your controller. Settings shows which tools were found.

## What it does

- **Schematic.** 21,806 parts and their footprints from the KiCad libraries. Electrical rules, supply loads, pin conflicts.
- **PCB.** Placement, routing, copper pours, design rules, trace impedance and current, drop along a supply net. Gerber, drill, assembly and KiCad files.
- **Optimizer.** Makes complete layouts, routed and checked, and shows them side by side at one scale with what was measured: size, copper, vias and the hottest spot. You use the one you want.
- **Command line.** `move U3 10 5`, `R4 = 4k7`, `align left R1 R2 R3`, `connect U1.4 R2.1 as SDA`. What is not a command goes to an agent. The same line is on the phone.
- **Simulation.** ngspice: resting point, transient, AC, sweeps and Monte Carlo. Parts without a model are left out and named.
- **Firmware.** Code generated from the wiring, an editor, builds, flashing. ATmega328P programs also run on a virtual bench against simulated sensors.
- **Test.** Serial console with live plots. Logic captures decoded as I2C, SPI, UART or CAN and matched to the parts on the board.
- **3D.** Published part models, a parametric enclosure with clearances and collisions, a first estimate of heat. STEP, STL and GLB.
- **Research.** arXiv, Crossref, OpenAlex, Semantic Scholar, PubMed and GitHub, into a report in which every statement names its source. Only abstracts and open metadata are read.
- **Agents.** Thirteen specialists and your own workflows. They work on a copy and send you a proposal with the checks before and after. Nothing changes until a person approves it, and every revision can be brought back.

## What to know before you trust a board

- Facts carry their origin: read from a datasheet, from the KiCad library, estimated or suggested. What nobody has checked says "not known", and is never filled in.
- Passing the checks does not prove that a board works. Read the datasheets, and build a prototype before you order a batch.
- The heat estimate is a simple grid model for finding hot spots, not a certified analysis.
- There are no prices or stock levels, because no supplier is connected.
- JTAG and SWD probes are detected if OpenOCD or probe-rs is installed, but there is no step debugger yet.

More: [docs/architecture.md](docs/architecture.md), [docs/hosting.md](docs/hosting.md), [docs/releasing.md](docs/releasing.md), [LICENSES](LICENSES/README.md).

## Work on it

```sh
npm run dev          # server, restarts on change
npm run web          # web app with hot reload
npm run check        # types
npm test             # a few minutes on a small machine
node tests/studio.mjs   # the studio in Chrome, used the way a person does
node packages/phone/build.mjs && node tests/phone.mjs   # the phone's engine in Chrome, compared with the desktop
node tests/android.mjs   # the phone app's screens against a real server, without a phone
```
