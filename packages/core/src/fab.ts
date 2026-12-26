import type { Component, Pad, Project, Pt } from './types.ts'
import { outlinePolygon, padOutline, placedBody, placedPads, rot, toBoard, type PlacedPad } from './geometry.ts'
import { copperLayers } from './ops.ts'
import { fillZones, type Island } from './pour.ts'
import { textStrokes, textWidth } from './strokefont.ts'

/** RS-274X with X2 attributes. The origin is the lower-left corner of the board and Y points up. */
class Gerber {
  private ap = new Map<string, number>(); private defs: string[] = []; private body: string[] = []; private cur = -1; private head: string[]
  private o: Project['board']['outline']
  constructor(p: Project, fn: string, positive = true) {
    this.o = p.board.outline
    this.head = ['%TF.GenerationSoftware,Fiducial,Fiducial,0.1*%', `%TF.ProjectId,${p.name.replace(/[^\w -]/g, '')},${p.id},rev${p.rev}*%`, '%TF.SameCoordinates,Original*%', `%TF.FileFunction,${fn}*%`, `%TF.FilePolarity,${positive ? 'Positive' : 'Negative'}*%`, '%FSLAX46Y46*%', '%MOMM*%', 'G01*', '%LPD*%']
  }
  xy(q: Pt) { return `X${Math.round((q.x - this.o.x) * 1e6)}Y${Math.round((this.o.y + this.o.h - q.y) * 1e6)}` }
  private use(def: string, macro?: string) { let n = this.ap.get(def); if (n === undefined) { n = 10 + this.ap.size; this.ap.set(def, n); if (macro) this.defs.push(`%AMP${n}*${macro}*%`, `%ADD${n}P${n}*%`); else this.defs.push(`%ADD${n}${def}*%`) } if (n !== this.cur) { this.body.push(`D${n}*`); this.cur = n } }
  flash(q: { x: number; y: number }, pad: Pad, r: number, grow = 0) {
    const w = pad.w + 2 * grow, h = pad.h + 2 * grow, a = ((r % 180) + 180) % 180
    if (w <= 0 || h <= 0) return
    if (pad.shape === 'circle') this.use(`C,${w.toFixed(4)}`)
    else if (a % 90 === 0 && (pad.shape === 'rect' || pad.shape === 'oval') && !(grow > 0 && pad.shape === 'rect')) this.use(`${pad.shape === 'rect' ? 'R' : 'O'},${(a ? h : w).toFixed(4)}X${(a ? w : h).toFixed(4)}`)
    else {
      const o = padOutline(pad, grow), poly = roundPoly(o.pts, o.r).map(t => rot(t, r))
      const m = `4,1,${poly.length},${[...poly, poly[0]].map(t => `${t.x.toFixed(5)},${(-t.y).toFixed(5)}`).join(',')},0`
      this.use(m, m)
    }
    this.body.push(`${this.xy(q)}D03*`)
  }
  dot(q: Pt, d: number) { this.use(`C,${d.toFixed(4)}`); this.body.push(`${this.xy(q)}D03*`) }
  line(pts: Pt[], w: number) { if (pts.length < 2) return; this.use(`C,${w.toFixed(4)}`); this.body.push(`${this.xy(pts[0])}D02*`); for (const q of pts.slice(1)) this.body.push(`${this.xy(q)}D01*`) }
  region(pts: Pt[]) { this.body.push('G36*', `${this.xy(pts[0])}D02*`, ...pts.slice(1).map(q => `${this.xy(q)}D01*`), `${this.xy(pts[0])}D01*`, 'G37*') }
  attr(s: string) { this.body.push(`%TA.${s}*%`) }
  clearAttr() { this.body.push('%TD*%') }
  toString() { return [...this.head, ...this.defs, ...this.body, 'M02*', ''].join('\n') }
}

export function roundPoly(core: Pt[], r: number, seg = 6): Pt[] {
  if (r <= 0) return core
  const n = core.length, out: Pt[] = []
  if (n === 1) return Array.from({ length: seg * 4 }, (_, i) => ({ x: core[0].x + r * Math.cos(i * Math.PI / seg / 2), y: core[0].y + r * Math.sin(i * Math.PI / seg / 2) }))
  for (let i = 0; i < n; i++) {
    const a = core[(i + n - 1) % n], b = core[i], c = core[(i + 1) % n]
    let s = Math.atan2(b.y - a.y, b.x - a.x) - Math.PI / 2, e = Math.atan2(c.y - b.y, c.x - b.x) - Math.PI / 2
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-9) s = e - Math.PI / 2
    if (Math.hypot(c.x - b.x, c.y - b.y) < 1e-9) e = s + Math.PI / 2
    while (e < s) e += 2 * Math.PI
    for (let k = 0; k <= seg; k++) { const t = s + (e - s) * k / seg; out.push({ x: b.x + r * Math.cos(t), y: b.y + r * Math.sin(t) }) }
  }
  return out
}

/** One contour with zero-width cut-ins to each hole, which every CAM tool reads the same way. */
export function keyhole(i: Island): Pt[] {
  let poly = [...i.outer]
  const holes = i.holes.map(h => { let k = 0; h.forEach((q, j) => { if (q.x > h[k].x) k = j }); return { h: [...h.slice(k), ...h.slice(0, k)], x: h[k].x } }).sort((a, b) => b.x - a.x)
  for (const { h } of holes) {
    const s = h[0]; let bx = Infinity, at = -1
    for (let j = 0; j < poly.length; j++) { const a = poly[j], b = poly[(j + 1) % poly.length]; if ((a.y > s.y) === (b.y > s.y)) continue; const x = a.x + (s.y - a.y) / (b.y - a.y) * (b.x - a.x); if (x >= s.x - 1e-9 && x < bx) { bx = x; at = j } }
    if (at < 0) continue
    const q = { x: bx, y: s.y }
    poly = [...poly.slice(0, at + 1), q, ...h, s, q, ...poly.slice(at + 1)]
  }
  return poly
}

function drill(p: Project, holes: { x: number; y: number; w: number; h: number; rot: number }[], fn: string): string {
  const o = p.board.outline, X = (v: number) => (v - o.x).toFixed(3), Y = (v: number) => (o.y + o.h - v).toFixed(3)
  const tools = new Map<string, typeof holes>()
  for (const h of holes) { const d = Math.min(h.w, h.h).toFixed(3); tools.set(d, [...(tools.get(d) ?? []), h]) }
  const T = [...tools].sort((a, b) => +a[0] - +b[0])
  const out = ['M48', '; Fiducial', `; #@! TF.FileFunction,${fn}`, 'FMAT,2', 'METRIC,TZ', ...T.map(([d], i) => `T${i + 1}C${d}`), '%', 'G90', 'G05']
  T.forEach(([, l], i) => { out.push(`T${i + 1}`); for (const h of l) { if (Math.abs(h.w - h.h) < 1e-6) { out.push(`X${X(h.x)}Y${Y(h.y)}`); continue } const L = Math.abs(h.w - h.h) / 2, v = rot(h.w > h.h ? { x: L, y: 0 } : { x: 0, y: L }, h.rot); out.push(`G00X${X(h.x - v.x)}Y${Y(h.y - v.y)}`, 'M15', `G01X${X(h.x + v.x)}Y${Y(h.y + v.y)}`, 'M16', 'G05') } })
  return [...out, 'T0', 'M30', ''].join('\n')
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'board'

export function gerbers(p: Project): Record<string, string> {
  const L = copperLayers(p.board), pads = placedPads(p), fills = fillZones(p, pads), base = slug(p.name), out: Record<string, string> = {}, n = L.length
  const on = (q: PlacedPad, i: number) => q.layers === '*' || (q.layers === 'F' && i === 0) || (q.layers === 'B' && i === n - 1)
  L.forEach((l, i) => {
    const g = new Gerber(p, `Copper,L${i + 1},${i === 0 ? 'Top' : i === n - 1 ? 'Bot' : 'Inr'}`)
    for (const f of fills) if (f.zone.layer === l) for (const k of f.islands) g.region(keyhole(k))
    for (const t of p.board.tracks) if (t.layer === l) g.line(t.pts, t.w)
    for (const v of p.board.vias) g.dot(v, v.dia)
    for (const q of pads) if (on(q, i) && q.pad.type !== 'npth' && (q.pad.num || q.pad.mask)) g.flash(q, q.pad, q.rot)
    out[`${base}-${l.replace('.', '_')}.gbr`] = g.toString()
  })
  for (const [s, i] of [['F', 0], ['B', n - 1]] as const) {
    const m = new Gerber(p, `Soldermask,${s === 'F' ? 'Top' : 'Bot'}`, false), k = new Gerber(p, `Paste,${s === 'F' ? 'Top' : 'Bot'}`), silk = new Gerber(p, `Legend,${s === 'F' ? 'Top' : 'Bot'}`)
    for (const q of pads) { if (!on(q, i)) continue; if (q.pad.mask || q.pad.type === 'npth') m.flash(q, q.pad, q.rot, p.board.rules.maskExpansion); if (q.pad.paste && q.pad.type === 'smd') k.flash(q, q.pad, q.rot) }
    for (const h of p.board.holes) m.dot(h, h.d + 0.2)
    for (const l of silkscreen(p, s)) silk.line(l.pts, l.w)
    out[`${base}-${s}_Mask.gbr`] = m.toString(); out[`${base}-${s}_Paste.gbr`] = k.toString(); out[`${base}-${s}_Silkscreen.gbr`] = silk.toString()
  }
  const e = new Gerber(p, 'Profile,NP'), poly = outlinePolygon(p.board.outline, 0, 16); e.line([...poly, poly[0]], 0.1); out[`${base}-Edge_Cuts.gbr`] = e.toString()
  const holes = pads.filter(q => q.pad.drill).map(q => ({ x: q.x, y: q.y, w: q.pad.drill!.w, h: q.pad.drill!.h, rot: q.rot, np: q.pad.type === 'npth' }))
  out[`${base}-PTH.drl`] = drill(p, [...p.board.vias.map(v => ({ x: v.x, y: v.y, w: v.drill, h: v.drill, rot: 0 })), ...holes.filter(h => !h.np)], `Plated,1,${n},PTH`)
  out[`${base}-NPTH.drl`] = drill(p, [...p.board.holes.map(h => ({ x: h.x, y: h.y, w: h.d, h: h.d, rot: 0 })), ...holes.filter(h => h.np)], `NonPlated,1,${n},NPTH`)
  return out
}

/** Component outlines and reference text, clipped away from exposed pads. */
export function silkscreen(p: Project, side: 'F' | 'B'): { pts: Pt[]; w: number }[] {
  const out: { pts: Pt[]; w: number }[] = [], pads = placedPads(p).filter(q => (q.layers === '*' || q.layers === side) && q.pad.mask)
  const o = p.board.outline, refs = refPositions(p, side)
  const clear = (q: Pt) => q.x > o.x + 0.15 && q.y > o.y + 0.15 && q.x < o.x + o.w - 0.15 && q.y < o.y + o.h - 0.15 && !pads.some(k => q.x > k.shape.x1 - 0.12 && q.x < k.shape.x2 + 0.12 && q.y > k.shape.y1 - 0.12 && q.y < k.shape.y2 + 0.12)
  const put = (a: Pt, b: Pt, w: number) => { const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.1)); let run: Pt[] = []; for (let i = 0; i <= n; i++) { const q = { x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n }; if (clear(q)) run.push(q); else { if (run.length > 1) out.push({ pts: [run[0], run[run.length - 1]], w }); run = [] } } if (run.length > 1) out.push({ pts: [run[0], run[run.length - 1]], w }) }
  for (const c of Object.values(p.components)) {
    const f = p.footprints[c.footprint]; if (!f || !c.board || c.board.side !== side) continue
    const T = (q: Pt) => toBoard(c.board!, q)
    for (const l of f.silk) {
      if (l.k === 'line') put(T({ x: l.x1, y: l.y1 }), T({ x: l.x2, y: l.y2 }), l.w)
      else if (l.k === 'poly') l.pts.forEach((q, i) => put(T(q), T(l.pts[(i + 1) % l.pts.length]), l.w))
      else for (let i = 0; i < 20; i++) { const A = (k: number) => T({ x: l.x + l.r * Math.cos(k * Math.PI / 10), y: l.y + l.r * Math.sin(k * Math.PI / 10) }); put(A(i), A(i + 1), l.w) }
    }
    const at = refs.get(c.id); if (at) for (const s of textStrokes(c.ref, at.x, at.y, at.size, side === 'B')) for (let i = 1; i < s.length; i++) put(s[i - 1], s[i], 0.12)
  }
  return out
}
/** Finds a free spot for every reference: clear of pads, other bodies, the edge and other labels. A part with no room is left unlabelled. */
export function refPositions(p: Project, side: 'F' | 'B'): Map<string, { x: number; y: number; size: number }> {
  const out = new Map<string, { x: number; y: number; size: number }>(), o = p.board.outline, taken: { x1: number; y1: number; x2: number; y2: number }[] = []
  const pads = placedPads(p).filter(q => q.layers === '*' || q.layers === side).map(q => ({ ...q.shape, id: q.comp.id })), comps = Object.values(p.components).filter(c => c.board?.side === side && p.footprints[c.footprint])
  const body = new Map(comps.map(c => [c.id, placedBody(c, p.footprints[c.footprint], 0)])), holes = p.board.holes.map(h => ({ x1: h.x - h.d / 2 - 1.2, x2: h.x + h.d / 2 + 1.2, y1: h.y - h.d / 2 - 1.2, y2: h.y + h.d / 2 + 1.2 }))
  type B = { x1: number; y1: number; x2: number; y2: number }
  const over = (a: B, b: B, m: number) => a.x1 < b.x2 + m && a.x2 > b.x1 - m && a.y1 < b.y2 + m && a.y2 > b.y1 - m
  for (const c of [...comps].sort((a, b) => p.footprints[b.footprint].pads.length - p.footprints[a.footprint].pads.length || byRef(a, b))) {
    const b = body.get(c.id)!, own = pads.filter(q => q.id === c.id), box = { x1: Math.min(b.x1, ...own.map(q => q.x1)), y1: Math.min(b.y1, ...own.map(q => q.y1)), x2: Math.max(b.x2, ...own.map(q => q.x2)), y2: Math.max(b.y2, ...own.map(q => q.y2)) }, cx = (box.x1 + box.x2) / 2, cy = (box.y1 + box.y2) / 2, big = (b.x2 - b.x1) > 5 && (b.y2 - b.y1) > 5 && /^(RF_|Package_QF|Package_DF)/.test(c.footprint)
    let best: { x: number; y: number; size: number } | undefined
    for (const size of big ? [1, 0.8, 0.7] : [0.8, 0.7]) {
      const w = textWidth(c.ref, size) + 0.12, h = size + 0.12, spots: [number, number][] = big ? [[cx, cy]] : []
      for (const d of [0.25, 0.6]) for (const k of [0, -0.5, 0.5, -1, 1]) spots.push([cx + k * w, box.y1 - h / 2 - d], [cx + k * w, box.y2 + h / 2 + d]); for (const d of [0.25, 0.6]) for (const k of [0, -0.5, 0.5]) spots.push([box.x1 - w / 2 - d, cy + k * h], [box.x2 + w / 2 + d, cy + k * h])
      for (const [x, y] of spots) { const t = { x1: x - w / 2, x2: x + w / 2, y1: y - h / 2, y2: y + h / 2 }; if (t.x1 < o.x + 0.3 || t.y1 < o.y + 0.3 || t.x2 > o.x + o.w - 0.3 || t.y2 > o.y + o.h - 0.3) continue; if (pads.some(q => over(t, q, 0.12)) || holes.some(q => over(t, q, 0)) || taken.some(q => over(t, q, 0.15)) || [...body].some(([id, q]) => id !== c.id && over(t, q, 0.05))) continue; best = { x, y, size }; taken.push(t); break }
      if (best) break
    }
    if (best) out.set(c.id, best)
  }
  return out
}

const csv = (rows: (string | number)[][]) => rows.map(r => r.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : v).join(',')).join('\n') + '\n'
const byRef = (a: Component, b: Component) => a.ref.localeCompare(b.ref, undefined, { numeric: true })

export function pickAndPlace(p: Project): string {
  const o = p.board.outline
  return csv([['Designator', 'Value', 'Package', 'Mid X', 'Mid Y', 'Rotation', 'Layer'], ...Object.values(p.components).filter(c => c.board && !c.dnp && p.footprints[c.footprint]?.pads.some(q => q.type === 'smd')).sort(byRef).map(c => [c.ref, c.value, c.footprint.split(':').pop()!, (c.board!.x - o.x).toFixed(4), (o.y + o.h - c.board!.y).toFixed(4), c.board!.rot, c.board!.side === 'F' ? 'top' : 'bottom'])])
}
export interface BomLine { refs: string[]; qty: number; value: string; footprint: string; part: string; mpn: string; manufacturer: string; description: string; datasheet: string }
export function bom(p: Project): BomLine[] {
  const m = new Map<string, BomLine>()
  for (const c of Object.values(p.components).filter(c => !c.dnp && !p.parts[c.part]?.power).sort(byRef)) {
    const d = p.parts[c.part], generic = d.lib === 'Device' || d.lib.startsWith('Connector') || d.lib === 'Switch', k = [c.value, c.footprint, c.part, c.mpn ?? ''].join('|'), l = m.get(k)
    if (l) { l.refs.push(c.ref); l.qty++ } else m.set(k, { refs: [c.ref], qty: 1, value: c.value, footprint: c.footprint.split(':').pop()!, part: c.part, mpn: c.mpn ?? (generic ? '' : c.value), manufacturer: d.manufacturer ?? '', description: d.description, datasheet: d.datasheet })
  }
  return [...m.values()]
}
export const bomCsv = (p: Project) => csv([['Designator', 'Qty', 'Value', 'Footprint', 'Manufacturer', 'MPN', 'Description', 'Datasheet'], ...bom(p).map(l => [l.refs.join(' '), l.qty, l.value, l.footprint, l.manufacturer, l.mpn, l.description, l.datasheet])])
