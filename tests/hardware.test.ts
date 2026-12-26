import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hardware } from '../packages/server/src/hardware.ts'
import { Builder, findTool } from '../packages/server/src/build.ts'
import { runBench } from '../packages/server/src/vbench.ts'
import { from } from './util.ts'
import { applyOps } from '../packages/core/src/ops.ts'
import { generateFirmware } from '../packages/core/src/firmware.ts'

const python = findTool('python3'), pause = (ms: number) => new Promise(r => setTimeout(r, ms))
test('a serial port streams lines, plots numbers and carries what is sent', { skip: process.platform !== 'linux' || !python }, async () => {
  // A pseudo terminal stands in for a board: it prints readings and answers "ping".
  const board = spawn(python!, ['-u', '-c', 'import os,pty,tty,time,select\nm,s=pty.openpty();tty.setraw(s);print(os.ttyname(s),flush=True)\nn=0\nwhile n<200:\n    r,_,_=select.select([m],[],[],0.05)\n    if r and b"ping" in os.read(m,100): os.write(m,b"pong\\r\\n")\n    os.write(m,("{\\"temp\\":%.1f}\\r\\n"%(20+n*0.1)).encode());n+=1\n'])
  const path = await new Promise<string>(ok => board.stdout.once('data', d => ok(String(d).trim()))), seen: string[] = [], hw = new Hardware(e => { for (const l of (e as { lines?: { text: string }[] }).lines ?? []) seen.push(l.text) })
  try { await hw.open(path, 115200); await pause(500); await hw.send('ping\n'); await pause(500); assert.ok(seen.includes('pong'), `heard ${seen.slice(0, 5)}`); assert.ok(seen.some(l => l.startsWith('{"temp":'))); const t = hw.telemetry(); assert.ok(t.temp.length > 3); assert.ok(t.temp.at(-1)!.v > t.temp[0].v); await hw.close(); assert.equal(hw.state().open, false) } finally { board.kill() }
})
const cache = process.env.FIDUCIAL_CACHE ?? join(homedir(), '.cache/fiducial'), avr = existsSync(join(cache, 'arduino')) || !!findTool('arduino-cli')
test('generated firmware compiles and reads its virtual sensors', { skip: !avr }, async () => {
  const d = from('An Arduino air monitor with CO2, temperature and humidity'), p = { ...applyOps(d, generateFirmware(d)), id: 'test' }, dir = mkdtempSync(join(tmpdir(), 'fiducial-build-'))
  try { const b = new Builder(dir, join(cache, 'arduino')), r = await b.build(p, () => {}); assert.ok(r.ok, r.log.slice(-800)); assert.ok(r.flash!.used < r.flash!.max); const o = await runBench(b.hex(p.id)!, { temperatureC: 31, humidityPct: 60, co2Ppm: 1234 }, { mhz: 8, ms: 9000, addresses: [0x44, 0x62, 0x3C] }); assert.match(o.serial, /31\.\d/); assert.match(o.serial, /1234/) } finally { rmSync(dir, { recursive: true, force: true }) }
})
