import type { Component, Footprint, Pad, Project, Pt } from './types.ts'

/** Every copper object is a convex core plus a radius. One distance function then covers pads, tracks and vias. */
export interface Shape { pts: Pt[]; r: number; x1: number; y1: number; x2: number; y2: number }

const box = (pts: Pt[], r: number): Shape => {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const p of pts) { if (p.x < x1) x1 = p.x; if (p.x > x2) x2 = p.x; if (p.y < y1) y1 = p.y; if (p.y > y2) y2 = p.y }
  return { pts, r, x1: x1 - r, y1: y1 - r, x2: x2 + r, y2: y2 + r }
}
export const segShape = (a: Pt, b: Pt, w: number) => box(a.x === b.x && a.y === b.y ? [a] : [a, b], w / 2)
export const dotShape = (x: number, y: number, d: number) => box([{ x, y }], d / 2)

/** Rotation follows the PCB convention: positive is counter-clockwise on screen, with y pointing down. */
export function rot(p: Pt, deg: number): Pt {
  if (!deg) return { x: p.x, y: p.y }
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a)
  return { x: p.x * c + p.y * s, y: -p.x * s + p.y * c }
}
export type Placement = NonNullable<Component['board']>
export function toBoard(b: Placement, p: Pt): Pt { const q = rot(b.side === 'B' ? { x: -p.x, y: p.y } : p, b.rot); return { x: q.x + b.x, y: q.y + b.y } }

export function padOutline(pad: Pad, grow = 0): { pts: Pt[]; r: number } {
  const w = pad.w / 2, h = pad.h / 2
  if (pad.shape === 'circle') return { pts: [{ x: 0, y: 0 }], r: w + grow }
  if (pad.shape === 'oval') { const r = Math.min(w, h); return { pts: w > h ? [{ x: -(w - r), y: 0 }, { x: w - r, y: 0 }] : w < h ? [{ x: 0, y: -(h - r) }, { x: 0, y: h - r }] : [{ x: 0, y: 0 }], r: r + grow } }
  const r = pad.shape === 'roundrect' ? Math.min(w, h) * 2 * (pad.rr ?? 0.25) : 0
  const a = Math.max(w - r, 0), b = Math.max(h - r, 0)
  return { pts: [{ x: -a, y: -b }, { x: a, y: -b }, { x: a, y: b }, { x: -a, y: b }], r: r + grow }
}
export interface PlacedPad { comp: Component; pad: Pad; net: string; x: number; y: number; rot: number; shape: Shape; layers: 'F' | 'B' | '*'; key: string }

export function placedPads(p: Project): PlacedPad[] {
  const nets = new Map<string, string>()
  for (const n of Object.values(p.nets)) for (const [c, q] of n.pins) nets.set(c + '|' + q, n.id)
  const out: PlacedPad[] = []
  for (const c of Object.values(p.components)) {
    const f = p.footprints[c.footprint]
    if (!f || !c.board) continue
    f.pads.forEach((pad, i) => {
      const at = toBoard(c.board!, pad), o = padOutline(pad)
      const pr = (c.board!.side === 'B' ? -pad.rot : pad.rot) + c.board!.rot
      const pts = o.pts.map(q => { const t = rot(q, pr); return { x: t.x + at.x, y: t.y + at.y } })
      out.push({ comp: c, pad, net: pad.num ? nets.get(c.id + '|' + pad.num) ?? '' : '', x: at.x, y: at.y, rot: pr, shape: box(pts, o.r), layers: pad.side === '*' ? '*' : (pad.side === 'F') === (c.board!.side === 'F') ? 'F' : 'B', key: c.id + '#' + i })
    })
  }
  return out
}

const segPt = (a: Pt, b: Pt, p: Pt) => { const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0; return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y) }
const cross = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
const segHit = (a: Pt, b: Pt, c: Pt, d: Pt) => { const x = cross(a, b, c), y = cross(a, b, d), z = cross(c, d, a), w = cross(c, d, b); return x * y < 0 && z * w < 0 }
export const segDist = (a: Pt, b: Pt, c: Pt, d: Pt) => segHit(a, b, c, d) ? 0 : Math.min(segPt(a, b, c), segPt(a, b, d), segPt(c, d, a), segPt(c, d, b))
const inside = (p: Pt, poly: Pt[]) => { if (poly.length < 3) return false; let s = 0; for (let i = 0; i < poly.length; i++) { const c = cross(poly[i], poly[(i + 1) % poly.length], p); if (c) { if (s && Math.sign(c) !== s) return false; s = Math.sign(c) } } return true }
const edges = (p: Pt[]): [Pt, Pt][] => p.length === 1 ? [[p[0], p[0]]] : p.length === 2 ? [[p[0], p[1]]] : p.map((q, i) => [q, p[(i + 1) % p.length]])

/** Gap between two shapes. Negative means they overlap. */
export function gap(a: Shape, b: Shape): number {
  if (inside(a.pts[0], b.pts) || inside(b.pts[0], a.pts)) return -(a.r + b.r) - 0.001
  let d = Infinity
  for (const [p, q] of edges(a.pts)) for (const [r, s] of edges(b.pts)) d = Math.min(d, segDist(p, q, r, s))
  return d - a.r - b.r
}
export const pointGap = (x: number, y: number, s: Shape): number => {
  const p = { x, y }
  if (s.pts.length === 1) return Math.hypot(s.pts[0].x - x, s.pts[0].y - y) - s.r
  if (inside(p, s.pts)) return -s.r - 0.001
  let d = Infinity
  for (const [a, b] of edges(s.pts)) { const e = segPt(a, b, p); if (e < d) d = e }
  return d - s.r
}
export function inPolygon(p: Pt, poly: Pt[]): boolean { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) c = !c } return c }

/** Physical body on the board: pads and fabrication outline. Library courtyards of radio modules include the antenna keep-out, so they are not used here. */
export function bodyBox(f: Footprint, margin = 0.25) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  const g = (x: number, y: number) => { x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y) }
  for (const p of f.pads) for (const [sx, sy] of [[-1, -1], [1, 1], [1, -1], [-1, 1]]) { const q = rot({ x: sx * p.w / 2, y: sy * p.h / 2 }, p.rot); g(p.x + q.x, p.y + q.y) }
  for (const l of f.fab) { if (l.k === 'line') { g(l.x1, l.y1); g(l.x2, l.y2) } else if (l.k === 'circle') { g(l.x - l.r, l.y - l.r); g(l.x + l.r, l.y + l.r) } else l.pts.forEach(q => g(q.x, q.y)) }
  if (!Number.isFinite(x1)) return { ...f.courtyard }
  return { x1: x1 - margin, y1: y1 - margin, x2: x2 + margin, y2: y2 + margin }
}
export function placedBody(c: Component, f: Footprint, margin = 0.25) {
  const b = bodyBox(f, margin), q = [[b.x1, b.y1], [b.x2, b.y1], [b.x2, b.y2], [b.x1, b.y2]].map(([x, y]) => toBoard(c.board!, { x, y }))
  return { x1: Math.min(...q.map(p => p.x)), y1: Math.min(...q.map(p => p.y)), x2: Math.max(...q.map(p => p.x)), y2: Math.max(...q.map(p => p.y)) }
}
export function outlinePolygon(o: { x: number; y: number; w: number; h: number; r: number }, inset = 0, seg = 8): Pt[] {
  const x1 = o.x + inset, y1 = o.y + inset, x2 = o.x + o.w - inset, y2 = o.y + o.h - inset, r = Math.max(0, Math.min(o.r - inset, (x2 - x1) / 2, (y2 - y1) / 2))
  if (r <= 0) return [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }]
  const out: Pt[] = []
  for (const [cx, cy, a0] of [[x2 - r, y1 + r, -90], [x2 - r, y2 - r, 0], [x1 + r, y2 - r, 90], [x1 + r, y1 + r, 180]]) for (let i = 0; i <= seg; i++) { const a = (a0 + 90 * i / seg) * Math.PI / 180; out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }) }
  return out
}
/** Mulberry32: the same seed always gives the same layout. */
export function rng(seed: number) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
