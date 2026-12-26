import test from 'node:test'
import assert from 'node:assert/strict'
import { from } from './util.ts'
import { applyOps } from '../packages/core/src/ops.ts'
import { autoplace } from '../packages/core/src/autoplace.ts'
import { autoroute } from '../packages/core/src/autoroute.ts'
import { runDrc } from '../packages/core/src/drc.ts'
import { gerbers, refPositions } from '../packages/core/src/fab.ts'
import { toKicadPcb } from '../packages/core/src/kicadout.ts'
import { placedBody, placedPads } from '../packages/core/src/geometry.ts'
import { thermal } from '../packages/core/src/analysis.ts'
import { bodies, enclosureGeometry } from '../packages/core/src/bodies.ts'
import type { Project } from '../packages/core/src/types.ts'

export function boardTests(name: string, brief: string) {
  let p: Project
  test(`${name}: places and routes every connection with no rule errors`, () => {
    p = from(brief); p = applyOps(p, autoplace(p, { seed: 7 })); let r = autoroute(p, { deadlineMs: 40000 })
    if (r.failed.length) { p = applyOps(from(brief), autoplace(from(brief), { seed: 21 })); r = autoroute(p, { deadlineMs: 40000 }) }
    p = applyOps(p, r.ops); const d = runDrc(p); assert.equal(d.connectivity.routed, d.connectivity.total); assert.deepEqual(d.findings.filter(f => f.severity === 'error').map(f => f.title), [])
  })
  test(`${name}: DRC finds a track dragged across the board`, () => { const t = p.board.tracks[0], o = p.board.outline, bad = applyOps(p, [{ op: 'add_copper', tracks: [{ id: 'bad', net: t.net, layer: 'F.Cu', w: 0.3, pts: [{ x: o.x + 1, y: o.y + o.h / 2 }, { x: o.x + o.w - 1, y: o.y + o.h / 2 }] }] }]); assert.ok(runDrc(bad).findings.some(f => f.severity === 'error')) })
  test(`${name}: silkscreen references stay clear of pads and other bodies`, () => { let n = 0; for (const side of ['F', 'B'] as const) for (const [id, t] of refPositions(p, side)) { n++; for (const q of placedPads(p)) if (q.layers === '*' || q.layers === side) assert.ok(!(t.x > q.shape.x1 && t.x < q.shape.x2 && t.y > q.shape.y1 && t.y < q.shape.y2)); for (const c of Object.values(p.components)) if (c.id !== id && c.board?.side === side) { const b = placedBody(c, p.footprints[c.footprint], 0); assert.ok(!(t.x > b.x1 && t.x < b.x2 && t.y > b.y1 && t.y < b.y2), `${p.components[id].ref} sits on ${c.ref}`) } } assert.ok(n > Object.keys(p.components).length * 0.7, `only ${n} labels fit`) })
  test(`${name}: fabrication files are complete`, () => { const g = gerbers(p), k = Object.keys(g).join(' '); for (const w of ['F_Cu', 'B_Cu', 'F_Mask', 'Edge_Cuts', 'PTH']) assert.match(k, new RegExp(w)); for (const [f, s] of Object.entries(g)) { assert.ok(!/NaN|undefined/.test(s), f); if (/\.g|gbr/.test(f)) assert.match(s, /M02\*\s*$/) } })
  test(`${name}: the KiCad export puts every pad where the board has it, on both sides`, () => {
    const c0 = Object.values(p.components).find(c => c.board && p.footprints[c.footprint].pads.length === 2)!, q = { ...p, components: { ...p.components, [c0.id]: { ...c0, board: { ...c0.board!, side: 'B' as const, rot: 37 } } } }, s = toKicadPcb(q), want = placedPads(q), got: { x: number; y: number }[] = []
    let depth = 0, str = false; for (const ch of s) { if (ch === '"') str = !str; else if (!str) depth += ch === '(' ? 1 : ch === ')' ? -1 : 0 } assert.equal(depth, 0)
    for (const f of s.split('\n(footprint ').slice(1)) { const a = /\(at ([-\d.]+) ([-\d.]+)(?: ([-\d.]+))?\)/.exec(f)!, r = +(a[3] ?? 0) * Math.PI / 180; for (const m of f.split('\n)')[0].matchAll(/\(pad "[^"]*" \w+ \w+ \(at ([-\d.]+) ([-\d.]+)/g)) got.push({ x: +a[1] + +m[1] * Math.cos(r) + +m[2] * Math.sin(r), y: +a[2] - +m[1] * Math.sin(r) + +m[2] * Math.cos(r) }) }
    assert.equal(got.length, want.length); for (const w of want) assert.ok(got.some(g => Math.hypot(g.x - w.x, g.y - w.y) < 0.002), `${w.comp.ref}.${w.pad.num} is misplaced`)
  })
  test(`${name}: thermal and enclosure results are plausible`, () => { const t = thermal(p); assert.ok(t.sources.length ? t.max > 25 && t.max < 110 : t.missing.length > 0, 'with no known heat source, the loads must be listed as missing'); const e = enclosureGeometry(p); assert.ok(e.cutouts.length > 0); assert.ok(e.ceiling >= e.boardTop + Math.max(...bodies(p).filter(b => b.side === 'F').map(b => b.height))) })
}
