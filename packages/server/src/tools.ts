import { z } from 'zod'
import type { Component, Finding, Project } from '../../core/src/types.ts'
import { applyOps, describeOp, findComponent, netByName, nextRef, newProject, uid, type Op } from '../../core/src/ops.ts'
import { powerTree, runErc } from '../../core/src/erc.ts'
import { compose, FEATURE_KINDS, interpretBrief } from '../../core/src/compose.ts'
import { layoutSchematic } from '../../core/src/schematic.ts'
import { firmwareDrift, generateFirmware, mcuPins, syncPins } from '../../core/src/firmware.ts'
import { signalReport, solveWidth, microstrip, reference, widthForCurrent } from '../../core/src/signal.ts'
import { bom } from '../../core/src/fab.ts'
import { bodies, enclosureGeometry } from '../../core/src/bodies.ts'
import { score } from '../../core/src/command.ts'
import type { Pool } from './pool.ts'
import type { PartLibrary } from './library.ts'
import type { Checks, Proposal, Store, User } from './store.ts'
import type { ModelStore } from './models3d.ts'
import type { Research } from './research.ts'
import type { Builder } from './build.ts'
import type { Hardware } from './hardware.ts'

export interface Services { store: Store; lib: PartLibrary; pool: Pool; models: ModelStore; research: Research; builder?: Builder; hardware?: Hardware; changed(project: string, by?: string): void }

/** Edits collect in a working copy. Nothing reaches the project until a person approves the resulting proposal. */
export class Draft {
  ops: Op[] = []; project: Project; readonly base: Project
  constructor(p: Project) { this.base = p; this.project = p }
  apply(ops: Op[]) { this.project = applyOps(this.project, ops); this.ops.push(...ops) }
  reset() { this.ops = []; this.project = this.base }
}
export interface Ctx { s: Services; user: User; draft?: Draft; agent: string; signal?: AbortSignal; propose(title: string, why: string): Promise<Proposal>; open(id: string): void }

export interface Tool { name: string; description: string; input: z.ZodObject; group: 'read' | 'edit' | 'run' | 'research'; run(a: never, c: Ctx): Promise<unknown> }
const tool = <S extends z.ZodRawShape>(name: string, group: Tool['group'], description: string, shape: S, run: (a: z.infer<z.ZodObject<S>>, c: Ctx) => Promise<unknown> | unknown): Tool => ({ name, group, description, input: z.object(shape), run: run as never })
const need = (c: Ctx) => { if (!c.draft) throw new Error('Open a project first with open_project'); return c.draft }
const comp = (p: Project, k: string): Component => { const c = findComponent(p, k); if (!c) throw new Error(`There is no component called ${k}. Components: ${Object.values(p.components).map(x => x.ref).sort().join(', ')}`); return c }
const net = (p: Project, k: string) => { const n = netByName(p, k); if (!n) throw new Error(`There is no net called ${k}. Nets: ${Object.values(p.nets).map(x => x.name).join(', ')}`); return n }
const brief = (f: Finding) => ({ severity: f.severity, title: f.title, detail: f.detail, fix: f.fix })
const pinRef = (p: Project, s: string): [string, string] => { const i = s.lastIndexOf('.'), c = comp(p, s.slice(0, i)), d = p.parts[c.part], k = s.slice(i + 1), q = d.pins.find(x => x.num === k) ?? d.pins.find(x => x.name.toLowerCase() === k.toLowerCase()) ?? d.pins.find(x => x.alt?.some(a => a.toLowerCase() === k.toLowerCase())); if (!q) throw new Error(`${c.ref} has no pin ${k}. Pins: ${d.pins.map(x => `${x.num}=${x.name}`).join(', ')}`); return [c.id, q.num] }

export function summary(p: Project) {
  const ref = (id: string) => p.components[id]?.ref ?? id, erc = runErc(p)
  return {
    name: p.name, revision: p.rev, requirements: p.requirements.map(r => `${r.text}${r.answer ? ': ' + r.answer : ''} (${r.status})`),
    components: Object.values(p.components).map(c => `${c.ref} ${c.value} [${c.part}] ${c.block ?? ''}${c.dnp ? ' not fitted' : ''}`.trim()),
    nets: Object.values(p.nets).map(n => `${n.name}${n.volts !== undefined ? ` ${n.volts} V` : ''}: ${n.pins.map(([c, k]) => `${ref(c)}.${k}`).join(' ')}`),
    board: { size: `${p.board.outline.w} x ${p.board.outline.h} mm`, copper: p.board.stack.filter(l => l.kind === 'copper').length, placed: Object.values(p.components).filter(c => c.board).length, tracks: p.board.tracks.length, vias: p.board.vias.length },
    firmware: { framework: p.firmware.framework, target: p.firmware.target, files: Object.keys(p.firmware.files) }, erc: erc.map(f => `${f.severity}: ${f.title}`),
  }
}
export async function checks(p: Project, s: Services): Promise<Checks> {
  const e = runErc(p), n = (l: Finding[], v: string) => l.filter(f => f.severity === v).length, out: Checks = { erc: { error: n(e, 'error'), warning: n(e, 'warning'), unknown: n(e, 'unknown') } }
  if (Object.values(p.components).some(c => c.board)) { const d = await s.pool.run('drc', p, undefined as never); out.drc = { error: n(d.findings, 'error'), warning: n(d.findings, 'warning'), open: d.connectivity.airwires.length } }
  return out
}

const featureSchema = z.object({ kind: z.enum(FEATURE_KINDS) }).passthrough()

export const TOOLS: Tool[] = [
  tool('list_projects', 'read', 'List the projects this account can open.', {}, (_, c) => c.s.store.list(c.user.id).map(p => ({ id: p.id, name: p.name, revision: p.rev, parts: p.parts, role: p.role }))),
  tool('open_project', 'read', 'Select the project the other tools work on. Discards an unsubmitted draft.', { id: z.string() }, (a, c) => { c.open(a.id); return summary(need(c).project) }),
  tool('get_design', 'read', 'Read the working design: requirements, components, nets with their pins, board state, firmware files and electrical findings.', {}, (_, c) => summary(need(c).project)),
  tool('get_component', 'read', 'Read one component: pins, the net on each pin, sourced ratings and placement.', { ref: z.string().describe('Reference such as U3') }, (a, c) => { const p = need(c).project, x = comp(p, a.ref), d = p.parts[x.part]; return { ref: x.ref, value: x.value, part: d.id, description: d.description, datasheet: d.datasheet, footprint: x.footprint, block: x.block, tolerancePercent: x.tolerance, board: x.board, pins: d.pins.map(q => ({ num: q.num, name: q.name, type: q.type, net: Object.values(p.nets).find(n => n.pins.some(k => k[0] === x.id && k[1] === q.num))?.name })), ratings: d.specs ?? 'No ratings are on file for this part. Do not assume any.', i2c: d.i2c } }),
  tool('search_parts', 'read', 'Search the component library by name, function or keyword. Only parts returned here exist; never invent one.', { query: z.string(), limit: z.number().int().min(1).max(40).default(12) }, (a, c) => c.s.lib.search(a.query, a.limit)),
  tool('get_part', 'read', 'Read a library part before adding it: pins, footprint, datasheet and any sourced ratings.', { id: z.string().describe('Library id such as Sensor_Humidity:SHT4x') }, (a, c) => { const d = c.s.lib.part(a.id); if (!d) throw new Error(`The library has no part ${a.id}`); return { ...d, gfx: undefined, pins: d.pins.map(q => ({ num: q.num, name: q.name, type: q.type, alt: q.alt })) } }),
  tool('search_footprints', 'read', 'Search the footprint library.', { query: z.string() }, (a, c) => c.s.lib.searchFootprints(a.query)),
  tool('run_checks', 'read', 'Run the electrical rules and, when the board is placed, the full layout rules. These checks are deterministic; trust them over your own reading.', {}, async (_, c) => { const p = need(c).project, erc = runErc(p), placed = Object.values(p.components).some(x => x.board); if (!placed) return { electrical: erc.map(brief), layout: 'The board has not been placed yet.' }; const d = await c.s.pool.run('drc', p, undefined as never); return { electrical: erc.map(brief), layout: d.findings.map(brief), connections: `${d.connectivity.routed} of ${d.connectivity.total} routed`, firmware: firmwareDrift(p).findings.map(brief) } }),
  tool('power_budget', 'read', 'Rail by rail: source, load current, regulator limit, headroom and heat. Lists loads with no published figure.', {}, (_, c) => powerTree(need(c).project)),
  tool('signal_report', 'read', 'Length, impedance, delay and critical length of each routed net.', { rise_ns: z.number().positive().default(1) }, (a, c) => signalReport(need(c).project, a.rise_ns).slice(0, 60)),
  tool('trace_width', 'read', 'Solve a trace width for a target impedance or for a current and temperature rise on this board.', { layer: z.string().default('F.Cu'), ohms: z.number().positive().optional(), amps: z.number().positive().optional(), rise_c: z.number().positive().default(10) }, (a, c) => { const r = reference(need(c).project.board.stack, a.layer); if (!r) throw new Error(`${a.layer} is not a copper layer here`); return { ...(a.ohms ? { widthForImpedanceMm: +solveWidth(a.ohms, w => microstrip(w, r.h, r.er, r.t).z0).toFixed(3), model: 'Hammerstad-Jensen microstrip' } : {}), ...(a.amps ? { widthForCurrentMm: +widthForCurrent(a.amps, r.t, a.rise_c, r.outer).toFixed(3), model2: 'IPC-2221' } : {}) } }),
  tool('thermal_map', 'run', 'Estimate board temperature from the known heat sources.', { ambient_c: z.number().default(25) }, async (a, c) => { const t = await c.s.pool.run('thermal', need(c).project, { ambient: a.ambient_c }); return { maxC: +t.max.toFixed(1), hottestAt: t.hot, sources: t.sources.map(s => ({ ref: s.ref, watts: +s.watts.toFixed(3), basis: s.basis })), missing: t.missing, assumptions: t.assumptions } }),
  tool('voltage_drop', 'run', 'Solve the copper voltage drop of one power net from its source to each load.', { net: z.string() }, async (a, c) => { const p = need(c).project; return await c.s.pool.run('ir', p, { net: net(p, a.net).id }) ?? 'That net has no known source or load current.' }),
  tool('simulate', 'run', 'Run ngspice on the schematic. Kinds: op, tran (step, stop), ac (from, to), dc (source, from, to, step). Results name the approximations used.', { kind: z.enum(['op', 'tran', 'ac', 'dc', 'noise']), params: z.record(z.string(), z.string()).default({}), probes: z.array(z.string()).default([]), extra: z.string().optional().describe('Extra SPICE lines such as a source') }, async (a, c) => { const r = await c.s.pool.run('simulate', need(c).project, { setup: { id: 'agent', name: 'agent', kind: a.kind, params: a.params, probes: a.probes, extra: a.extra } }); return { operatingPoint: r.result.op, measurements: r.measurements, approximations: r.approximations, skipped: r.skipped } }),
  tool('firmware_pins', 'read', 'The pins the schematic really wires to the controller, and any code that no longer matches.', {}, (_, c) => { const p = need(c).project; return { pins: mcuPins(p)?.pins ?? [], ...firmwareDrift(p) } }),
  tool('read_file', 'read', 'Read a firmware file.', { path: z.string() }, (a, c) => { const f = need(c).project.firmware.files[a.path]; if (f === undefined) throw new Error('There is no such file'); return f }),
  tool('bill_of_materials', 'read', 'Grouped parts list. It holds no prices or stock, because no supplier is connected.', {}, (_, c) => bom(need(c).project)),
  tool('enclosure_check', 'read', 'Enclosure dimensions, connector openings and any mechanical conflict.', {}, (_, c) => { const p = need(c).project, h = c.s.models.heights(Object.keys(p.footprints)); return { ...enclosureGeometry(p, h), estimatedHeights: bodies(p, h).filter(b => h[b.footprint] === undefined).map(b => b.ref) } }),
  tool('find_3d_model', 'research', 'Look up the published 3D model for a footprint in this design.', { ref: z.string() }, async (a, c) => { const p = need(c).project, x = comp(p, a.ref), m = await c.s.models.get(p.footprints[x.footprint]); return m ? { heightMm: m.height, provenance: m.provenance } : { missing: true, note: 'The KiCad library has no model for this footprint. The view uses a labelled estimate.' } }),
  tool('serial_tail', 'read', 'Read the latest lines from the connected board. Only works while a person has a port open.', { lines: z.number().int().min(1).max(200).default(40) }, (a, c) => c.s.hardware?.tail(a.lines) ?? 'No serial port is open.'),
  tool('project_history', 'read', 'Recent revisions.', {}, (_, c) => c.s.store.history(need(c).base.id).slice(0, 20)),

  tool('interpret_brief', 'read', 'Turn a plain-language product idea into requirements and a design spec, and list what the block library cannot do.', { text: z.string() }, a => interpretBrief(a.text)),
  tool('compose_design', 'edit', 'Build a complete verified schematic from a spec: controller, power, sensors, protection and connectors. Replaces the design, so use it to start a board, not to edit one.', { name: z.string(), mcu: z.enum(['esp32s3', 'esp32c3', 'atmega328p', 'rp2040']), power: z.enum(['usb', 'usb_lipo']), features: z.array(featureSchema), layers: z.union([z.literal(2), z.literal(4)]).optional() }, (a, c) => { const d = need(c), r = compose(a as never, c.s.lib); d.apply(replaceOps(d.project, r.project)); return { decisions: r.decisions, pinmap: r.pinmap, design: summary(d.project) } }),
  tool('add_component', 'edit', 'Add a library part to the schematic. Connect its pins afterwards.', { part: z.string(), value: z.string().optional(), footprint: z.string().optional(), block: z.string().optional().describe('Functional group such as Power') }, (a, c) => { const d = need(c), part = c.s.lib.part(a.part); if (!part) throw new Error(`The library has no part ${a.part}. Use search_parts.`); const fp = a.footprint ?? part.footprint, f = fp ? c.s.lib.footprint(fp) : undefined; if (a.footprint && !f) throw new Error(`The library has no footprint ${a.footprint}`); const id = uid('c'), ref = nextRef(d.project, part.prefix); const xs = Object.values(d.project.components).map(x => x.y); d.apply([{ op: 'add_component', part, footprint: f, component: { id, ref, part: part.id, value: a.value ?? part.name, footprint: f ? fp : '', x: 25.4, y: xs.length ? Math.ceil((Math.max(...xs) + 40) / 1.27) * 1.27 : 25.4, rot: 0, sheet: 'main', block: a.block } }]); return { ref, pins: part.pins.map(q => `${q.num}=${q.name}`), footprint: f ? fp : 'None. Choose one with set_component before layout.' } }),
  tool('remove_component', 'edit', 'Remove a component and its connections.', { ref: z.string() }, (a, c) => { const d = need(c); d.apply([{ op: 'remove_component', id: comp(d.project, a.ref).id }]); return 'Removed' }),
  tool('set_component', 'edit', 'Change a value, footprint, tolerance, note or fitted state.', { ref: z.string(), value: z.string().optional(), footprint: z.string().optional(), tolerance: z.number().optional(), dnp: z.boolean().optional(), note: z.string().optional() }, (a, c) => { const d = need(c), { ref, footprint, ...patch } = a, f = footprint ? c.s.lib.footprint(footprint) : undefined; if (footprint && !f) throw new Error(`The library has no footprint ${footprint}`); d.apply([{ op: 'update_component', id: comp(d.project, ref).id, patch: { ...patch, ...(footprint ? { footprint } : {}) }, footprint: f }]); return 'Changed' }),
  tool('connect', 'edit', 'Join pins to a net. Write each pin as REF.PIN, by number or name.', { net: z.string(), pins: z.array(z.string()).min(1), volts: z.number().optional(), net_class: z.string().optional() }, (a, c) => { const d = need(c); d.apply([{ op: 'connect', net: a.net, pins: a.pins.map(s => pinRef(d.project, s)), volts: a.volts, cls: a.net_class }]); return `${a.net} now joins ${net(d.project, a.net).pins.map(([x, k]) => `${d.project.components[x].ref}.${k}`).join(', ')}` }),
  tool('disconnect', 'edit', 'Take pins off their nets.', { pins: z.array(z.string()).min(1) }, (a, c) => { const d = need(c); d.apply([{ op: 'disconnect', pins: a.pins.map(s => pinRef(d.project, s)) }]); return 'Disconnected' }),
  tool('tidy_schematic', 'edit', 'Lay the schematic out again by functional block.', {}, (_, c) => { const d = need(c); d.apply(layoutSchematic(d.project)); return 'Done' }),
  tool('auto_layout', 'edit', 'Place every part and route the whole board, trying several placements and keeping the best.', { keep_outline: z.boolean().default(false) }, async (a, c) => { const d = need(c), r = await c.s.pool.run('layout', d.project, { keepOutline: a.keep_outline }); d.apply(r.ops); return { openConnections: r.open, copperMm: Math.round(r.len), size: d.project.board.outline } }),
  tool('optimize_layout', 'edit', 'Build several complete layouts, measure them, and keep the best one for a goal: small (board area), short (copper length), vias (fewest) or cool (lowest hot spot). Keeps the current layout when nothing beats it.', { goal: z.enum(['small', 'short', 'vias', 'cool']), tries: z.number().int().min(2).max(12).default(6) }, async (a, c) => { const d = need(c), now = Object.values(d.project.components).some(x => x.board) ? await c.s.pool.run('measure', d.project, undefined as never) : undefined, all = (await Promise.all(Array.from({ length: a.tries }, (_, n) => c.s.pool.run('variant', d.project, { goal: a.goal, n }).catch(() => undefined)))).filter(v => !!v).sort((x, y) => score(x.measure, a.goal) - score(y.measure, a.goal)), best = all[0]; if (!best) throw new Error('No layout finished in time'); const better = !now || score(best.measure, a.goal) < score(now, a.goal); if (better) d.apply(best.ops); return { applied: better, before: now, after: better ? best.measure : now, tried: all.map(v => v.measure) } }),
  tool('auto_route', 'edit', 'Route the open connections and keep the placement.', { nets: z.array(z.string()).optional() }, async (a, c) => { const d = need(c), r = await c.s.pool.run('route', d.project, { nets: a.nets?.map(n => net(d.project, n).id) }); d.apply(r.ops); return { routed: r.routed, failed: r.failed.map(f => ({ ...f, net: d.project.nets[f.net]?.name ?? f.net })) } }),
  tool('move_component', 'edit', 'Place one part on the board, in millimetres.', { ref: z.string(), x: z.number(), y: z.number(), rotation: z.number().default(0), side: z.enum(['F', 'B']).default('F') }, (a, c) => { const d = need(c); d.apply([{ op: 'place', placements: [{ id: comp(d.project, a.ref).id, x: a.x, y: a.y, rot: a.rotation, side: a.side }] }]); return 'Moved. Tracks on its nets may need auto_route.' }),
  tool('set_board_size', 'edit', 'Change the board outline.', { width: z.number().min(5).max(500), height: z.number().min(5).max(500), corner_radius: z.number().min(0).default(3) }, (a, c) => { const d = need(c), o = d.project.board.outline; d.apply([{ op: 'set_board', patch: { outline: { ...o, w: a.width, h: a.height, r: a.corner_radius } } }]); return d.project.board.outline }),
  tool('generate_firmware', 'edit', 'Write starting firmware for exactly the parts on the board, with pins taken from the schematic.', {}, (_, c) => { const d = need(c), o = generateFirmware(d.project); if (!o.length) throw new Error('There is no supported microcontroller in this design'); d.apply(o); return Object.keys(d.project.firmware.files) }),
  tool('sync_pins', 'edit', 'Rewrite pins.h from the schematic without touching other code.', {}, (_, c) => { const d = need(c); d.apply(syncPins(d.project)); return d.project.firmware.files['src/pins.h'] }),
  tool('write_file', 'edit', 'Write a whole firmware file.', { path: z.string().regex(/^(?!.*\.\.)[\w][\w./-]*$/), content: z.string() }, (a, c) => { need(c).apply([{ op: 'set_file', path: a.path, content: a.content }]); return 'Written' }),
  tool('build_firmware', 'run', 'Compile the working firmware and return the compiler diagnostics.', {}, async (_, c) => { if (!c.s.builder) return 'There is no compiler on a phone. Say that the code has not been compiled.'; const r = await c.s.builder.build(need(c).project, () => {}); return { ok: r.ok, diagnostics: r.diagnostics.slice(0, 30), flash: r.flash, ram: r.ram, tail: r.ok ? undefined : r.log.slice(-1500) } }),
  tool('set_enclosure', 'edit', 'Change the enclosure parameters, in millimetres.', { wall: z.number().min(0.8).max(8).optional(), clearance: z.number().min(0).max(20).optional(), floorGap: z.number().min(0).max(40).optional(), headroom: z.number().min(0).max(60).optional(), radius: z.number().min(0).max(30).optional(), split: z.number().min(0.1).max(0.9).optional(), vents: z.boolean().optional() }, (a, c) => { const d = need(c); d.apply([{ op: 'set_enclosure', patch: a }]); return d.project.enclosure }),
  tool('set_requirements', 'edit', 'Record the requirements, marking each as given by the user, assumed by you, or open.', { requirements: z.array(z.object({ text: z.string(), status: z.enum(['given', 'assumed', 'open']), answer: z.string().optional() })) }, (a, c) => { need(c).apply([{ op: 'set_requirements', requirements: a.requirements.map(r => ({ id: uid('r'), ...r })) }]); return 'Recorded' }),
  tool('add_reference', 'edit', 'Link a paper, repository or note to components, so the reason for a choice stays with it.', { kind: z.enum(['paper', 'repo', 'datasheet', 'note']), title: z.string(), url: z.string(), note: z.string().optional(), components: z.array(z.string()).default([]) }, (a, c) => { const d = need(c); if (a.url && !/^https?:\/\//.test(a.url)) throw new Error('Use a web address'); d.apply([{ op: 'add_reference', reference: { id: uid('l'), kind: a.kind, title: a.title, url: a.url, note: a.note, links: a.components.map(k => comp(d.project, k).id) } }]); return 'Linked' }),
  tool('set_notes', 'edit', 'Replace the project notes. Markdown is fine.', { notes: z.string() }, (a, c) => { need(c).apply([{ op: 'set_meta', patch: { notes: a.notes } }]); return 'Saved' }),
  tool('draft_status', 'read', 'List the edits waiting in this draft.', {}, (_, c) => { const d = need(c); let p = d.base; return d.ops.map(o => { const s = describeOp(p, o); p = applyOps(p, [o]); return s }) }),
  tool('discard_draft', 'edit', 'Throw away the unsubmitted edits.', {}, (_, c) => { need(c).reset(); return 'Discarded' }),
  tool('submit_changes', 'edit', 'Send the draft to the user for review. They see each step, your reason and the checks before and after, and then approve or reject it.', { title: z.string().max(120), why: z.string() }, async (a, c) => { const r = await c.propose(a.title, a.why); return { proposal: r.id, status: 'Waiting for the user to review it', before: r.before, after: r.after } }),

  tool('research', 'research', 'Investigate a question across paper indexes and code hosts, and save a cited report. Findings come from public abstracts.', { question: z.string() }, async (a, c) => { const r = await c.s.research.investigate(uid('r'), c.user.id, a.question, c.draft?.base.id, () => {}); return { report: r.id, sources: r.sources.slice(0, 12).map(s => ({ title: s.title, year: s.year, url: s.url, relevance: s.relevance, abstract: s.abstract.slice(0, 700) })), numbers: r.comparison, disagreements: r.disagreements, gaps: r.gaps } }),
  tool('search_literature', 'research', 'One quick search across paper and code indexes.', { query: z.string(), sources: z.array(z.enum(['arxiv', 'openalex', 'crossref', 'semanticscholar', 'pubmed', 'github'])).optional() }, async (a, c) => { const r = await c.s.research.search(a.query, { sources: a.sources, limit: 10 }); return { log: r.log, sources: r.sources.slice(0, 12).map(s => ({ title: s.title, year: s.year, venue: s.venue, url: s.url, citations: s.citations, abstract: s.abstract.slice(0, 500) })) } }),
  tool('knowledge_graph', 'research', 'Search what earlier research already linked together.', { query: z.string().default('') }, (a, c) => c.s.store.graph(a.query, 60)),
]
export const toolByName = new Map(TOOLS.map(t => [t.name, t]))
export const jsonSchema = (t: Tool) => { const { $schema: _, ...s } = z.toJSONSchema(t.input, { io: 'input' }) as Record<string, unknown>; void _; return s as { type: 'object'; properties: Record<string, unknown>; required?: string[] } }
export async function callTool(name: string, input: unknown, c: Ctx): Promise<string> {
  const t = toolByName.get(name); if (!t) throw new Error(`There is no tool called ${name}`)
  const a = t.input.safeParse(input ?? {}); if (!a.success) throw new Error('Invalid input: ' + a.error.issues.map(i => `${i.path.join('.') || 'input'} ${i.message}`).join('; '))
  const r = await t.run(a.data as never, c), s = typeof r === 'string' ? r : JSON.stringify(r); return s.length > 60000 ? s.slice(0, 60000) + ' [cut: ask for something narrower]' : s
}

/** Ops that turn one design into another while keeping the project's identity and history. */
export function replaceOps(from: Project, to: Project): Op[] {
  const t = newProject(''), ops: Op[] = Object.keys(from.components).map(id => ({ op: 'remove_component' as const, id }))
  if (from.board.tracks.length || from.board.vias.length || from.board.zones.length) ops.unshift({ op: 'remove_copper', what: 'all' })
  ops.push({ op: 'set_meta', patch: { description: to.description || from.description, notes: to.notes || from.notes } }, { op: 'set_requirements', requirements: to.requirements })
  const { tracks: _1, vias: _2, zones: _3, ...board } = to.board; void _1; void _2; void _3; void t; ops.push({ op: 'set_board', patch: board })
  for (const s of to.sheets) if (!from.sheets.some(x => x.id === s.id)) ops.push({ op: 'add_sheet', id: s.id, name: s.name })
  for (const c of Object.values(to.components)) ops.push({ op: 'add_component', component: c, part: to.parts[c.part], footprint: to.footprints[c.footprint] })
  for (const n of Object.values(to.nets)) ops.push({ op: 'connect', net: n.name, pins: n.pins, cls: n.cls, volts: n.volts, id: n.id })
  if (to.board.tracks.length || to.board.vias.length || to.board.zones.length) ops.push({ op: 'add_copper', tracks: to.board.tracks, vias: to.board.vias, zones: to.board.zones })
  for (const [path, content] of Object.entries(to.firmware.files)) ops.push({ op: 'set_file', path, content }); for (const s of to.sims) ops.push({ op: 'put_sim', sim: s })
  return ops
}
export async function propose(s: Services, d: Draft, author: string, agent: string, title: string, rationale: string): Promise<Proposal> {
  if (!d.ops.length) throw new Error('There is nothing to submit yet')
  const [before, after] = await Promise.all([checks(d.base, s), checks(d.project, s)]), r = s.store.propose({ project: d.base.id, baseRev: d.base.rev, author, agent, title, rationale, ops: d.ops, before, after }); s.changed(d.base.id); d.ops = []; return r
}
