import { stemCells, symbolCells, GRID as STEP } from '../packages/core/src/schematic.ts'
import { footprintPrims } from '../packages/core/src/scene.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { lib, from, circuit, FLAGSHIP } from './util.ts'
import { applyOps, OpError } from '../packages/core/src/ops.ts'
import { runErc, powerTree } from '../packages/core/src/erc.ts'
import { interpretBrief } from '../packages/core/src/compose.ts'
import { parseValue } from '../packages/core/src/units.ts'
import { schematicScene, place } from '../packages/core/src/schematic.ts'
import { firmwareDrift, generateFirmware, mcuPins, syncPins } from '../packages/core/src/firmware.ts'
import { decodeCan, decodeI2c, decodeSpi, decodeUart, parseLogicCsv, parseVcd, type Channel } from '../packages/core/src/decode.ts'
import { currentCapacity, microstrip } from '../packages/core/src/signal.ts'
import { schematicPrims } from '../packages/core/src/scene.ts'

const near = (a: number, b: number, rel: number) => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel, `${a} is not within ${rel * 100}% of ${b}`)
const wave = (bits: number[], dt: number, name = 'D0'): Channel => { const edges: Channel['edges'] = [{ t: 0, v: bits[0] as 0 }]; bits.forEach((b, i) => { if (i && b !== bits[i - 1]) edges.push({ t: i * dt, v: b as 0 }) }); return { name, edges } }

test('values parse the ways engineers write them', () => { for (const [s, v] of [['4k7', 4700], ['100n', 1e-7], ['2R2', 2.2], ['1M', 1e6], ['10uF', 1e-5], ['0.1', 0.1], ['5.1k', 5100]] as const) near(parseValue(s), v, 1e-9) })
test('the library returns real parts and nothing for an invented one', () => { assert.ok(lib.search('SHT4').some(p => p.id === 'Sensor_Humidity:SHT4x')); assert.equal(lib.part('Sensor:SuperMagic9000'), undefined) })
test('a brief becomes a schematic with no electrical errors', () => { const p = from(FLAGSHIP); assert.deepEqual(runErc(p).filter(f => f.severity === 'error'), []); assert.ok(Object.keys(p.components).length > 30); assert.ok(Object.values(p.components).some(c => /SCD4/.test(c.part))) })
test('a brief says what it cannot build', () => assert.ok(interpretBrief('An ESP32 board with a LoRa radio and temperature sensing').unsupported.length > 0))
for (const [name, brief] of [['RP2040', 'RP2040 board with a display and a button'], ['CAN', 'ESP32 CAN bus node with temperature'], ['Arduino', 'Arduino weather station with temperature and a barometer'], ['motor', 'Arduino robot with motors and an IMU']]) test(`${name} design has no electrical errors`, () => assert.deepEqual(runErc(from(brief)).filter(f => f.severity === 'error').map(f => f.title), []))

test('ERC catches a rail shorted to a second driver, a missing ground and an address clash', () => {
  const p = from(FLAGSHIP), sht = Object.values(p.components).find(c => /SHT4/.test(c.part))!, gnd = p.parts[sht.part].pins.find(q => /VSS|GND/.test(q.name))!
  assert.ok(runErc(applyOps(p, [{ op: 'disconnect', pins: [[sht.id, gnd.num]] }])).some(f => f.severity === 'error' && f.components?.includes(sht.id)))
  const twin = applyOps(p, [{ op: 'add_component', part: p.parts[sht.part], component: { ...sht, id: 'twin', ref: 'U99' } }, ...Object.values(p.nets).flatMap(n => n.pins.filter(q => q[0] === sht.id).map(q => ({ op: 'connect' as const, net: n.name, pins: [['twin', q[1]] as [string, string]] })))])
  assert.ok(runErc(twin).some(f => /address/i.test(f.title + f.detail)), 'two sensors at one address must be reported')
})
test('a part with no rating on file is reported as unknown, not as fine', () => { const p = from('RP2040 board with a display and a button'); assert.ok(powerTree(p).some(r => r.unknown.length) || runErc(p).some(f => f.severity === 'unknown')) })
test('edits are pure and invalid edits are refused', () => { const p = from(FLAGSHIP), s = JSON.stringify(p); applyOps(p, [{ op: 'remove_component', id: Object.keys(p.components)[0] }]); assert.equal(JSON.stringify(p), s); assert.throws(() => applyOps(p, [{ op: 'remove_component', id: 'nope' }]), OpError) })
test('drawn wires only ever touch pins of their own net', () => { const p = from(FLAGSHIP), at = new Map<string, string>(); for (const n of Object.values(p.nets)) for (const [c, k] of n.pins) { const x = p.components[c], q = p.parts[x.part].pins.find(z => z.num === k)!, w = place(x, q); at.set(w.x.toFixed(2) + ',' + w.y.toFixed(2), n.id) } let ends = 0; for (const w of schematicScene(p).wires) for (const e of [w.pts[0], w.pts[w.pts.length - 1]]) { const n = at.get(e.x.toFixed(2) + ',' + e.y.toFixed(2)); if (n) { ends++; assert.equal(n, w.net) } } assert.ok(ends > 20) })
test('the flat scene holds only finite numbers', () => { const s = schematicPrims(from(FLAGSHIP)); assert.ok(s.prims.length > 300); assert.ok(!/NaN|null/.test(JSON.stringify(s.prims))) })

test('moving a GPIO in the schematic names the affected firmware lines', () => {
  let p = from('Arduino weather station with temperature and a status light'); p = applyOps(p, generateFirmware(p)); assert.equal(firmwareDrift(p).drift.length, 0)
  const m = mcuPins(p)!, s = m.pins.find(x => x.signal === 'STATUS')!, free = m.info, target = p.parts[p.components[m.componentId].part].pins.find(q => q.name === 'PD7' || q.name.startsWith('PD7'))!; assert.ok(free && target)
  p = applyOps(p, [{ op: 'disconnect', pins: [[m.componentId, s.pin]] }, { op: 'connect', net: 'STATUS', pins: [[m.componentId, target.num]] }])
  const d = firmwareDrift(p); assert.equal(d.drift.length, 1); assert.equal(d.drift[0].now, '7'); assert.ok(d.drift[0].uses.some(u => u.file === 'src/main.cpp'))
  assert.equal(firmwareDrift(applyOps(p, syncPins(p))).drift.length, 0)
})

test('UART bytes decode, and a wrong stop bit is flagged', () => { const byte = (v: number, stop = 1) => [0, ...Array.from({ length: 8 }, (_, i) => v >> i & 1), stop], c = wave([1, 1, 1, ...byte(0x48), ...byte(0x69), 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 1 / 9600), r = decodeUart(c, { end: 40 / 9600 }); assert.equal(r.baud, 9600); assert.deepEqual(r.frames.map(f => f.value), [0x48, 0x69]); assert.ok(decodeUart(wave([1, 1, ...byte(0x41, 0), 1, 1, 1, 1], 1 / 9600), { baud: 9600, end: 1 }).frames[0].error) })
test('I2C decodes addresses, data and a missing answer', () => {
  const d: number[] = [1, 1, 0], c: number[] = [1, 1, 1]; const bit = (b: number) => { d.push(b, b, b); c.push(0, 1, 0) }, byte = (v: number, ack: number) => { for (let i = 7; i >= 0; i--) bit(v >> i & 1); bit(ack) }; c.push(0); d.push(0); byte(0x44 << 1, 0); byte(0xFD, 0); d.push(0, 0, 1); c.push(0, 1, 1); d.push(1, 0); c.push(1, 1); c.push(0); d.push(0); byte(0x3C << 1, 1); d.push(0, 0, 1); c.push(0, 1, 1)
  const f = decodeI2c(wave(d, 1e-6), wave(c, 1e-6), { 0x44: 'U5' }); assert.deepEqual(f.map(x => x.kind), ['start', 'address', 'data', 'stop', 'start', 'address', 'stop']); assert.match(f[1].text, /0x44 U5/); assert.equal(f[2].value, 0xFD); assert.ok(f[5].error)
})
test('SPI mode 0 decodes both directions', () => { const s: number[] = [0], o: number[] = [0], i: number[] = [0]; for (let k = 7; k >= 0; k--) { s.push(0, 1); o.push(0x9F >> k & 1, 0x9F >> k & 1); i.push(0xEF >> k & 1, 0xEF >> k & 1) } assert.match(decodeSpi(wave(s, 1e-6), wave(o, 1e-6), wave(i, 1e-6))[0].text, /0x9F.*0xEF/) })
test('a stuffed CAN frame decodes and its CRC is checked', () => {
  const frame = (flip = false) => { const b = [0]; const put = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) b.push(v >> i & 1) }; put(0x100, 11); b.push(0, 0, 0); put(2, 4); put(0x00, 8); put(0xFF, 8); let crc = 0; for (const x of b) { const k = x ^ (crc >> 14 & 1); crc = crc << 1 & 0x7FFF; if (k) crc ^= 0x4599 } put(flip ? crc ^ 1 : crc, 15); const out: number[] = []; let run = 0, last = -1; for (const x of b) { out.push(x); if (x === last) run++; else { run = 1; last = x } if (run === 5) { out.push(1 - x); last = 1 - x; run = 1 } } return [...Array(12).fill(1), ...out, 1, 0, 1, ...Array(12).fill(1)] }
  const a = frame(), f = decodeCan(wave(a, 2e-6), 500000, a.length * 2e-6); assert.equal(f.length, 1); assert.match(f[0].text, /^0x100 \[2\] 00 FF$/); const b = frame(true); assert.ok(decodeCan(wave(b, 2e-6), 500000, b.length * 2e-6)[0].error)
})
test('VCD and CSV captures load', () => { const v = parseVcd('$timescale 1 us $end\n$var wire 1 ! SDA $end\n$enddefinitions $end\n#0\n1!\n#10\n0!\n#20\n1!\n'); assert.deepEqual(v.channels[0].edges.map(e => e.v), [1, 0, 1]); near(v.end, 20e-6, 1e-9); assert.equal(parseLogicCsv('Time,SCL\n0,1\n0.5,0\n').channels[0].edges.length, 2) })
test('transmission line and current formulas match published values', () => { near(microstrip(3.0, 1.6, 4.4, 0.035).z0, 50, 0.04); near(currentCapacity(1, 0.035, 10, true), 2.4, 0.05) })
test('a loose resistor is not a finished circuit', () => assert.ok(runErc(circuit([['R1', 'Device:R', '1k']], {})).length > 0))
test('a footprint drawing puts every pad where the footprint says', () => {
  for (const id of ['Sensor_Humidity:Sensirion_DFN-4_1.5x1.5mm_P0.8mm_SHT4x_NoCentralPad', 'Package_QFP:TQFP-32_7x7mm_P0.8mm', 'Connector_USB:USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal']) {
    const f = lib.footprint(id)!, drawn = footprintPrims(f).filter(q => q.role.startsWith('pad:')); assert.equal(drawn.length, f.pads.length)
    f.pads.forEach((pad, i) => { const p = drawn[i].pts!, xs = p.filter((_, k) => k % 2 === 0), ys = p.filter((_, k) => k % 2 === 1), turned = Math.abs(Math.round(pad.rot / 90)) % 2 === 1; near((Math.min(...xs) + Math.max(...xs)) / 2, pad.x, 0.02); near((Math.min(...ys) + Math.max(...ys)) / 2, pad.y, 0.02); if (pad.rot % 90 === 0) near(Math.max(...xs) - Math.min(...xs), turned ? pad.h : pad.w, 0.02) })
  }
})
test('no wire is drawn through a pin, a supply or a ground symbol', () => {
  for (const brief of [FLAGSHIP, 'A CAN bus relay board with an RP2040', 'An Arduino weather station with temperature and humidity']) {
    const pr = from(brief), sc = schematicScene(pr), cell = (x: number, y: number) => Math.round(x / STEP) + ',' + Math.round(y / STEP), over = new Map<string, string>()
    for (const q of sc.power) for (const t of symbolCells(q.name, q.x, q.y, q.dir, q.ground)) over.set(cell(t.x, t.y), q.name)
    for (const c of Object.values(pr.components)) if (c.sheet === 'main') for (const q of pr.parts[c.part].pins) if (!q.hidden) for (const t of stemCells(c, q)) over.set(cell(t.x, t.y), c.ref)
    assert.ok(sc.wires.length > 3)
    for (const w of sc.wires) for (let i = 1; i < w.pts.length; i++) { const a = w.pts[i - 1], b = w.pts[i], n = Math.round((Math.abs(a.x - b.x) + Math.abs(a.y - b.y)) / STEP); for (let k = i === 1 ? 1 : 0; k < n; k++) assert.equal(over.get(cell(a.x + (b.x - a.x) * k / n, a.y + (b.y - a.y) * k / n)), undefined, `${w.net} in ${brief}`) }
  }
})
