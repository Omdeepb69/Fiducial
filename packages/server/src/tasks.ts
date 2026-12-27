import type { Project } from '../../core/src/types.ts'
import { applyOps, type Op } from '../../core/src/ops.ts'
import { autoplace, type PlaceOptions } from '../../core/src/autoplace.ts'
import { autoroute, type RouteOptions } from '../../core/src/autoroute.ts'
import { runDrc } from '../../core/src/drc.ts'
import { irDrop, thermal } from '../../core/src/analysis.ts'
import type { Goal, Measure } from '../../core/src/command.ts'
import { boardPrims } from '../../core/src/scene.ts'
import { gerbers } from '../../core/src/fab.ts'
import { simulate, type SimRequest } from './simulate.ts'
import { enclosure } from './cad.ts'
import { onPhone } from './platform.ts'

/** A phone gets longer for the same work, so a board does not end up worse there only because the time ran out. */
const pace = onPhone ? 3 : 1
/** The numbers that layouts are compared by. */
function measure(p: Project): Measure {
  const d = runDrc(p), o = p.board.outline; return { w: o.w, h: o.h, area: o.w * o.h, copper: p.board.tracks.reduce((s, t) => s + t.pts.slice(1).reduce((u, b, k) => u + Math.hypot(b.x - t.pts[k].x, b.y - t.pts[k].y), 0), 0), vias: p.board.vias.length, open: d.connectivity.total - d.connectivity.routed, errors: d.findings.filter(f => f.severity === 'error').length, hottest: thermal(p, 25, {}, d.fills).max }
}
export type Progress = (p: { done: number; total: number }) => void
/** The heavy work, the same on a computer and on a phone. Each one runs in a worker. */
export const tasks = {
  async place(p: Project, a: PlaceOptions) { return { ops: autoplace(p, a) } },
  async route(p: Project, a: RouteOptions, tell: Progress) { return autoroute(p, { ...a, onProgress: (done, total) => tell({ done, total }) }) },
  /** Tries several placements and keeps the one with the fewest open links and rule errors, then the least copper. */
  async layout(p: Project, a: { seeds?: number[]; keepOutline?: boolean; deadlineMs?: number }, tell: Progress) {
    let best: { ops: ReturnType<typeof autoplace>; open: number; errors: number; len: number; failed: unknown[]; seed: number } | undefined
    const seeds = a.seeds ?? [7, 21, 99, 5, 42, 13], t0 = Date.now()
    for (const [i, seed] of seeds.entries()) {
      tell({ done: i, total: seeds.length })
      const place = autoplace(p, { seed, keepOutline: a.keepOutline }), q = applyOps(p, place), r = autoroute(q, { deadlineMs: a.deadlineMs ?? 25000 * pace }), done = applyOps(q, r.ops), len = done.board.tracks.reduce((s, t) => s + t.pts.slice(1).reduce((u, b, k) => u + Math.hypot(b.x - t.pts[k].x, b.y - t.pts[k].y), 0), 0), open = r.failed.reduce((s, f) => s + f.from.split(',').length, 0), errors = runDrc(done).findings.filter(f => f.severity === 'error').length + open
      if (!best || errors < best.errors || (errors === best.errors && len < best.len)) best = { ops: [...place, ...r.ops], open, errors, len, failed: r.failed, seed }
      if (best.errors === 0 && (i >= 1 || Date.now() - t0 > 6000 * pace)) break
      if (Date.now() - t0 > 50000 * pace) break
    }
    return best!
  },
  async measure(p: Project) { return measure(p) },
  /** One complete layout for the comparison panel. Every number n gives another one, so a search can go on for as long as someone likes. */
  async variant(p: Project, a: { goal: Goal; n: number }) {
    const seed = 1000 + a.n * 37, now = p.board.outline, placed = Object.values(p.components).some(c => c.board), loose = Object.values(p.components).some(c => c.board?.locked)
    let size: { w: number; h: number } | undefined
    if (a.goal === 'small' && !loose) { const auto = autoplace(p, { seed, moves: 1 }).find(o => o.op === 'set_board') as { patch: { outline: { w: number; h: number } } } | undefined, from = placed && now.w * now.h < auto!.patch.outline.w * auto!.patch.outline.h ? now : auto!.patch.outline, k = Math.sqrt([0.94, 0.88, 0.82, 0.76, 0.7, 0.64][a.n % 6]), long = [1, 1.12, 0.9][Math.floor(a.n / 2) % 3]; size = { w: Math.round(from.w * k * long * 2) / 2, h: Math.round(from.h * k / long * 2) / 2 } }
    const place = autoplace(p, { seed, size, keepOutline: !size && placed }), q = applyOps(p, place), r = autoroute(q, { deadlineMs: 14000 * pace }), ops: Op[] = [...place, ...r.ops], done = applyOps(p, ops)
    return { n: a.n, ops, measure: measure(done), scene: boardPrims(done, []) }
  },
  async drc(p: Project) { return runDrc(p) },
  async thermal(p: Project, a: { ambient?: number; extra?: Record<string, number> }) { return thermal(p, a?.ambient, a?.extra) },
  async ir(p: Project, a: { net: string }) { return irDrop(p, a.net) },
  async gerbers(p: Project) { return gerbers(p) },
  async simulate(p: Project, a: SimRequest) { return simulate(p, a) },
  async enclosure(p: Project, a: { heights: Record<string, number>; want?: 'stl-base' | 'stl-lid' | 'step' }) { return enclosure(p, a.heights, a.want) },
}
export type Tasks = typeof tasks
