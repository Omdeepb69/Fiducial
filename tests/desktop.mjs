// Starts a packaged desktop app and designs a board in it: node tests/desktop.mjs <program> [screenshot.png]
import { spawn, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const [program, shot] = process.argv.slice(2), dir = mkdtempSync(join(tmpdir(), 'fiducial-app-')), port = '4655', url = `http://127.0.0.1:${port}`, wait = ms => new Promise(r => setTimeout(r, ms))
const want = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version, env = { ...process.env, PORT: port, FIDUCIAL_DATA: join(dir, 'data'), FIDUCIAL_CACHE: join(dir, 'cache'), FIDUCIAL_COMPANION_PORT: '17655' }
const launch = more => { const p = spawn(program, [], { env: { ...env, ...more }, stdio: 'inherit' }); p.done = new Promise((ok, no) => { p.on('exit', (code, signal) => ok(code ?? signal)); p.on('error', no) }); return p }
const stop = async p => { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F']); else p.kill('SIGTERM'); await Promise.race([p.done, wait(15000)]) }
const app = launch({})
try {
  let status; for (let i = 0; i < 90 && !status; i++) { assert.equal(app.exitCode, null, 'the app closed while starting'); await wait(1000); status = await fetch(url + '/api/status').then(r => r.json()).catch(() => undefined) }
  assert.ok(status, 'the app did not start in 90 seconds'); assert.equal(status.version, want)
  const page = await fetch(url).then(r => r.text()), script = /src="(\/assets\/[^"]+\.js)"/.exec(page); assert.ok(script, 'the interface is missing'); assert.equal((await fetch(url + script[1])).status, 200)
  const s = await fetch(url + '/api/session'), cookie = s.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), call = async (method, path, body) => { const r = await fetch(url + '/api' + path, { method, headers: { cookie, origin: url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); if (!r.ok) throw Error(`${path}: ${r.status} ${await r.text()}`); return r }
  const { project } = await (await call('POST', '/projects', { brief: 'An Arduino weather station with temperature and humidity' })).json(); await call('POST', `/projects/${project}/layout`, { mode: 'full' }); await call('POST', `/projects/${project}/firmware/generate`, {})
  const checks = await (await call('GET', `/projects/${project}/checks`)).json(); assert.equal(checks.drc.routed, checks.drc.total); assert.equal([...checks.erc, ...checks.drc.findings].filter(f => f.severity === 'error').length, 0)
  const sim = await (await call('POST', `/projects/${project}/simulate`, { setup: { id: 't', name: 't', kind: 'op', params: {}, probes: [] } })).json(), rail = sim.result.op['+3V3']; assert.ok(rail > 3.2 && rail < 3.4, `+3V3 is ${rail}`)
  const zip = Buffer.from(await (await call('GET', `/projects/${project}/export/gerbers`)).arrayBuffer()); assert.equal(zip.subarray(0, 2).toString(), 'PK'); const parts = await (await call('GET', '/parts?q=SHT40')).json(); assert.ok(parts.length)
  await call('GET', '/hardware'); console.log(`Fiducial ${want}: designed, routed, simulated and exported a board`); await stop(app)
  if (shot) { const again = launch({ FIDUCIAL_SCREENSHOT: resolve(shot), FIDUCIAL_OPEN: `/p/${project}` }), end = await Promise.race([again.done, wait(90000).then(() => 'timeout')]); if (end === 'timeout') await stop(again); assert.equal(end, 0, `the window ended with ${end}`); assert.ok(statSync(shot).size > 15000, 'the window is empty'); console.log('The window opened with the board in it') }
} finally { if (app.exitCode === null && app.signalCode === null) await stop(app); await wait(1000); try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows may still hold a file */ } }
process.exit(0)
