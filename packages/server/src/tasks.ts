import type { Project } from '../../core/src/types.ts'
import { applyOps } from '../../core/src/ops.ts'
import { autoplace, type PlaceOptions } from '../../core/src/autoplace.ts'
import { autoroute, type RouteOptions } from '../../core/src/autoroute.ts'
import { runDrc } from '../../core/src/drc.ts'
import { irDrop, thermal } from '../../core/src/analysis.ts'
import { gerbers } from '../../core/src/fab.ts'
import { simulate, type SimRequest } from './simulate.ts'
import { enclosure } from './cad.ts'
import { onPhone } from './platform.ts'

/** A phone gets longer for the same work, so a board does not end up worse there only because the time ran out. */
const pace = onPhone ? 3 : 1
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
  async drc(p: Project) { return runDrc(p) },
  async thermal(p: Project, a: { ambient?: number; extra?: Record<string, number> }) { return thermal(p, a?.ambient, a?.extra) },
  async ir(p: Project, a: { net: string }) { return irDrop(p, a.net) },
  async gerbers(p: Project) { return gerbers(p) },
  async simulate(p: Project, a: SimRequest) { return simulate(p, a) },
  async enclosure(p: Project, a: { heights: Record<string, number>; want?: 'stl-base' | 'stl-lid' | 'step' }) { return enclosure(p, a.heights, a.want) },
}
export type Tasks = typeof tasks
