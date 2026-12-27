import type { Component, Net, Project } from './types.ts'
import type { Op } from './ops.ts'
import { bodyBox, rng, toBoard, type Placement } from './geometry.ts'
import { isGround, isRail } from './erc.ts'

export interface PlaceOptions { seed?: number; moves?: number; keepOutline?: boolean; /** Fit the parts on a board of this size. */ size?: { w: number; h: number } }
interface Item { c: Component; b: Placement; box: ReturnType<typeof bodyBox>; fixed: boolean; pad: number; pins: Map<string, { x: number; y: number }[]>; anchor?: { item: number; net: string; k: number } }

const isEdge = (p: Project, c: Component) => /^(Connector_USB|Connector_JST|TerminalBlock)/.test(c.footprint) || (p.parts[c.part].prefix === 'J' && /Horizontal/.test(c.footprint))
const isRadio = (c: Component) => /^RF_Module:/.test(c.footprint)

/** Where the board edge falls in a connector's own frame: flush with the shell, but never closer to a pad than the edge rule. */
function frontEdge(p: Project, c: Component) {
  const f = p.footprints[c.footprint], shell = Math.max(-Infinity, ...f.fab.flatMap(l => l.k === 'line' ? [l.y1, l.y2] : l.k === 'poly' ? l.pts.map(q => q.y) : [l.y + l.r]))
  return Math.max(shell, Math.max(...f.pads.map(q => q.y + (q.rot % 180 ? q.w : q.h) / 2)) + p.board.rules.edgeClearance + 0.1)
}

/** Edge parts first, then simulated annealing over wire length, overlap and distance from each capacitor to the pin it serves. */
export function autoplace(p: Project, opt: PlaceOptions = {}): Op[] {
  const rand = rng(opt.seed ?? 7)
  const comps = Object.values(p.components).filter(c => p.footprints[c.footprint])
  if (!comps.length) return []
  const netOf = new Map<string, Net>(); for (const n of Object.values(p.nets)) for (const q of n.pins) netOf.set(q[0] + '|' + q[1], n)
  const items: Item[] = comps.map(c => {
    const f = p.footprints[c.footprint], pins: Item['pins'] = new Map()
    for (const pad of f.pads) { const n = netOf.get(c.id + '|' + pad.num); if (n) pins.set(n.id, [...(pins.get(n.id) ?? []), { x: pad.x, y: pad.y }]) }
    const small = f.pads.length <= 3
    return { c, b: c.board ? { ...c.board } : { x: 0, y: 0, rot: 0, side: 'F' }, box: bodyBox(f, 0.1), fixed: !!c.board?.locked, pad: small ? 0.45 : f.pads.length > 30 ? 1.6 : 0.9, pins }
  })
  const area = items.reduce((s, i) => s + (i.box.x2 - i.box.x1 + 2 * i.pad) * (i.box.y2 - i.box.y1 + 2 * i.pad), 0)
  let o = p.board.outline
  const edge = items.filter(i => !i.fixed && isEdge(p, i.c)), radio = items.filter(i => !i.fixed && isRadio(i.c))
  if (!opt.keepOutline) {
    const h = Math.max(28, Math.sqrt(area * 1.95 / 1.35)), along = edge.reduce((s, i) => s + i.box.x2 - i.box.x1 + 3, 6)
    const w = Math.max(32, area * 1.95 / h, along * 0.62)
    o = opt.size ? { x: 0, y: 0, w: opt.size.w, h: opt.size.h, r: 2 } : { x: 0, y: 0, w: Math.ceil(w), h: Math.ceil(h), r: 2 }
  }
  const holes = [[3.5, 3.5], [o.w - 3.5, 3.5], [o.w - 3.5, o.h - 3.5], [3.5, o.h - 3.5]].map(([x, y], i) => ({ id: `h${i + 1}`, x: o.x + x, y: o.y + y, d: 3.2 }))
  const board = opt.keepOutline ? p.board.holes : holes
  const set = (i: Item, x: number, y: number, r: number) => { i.b = { ...i.b, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, rot: r, side: 'F' } }
  // Radio modules hang their antenna over the top edge, clear of copper and board material.
  radio.forEach((i, k) => { const f = p.footprints[i.c.footprint], top = Math.min(...f.pads.map(q => q.y - q.h / 2)); set(i, o.x + o.w * (k + 1) / (radio.length + 1), o.y - top + 0.75, 0); i.fixed = true })
  const usb = edge.filter(i => /USB/.test(i.c.footprint)), rest = edge.filter(i => !usb.includes(i))
  const side = { bottom: [...usb] as Item[], left: [] as Item[], right: [] as Item[] }
  const len = (i: Item) => i.box.x2 - i.box.x1 + 3, room = { bottom: o.w - 15, left: o.h - 15, right: o.h - 15 }
  for (const i of rest) { const k = (/JST/.test(i.c.footprint) ? ['left', 'right', 'bottom'] : ['right', 'left', 'bottom'] as const).find(s => side[s as 'left'].reduce((t, j) => t + len(j), 0) + len(i) <= room[s as 'left']) ?? 'bottom'; side[k as 'left'].push(i) }
  for (const [k, l] of Object.entries(side)) {
    const total = l.reduce((s, i) => s + len(i), 0), span = k === 'bottom' ? o.w : o.h
    let at = (span - total) / 2
    for (const i of l) {
      const mid = at + len(i) / 2, cx = (i.box.x1 + i.box.x2) / 2, front = frontEdge(p, i.c); at += len(i)
      if (k === 'bottom') set(i, o.x + mid - cx, o.y + o.h - front, 0)
      else if (k === 'left') set(i, o.x + front, o.y + mid - cx, 270)
      else set(i, o.x + o.w - front, o.y + mid + cx, 90)
      i.fixed = true
    }
  }
  // Give each supply capacitor a pin to stay near.
  const used = new Map<string, number>()
  for (const i of items) {
    if (p.parts[i.c.part].prefix !== 'C') continue
    const rail = [...i.pins.keys()].find(n => !isGround(p.nets[n])); if (!rail) continue
    const host = items.map((h, k) => ({ h, k })).filter(({ h }) => h !== i && h.c.block === i.c.block && h.pins.has(rail) && p.parts[h.c.part].pins.length > 2).sort((a, b) => b.h.pins.size - a.h.pins.size)[0]
    if (!host) continue
    const key = host.k + rail, n = used.get(key) ?? 0; used.set(key, n + 1)
    i.anchor = { item: host.k, net: rail, k: n % host.h.pins.get(rail)!.length }
  }
  const movable = items.map((_, k) => k).filter(k => !items[k].fixed)
  const blockCentre = new Map<string, number>(); items.forEach((i, k) => { const b = i.c.block; if (b && (!blockCentre.has(b) || i.pins.size > items[blockCentre.get(b)!].pins.size)) blockCentre.set(b, k) })
  for (const k of movable) if (!items[k].c.board) set(items[k], o.x + 6 + rand() * (o.w - 12), o.y + 6 + rand() * (o.h - 12), 0)
  const nets = Object.values(p.nets).filter(n => !isGround(n)).map(n => ({ n, w: isRail(n) ? 0.12 : 1, m: items.map((i, k) => i.pins.has(n.id) ? k : -1).filter(k => k >= 0) })).filter(n => n.m.length > 1)
  const byItem: number[][] = items.map(() => []); nets.forEach((n, j) => n.m.forEach(k => byItem[k].push(j)))
  const world = (i: Item, m: number) => { const s = i.b.rot % 180 ? 1 : 0, b = i.box, q = [toBoard(i.b, { x: b.x1, y: b.y1 }), toBoard(i.b, { x: b.x2, y: b.y2 })]; void s; return { x1: Math.min(q[0].x, q[1].x) - m, y1: Math.min(q[0].y, q[1].y) - m, x2: Math.max(q[0].x, q[1].x) + m, y2: Math.max(q[0].y, q[1].y) + m } }
  const W = items.map(i => world(i, i.pad / 2))
  const centre = (i: Item, net: string) => { const l = i.pins.get(net)!; let x = 0, y = 0; for (const q of l) { const t = toBoard(i.b, q); x += t.x; y += t.y } return { x: x / l.length, y: y / l.length } }
  const hpwl = (j: number) => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (const k of nets[j].m) { const q = centre(items[k], nets[j].n.id); a = Math.min(a, q.x); b = Math.max(b, q.x); c = Math.min(c, q.y); d = Math.max(d, q.y) } return nets[j].w * (b - a + d - c) }
  const over = (k: number) => { let s = 0; const a = W[k]; for (let j = 0; j < items.length; j++) { if (j === k) continue; const b = W[j], w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1); if (w > 0 && h > 0) s += w * h + 0.4 * Math.min(w, h) } for (const h of board) { const w = Math.min(a.x2, h.x + 3) - Math.max(a.x1, h.x - 3), t = Math.min(a.y2, h.y + 3) - Math.max(a.y1, h.y - 3); if (w > 0 && t > 0) s += 2 * w * t } const m = 0.8; s += 6 * (Math.max(0, o.x + m - a.x1) + Math.max(0, a.x2 - o.x - o.w + m) + Math.max(0, o.y + m - a.y1) + Math.max(0, a.y2 - o.y - o.h + m)); return s }
  const pull = (k: number) => {
    const i = items[k]; let s = 0
    if (i.anchor) { const h = items[i.anchor.item], t = toBoard(h.b, h.pins.get(i.anchor.net)![i.anchor.k]), q = centre(i, i.anchor.net); s += 2.2 * Math.hypot(t.x - q.x, t.y - q.y) }
    else if (i.c.block) { const h = blockCentre.get(i.c.block)!; if (h !== k) s += 0.35 * Math.hypot(items[h].b.x - i.b.x, items[h].b.y - i.b.y) }
    if (/temperature|co2/i.test(i.c.block ?? '') && p.parts[i.c.part].prefix === 'U') for (const h of items) if (/regulator|charger/i.test(h.c.block ?? '') && p.parts[h.c.part].prefix === 'U') s += 60 / (4 + Math.hypot(h.b.x - i.b.x, h.b.y - i.b.y))
    return s
  }
  const served = items.map((_, k) => items.map((i, j) => i.anchor?.item === k ? j : -1).filter(j => j >= 0))
  const local = (k: number, ov: number) => { let s = ov * over(k) + pull(k); for (const j of byItem[k]) s += hpwl(j); for (const j of served[k]) s += pull(j); return s }
  const moves = opt.moves ?? Math.min(160000, 2200 * movable.length)
  for (let m = 0; m < moves && movable.length; m++) {
    const t = m / moves, T = 14 * Math.pow(0.0025, t), ov = 1.5 + 40 * t * t, reach = Math.max(0.3, (o.w + o.h) / 3 * Math.pow(1 - t, 1.6))
    const k = movable[Math.floor(rand() * movable.length)], i = items[k], save = i.b, sw = W[k], r = rand()
    if (r < 0.12) {
      const q = movable[Math.floor(rand() * movable.length)]; if (q === k) continue
      const j = items[q], sj = j.b, wj = W[q], before = local(k, ov) + local(q, ov)
      set(i, sj.x, sj.y, save.rot); set(j, save.x, save.y, sj.rot); W[k] = world(i, i.pad / 2); W[q] = world(j, j.pad / 2)
      const d = local(k, ov) + local(q, ov) - before
      if (d > 0 && rand() >= Math.exp(-d / T)) { i.b = save; j.b = sj; W[k] = sw; W[q] = wj }
      continue
    }
    const before = local(k, ov)
    if (r < 0.3) set(i, save.x, save.y, (save.rot + 90 * (1 + Math.floor(rand() * 3))) % 360)
    else if (r < 0.4 && i.anchor) { const h = items[i.anchor.item], a = toBoard(h.b, h.pins.get(i.anchor.net)![i.anchor.k]); set(i, a.x + (rand() - 0.5) * 6, a.y + (rand() - 0.5) * 6, save.rot) }
    else set(i, save.x + (rand() - 0.5) * 2 * reach, save.y + (rand() - 0.5) * 2 * reach, save.rot)
    W[k] = world(i, i.pad / 2)
    const d = local(k, ov) - before
    if (d > 0 && rand() >= Math.exp(-d / T)) { i.b = save; W[k] = sw }
  }
  // Clear any overlap that is left with an outward search.
  for (const k of [...movable].sort((a, b) => (W[b].x2 - W[b].x1) * (W[b].y2 - W[b].y1) - (W[a].x2 - W[a].x1) * (W[a].y2 - W[a].y1))) {
    if (over(k) < 1e-6) continue
    const i = items[k], home = i.b; let best: { b: Placement; c: number } | undefined
    for (let r = 0.25; r < Math.max(o.w, o.h) && !best; r += 0.25) for (let a = 0; a < 24; a++) for (const q of [home.rot, (home.rot + 90) % 360]) { set(i, home.x + r * Math.cos(a * Math.PI / 12), home.y + r * Math.sin(a * Math.PI / 12), q); W[k] = world(i, i.pad / 2); if (over(k) < 1e-6) { const c = local(k, 1); if (!best || c < best.c) best = { b: i.b, c } } }
    i.b = best?.b ?? home; W[k] = world(i, i.pad / 2)
  }
  const ops: Op[] = []
  if (!opt.keepOutline) ops.push({ op: 'set_board', patch: { outline: o, holes } })
  ops.push({ op: 'remove_copper', what: 'all' }, { op: 'place', placements: items.map(i => ({ id: i.c.id, x: i.b.x, y: i.b.y, rot: i.b.rot, side: i.b.side })) })
  return ops
}
