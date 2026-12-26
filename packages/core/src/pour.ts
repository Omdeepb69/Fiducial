import ClipperLib from 'clipper-lib'
import type { Project, Pt, Zone } from './types.ts'
import { outlinePolygon, padOutline, placedPads, rot, type PlacedPad } from './geometry.ts'
import { copperLayers } from './ops.ts'

const S = 1e5
type Path = { X: number; Y: number }[]
const C = ClipperLib as unknown as {
  Clipper: { new(): { AddPaths(p: Path[], t: number, closed: boolean): void; Execute(op: number, out: unknown, a: number, b: number): boolean }; Area(p: Path): number; SimplifyPolygons(p: Path[], f: number): Path[]; CleanPolygons(p: Path[], d: number): Path[] }
  ClipperOffset: { new(miter?: number, arc?: number): { AddPaths(p: Path[], j: number, e: number): void; Execute(out: Path[] | unknown, d: number): void } }
  PolyTree: { new(): { Childs(): PolyNode[] } }; Paths: { new(): Path[] }
  ClipType: { ctUnion: number; ctDifference: number; ctIntersection: number }; PolyType: { ptSubject: number; ptClip: number }; PolyFillType: { pftNonZero: number }
  JoinType: { jtRound: number; jtMiter: number }; EndType: { etClosedPolygon: number; etOpenRound: number }
}
interface PolyNode { Contour(): Path; Childs(): PolyNode[]; IsHole(): boolean }
const path = (p: Pt[]): Path => p.map(q => ({ X: Math.round(q.x * S), Y: Math.round(q.y * S) }))
const pts = (p: Path): Pt[] => p.map(q => ({ x: q.X / S, y: q.Y / S }))
const bool = (op: number, a: Path[], b: Path[]) => { const c = new C.Clipper(), out = new C.Paths(); c.AddPaths(a, 0, true); if (b.length) c.AddPaths(b, 1, true); c.Execute(op, out, 1, 1); return out }
const offset = (p: Path[], d: number) => { const o = new C.ClipperOffset(2, 0.005 * S), out = new C.Paths(); o.AddPaths(p, C.JoinType.jtRound, C.EndType.etClosedPolygon); o.Execute(out, d * S); return out }
const circle = (x: number, y: number, r: number, n = 24): Pt[] => Array.from({ length: n }, (_, i) => { const k = r / Math.cos(Math.PI / n), a = 2 * Math.PI * (i + 0.5) / n; return { x: x + k * Math.cos(a), y: y + k * Math.sin(a) } })
/** Outline of a stadium or point grown by r, circumscribed so the drawn gap is never smaller than asked. */
function grown(core: Pt[], r: number): Path[] {
  if (core.length === 1) return [path(circle(core[0].x, core[0].y, r))]
  if (core.length === 2) { const a = Math.atan2(core[1].y - core[0].y, core[1].x - core[0].x), k = r / Math.cos(Math.PI / 24), out: Pt[] = []; for (const [c, s] of [[core[1], -Math.PI / 2], [core[0], Math.PI / 2]] as [Pt, number][]) for (let i = 0; i <= 12; i++) { const t = a + s + Math.PI * i / 12; out.push({ x: c.x + k * Math.cos(t), y: c.y + k * Math.sin(t) }) } return [path(out)] }
  const q = [path(core)]; if (C.Clipper.Area(q[0]) < 0) q[0].reverse()
  return r > 0 ? offset(q, r + 0.003) : q
}

export interface Island { outer: Pt[]; holes: Pt[][] }
export interface Filled { zone: Zone; islands: Island[] }

/** Real copper for each pour: clearance, thermal relief, minimum width, and no floating islands. */
export function fillZones(p: Project, pads: PlacedPad[] = placedPads(p)): Filled[] {
  const out: Filled[] = [], L = copperLayers(p.board)
  const done: { layer: string; net: string; paths: Path[] }[] = []
  for (const z of [...p.board.zones].sort((a, b) => b.priority - a.priority)) {
    const front = z.layer === L[0], back = z.layer === L[L.length - 1]
    const on = (q: PlacedPad) => q.layers === '*' || (q.layers === 'F' && front) || (q.layers === 'B' && back)
    const block: Path[] = [], relief: Path[] = [], spokes: Path[] = []
    const cl = (net: string) => Math.max(z.clearance, p.board.classes.find(c => c.name === p.nets[net]?.cls)?.clearance ?? 0)
    for (const q of pads) {
      if (!on(q)) continue
      if (q.pad.type === 'npth') { block.push(...grown(q.shape.pts, q.shape.r + Math.max(z.clearance, p.board.rules.edgeClearance))); continue }
      if (q.net !== z.net) { block.push(...grown(q.shape.pts, q.shape.r + cl(q.net))); continue }
      if (q.pad.type === 'smd' && q.pad.w * q.pad.h > 4) continue
      const o = padOutline(q.pad, 0.25); relief.push(...grown(o.pts.map(t => { const r = rot(t, q.rot); return { x: r.x + q.x, y: r.y + q.y } }), o.r))
      const w = Math.min(0.4, Math.max(z.minWidth, Math.min(q.pad.w, q.pad.h) * 0.8)) / 2, a = q.pad.w / 2 + 0.6, b = q.pad.h / 2 + 0.6
      for (const s of [[[-a, -w], [a, -w], [a, w], [-a, w]], [[-w, -b], [w, -b], [w, b], [-w, b]]]) spokes.push(path(s.map(([x, y]) => { const r = rot({ x, y }, q.rot); return { x: r.x + q.x, y: r.y + q.y } })))
    }
    for (const t of p.board.tracks) if (t.layer === z.layer && t.net !== z.net) for (let i = 1; i < t.pts.length; i++) block.push(...grown([t.pts[i - 1], t.pts[i]], t.w / 2 + cl(t.net)))
    for (const v of p.board.vias) if (v.net !== z.net) block.push(...grown([v], v.dia / 2 + cl(v.net)))
    for (const h of p.board.holes) block.push(...grown([h], h.d / 2 + p.board.rules.edgeClearance))
    for (const d of done) if (d.layer === z.layer) block.push(...(d.net === z.net ? d.paths : offset(d.paths, z.clearance)))
    const norm = (a: Path[]) => a.map(q => C.Clipper.Area(q) < 0 ? [...q].reverse() : q)
    const therm = relief.length ? bool(C.ClipType.ctDifference, bool(C.ClipType.ctUnion, norm(relief), []), bool(C.ClipType.ctUnion, norm(spokes), [])) : []
    const area = bool(C.ClipType.ctIntersection, norm([path(z.outline)]), norm([path(outlinePolygon(p.board.outline, p.board.rules.edgeClearance))]))
    let cu = bool(C.ClipType.ctDifference, area, bool(C.ClipType.ctUnion, [...bool(C.ClipType.ctUnion, norm(block), []), ...therm], []))
    cu = offset(offset(cu, -z.minWidth / 2), z.minWidth / 2 - 0.002)
    cu = C.Clipper.CleanPolygons(cu, 0.002 * S).filter(q => q.length > 2)
    const tree = new C.PolyTree(), c = new C.Clipper(); c.AddPaths(cu, 0, true); c.Execute(C.ClipType.ctUnion, tree, 1, 1)
    const islands: Island[] = []
    const walk = (n: PolyNode) => { islands.push({ outer: pts(n.Contour()), holes: n.Childs().map(h => pts(h.Contour())) }); for (const h of n.Childs()) h.Childs().forEach(walk) }
    tree.Childs().forEach(walk)
    const mine = pads.filter(q => q.net === z.net && on(q)), vias = p.board.vias.filter(v => v.net === z.net)
    const probe = (i: Island) => mine.some(a => padJoins(i, a)) || vias.some(v => inIsland(i, v)) || p.board.tracks.some(t => t.net === z.net && t.layer === z.layer && t.pts.some(q => inIsland(i, q)))
    const keep = islands.filter(probe)
    done.push({ layer: z.layer, net: z.net, paths: keep.map(i => path(i.outer)) })
    out.push({ zone: z, islands: keep })
  }
  return out
}
const hit = (p: Pt, l: Pt[]) => { let c = false; for (let i = 0, j = l.length - 1; i < l.length; j = i++) { const a = l[i], b = l[j]; if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) c = !c } return c }
export const inIsland = (i: Island, p: Pt) => hit(p, i.outer) && !i.holes.some(h => hit(p, h))
/** A pad joins a pour when copper reaches its edge, through the pad itself or a thermal spoke. */
export function padJoins(i: Island, q: PlacedPad): boolean {
  const a = q.pad.w / 2 + 0.06, b = q.pad.h / 2 + 0.06
  return [[0, 0], [a, 0], [-a, 0], [0, b], [0, -b]].some(([x, y]) => { const r = rot({ x, y }, q.rot); return inIsland(i, { x: q.x + r.x, y: q.y + r.y }) })
}
