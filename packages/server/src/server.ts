import { createServer as http, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as https } from 'node:https'
import { cpus, homedir, hostname, networkInterfaces } from 'node:os'
import { gzip } from 'node:zlib'
import { createReadStream, readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { zipSync, strToU8 } from 'fflate'
import type { Project } from '../../core/src/types.ts'
import { newProject, uid, type Op, applyOps, OpError } from '../../core/src/ops.ts'
import { compose, interpretBrief } from '../../core/src/compose.ts'
import { runErc, powerTree } from '../../core/src/erc.ts'
import { bom, bomCsv, pickAndPlace, slug } from '../../core/src/fab.ts'
import { boardPrims, bounds, footprintPrims, schematicPrims, symbolPrims } from '../../core/src/scene.ts'
import { bodies } from '../../core/src/bodies.ts'
import { firmwareDrift, generateFirmware, mcuPins } from '../../core/src/firmware.ts'
import { toKicadPcb } from '../../core/src/kicadout.ts'
import { decodeCan, decodeI2c, decodeSpi, decodeUart, parseLogicCsv, parseVcd, type Capture } from '../../core/src/decode.ts'
import { Store, HttpError, type Scope, type Session } from './store.ts'
import { PartLibrary } from './library.ts'
import { ModelStore } from './models3d.ts'
import { Research } from './research.ts'
import { Builder } from './build.ts'
import { Hardware } from './hardware.ts'
import { Pool } from './pool.ts'
import { Ai, type AiEvent } from './ai.ts'
import { checks, Draft, propose, replaceOps, type Services } from './tools.ts'
import { runBench } from './vbench.ts'
import { certificate } from './tls.ts'

export interface Options { port: number; host?: string; dataDir?: string; hosted?: boolean; webDir?: string; library?: string; tools?: string; quiet?: boolean }
const ROOT = process.env.FIDUCIAL_ROOT ?? resolve(import.meta.dirname, '../../..')
/** The version is written in package.json and nowhere else. */
export const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.json': 'application/json', '.ico': 'image/x-icon' }
class File { body: Uint8Array | string; name: string; type: string; constructor(body: Uint8Array | string, name: string, type = 'application/octet-stream') { this.body = body; this.name = name; this.type = type } }
interface Req { m: RegExpExecArray; q: URLSearchParams; body: Record<string, never>; s: Session; ip: string; res: ServerResponse; remote: boolean }
type Handler = (r: Req) => unknown

export async function start(o: Options) {
  const dir = o.dataDir ?? process.env.FIDUCIAL_DATA ?? join(homedir(), '.local/share/fiducial'), cache = process.env.FIDUCIAL_CACHE ?? join(homedir(), '.cache/fiducial'), web = o.webDir ?? join(ROOT, 'dist/web')
  const store = new Store(dir), lib = new PartLibrary(o.library ?? process.env.FIDUCIAL_LIBRARY ?? join(ROOT, 'data/library.sqlite')), pool = new Pool(Math.max(2, Math.min(4, cpus().length - 2)), new URL(process.env.FIDUCIAL_WORKER ?? './worker.ts', import.meta.url))
  type Client = { ws: WebSocket; s: Session; project?: string }; const clients = new Set<Client>()
  const send = (m: object, ok: (c: Client) => boolean) => { const t = JSON.stringify(m); for (const c of clients) if (ok(c) && c.ws.readyState === 1) c.ws.send(t) }
  const canRead = (project: string) => (c: Client) => !!store.role(project, c.s.user.id)
  const changed = (project: string, by?: string) => { let rev = 0; try { rev = store.get(project).rev } catch { /* removed */ } send({ type: 'project', project, rev, by }, canRead(project)); presence(project) }
  const presence = (project: string) => { const who = [...clients].filter(c => c.project === project).map(c => ({ name: c.s.user.name, device: c.s.device })); send({ type: 'presence', project, who }, c => c.project === project) }
  const hw = new Hardware(m => send(m, c => c.s.scopes.includes('hardware') || c.s.scopes.includes('admin'))), builder = new Builder(join(cache, 'builds'), o.tools ?? join(cache, 'arduino')), research = new Research(store, lib), models = new ModelStore(join(cache, 'models'))
  const svc: Services = { store, lib, pool, models, research, builder, hardware: o.hosted ? undefined : hw, changed }, ai = new Ai(svc), cert = certificate(dir)
  const local = o.hosted ? undefined : store.localUser(), jobs = new Map<string, { kind: string; project: string; title: string; started: number; state: 'running' | 'done' | 'failed'; note?: string }>()

  const routes: [string, RegExp, Scope | 'open', Handler][] = [], on = (method: string, path: string, scope: Scope | 'open', h: Handler) => { routes.push([method, new RegExp('^/api' + path.replace(/:(\w+)/g, '([\\w.:~-]+)') + '$'), scope, h]) }
  const P = (r: Req, need: 'read' | 'review' | 'edit' | 'own') => { store.require(r.m[1], r.s.user.id, need); return store.get(r.m[1]) }
  const pub = (p: Project) => p
  const commit = (r: Req, ops: Op[], summary?: string, base?: number) => { const p = store.commit(r.m[1], ops, r.s.user.name, summary, base); changed(p.id, r.s.tokenId); return p }
  const job = async <T>(project: string, kind: string, title: string, run: (progress: (p: { done: number; total: number }) => void) => Promise<T>): Promise<T> => { const id = uid('j'), j = { kind, project, title, started: Date.now(), state: 'running' as 'running' | 'done' | 'failed', note: '' }; jobs.set(id, j); if (jobs.size > 40) jobs.delete(jobs.keys().next().value!); const tell = (x: object = {}) => send({ type: 'job', id, ...j, ...x }, canRead(project)); tell(); try { const v = await run(p => tell({ progress: p })); j.state = 'done'; return v } catch (e) { j.state = 'failed'; j.note = (e as Error).message; throw e } finally { tell() } }

  // Sign-in and devices
  on('GET', '/session', 'open', r => { if (r.s) return { user: r.s.user, scopes: r.s.scopes, hosted: !!o.hosted, device: r.s.device }; if (local && !r.remote) { const t = store.issue(local.id, 'This computer', ['read', 'approve', 'edit', 'hardware', 'admin'], 30); cookie(r, t.token); return { user: local, scopes: ['read', 'approve', 'edit', 'hardware', 'admin'], hosted: false, device: 'This computer' } } throw new HttpError(401, 'Sign in to continue') })
  const attempts = new Map<string, number[]>(), limit = (r: Req) => { const a = (attempts.get(r.ip) ?? []).filter(t => t > Date.now() - 60000); if (a.length >= 10) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.'); a.push(Date.now()); attempts.set(r.ip, a) }
  const cookie = (r: Req, t: string) => r.res.setHeader('Set-Cookie', `fiducial=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${t ? 2592000 : 0}${o.hosted && process.env.FIDUCIAL_SECURE_COOKIE !== '0' ? '; Secure' : ''}`)
  on('POST', '/register', 'open', r => { if (!o.hosted) throw new HttpError(403, 'Accounts are created on a hosted server. This copy is already yours.'); limit(r); const u = store.createUser(r.body.name ?? '', r.body.handle ?? '', r.body.password ?? ''); cookie(r, store.issue(u.id, 'Browser', ['read', 'approve', 'edit', 'admin'], 30).token); return u })
  on('POST', '/login', 'open', r => { limit(r); const u = store.login(r.body.handle ?? '', r.body.password ?? ''), t = store.issue(u.id, String(r.body.device ?? 'Browser'), ['read', 'approve', 'edit', 'admin'], 30); if (r.body.device) return { user: u, token: t.token, scopes: ['read', 'approve', 'edit', 'admin'] }; cookie(r, t.token); return { user: u } })
  on('POST', '/logout', 'read', r => { store.revoke(r.s.user.id, r.s.tokenId); cookie(r, ''); return {} })
  on('GET', '/devices', 'admin', r => ({ devices: store.devices(r.s.user.id).map(d => ({ ...d, current: d.id === r.s.tokenId })), companion: companionState() }))
  on('DELETE', '/devices/:id', 'admin', r => { store.revoke(r.s.user.id, r.m[1]); for (const c of clients) if (c.s.tokenId === r.m[1]) c.ws.close(4001, 'revoked'); return {} })
  on('POST', '/companion', 'admin', async r => { if (o.hosted) throw new HttpError(400, 'Phones sign in to a hosted server with an account'); if (r.body.on) await companionOn(); else companionOff(); return companionState() })
  on('POST', '/pair/start', 'admin', r => { if (!companion) throw new HttpError(409, 'Turn on phone access first'); const s = (['read', 'approve', 'edit', 'hardware'] as Scope[]).filter(x => ((r.body.scopes ?? ['read']) as string[]).includes(x)); if (!s.includes('read')) s.unshift('read'); return { ...store.pairCode(r.s.user.id, s), scopes: s, addresses: addresses() } })
  on('POST', '/pair', 'open', r => { const v = store.claim(String(r.body.proof), String(r.body.nonce), cert.fingerprint, String(r.body.device ?? 'Phone')); send({ type: 'paired', device: r.body.device }, c => c.s.scopes.includes('admin')); return { ...v, computer: hostname(), user: store.session(v.token)!.user } })

  // Projects
  on('GET', '/projects', 'read', r => store.list(r.s.user.id))
  on('POST', '/projects', 'edit', r => { const b = r.body as { name?: string; brief?: string; example?: boolean }; if (b.brief) { const i = interpretBrief(b.brief, b.name), c = compose(i.spec, lib), p = { ...c.project, name: b.name || i.spec.name, description: b.brief, requirements: i.requirements }; return { project: store.create(p, r.s.user.id, 'Composed from a brief').id, decisions: c.decisions, unsupported: i.unsupported } } return { project: store.create(newProject((b.name ?? '').trim() || 'Untitled board'), r.s.user.id).id, decisions: [], unsupported: [] } })
  on('POST', '/projects/import', 'edit', r => { const p = r.body.project as unknown as Project; if (!p || typeof p !== 'object' || !p.components || !p.nets || !p.board) throw new HttpError(400, 'That file is not a Fiducial project'); const q = applyOps(newProject(String(p.name ?? 'Imported').slice(0, 120)), replaceOps(newProject(''), p)); return { project: store.create(q, r.s.user.id, 'Imported from a file').id } })
  on('POST', '/brief', 'read', r => interpretBrief(String(r.body.text ?? '')))
  on('GET', '/community', 'read', r => store.community(r.s.user.id, r.q.get('q') ?? ''))
  on('GET', '/projects/:id', 'read', r => { const role = store.require(r.m[1], r.s.user.id, 'read'), p = store.get(r.m[1]); return { project: pub(p), role, card: store.list(r.s.user.id).find(c => c.id === p.id) ?? store.community(r.s.user.id).find(c => c.id === p.id) } })
  on('DELETE', '/projects/:id', 'edit', r => { P(r, 'own'); store.remove(r.m[1]); return {} })
  on('POST', '/projects/:id/ops', 'edit', r => { P(r, 'edit'); const ops = r.body.ops as unknown as Op[]; if (!Array.isArray(ops) || !ops.length || ops.length > 5000) throw new HttpError(400, 'Send a list of edits'); return { project: commit(r, ops, r.body.summary, r.body.baseRev) } })
  on('POST', '/projects/:id/part', 'edit', r => { P(r, 'edit'); const part = lib.part(String(r.body.part)); if (!part) throw new HttpError(404, 'The library has no such part'); return { part, footprint: part.footprint ? lib.footprint(part.footprint) : undefined } })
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
  on('GET', '/projects/:id/scene/:view', 'read', r => { const p = P(r, 'read'); return { rev: p.rev, ...(r.m[2] === 'board' ? boardPrims(p) : schematicPrims(p, r.q.get('sheet') ?? 'main')) } })
  on('GET', '/projects/:id/summary', 'read', async r => { const p = P(r, 'read'); return { id: p.id, name: p.name, description: p.description, rev: p.rev, role: store.role(p.id, r.s.user.id), requirements: p.requirements, checks: await checks(p, svc), components: Object.values(p.components).map(c => ({ id: c.id, ref: c.ref, value: c.value, part: c.part, block: c.block ?? '', footprint: c.footprint })), findings: runErc(p), sims: p.sims, references: p.references, files: Object.keys(p.firmware.files), size: p.board.outline } })
  on('GET', '/projects/:id/component/:cid', 'read', r => { const p = P(r, 'read'), c = p.components[r.m[2]]; if (!c) throw new HttpError(404, 'That component is not in this revision'); const d = p.parts[c.part]; return { ...c, description: d.description, datasheet: d.datasheet, provenance: d.provenance, specs: d.specs ?? {}, pins: d.pins.filter(q => !q.hidden).map(q => ({ num: q.num, name: q.name, type: q.type, net: Object.values(p.nets).find(n => n.pins.some(k => k[0] === c.id && k[1] === q.num))?.name ?? '' })), findings: runErc(p).filter(f => f.components?.includes(c.id)) } })
  on('GET', '/projects/:id/firmware/:path', 'read', r => ({ content: P(r, 'read').firmware.files[r.m[2].replaceAll('~', '/')] ?? '' }))
  on('POST', '/projects/:id/layout', 'edit', async r => { const p = P(r, 'edit'), mode = String(r.body.mode ?? 'full'); if (mode === 'route') { const v = await job(p.id, 'route', 'Routing', q => pool.run('route', p, {}, q)); return { project: v.ops.length ? commit(r, v.ops, `Routed ${v.routed} connections`, p.rev) : p, failed: v.failed } } const v = await job(p.id, 'layout', 'Placing and routing', q => pool.run('layout', p, { keepOutline: !!r.body.keepOutline, seeds: r.body.seed ? [0, 101, 211, 307, 401, 503].map(k => Number(r.body.seed) + k) : undefined }, q)); return { project: commit(r, v.ops, `Laid out the board${v.open ? `, ${v.open} ${v.open === 1 ? 'connection' : 'connections'} still open` : ''}`, p.rev), failed: v.failed } })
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

  // Firmware and hardware
  on('POST', '/projects/:id/firmware/generate', 'edit', r => { const p = P(r, 'edit'), ops = generateFirmware(p); if (!ops.length) throw new HttpError(400, 'Add a supported microcontroller first: ESP32-S3, ESP32-C3, RP2040 or ATmega328P'); return { project: commit(r, ops, 'Generated firmware from the schematic') } })
  on('POST', '/projects/:id/firmware/build', 'edit', r => { if (o.hosted) throw new HttpError(403, 'Builds run in the desktop app, where the compiler is yours'); const p = P(r, 'edit'); return job(p.id, 'build', 'Building firmware', () => builder.build(p, line => send({ type: 'build', project: p.id, text: line }, canRead(p.id)))) })
  on('POST', '/projects/:id/firmware/bench', 'read', r => { const p = P(r, 'read'), m = mcuPins(p), hex = builder.hex(p.id); if (m?.info.family !== 'atmega328p') throw new HttpError(400, 'The virtual bench runs ATmega328P firmware. Other controllers need the real board.'); if (!hex) throw new HttpError(409, 'Build the firmware first'); const addr = Object.values(p.components).flatMap(c => p.parts[c.part].i2c?.addresses.slice(0, 1) ?? (/OLED/.test(c.part + c.value) ? [0x3C] : [])).filter(a => [0x44, 0x62, 0x3C].includes(a)); return runBench(hex, { temperatureC: Number(r.body.temperatureC ?? 23), humidityPct: Number(r.body.humidityPct ?? 45), co2Ppm: Number(r.body.co2Ppm ?? 600) }, { mhz: 8, ms: Math.min(20000, Number(r.body.ms ?? 6000)), addresses: addr }) })
  const hwOnly = () => { if (o.hosted) throw new HttpError(403, 'Hardware is reached through the desktop app') }
  on('GET', '/hardware', 'read', async () => ({ devices: o.hosted ? [] : await hw.devices(), serial: hw.state(), toolchains: o.hosted ? [] : builder.toolchains() }))
  on('POST', '/hardware/open', 'hardware', async r => { hwOnly(); await hw.open(String(r.body.path), Number(r.body.baud ?? 115200)); return hw.state() })
  on('POST', '/hardware/close', 'hardware', async () => { hwOnly(); await hw.close(); return hw.state() })
  on('POST', '/hardware/send', 'hardware', async r => { hwOnly(); await hw.send(String(r.body.text) + (r.body.newline === (false as never) ? '' : '\n')); return {} })
  on('GET', '/hardware/serial', 'hardware', () => ({ lines: hw.tail(1000) ?? [], series: hw.telemetry(), state: hw.state() }))
  on('POST', '/hardware/clear', 'hardware', () => { hw.clear(); return {} })
  on('POST', '/hardware/capture', 'hardware', async r => { hwOnly(); return hw.capture(Number(r.body.rate), Number(r.body.ms)) })
  on('POST', '/projects/:id/firmware/flash', 'hardware', async r => { hwOnly(); const p = P(r, 'edit'); if (r.body.confirm !== ('flash' as never)) throw new HttpError(400, 'Flashing replaces the program on the board. Confirm it first.'); if (hw.path === String(r.body.port)) await hw.close(); return job(p.id, 'flash', 'Flashing the board', () => builder.upload(p, String(r.body.port), line => send({ type: 'build', project: p.id, text: line }, canRead(p.id)))) })
  on('POST', '/decode', 'read', r => { const b = r.body as unknown as { text?: string; format?: string; rate?: number; capture?: Capture; protocol: string; map: Record<string, string>; baud?: number; project?: string; mode?: 0 }, c = b.capture ?? (b.format === 'vcd' ? parseVcd(b.text ?? '') : parseLogicCsv(b.text ?? '', b.rate)); if (!c.channels.length) throw new HttpError(400, 'No signals were found in that file'); if (!b.protocol) return { capture: c }; const ch = (k: string) => c.channels.find(x => x.name === b.map[k]), must = (k: string) => { const v = ch(k); if (!v) throw new HttpError(400, `Choose the ${k} channel`); return v }, names: Record<number, string> = {}; if (b.project && store.role(b.project, r.s.user.id)) { const p = store.get(b.project); for (const x of Object.values(p.components)) for (const a of p.parts[x.part].i2c?.addresses ?? []) names[a] = `${x.ref} ${x.value}` } if (b.protocol === 'uart') { const u = decodeUart(must('data'), { baud: b.baud, end: c.end }); return { capture: c, frames: u.frames, baud: u.baud } } if (b.protocol === 'i2c') return { capture: c, frames: decodeI2c(must('sda'), must('scl'), names) }; if (b.protocol === 'spi') return { capture: c, frames: decodeSpi(must('sck'), ch('mosi'), ch('miso'), ch('cs'), b.mode) }; return { capture: c, frames: decodeCan(must('data'), b.baud ?? 500000, c.end) } })

  // Library
  on('GET', '/parts', 'read', r => lib.search(r.q.get('q') ?? '', Math.min(100, +(r.q.get('limit') ?? 40)), r.q.get('lib') ?? undefined))
  on('GET', '/library', 'read', () => ({ ...lib.meta(), libraries: lib.libraries() }))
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
  on('GET', '/ai/models/:id', 'admin', r => ai.models(r.s.user.id, r.m[1]))
  on('GET', '/projects/:id/chat', 'read', r => { P(r, 'read'); return store.chat(r.m[1]) })
  on('POST', '/projects/:id/agent', 'read', r => { const role = store.require(r.m[1], r.s.user.id, 'read'), id = uid('x'), text = String(r.body.text ?? '').trim(); if (!text) throw new HttpError(400, 'Say what you need'); const canEdit = r.s.scopes.includes('edit') && (role === 'owner' || role === 'editor'), project = r.m[1], to = (e: AiEvent) => send(e, c => c.s.user.id === r.s.user.id); void job(project, 'agent', text.slice(0, 80), () => ai.run({ id, user: r.s.user, project, agent: r.body.agent, workflow: r.body.workflow, text, context: r.body.context, canEdit }, to)).catch(() => {}); return { run: id } })
  on('POST', '/agent/:id/stop', 'read', r => { ai.stop(r.m[1]); return {} })
  on('POST', '/projects/:id/recompose', 'edit', async r => { const p = P(r, 'edit'), i = interpretBrief(String(r.body.brief ?? '')), c = compose(i.spec, lib), d = new Draft(p); d.apply(replaceOps(p, { ...c.project, requirements: i.requirements, description: String(r.body.brief) })); const q = await propose(svc, d, r.s.user.name, 'Block composer', `Rebuild as ${i.spec.name}`, c.decisions.map(x => `${x.block}: ${x.choice}. ${x.why}`).join('\n')); return { proposal: q.id, unsupported: i.unsupported } })
  on('POST', '/identify', 'read', async r => { const b = r.body as unknown as { image?: { type: 'image/jpeg'; data: string }; marking?: string }; let read = ''; if (b.image) { if (!/^image\/(jpeg|png|webp)$/.test(b.image.type) || b.image.data.length > 8e6) throw new HttpError(400, 'Send a JPEG, PNG or WebP photo under 6 MB'); read = await ai.readMarkings(r.s.user, b.image) } const words = b.marking ? [b.marking] : [...new Set(read.split('\n').map(l => l.split(/\s[-–—]\s/)[0].replace(/^[\s*\d.)-]*(?=[A-Za-z0-9]{3})/, '').replace(/\?/g, '').trim()).filter(w => /[A-Za-z]/.test(w) && /\d/.test(w)))].slice(0, 8); return { source: b.image ? 'photo' : 'typed', note: b.image ? 'These are readings from a photo. They are guesses to check, not measurements. A photo cannot show that a circuit is correct.' : 'Matched by name against the component library.', read, matches: words.map(w => ({ marking: w, parts: lib.search(w, 5) })) } })
  on('GET', '/jobs', 'read', r => [...jobs].filter(([, j]) => store.role(j.project, r.s.user.id)).map(([id, j]) => ({ id, ...j })).reverse())
  on('GET', '/status', 'open', () => ({ name: 'Fiducial', version: VERSION, hosted: !!o.hosted }))

  // Transport
  const token = (q: IncomingMessage) => /^Bearer (.+)$/.exec(q.headers.authorization ?? '')?.[1] ?? /(?:^|;\s*)fiducial=([^;]+)/.exec(q.headers.cookie ?? '')?.[1]
  /** Blocks DNS rebinding and cross-site requests against the local server. */
  const trusted = (q: IncomingMessage, remote: boolean) => { const host = (q.headers.host ?? '').replace(/:\d+$/, ''), origin = q.headers.origin; if (!o.hosted && !remote && !['127.0.0.1', 'localhost', '[::1]'].includes(host)) return false; if (origin && origin !== 'null') { try { return new URL(origin).host === q.headers.host || (!!process.env.FIDUCIAL_DEV_ORIGIN && origin === process.env.FIDUCIAL_DEV_ORIGIN) } catch { return false } } return !origin }
  const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  // A request that cannot be read must end that request only, never the server.
  const handle = (remote: boolean) => (q: IncomingMessage, res: ServerResponse) => void serve(remote, q, res).catch(() => { if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('Bad request') })
  const serve = async (remote: boolean, q: IncomingMessage, res: ServerResponse) => {
    const url = new URL(q.url ?? '/', 'http://x'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Content-Security-Policy', CSP)
    const reply = (code: number, v: unknown) => { const t = JSON.stringify(v ?? {}), h = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }; if (t.length < 8192 || !/\bgzip\b/.test(String(q.headers['accept-encoding'] ?? ''))) { res.writeHead(code, h); return void res.end(t) } gzip(t, { level: 4 }, (e, z) => { res.writeHead(code, e ? h : { ...h, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }); res.end(e ? t : z) }) }
    if (!trusted(q, remote)) return reply(403, { error: 'This address may not use the local server' })
    if (!url.pathname.startsWith('/api/')) return remote ? reply(404, { error: 'Not found' }) : file(url.pathname, res)
    try {
      const hit = routes.map(([m, re, scope, h]) => ({ m: re.exec(decodeURIComponent(url.pathname)), method: m, scope, h })).filter(x => x.m), r = hit.find(x => x.method === q.method); if (!r) throw new HttpError(hit.length ? 405 : 404, 'There is no such endpoint')
      const s = store.session(token(q)); if (r.scope !== 'open') { if (!s) throw new HttpError(401, 'Sign in to continue'); if (!s.scopes.includes(r.scope)) throw new HttpError(403, `This device was not given permission to ${{ read: 'read', approve: 'approve changes', edit: 'edit', hardware: 'use connected hardware', admin: 'change settings' }[r.scope]}`) }
      let body = {}; if (q.method !== 'GET') { const max = 24e6, parts: Buffer[] = []; let n = 0; for await (const c of q) { n += c.length; if (n > max) throw new HttpError(413, 'That is too large'); parts.push(c) } if (n) { try { body = JSON.parse(Buffer.concat(parts).toString()) } catch { throw new HttpError(400, 'The request is not valid JSON') } if (!body || typeof body !== 'object') body = {} } }
      const v = await r.h({ m: r.m!, q: url.searchParams, body, s: s!, ip: q.socket.remoteAddress ?? '', res, remote })
      if (v instanceof File) { const b = typeof v.body === 'string' ? Buffer.from(v.body) : Buffer.from(v.body); res.writeHead(200, { 'Content-Type': v.type, 'Content-Length': b.length, 'Content-Disposition': `attachment; filename="${v.name}"` }); return res.end(b) } reply(200, v)
    } catch (e) { const code = e instanceof HttpError ? e.status : e instanceof OpError ? 422 : 400; if (!(e instanceof HttpError || e instanceof OpError) && !o.quiet) console.error(q.method, url.pathname, e); if (!res.headersSent) reply(code, { error: (e as Error).message }) }
  }
  const file = (path: string, res: ServerResponse) => { let f = normalize(join(web, decodeURIComponent(path))); if (!f.startsWith(web + sep) || !existsSync(f) || statSync(f).isDirectory()) f = join(web, 'index.html'); if (!existsSync(f)) { res.writeHead(503, { 'Content-Type': 'text/plain' }); return res.end('The web interface has not been built. Run: npm run build') } res.writeHead(200, { 'Content-Type': MIME[extname(f)] ?? 'application/octet-stream', 'Cache-Control': /assets\//.test(f) ? 'public, max-age=31536000, immutable' : 'no-cache' }); createReadStream(f).on('error', () => res.destroy()).pipe(res) }
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 }), upgrade = (remote: boolean) => (q: IncomingMessage, sock: import('node:stream').Duplex, head: Buffer) => { sock.on('error', () => sock.destroy()); const s = store.session(token(q)); if (!q.url?.startsWith('/api/live') || !trusted(q, remote) || !s) { sock.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return sock.destroy() } wss.handleUpgrade(q, sock, head, ws => { const c: Client = { ws, s }; clients.add(c); ws.on('message', m => { try { const d = JSON.parse(String(m)) as { project?: string }; const old = c.project; c.project = d.project && store.role(d.project, s.user.id) ? d.project : undefined; if (old && old !== c.project) presence(old); if (c.project) presence(c.project) } catch { /* not a message this server knows */ } }); ws.on('close', () => { clients.delete(c); if (c.project) presence(c.project) }); ws.on('error', () => ws.close()) }) }
  const main = http(handle(false)); main.on('upgrade', upgrade(false))
  await new Promise<void>((ok, no) => { main.once('error', no); main.listen(o.port, o.host ?? '127.0.0.1', ok) }); const port = (main.address() as { port: number }).port

  // Companion: a separate TLS listener that only exists while phone access is on
  let companion: ReturnType<typeof https> | undefined; const CPORT = Number(process.env.FIDUCIAL_COMPANION_PORT ?? 7443)
  const addresses = () => Object.values(networkInterfaces()).flat().filter(n => n && !n.internal && n.family === 'IPv4').map(n => `${n!.address}:${CPORT}`)
  const companionOn = async () => { if (companion) return; const s = https({ key: cert.key, cert: cert.cert, minVersion: 'TLSv1.2' }, handle(true)); s.on('upgrade', upgrade(true)); await new Promise<void>((ok, no) => { s.once('error', e => no(new HttpError(409, `Phone access could not start: ${(e as Error).message}`))); s.listen(CPORT, '0.0.0.0', ok) }); companion = s; store.setSetting('system', 'companion', true) }
  const companionOff = () => { companion?.closeAllConnections(); companion?.close(); companion = undefined; store.setSetting('system', 'companion', false) }
  const companionState = () => ({ on: !!companion, addresses: companion ? addresses() : [], fingerprint: cert.fingerprint })
  if (!o.hosted && store.setting('system', 'companion', false)) await companionOn().catch(() => {})

  // Notices edits made by the MCP server, which shares the database file
  let revs = store.revisions(), open = store.proposalCount(); const watch = setInterval(() => { if (!store.changedOutside()) return; const n = store.revisions(), c = store.proposalCount(); for (const [id, r] of n) if (revs.get(id) !== r) changed(id); if (c !== open) for (const id of n.keys()) changed(id); revs = n; open = c }, 1500)
  const tick = async () => { for (const m of store.monitors()) if (!m.last || Date.now() - Date.parse(m.last) > m.every * 36e5) { try { const n = await research.runMonitor(m); if (n) send({ type: 'alerts', count: n }, c => c.s.user.id === m.user) } catch { /* tried again on the next round */ } await new Promise(k => setTimeout(k, 4000)) } }
  const mon = setInterval(() => void tick(), 15 * 60000); watch.unref(); mon.unref()
  return { port, store, svc, ai, url: `http://127.0.0.1:${port}`, async close() { clearInterval(watch); clearInterval(mon); await hw.close(); companion?.closeAllConnections(); companion?.close(); for (const c of clients) c.ws.terminate(); main.closeAllConnections(); await new Promise<void>(ok => main.close(() => ok())); pool.close() } }
}
