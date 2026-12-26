import type { Component, Net, PartDef, Pin, Project, Pt } from './types.ts'
import type { Op } from './ops.ts'
import { isGround, isRail } from './erc.ts'

export const GRID = 1.27
const snap = (v: number) => Math.round(v / GRID) * GRID
const r3 = (v: number) => Math.round(v * 1e3) / 1e3

export function place(c: Pick<Component, 'x' | 'y' | 'rot' | 'mirror'>, q: Pt): Pt {
  const x = c.mirror ? -q.x : q.x, y = q.y
  const [a, b] = c.rot === 90 ? [-y, x] : c.rot === 180 ? [-x, -y] : c.rot === 270 ? [y, -x] : [x, y]
  return { x: r3(c.x + a), y: r3(c.y + b) }
}
/** Direction pointing away from the body at a pin's connection point, in degrees with y down. */
export function pinOut(c: Pick<Component, 'rot' | 'mirror'>, p: Pin): number {
  let d = (p.dir + 180) % 360
  if (c.mirror) d = (540 - d) % 360
  return (d + c.rot) % 360
}
export const vec = (deg: number): Pt => deg === 0 ? { x: 1, y: 0 } : deg === 90 ? { x: 0, y: 1 } : deg === 180 ? { x: -1, y: 0 } : { x: 0, y: -1 }

export interface Box { x1: number; y1: number; x2: number; y2: number }
export function symbolBox(d: PartDef, withPins = true): Box {
  const xs: number[] = [], ys: number[] = []
  for (const g of d.gfx) {
    if (g.k === 'rect') { xs.push(g.x1, g.x2); ys.push(g.y1, g.y2) }
    else if (g.k === 'poly') g.pts.forEach(p => { xs.push(p.x); ys.push(p.y) })
    else if (g.k === 'circle') { xs.push(g.x - g.r, g.x + g.r); ys.push(g.y - g.r, g.y + g.r) }
    else if (g.k === 'arc') { xs.push(g.a.x, g.b.x, g.m.x); ys.push(g.a.y, g.b.y, g.m.y) }
  }
  if (withPins || !xs.length) for (const p of d.pins) if (!p.hidden || !xs.length) { xs.push(p.x); ys.push(p.y) }
  if (!xs.length) return { x1: -2.54, y1: -2.54, x2: 2.54, y2: 2.54 }
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) }
}
export function placedBox(c: Component, d: PartDef, withPins = true): Box {
  const b = symbolBox(d, withPins), p = place(c, { x: b.x1, y: b.y1 }), q = place(c, { x: b.x2, y: b.y2 })
  return { x1: Math.min(p.x, q.x), y1: Math.min(p.y, q.y), x2: Math.max(p.x, q.x), y2: Math.max(p.y, q.y) }
}

/** Arranges each block with its main parts on the left and small parts in tidy columns, supply up and ground down. */
export function layoutSchematic(p: Project, only?: Set<string>): Op[] {
  const net = new Map<string, Net>()
  for (const n of Object.values(p.nets)) for (const q of n.pins) net.set(q[0] + '|' + q[1], n)
  const blocks = new Map<string, Component[]>()
  for (const c of Object.values(p.components)) if (!only || only.has(c.id)) { const k = c.sheet + '\u0000' + (c.block ?? ''); blocks.set(k, [...(blocks.get(k) ?? []), c]) }
  const ops: Op[] = []
  const boxes: { id: string; w: number; h: number; items: { id: string; x: number; y: number; rot: Component['rot'] }[] }[] = []
  for (const [k, comps] of blocks) {
    const items: { id: string; x: number; y: number; rot: Component['rot'] }[] = []
    const two = (c: Component) => p.parts[c.part].pins.length === 2 && !/^(J|BT)$/.test(p.parts[c.part].prefix)
    const mains = comps.filter(c => !two(c)).sort((a, b) => p.parts[b.part].pins.length - p.parts[a.part].pins.length), small = comps.filter(two)
    const text = (d: PartDef, c: Component, side: number) => Math.max(0, ...d.pins.filter(q => (q.dir === 0 ? -1 : q.dir === 180 ? 1 : 0) === side).map(q => (net.get(c.id + '|' + q.num)?.name.length ?? 0) * 1.05 + 4))
    let y = 0, right = 0
    for (const c of mains) {
      const d = p.parts[c.part], b = symbolBox(d), L = text(d, c, -1), R = text(d, c, 1)
      const px = snap(L - b.x1), py = snap(y - b.y1 + 7.62)
      items.push({ id: c.id, x: px, y: py, rot: 0 })
      right = Math.max(right, px + b.x2 + R); y = py + b.y2 + 10.16
    }
    const rows = Math.max(1, Math.min(Math.max(1, Math.floor(y / 25.4)), Math.ceil(small.length / 2))), cols = Math.ceil(small.length / rows)
    small.forEach((c, i) => {
      const d = p.parts[c.part], horiz = d.pins[0].y === d.pins[1].y
      const top = (q: Pin) => { const n = net.get(c.id + '|' + q.num); return !n ? 1 : isGround(n) ? 3 : isRail(n) ? 0 : 1 }
      const [a, b] = d.pins, up = top(a) <= top(b) ? a : b
      let rot: Component['rot'] = 0
      for (const r of (horiz ? [90, 270] : [0, 180]) as Component['rot'][]) { const t = place({ x: 0, y: 0, rot: r }, up); if (t.y < 0) rot = r }
      items.push({ id: c.id, x: snap((mains.length ? right + 7.62 : 10.16) + (i % cols) * 17.78), y: snap(15.24 + Math.floor(i / cols) * 25.4), rot })
    })
    const w = Math.max(right, small.length ? (mains.length ? right + 7.62 : 10.16) + (cols - 1) * 17.78 + 12.7 : 0) + 2.54, h = Math.max(y, small.length ? rows * 25.4 + 5.08 : 0) + 2.54
    boxes.push({ id: k, w: snap(w), h: snap(h), items })
  }
  // Draw every block once on its own to learn its true size with labels, then pack those sizes.
  const pos = new Map<string, { x: number; y: number; rot: Component['rot'] }>(); let far = 0
  for (const b of boxes) { for (const i of b.items) pos.set(i.id, { x: r3(i.x), y: r3(snap(far + i.y)), rot: i.rot }); far += b.h + 60 }
  const draft: Project = { ...p, components: Object.fromEntries(Object.entries(p.components).map(([id, c]) => [id, { ...c, ...pos.get(id) }])) }
  for (const sheet of new Set([...blocks.keys()].map(k => k.split('\u0000')[0]))) {
    const frames = new Map(schematicScene(draft, sheet).frames.map(f => [f.name, f]))
    const list = boxes.filter(b => b.id.startsWith(sheet + '\u0000')).map(b => { const f = frames.get(b.id.split('\u0000')[1]); return f ? { ids: b.items, x: f.x1, y: f.y1, w: f.x2 - f.x1, h: f.y2 - f.y1 } : { ids: b.items, x: 0, y: pos.get(b.items[0].id)!.y - b.items[0].y, w: b.w, h: b.h } }).sort((a, b) => b.h - a.h)
    const gap = 5.08, area = list.reduce((s, b) => s + (b.w + gap) * (b.h + gap), 0), width = Math.max(Math.sqrt(area * 1.45), ...list.map(b => b.w))
    const shelves: { y: number; h: number; x: number; stacks: { x: number; w: number; used: number }[] }[] = []
    for (const b of list) {
      let at: Pt | undefined
      for (const s of shelves) {
        const st = s.stacks.find(t => t.w >= b.w && t.used + b.h <= s.h)
        if (st) { at = { x: st.x, y: s.y + st.used }; st.used += b.h + gap; break }
        if (s.x + b.w <= width) { at = { x: s.x, y: s.y }; s.stacks.push({ x: s.x, w: b.w, used: b.h + gap }); s.x += b.w + gap; break }
      }
      if (!at) { const l = shelves[shelves.length - 1], y = l ? l.y + l.h + gap : 0; at = { x: 0, y }; shelves.push({ y, h: b.h, x: b.w + gap, stacks: [{ x: 0, w: b.w, used: b.h + gap }] }) }
      const dx = snap(at.x - b.x), dy = snap(at.y - b.y)
      for (const i of b.ids) { const q = pos.get(i.id)!; ops.push({ op: 'update_component', id: i.id, patch: { x: r3(snap(q.x + dx)), y: r3(snap(q.y + dy)), rot: q.rot } }) }
    }
  }
  return ops
}

export interface SchScene {
  wires: { net: string; pts: Pt[] }[]
  labels: { net: string; name: string; x: number; y: number; dir: number }[]
  power: { net: string; name: string; x: number; y: number; dir: number; ground: boolean }[]
  junctions: (Pt & { net: string })[]
  open: Pt[]
  frames: (Box & { name: string })[]
}

/** Grid points on the stem of a pin, without the end where wires connect. */
export function stemCells(c: Component, q: Pin): Pt[] { const at = place(c, q), v = vec(pinOut(c, q)); return Array.from({ length: Math.max(0, Math.ceil(q.len / GRID) - 1) }, (_, i) => ({ x: r3(at.x - v.x * GRID * (i + 1)), y: r3(at.y - v.y * GRID * (i + 1)) })) }

/** Grid points covered by a rail or ground symbol that starts at a pin, with its name. */
export function symbolCells(name: string, x: number, y: number, dir: number, ground: boolean): Pt[] {
  const v = vec(dir), along = ground ? 2 : v.x ? Math.ceil((name.length * 1.05 + 2.5) / GRID) : 3, out: Pt[] = []
  for (let i = 1; i <= along; i++) out.push({ x: r3(x + v.x * GRID * i), y: r3(y + v.y * GRID * i) })
  if (!v.x) for (const i of [-1, 1]) for (const k of ground ? [2] : [2, 3]) out.push({ x: r3(x + i * GRID), y: r3(y + v.y * GRID * k) })
  return out
}

/** Derives the drawn wires from the netlist, so the drawing can never disagree with the connections. */
export function schematicScene(p: Project, sheet = 'main'): SchScene {
  const s: SchScene = { wires: [], labels: [], power: [], junctions: [], open: [], frames: [] }
  const comps = Object.values(p.components).filter(c => c.sheet === sheet && p.parts[c.part])
  const ids = new Map(comps.map(c => [c.id, c]))
  const boxes = comps.map(c => ({ c, b: placedBox(c, p.parts[c.part], false) }))
  const pinsAt = new Map<string, string>(), used = new Set<string>()
  type End = Pt & { c: Component; dir: number }
  const ends = new Map<string, End[]>()
  for (const n of Object.values(p.nets)) for (const [id, num] of n.pins) {
    const c = ids.get(id), q = c && p.parts[c.part].pins.find(x => x.num === num)
    if (!c || !q) continue
    used.add(id + '|' + num)
    const at = place(c, q), k = at.x + ',' + at.y
    const l = ends.get(n.id) ?? []; ends.set(n.id, l)
    if (!l.some(e => e.x === at.x && e.y === at.y)) l.push({ ...at, c, dir: pinOut(c, q) })
    pinsAt.set(k, n.id)
  }
  const idle: Pt[] = []
  for (const c of comps) for (const q of p.parts[c.part].pins) if (!q.hidden && !used.has(c.id + '|' + q.num)) { const at = place(c, q); idle.push(at); if (q.type !== 'no_connect') s.open.push(at) }
  const wireCells = new Map<string, string>()
  const key = (x: number, y: number) => Math.round(x / GRID) + ',' + Math.round(y / GRID)
  const pinCells = new Map<string, string>(); for (const [k, n] of pinsAt) { const [x, y] = k.split(',').map(Number); pinCells.set(key(x, y), n) }
  // A wire drawn across an unused pin would look like a connection, so those cells are closed.
  for (const q of idle) if (!pinCells.has(key(q.x, q.y))) pinCells.set(key(q.x, q.y), '-')
  // Nor may one cross the stem between a pin's end and the body.
  for (const c of comps) for (const q of p.parts[c.part].pins) if (!q.hidden) for (const t of stemCells(c, q)) if (!pinCells.has(key(t.x, t.y))) pinCells.set(key(t.x, t.y), '-')
  // The same goes for a rail or ground symbol and its name: a wire over it would read as joined to it.
  for (const n of Object.values(p.nets)) if (isGround(n) || isRail(n)) for (const e of ends.get(n.id) ?? []) for (const q of symbolCells(n.name, e.x, e.y, e.dir, isGround(n))) if (!pinCells.has(key(q.x, q.y))) pinCells.set(key(q.x, q.y), '-')
  for (const n of Object.values(p.nets)) {
    const l = ends.get(n.id); if (!l?.length) continue
    if (isGround(n) || isRail(n)) { for (const e of l) s.power.push({ net: n.id, name: n.name, x: e.x, y: e.y, dir: e.dir, ground: isGround(n) }); continue }
    const groups = new Map<string, End[]>()
    for (const e of l) { const k = e.c.block ?? ''; groups.set(k, [...(groups.get(k) ?? []), e]) }
    let islands = 0
    const parts: { rep: End; wires: Pt[][] }[] = []
    for (const g of groups.values()) {
      const left = [...g]
      while (left.length) {
        const seed = left.shift()!, tree: Pt[] = [seed], mine: Pt[][] = []
        for (;;) {
          let best: { i: number; path: Pt[] } | undefined
          const order = left.map((e, i) => ({ i, d: Math.min(...tree.map(t => Math.abs(t.x - e.x) + Math.abs(t.y - e.y))) })).filter(o => o.d < 55).sort((a, b) => a.d - b.d)
          for (const o of order.slice(0, 2)) { const path = astar(left[o.i], left[o.i].dir, tree, n.id, boxes.map(b => b.b), wireCells, pinCells, key); if (path) { best = { i: o.i, path }; break } }
          if (!best) break
          left.splice(best.i, 1)
          const pts = simplify(best.path); s.wires.push({ net: n.id, pts }); mine.push(pts)
          for (const q of best.path) { wireCells.set(key(q.x, q.y), n.id); tree.push(q) }
          const join = best.path[best.path.length - 1]
          if (!pinsAt.has(join.x + ',' + join.y)) s.junctions.push({ ...join, net: n.id })
        }
        parts.push({ rep: seed, wires: mine }); islands++
      }
    }
    if (islands > 1 || l.length === 1) for (const q of parts) {
      // A wired island carries its name on its longest straight run instead of on a pin the wire already leaves from.
      const segs = q.wires.flatMap(w => w.slice(1).map((b, i) => ({ a: w[i], b, l: Math.abs(w[i].x - b.x) + Math.abs(w[i].y - b.y), flat: w[i].y === b.y }))).sort((a, b) => b.l * (b.flat ? 1.5 : 1) - a.l * (a.flat ? 1.5 : 1))
      const spots = segs.flatMap(t => [0.5, 0.25, 0.75].map(k => ({ x: r3(t.a.x + (t.b.x - t.a.x) * k), y: r3(t.a.y + (t.b.y - t.a.y) * k), dir: t.flat ? 270 : 0 }))), free = (o: Pt) => ![...s.labels, ...s.power].some(l => Math.abs(l.x - o.x) < 7 && Math.abs(l.y - o.y) < 2.2), t = spots.find(free) ?? spots[0]
      s.labels.push(t ? { net: n.id, name: n.name, ...t } : { net: n.id, name: n.name, x: q.rep.x, y: q.rep.y, dir: q.rep.dir })
    }
  }
  const by = new Map<string, Box>()
  for (const { c } of boxes) if (c.block) { const b = placedBox(c, p.parts[c.part]), o = by.get(c.block); by.set(c.block, o ? { x1: Math.min(o.x1, b.x1), y1: Math.min(o.y1, b.y1), x2: Math.max(o.x2, b.x2), y2: Math.max(o.y2, b.y2) } : { ...b }) }
  for (const l of [...s.labels, ...s.power]) { const n = p.nets[l.net]; for (const e of ends.get(n.id) ?? []) if (e.x === l.x && e.y === l.y && e.c.block) { const b = by.get(e.c.block)!, len = 'ground' in l ? 5 : l.name.length * 1.05 + 3, v = vec(l.dir); b.x1 = Math.min(b.x1, l.x + v.x * len); b.x2 = Math.max(b.x2, l.x + v.x * len); b.y1 = Math.min(b.y1, l.y + v.y * len); b.y2 = Math.max(b.y2, l.y + v.y * len) } }
  for (const [name, b] of by) s.frames.push({ name, x1: b.x1 - 4, y1: b.y1 - 6, x2: Math.max(b.x2 + 7.5, b.x1 + name.length * 1.75), y2: b.y2 + 4 })
  return s
}

function simplify(pts: Pt[]): Pt[] { return pts.filter((q, i) => i === 0 || i === pts.length - 1 || !((pts[i - 1].x === q.x && q.x === pts[i + 1].x) || (pts[i - 1].y === q.y && q.y === pts[i + 1].y))) }

function astar(from: Pt, dir: number, targets: Pt[], net: string, boxes: Box[], wires: Map<string, string>, pins: Map<string, string>, key: (x: number, y: number) => string): Pt[] | undefined {
  const goal = new Set(targets.map(t => key(t.x, t.y)))
  const D = [0, 90, 180, 270]
  const h = (x: number, y: number) => Math.min(...targets.slice(0, 12).map(t => Math.abs(t.x - x) + Math.abs(t.y - y)))
  interface N { x: number; y: number; d: number; g: number; f: number; p?: N }
  const heap: N[] = [], push = (n: N) => { heap.push(n); let i = heap.length - 1; while (i) { const q = (i - 1) >> 1; if (heap[q].f <= heap[i].f) break; [heap[q], heap[i]] = [heap[i], heap[q]]; i = q } }
  const pop = () => { const t = heap[0], l = heap.pop()!; if (heap.length) { heap[0] = l; let i = 0; for (;;) { let a = 2 * i + 1; if (a >= heap.length) break; if (a + 1 < heap.length && heap[a + 1].f < heap[a].f) a++; if (heap[i].f <= heap[a].f) break; [heap[i], heap[a]] = [heap[a], heap[i]]; i = a } } return t }
  push({ x: from.x, y: from.y, d: dir, g: 0, f: h(from.x, from.y) })
  const seen = new Set<string>(); let budget = 5000
  while (heap.length && budget--) {
    const n = pop(), k = key(n.x, n.y)
    if (goal.has(k) && n.g > 0) { const out: Pt[] = []; let q: N | undefined = n; while (q) { out.push({ x: q.x, y: q.y }); q = q.p } return out.reverse() }
    if (seen.has(k + n.d)) continue
    seen.add(k + n.d)
    for (const d of D) {
      if (Math.abs(d - n.d) === 180 || (n.g === 0 && d !== dir)) continue
      const v = vec(d), x = r3(n.x + v.x * GRID), y = r3(n.y + v.y * GRID), q = key(x, y)
      const w = wires.get(q), pin = pins.get(q)
      if (pin && pin !== net) continue
      if (!goal.has(q) && boxes.some(b => x > b.x1 - 0.6 && x < b.x2 + 0.6 && y > b.y1 - 0.6 && y < b.y2 + 0.6)) continue
      push({ x, y, d, p: n, g: n.g + GRID + (d !== n.d ? 3 : 0) + (w && w !== net ? 6 : 0), f: n.g + GRID + (d !== n.d ? 3 : 0) + (w && w !== net ? 6 : 0) + h(x, y) })
    }
  }
  return undefined
}
