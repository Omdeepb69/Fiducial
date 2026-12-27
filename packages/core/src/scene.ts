import type { Footprint, MaskColor, PartDef, Project, Pt } from './types.ts'
import { place, placedBox, schematicScene, symbolBox, vec } from './schematic.ts'
import { outlinePolygon, padOutline, placedPads, rot, toBoard } from './geometry.ts'
import { refPositions, roundPoly, keyhole } from './fab.ts'
import { fillZones, type Filled } from './pour.ts'
import { runErc, isGround } from './erc.ts'

/** Flat drawing primitives for clients that do not run the TypeScript core, such as the Android app. Coordinates are millimetres, y down. */
export interface Prim { k: 'line' | 'poly' | 'circle' | 'text'; role: string; pts?: number[]; w?: number; fill?: boolean; x?: number; y?: number; r?: number; s?: string; size?: number; align?: 'left' | 'center' | 'right'; id?: string; net?: string }
/** What a factory's mask colours look like: bare mask, mask over copper, printed text. */
export const MASKS: Record<MaskColor, [mask: string, copper: string, ink: string]> = { green: ['#12493a', '#1c6350', '#f1f3ee'], black: ['#1b1c1f', '#2b2d31', '#f1f3ee'], blue: ['#123a73', '#1b5196', '#f1f3ee'], red: ['#8c1c20', '#ad2a2c', '#f7efe9'], white: ['#e9ebe8', '#d5d9d6', '#1e2022'], yellow: ['#c99a14', '#dcae2c', '#1e2022'], purple: ['#3f2160', '#573083', '#f1f3ee'] }
export interface Scene { mask?: MaskColor; box: { x1: number; y1: number; x2: number; y2: number }; prims: Prim[]; hits: { id: string; ref: string; x1: number; y1: number; x2: number; y2: number }[] }

const n2 = (v: number) => Math.round(v * 100) / 100
const flat = (a: Pt[]) => a.flatMap(q => [n2(q.x), n2(q.y)])

export function symbolPrims(d: PartDef, c: { x: number; y: number; rot: 0 | 90 | 180 | 270; mirror?: boolean; id?: string }): Prim[] {
  const T = (q: Pt) => place(c, q), out: Prim[] = [], id = c.id
  for (const g of d.gfx) {
    if (g.k === 'rect') out.push({ k: 'poly', role: g.fill ? 'body' : 'symbol', fill: g.fill, pts: flat([{ x: g.x1, y: g.y1 }, { x: g.x2, y: g.y1 }, { x: g.x2, y: g.y2 }, { x: g.x1, y: g.y2 }, { x: g.x1, y: g.y1 }].map(T)), id })
    else if (g.k === 'poly') out.push({ k: g.fill ? 'poly' : 'line', role: g.fill ? 'body' : 'symbol', fill: g.fill, pts: flat(g.pts.map(T)), id })
    else if (g.k === 'circle') { const q = T(g); out.push({ k: 'circle', role: g.fill ? 'body' : 'symbol', x: n2(q.x), y: n2(q.y), r: g.r, fill: g.fill, id }) }
    else if (g.k === 'arc') out.push({ k: 'line', role: 'symbol', pts: flat(arc(g.a, g.m, g.b).map(T)), id })
  }
  // Names that say nothing or would run into each other inside a small body are left to the inspector.
  const body = symbolBox(d, false), wide = (side: number) => Math.max(0, ...d.pins.filter(q => !q.hidden && q.dir === side && q.name !== '~').map(q => q.name.length)) * 0.86, named = !d.pins.every(q => /^Pin_\d+$/.test(q.name)) && wide(0) + wide(180) < body.x2 - body.x1
  for (const q of d.pins) {
    if (q.hidden) continue
    const v = vec(q.dir), a = T(q), b = T({ x: q.x + v.x * q.len, y: q.y + v.y * q.len })
    out.push({ k: 'line', role: 'pin', pts: flat([a, b]), id })
    if (named && q.name && q.name !== '~' && d.pins.length > 2) { const t = T({ x: q.x + v.x * (q.len + 0.6), y: q.y + v.y * (q.len + 0.6) }), dx = b.x - a.x; if (Math.abs(dx) > 0.01) out.push({ k: 'text', role: 'pinname', x: n2(t.x), y: n2(t.y), s: q.name.replace(/[~_^]?\{([^}]*)\}/g, '$1'), size: 1.1, align: dx > 0 ? 'left' : 'right', id }) }
  }
  return out
}
export function arc(a: Pt, m: Pt, b: Pt, n = 14): Pt[] {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y)); if (Math.abs(d) < 1e-9) return [a, m, b]
  const s = (q: Pt) => q.x * q.x + q.y * q.y, cx = (s(a) * (m.y - b.y) + s(m) * (b.y - a.y) + s(b) * (a.y - m.y)) / d, cy = (s(a) * (b.x - m.x) + s(m) * (a.x - b.x) + s(b) * (m.x - a.x)) / d, r = Math.hypot(a.x - cx, a.y - cy)
  const A = Math.atan2(a.y - cy, a.x - cx), M = Math.atan2(m.y - cy, m.x - cx), B = Math.atan2(b.y - cy, b.x - cx), tau = Math.PI * 2, f = (x: number) => ((x % tau) + tau) % tau
  let sweep = f(B - A); if (f(M - A) > sweep) sweep -= tau
  return Array.from({ length: n + 1 }, (_, i) => ({ x: cx + r * Math.cos(A + sweep * i / n), y: cy + r * Math.sin(A + sweep * i / n) }))
}

export function schematicPrims(p: Project, sheet = 'main'): Scene {
  const s = schematicScene(p, sheet), prims: Prim[] = [], hits: Scene['hits'] = [], bad = new Set(runErc(p).filter(f => f.severity === 'error').flatMap(f => f.components ?? []))
  for (const f of s.frames) prims.push({ k: 'poly', role: 'frame', pts: flat([{ x: f.x1, y: f.y1 }, { x: f.x2, y: f.y1 }, { x: f.x2, y: f.y2 }, { x: f.x1, y: f.y2 }, { x: f.x1, y: f.y1 }]) }, { k: 'text', role: 'frametitle', x: n2(f.x1 + 1.5), y: n2(f.y1 + 2.6), s: f.name, size: 2.2, align: 'left' })
  for (const w of s.wires) prims.push({ k: 'line', role: 'wire', pts: flat(w.pts), net: w.net })
  for (const j of s.junctions) prims.push({ k: 'circle', role: 'junction', x: n2(j.x), y: n2(j.y), r: 0.45, fill: true, net: j.net })
  for (const l of s.labels) { const v = vec(l.dir); prims.push({ k: 'text', role: 'label', x: n2(l.x + v.x * 0.8), y: n2(l.y + (v.y ? v.y * 1.6 : 0)), s: l.name, size: 1.3, align: v.x < 0 ? 'right' : v.x > 0 ? 'left' : 'center', net: l.net }) }
  for (const q of s.power) { const v = vec(q.dir), e = { x: q.x + v.x * 1.6, y: q.y + v.y * 1.6 }, side = { x: -v.y, y: v.x }; prims.push({ k: 'line', role: q.ground ? 'ground' : 'rail', pts: flat([q, e]), net: q.net }); if (q.ground) for (const [i, w] of [1.3, 0.85, 0.4].entries()) prims.push({ k: 'line', role: 'ground', pts: flat([{ x: e.x + side.x * w + v.x * i * 0.5, y: e.y + side.y * w + v.y * i * 0.5 }, { x: e.x - side.x * w + v.x * i * 0.5, y: e.y - side.y * w + v.y * i * 0.5 }]), net: q.net }); else { prims.push({ k: 'line', role: 'rail', pts: flat([{ x: e.x + side.x, y: e.y + side.y }, { x: e.x - side.x, y: e.y - side.y }]), net: q.net }, { k: 'text', role: 'rail', x: n2(e.x + v.x * 0.8), y: n2(e.y + v.y * 1.4), s: q.name, size: 1.3, align: v.x < 0 ? 'right' : v.x > 0 ? 'left' : 'center', net: q.net }) } }
  for (const q of s.open) prims.push({ k: 'circle', role: 'open', x: n2(q.x), y: n2(q.y), r: 0.4 })
  // Names go to the first side of the symbol where they cover nothing that is already drawn.
  type R = { x1: number; y1: number; x2: number; y2: number }
  const taken: R[] = [], span = (q: Prim): R => { if (q.k === 'text') { const w = q.s!.length * q.size! * 0.78, x = q.align === 'right' ? q.x! - w : q.align === 'center' ? q.x! - w / 2 : q.x!; return { x1: x, y1: q.y! - q.size! * 0.6, x2: x + w, y2: q.y! + q.size! * 0.6 } } if (q.k === 'circle') return { x1: q.x! - q.r!, y1: q.y! - q.r!, x2: q.x! + q.r!, y2: q.y! + q.r! }; const r = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity }; for (let i = 0; i < q.pts!.length; i += 2) { r.x1 = Math.min(r.x1, q.pts![i]); r.x2 = Math.max(r.x2, q.pts![i]); r.y1 = Math.min(r.y1, q.pts![i + 1]); r.y2 = Math.max(r.y2, q.pts![i + 1]) } return r }
  for (const q of prims) if (q.role !== 'frame') { if (q.k === 'line' && q.pts!.length > 4) for (let i = 2; i < q.pts!.length; i += 2) taken.push(span({ ...q, pts: q.pts!.slice(i - 2, i + 2) })); else taken.push(span(q)) }
  const comps = Object.values(p.components).filter(c => c.sheet === sheet && p.parts[c.part])
  for (const c of comps) { const s = symbolPrims(p.parts[c.part], c); prims.push(...s); taken.push(placedBox(c, p.parts[c.part], false)); for (const q of s) if (q.role === 'pin') taken.push(span(q)) }
  for (const c of comps) {
    const d = p.parts[c.part], b = placedBox(c, d, false), h = placedBox(c, d), my = (b.y1 + b.y2) / 2, mx = (b.x1 + b.x2) / 2
    const spots: [number, number, 'left' | 'right' | 'center'][] = [[b.x2 + 0.9, my - 0.9, 'left'], [b.x1 - 0.9, my - 0.9, 'right'], [b.x1, b.y1 - 2.5, 'left'], [b.x2, b.y1 - 2.5, 'right'], [b.x1, b.y2 + 1.4, 'left'], [b.x2, b.y2 + 1.4, 'right'], [mx, b.y1 - 2.5, 'center'], [mx + 1.2, b.y1 - 2.5, 'left'], [mx + 1.2, b.y2 + 1.4, 'left'], [b.x2 + 0.9, b.y2 + 0.4, 'left'], [b.x2 + 0.9, b.y1 - 1.6, 'left']]
    if (d.pins.length > 3) spots.push(...spots.splice(0, 2)); const names = (q: (typeof spots)[0]): Prim[] => [{ k: 'text', role: 'ref', x: n2(q[0]), y: n2(q[1]), s: c.ref, size: 1.4, align: q[2], id: c.id }, { k: 'text', role: 'value', x: n2(q[0]), y: n2(q[1] + 1.7), s: c.value, size: 1.2, align: q[2], id: c.id }]
    const cost = (q: (typeof spots)[0]) => names(q).map(span).reduce((s, r) => s + taken.reduce((t, o) => t + Math.max(0, Math.min(r.x2, o.x2) - Math.max(r.x1, o.x1) + 0.2) * Math.max(0, Math.min(r.y2, o.y2) - Math.max(r.y1, o.y1) + 0.1), 0), 0); let best = spots[0], low = Infinity; for (const q of spots) { const v = cost(q); if (v < low - 1e-6) { low = v; best = q } if (!v) break }
    const text = names(best); prims.push(...text); taken.push(...text.map(span))
    if (bad.has(c.id)) prims.push({ k: 'poly', role: 'fault', pts: flat([{ x: h.x1 - 1, y: h.y1 - 1 }, { x: h.x2 + 1, y: h.y1 - 1 }, { x: h.x2 + 1, y: h.y2 + 1 }, { x: h.x1 - 1, y: h.y2 + 1 }, { x: h.x1 - 1, y: h.y1 - 1 }]), id: c.id }); hits.push({ id: c.id, ref: c.ref, x1: n2(h.x1), y1: n2(h.y1), x2: n2(h.x2), y2: n2(h.y2) })
  }
  return { box: bounds(prims, 4), prims, hits }
}

export function boardPrims(p: Project, fills: Filled[] = fillZones(p)): Scene {
  const prims: Prim[] = [{ k: 'poly', role: 'board', fill: true, pts: flat(outlinePolygon(p.board.outline)) }], hits: Scene['hits'] = []
  for (const f of fills) for (const i of f.islands) prims.push({ k: 'poly', role: 'pour:' + f.zone.layer, fill: true, pts: flat(keyhole(i)), net: f.zone.net })
  for (const t of p.board.tracks) prims.push({ k: 'line', role: 'track:' + t.layer, pts: flat(t.pts), w: t.w, net: t.net })
  for (const q of placedPads(p)) { prims.push({ k: 'poly', role: q.layers === '*' ? 'pad:thru' : 'pad:' + q.layers, fill: true, pts: flat(roundPoly(q.shape.pts, q.shape.r)), id: q.comp.id, net: q.net }); if (q.pad.drill) prims.push({ k: 'circle', role: 'drill', x: n2(q.x), y: n2(q.y), r: Math.min(q.pad.drill.w, q.pad.drill.h) / 2, fill: true }) }
  for (const v of p.board.vias) prims.push({ k: 'circle', role: 'via', x: n2(v.x), y: n2(v.y), r: v.dia / 2, fill: true, net: v.net }, { k: 'circle', role: 'drill', x: n2(v.x), y: n2(v.y), r: v.drill / 2, fill: true })
  for (const h of p.board.holes) prims.push({ k: 'circle', role: 'hole', x: h.x, y: h.y, r: h.d / 2, fill: true })
  for (const side of ['F', 'B'] as const) { const at = refPositions(p, side); for (const c of Object.values(p.components)) { const f = p.footprints[c.footprint]; if (!f || c.board?.side !== side) continue; prims.push(...footLines(f, q => toBoard(c.board!, q), 'silk:' + side, c.id)); const r = at.get(c.id); if (r) prims.push({ k: 'text', role: 'silk:' + side, x: n2(r.x), y: n2(r.y), s: c.ref, size: r.size, align: 'center', id: c.id }); const b = f.courtyard, k = [{ x: b.x1, y: b.y1 }, { x: b.x2, y: b.y1 }, { x: b.x2, y: b.y2 }, { x: b.x1, y: b.y2 }].map(q => toBoard(c.board!, q)); hits.push({ id: c.id, ref: c.ref, x1: n2(Math.min(...k.map(q => q.x))), y1: n2(Math.min(...k.map(q => q.y))), x2: n2(Math.max(...k.map(q => q.x))), y2: n2(Math.max(...k.map(q => q.y))) }) } }
  return { box: bounds(prims, 2), prims, hits, mask: p.board.mask ?? 'green' }
}
export function footLines(f: Footprint, T: (q: Pt) => Pt, role: string, id?: string): Prim[] { return f.silk.map(l => l.k === 'line' ? { k: 'line' as const, role, pts: flat([T({ x: l.x1, y: l.y1 }), T({ x: l.x2, y: l.y2 })]), w: l.w, id } : l.k === 'poly' ? { k: 'poly' as const, role, pts: flat(l.pts.map(T)), fill: true, w: l.w, id } : { k: 'circle' as const, role, ...(() => { const c = T(l); return { x: n2(c.x), y: n2(c.y) } })(), r: l.r, w: l.w, id }) }
export function footprintPrims(f: Footprint): Prim[] { return [...f.pads.map(q => { const o = padOutline(q); return { k: 'poly' as const, role: 'pad:' + (q.side === '*' ? 'thru' : 'F'), fill: true, pts: flat(roundPoly(o.pts, o.r).map(t => { const r = rot(t, q.rot); return { x: r.x + q.x, y: r.y + q.y } })) } }), ...footLines(f, q => q, 'silk:F')] }

/** A part seen from above, the way it lies in its feeder tape: leads first, then the body with its pin 1 dot. */
export function partPrims(f: Footprint): Prim[] {
  const leads = footprintPrims(f).filter(q => q.role.startsWith('pad:')).map(q => ({ ...q, role: 'lead' })), P = f.fab.flatMap(l => l.k === 'line' ? [{ x: l.x1, y: l.y1 }, { x: l.x2, y: l.y2 }] : l.k === 'poly' ? l.pts : [{ x: l.x - l.r, y: l.y - l.r }, { x: l.x + l.r, y: l.y + l.r }]), c = f.courtyard
  const b = P.length ? { x1: Math.min(...P.map(q => q.x)), y1: Math.min(...P.map(q => q.y)), x2: Math.max(...P.map(q => q.x)), y2: Math.max(...P.map(q => q.y)) } : { x1: c.x1 + 0.3, y1: c.y1 + 0.3, x2: c.x2 - 0.3, y2: c.y2 - 0.3 }, small = f.pads.length <= 2 && b.x2 - b.x1 < 4
  const body: Prim = { k: 'poly', role: small ? 'chipbody' : 'package', fill: true, pts: flat([{ x: b.x1, y: b.y1 }, { x: b.x2, y: b.y1 }, { x: b.x2, y: b.y2 }, { x: b.x1, y: b.y2 }]) }, dot = Math.min(b.x2 - b.x1, b.y2 - b.y1) * 0.07
  // End caps of chip parts wrap over the body, so they are drawn on top of it.
  return small ? [body, ...leads.map(q => ({ ...q, pts: q.pts!.map((v, i) => i % 2 ? Math.min(b.y2, Math.max(b.y1, v)) : Math.min(b.x2, Math.max(b.x1, v))) }))] : [...leads, body, { k: 'circle', role: 'pin1', x: n2(b.x1 + dot * 2.4), y: n2(b.y1 + dot * 2.4), r: n2(dot), fill: true }]
}
export function partScene(f: Footprint): Scene { const prims = partPrims(f); return { box: bounds(prims, 0.3), prims, hits: [] } }

export function bounds(prims: Prim[], m: number) { let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity; const add = (x: number, y: number) => { x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y) }; for (const q of prims) { if (q.pts) for (let i = 0; i < q.pts.length; i += 2) add(q.pts[i], q.pts[i + 1]); else if (q.x !== undefined) { const w = q.s ? q.s.length * (q.size ?? 1) * 0.6 : q.r ?? 0; add(q.x - w, q.y! - (q.size ?? q.r ?? 0)); add(q.x + w, q.y! + (q.size ?? q.r ?? 0)) } } return x1 === Infinity ? { x1: 0, y1: 0, x2: 100, y2: 70 } : { x1: n2(x1 - m), y1: n2(y1 - m), x2: n2(x2 + m), y2: n2(y2 + m) } }
void isGround
