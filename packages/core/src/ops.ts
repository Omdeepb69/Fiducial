import type { Board, Component, Enclosure, Firmware, Footprint, Net, PartDef, PinRef, Project, Reference, Requirement, SimSetup, Track, Via, Zone } from './types.ts'

/** Every edit from every client is a list of these. An agent proposal is the same list, held for review. */
export type Op =
  | { op: 'add_component'; component: Component; part?: PartDef; footprint?: Footprint }
  | { op: 'remove_component'; id: string }
  | { op: 'update_component'; id: string; patch: Partial<Omit<Component, 'id'>>; part?: PartDef; footprint?: Footprint }
  | { op: 'connect'; net: string; pins: PinRef[]; cls?: string; volts?: number; /** Id for a net this creates, so copper drawn on it still fits. */ id?: string }
  | { op: 'disconnect'; pins: PinRef[] }
  | { op: 'update_net'; id: string; patch: Partial<Pick<Net, 'name' | 'cls' | 'volts'>> }
  | { op: 'set_meta'; patch: Partial<Pick<Project, 'name' | 'description' | 'notes'>> }
  | { op: 'set_requirements'; requirements: Requirement[] }
  | { op: 'add_sheet'; id: string; name: string }
  | { op: 'set_board'; patch: Partial<Omit<Board, 'tracks' | 'vias' | 'zones'>> }
  | { op: 'place'; placements: { id: string; x: number; y: number; rot: number; side?: 'F' | 'B' }[] }
  | { op: 'add_copper'; tracks?: Track[]; vias?: Via[]; zones?: Zone[] }
  | { op: 'remove_copper'; ids?: string[]; nets?: string[]; what?: 'tracks' | 'zones' | 'all' }
  | { op: 'set_file'; path: string; content: string | null }
  | { op: 'set_firmware'; patch: Partial<Omit<Firmware, 'files'>> }
  | { op: 'set_enclosure'; patch: Partial<Enclosure> }
  | { op: 'put_sim'; sim: SimSetup }
  | { op: 'remove_sim'; id: string }
  | { op: 'add_reference'; reference: Reference }
  | { op: 'remove_reference'; id: string }

export class OpError extends Error {}

export const uid = (p: string) => `${p}_${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`

export function defaultBoard(): Board {
  return {
    outline: { x: 0, y: 0, w: 60, h: 40, r: 2 },
    stack: [
      { name: 'F.Cu', kind: 'copper', thickness: 0.035, role: 'signal' },
      { name: 'core', kind: 'dielectric', thickness: 1.51, er: 4.5 },
      { name: 'B.Cu', kind: 'copper', thickness: 0.035, role: 'plane' },
    ],
    classes: [
      { name: 'Default', track: 0.2, clearance: 0.15, viaDia: 0.6, viaDrill: 0.3 },
      { name: 'Power', track: 0.5, clearance: 0.15, viaDia: 0.8, viaDrill: 0.4 },
      { name: 'USB', track: 0.25, clearance: 0.15, viaDia: 0.6, viaDrill: 0.3, impedance: 90, diffGap: 0.15 },
    ],
    rules: { clearance: 0.127, trackMin: 0.127, viaDiaMin: 0.45, drillMin: 0.2, annularMin: 0.1, edgeClearance: 0.3, holeToHole: 0.25, maskExpansion: 0.05 },
    tracks: [], vias: [], zones: [], holes: [], diffPairs: [],
  }
}

export const STACK_4L: Board['stack'] = [
  { name: 'F.Cu', kind: 'copper', thickness: 0.035, role: 'signal' },
  { name: 'prepreg1', kind: 'dielectric', thickness: 0.21, er: 4.4 },
  { name: 'In1.Cu', kind: 'copper', thickness: 0.0152, role: 'plane' },
  { name: 'core', kind: 'dielectric', thickness: 1.065, er: 4.6 },
  { name: 'In2.Cu', kind: 'copper', thickness: 0.0152, role: 'plane' },
  { name: 'prepreg2', kind: 'dielectric', thickness: 0.21, er: 4.4 },
  { name: 'B.Cu', kind: 'copper', thickness: 0.035, role: 'signal' },
]

export function newProject(name: string, description = ''): Project {
  const now = new Date().toISOString()
  return {
    id: uid('p'), name, description, rev: 0, created: now, updated: now,
    sheets: [{ id: 'main', name: 'Main' }], requirements: [], components: {}, nets: {}, board: defaultBoard(),
    enclosure: { enabled: false, wall: 2, clearance: 0.5, floorGap: 3, headroom: 1.5, radius: 3, split: 0.5, vents: true, color: '#3f5a52' },
    firmware: { framework: 'arduino', target: '', files: {}, syncedPins: {} },
    sims: [], references: [], notes: '', parts: {}, footprints: {},
  }
}

export const copperLayers = (b: Board) => b.stack.filter(l => l.kind === 'copper').map(l => l.name)
export const netOfPin = (p: Project, c: string, pin: string) => Object.values(p.nets).find(n => n.pins.some(q => q[0] === c && q[1] === pin))
export const netByName = (p: Project, name: string) => p.nets[name] ?? Object.values(p.nets).find(n => n.name === name)
export const pinIndex = (p: Project) => { const m = new Map<string, Net>(); for (const n of Object.values(p.nets)) for (const q of n.pins) m.set(q[0] + '\u0000' + q[1], n); return m }

export function nextRef(p: Project, prefix: string): string {
  const used = new Set(Object.values(p.components).map(c => c.ref))
  let i = 1
  while (used.has(prefix + i)) i++
  return prefix + i
}

export function findComponent(p: Project, key: string): Component | undefined {
  return p.components[key] ?? Object.values(p.components).find(c => c.ref.toLowerCase() === key.toLowerCase())
}

/** Pure: returns a new project and never mutates the input. Throws OpError when an op does not apply. */
export function applyOps(project: Project, ops: Op[]): Project {
  const p: Project = structuredClone(project)
  for (const [i, o] of ops.entries()) {
    try { applyOne(p, o) } catch (e) { if (e instanceof OpError) throw new OpError(`Step ${i + 1} (${o.op}): ${e.message}`); throw e }
  }
  prune(p)
  p.updated = new Date().toISOString()
  return p
}

function need(p: Project, id: string): Component { const c = findComponent(p, id); if (!c) throw new OpError(`there is no component "${id}"`); return c }

function detach(p: Project, pins: PinRef[]) {
  const s = new Set(pins.map(q => q.join('\u0000')))
  for (const n of Object.values(p.nets)) n.pins = n.pins.filter(q => !s.has(q.join('\u0000')))
}

/** An empty value in a patch clears the field. It arrives as null, because JSON has no undefined. */
function merge(to: object, patch: object) { for (const [k, v] of Object.entries(patch)) if (v === null || v === undefined) delete (to as Record<string, unknown>)[k]; else (to as Record<string, unknown>)[k] = v }

function applyOne(p: Project, o: Op) {
  switch (o.op) {
    case 'add_component': {
      const c = o.component
      if (p.components[c.id]) throw new OpError(`component id ${c.id} already exists`)
      if (o.part) p.parts[o.part.id] = o.part
      if (o.footprint) p.footprints[o.footprint.id] = o.footprint
      if (!p.parts[c.part]) throw new OpError(`part "${c.part}" is not in the project library`)
      const taken = Object.values(p.components).some(d => d.ref === c.ref)
      p.components[c.id] = { ...c, ref: taken || !c.ref ? nextRef(p, (c.ref || p.parts[c.part].prefix).replace(/\d+$/, '')) : c.ref }
      return
    }
    case 'remove_component': {
      const c = need(p, o.id)
      delete p.components[c.id]
      for (const n of Object.values(p.nets)) n.pins = n.pins.filter(q => q[0] !== c.id)
      return
    }
    case 'update_component': {
      const c = need(p, o.id)
      if (o.part) p.parts[o.part.id] = o.part
      if (o.footprint) p.footprints[o.footprint.id] = o.footprint
      if (o.patch.ref && Object.values(p.components).some(d => d.id !== c.id && d.ref === o.patch.ref)) throw new OpError(`reference ${o.patch.ref} is already in use`)
      if (o.patch.part && !p.parts[o.patch.part]) throw new OpError(`part "${o.patch.part}" is not in the project library`)
      merge(c, o.patch)
      return
    }
    case 'connect': {
      const pins = o.pins.map(([k, pin]): PinRef => {
        const c = need(p, k), part = p.parts[c.part]
        const m = part.pins.find(q => q.num === pin) ?? uniqueByName(part, pin)
        if (!m) throw new OpError(`${c.ref} (${part.name}) has no pin "${pin}"`)
        return [c.id, m.num]
      })
      // Pins the library stacks on one spot (hidden duplicates of a supply pin) are always one connection.
      for (const [id, num] of [...pins]) {
        const part = p.parts[p.components[id].part], m = part.pins.find(q => q.num === num)!
        for (const q of part.pins) if (q !== m && q.x === m.x && q.y === m.y && q.name === m.name && !pins.some(r => r[0] === id && r[1] === q.num)) pins.push([id, q.num])
      }
      let n = netByName(p, o.net)
      if (!n) { const id = o.id && /^[\w-]{1,40}$/.test(o.id) && !Object.hasOwn(p.nets, o.id) ? o.id : uid('n'); n = p.nets[id] = { id, name: o.net, cls: o.cls ?? 'Default', pins: [] } }
      detach(p, pins)
      n.pins.push(...pins)
      if (o.cls) n.cls = o.cls
      if (o.volts !== undefined) n.volts = o.volts
      return
    }
    case 'disconnect': detach(p, o.pins.map(([k, pin]): PinRef => [need(p, k).id, pin])); return
    case 'update_net': {
      const n = netByName(p, o.id)
      if (!n) throw new OpError(`there is no net "${o.id}"`)
      if (o.patch.name && o.patch.name !== n.name) {
        const other = Object.values(p.nets).find(m => m.id !== n.id && m.name === o.patch.name)
        if (other) { other.pins.push(...n.pins); for (const t of [...p.board.tracks, ...p.board.vias, ...p.board.zones]) if (t.net === n.id) t.net = other.id; delete p.nets[n.id]; return }
      }
      merge(n, o.patch); return
    }
    case 'set_meta': Object.assign(p, o.patch); return
    case 'set_requirements': p.requirements = o.requirements; return
    case 'add_sheet': if (!p.sheets.some(s => s.id === o.id)) p.sheets.push({ id: o.id, name: o.name }); return
    case 'set_board': {
      p.board = { ...p.board, ...o.patch }
      const L = new Set(copperLayers(p.board))
      p.board.tracks = p.board.tracks.filter(t => L.has(t.layer)); p.board.zones = p.board.zones.filter(t => L.has(t.layer))
      return
    }
    case 'place':
      for (const q of o.placements) { const c = need(p, q.id); c.board = { ...c.board, x: q.x, y: q.y, rot: ((q.rot % 360) + 360) % 360, side: q.side ?? c.board?.side ?? 'F' } }
      return
    case 'add_copper': {
      const L = new Set(copperLayers(p.board))
      for (const t of [...(o.tracks ?? []), ...(o.zones ?? [])]) if (!L.has(t.layer)) throw new OpError(`the board has no copper layer "${t.layer}"`)
      for (const t of [...(o.tracks ?? []), ...(o.vias ?? []), ...(o.zones ?? [])]) if (t.net && !p.nets[t.net]) throw new OpError(`there is no net "${t.net}"`)
      p.board.tracks.push(...(o.tracks ?? [])); p.board.vias.push(...(o.vias ?? [])); p.board.zones.push(...(o.zones ?? []))
      return
    }
    case 'remove_copper': {
      const ids = new Set(o.ids ?? []), nets = new Set(o.nets ?? []), what = o.what ?? 'all'
      const drop = (t: { id: string; net: string }) => (!o.ids && !o.nets) || ids.has(t.id) || nets.has(t.net)
      if (what !== 'zones') { p.board.tracks = p.board.tracks.filter(t => !drop(t)); p.board.vias = p.board.vias.filter(t => !drop(t)) }
      if (what !== 'tracks') p.board.zones = p.board.zones.filter(t => !drop(t))
      return
    }
    case 'set_file':
      if (!/^[\w.-]+(\/[\w.-]+)*$/.test(o.path) || o.path.split('/').some(s => s === '..' || s === '.')) throw new OpError(`"${o.path}" is not a valid firmware path`)
      if (o.content === null) delete p.firmware.files[o.path]; else p.firmware.files[o.path] = o.content
      return
    case 'set_firmware': Object.assign(p.firmware, o.patch); return
    case 'set_enclosure': Object.assign(p.enclosure, o.patch); return
    case 'put_sim': { const i = p.sims.findIndex(s => s.id === o.sim.id); if (i < 0) p.sims.push(o.sim); else p.sims[i] = o.sim; return }
    case 'remove_sim': p.sims = p.sims.filter(s => s.id !== o.id); return
    case 'add_reference': p.references = [...p.references.filter(r => r.id !== o.reference.id), o.reference]; return
    case 'remove_reference': p.references = p.references.filter(r => r.id !== o.id); return
    default: throw new OpError(`unknown operation ${(o as { op: string }).op}`)
  }
}

function uniqueByName(part: PartDef, name: string) { const m = part.pins.filter(q => q.name === name); return m.length === 1 ? m[0] : undefined }

function prune(p: Project) {
  for (const n of Object.values(p.nets)) if (!n.pins.length) { delete p.nets[n.id]; p.board.tracks = p.board.tracks.filter(t => t.net !== n.id); p.board.vias = p.board.vias.filter(t => t.net !== n.id); p.board.zones = p.board.zones.filter(t => t.net !== n.id) }
  const parts = new Set(Object.values(p.components).map(c => c.part)), fps = new Set(Object.values(p.components).map(c => c.footprint))
  for (const k of Object.keys(p.parts)) if (!parts.has(k)) delete p.parts[k]
  for (const k of Object.keys(p.footprints)) if (!fps.has(k)) delete p.footprints[k]
}

/** Plain-language summary of what a set of edits does, for review screens. */
export function describeOp(p: Project, o: Op): string {
  const R = (id: string) => findComponent(p, id)?.ref ?? id
  switch (o.op) {
    case 'add_component': return `Add ${o.component.ref || o.part?.prefix || ''} ${o.component.value}`.trim()
    case 'remove_component': return `Remove ${R(o.id)}`
    case 'update_component': return `Change ${R(o.id)}: ${Object.entries(o.patch).map(([k, v]) => `${k} to ${typeof v === 'object' ? 'a new position' : v}`).join(', ')}`
    case 'connect': return `Connect ${o.pins.map(([c, n]) => `${R(c)}.${n}`).join(', ')} to ${netByName(p, o.net)?.name ?? o.net}`
    case 'disconnect': return `Disconnect ${o.pins.map(([c, n]) => `${R(c)}.${n}`).join(', ')}`
    case 'update_net': return `Change net ${netByName(p, o.id)?.name ?? o.id}: ${Object.entries(o.patch).map(([k, v]) => `${k} to ${v}`).join(', ')}`
    case 'set_meta': return `Update project ${Object.keys(o.patch).join(', ')}`
    case 'set_requirements': return `Record ${o.requirements.length} requirements`
    case 'add_sheet': return `Add sheet ${o.name}`
    case 'set_board': return `Change board ${Object.keys(o.patch).join(', ')}`
    case 'place': return `Place ${o.placements.length} component${o.placements.length === 1 ? '' : 's'}`
    case 'add_copper': return `Add ${o.tracks?.length ?? 0} tracks, ${o.vias?.length ?? 0} vias, ${o.zones?.length ?? 0} pours`
    case 'remove_copper': return `Remove copper${o.nets ? ` on ${o.nets.length} nets` : ''}`
    case 'set_file': return o.content === null ? `Delete ${o.path}` : `Write ${o.path}`
    case 'set_firmware': return `Change firmware ${Object.keys(o.patch).join(', ')}`
    case 'set_enclosure': return `Change enclosure ${Object.keys(o.patch).join(', ')}`
    case 'put_sim': return `Save simulation ${o.sim.name}`
    case 'remove_sim': return 'Remove a simulation'
    case 'add_reference': return `Cite ${o.reference.title}`
    case 'remove_reference': return 'Remove a reference'
  }
}
