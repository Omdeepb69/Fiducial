/** The shared project model. Every client (desktop, web, Android, MCP, agents) reads and edits this shape. */

export type PinType =
  | 'input' | 'output' | 'bidirectional' | 'tri_state' | 'passive' | 'free' | 'unspecified'
  | 'power_in' | 'power_out' | 'open_collector' | 'open_emitter' | 'no_connect'

export interface Pt { x: number; y: number }

export interface Pin {
  num: string
  name: string
  type: PinType
  /** Connection point, symbol space, millimetres, y down. */
  x: number
  y: number
  /** Direction from the connection point toward the body, degrees, y down. */
  dir: 0 | 90 | 180 | 270
  len: number
  hidden?: boolean
  alt?: string[]
}

export type Gfx =
  | { k: 'rect'; x1: number; y1: number; x2: number; y2: number; fill?: boolean }
  | { k: 'poly'; pts: Pt[]; fill?: boolean }
  | { k: 'circle'; x: number; y: number; r: number; fill?: boolean }
  | { k: 'arc'; a: Pt; m: Pt; b: Pt }
  | { k: 'text'; x: number; y: number; s: string; size: number }

export type Confidence = 'datasheet' | 'library' | 'community' | 'generated' | 'ai'

export interface Provenance {
  confidence: Confidence
  source: string
  url?: string
  page?: number
  quote?: string
  date?: string
}

/** A numeric rating. A rating with no entry is unknown, and checks must report it as unknown. */
export interface Spec extends Provenance { min?: number; typ?: number; max?: number; unit: string }

export type SpecKey =
  | 'vcc' | 'vcc_abs' | 'vout' | 'iout_max' | 'icc_active' | 'icc_peak' | 'vin_dropout' | 'vio_max' | 'i_gpio_max' | 'temp'

export interface PartDef {
  id: string
  lib: string
  name: string
  prefix: string
  description: string
  keywords: string
  datasheet: string
  footprint: string
  fpFilters: string[]
  pins: Pin[]
  gfx: Gfx[]
  power?: boolean
  provenance: Provenance
  specs?: Partial<Record<SpecKey, Spec>>
  /** I2C 7-bit addresses the device can answer on. */
  i2c?: { addresses: number[]; selectable: boolean; provenance: Provenance }
  spice?: SpiceModel
  mpn?: string
  manufacturer?: string
}

export type SpiceModel =
  | { kind: 'R' | 'C' | 'L'; pins: [string, string] }
  | { kind: 'D' | 'V' | 'I'; pins: [string, string]; model?: string }
  | { kind: 'NMOS' | 'PMOS' | 'NPN' | 'PNP'; pins: [string, string, string]; model?: string }
  | { kind: 'OPAMP'; pins: { inp: string; inn: string; out: string; vp: string; vn: string }[] }
  | { kind: 'LDO'; vin: string; gnd: string; vout: string; volts: number; dropout: number; en?: string }
  | { kind: 'LOAD'; vcc: string; gnd: string; amps: number }

export type Layer = string

export interface Pad {
  num: string
  type: 'smd' | 'thru' | 'npth'
  shape: 'rect' | 'roundrect' | 'circle' | 'oval' | 'custom'
  x: number
  y: number
  rot: number
  w: number
  h: number
  rr?: number
  drill?: { w: number; h: number }
  /** Copper sides carrying the pad: front, back or both. */
  side: 'F' | 'B' | '*'
  paste: boolean
  mask: boolean
}

export type FpLine =
  | { k: 'line'; x1: number; y1: number; x2: number; y2: number; w: number }
  | { k: 'circle'; x: number; y: number; r: number; w: number }
  | { k: 'poly'; pts: Pt[]; w: number }

export interface Footprint {
  id: string
  description: string
  pads: Pad[]
  silk: FpLine[]
  fab: FpLine[]
  courtyard: { x1: number; y1: number; x2: number; y2: number }
  model3d?: string
  smd: boolean
  provenance: Provenance
}

export interface Component {
  id: string
  ref: string
  part: string
  value: string
  footprint: string
  /** Schematic placement. */
  x: number
  y: number
  rot: 0 | 90 | 180 | 270
  mirror?: boolean
  sheet: string
  block?: string
  dnp?: boolean
  mpn?: string
  tolerance?: number
  note?: string
  board?: { x: number; y: number; rot: number; side: 'F' | 'B'; locked?: boolean }
}

export type PinRef = [componentId: string, pin: string]

export interface Net {
  id: string
  name: string
  cls: string
  pins: PinRef[]
  volts?: number
}

export interface NetClass {
  name: string
  track: number
  clearance: number
  viaDia: number
  viaDrill: number
  impedance?: number
  diffGap?: number
}

export interface StackLayer { name: Layer; kind: 'copper' | 'dielectric'; thickness: number; er?: number; role?: 'signal' | 'plane' }

export interface Track { id: string; net: string; layer: Layer; w: number; pts: Pt[] }
export interface Via { id: string; net: string; x: number; y: number; dia: number; drill: number }
export interface Zone { id: string; net: string; layer: Layer; outline: Pt[]; clearance: number; minWidth: number; priority: number }

export type MaskColor = 'green' | 'black' | 'blue' | 'red' | 'white' | 'yellow' | 'purple'

export interface DesignRules {
  clearance: number; trackMin: number; viaDiaMin: number; drillMin: number
  annularMin: number; edgeClearance: number; holeToHole: number; maskExpansion: number
}

export interface Board {
  outline: { x: number; y: number; w: number; h: number; r: number }
  stack: StackLayer[]
  classes: NetClass[]
  rules: DesignRules
  tracks: Track[]
  vias: Via[]
  zones: Zone[]
  holes: { id: string; x: number; y: number; d: number }[]
  /** Solder mask colour. Green when it is not set. */
  mask?: MaskColor
  diffPairs: { name: string; p: string; n: string; maxSkew: number }[]
}

export interface Enclosure {
  enabled: boolean
  wall: number; clearance: number; floorGap: number; headroom: number; radius: number; split: number
  vents: boolean
  color: string
}

export interface Firmware {
  framework: 'arduino' | 'esp-idf' | 'zephyr' | 'pico-sdk'
  target: string
  files: Record<string, string>
  /** Pin map the code was last reconciled against: macro name -> GPIO label. */
  syncedPins: Record<string, string>
}

export interface Requirement { id: string; text: string; status: 'given' | 'assumed' | 'open'; answer?: string }

export interface SimSetup {
  id: string; name: string
  kind: 'op' | 'tran' | 'ac' | 'dc' | 'noise'
  params: Record<string, string>
  probes: string[]
  extra?: string
}

export interface Reference { id: string; kind: 'paper' | 'repo' | 'datasheet' | 'note'; title: string; url: string; date?: string; note?: string; links: string[] }

export interface Project {
  id: string
  name: string
  description: string
  rev: number
  created: string
  updated: string
  sheets: { id: string; name: string }[]
  requirements: Requirement[]
  components: Record<string, Component>
  nets: Record<string, Net>
  board: Board
  enclosure: Enclosure
  firmware: Firmware
  sims: SimSetup[]
  references: Reference[]
  notes: string
  /** Self-contained copies of every part and footprint in use. */
  parts: Record<string, PartDef>
  footprints: Record<string, Footprint>
}

export type Severity = 'error' | 'warning' | 'unknown' | 'info'

export interface Finding {
  id: string
  rule: string
  severity: Severity
  title: string
  detail: string
  components?: string[]
  nets?: string[]
  at?: Pt & { layer?: Layer }
  fix?: string
}
