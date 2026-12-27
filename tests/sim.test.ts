import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { circuit, from, FLAGSHIP } from './util.ts'
import { runErc } from '../packages/core/src/erc.ts'
import { Pool } from '../packages/server/src/pool.ts'
const pool = new Pool(3, new URL('../packages/server/src/worker.ts', import.meta.url)); after(() => pool.close())
const near = (a: number, b: number, rel: number) => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel, `${a} is not within ${rel * 100}% of ${b}`)
const setup = (kind: 'op' | 'tran' | 'ac' | 'dc', params: Record<string, string>, probes: string[] = []) => ({ setup: { id: 's', name: 's', kind, params, probes } })
const rc = circuit([['R1', 'Device:R', '1k', 5], ['C1', 'Device:C', '100n', 10], ['V1', 'Simulation_SPICE:VSIN', 'SIN(0 1 1k)']], { IN: [['V1', '1'], ['R1', '1']], OUT: [['R1', '2'], ['C1', '1']], GND: [['V1', '2'], ['C1', '2']] })
test('RC low-pass corner matches theory', async () => { const r = await pool.run('simulate', rc, setup('ac', { from: '10', to: '1meg' }, ['OUT'])); near(r.measurements.OUT.f3db, 1 / (2 * Math.PI * 1e3 * 1e-7), 0.02) })
test('divider operating point is exact', async () => { const p = circuit([['V1', 'Simulation_SPICE:VDC', '5'], ['R1', 'Device:R', '10k'], ['R2', 'Device:R', '15k']], { IN: [['V1', '1'], ['R1', '1']], MID: [['R1', '2'], ['R2', '1']], GND: [['V1', '2'], ['R2', '2']] }); near((await pool.run('simulate', p, setup('op', {}))).result.op!.MID, 3, 1e-3) })
test('Monte Carlo is repeatable and stays within the tolerances', async () => { const run = () => pool.run('simulate', rc, { ...setup('ac', { from: '10', to: '1meg' }, ['OUT']), monteCarlo: { runs: 40, seed: 3 } }), [a, b] = await Promise.all([run(), run()]), s = a.spread!.find(x => x.metric === 'f3db')!; assert.deepEqual(s.values, b.spread!.find(x => x.metric === 'f3db')!.values); assert.ok(s.min > 1591 / 1.05 / 1.1 * 0.97 && s.max < 1591 / 0.95 / 0.9 * 1.03) })
test('a sweep returns one curve per value', async () => { const r = await pool.run('simulate', rc, { ...setup('ac', { from: '10', to: '1meg' }, ['OUT']), sweep: { ref: 'R1', values: [500, 1000, 2000] } }); assert.equal(r.family!.length, 3) })
test('the flagship board powers up in simulation at 3.3 V', async () => { const r = await pool.run('simulate', from(FLAGSHIP), setup('op', {})); near(r.result.op!['+3V3'], 3.3, 0.02); assert.ok(r.approximations.length > 0) })
test('slow nets are settled at rest, and an RGB light gets a supply it can use', async () => {
  for (const brief of ['A balancing robot with ESP32-S3, two motors, a motion sensor, an RGB light, a buzzer, a button and a battery', 'An ESP32 lamp with an RGB light and a button, powered from USB']) {
    const p = from(brief), r = await pool.run('simulate', p, setup('op', {})), op = r.result.op!; near(op.EN, op['+3V3'], 0.001); near(op.USER, op['+3V3'], 0.001); if ('VBAT' in op) near(op.VBAT_SENSE, op.VBAT / 2, 0.001)
    assert.ok(!r.approximations.some(a => /could not solve/.test(a)), 'ngspice had to guess'); const led = Object.values(p.components).find(c => c.value === 'WS2812B')!, vdd = Object.values(p.nets).find(n => n.pins.some(q => q[0] === led.id && p.parts[led.part].pins.find(x => x.num === q[1])!.name === 'VDD'))!
    assert.ok(vdd.volts! >= 3.5 && vdd.volts! <= 5.3, `${vdd.name} is ${vdd.volts} V`); assert.deepEqual(runErc(p).filter(f => f.severity === 'error').map(f => f.title), [])
  }
})
