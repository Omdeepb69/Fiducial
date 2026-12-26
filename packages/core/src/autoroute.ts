import type { NetClass, Project, Pt, Track, Via, Zone } from './types.ts'
import type { Op } from './ops.ts'
import { copperLayers, uid } from './ops.ts'
import { gap, outlinePolygon, placedPads, pointGap, segShape, dotShape, type PlacedPad, type Shape } from './geometry.ts'
import { isGround } from './erc.ts'
import { connectivity } from './connectivity.ts'

export interface RouteOptions { grid?: number; pours?: boolean; nets?: string[]; onProgress?: (done: number, total: number) => void; deadlineMs?: number }
export interface RouteResult { ops: Op[]; routed: number; failed: { net: string; from: string }[]; ms: number; rips: number }

/** Grid maze router with rip-up and retry. Obstacles use exact distances, so what it draws passes the same clearance test as the rule check. */
export function autoroute(p: Project, opt: RouteOptions = {}): RouteResult {
  const t0 = Date.now(), G = opt.grid ?? 0.1, B = p.board, o = B.outline, L = copperLayers(B), nl = L.length
  const signal = L.map((l, i) => B.stack.find(s => s.name === l)?.role !== 'plane' || nl === 2 ? i : -1).filter(i => i >= 0)
  const W = Math.ceil(o.w / G) + 1, H = Math.ceil(o.h / G) + 1, N = W * H
  const pads = placedPads(p), gnd = Object.values(p.nets).find(isGround)
  const cls = (net: string): NetClass => B.classes.find(c => c.name === p.nets[net]?.cls) ?? B.classes[0]
  const only = opt.nets ? new Set(opt.nets) : undefined
  let tracks: Track[] = only ? B.tracks.filter(t => !only.has(t.net)) : [], vias: Via[] = only ? B.vias.filter(t => !only.has(t.net)) : []
  const zones: Zone[] = [...B.zones]
  if (opt.pours !== false && gnd) {
    const poly = outlinePolygon(o, 0), planes = nl === 2 ? L : [L[0], L[1], L[nl - 1]]
    for (const l of planes) if (!zones.some(z => z.layer === l && z.net === gnd.id)) zones.push({ id: uid('z'), net: gnd.id, layer: l, outline: poly, clearance: 0.2, minWidth: 0.2, priority: 1 })
    if (nl === 4) { const rail = Object.values(p.nets).filter(n => n.id !== gnd.id && n.volts !== undefined).sort((a, b) => b.pins.length - a.pins.length)[0]; if (rail && !zones.some(z => z.layer === L[2])) zones.push({ id: uid('z'), net: rail.id, layer: L[2], outline: poly, clearance: 0.2, minWidth: 0.2, priority: 1 }) }
  }
  const planeLayer = new Map<string, number>(); for (const z of zones) { const i = L.indexOf(z.layer); if (nl === 4 ? !signal.includes(i) : z.net === gnd?.id && i === nl - 1) planeLayer.set(z.net, i) }

  // hard: 1 = never usable by this net. soft: index+1 of another net's routed copper that could be ripped up.
  const hard = L.map(() => new Uint8Array(N)), vhard = new Uint8Array(N), soft = L.map(() => new Uint16Array(N)), vsoft = new Uint16Array(N)
  const paint = (arr: Uint8Array | Uint16Array, s: Shape, grow: number, v: number) => {
    // A diagonal step passes closer to a corner than either of its ends, by at most half a cell diagonal.
    const r = Math.sqrt(grow * grow + G * G / 2), x1 = Math.max(0, Math.ceil((s.x1 - r - o.x) / G)), x2 = Math.min(W - 1, Math.floor((s.x2 + r - o.x) / G)), y1 = Math.max(0, Math.ceil((s.y1 - r - o.y) / G)), y2 = Math.min(H - 1, Math.floor((s.y2 + r - o.y) / G))
    for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) { const i = y * W + x; if (arr[i] !== v && pointGap(o.x + x * G, o.y + y * G, s) < r) arr[i] = v }
  }
  const netIds = Object.keys(p.nets), idx = new Map(netIds.map((n, i) => [n, i + 1]))
  const padLayers = (q: PlacedPad) => q.layers === '*' ? L.map((_, i) => i) : [q.layers === 'F' ? 0 : nl - 1]
  const corner = o.r, edgeDist = new Float32Array(N)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const px = x * G, py = y * G, dx = Math.min(px, o.w - px), dy = Math.min(py, o.h - py); edgeDist[y * W + x] = dx < corner && dy < corner ? corner - Math.hypot(corner - dx, corner - dy) : Math.min(dx, dy) }

  function buildMaps(net: string, w: number, c: NetClass) {
    for (const a of hard) a.fill(0); for (const a of soft) a.fill(0); vhard.fill(0); vsoft.fill(0)
    const ew = B.rules.edgeClearance + w / 2, ev = B.rules.edgeClearance + c.viaDia / 2
    for (let i = 0; i < N; i++) { const d = edgeDist[i]; if (d < ev) { vhard[i] = 1; if (d < ew) for (const a of hard) a[i] = 1 } }
    for (const h of B.holes) { const s = dotShape(h.x, h.y, h.d); for (const a of hard) paint(a, s, ew, 1); paint(vhard, s, ev, 1) }
    for (const q of pads) {
      const np = q.pad.type === 'npth', cl = np ? B.rules.edgeClearance : Math.max(c.clearance, q.net ? cls(q.net).clearance : 0)
      if (q.net !== net || np) { for (const l of padLayers(q)) paint(hard[l], q.shape, cl + w / 2, 1); paint(vhard, q.shape, cl + c.viaDia / 2, 1) }
      else if (q.pad.type === 'smd' && q.pad.w * q.pad.h < 6) paint(vhard, q.shape, c.viaDia / 2 - 0.05, 1)
      if (q.pad.drill) paint(vhard, dotShape(q.x, q.y, Math.max(q.pad.drill.w, q.pad.drill.h)), c.viaDrill / 2 + B.rules.holeToHole, 1)
    }
    for (const t of tracks) { if (t.net === net) continue; const l = L.indexOf(t.layer), cl = Math.max(c.clearance, cls(t.net).clearance), v = idx.get(t.net)!; for (let i = 1; i < t.pts.length; i++) { const s = segShape(t.pts[i - 1], t.pts[i], t.w); paint(soft[l], s, cl + w / 2, v); paint(vsoft, s, cl + c.viaDia / 2, v) } }
    for (const q of vias) { const s = dotShape(q.x, q.y, q.dia); if (q.net !== net) { const cl = Math.max(c.clearance, cls(q.net).clearance), v = idx.get(q.net)!; for (const a of soft) paint(a, s, cl + w / 2, v); paint(vsoft, s, cl + c.viaDia / 2, v) } else paint(vhard, dotShape(q.x, q.y, q.drill), c.viaDrill / 2 + B.rules.holeToHole, 1) }
  }

  const gs = new Float32Array(N * nl), from = new Int32Array(N * nl), stamp = new Uint32Array(N * nl), closed = new Uint32Array(N * nl); let tick = 0
  const heapF = new Float64Array(3_000_000), heapI = new Int32Array(3_000_000)
  const congestion = new Map<string, number>()
  const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, 1, 1, 1, 0, -1, -1, -1]

  /** Best path from the start cells to any goal cell. ripCost of Infinity forbids touching other nets. */
  function search(starts: number[], goal: Uint8Array, box: { x1: number; y1: number; x2: number; y2: number } | undefined, ripCost: number, viaGoal: number): { path: number[] } | undefined {
    tick++; let hs = 0
    const push = (f: number, i: number) => { if (hs >= heapI.length - 1) return; let k = hs++; while (k) { const q = (k - 1) >> 1; if (heapF[q] <= f) break; heapF[k] = heapF[q]; heapI[k] = heapI[q]; k = q } heapF[k] = f; heapI[k] = i }
    const pop = () => { const r = heapI[0], f = heapF[--hs], i = heapI[hs]; let k = 0; for (;;) { let c = 2 * k + 1; if (c >= hs) break; if (c + 1 < hs && heapF[c + 1] < heapF[c]) c++; if (f <= heapF[c]) break; heapF[k] = heapF[c]; heapI[k] = heapI[c]; k = c } heapF[k] = f; heapI[k] = i; return r }
    const h = (x: number, y: number) => { if (!box) return 0; const a = x < box.x1 ? box.x1 - x : x > box.x2 ? x - box.x2 : 0, b = y < box.y1 ? box.y1 - y : y > box.y2 ? y - box.y2 : 0; return a > b ? a + 0.414 * b : b + 0.414 * a }
    for (const s of starts) { gs[s] = 0; from[s] = -1; stamp[s] = tick; const c = s % N; push(h(c % W, Math.floor(c / W)), s) }
    let expand = 0
    while (hs) {
      const cur = pop(); if (closed[cur] === tick) continue; closed[cur] = tick
      const l = Math.floor(cur / N), c = cur - l * N, x = c % W, y = (c - x) / W, g = gs[cur]
      if (goal[cur] || (viaGoal >= 0 && l === viaGoal)) { const path: number[] = []; let q = cur; while (q >= 0) { path.push(q); q = from[q] } return { path: path.reverse() } }
      if (++expand > 1_400_000) return undefined
      const pv = from[cur], pd = pv >= 0 && Math.floor(pv / N) === l ? dirOf(pv - l * N, c) : -1
      if (signal.includes(l)) for (let d = 0; d < 8; d++) {
        const nx = x + DX[d], ny = y + DY[d]; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue
        const n = ny * W + nx, k = l * N + n; if (hard[l][n]) continue
        const v = soft[l][n]; if (v && ripCost === Infinity) continue
        const turn = pd < 0 ? 0 : Math.min((d - pd + 8) % 8, (pd - d + 8) % 8); if (turn > 2) continue
        const ng = g + (d % 2 ? 1.414 : 1) * (nl === 2 && l === 1 ? 1.35 : 1) + turn * 0.6 + (v ? ripCost * (1 + (congestion.get(netIds[v - 1]) ?? 0)) : 0)
        if (stamp[k] !== tick || ng < gs[k] - 1e-4) { stamp[k] = tick; gs[k] = ng; from[k] = cur; push(ng + h(nx, ny), k) }
      }
      if (!vhard[c] && (!vsoft[c] || ripCost !== Infinity)) for (let m = 0; m < nl; m++) {
        if (m === l || (!signal.includes(m) && m !== viaGoal)) continue
        const k = m * N + c; if (signal.includes(m) && hard[m][c]) continue
        const ng = g + 14 + (vsoft[c] ? ripCost * 4 : 0)
        if (stamp[k] !== tick || ng < gs[k] - 1e-4) { stamp[k] = tick; gs[k] = ng; from[k] = cur; push(ng + h(x, y), k) }
      }
    }
    return undefined
  }
  const dirOf = (a: number, b: number) => { const ax = a % W, ay = (a - ax) / W, bx = b % W, by = (b - bx) / W, dx = Math.sign(bx - ax), dy = Math.sign(by - ay); for (let d = 0; d < 8; d++) if (DX[d] === dx && DY[d] === dy) return d; return -1 }
  const goal = new Uint8Array(N * nl)
  const cellsOf = (q: PlacedPad): number[] => {
    const out: number[] = [], s = q.shape, m = 0.02
    for (let y = Math.max(0, Math.ceil((s.y1 - o.y) / G)); y <= Math.min(H - 1, (s.y2 - o.y) / G); y++) for (let x = Math.max(0, Math.ceil((s.x1 - o.x) / G)); x <= Math.min(W - 1, (s.x2 - o.x) / G); x++) if (pointGap(o.x + x * G, o.y + y * G, s) < -m) for (const l of padLayers(q)) if (signal.includes(l)) out.push(l * N + y * W + x)
    if (!out.length) { const x = Math.round((q.x - o.x) / G), y = Math.round((q.y - o.y) / G); if (x >= 0 && y >= 0 && x < W && y < H) for (const l of padLayers(q)) if (signal.includes(l)) out.push(l * N + y * W + x) }
    return out
  }
  const at = (i: number): Pt => { const c = i % N, x = c % W; return { x: Math.round((o.x + x * G) * 1e4) / 1e4, y: Math.round((o.y + (c - x) / W * G) * 1e4) / 1e4 } }

  function commit(net: string, path: number[], w: number, c: NetClass) {
    let run: number[] = []
    const flush = () => { if (run.length > 1) { const pts: Pt[] = []; run.forEach((q, i) => { if (i === 0 || i === run.length - 1 || dirOf(run[i - 1] % N, q % N) !== dirOf(q % N, run[i + 1] % N)) pts.push(at(q)) }); tracks.push({ id: uid('t'), net, layer: L[Math.floor(run[0] / N)], w, pts }) } run = [] }
    for (let i = 0; i < path.length; i++) {
      if (run.length && Math.floor(run[run.length - 1] / N) !== Math.floor(path[i] / N)) { const q = at(path[i]); flush(); vias.push({ id: uid('v'), net, x: q.x, y: q.y, dia: c.viaDia, drill: c.viaDrill }) }
      run.push(path[i])
    }
    flush()
  }

  /** Nets whose copper is really too close to a new path, measured exactly. One grid cell can only remember one of them. */
  function conflicts(net: string, path: number[], w: number, c: NetClass): Set<string> {
    const S: { s: Shape; l: number }[] = [], out = new Set<string>()
    for (let i = 1; i < path.length; i++) { const a = Math.floor(path[i - 1] / N), b = Math.floor(path[i] / N); if (a !== b) { const q = at(path[i]); S.push({ s: dotShape(q.x, q.y, c.viaDia), l: -1 }) } else S.push({ s: segShape(at(path[i - 1]), at(path[i]), w), l: a }) }
    const near = (a: Shape, b: Shape, m: number) => a.x1 - m < b.x2 && b.x1 - m < a.x2 && a.y1 - m < b.y2 && b.y1 - m < a.y2 && gap(a, b) < m - 1e-6
    for (const t of tracks) { if (t.net === net || out.has(t.net)) continue; const l = L.indexOf(t.layer), m = Math.max(c.clearance, cls(t.net).clearance); for (let i = 1; i < t.pts.length && !out.has(t.net); i++) { const s = segShape(t.pts[i - 1], t.pts[i], t.w); if (S.some(q => (q.l < 0 || q.l === l) && near(q.s, s, m))) out.add(t.net) } }
    for (const v of vias) { if (v.net === net || out.has(v.net)) continue; const s = dotShape(v.x, v.y, v.dia), m = Math.max(c.clearance, cls(v.net).clearance); if (S.some(q => near(q.s, s, m))) out.add(v.net) }
    return out
  }

  /** Connects every pad of a net. Returns the pads that could not be reached. */
  function routeNet(net: string, ripCost: number, pair?: PlacedPad[]): { failed: PlacedPad[]; ripped: Set<number> } {
    const full = cls(net), slim: NetClass = { ...full, viaDia: Math.max(0.5, B.rules.viaDiaMin), viaDrill: Math.min(full.viaDrill, 0.3) }, c = full, mine = pair ?? pads.filter(q => q.net === net && q.pad.type !== 'npth'), ripped = new Set<number>(), failed: PlacedPad[] = []
    if (mine.length < 2) return { failed, ripped }
    const plane = pair ? undefined : planeLayer.get(net), widths = [...new Set([c.track, Math.min(c.track, 0.3), Math.min(c.track, 0.2), B.rules.trackMin < 0.15 ? Math.min(c.track, 0.15) : c.track])]
    const seedList = plane !== undefined ? mine.filter(q => q.layers !== '*') : mine
    // Order pads along a nearest-neighbour chain so early links are short.
    const order: PlacedPad[] = [], left = [...seedList]
    if (plane === undefined) order.push(left.shift()!)
    while (left.length) { let b = 0, bd = Infinity; left.forEach((q, i) => { const d = order.length ? Math.min(...order.map(r => Math.hypot(r.x - q.x, r.y - q.y))) : 0; if (d < bd) { bd = d; b = i } }); order.push(left.splice(b, 1)[0]) }
    const tree: number[] = plane === undefined ? cellsOf(order[0]) : []
    let built = -1
    for (const q of plane === undefined ? order.slice(1) : order) {
      const start = cellsOf(q); if (!start.length) { failed.push(q); continue }
      if (plane !== undefined && start.some(s => tree.includes(s))) continue
      if (plane !== undefined) { const joined = mine.find(m => m.layers === '*' && m.comp.id === q.comp.id && gap(m.shape, q.shape) <= 0); if (joined) { tree.push(...start); continue } }
      let done = false
      let near: { x1: number; y1: number; x2: number; y2: number } | undefined
      if (plane === undefined) { near = { x1: W, y1: H, x2: 0, y2: 0 }; for (const t of tree) { const k = t % N, x = k % W, y = (k - x) / W; if (x < near.x1) near.x1 = x; if (x > near.x2) near.x2 = x; if (y < near.y1) near.y1 = y; if (y > near.y2) near.y2 = y } }
      // Widest first, then the narrowest the rules allow, then push through other nets and re-route those.
      const thin = widths[widths.length - 1], plans: [number, number][] = [[widths[0], Infinity]]
      if (thin !== widths[0]) { if (widths.length > 2) plans.push([widths[1], Infinity]); plans.push([thin, Infinity]) }
      if (ripCost !== Infinity) { plans.push([Math.min(0.2, widths[0]), ripCost]); if (thin < 0.2) plans.push([thin, ripCost]) }
      for (const [w, cost] of plans) {
        const c = w <= 0.2 ? slim : full
        if (built !== w) { buildMaps(net, w, c); built = w }
        // A free start must also keep clear of copper that is already there, not only of pads.
        const freeStart = start.filter(s => !hard[Math.floor(s / N)][s % N] && (cost !== Infinity || !soft[Math.floor(s / N)][s % N])); if (!freeStart.length) continue
        for (const t of tree) goal[t] = 1
        const r = search(freeStart, goal, near, cost, plane ?? -1)
        for (const t of tree) goal[t] = 0
        if (!r) continue
        const path = r.path
        if (cost !== Infinity) { const bad = conflicts(net, path, w, c); if (bad.size) { for (const id of bad) ripped.add(idx.get(id)!); tracks = tracks.filter(t => !bad.has(t.net)); vias = vias.filter(t => !bad.has(t.net)); built = -1 } }
        const before = vias.length; commit(net, path, w, c)
        for (const v of vias.slice(before)) paint(vhard, dotShape(v.x, v.y, v.drill), c.viaDrill / 2 + B.rules.holeToHole, 1); tree.push(...path.filter(k => signal.includes(Math.floor(k / N))), ...start); done = true
        break
      }
      if (!done) failed.push(q)
    }
    return { failed, ripped }
  }

  const span = (n: string) => { const q = pads.filter(x => x.net === n); return Math.max(...q.map(a => a.x)) - Math.min(...q.map(a => a.x)) + Math.max(...q.map(a => a.y)) - Math.min(...q.map(a => a.y)) }
  const rank = (n: string) => { const c = p.nets[n].cls; return c === 'USB' ? 0 : planeLayer.has(n) ? 2 : 1 }
  let queue = netIds.filter(n => (!only || only.has(n)) && pads.filter(q => q.net === n).length > 1).sort((a, b) => rank(a) - rank(b) || span(a) - span(b))
  const total = queue.length, tries = new Map<string, number>(), failed = new Map<string, PlacedPad[]>()
  const deadline = t0 + (opt.deadlineMs ?? 45000); let rips = 0
  while (queue.length && Date.now() < deadline) {
    const n = queue.shift()!, k = (tries.get(n) ?? 0) + 1; tries.set(n, k)
    tracks = tracks.filter(t => t.net !== n); vias = vias.filter(t => t.net !== n)
    const r = routeNet(n, k <= 8 ? 5 * k : Infinity)
    failed.delete(n); if (r.failed.length) failed.set(n, r.failed)
    for (const h of r.ripped) { const id = netIds[h - 1]; if (only && !only.has(id)) only.add(id); congestion.set(id, (congestion.get(id) ?? 0) + 1); rips++; if (!queue.includes(id)) queue.push(id) }
    opt.onProgress?.(total - queue.length, total)
  }
  // Tracks can cut a ground pour in two. Measure what is really joined and bridge whatever is left.
  let open = connectivity({ ...p, board: { ...B, tracks, vias, zones } }, pads).airwires
  for (let pass = 0; pass < 4 && open.length && Date.now() < deadline + 8000; pass++) {
    for (const w of open) {
      if (only && !only.has(w.net)) continue
      const find = (q: Pt) => pads.find(k => k.net === w.net && k.x === q.x && k.y === q.y), a = find(w.a), b = find(w.b)
      if (!a || !b) continue
      const r = routeNet(w.net, pass < 2 ? Infinity : 12, [a, b])
      for (const h of r.ripped) { rips++; const id = netIds[h - 1]; if (only) only.add(id); routeNet(id, Infinity) }
    }
    open = connectivity({ ...p, board: { ...B, tracks, vias, zones } }, pads).airwires
  }
  failed.clear()
  for (const w of open) if (!only || only.has(w.net)) { const q = pads.find(k => k.net === w.net && k.x === w.b.x && k.y === w.b.y); if (q) failed.set(w.net, [...(failed.get(w.net) ?? []), q]) }
  const ops: Op[] = [only ? { op: 'remove_copper', nets: [...only], what: 'tracks' } : { op: 'remove_copper', what: 'all' }]
  const old = new Set(B.tracks.map(t => t.id)), oldV = new Set(B.vias.map(t => t.id)), oldZ = new Set(B.zones.map(z => z.id))
  ops.push({ op: 'add_copper', tracks: tracks.filter(t => !only || !old.has(t.id)), vias: vias.filter(t => !only || !oldV.has(t.id)), zones: zones.filter(z => !only || !oldZ.has(z.id)) })
  return { ops, routed: total - failed.size, failed: [...failed].map(([n, q]) => ({ net: p.nets[n].name, from: q.map(x => `${x.comp.ref}.${x.pad.num}`).join(', ') })), ms: Date.now() - t0, rips }
}
