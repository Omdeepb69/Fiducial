import { zipSync, strToU8 } from 'fflate'
import type { Project } from '../../core/src/types.ts'
import { newProject, nextRef, uid, type Op, applyOps, OpError } from '../../core/src/ops.ts'
import { compose, interpretBrief } from '../../core/src/compose.ts'
import { runErc, powerTree } from '../../core/src/erc.ts'
import { bom, bomCsv, pickAndPlace, slug } from '../../core/src/fab.ts'
import { boardPrims, bounds, footprintPrims, partScene, schematicPrims, symbolPrims } from '../../core/src/scene.ts'
import { bodies } from '../../core/src/bodies.ts'
import { firmwareDrift, generateFirmware, mcuPins, syncPins } from '../../core/src/firmware.ts'
import { toKicadPcb } from '../../core/src/kicadout.ts'
import { decodeCan, decodeI2c, decodeSpi, decodeUart, parseLogicCsv, parseVcd, type Capture } from '../../core/src/decode.ts'
import { layoutSchematic } from '../../core/src/schematic.ts'
import { COMMANDS, readCommand, score, type Goal } from '../../core/src/command.ts'
import { HttpError, type Scope, type Session } from './store.ts'
import type { Ai, AiEvent } from './ai.ts'
import { checks, Draft, propose, replaceOps, type Services } from './tools.ts'
import { summarize, type Summary } from './summary.ts'

export class File { body: Uint8Array | string; name: string; type: string; constructor(body: Uint8Array | string, name: string, type = 'application/octet-stream') { this.body = body; this.name = name; this.type = type } }
export interface Req { m: RegExpExecArray; q: URLSearchParams; body: Record<string, never>; s: Session; ip: string; remote: boolean; cookie(header: string): void }
export type Handler = (r: Req) => unknown
export type Send = (m: object, to: (c: { s: Session }) => boolean) => void
export interface Job { kind: string; project: string; title: string; started: number; state: 'running' | 'done' | 'failed'; note?: string }

/** Everything the app can do with a design. A computer serves it over HTTP, a phone calls it directly. */
export function createApi(svc: Services, ai: Ai, send: Send) {
  const { store, lib, pool, models, research, changed } = svc, jobs = new Map<string, Job>(), canRead = (project: string) => (c: { s: Session }) => !!store.role(project, c.s.user.id)
  const routes: [string, RegExp, Scope | 'open', Handler][] = [], on = (method: string, path: string, scope: Scope | 'open', h: Handler) => { routes.push([method, new RegExp('^/api' + path.replace(/:(\w+)/g, '([\\w.:~-]+)') + '$'), scope, h]) }
  const P = (r: Req, need: 'read' | 'review' | 'edit' | 'own') => { store.require(r.m[1], r.s.user.id, need); return store.get(r.m[1]) }
  const pub = (p: Project) => p
  const commit = (r: Req, ops: Op[], summary?: string, base?: number) => { const p = store.commit(r.m[1], ops, r.s.user.name, summary, base); changed(p.id, r.s.tokenId); return p }
  const job = async <T>(project: string, kind: string, title: string, run: (progress: (p: { done: number; total: number }) => void) => Promise<T>): Promise<T> => { const id = uid('j'), j = { kind, project, title, started: Date.now(), state: 'running' as 'running' | 'done' | 'failed', note: '' }; jobs.set(id, j); if (jobs.size > 40) jobs.delete(jobs.keys().next().value!); const tell = (x: object = {}) => send({ type: 'job', id, ...j, ...x }, canRead(project)); tell(); try { const v = await run(p => tell({ progress: p })); j.state = 'done'; return v } catch (e) { j.state = 'failed'; j.note = (e as Error).message; throw e } finally { tell() } }

  // A card runs the layout rules, so it is kept until the design changes. The quick form skips them, to have a picture at once.
  const cards = new Map<string, Summary>()
  const card = async (p: Project, quick: boolean) => {
    const known = cards.get(p.id); if (known?.rev === p.rev) return known
    if (quick) return summarize(p)
    const placed = Object.values(p.components).some(c => c.board), d = placed ? await pool.run('drc', p, undefined as never) : undefined
    const made = summarize(p, d && { findings: d.findings, routed: d.connectivity.routed, total: d.connectivity.total })
    if (cards.size > 200) cards.delete(cards.keys().next().value!)
    cards.set(p.id, made); return made
  }

  // Projects
  on('GET', '/projects', 'read', r => store.list(r.s.user.id))
  on('POST', '/projects', 'edit', r => { const b = r.body as { name?: string; brief?: string; example?: boolean }; if (b.brief) { const i = interpretBrief(b.brief, b.name), c = compose(i.spec, lib), p = { ...c.project, name: b.name || i.spec.name, description: b.brief, requirements: i.requirements }; return { project: store.create(p, r.s.user.id, 'Composed from a brief').id, decisions: c.decisions, unsupported: i.unsupported } } return { project: store.create(newProject((b.name ?? '').trim() || 'Untitled board'), r.s.user.id).id, decisions: [], unsupported: [] } })
  on('POST', '/projects/import', 'edit', r => { const p = r.body.project as unknown as Project; if (!p || typeof p !== 'object' || !p.components || !p.nets || !p.board) throw new HttpError(400, 'That file is not a Fiducial project'); return { project: store.create(received(p, uid('p')), r.s.user.id, 'Imported from a file').id } })
  /** What was understood, and the parts that would be used for it, before anything is made. */
  on('POST', '/brief', 'read', r => {
    const i = interpretBrief(String(r.body.text ?? '')), seen = new Set<string>(), p = compose(i.spec, lib).project
    const parts = Object.values(p.components).filter(c => !['R', 'C', 'L'].includes(p.parts[c.part].prefix) && !seen.has(c.part + c.block) && seen.add(c.part + c.block)).map(c => { const f = p.footprints[c.footprint]; return { part: c.part, name: c.value, block: c.block ?? '', scene: f && partScene(f) } })
    return { ...i, parts, total: Object.keys(p.components).length }
  })
  on('GET', '/community', 'read', r => store.community(r.s.user.id, r.q.get('q') ?? ''))
  on('GET', '/projects/:id', 'read', r => { const role = store.require(r.m[1], r.s.user.id, 'read'), p = store.get(r.m[1]); return { project: pub(p), role, card: store.list(r.s.user.id).find(c => c.id === p.id) ?? store.community(r.s.user.id).find(c => c.id === p.id) } })
  on('DELETE', '/projects/:id', 'edit', r => { P(r, 'own'); store.remove(r.m[1]); return {} })
  on('POST', '/projects/:id/ops', 'edit', r => { P(r, 'edit'); const ops = r.body.ops as unknown as Op[]; if (!Array.isArray(ops) || !ops.length || ops.length > 5000) throw new HttpError(400, 'Send a list of edits'); return { project: commit(r, ops, r.body.summary, r.body.baseRev) } })
  on('POST', '/projects/:id/part', 'edit', r => { P(r, 'edit'); const part = lib.part(String(r.body.part)); if (!part) throw new HttpError(404, 'The library has no such part'); return { part, footprint: part.footprint ? lib.footprint(part.footprint) : undefined } })
  /** Puts a library part in the free space under the drawing. For screens too small to aim on. */
  on('POST', '/projects/:id/add', 'edit', r => {
    const p = P(r, 'edit'), part = lib.part(String(r.body.part)); if (!part) throw new HttpError(404, 'The library has no such part')
    const fp = part.footprint ? lib.footprint(part.footprint) : undefined, sheet = p.sheets[0].id, on = Object.values(p.components).filter(c => c.sheet === sheet), snap = (v: number) => Math.round(v / 2.54) * 2.54, y = on.length ? Math.max(...on.map(c => c.y)) + 40 : 0, x = on.length ? Math.min(...on.map(c => c.x)) : 0
    const component = { id: uid('c'), ref: nextRef(p, part.prefix), part: part.id, value: /^Device:/.test(part.id) ? part.prefix : part.name, footprint: fp?.id ?? '', x: snap(x), y: snap(y), rot: 0 as const, sheet }
    return { project: commit(r, [{ op: 'add_component', component, part, footprint: fp }], `Added ${component.ref} ${component.value}`), component: component.id, ref: component.ref }
  })
  on('GET', '/projects/:id/history', 'read', r => { P(r, 'read'); return store.history(r.m[1]) })
  on('GET', '/projects/:id/at/:rev', 'read', r => { P(r, 'read'); return store.at(r.m[1], +r.m[2]) })
  on('POST', '/projects/:id/revert', 'edit', r => { P(r, 'edit'); const p = store.revert(r.m[1], Number(r.body.rev), r.s.user.name); changed(p.id, r.s.tokenId); return { project: p } })
  on('POST', '/projects/:id/publish', 'edit', r => { P(r, 'own'); if (r.body.visibility === 'public' && !r.body.license) throw new HttpError(400, 'Choose a licence, so others know what they may do'); store.publish(r.m[1], r.body.visibility === 'public' ? 'public' : 'private', String(r.body.license ?? '')); changed(r.m[1]); return {} })
  on('POST', '/projects/:id/fork', 'edit', r => { const p = P(r, 'read'); return { project: store.create({ ...p, id: uid('p'), name: `${p.name} copy`, created: new Date().toISOString() }, r.s.user.id, `Copied from ${p.name}`, p.id).id } })
  on('POST', '/projects/:id/star', 'read', r => { P(r, 'read'); store.star(r.m[1], r.s.user.id, !!r.body.on); return {} })
  on('GET', '/projects/:id/people', 'read', r => { P(r, 'read'); return { members: store.members(r.m[1]), comments: store.comments(r.m[1]) } })
  on('POST', '/projects/:id/members', 'edit', r => { P(r, 'own'); const role = r.body.role as string | null; if (role !== null && !['editor', 'reviewer', 'viewer'].includes(role)) throw new HttpError(400, 'That role does not exist'); store.setMember(r.m[1], String(r.body.handle), role as 'editor'); changed(r.m[1]); return store.members(r.m[1]) })
  on('POST', '/projects/:id/comments', 'read', r => { P(r, 'read'); if (!String(r.body.body ?? '').trim()) throw new HttpError(400, 'Write something first'); store.comment(r.m[1], r.s.user.id, String(r.body.target ?? ''), String(r.body.body)); changed(r.m[1]); return store.comments(r.m[1]) })
  on('POST', '/projects/:id/comments/:cid/resolve', 'approve', r => { P(r, 'review'); store.resolve(r.m[2], r.m[1]); changed(r.m[1]); return store.comments(r.m[1]) })

  // Review
  on('GET', '/projects/:id/proposals', 'read', r => { P(r, 'read'); return store.proposals(r.m[1]).map(({ ops, ...q }) => ({ ...q, count: ops.length })) })
  on('GET', '/proposals/:id/preview', 'read', r => { const q = store.proposal(r.m[1]); store.require(q.project, r.s.user.id, 'read'); return applyOps(q.status === 'open' ? store.get(q.project) : store.at(q.project, q.baseRev), q.ops) })
  on('GET', '/proposals/:id/scene/:view', 'read', r => { const q = store.proposal(r.m[1]); store.require(q.project, r.s.user.id, 'read'); const p = applyOps(q.status === 'open' ? store.get(q.project) : store.at(q.project, q.baseRev), q.ops); return r.m[2] === 'board' ? boardPrims(p) : schematicPrims(p) })
  on('POST', '/proposals/:id/decide', 'approve', r => { const q = store.proposal(r.m[1]); store.require(q.project, r.s.user.id, r.body.approve ? 'edit' : 'review'); const d = store.decide(q.id, !!r.body.approve, r.s.user.name); changed(q.project); return { status: d.proposal.status, rev: d.project?.rev } })
  on('GET', '/inbox', 'read', r => store.list(r.s.user.id).filter(p => p.openProposals).flatMap(p => store.proposals(p.id).filter(q => q.status === 'open').map(({ ops, ...q }) => ({ ...q, count: ops.length, projectName: p.name }))))

  // Engineering
  on('GET', '/projects/:id/checks', 'read', async r => { const p = P(r, 'read'), placed = Object.values(p.components).some(c => c.board), d = placed ? await pool.run('drc', p, undefined as never) : undefined; return { rev: p.rev, erc: runErc(p), power: powerTree(p), firmware: firmwareDrift(p), pins: mcuPins(p), drc: d && { findings: d.findings, airwires: d.connectivity.airwires, routed: d.connectivity.routed, total: d.connectivity.total, fills: d.fills, ms: d.ms } } })
  on('GET', '/projects/:id/card', 'read', r => card(P(r, 'read'), r.q.has('quick')))
  on('GET', '/projects/:id/scene/:view', 'read', r => { const p = P(r, 'read'); return { rev: p.rev, ...(r.m[2] === 'board' ? boardPrims(p) : schematicPrims(p, r.q.get('sheet') ?? 'main')) } })
  on('GET', '/projects/:id/summary', 'read', async r => { const p = P(r, 'read'); return { id: p.id, name: p.name, description: p.description, rev: p.rev, role: store.role(p.id, r.s.user.id), requirements: p.requirements, checks: await checks(p, svc), components: Object.values(p.components).map(c => ({ id: c.id, ref: c.ref, value: c.value, part: c.part, block: c.block ?? '', footprint: c.footprint })), findings: runErc(p), sims: p.sims, references: p.references, files: Object.keys(p.firmware.files), size: p.board.outline } })
  on('GET', '/projects/:id/component/:cid', 'read', r => { const p = P(r, 'read'), c = p.components[r.m[2]]; if (!c) throw new HttpError(404, 'That component is not in this revision'); const d = p.parts[c.part]; return { ...c, description: d.description, datasheet: d.datasheet, provenance: d.provenance, specs: d.specs ?? {}, pins: d.pins.filter(q => !q.hidden).map(q => ({ num: q.num, name: q.name, type: q.type, net: Object.values(p.nets).find(n => n.pins.some(k => k[0] === c.id && k[1] === q.num))?.name ?? '' })), findings: runErc(p).filter(f => f.components?.includes(c.id)) } })
  on('GET', '/projects/:id/firmware/:path', 'read', r => ({ content: P(r, 'read').firmware.files[r.m[2].replaceAll('~', '/')] ?? '' }))
  on('POST', '/projects/:id/layout', 'edit', async r => { const p = P(r, 'edit'), mode = String(r.body.mode ?? 'full'); if (mode === 'route') { const v = await job(p.id, 'route', 'Routing', q => pool.run('route', p, {}, q)); return { project: v.ops.length ? commit(r, v.ops, `Routed ${v.routed} connections`, p.rev) : p, failed: v.failed } } const v = await job(p.id, 'layout', 'Placing and routing', q => pool.run('layout', p, { keepOutline: !!r.body.keepOutline, seeds: r.body.seed ? [0, 101, 211, 307, 401, 503].map(k => Number(r.body.seed) + k) : undefined }, q)); return { project: commit(r, v.ops, `Laid out the board${v.open ? `, ${v.open} ${v.open === 1 ? 'connection' : 'connections'} still open` : ''}`, p.rev), failed: v.failed } })
  /** Reads one typed line. `ops` have been applied; everything else is for the client to do. */
  on('POST', '/projects/:id/command', 'read', r => { const p = P(r, 'read'), c = readCommand(p, String(r.body.text ?? ''), (r.body.picked as unknown as string[] | undefined) ?? []); if (!c) return { sentence: true }; if ('error' in c) throw new HttpError(400, c.error); const done = 'act' in c && c.act === 'tidy' ? { ops: layoutSchematic(p), say: 'Tidied the circuit' } : c; if (!('ops' in done)) return c; if (!r.s.scopes.includes('edit')) throw new HttpError(403, 'This device was not given permission to edit'); P(r, 'edit'); return { project: commit(r, done.ops, done.say), say: done.say } })
  on('GET', '/commands', 'read', () => COMMANDS)
  on('GET', '/projects/:id/measure', 'read', async r => pool.run('measure', P(r, 'read'), undefined as never))
  on('POST', '/projects/:id/variant', 'read', async r => { const p = P(r, 'read'), goal = String(r.body.goal) as Goal, n = Math.floor(Number(r.body.n)); if (!['small', 'short', 'vias', 'cool'].includes(goal) || !(n >= 0 && n < 1e6)) throw new HttpError(400, 'Choose what to improve: small, short, vias or cool'); const v = await pool.run('variant', p, { goal, n }); return { ...v, rev: p.rev, score: score(v.measure, goal) } })
  on('POST', '/projects/:id/simulate', 'read', async r => { const p = P(r, 'read'); return job(p.id, 'simulate', 'Simulating', () => pool.run('simulate', p, r.body as never)) })
  on('POST', '/projects/:id/thermal', 'read', async r => { const p = P(r, 'read'); return pool.run('thermal', p, { ambient: Number(r.body.ambient ?? 25), extra: r.body.extra }) })
  on('GET', '/projects/:id/drop/:net', 'read', async r => await pool.run('ir', P(r, 'read'), { net: r.m[2] }) ?? { missing: true })
  on('GET', '/projects/:id/models', 'read', async r => { const p = P(r, 'read'), used = [...new Set(Object.values(p.components).filter(c => c.board).map(c => c.footprint))].map(f => p.footprints[f]).filter(Boolean), got = await Promise.allSettled(used.map(f => models.get(f))); return { models: Object.fromEntries(used.map((f, i) => [f.id, got[i].status === 'fulfilled' ? (got[i] as PromiseFulfilledResult<unknown>).value : null])), missing: used.filter((_, i) => got[i].status === 'fulfilled' && !(got[i] as PromiseFulfilledResult<unknown>).value).map(f => f.id), unreachable: used.filter((_, i) => got[i].status === 'rejected').map(f => f.id), bodies: bodies(p, models.heights(used.map(f => f.id))) } })
  on('GET', '/projects/:id/enclosure', 'read', async r => { const p = P(r, 'read'); return pool.run('enclosure', p, { heights: models.heights(Object.keys(p.footprints)) }) })
  on('GET', '/projects/:id/export/:what', 'read', async r => {
    const p = P(r, 'read'), n = slug(p.name), w = r.m[2], cad = (want: 'step' | 'stl-base' | 'stl-lid') => pool.run('enclosure', p, { heights: models.heights(Object.keys(p.footprints)), want }).then(v => v.file!)
    if (w === 'gerbers') { const g = await pool.run('gerbers', p, undefined as never); return new File(zipSync(Object.fromEntries(Object.entries(g).map(([k, v]) => [k, strToU8(v)]))), `${n}-gerbers-r${p.rev}.zip`, 'application/zip') }
    if (w === 'bom') return new File(bomCsv(p), `${n}-bom-r${p.rev}.csv`, 'text/csv'); if (w === 'positions') return new File(pickAndPlace(p), `${n}-positions-r${p.rev}.csv`, 'text/csv')
    if (w === 'kicad') return new File(toKicadPcb(p), `${n}.kicad_pcb`); if (w === 'project') return new File(JSON.stringify(p), `${n}.fiducial.json`, 'application/json')
    if (w === 'step') return new File(await cad('step'), `${n}.step`); if (w === 'stl-base' || w === 'stl-lid') return new File(await cad(w), `${n}-${w.slice(4)}.stl`)
    if (w === 'firmware') return new File(zipSync(Object.fromEntries(Object.entries(p.firmware.files).map(([k, v]) => [k, strToU8(v)]))), `${n}-firmware-r${p.rev}.zip`, 'application/zip'); throw new HttpError(404, 'There is no such export')
  })
  on('GET', '/projects/:id/bom', 'read', r => bom(P(r, 'read')))
  on('POST', '/projects/:id/firmware/generate', 'edit', r => { const p = P(r, 'edit'), ops = generateFirmware(p); if (!ops.length) throw new HttpError(400, 'Add a supported microcontroller first: ESP32-S3, ESP32-C3, RP2040 or ATmega328P'); return { project: commit(r, ops, 'Generated firmware from the schematic') } })
  on('POST', '/projects/:id/firmware/pins', 'edit', r => { const ops = syncPins(P(r, 'edit')); if (!ops.length) throw new HttpError(400, 'This board has no supported microcontroller'); return { project: commit(r, ops, 'Updated pins.h from the schematic') } })
  on('POST', '/decode', 'read', r => { const b = r.body as unknown as { text?: string; format?: string; rate?: number; capture?: Capture; protocol: string; map: Record<string, string>; baud?: number; project?: string; mode?: 0 }, c = b.capture ?? (b.format === 'vcd' ? parseVcd(b.text ?? '') : parseLogicCsv(b.text ?? '', b.rate)); if (!c.channels.length) throw new HttpError(400, 'No signals were found in that file'); if (!b.protocol) return { capture: c }; const ch = (k: string) => c.channels.find(x => x.name === b.map[k]), must = (k: string) => { const v = ch(k); if (!v) throw new HttpError(400, `Choose the ${k} channel`); return v }, names: Record<number, string> = {}; if (b.project && store.role(b.project, r.s.user.id)) { const p = store.get(b.project); for (const x of Object.values(p.components)) for (const a of p.parts[x.part].i2c?.addresses ?? []) names[a] = `${x.ref} ${x.value}` } if (b.protocol === 'uart') { const u = decodeUart(must('data'), { baud: b.baud, end: c.end }); return { capture: c, frames: u.frames, baud: u.baud } } if (b.protocol === 'i2c') return { capture: c, frames: decodeI2c(must('sda'), must('scl'), names) }; if (b.protocol === 'spi') return { capture: c, frames: decodeSpi(must('sck'), ch('mosi'), ch('miso'), ch('cs'), b.mode) }; return { capture: c, frames: decodeCan(must('data'), b.baud ?? 500000, c.end) } })

  // Library
  on('GET', '/parts', 'read', r => lib.search(r.q.get('q') ?? '', Math.min(100, +(r.q.get('limit') ?? 40)), r.q.get('lib') ?? undefined))
  on('GET', '/library', 'read', () => ({ ...lib.meta(), libraries: lib.libraries() }))
  /** Pictures for a strip of feeder tape, for as many parts as fit on a screen. */
  on('GET', '/tape', 'read', r => r.q.getAll('id').slice(0, 60).map(id => { const d = lib.part(id), f = d?.footprint ? lib.footprint(d.footprint) : undefined, s = d && symbolPrims(d, { x: 0, y: 0, rot: 0 }); return { id, name: d?.name ?? id, scene: f && partScene(f), symbol: s && { box: bounds(s, 1), prims: s, hits: [] } } }))
  on('GET', '/part/scene', 'read', r => { const d = lib.part(r.q.get('id') ?? ''); if (!d) throw new HttpError(404, 'The library has no such part'); const f = d.footprint ? lib.footprint(d.footprint) : undefined, a = symbolPrims(d, { x: 0, y: 0, rot: 0 }), b = f ? footprintPrims(f) : []; return { symbol: { box: bounds(a, 2), prims: a, hits: [] }, footprint: f && { box: bounds(b, 1), prims: b, hits: [] } } })
  on('GET', '/part', 'read', r => { const p = lib.part(r.q.get('id') ?? ''); if (!p) throw new HttpError(404, 'The library has no such part'); return { part: p, footprint: p.footprint ? lib.footprint(p.footprint) : undefined } })
  on('GET', '/footprints', 'read', r => lib.searchFootprints(r.q.get('q') ?? ''))
  on('GET', '/footprint', 'read', r => lib.footprint(r.q.get('id') ?? '') ?? (() => { throw new HttpError(404, 'The library has no such footprint') })())
  on('GET', '/model', 'read', async r => { const f = lib.footprint(r.q.get('id') ?? ''); if (!f) throw new HttpError(404, 'The library has no such footprint'); return await models.get(f) ?? { missing: true } })

  // Research
  on('GET', '/research', 'read', r => ({ reports: store.reports(r.s.user.id), monitors: store.monitors(r.s.user.id).map(({ seen, ...m }) => ({ ...m, known: seen.length })), alerts: store.alerts(r.s.user.id) }))
  on('POST', '/research', 'edit', r => { const q = String(r.body.question ?? '').trim(); if (q.length < 8) throw new HttpError(400, 'Ask a fuller question'); const id = uid('r'), u = r.s.user.id; void research.investigate(id, u, q, r.body.project, rep => send({ type: 'research', id, status: rep.status, sources: rep.sources.length, searched: rep.log.length }, c => c.s.user.id === u)).catch(e => send({ type: 'research', id, status: 'failed', message: (e as Error).message }, c => c.s.user.id === u)); return { id } })
  on('GET', '/research/:id', 'read', r => store.report(r.m[1], r.s.user.id))
  on('GET', '/graph', 'read', r => store.graph(r.q.get('q') ?? ''))
  on('POST', '/monitors', 'edit', async r => { const q = String(r.body.query ?? '').trim(); if (!q) throw new HttpError(400, 'Say what to watch for'); const id = store.addMonitor(r.s.user.id, r.body.kind === ('repos' as never) ? 'repos' : 'papers', q, Number(r.body.every ?? 24)); let note = ''; try { await research.runMonitor(store.monitors(r.s.user.id).find(m => m.id === id)!) } catch (e) { note = (e as Error).message } return { id, note } })
  on('DELETE', '/monitors/:id', 'edit', r => { store.dropMonitor(r.s.user.id, r.m[1]); return {} })
  on('POST', '/alerts/read', 'read', r => { store.readAlerts(r.s.user.id); return {} })

  // AI
  on('GET', '/ai', 'read', r => ({ ...ai.publicSettings(r.s.user.id), usage: store.usage(r.s.user.id) }))
  on('PUT', '/ai', 'admin', r => { ai.save(r.s.user.id, r.body as never); return ai.publicSettings(r.s.user.id) })
  on('POST', '/ai/check', 'admin', r => ai.check(r.body as never))
  on('GET', '/ai/models/:id', 'admin', r => ai.models(r.s.user.id, r.m[1]))
  on('GET', '/projects/:id/chat', 'read', r => { P(r, 'read'); return store.chat(r.m[1]) })
  on('POST', '/projects/:id/agent', 'read', r => { const role = store.require(r.m[1], r.s.user.id, 'read'), id = uid('x'), text = String(r.body.text ?? '').trim(); if (!text) throw new HttpError(400, 'Say what you need'); const canEdit = r.s.scopes.includes('edit') && (role === 'owner' || role === 'editor'), project = r.m[1], to = (e: AiEvent) => send(e, c => c.s.user.id === r.s.user.id); void job(project, 'agent', text.slice(0, 80), () => ai.run({ id, user: r.s.user, project, agent: r.body.agent, workflow: r.body.workflow, text, context: r.body.context, canEdit }, to)).catch(() => {}); return { run: id } })
  on('POST', '/agent/:id/stop', 'read', r => { ai.stop(r.m[1]); return {} })
  on('POST', '/projects/:id/recompose', 'edit', async r => { const p = P(r, 'edit'), i = interpretBrief(String(r.body.brief ?? '')), c = compose(i.spec, lib), d = new Draft(p); d.apply(replaceOps(p, { ...c.project, requirements: i.requirements, description: String(r.body.brief) })); const q = await propose(svc, d, r.s.user.name, 'Block composer', `Rebuild as ${i.spec.name}`, c.decisions.map(x => `${x.block}: ${x.choice}. ${x.why}`).join('\n')); return { proposal: q.id, unsupported: i.unsupported } })
  on('POST', '/identify', 'read', async r => { const b = r.body as unknown as { image?: { type: 'image/jpeg'; data: string }; marking?: string }; let read = ''; if (b.image) { if (!/^image\/(jpeg|png|webp)$/.test(b.image.type) || b.image.data.length > 8e6) throw new HttpError(400, 'Send a JPEG, PNG or WebP photo under 6 MB'); read = await ai.readMarkings(r.s.user, b.image) } const words = b.marking ? [b.marking] : [...new Set(read.split('\n').map(l => l.split(/\s[-–—]\s/)[0].replace(/^[\s*\d.)-]*(?=[A-Za-z0-9]{3})/, '').replace(/\?/g, '').trim()).filter(w => /[A-Za-z]/.test(w) && /\d/.test(w)))].slice(0, 8); return { source: b.image ? 'photo' : 'typed', note: b.image ? 'These are readings from a photo. They are guesses to check, not measurements. A photo cannot show that a circuit is correct.' : 'Matched by name against the component library.', read, matches: words.map(w => ({ marking: w, parts: lib.search(w, 5) })) } })
  on('GET', '/jobs', 'read', r => [...jobs].filter(([, j]) => store.role(j.project, r.s.user.id)).map(([id, j]) => ({ id, ...j })).reverse())

  // Sync: a phone and a computer hold the same project, each with its own revision numbers
  on('GET', '/sync', 'read', r => store.list(r.s.user.id).filter(p => p.role === 'owner').map(p => ({ id: p.id, name: p.name, rev: p.rev, updated: p.updated })))
  on('PUT', '/sync/:id', 'edit', r => {
    const id = r.m[1], b = r.body as unknown as { project?: Project; base?: number; from?: string }, from = String(b.from ?? 'another device').slice(0, 80); if (!b.project || typeof b.project !== 'object' || !b.project.components || !b.project.nets || !b.project.board) throw new HttpError(400, 'That is not a Fiducial project')
    if (!store.exists(id)) return { rev: store.create(received(b.project, id), r.s.user.id, `Copied from ${from}`).rev }
    store.require(id, r.s.user.id, 'own'); const cur = store.get(id); if (b.base !== cur.rev) throw new HttpError(409, `The project is at revision ${cur.rev} here, not ${b.base}`)
    const p = store.replace(id, received(b.project, id), r.s.user.name, `Synced from ${from}`); changed(id, r.s.tokenId); return { rev: p.rev }
  })

  /** Finds the handler for a request and checks what the session may do. */
  const find = (method: string, path: string, s: Session | undefined) => {
    const hit = routes.map(([m, re, scope, h]) => ({ m: re.exec(path), method: m, scope, h })).filter(x => x.m), r = hit.find(x => x.method === method); if (!r) throw new HttpError(hit.length ? 405 : 404, 'There is no such endpoint')
    if (r.scope !== 'open') { if (!s) throw new HttpError(401, 'Sign in to continue'); if (!s.scopes.includes(r.scope)) throw new HttpError(403, `This device was not given permission to ${{ read: 'read', approve: 'approve changes', edit: 'edit', hardware: 'use connected hardware', admin: 'change settings' }[r.scope]}`) }
    return { m: r.m!, h: r.h }
  }
  /** Runs saved searches whose time has come. */
  const watchTopics = async () => { for (const m of store.monitors()) if (!m.last || Date.now() - Date.parse(m.last) > m.every * 36e5) { try { const n = await research.runMonitor(m); if (n) send({ type: 'alerts', count: n }, c => c.s.user.id === m.user) } catch { /* tried again on the next round */ } await new Promise(k => setTimeout(k, 4000)) } }
  return { on, find, P, job, canRead, watchTopics }
}
export const errorCode = (e: unknown) => e instanceof HttpError ? e.status : e instanceof OpError ? 422 : 400
/** Rebuilds a project through the same checked edits a person would make, so a damaged copy is refused instead of stored. */
function received(p: Project, id: string): Project {
  const q = applyOps(newProject(String(p.name ?? 'Imported').slice(0, 120)), replaceOps(newProject(''), p)), r = p.references ?? []
  if (!Array.isArray(r) || r.length > 500) throw new HttpError(400, 'That is not a Fiducial project')
  return { ...q, id, description: String(p.description ?? ''), notes: String(p.notes ?? ''), created: String(p.created ?? q.created), references: r, enclosure: { ...q.enclosure, ...p.enclosure }, firmware: { ...q.firmware, framework: p.firmware.framework, target: p.firmware.target, syncedPins: p.firmware.syncedPins ?? {} } }
}
