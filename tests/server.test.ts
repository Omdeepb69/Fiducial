import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { request as srequest } from 'node:https'
import type { TLSSocket } from 'node:tls'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { unzipSync } from 'fflate'
import { start } from '../packages/server/src/server.ts'
import { FLAGSHIP } from './util.ts'

const dir = mkdtempSync(join(tmpdir(), 'fiducial-')), CP = 17443; process.env.FIDUCIAL_COMPANION_PORT = String(CP)
let s: Awaited<ReturnType<typeof start>>, cookie = '', id = ''
const call = async (method: string, path: string, body?: unknown, h: Record<string, string> = {}) => { const r = await fetch(s.url + '/api' + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...h }, body: body ? JSON.stringify(body) : undefined }); const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]; return { status: r.status, data: r.headers.get('content-type')?.includes('json') ? await r.json() as any : Buffer.from(await r.arrayBuffer()), headers: r.headers } }
before(async () => { s = await start({ port: 0, dataDir: dir, quiet: true }); assert.equal((await call('GET', '/session')).status, 200) })
after(async () => { await s.close(); rmSync(dir, { recursive: true, force: true }) })

test('a brief creates a project through the API', async () => { const r = await call('POST', '/projects', { brief: FLAGSHIP }); assert.equal(r.status, 200); id = r.data.project; assert.ok(r.data.decisions.length > 4); assert.equal((await call('GET', '/projects')).data.length, 1) })
test('the server refuses other sites, other hosts and missing sign-in', async () => {
  assert.equal((await call('GET', '/projects', undefined, { Origin: 'https://evil.example' })).status, 403)
  const st = await new Promise(ok => request(s.url + '/api/projects', { headers: { Host: 'evil.example', Cookie: cookie } }, r => ok(r.statusCode)).end()); assert.equal(st, 403)
  assert.equal((await fetch(s.url + '/api/projects')).status, 401); const c = (await fetch(s.url + '/api/session')).headers.get('set-cookie')!; assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Strict/)
  // Sent raw, because fetch would tidy the path before it leaves.
  for (const path of ['/../../../../etc/passwd', '/assets/../../../package.json', '/%2e%2e/%2e%2e/package.json', '/..%2f..%2fpackage.json', '/%', '//', '/api/%']) { const body = await new Promise<string>(ok => request({ host: '127.0.0.1', port: new URL(s.url).port, path }, r => { let t = ''; r.on('data', d => { t += d }); r.on('end', () => ok(t)) }).end()); assert.doesNotMatch(body, /root:|"dependencies"/, path) }
  assert.equal((await fetch(s.url + '/api/status')).status, 200, 'still running after malformed requests')
})
test('edits make revisions, stale edits are refused, and going back adds a revision', async () => {
  const p = (await call('GET', `/projects/${id}`)).data.project, r = Object.values<any>(p.components).find(c => c.ref === 'R1')
  const e = await call('POST', `/projects/${id}/ops`, { ops: [{ op: 'update_component', id: r.id, patch: { value: '4.7k' } }], baseRev: p.rev }); assert.equal(e.data.project.rev, p.rev + 1)
  assert.equal((await call('POST', `/projects/${id}/ops`, { ops: [{ op: 'update_component', id: r.id, patch: { value: '1k' } }], baseRev: p.rev })).status, 409)
  assert.equal((await call('POST', `/projects/${id}/ops`, { ops: [{ op: 'remove_component', id: 'nope' }] })).status, 422)
  const b = await call('POST', `/projects/${id}/revert`, { rev: p.rev }); assert.equal(b.data.project.rev, p.rev + 2); assert.equal(b.data.project.components[r.id].value, r.value); assert.equal((await call('GET', `/projects/${id}/history`)).data.length, 3)
})
test('layout, checks, scenes and exports work end to end', async () => {
  const l = await call('POST', `/projects/${id}/layout`, { mode: 'full' }); assert.equal(l.status, 200); assert.deepEqual(l.data.failed, [])
  const [c, sch, brd, ger, step, stl, kicad, bom] = await Promise.all(['checks', 'scene/schematic', 'scene/board', 'export/gerbers', 'export/step', 'export/stl-base', 'export/kicad', 'export/bom'].map(x => call('GET', `/projects/${id}/${x}`)))
  assert.equal(c.data.drc.routed, c.data.drc.total); assert.equal(c.data.drc.findings.filter((f: any) => f.severity === 'error').length, 0); assert.ok(sch.data.prims.length > 300 && brd.data.prims.length > 300)
  assert.ok(Object.keys(unzipSync(new Uint8Array(ger.data))).length >= 9); assert.match(step.data.toString('latin1').slice(0, 40), /ISO-10303-21/); assert.equal(stl.data.length, 84 + 50 * stl.data.readUInt32LE(80)); assert.match(kicad.data.toString().slice(0, 20), /kicad_pcb/); assert.match(bom.data.toString(), /ESP32-S3-WROOM-1/)
})
test('a project card is told what the design really contains', async () => {
  const early = (await call('GET', `/projects/${id}/card?quick`)).data; assert.equal(early.checked, false); assert.equal(early.picture.kind, 'board')
  const sum = async (x: string) => (await call('GET', `/projects/${x}/card`)).data, blank = (await call('POST', '/projects', { name: 'Blank' })).data.project, b = await sum(blank)
  assert.equal(b.stage, 'empty'); assert.equal(b.parts, 0); assert.equal(b.picture, undefined); assert.equal(b.size, undefined)
  const p = (await call('GET', `/projects/${id}`)).data.project, d = await sum(id), parts = Object.values(p.components) as { board?: object }[]
  assert.equal(b.checked, true); assert.equal(d.checked, true); assert.equal(d.rev, p.rev); assert.equal(d.parts, parts.length); assert.equal(d.placed, parts.filter(c => c.board).length); assert.match(d.chip, /ESP32/)
  assert.equal(d.picture.kind, 'board'); assert.deepEqual(d.size, { w: p.board.outline.w, h: p.board.outline.h }); assert.ok(d.total > 50); assert.equal(d.stage, d.routed < d.total ? 'routing' : d.errors ? 'errors' : 'ready')
  const other = (await call('GET', `/projects/${id}/summary`)).data; assert.equal(other.name, p.name); assert.equal(other.components.length, parts.length)
  assert.equal((await call('GET', '/projects/none/card')).status, 404); await call('DELETE', `/projects/${blank}`)
})
test('typed commands, the optimizer and part pictures work through the API', async () => {
  const get = async () => (await call('GET', `/projects/${id}`)).data.project, say = (text: string, picked: string[] = []) => call('POST', `/projects/${id}/command`, { text, picked }), p = await get(), u = Object.values(p.components as Record<string, { id: string; ref: string; part: string; board?: { x: number } }>).find(c => c.ref === 'U1')!
  assert.ok((await call('GET', '/commands')).data.length > 10); const r = await say('nudge 1 0', [u.id]); assert.equal(r.status, 200); assert.ok(Math.abs(r.data.project.components[u.id].board.x - u.board!.x - 1) < 0.001); assert.equal(r.data.project.rev, p.rev + 1)
  assert.equal((await say('tidy')).data.project.rev, p.rev + 2); assert.deepEqual((await say('the board should survive rain')).data, { sentence: true }); assert.equal((await say('rotate Z99')).status, 400); assert.equal((await say('optimize smaller')).data.act, 'optimize'); assert.equal((await get()).rev, p.rev + 2)
  const off = await call('POST', `/projects/${id}/ops`, { ops: [{ op: 'update_component', id: u.id, patch: { board: null } }] }); assert.equal(off.status, 200); assert.ok(!('board' in (await get()).components[u.id]), 'the part is still on the board'); await call('POST', `/projects/${id}/revert`, { rev: p.rev })
  assert.ok((await call('GET', `/projects/${id}/measure`)).data.area > 100); assert.ok((await call('GET', `/tape?id=${encodeURIComponent(u.part)}&id=Device:R`)).data.length === 2); assert.ok((await call('POST', '/brief', { text: 'An ESP32 air monitor with CO2' })).data.parts.length > 5)
})
test('changes reach other open windows', async () => { const ws = new WebSocket(s.url.replace('http', 'ws') + '/api/live', { headers: { Cookie: cookie } }); await new Promise(ok => ws.on('open', ok)); const got = new Promise<any>(ok => ws.on('message', m => { const d = JSON.parse(String(m)); if (d.type === 'project') ok(d) })); await call('POST', `/projects/${id}/ops`, { ops: [{ op: 'set_meta', patch: { notes: 'Hello' } }] }); assert.equal((await got).project, id); ws.close(); const bad = new WebSocket(s.url.replace('http', 'ws') + '/api/live'); await new Promise(ok => bad.on('error', ok)) })

test('a phone pairs over TLS, keeps to its permissions and can be revoked', async () => {
  await call('POST', '/companion', { on: true }); const start = (await call('POST', '/pair/start', { scopes: ['read', 'approve'] })).data; assert.match(start.code, /^(\w{4}-){2}\w{4}$/)
  let fp = ''; const phone = (method: string, path: string, body?: unknown, token?: string) => new Promise<{ status: number; data: any }>((ok, no) => { const q = srequest({ host: '127.0.0.1', port: CP, path: '/api' + path, method, rejectUnauthorized: false, agent: false, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, r => { fp = createHash('sha256').update((r.socket as TLSSocket).getPeerCertificate().raw ?? Buffer.alloc(0)).digest('hex'); let t = ''; r.on('data', d => { t += d }); r.on('end', () => ok({ status: r.statusCode!, data: JSON.parse(t) })) }); q.on('error', no); if (body) q.write(JSON.stringify(body)); q.end() })
  assert.equal((await phone('GET', '/session')).status, 401, 'the phone port must not hand out the local sign-in'); await phone('GET', '/status')
  const nonce = randomBytes(16).toString('hex'), proof = (code: string, f: string) => createHmac('sha256', code).update(`phone:${nonce}:${f}`).digest('hex'), code = start.code.replaceAll('-', '')
  assert.equal((await phone('POST', '/pair', { proof: proof(code, 'f'.repeat(64)), nonce, device: 'Thief' })).status, 401, 'a proof made for another certificate must fail')
  const r = await phone('POST', '/pair', { proof: proof(code, fp), nonce, device: 'Test phone' }); assert.equal(r.status, 200); assert.equal(r.data.confirm, createHmac('sha256', code).update(`desktop:${nonce}:${fp}`).digest('hex')); const t = r.data.token
  assert.equal((await phone('POST', '/pair', { proof: proof(code, fp), nonce, device: 'Again' })).status, 401, 'a code works once')
  assert.equal((await phone('GET', '/projects', undefined, t)).data.length, 1); assert.equal((await phone('POST', `/projects/${id}/ops`, { ops: [{ op: 'set_meta', patch: { notes: 'x' } }] }, t)).status, 403); assert.equal((await phone('POST', '/hardware/send', { text: 'x' }, t)).status, 403); assert.equal((await phone('GET', '/devices', undefined, t)).status, 403)
  const d = (await call('GET', '/devices')).data.devices.find((x: any) => x.device === 'Test phone'); await call('DELETE', `/devices/${d.id}`); assert.equal((await phone('GET', '/projects', undefined, t)).status, 401); await call('POST', '/companion', { on: false }); await assert.rejects(phone('GET', '/status'))
})
test('no AI service is assumed, and one is only connected after it answers', async () => {
  const env = [process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_AUTH_TOKEN]; delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_AUTH_TOKEN
  const http = await import('node:http'), fake = http.createServer((q, r) => { if (q.url === '/v1/models' && q.headers.authorization === 'Bearer right') r.end(JSON.stringify({ data: [{ id: 'big' }, { id: 'small' }, { id: 'text-embedding-9' }] })); else if (q.url === '/v1/models') r.writeHead(401).end(); else r.writeHead(404).end() }); await new Promise<void>(k => fake.listen(0, '127.0.0.1', k)); const at = `http://127.0.0.1:${(fake.address() as any).port}`
  try {
    await call('PUT', '/ai', { providers: [], routes: {} }); assert.equal((await call('GET', '/ai')).data.current, null)
    const p = { id: 'n', kind: 'openai', name: 'Mine', baseUrl: at + '/v1' }, bad = await call('POST', '/ai/check', { ...p, key: 'wrong' }); assert.equal(bad.status, 400); assert.match(JSON.stringify(bad.data), /did not accept the key/)
    assert.deepEqual((await call('POST', '/ai/check', { ...p, key: 'right' })).data, ['big', 'small']); assert.equal((await call('GET', '/ai')).data.providers.length, 0, 'a check saves nothing')
    assert.deepEqual((await call('POST', '/ai/check', { ...p, baseUrl: at + '/other' })).data, []); assert.equal((await call('POST', '/ai/check', { ...p, baseUrl: 'http://example.com/v1', key: 'k' })).status, 400)
    await call('PUT', '/ai', { providers: [{ ...p, key: 'right' }], routes: { default: { provider: 'n', model: '', effort: 'medium' } } }); assert.equal((await call('GET', '/ai')).data.current, null, 'a service without a chosen model is not ready')
    await call('PUT', '/ai', { routes: { default: { provider: 'n', model: 'small', effort: 'medium' } } }); const c = (await call('GET', '/ai')).data.current; assert.equal(c.name, 'Mine'); assert.equal(c.model, 'small'); assert.deepEqual((await call('GET', '/ai/models/n')).data, ['big', 'small'])
  } finally { fake.close(); await call('PUT', '/ai', { providers: [], routes: {} }); if (env[0]) process.env.ANTHROPIC_API_KEY = env[0]; if (env[1]) process.env.ANTHROPIC_AUTH_TOKEN = env[1] }
})
test('stored provider keys never come back', async () => { const key = 'sk-test-' + randomBytes(12).toString('hex'); await call('PUT', '/ai', { providers: [{ id: 'a', kind: 'openai', name: 'X', baseUrl: 'https://api.example.com/v1', key }] }); const r = await call('GET', '/ai'); assert.ok(!JSON.stringify(r.data).includes(key)); assert.equal(r.data.providers[0].hasKey, true); assert.equal((await call('PUT', '/ai', { providers: [{ id: 'b', kind: 'openai', name: 'Y', baseUrl: 'http://api.example.com/v1', key }] })).status, 400); await call('PUT', '/ai', { providers: [{ id: 'a', kind: 'openai', name: 'X', baseUrl: 'https://other.example.com/v1' }] }); assert.equal((await call('GET', '/ai')).data.providers[0].hasKey, false, 'a key must not follow a provider to a new address') })

test('an agent edits a draft, and only approval changes the project', async () => {
  const { createServer } = await import('node:http'); let n = 0; const seen: any[] = []
  const fake = createServer((q, r) => { let t = ''; q.on('data', d => { t += d }); q.on('end', () => { seen.push(JSON.parse(t)); n++; const ev = (o: object) => r.write(`data: ${JSON.stringify(o)}\n\n`), tool = (name: string, args: object) => ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c' + n, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] }); r.writeHead(200, { 'Content-Type': 'text/event-stream' }); if (n === 1) tool('set_component', { ref: 'NOPE1', value: '1k' }); else if (n === 2) tool('set_component', { ref: 'R1', value: '2.2k' }); else if (n === 3) tool('submit_changes', { title: 'Lower R1', why: 'Test' }); else ev({ choices: [{ delta: { content: 'R1 is now 2.2k in the proposal.' }, finish_reason: 'stop' }] }); ev({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } }); r.end('data: [DONE]\n\n') }) }); await new Promise<void>(ok => fake.listen(0, '127.0.0.1', ok))
  const port = (fake.address() as any).port; await call('PUT', '/ai', { providers: [{ id: 'f', kind: 'openai', name: 'Fake', baseUrl: `http://127.0.0.1:${port}/v1` }], routes: { default: { provider: 'f', model: 'm', effort: 'low' } } })
  const val = async () => Object.values<any>((await call('GET', `/projects/${id}`)).data.project.components).find(c => c.ref === 'R1').value, was = await val(); await call('POST', `/projects/${id}/agent`, { agent: 'circuit', text: 'Lower R1' })
  let q: any; for (let i = 0; i < 80 && !q; i++) { await new Promise(k => setTimeout(k, 100)); q = (await call('GET', `/projects/${id}/proposals`)).data[0] } assert.ok(q, 'the agent must leave a proposal'); assert.equal(q.status, 'open'); assert.equal(await val(), was); assert.match(JSON.stringify(seen[1].messages), /no component called NOPE1/); assert.ok(q.before && q.after)
  assert.equal((await call('POST', `/proposals/${q.id}/decide`, { approve: true })).status, 200); assert.equal(await val(), '2.2k'); assert.equal((await call('POST', `/proposals/${q.id}/decide`, { approve: true })).status, 409)
  for (let i = 0; i < 40 && s.ai.active().length; i++) await new Promise(k => setTimeout(k, 50)); await call('PUT', '/ai', { limits: { dailyUsd: null, dailyTokens: 100, maxTurns: 5 } }); await call('POST', `/projects/${id}/agent`, { text: 'Again' }); let chat: any[] = []; for (let i = 0; i < 40 && !chat.some(m => /limit of 100 tokens/.test(m.body)); i++) { await new Promise(k => setTimeout(k, 50)); chat = (await call('GET', `/projects/${id}/chat`)).data } assert.ok(chat.some(m => /limit of 100 tokens/.test(m.body)), 'the daily limit must stop a run'); fake.close()
})
test('an MCP client can propose but not change', async () => {
  const c = spawn(process.execPath, ['--no-warnings', new URL('../packages/mcp/src/main.ts', import.meta.url).pathname], { env: { ...process.env, FIDUCIAL_DATA: dir } }); let buf = '', n = 0; const wait = new Map<number, (v: any) => void>(); c.stdout.on('data', d => { buf += d; const l = buf.split('\n'); buf = l.pop()!; for (const x of l) { const m = JSON.parse(x); wait.get(m.id)?.(m.result ?? m.error) } }); const rpc = (method: string, params: object = {}) => new Promise<any>(ok => { wait.set(++n, ok); c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n') }), use = async (name: string, a: object = {}) => { const r = await rpc('tools/call', { name, arguments: a }); return { bad: !!r.isError, text: r.content[0].text as string } }
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'tester', version: '1' } }); c.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  assert.ok((await rpc('tools/list')).tools.length > 40); assert.equal((await use('get_design')).bad, true); const p = JSON.parse((await use('list_projects')).text)[0]; await use('open_project', { id: p.id }); assert.equal((await use('add_component', { part: 'Fake:Part' })).bad, true); assert.equal((await use('add_component', { part: 'Device:LED', value: 'red' })).bad, false)
  const rev = s.store.get(id).rev, r = await use('submit_changes', { title: 'Add a light', why: 'Test' }); assert.equal(r.bad, false, r.text); assert.equal(s.store.get(id).rev, rev); assert.ok(s.store.proposals(id).some(q => q.agent === 'tester' && q.status === 'open')); c.kill()
})
test('a hosted server keeps accounts apart', async () => {
  const d2 = mkdtempSync(join(tmpdir(), 'fiducial-h-')), h = await start({ port: 0, host: '127.0.0.1', dataDir: d2, hosted: true, quiet: true }), as = (t?: string) => async (m: string, p: string, b?: unknown) => { const r = await fetch(h.url + '/api' + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, data: await r.json() as any } }
  try {
    const anon = as(); assert.equal((await anon('GET', '/session')).status, 401); assert.equal((await anon('POST', '/register', { name: 'A', handle: 'ada', password: 'short' })).status, 400); for (const n of ['ada', 'bo']) assert.equal((await anon('POST', '/register', { name: n, handle: n, password: 'correct horse' })).status, 200)
    assert.equal((await anon('POST', '/login', { handle: 'ada', password: 'wrong password' })).status, 401); const [A, B] = await Promise.all(['ada', 'bo'].map(async n => as((await anon('POST', '/login', { handle: n, password: 'correct horse', device: 'test' })).data.token)))
    const pid = (await A('POST', '/projects', { name: 'Secret' })).data.project; assert.equal((await B('GET', `/projects/${pid}`)).status, 404); await A('POST', `/projects/${pid}/members`, { handle: 'bo', role: 'reviewer' }); assert.equal((await B('GET', `/projects/${pid}`)).status, 200); assert.equal((await B('POST', `/projects/${pid}/ops`, { ops: [{ op: 'set_meta', patch: { name: 'Mine' } }] })).status, 403)
    assert.equal((await A('POST', `/projects/${pid}/publish`, { visibility: 'public' })).status, 400); await A('POST', `/projects/${pid}/publish`, { visibility: 'public', license: 'CERN-OHL-P-2.0' }); assert.equal((await B('GET', '/community')).data.length, 1); const f = (await B('POST', `/projects/${pid}/fork`, {})).data.project; assert.equal((await A('GET', `/projects/${f}`)).status, 404); assert.equal((await A('POST', '/hardware/open', { path: '/dev/ttyUSB0' })).status, 403)
  } finally { await h.close(); rmSync(d2, { recursive: true, force: true }) }
})

test('a project travels to another device and back without losing anything', async () => {
  const other = mkdtempSync(join(tmpdir(), 'fiducial-')), o = await start({ port: 0, dataDir: other, quiet: true }); let jar = ''
  const there = async (method: string, path: string, body?: unknown) => { const r = await fetch(o.url + '/api' + path, { method, headers: { ...(jar ? { Cookie: jar } : {}), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const c = r.headers.get('set-cookie'); if (c) jar = c.split(';')[0]; return { status: r.status, data: await r.json() } }
  try {
    await there('GET', '/session'); const made = (await call('POST', '/projects', { brief: 'An Arduino weather station with temperature and humidity' })).data.project
    await call('POST', `/projects/${made}/firmware/generate`, {}); await call('POST', `/projects/${made}/ops`, { ops: [{ op: 'set_meta', patch: { notes: 'Bench supply only' } }, { op: 'set_enclosure', patch: { enabled: true, wall: 2.4 } }, { op: 'add_reference', reference: { id: 'r1', title: 'SHT4x datasheet', url: 'https://sensirion.com/sht4x', note: '', components: [] } }] })
    await call('POST', `/projects/${made}/layout`, { mode: 'full', seed: 1 }); const mine = (await call('GET', `/projects/${made}`)).data.project, same = (p: Record<string, unknown>) => { const { rev: _, updated: __, ...x } = p; void _; void __; return x }
    const first = await there('PUT', `/sync/${made}`, { project: mine, from: 'Phone' }); assert.equal(first.data.rev, 1, first.data.error); assert.deepEqual(same((await there('GET', `/projects/${made}`)).data.project), same(mine))
    assert.deepEqual((await there('GET', '/sync')).data.map((p: { id: string; rev: number }) => [p.id, p.rev]), [[made, 1]])
    assert.equal((await there('PUT', `/sync/${made}`, { project: { ...mine, name: 'Renamed' }, base: 1, from: 'Phone' })).data.rev, 2); assert.equal((await there('PUT', `/sync/${made}`, { project: mine, base: 1 })).status, 409, 'an old copy never replaces a newer one')
    const copy = await there('POST', '/projects/import', { project: mine }); assert.equal(copy.status, 200, copy.data.error); const got = same((await there('GET', `/projects/${copy.data.project}`)).data.project); assert.deepEqual({ ...got, id: made }, same(mine), 'a routed project file opens again')
    const bad = structuredClone(mine); bad.nets[Object.keys(bad.nets)[0]].pins.push(['nothing', '1']); assert.notEqual((await there('PUT', `/sync/${made}`, { project: bad, base: 2 })).status, 200); assert.equal((await there('GET', `/projects/${made}`)).data.project.rev, 2)
  } finally { await o.close(); rmSync(other, { recursive: true, force: true }) }
})
