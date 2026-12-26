import type { Pt, Project } from './types.ts'
import { gap, segShape, dotShape, placedPads, type PlacedPad, type Shape } from './geometry.ts'
import { copperLayers } from './ops.ts'
import { fillZones, inIsland, padJoins, type Filled } from './pour.ts'

export interface Airwire { net: string; a: Pt; b: Pt; from: string; to: string }
export interface Connectivity { airwires: Airwire[]; groups: Map<string, number>; routed: number; total: number }

/** Groups copper that really touches, per net, and returns the shortest missing links. */
export function connectivity(p: Project, pads: PlacedPad[] = placedPads(p), fills: Filled[] = fillZones(p, pads)): Connectivity {
  const L = copperLayers(p.board), top = L[0], bot = L[L.length - 1]
  interface Node { net: string; layers: string[]; shape?: Shape; pad?: PlacedPad; island?: Filled['islands'][0]; at: Pt; name: string }
  const byNet = new Map<string, Node[]>()
  const push = (n: Node) => { if (!n.net) return; const l = byNet.get(n.net); if (l) l.push(n); else byNet.set(n.net, [n]) }
  for (const q of pads) push({ net: q.net, layers: q.layers === '*' ? L : [q.layers === 'F' ? top : bot], shape: q.shape, pad: q, at: q, name: `${q.comp.ref}.${q.pad.num}` })
  for (const t of p.board.tracks) for (let i = 1; i < t.pts.length; i++) push({ net: t.net, layers: [t.layer], shape: segShape(t.pts[i - 1], t.pts[i], t.w), at: t.pts[i], name: 'track' })
  for (const v of p.board.vias) push({ net: v.net, layers: L, shape: dotShape(v.x, v.y, v.dia), at: v, name: 'via' })
  for (const f of fills) for (const i of f.islands) push({ net: f.zone.net, layers: [f.zone.layer], island: i, at: i.outer[0], name: 'pour' })
  const airwires: Airwire[] = [], groups = new Map<string, number>()
  let routed = 0, total = 0
  for (const [net, N] of byNet) {
    const par = N.map((_, i) => i), find = (i: number): number => par[i] === i ? i : (par[i] = find(par[i]))
    for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) {
      const a = N[i], b = N[j]
      if (find(i) === find(j) || !a.layers.some(l => b.layers.includes(l))) continue
      let ok = false
      if (a.shape && b.shape) ok = a.shape.x1 <= b.shape.x2 && b.shape.x1 <= a.shape.x2 && a.shape.y1 <= b.shape.y2 && b.shape.y1 <= a.shape.y2 && gap(a.shape, b.shape) <= 1e-6
      else { const s = a.shape ? a : b, z = a.island ?? b.island; if (s.shape && z) ok = s.pad ? padJoins(z, s.pad) : s.shape.pts.some(q => inIsland(z, q)) }
      if (ok) par[find(i)] = find(j)
    }
    const sets = new Map<number, Node[]>()
    N.forEach((n, i) => { if (n.pad) { const r = find(i); sets.set(r, [...(sets.get(r) ?? []), n]) } })
    const S = [...sets.values()]
    groups.set(net, S.length); const pins = [...sets.values()].reduce((s, l) => s + l.length, 0)
    if (pins < 2) continue
    total += pins - 1; routed += pins - S.length
    const tree = [S[0]], rest = S.slice(1)
    while (rest.length) {
      let best = { d: Infinity, i: 0, a: S[0][0], b: S[0][0] }
      rest.forEach((g, i) => { for (const b of g) for (const t of tree) for (const a of t) { const d = Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y); if (d < best.d) best = { d, i, a, b } } })
      airwires.push({ net, a: { x: best.a.at.x, y: best.a.at.y }, b: { x: best.b.at.x, y: best.b.at.y }, from: best.a.name, to: best.b.name })
      tree.push(rest.splice(best.i, 1)[0])
    }
  }
  return { airwires, groups, routed, total }
}
