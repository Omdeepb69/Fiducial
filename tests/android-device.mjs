// Installs an APK on the connected phone or emulator, pairs it and walks through it: node tests/android-device.mjs <app.apk> [folder for screenshots]
// For an emulator only: a real phone does not know the address 10.0.2.2.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const [apk, folder = 'shots'] = process.argv.slice(2), shots = resolve(folder), dir = mkdtempSync(join(tmpdir(), 'fiducial-')), APP = 'app.fiducial', BOARD = /^(Board of )?Arduino weather station$/, wait = ms => new Promise(r => setTimeout(r, ms)); mkdirSync(shots, { recursive: true }); process.env.FIDUCIAL_COMPANION_PORT = '17544'
const adb = (...a) => { const r = spawnSync('adb', a, { maxBuffer: 1 << 28, timeout: 120000 }); if (r.status !== 0) throw Error(`adb ${a.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout }, sh = c => adb('shell', c).toString()
const shot = n => writeFileSync(join(shots, n + '.png'), adb('exec-out', 'screencap', '-p'))
/** How much of the middle of the screen is not background. The first 16 bytes of a raw capture are its size and format. */
const drawn = raw => { const w = raw.readUInt32LE(0), h = raw.readUInt32LE(4), at = raw.length - w * h * 4, px = (x, y) => raw.readUInt32LE(at + (y * w + x) * 4), y1 = Math.round(h * 0.2), y2 = Math.round(h * 0.85), ground = px(8, y1); let n = 0, all = 0; for (let y = y1; y < y2; y += 4) for (let x = 8; x < w - 8; x += 4) { all++; if (px(x, y) !== ground) n++ } return n / all }
const shows = async (name, least) => { let part = 0; for (let i = 0; i < 25 && part < least; i++) { part = drawn(adb('exec-out', 'screencap')); if (part < least) await wait(1000) } shot(name); assert.ok(part >= least, `${name} is ${Math.round(part * 100)}% drawn, expected at least ${least * 100}%`) }
const nodes = () => { try { sh('uiautomator dump /sdcard/ui.xml') } catch { return [] } return [...sh('cat /sdcard/ui.xml').matchAll(/<node [^>]*>/g)].map(m => { const at = k => new RegExp(` ${k}="([^"]*)"`).exec(m[0])?.[1] ?? '', b = at('bounds').match(/\d+/g)?.map(Number) ?? [0, 0, 0, 0]; return { text: at('text'), desc: at('content-desc'), x: (b[0] + b[2]) >> 1, y: (b[1] + b[3]) >> 1, h: b[3] - b[1] } }) }
const find = async (want, secs = 40) => { const ok = n => typeof want === 'string' ? n.text === want || n.desc === want : want.test(n.text) || want.test(n.desc); let all = []; for (let i = 0; i < secs; i++) { all = nodes(); const hit = all.filter(n => n.h > 0).find(ok); if (hit) return hit; await wait(1000) } shot('failed'); throw Error(`${want} is not on the screen. There is: ${all.map(n => n.text || n.desc).filter(Boolean).join(' | ')}`) }
/** Moves down a long page until something is in view. */
const reach = async want => { await wait(1000); for (let i = 0; i < 10; i++) { if (nodes().some(n => n.text === want && n.h > 20)) break; sh('input swipe 500 1700 500 900 300'); await wait(900) } return find(want, 3) }
const tap = async (want, secs) => { const n = await find(want, secs); sh(`input tap ${n.x} ${n.y}`); await wait(1200) }
// The connection screen is short enough to stay above the keyboard. Closing it between fields keeps the positions right.
const type = async (field, text) => { const box = () => nodes().find(n => n.desc === field); await find(field); const n = box(); assert.ok(n, `there is no field called ${field}`); sh(`input tap ${n.x} ${n.y}`); await wait(1200); sh(`input text '${text}'`); await wait(800); assert.ok(nodes().some(n => n.text === text), `${field} did not take the text`); if (/mInputShown=true/.test(sh('dumpsys input_method'))) { sh('input keyevent 4'); await wait(800) } }
const alive = () => { assert.ok(sh(`pidof ${APP} || true`).trim(), `the app stopped:\n${adb('logcat', '-d', '-b', 'crash').toString().slice(-4000)}`) }
const { start } = await import('../packages/server/src/server.ts'), s = await start({ port: 0, dataDir: dir, quiet: true })
const r0 = await fetch(s.url + '/api/session'), cookie = r0.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), api = async (p, body) => { const r = await fetch(s.url + '/api' + p, { method: 'POST', headers: { cookie, origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(body) }), d = await r.json(); if (!r.ok) throw Error(`${p}: ${d.error}`); return d }
try {
  const { project } = await api('/projects', { brief: 'An Arduino weather station with temperature and humidity' }); await api(`/projects/${project}/layout`, { mode: 'full' }); await api(`/projects/${project}/recompose`, { brief: 'An Arduino weather station with temperature, humidity and a buzzer' }); await api('/companion', { on: true }); const { code } = await api('/pair/start', { scopes: ['read', 'approve', 'edit'] })
  adb('install', '-r', resolve(apk)); adb('logcat', '-c'); sh(`am start -W -n ${APP}/.MainActivity`); await find('Pair with your computer', 60); shot('1-connect')
  await type('Address', '10.0.2.2:17544'); await type('Code', code); await tap('Pair'); await find('Your boards', 40); await find(BOARD); await wait(2500); shot('2-boards'); alive()
  // Closing and opening it again shows that the phone's key store kept the connection.
  sh(`am force-stop ${APP}`); sh(`am start -W -n ${APP}/.MainActivity`); await find('Your boards', 60); await tap(BOARD); await find('Circuit'); await wait(2500); shot('3-circuit')
  await tap('Board'); await shows('4-board', 0.15); await tap('3D'); await find(/published model/, 60); await shows('5-3d', 0.1); await tap('Board'); await wait(1000); await tap('3D'); await find(/published model/, 60); await shows('5-3d-again', 0.1); alive(); await tap(/^Review/); shot('6-review'); await reach('Approve'); await tap('Approve'); await find(/Nothing is waiting/); alive()
  const now = await fetch(`${s.url}/api/projects/${project}/proposals`, { headers: { cookie } }).then(r => r.json()); assert.ok(now.some(q => q.status === 'approved'), 'the approval did not arrive'); assert.equal(adb('logcat', '-d', '-b', 'crash').toString().includes(APP), false, 'Android recorded a crash')
  console.log('Installed, paired, reopened, drew the board and approved a change')
} catch (e) { try { shot('failed'); nodes(); writeFileSync(join(shots, 'failed.xml'), sh('cat /sdcard/ui.xml')); console.error(adb('logcat', '-d', '-b', 'crash').toString().slice(-4000)) } catch { /* the first error matters more */ } throw e } finally { await s.close(); rmSync(dir, { recursive: true, force: true }) }
process.exit(0)
