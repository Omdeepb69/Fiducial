import test from 'node:test'
import assert from 'node:assert/strict'
import { compose, interpretBrief } from '../packages/core/src/compose.ts'
import { readCommand, score, type Command } from '../packages/core/src/command.ts'
import { applyOps, findComponent } from '../packages/core/src/ops.ts'
import type { Project } from '../packages/core/src/types.ts'
import { PartLibrary } from '../packages/server/src/library.ts'
import { tasks } from '../packages/server/src/tasks.ts'

const lib = new PartLibrary(new URL('../data/library.sqlite', import.meta.url).pathname)
const fresh = () => ({ ...compose(interpretBrief('An Arduino thermometer with temperature and humidity').spec, lib).project })
const laid = await (async () => { const p = fresh(), v = await tasks.layout(p, {}, () => {}); return applyOps(p, v.ops) })()
const run = (p: Project, line: string, picked?: string[]) => { const c = readCommand(p, line, picked); assert.ok(c && 'ops' in c, `"${line}" gave ${JSON.stringify(c)}`); return applyOps(p, c.ops) }
const at = (p: Project, ref: string) => findComponent(p, ref)!

test('typed commands move, turn, align and change parts', () => {
  let p = run(laid, 'move U2 to 12, 14'); assert.deepEqual([at(p, 'U2').board!.x, at(p, 'U2').board!.y], [12, 14])
  p = run(p, 'nudge u2 0.5 -1'); assert.deepEqual([at(p, 'U2').board!.x, at(p, 'U2').board!.y], [12.5, 13])
  p = run(p, 'rotate', [at(p, 'U2').id]); assert.equal(at(p, 'U2').board!.rot, (at(laid, 'U2').board!.rot + 90) % 360)
  p = run(p, 'flip R1'); assert.equal(at(p, 'R1').board!.side, 'B')
  p = run(p, 'align y R2 R3 R4'); assert.equal(new Set(['R2', 'R3', 'R4'].map(r => at(p, r).board!.y)).size, 1)
  p = run(p, 'R1 = 4.7k'); assert.equal(at(p, 'R1').value, '4.7k'); p = run(p, 'set R2 R3 10k'); assert.equal(at(p, 'R3').value, '10k')
  p = run(p, 'rename R1 R99'); assert.ok(at(p, 'R99')); p = run(p, 'delete R99'); assert.ok(!findComponent(p, 'R99'))
  p = run(p, 'lock U2'); assert.equal(at(p, 'U2').board!.locked, true); p = run(p, 'unlock U2'); assert.ok(!at(p, 'U2').board!.locked)
})
test('typed commands join pins and change the board', () => {
  let p = run(laid, 'connect R1.1 R2.1 as TEST'); const n = Object.values(p.nets).find(x => x.name === 'TEST')!; assert.ok(['R1', 'R2'].every(r => n.pins.some(q => q[0] === at(p, r).id)))
  p = run(p, 'disconnect R1.1'); assert.ok(!Object.values(p.nets).find(x => x.name === 'TEST')!.pins.some(q => q[0] === at(p, 'R1').id))
  const w = p.board.outline.w; p = run(p, `size ${w + 10} 60`); assert.equal(p.board.outline.w, w + 10); assert.ok(p.board.holes.some(h => Math.abs(h.x - (w + 10 - 3.5)) < 0.01 && Math.abs(h.y - 56.5) < 0.01), 'the corner hole did not follow its corner')
  p = run(p, 'hole 20 20 2.5'); assert.equal(p.board.holes.at(-1)!.d, 2.5); p = run(p, 'unroute'); assert.equal(p.board.tracks.length, 0); p = run(p, 'pour GND F.Cu'); assert.equal(p.board.zones.at(-1)!.layer, 'F.Cu')
  assert.equal(run(p, 'layers 4').board.stack.filter(l => l.kind === 'copper').length, 4)
})
test('sentences go to an agent, and a broken command says what is missing', () => {
  for (const s of ['move the regulator away from the sensor', 'make the board waterproof', 'add a second temperature sensor on the same bus please', 'route the USB lines as a pair with short stubs', 'show me why the regulator gets hot', 'connect the sensor to the battery instead']) assert.equal(readCommand(laid, s), undefined, s)
  for (const s of ['move U2', 'rotate Z99', 'delete R1 Z9', 'set Z9 10k', 'rotate', 'size 1 1', 'show Z9', 'export cake', 'Q9 = 4']) { const c = readCommand(laid, s); assert.ok(c && 'error' in c, s) }
  const want: [string, Command][] = [['optimize smaller', { act: 'optimize', goal: 'small' }], ['optimise for fewer vias', { act: 'optimize', goal: 'vias' }], ['add SHT40', { act: 'add', query: 'SHT40' }], ['export kicad', { act: 'export', what: 'kicad' }], ['units mil', { act: 'unit', unit: 'mil' }], ['layout', { act: 'layout' }]]
  for (const [s, c] of want) assert.deepEqual(readCommand(laid, s), c)
})
test('the optimizer finds a smaller complete board and reports what it measured', async () => {
  const now = await tasks.measure(laid), all = await Promise.all([0, 1, 2, 3].map(n => tasks.variant(laid, { goal: 'small', n }))), best = all.sort((a, b) => score(a.measure, 'small') - score(b.measure, 'small'))[0]
  assert.equal(best.measure.open + best.measure.errors, 0); assert.ok(best.measure.area < now.area, `${best.measure.area} is not under ${now.area}`)
  assert.deepEqual(await tasks.measure(applyOps(laid, best.ops)), best.measure)
  console.log(`${now.area} mm2 now; tried ${all.map(v => `${v.measure.area.toFixed(0)} mm2 with ${v.measure.open + v.measure.errors} faults`).join(', ')}`)
})
