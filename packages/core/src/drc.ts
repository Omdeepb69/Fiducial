import type { Finding, Project, Severity } from './types.ts'
import { gap, placedBody, placedPads, segShape, dotShape, type Shape } from './geometry.ts'
import { copperLayers } from './ops.ts'
import { connectivity, type Connectivity } from './connectivity.ts'
import { fillZones, type Filled } from './pour.ts'
import { powerTree } from './erc.ts'
import { currentCapacity, tracesToLength } from './signal.ts'
import { fmt } from './units.ts'

export interface DrcReport { findings: Finding[]; connectivity: Connectivity; fills: Filled[]; ms: number }

export function runDrc(p: Project): DrcReport {
  const t0 = Date.now(), out: Finding[] = [], B = p.board, R = B.rules, L = copperLayers(B), o = B.outline
  let n = 0
  const add = (rule: string, severity: Severity, title: string, detail: string, x: Partial<Finding> = {}) => out.push({ id: `${rule}#${n++}`, rule, severity, title, detail, ...x })
  const pads = placedPads(p), fills = fillZones(p, pads), con = connectivity(p, pads, fills)
  const name = (id: string) => p.nets[id]?.name ?? 'no net', cl = (id: string) => B.classes.find(c => c.name === p.nets[id]?.cls)?.clearance ?? R.clearance
  const unplaced = Object.values(p.components).filter(c => p.footprints[c.footprint] && !c.board)
  if (unplaced.length) add('unplaced', 'error', `${unplaced.length} component${unplaced.length > 1 ? 's are' : ' is'} not on the board`, unplaced.map(c => c.ref).join(', '), { components: unplaced.map(c => c.id) })

  interface Item { net: string; layers: number[]; s: Shape; label: string; comp?: string; np?: boolean }
  const items: Item[] = []
  for (const q of pads) items.push({ net: q.net, layers: q.layers === '*' ? L.map((_, i) => i) : [q.layers === 'F' ? 0 : L.length - 1], s: q.shape, label: `${q.comp.ref} pad ${q.pad.num || '(hole)'}`, comp: q.comp.id, np: q.pad.type === 'npth' })
  for (const t of B.tracks) {
    if (t.w < R.trackMin - 1e-6) add('track-width', 'error', `Track on ${name(t.net)} is too thin`, `${t.w} mm; the minimum is ${R.trackMin} mm.`, { nets: [t.net], at: { ...t.pts[0], layer: t.layer } })
    for (let i = 1; i < t.pts.length; i++) items.push({ net: t.net, layers: [L.indexOf(t.layer)], s: segShape(t.pts[i - 1], t.pts[i], t.w), label: `${name(t.net)} track` })
  }
  for (const v of B.vias) {
    if (v.dia < R.viaDiaMin - 1e-6 || v.drill < R.drillMin - 1e-6 || (v.dia - v.drill) / 2 < R.annularMin - 1e-6) add('via-size', 'error', `Via on ${name(v.net)} breaks the size rules`, `${v.dia} mm pad, ${v.drill} mm drill.`, { nets: [v.net], at: { x: v.x, y: v.y } })
    items.push({ net: v.net, layers: L.map((_, i) => i), s: dotShape(v.x, v.y, v.dia), label: `${name(v.net)} via` })
  }
  const cell = 2, grid = new Map<number, number[]>(), pairs = new Set<number>()
  items.forEach((it, i) => { for (let x = Math.floor((it.s.x1 - 0.3) / cell); x <= Math.floor((it.s.x2 + 0.3) / cell); x++) for (let y = Math.floor((it.s.y1 - 0.3) / cell); y <= Math.floor((it.s.y2 + 0.3) / cell); y++) { const k = (x + 500) * 4096 + y + 500, l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]) } })
  for (const l of grid.values()) for (let a = 0; a < l.length; a++) for (let b = a + 1; b < l.length; b++) {
    const i = items[l[a]], j = items[l[b]]
    if ((i.net === j.net && i.net) || (i.comp && i.comp === j.comp) || !i.layers.some(x => j.layers.includes(x))) continue
    const need = Math.max(R.clearance, cl(i.net), cl(j.net))
    if (i.s.x1 - need > j.s.x2 || j.s.x1 - need > i.s.x2 || i.s.y1 - need > j.s.y2 || j.s.y1 - need > i.s.y2) continue
    const k = Math.min(l[a], l[b]) * 100003 + Math.max(l[a], l[b]); if (pairs.has(k)) continue; pairs.add(k)
    const g = gap(i.s, j.s)
    if (g < need - 1e-3) add(g <= 0 ? 'short' : 'clearance', 'error', g <= 0 ? `${i.label} touches ${j.label}` : `${i.label} is too close to ${j.label}`, g <= 0 ? `${name(i.net)} and ${name(j.net)} are shorted.` : `${g.toFixed(3)} mm apart; ${need} mm is required.`, { nets: [i.net, j.net].filter(Boolean), components: [i.comp, j.comp].filter((x): x is string => !!x), at: { x: i.s.pts[0].x, y: i.s.pts[0].y, layer: L[i.layers.find(x => j.layers.includes(x))!] } })
  }
  for (const i of items) { if (i.np) continue; const d = Math.min(i.s.x1 - o.x, i.s.y1 - o.y, o.x + o.w - i.s.x2, o.y + o.h - i.s.y2); if (d < R.edgeClearance - 1e-3) add('edge', i.comp ? 'warning' : 'error', `${i.label} is too close to the board edge`, d < 0 ? 'It hangs over the edge.' : `${d.toFixed(2)} mm; ${R.edgeClearance} mm is required.`, { nets: i.net ? [i.net] : [], components: i.comp ? [i.comp] : [], at: { x: i.s.pts[0].x, y: i.s.pts[0].y } }) }
  const holes = [...B.vias.map(v => ({ x: v.x, y: v.y, d: v.drill, t: `${name(v.net)} via` })), ...pads.filter(q => q.pad.drill).map(q => ({ x: q.x, y: q.y, d: Math.max(q.pad.drill!.w, q.pad.drill!.h), t: `${q.comp.ref} hole`, c: q.comp.id })), ...B.holes.map(h => ({ x: h.x, y: h.y, d: h.d, t: 'mounting hole' }))] as { x: number; y: number; d: number; t: string; c?: string }[]
  for (let a = 0; a < holes.length; a++) for (let b = a + 1; b < holes.length; b++) { const g = Math.hypot(holes[a].x - holes[b].x, holes[a].y - holes[b].y) - (holes[a].d + holes[b].d) / 2; if (g < R.holeToHole - 1e-3 && !(holes[a].c && holes[a].c === holes[b].c)) add('hole-spacing', 'error', `${holes[a].t} is too close to ${holes[b].t}`, `${g.toFixed(2)} mm between drills; ${R.holeToHole} mm is required.`, { at: { x: holes[a].x, y: holes[a].y } }) }

  const placed = Object.values(p.components).filter(c => c.board && p.footprints[c.footprint]).map(c => ({ c, b: placedBody(c, p.footprints[c.footprint], 0) }))
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) { const a = placed[i], b = placed[j]; if (a.c.board!.side !== b.c.board!.side) continue; const w = Math.min(a.b.x2, b.b.x2) - Math.max(a.b.x1, b.b.x1), h = Math.min(a.b.y2, b.b.y2) - Math.max(a.b.y1, b.b.y1); if (w > 0.01 && h > 0.01) add('overlap', 'error', `${a.c.ref} and ${b.c.ref} overlap`, `By ${w.toFixed(2)} × ${h.toFixed(2)} mm.`, { components: [a.c.id, b.c.id], at: { x: (a.b.x1 + a.b.x2) / 2, y: (a.b.y1 + a.b.y2) / 2 } }) }

  for (const w of con.airwires) add('unrouted', 'error', `${name(w.net)} is not finished`, `${w.from} and ${w.to} are not joined by copper.`, { nets: [w.net], at: w.a })

  for (const d of B.diffPairs) {
    const a = netLen(p, d.p), b = netLen(p, d.n)
    if (a && b && Math.abs(a - b) > d.maxSkew) add('diff-skew', 'warning', `${d.name} pair is mismatched`, `The two sides differ by ${Math.abs(a - b).toFixed(2)} mm; the limit is ${d.maxSkew} mm.`, { nets: [d.p, d.n] })
  }
  for (const r of powerTree(p)) {
    const w = Math.min(...B.tracks.filter(t => t.net === r.net).map(t => t.w), Infinity)
    if (!Number.isFinite(w) || !r.peak || fills.some(f => f.zone.net === r.net && f.islands.length)) continue
    const cap = currentCapacity(w, 0.035, 10, true)
    if (cap < r.peak) add('current', 'warning', `Narrowest ${r.rail} track runs warm at full load`, `${w} mm carries about ${fmt(cap, 'A')} for a 10 °C rise; peak load is ${fmt(r.peak, 'A')}. Short necks at fine-pitch pins are usually fine.`, { nets: [r.net] })
  }
  const rank: Record<Severity, number> = { error: 0, warning: 1, unknown: 2, info: 3 }
  return { findings: out.sort((a, b) => rank[a.severity] - rank[b.severity]), connectivity: con, fills, ms: Date.now() - t0 }
}
function netLen(p: Project, key: string) { const n = Object.values(p.nets).find(x => x.id === key || x.name === key); return n ? tracesToLength(p, n.id) : 0 }
