// Runs the phone's engine in a real browser, with Node standing in for the Android side: node tests/phone.mjs
import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import puppeteer from 'puppeteer-core'
const root = resolve(fileURLToPath(import.meta.url), '../..'), out = join(root, 'dist/phone'), dir = mkdtempSync(join(tmpdir(), 'fiducial-')); if (!existsSync(join(out, 'engine/main.js'))) throw Error('Run node packages/phone/build.mjs first')
// Its own cache, so that 3D models downloaded earlier do not give the computer better part heights than the phone.
process.env.FIDUCIAL_CACHE = join(dir, 'cache'); const { start } = await import('../packages/server/src/server.ts')
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' }, CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; connect-src 'self' data:; worker-src 'self'"

// The Android side
const db = { data: new DatabaseSync(join(dir, 'data.db')), library: new DatabaseSync(join(out, 'library.sqlite'), { readOnly: true }) }, key = randomBytes(32), files = new Map(), waiting = new Map(), done = new Map(), nets = new Map(), events = []; let ready, page, sqls = 0; const errors = []
const push = (id, p) => { const n = nets.get(id); if (!n) return; n.q.push(p); void page.evaluate(i => fiducial.arrived(i), id).catch(() => {}) }
const native = {
  ready() { ready(null) }, failed(m) { ready(m) },
  sql(name, sql, args) { sqls++; try { const s = db[name].prepare(sql), a = JSON.parse(args).map(v => v && typeof v === 'object' ? Buffer.from(v.b, 'base64') : v), c = s.columns().map(x => x.name); if (!c.length) { s.run(...a); return '{"c":[],"r":[]}' } s.setReturnArrays(true); return JSON.stringify({ c, r: s.all(...a).map(r => r.map(v => v instanceof Uint8Array ? { b: Buffer.from(v).toString('base64') } : v)) }) } catch (e) { return JSON.stringify({ e: e.message }) } },
  seal(s) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, c.update(s), c.final(), c.getAuthTag()]).toString('base64') }, open(s) { const b = Buffer.from(s, 'base64'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(-16)); return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString() },
  read: n => files.get(n) ?? '', write(n, b) { files.set(n, b) }, take(id) { const w = waiting.get(id); waiting.delete(id); return w },
  reply(id, status, json) { done.get(id)({ status, data: JSON.parse(json) }); done.delete(id) }, file(id, name, type, b) { done.get(id)({ status: 200, name, type, bytes: Buffer.from(b, 'base64') }); done.delete(id) }, event(j) { events.push(JSON.parse(j)) },
  fetch(id, j) { const q = JSON.parse(j), ac = new AbortController(); nets.set(id, { q: [], ac }); void (async () => { try { const r = await fetch(q.url, { method: q.method, headers: q.headers, body: q.body && Buffer.from(q.body, 'base64'), signal: ac.signal }); push(id, { status: r.status, text: r.statusText, headers: [...r.headers].filter(([k]) => k !== 'content-encoding'), url: r.url }); for await (const c of r.body ?? []) push(id, { data: Buffer.from(c).toString('base64') }); push(id, { end: true }) } catch (e) { push(id, { error: e.message }) } })() }, abort(id) { nets.get(id)?.ac.abort(); nets.delete(id) }, net(id) { const n = nets.get(id), q = n?.q ?? []; if (n) n.q = []; return JSON.stringify(q) },
}
const web = createServer(async (q, r) => {
  const path = new URL(q.url, 'http://x').pathname
  if (path.startsWith('/native/')) { const b = []; for await (const c of q) b.push(c); r.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return r.end(String(native[path.slice(8)](...JSON.parse(Buffer.concat(b).toString())) ?? '')) }
  const f = join(out, 'engine', path === '/' ? 'index.html' : path.slice(1)); if (!existsSync(f)) { r.writeHead(404); return r.end() } r.writeHead(200, { 'Content-Type': MIME[extname(f)], 'Content-Security-Policy': CSP }); r.end(readFileSync(f))
}); await new Promise(ok => web.listen(0, '127.0.0.1', ok)); const url = `http://127.0.0.1:${web.address().port}/`
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const open = async () => { const up = new Promise(ok => { ready = ok }); page = await browser.newPage(); page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error' && !/^\s*$|^(Warning|Note):/.test(m.text())) errors.push(m.text()) }); await page.evaluateOnNewDocument(names => { globalThis.phone = Object.fromEntries(names.map(n => [n, (...a) => { const x = new XMLHttpRequest(); x.open('POST', '/native/' + n, false); x.send(JSON.stringify(a)); return x.responseText }])) }, Object.keys(native)); await page.goto(url); assert.equal(await up, null) }
let last = 0; const call = (method, path, body) => new Promise(ok => { const id = ++last; waiting.set(id, JSON.stringify({ method, path, body })); done.set(id, ok); page.evaluate(i => fiducial.call(i), id).catch(() => {}) }), get = async p => { const r = await call('GET', p); assert.equal(r.status, 200, `${p}: ${r.data?.error}`); return r.data ?? r }, post = async (p, b) => { const r = await call('POST', p, b); assert.equal(r.status, 200, `${p}: ${r.data?.error}`); return r.data }
const step = async (name, f) => { const t = performance.now(); await f(); console.log(`✔ ${name} (${Math.round(performance.now() - t)} ms)`) }

const pc = await start({ port: 0, dataDir: join(dir, 'pc'), quiet: true }), cookie = (await fetch(pc.url + '/api/session')).headers.get('set-cookie').split(';')[0], desk = async (method, path, body) => { const r = await fetch(pc.url + '/api' + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); assert.equal(r.status, 200); return /json/.test(r.headers.get('content-type')) ? r.json() : Buffer.from(await r.arrayBuffer()) }
let id, code = 0
try {
  await step('starts and opens its own storage', open)
  await step('turns a brief into a circuit', async () => { const r = await post('/projects', { brief: 'An Arduino weather station with temperature and humidity' }); id = r.project; assert.ok(r.decisions.length > 3); assert.equal((await get('/projects')).length, 1); assert.ok((await get(`/projects/${id}/scene/schematic`)).prims.length > 100) })
  await step('searches the whole library without a network', async () => { assert.deepEqual(await get('/parts?limit=20&q=esp32'), await desk('GET', '/parts?limit=20&q=esp32')); assert.equal((await get('/library')).parts, 21806); assert.ok((await get('/part/scene?id=Sensor_Humidity%3ASHT4x')).symbol.prims.length) })
  await step('places and routes the board', async () => { const r = await post(`/projects/${id}/layout`, { mode: 'full', seed: 1 }); assert.deepEqual(r.failed, []); const c = await get(`/projects/${id}/checks`); assert.equal(c.drc.findings.filter(f => f.severity === 'error').length, 0); assert.equal(c.drc.routed, c.drc.total); assert.ok(events.some(e => e.type === 'job' && e.progress)); assert.ok(events.some(e => e.type === 'project')) })
  await step('gives the same results as the desktop for the same board', async () => {
    const p = (await get(`/projects/${id}`)).project; await desk('PUT', `/sync/${id}`, { project: p, from: 'Phone' }); const theirs = (await desk('GET', `/projects/${id}`)).project; assert.deepEqual({ ...theirs, rev: 0, updated: '' }, { ...p, rev: 0, updated: '' })
    const op = { setup: { id: 'x', name: 'x', kind: 'op', params: {}, probes: [] } }, [a, b] = await Promise.all([post(`/projects/${id}/simulate`, op), desk('POST', `/projects/${id}/simulate`, op)]); assert.ok(Object.keys(a.result.op).length > 5); for (const [k, v] of Object.entries(b.result.op)) assert.ok(Math.abs(a.result.op[k] - v) < 1e-6, k)
    const zip = b => Object.fromEntries(Object.entries(unzipSync(new Uint8Array(b))).map(([k, v]) => [k, Buffer.from(v).toString().replace(/\d{4}-\d\d-\d\dT[\d:.+Z-]+/g, '').replace(/,rev\d+/g, '')])), [g, h] = await Promise.all([get(`/projects/${id}/export/gerbers`), desk('GET', `/projects/${id}/export/gerbers`)]); assert.match(g.name, /gerbers.*\.zip$/); const mine = zip(g.bytes), other = zip(h); assert.deepEqual(Object.keys(mine), Object.keys(other)); assert.ok(Object.keys(mine).length > 8); assert.deepEqual(mine, other)
  })
  await step('writes firmware and exports every file', async () => { await post(`/projects/${id}/firmware/generate`, {}); for (const w of ['bom', 'positions', 'kicad', 'project', 'firmware']) assert.ok((await get(`/projects/${id}/export/${w}`)).bytes.length > 100, w) })
  await step('adds a part, wires it and updates the pin file', async () => {
    const r = await post(`/projects/${id}/add`, { part: 'Device:R' }), before = r.project.rev; assert.match(r.ref, /^R\d+$/); const w = await post(`/projects/${id}/ops`, { baseRev: before, ops: [{ op: 'connect', net: 'SDA', pins: [[r.component, '1']] }] }); assert.ok(Object.values(w.project.nets).find(n => n.name === 'SDA').pins.some(q => q[0] === r.component))
    await post(`/projects/${id}/firmware/pins`, {}); await post(`/projects/${id}/revert`, { rev: before - 1 }); assert.equal((await get(`/projects/${id}`)).project.components[r.component], undefined)
  })
  await step('cuts an enclosure with the solid modeller', async () => { const a = await get(`/projects/${id}/enclosure`), b = await desk('GET', `/projects/${id}/enclosure`); assert.ok(Math.abs(a.volumeCm3.base - b.volumeCm3.base) < 1e-6); const f = await get(`/projects/${id}/export/step`); assert.match(f.bytes.toString('latin1', 0, 40), /ISO-10303/) })
  await step('keeps a key sealed and streams an agent through the app', async () => {
    let auth = '', turns = 0; const model = createServer(async (q, r) => { const b = []; for await (const c of q) b.push(c); auth = q.headers.authorization; const say = d => r.write(`data: ${JSON.stringify(d)}\n\n`); r.writeHead(200, { 'content-type': 'text/event-stream' }); if (++turns === 1) say({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'get_design', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }); else for (const w of ['The ', 'board ', 'is ', 'fine.']) { say({ choices: [{ delta: { content: w } }] }); await new Promise(k => setTimeout(k, 30)) } say({ choices: [{ delta: {}, finish_reason: turns === 1 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 4 } }); r.end('data: [DONE]\n\n') }); await new Promise(ok => model.listen(0, '127.0.0.1', ok))
    const r = await call('PUT', '/ai', { providers: [{ id: 'm', kind: 'openai', name: 'Test', baseUrl: `http://127.0.0.1:${model.address().port}/v1`, key: 'sk-secret-1' }], routes: { default: { provider: 'm', model: 'x', effort: 'low' } } }); assert.equal(r.status, 200); assert.doesNotMatch(JSON.stringify(r.data) + db.data.prepare('SELECT v FROM setting').all().map(x => x.v), /sk-secret/); assert.ok(!r.data.presets.some(p => /computer/.test(p.name)))
    await post(`/projects/${id}/agent`, { text: 'Check this board', agent: 'circuit' }); for (let i = 0; i < 100 && !events.some(e => e.event === 'done' || e.event === 'error'); i++) await new Promise(k => setTimeout(k, 100)); const end = events.find(e => e.event === 'done' || e.event === 'error'); assert.equal(end.event, 'done', end.message); assert.equal(end.text, 'The board is fine.'); assert.equal(auth, 'Bearer sk-secret-1'); assert.equal(events.filter(e => e.event === 'text').length, 4, 'the answer arrives in pieces'); assert.ok(events.some(e => e.event === 'tool_done' && e.ok)); model.close()
  })
  await step('says what a phone cannot do', async () => { const b = await call('POST', `/projects/${id}/firmware/build`, {}); assert.equal(b.status, 501); assert.match(b.data.error, /needs a computer/); assert.equal((await call('GET', '/projects/none')).status, 404) })
  await step('keeps everything after the app is closed', async () => { const before = (await get(`/projects/${id}`)).project; await page.close(); await open(); assert.deepEqual((await get(`/projects/${id}`)).project, before); assert.equal((await get('/projects')).length, 1); assert.ok((await get(`/projects/${id}/chat`)).length >= 2) })
  assert.deepEqual(errors.filter(e => !/404/.test(e)), []); console.log(`The phone engine works. It ran ${sqls} database statements.`)
} catch (e) { code = 1; console.error('✖', e); console.error(errors.slice(0, 5)) } finally { await browser.close(); web.close(); await pc.close(); rmSync(dir, { recursive: true, force: true }) }
process.exit(code)
