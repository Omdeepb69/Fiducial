import type { Project, Pt } from './types.ts'
import { copperLayers } from './ops.ts'
import { gap, placedPads, pointGap, segShape, dotShape } from './geometry.ts'
import { fillZones, type Filled } from './pour.ts'
import { powerTree } from './erc.ts'

export interface HeatSource { ref: string; watts: number; at: Pt; size: { w: number; h: number }; basis: string }
export interface ThermalMap { nx: number; ny: number; cell: number; t: number[]; ambient: number; max: number; hot: Pt; sources: HeatSource[]; missing: string[]; assumptions: string[] }

const scan = (island: { outer: Pt[]; holes: Pt[][] }, y: number) => { const xs: number[] = []; for (const l of [island.outer, ...island.holes]) for (let i = 0, j = l.length - 1; i < l.length; j = i++) { const a = l[i], b = l[j]; if ((a.y > y) !== (b.y > y)) xs.push(a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x)) } return xs.sort((a, b) => a - b) }

/** Steady-state board temperature. Two-dimensional conduction through real copper coverage, with still-air cooling on both faces. */
export function thermal(p: Project, ambient = 25, extra: Record<string, number> = {}, fills: Filled[] = fillZones(p)): ThermalMap {
  const o = p.board.outline, cell = Math.max(0.5, Math.max(o.w, o.h) / 120), nx = Math.ceil(o.w / cell), ny = Math.ceil(o.h / cell)
  const kCu = 0.385, kFr = 0.0003, hAir = 10e-6 // W/(mm K), W/(mm K), W/(mm2 K) per face
  const thick = p.board.stack.filter(l => l.kind === 'dielectric').reduce((s, l) => s + l.thickness, 0), sheet = new Float64Array(nx * ny).fill(kFr * thick)
  for (const f of fills) { const t = p.board.stack.find(l => l.name === f.zone.layer)?.thickness ?? 0.035; for (const i of f.islands) for (let y = 0; y < ny; y++) { const xs = scan(i, o.y + (y + 0.5) * cell); for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.floor((xs[k] - o.x) / cell)); x < Math.min(nx, (xs[k + 1] - o.x) / cell); x++) { const c = Math.min(o.x + (x + 1) * cell, xs[k + 1]) - Math.max(o.x + x * cell, xs[k]); if (c > 0) sheet[y * nx + x] += kCu * t * c / cell } } }
  for (const t of p.board.tracks) { const th = p.board.stack.find(l => l.name === t.layer)?.thickness ?? 0.035; for (let i = 1; i < t.pts.length; i++) { const a = t.pts[i - 1], b = t.pts[i], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / cell)); for (let k = 0; k <= n; k++) { const x = Math.floor((a.x + (b.x - a.x) * k / n - o.x) / cell), y = Math.floor((a.y + (b.y - a.y) * k / n - o.y) / cell); if (x >= 0 && y >= 0 && x < nx && y < ny) sheet[y * nx + x] += kCu * th * Math.min(1, t.w / cell) * 0.7 } } }
  const { sources, missing } = heatSources(p, extra), q = new Float64Array(nx * ny)
  for (const s of sources) { const cells: number[] = []; for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (Math.abs(o.x + (x + 0.5) * cell - s.at.x) <= Math.max(cell / 2, s.size.w / 2) && Math.abs(o.y + (y + 0.5) * cell - s.at.y) <= Math.max(cell / 2, s.size.h / 2)) cells.push(y * nx + x); for (const c of cells) q[c] += s.watts / cells.length }
  const T = new Float64Array(nx * ny), G = 2 * hAir * cell * cell, mean = (a: number, b: number) => 2 * a * b / (a + b)
  // Successive over-relaxation; starts from the uniform balance so it converges quickly.
  T.fill(sources.reduce((s, x) => s + x.watts, 0) / (G * nx * ny))
  for (let it = 0; it < 6000; it++) { let d = 0; for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const i = y * nx + x; let g = G, s = q[i]; if (x) { const k = mean(sheet[i], sheet[i - 1]); g += k; s += k * T[i - 1] } if (x < nx - 1) { const k = mean(sheet[i], sheet[i + 1]); g += k; s += k * T[i + 1] } if (y) { const k = mean(sheet[i], sheet[i - nx]); g += k; s += k * T[i - nx] } if (y < ny - 1) { const k = mean(sheet[i], sheet[i + nx]); g += k; s += k * T[i + nx] } const n = T[i] + 1.92 * (s / g - T[i]); d = Math.max(d, Math.abs(n - T[i])); T[i] = n } if (d < 1e-4) break }
  let m = 0; for (let i = 1; i < T.length; i++) if (T[i] > T[m]) m = i
  return { nx, ny, cell, t: Array.from(T, v => Math.round((v + ambient) * 100) / 100), ambient, max: T[m] + ambient, hot: { x: o.x + (m % nx + 0.5) * cell, y: o.y + (Math.floor(m / nx) + 0.5) * cell }, sources, missing, assumptions: ['Still air, 10 W/(m²·K) on each face, no enclosure', 'Board surface temperature; chip junctions run hotter by power × junction-to-board resistance', 'Typical currents from datasheets'] }
}
function heatSources(p: Project, extra: Record<string, number>): { sources: HeatSource[]; missing: string[] } {
  const sources: HeatSource[] = [], missing: string[] = []
  const size = (id: string) => { const f = p.footprints[p.components[id].footprint], xs = f.pads.map(q => q.x), ys = f.pads.map(q => q.y); return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) } }
  const push = (id: string, watts: number, basis: string) => { const c = p.components[id]; if (c.board && watts > 0) sources.push({ ref: c.ref, watts, at: { x: c.board.x, y: c.board.y }, size: size(id), basis }) }
  const seen = new Set<string>()
  for (const r of powerTree(p)) { if (r.loss) { push(r.source, r.loss, `(${r.vin} − ${r.volts}) V × ${(r.typical * 1000).toFixed(0)} mA`); seen.add(p.components[r.source].ref) } for (const l of r.loads) { const c = Object.values(p.components).find(x => x.ref === l.ref)!; seen.add(l.ref); if (l.typ !== undefined && r.volts) push(c.id, l.typ * r.volts, `${r.volts} V × ${(l.typ * 1000).toFixed(1)} mA typical`); else missing.push(l.ref) } }
  for (const [ref, w] of Object.entries(extra)) { const c = Object.values(p.components).find(x => x.ref === ref); if (c) push(c.id, w, 'entered by hand') }
  return { sources, missing }
}

export interface IrDrop { net: string; name: string; source: string; volts: number; worst: { ref: string; drop: number; amps: number }[]; missing: string[]; cells: number }

/** DC voltage drop across the copper that was actually drawn, solved as a resistor mesh. */
export function irDrop(p: Project, netId: string, fills: Filled[] = fillZones(p)): IrDrop | undefined {
  const r = powerTree(p).find(x => x.net === netId); if (!r) return undefined
  const o = p.board.outline, L = copperLayers(p.board), G = Math.max(0.15, Math.sqrt(o.w * o.h * L.length / 160000)), nx = Math.ceil(o.w / G), ny = Math.ceil(o.h / G), N = nx * ny * L.length
  const cu = new Uint8Array(N), id = (l: number, x: number, y: number) => (l * ny + y) * nx + x, X = (x: number) => o.x + (x + 0.5) * G, Y = (y: number) => o.y + (y + 0.5) * G
  const paint = (l: number, s: ReturnType<typeof segShape>) => { for (let y = Math.max(0, Math.floor((s.y1 - o.y) / G)); y <= Math.min(ny - 1, (s.y2 - o.y) / G); y++) for (let x = Math.max(0, Math.floor((s.x1 - o.x) / G)); x <= Math.min(nx - 1, (s.x2 - o.x) / G); x++) if (pointGap(X(x), Y(y), s) < G * 0.35) cu[id(l, x, y)] = 1 }
  const pads = placedPads(p).filter(q => q.net === netId)
  for (const q of pads) for (const l of q.layers === '*' ? L.map((_, i) => i) : [q.layers === 'F' ? 0 : L.length - 1]) paint(l, q.shape)
  for (const t of p.board.tracks) if (t.net === netId) for (let i = 1; i < t.pts.length; i++) paint(L.indexOf(t.layer), segShape(t.pts[i - 1], t.pts[i], t.w))
  for (const f of fills) if (f.zone.net === netId) for (const i of f.islands) for (let y = 0; y < ny; y++) { const xs = scan(i, Y(y)); for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil((xs[k] - o.x) / G - 0.5)); x < nx && X(x) <= xs[k + 1]; x++) cu[id(L.indexOf(f.zone.layer), x, y)] = 1 }
  const vias = p.board.vias.filter(v => v.net === netId), links = new Map<number, [number, number][]>()
  const rho = 1.72e-5, g = L.map(l => (p.board.stack.find(s => s.name === l)!.thickness) / rho)
  const link = (a: number, b: number, c: number) => { links.set(a, [...(links.get(a) ?? []), [b, c]]); links.set(b, [...(links.get(b) ?? []), [a, c]]) }
  const depth = p.board.stack.reduce((s, l) => s + l.thickness, 0)
  for (const v of [...vias, ...pads.filter(q => q.layers === '*').map(q => ({ x: q.x, y: q.y, drill: q.pad.drill?.w ?? 0.3, dia: q.pad.w }))]) { const x = Math.floor((v.x - o.x) / G), y = Math.floor((v.y - o.y) / G); if (x < 0 || y < 0 || x >= nx || y >= ny) continue; for (let l = 0; l + 1 < L.length; l++) { for (const m of [l, l + 1]) paint(m, dotShape(v.x, v.y, v.dia)); link(id(l, x, y), id(l + 1, x, y), Math.PI * v.drill * 0.02 / (rho * depth / (L.length - 1))) } }
  const src = pads.find(q => q.comp.id === r.source); if (!src) return undefined
  const cellOf = (q: typeof src) => id(q.layers === 'B' ? L.length - 1 : 0, Math.min(nx - 1, Math.max(0, Math.floor((q.x - o.x) / G))), Math.min(ny - 1, Math.max(0, Math.floor((q.y - o.y) / G))))
  const b = new Float64Array(N), sinks: { ref: string; amps: number; cell: number }[] = []
  for (const l of r.loads) { if (!l.peak) continue; const q = pads.find(x => x.comp.ref === l.ref); if (q) { const c = cellOf(q); b[c] -= l.peak; sinks.push({ ref: l.ref, amps: l.peak, cell: c }) } }
  const s0 = cellOf(src), live: number[] = [], seen = new Uint8Array(N), stack = [s0]; seen[s0] = 1
  const nb = (i: number): [number, number][] => { const l = Math.floor(i / (nx * ny)), c = i % (nx * ny), x = c % nx, y = (c - x) / nx, k: [number, number][] = [...(links.get(i) ?? [])]; if (x && cu[i - 1]) k.push([i - 1, g[l]]); if (x < nx - 1 && cu[i + 1]) k.push([i + 1, g[l]]); if (y && cu[i - nx]) k.push([i - nx, g[l]]); if (y < ny - 1 && cu[i + nx]) k.push([i + nx, g[l]]); return k }
  while (stack.length) { const i = stack.pop()!; live.push(i); for (const [j] of nb(i)) if (!seen[j]) { seen[j] = 1; stack.push(j) } }
  const at = new Int32Array(N).fill(-1); live.forEach((c, i) => { at[c] = i })
  const M = live.length, ptr = new Int32Array(M + 1), col: number[] = [], val: number[] = [], diag = new Float64Array(M), rhs = new Float64Array(M)
  live.forEach((c, i) => { let d = 0; if (c !== s0) for (const [j, w] of nb(c)) { d += w; if (j !== s0) { col.push(at[j]); val.push(w) } } diag[i] = c === s0 ? 1 : d; rhs[i] = c === s0 ? 0 : b[c]; ptr[i + 1] = col.length })
  const x = new Float64Array(M), res = rhs.slice(), z = new Float64Array(M), d = new Float64Array(M), q = new Float64Array(M)
  for (let i = 0; i < M; i++) { z[i] = res[i] / diag[i]; d[i] = z[i] } let rz = 0; for (let i = 0; i < M; i++) rz += res[i] * z[i]
  for (let it = 0; it < 4000 && rz > 1e-16; it++) { let dq = 0; for (let i = 0; i < M; i++) { let s = diag[i] * d[i]; for (let k = ptr[i]; k < ptr[i + 1]; k++) s -= val[k] * d[col[k]]; q[i] = s; dq += d[i] * s } const a = rz / dq; let nz = 0; for (let i = 0; i < M; i++) { x[i] += a * d[i]; res[i] -= a * q[i]; z[i] = res[i] / diag[i]; nz += res[i] * z[i] } const be = nz / rz; rz = nz; for (let i = 0; i < M; i++) d[i] = z[i] + be * d[i] }
  void gap
  return { net: netId, name: p.nets[netId].name, source: p.components[r.source].ref, volts: r.volts ?? 0, worst: sinks.filter(k => at[k.cell] >= 0).map(k => ({ ref: k.ref, amps: k.amps, drop: -x[at[k.cell]] })).sort((a, b) => b.drop - a.drop), missing: r.unknown, cells: M }
}
