import { createServer as http, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as https } from 'node:https'
import { cpus, homedir, hostname, networkInterfaces } from 'node:os'
import { gzip } from 'node:zlib'
import { createReadStream, readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { OpError } from '../../core/src/ops.ts'
import { mcuPins } from '../../core/src/firmware.ts'
import { Store, HttpError, type Scope, type Session } from './store.ts'
import { PartLibrary } from './library.ts'
import { ModelStore } from './models3d.ts'
import { Research } from './research.ts'
import { Builder } from './build.ts'
import { Hardware } from './hardware.ts'
import { Pool } from './pool.ts'
import { Ai } from './ai.ts'
import type { Services } from './tools.ts'
import { createApi, errorCode, File, type Req, type Send } from './api.ts'
import { runBench } from './vbench.ts'
import { certificate } from './tls.ts'

export interface Options { port: number; host?: string; dataDir?: string; hosted?: boolean; webDir?: string; library?: string; tools?: string; quiet?: boolean }
const ROOT = process.env.FIDUCIAL_ROOT ?? resolve(import.meta.dirname, '../../..')
/** The version is written in package.json and nowhere else. */
export const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.json': 'application/json', '.ico': 'image/x-icon' }

export async function start(o: Options) {
  const dir = o.dataDir ?? process.env.FIDUCIAL_DATA ?? join(homedir(), '.local/share/fiducial'), cache = process.env.FIDUCIAL_CACHE ?? join(homedir(), '.cache/fiducial'), web = o.webDir ?? join(ROOT, 'dist/web')
  const store = new Store(dir), lib = new PartLibrary(o.library ?? process.env.FIDUCIAL_LIBRARY ?? join(ROOT, 'data/library.sqlite')), pool = new Pool(Math.max(2, Math.min(4, cpus().length - 2)), new URL(process.env.FIDUCIAL_WORKER ?? './worker.ts', import.meta.url))
  type Client = { ws: WebSocket; s: Session; project?: string }; const clients = new Set<Client>()
  const send = (m: object, ok: (c: Client) => boolean) => { const t = JSON.stringify(m); for (const c of clients) if (ok(c) && c.ws.readyState === 1) c.ws.send(t) }
  const changed = (project: string, by?: string) => { let rev = 0; try { rev = store.get(project).rev } catch { /* removed */ } send({ type: 'project', project, rev, by }, c => !!store.role(project, c.s.user.id)); presence(project) }
  const presence = (project: string) => { const who = [...clients].filter(c => c.project === project).map(c => ({ name: c.s.user.name, device: c.s.device })); send({ type: 'presence', project, who }, c => c.project === project) }
  const hw = new Hardware(m => send(m, c => c.s.scopes.includes('hardware') || c.s.scopes.includes('admin'))), builder = new Builder(join(cache, 'builds'), o.tools ?? join(cache, 'arduino')), research = new Research(store, lib), models = new ModelStore(join(cache, 'models'))
  const svc: Services = { store, lib, pool, models, research, builder, hardware: o.hosted ? undefined : hw, changed }, ai = new Ai(svc), cert = certificate(dir), { on, find, P, job, canRead, watchTopics } = createApi(svc, ai, send as Send)
  const local = o.hosted ? undefined : store.localUser()


  // Sign-in and devices
  on('GET', '/session', 'open', r => { if (r.s) return { user: r.s.user, scopes: r.s.scopes, hosted: !!o.hosted, device: r.s.device }; if (local && !r.remote) { const t = store.issue(local.id, 'This computer', ['read', 'approve', 'edit', 'hardware', 'admin'], 30); cookie(r, t.token); return { user: local, scopes: ['read', 'approve', 'edit', 'hardware', 'admin'], hosted: false, device: 'This computer' } } throw new HttpError(401, 'Sign in to continue') })
  const attempts = new Map<string, number[]>(), limit = (r: Req) => { const a = (attempts.get(r.ip) ?? []).filter(t => t > Date.now() - 60000); if (a.length >= 10) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.'); a.push(Date.now()); attempts.set(r.ip, a) }
  const cookie = (r: Req, t: string) => r.cookie(`fiducial=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${t ? 2592000 : 0}${o.hosted && process.env.FIDUCIAL_SECURE_COOKIE !== '0' ? '; Secure' : ''}`)
  on('POST', '/register', 'open', r => { if (!o.hosted) throw new HttpError(403, 'Accounts are created on a hosted server. This copy is already yours.'); limit(r); const u = store.createUser(r.body.name ?? '', r.body.handle ?? '', r.body.password ?? ''); cookie(r, store.issue(u.id, 'Browser', ['read', 'approve', 'edit', 'admin'], 30).token); return u })
  on('POST', '/login', 'open', r => { limit(r); const u = store.login(r.body.handle ?? '', r.body.password ?? ''), t = store.issue(u.id, String(r.body.device ?? 'Browser'), ['read', 'approve', 'edit', 'admin'], 30); if (r.body.device) return { user: u, token: t.token, scopes: ['read', 'approve', 'edit', 'admin'] }; cookie(r, t.token); return { user: u } })
  on('POST', '/logout', 'read', r => { store.revoke(r.s.user.id, r.s.tokenId); cookie(r, ''); return {} })
  on('GET', '/devices', 'admin', r => ({ devices: store.devices(r.s.user.id).map(d => ({ ...d, current: d.id === r.s.tokenId })), companion: companionState() }))
  on('DELETE', '/devices/:id', 'admin', r => { store.revoke(r.s.user.id, r.m[1]); for (const c of clients) if (c.s.tokenId === r.m[1]) c.ws.close(4001, 'revoked'); return {} })
  on('POST', '/companion', 'admin', async r => { if (o.hosted) throw new HttpError(400, 'Phones sign in to a hosted server with an account'); if (r.body.on) await companionOn(); else companionOff(); return companionState() })
  on('POST', '/pair/start', 'admin', r => { if (!companion) throw new HttpError(409, 'Turn on phone access first'); const s = (['read', 'approve', 'edit', 'hardware'] as Scope[]).filter(x => ((r.body.scopes ?? ['read']) as string[]).includes(x)); if (!s.includes('read')) s.unshift('read'); return { ...store.pairCode(r.s.user.id, s), scopes: s, addresses: addresses() } })
  on('POST', '/pair', 'open', r => { const v = store.claim(String(r.body.proof), String(r.body.nonce), cert.fingerprint, String(r.body.device ?? 'Phone')); send({ type: 'paired', device: r.body.device }, c => c.s.scopes.includes('admin')); return { ...v, computer: hostname(), user: store.session(v.token)!.user } })

  // Firmware and hardware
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
      const s = store.session(token(q)), r = find(q.method ?? 'GET', decodeURIComponent(url.pathname), s)
      let body = {}; if (q.method !== 'GET') { const max = 24e6, parts: Buffer[] = []; let n = 0; for await (const c of q) { n += c.length; if (n > max) throw new HttpError(413, 'That is too large'); parts.push(c) } if (n) { try { body = JSON.parse(Buffer.concat(parts).toString()) } catch { throw new HttpError(400, 'The request is not valid JSON') } if (!body || typeof body !== 'object') body = {} } }
      const v = await r.h({ m: r.m, q: url.searchParams, body, s: s!, ip: q.socket.remoteAddress ?? '', remote, cookie: c => res.setHeader('Set-Cookie', c) })
      if (v instanceof File) { const b = typeof v.body === 'string' ? Buffer.from(v.body) : Buffer.from(v.body); res.writeHead(200, { 'Content-Type': v.type, 'Content-Length': b.length, 'Content-Disposition': `attachment; filename="${v.name}"` }); return res.end(b) } reply(200, v)
    } catch (e) { const code = errorCode(e); if (!(e instanceof HttpError || e instanceof OpError) && !o.quiet) console.error(q.method, url.pathname, e); if (!res.headersSent) reply(code, { error: (e as Error).message }) }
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
  const mon = setInterval(() => void watchTopics(), 15 * 60000); watch.unref(); mon.unref()
  return { port, store, svc, ai, url: `http://127.0.0.1:${port}`, async close() { clearInterval(watch); clearInterval(mon); await hw.close(); companion?.closeAllConnections(); companion?.close(); for (const c of clients) c.ws.terminate(); main.closeAllConnections(); await new Promise<void>(ok => main.close(() => ok())); pool.close() } }
}
