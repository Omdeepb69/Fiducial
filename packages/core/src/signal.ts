import type { Project, StackLayer } from './types.ts'

const C0 = 299.792458 // mm per ns

/** Microstrip impedance, Hammerstad and Jensen, with thickness correction. Dimensions in mm. */
export function microstrip(w: number, h: number, er: number, t = 0.035) {
  const u0 = w / h, th = t / h
  const du = th > 0 ? th / Math.PI * Math.log(1 + 4 * Math.E / (th * Math.pow(1 / Math.tanh(Math.sqrt(6.517 * u0)), 2))) : 0
  const du2 = 0.5 * (1 + 1 / Math.cosh(Math.sqrt(er - 1))) * du
  const u1 = u0 + du, ur = u0 + du2
  const z01 = (u: number) => { const f = 6 + (2 * Math.PI - 6) * Math.exp(-Math.pow(30.666 / u, 0.7528)); return 59.96 * Math.log(f / u + Math.sqrt(1 + 4 / (u * u))) }
  const ee = (u: number) => { const a = 1 + Math.log((Math.pow(u, 4) + Math.pow(u / 52, 2)) / (Math.pow(u, 4) + 0.432)) / 49 + Math.log(1 + Math.pow(u / 18.1, 3)) / 18.7, b = 0.564 * Math.pow((er - 0.9) / (er + 3), 0.053); return (er + 1) / 2 + (er - 1) / 2 * Math.pow(1 + 10 / u, -a * b) }
  const e = ee(ur), eeff = e * Math.pow(z01(u1) / z01(ur), 2)
  return { z0: z01(ur) / Math.sqrt(e), eeff, delay: Math.sqrt(eeff) / C0 * 1000 }
}
/** Symmetric stripline, IPC-2141 closed form. b is the distance between planes. */
export function stripline(w: number, b: number, er: number, t = 0.0152) { return { z0: 60 / Math.sqrt(er) * Math.log(1.9 * b / (0.8 * w + t)), eeff: er, delay: Math.sqrt(er) / C0 * 1000 } }
/** Edge-coupled microstrip pair, IPC-2141 approximation. */
export const diffMicrostrip = (w: number, s: number, h: number, er: number, t = 0.035) => 2 * microstrip(w, h, er, t).z0 * (1 - 0.48 * Math.exp(-0.96 * s / h))

export function solveWidth(target: number, f: (w: number) => number) { let a = 0.05, b = 6; for (let i = 0; i < 50; i++) { const m = (a + b) / 2; if (f(m) > target) a = m; else b = m } return (a + b) / 2 }

/** IPC-2221 current for a given temperature rise. */
export function currentCapacity(widthMm: number, thicknessMm: number, rise: number, external: boolean) { const mil2 = widthMm / 0.0254 * (thicknessMm / 0.0254); return (external ? 0.048 : 0.024) * Math.pow(rise, 0.44) * Math.pow(mil2, 0.725) }
export function widthForCurrent(amps: number, thicknessMm: number, rise: number, external: boolean) { return Math.pow(amps / ((external ? 0.048 : 0.024) * Math.pow(rise, 0.44)), 1 / 0.725) / (thicknessMm / 0.0254) * 0.0254 }

export const tracesToLength = (p: Project, net: string) => p.board.tracks.filter(t => t.net === net).reduce((s, t) => s + t.pts.slice(1).reduce((q, a, i) => q + Math.hypot(a.x - t.pts[i].x, a.y - t.pts[i].y), 0), 0)

/** Dielectric between an outer layer and the nearest copper below it. */
export function reference(stack: StackLayer[], layer: string): { h: number; er: number; outer: boolean; b?: number; t: number } | undefined {
  const i = stack.findIndex(l => l.name === layer); if (i < 0) return undefined
  const walk = (d: number) => { let h = 0, e = 0, k = i + d; while (stack[k]?.kind === 'dielectric') { h += stack[k].thickness; e += stack[k].thickness * (stack[k].er ?? 4.5); k += d } return stack[k] && h ? { h, er: e / h } : undefined }
  const up = walk(-1), dn = walk(1), t = stack[i].thickness
  if (up && dn) return { h: Math.min(up.h, dn.h), er: (up.er * up.h + dn.er * dn.h) / (up.h + dn.h), outer: false, b: up.h + dn.h + t, t }
  const one = up ?? dn; return one ? { ...one, outer: true, t } : undefined
}

export interface NetSignal { net: string; name: string; length: number; vias: number; layers: string[]; width: number; z0?: number; delayPs?: number; criticalMm?: number; note?: string }

/** Per-net impedance, delay and whether the length matters for a given edge rate. */
export function signalReport(p: Project, riseNs = 1): NetSignal[] {
  return Object.values(p.nets).map(n => {
    const T = p.board.tracks.filter(t => t.net === n.id), length = tracesToLength(p, n.id)
    if (!T.length) return undefined
    const main = [...T].sort((a, b) => tl(b) - tl(a))[0], r = reference(p.board.stack, main.layer)
    const z = r ? r.outer ? microstrip(main.w, r.h, r.er, r.t) : stripline(main.w, r.b!, r.er, r.t) : undefined
    const crit = z ? riseNs * 1000 / z.delay / 6 : undefined
    return { net: n.id, name: n.name, length, vias: p.board.vias.filter(v => v.net === n.id).length, layers: [...new Set(T.map(t => t.layer))], width: main.w, z0: z?.z0, delayPs: z ? z.delay * length : undefined, criticalMm: crit, note: crit && length > crit ? `Longer than ${crit.toFixed(0)} mm, so it acts as a transmission line at a ${riseNs} ns edge.` : undefined } as NetSignal
  }).filter((x): x is NetSignal => !!x).sort((a, b) => b.length - a.length)
}
const tl = (t: Project['board']['tracks'][0]) => t.pts.slice(1).reduce((q, a, i) => q + Math.hypot(a.x - t.pts[i].x, a.y - t.pts[i].y), 0)
