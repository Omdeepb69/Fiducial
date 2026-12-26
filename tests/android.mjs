// Runs the Android app's screens against a real server, without a phone: node tests/android.mjs [folder for screenshots]
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = resolve(fileURLToPath(import.meta.url), '../..'), shots = resolve(process.argv[2] ?? join(tmpdir(), 'fiducial-android')), dir = mkdtempSync(join(tmpdir(), 'fiducial-')); process.env.FIDUCIAL_COMPANION_PORT = '17544'
const { start } = await import('../packages/server/src/server.ts'), s = await start({ port: 0, dataDir: dir, quiet: true })
const r0 = await fetch(s.url + '/api/session'), cookie = r0.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), api = async (p, body) => { const r = await fetch(s.url + '/api' + p, { method: 'POST', headers: { cookie, origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(body) }), d = await r.json(); if (!r.ok) throw Error(`${p}: ${d.error}`); return d }
let status = 1
try {
  const [a, b] = await Promise.all(['Build me an ESP32-based environmental monitoring device with temperature, humidity, CO2 sensing, a small display and battery power', 'An Arduino weather station with temperature and humidity'].map(async brief => { const p = (await api('/projects', { brief })).project; await api(`/projects/${p}/layout`, { mode: 'full' }); await api(`/projects/${p}/firmware/generate`, {}); return p }))
  await api(`/projects/${b}/recompose`, { brief: 'An Arduino weather station with temperature, humidity and a buzzer' }); await api(`/projects/${a}/comments`, { body: 'Is the CO2 sensor far enough from the regulator?' }); await api('/companion', { on: true }); const { code } = await api('/pair/start', { scopes: ['read', 'approve', 'edit', 'hardware'] })
  // The server lives in this process, so Gradle has to run without blocking it.
  const { spawn } = await import('node:child_process'); status = await new Promise(ok => spawn('./gradlew', [':app:testDebugUnitTest', '--console=plain', '-q', `-Pfiducial.port=17544`, `-Pfiducial.code=${code}`, `-Pfiducial.shots=${shots}`, ...(process.env.FIDUCIAL_BUILD_ROOT ? [`-PbuildRoot=${process.env.FIDUCIAL_BUILD_ROOT}`] : [])], { cwd: join(root, 'apps/android'), stdio: 'inherit', env: { ...process.env, ANDROID_HOME: process.env.ANDROID_HOME ?? join(homedir(), 'Android/Sdk') } }).on('exit', c => ok(c ?? 1)))
} finally { await s.close(); rmSync(dir, { recursive: true, force: true }) }
console.log(status ? 'The Android tests failed' : `The Android tests passed. Screenshots: ${shots}`); process.exit(status)
