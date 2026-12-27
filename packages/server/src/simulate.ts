import type { Project, SimSetup } from '../../core/src/types.ts'
import { buildSpice, measure, type SimResult, type Trace } from '../../core/src/spice.ts'
import { parseValue } from '../../core/src/units.ts'
import { rng } from '../../core/src/geometry.ts'

type Raw = { dataType: 'real'; data: { name: string; type: string; values: number[] }[] } | { dataType: 'complex'; data: { name: string; type: string; values: { real: number; img: number }[] }[] }
interface Engine { start(): Promise<void>; setNetList(s: string): void; runSim(): Promise<Raw>; getError(): string[]; getInfo?(): string }
let engine: Promise<Engine> | undefined
const load = () => engine ??= import('eecircuit-engine').then(async m => { const e = new (m as unknown as { Simulation: new () => Engine }).Simulation(); await e.start(); return e })

/** True when the last run could not solve the resting point directly. Slow nets may then not have settled. */
let guessed = false
async function run(netlist: string): Promise<Raw> {
  const e = await load(), seen = e.getInfo?.().length ?? 0; e.setNetList(netlist)
  let raw: Raw
  try { raw = await e.runSim() } catch (x) { engine = undefined; throw new Error(`ngspice stopped: ${(x as Error).message || e.getError?.().join('; ')}`) }
  const info = e.getInfo?.() ?? ''; guessed = /Transient op finished/i.test(info.length > seen ? info.slice(seen) : info)
  const err = (e.getError?.() ?? []).filter(l => /error|singular|too small|abort/i.test(l))
  if (!raw?.data?.length || !raw.data[0].values.length) { engine = undefined; throw new Error(`ngspice returned no data. ${err.slice(0, 3).join(' ')}`.trim()) }
  return raw
}
const thin = <T>(a: T[], n = 1500): T[] => { if (a.length <= n) return a; const s = (a.length - 1) / (n - 1); return Array.from({ length: n }, (_, i) => a[Math.round(i * s)]) }

function shape(raw: Raw, s: SimSetup, names: Map<string, string>): SimResult {
  const wanted = (n: string) => { const m = /^v\((.+)\)$/i.exec(n) ?? /^(n_.+)$/i.exec(n); if (m) return names.get(m[1].toLowerCase()); const i = /^i\((.+)\)$|^(.+)#branch$/i.exec(n); return i ? `I(${(i[1] ?? i[2]).replace(/^v_(ext_)?/, '')})` : undefined }
  if (s.kind === 'op') { const op: Record<string, number> = {}; for (const d of raw.data) { const n = wanted(d.name); if (n) op[n] = d.values[0] as number } return { kind: 'op', xLabel: '', traces: [], op } }
  const [xv, ...rest] = raw.data, keep = new Set(s.probes), traces: Trace[] = []
  const X = (raw.dataType === 'complex' ? (xv.values as { real: number }[]).map(v => v.real) : xv.values as number[])
  for (const d of rest) {
    const n = wanted(d.name); if (!n || (keep.size && !keep.has(n))) continue
    if (raw.dataType === 'complex') { const v = d.values as { real: number; img: number }[]; traces.push({ name: n, x: thin(X), y: thin(v.map(q => 20 * Math.log10(Math.max(1e-15, Math.hypot(q.real, q.img))))), phase: thin(v.map(q => Math.atan2(q.img, q.real) * 180 / Math.PI)) }) }
    else traces.push({ name: n, x: thin(X), y: thin(d.values as number[]) })
  }
  return { kind: s.kind, xLabel: s.kind === 'ac' || s.kind === 'noise' ? 'Frequency (Hz)' : s.kind === 'tran' ? 'Time (s)' : 'Sweep', traces }
}

export interface SimRequest { setup: SimSetup; monteCarlo?: { runs: number; seed?: number }; sweep?: { ref: string; values: number[] } }
export interface SimResponse { result: SimResult; measurements: Record<string, Record<string, number>>; netlist: string; approximations: string[]; skipped: string[]; ms: number; family?: { label: string; traces: Trace[] }[]; spread?: { probe: string; metric: string; min: number; max: number; mean: number; sigma: number; values: number[] }[] }

export async function simulate(p: Project, req: SimRequest): Promise<SimResponse> {
  const t0 = Date.now(), deck = buildSpice(p, req.setup), names = new Map(Object.entries(deck.nodes).filter(([, v]) => v !== '0').map(([id, v]) => [v, p.nets[id].name]))
  const result = shape(await run(deck.netlist), req.setup, names)
  const measurements = Object.fromEntries(result.traces.map(t => [t.name, measure(t, req.setup.kind)]))
  const out: SimResponse = { result, measurements, netlist: deck.netlist, approximations: [...deck.approximations, ...(guessed ? ['ngspice could not solve the resting point directly. Nets with large capacitors may read too low.'] : [])], skipped: deck.skipped, ms: 0 }
  if (req.sweep) { out.family = []; for (const v of req.sweep.values.slice(0, 24)) { const r = shape(await run(buildSpice(p, req.setup, { [req.sweep.ref]: v }).netlist), req.setup, names); out.family.push({ label: String(v), traces: r.traces }) } }
  if (req.monteCarlo && req.setup.kind !== 'op') {
    const rand = rng(req.monteCarlo.seed ?? 1), gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand()), parts = Object.values(p.components).filter(c => ['R', 'C', 'L'].includes(p.parts[c.part].spice?.kind ?? '')), all = new Map<string, number[]>(); out.family = []
    for (let k = 0; k < Math.min(200, req.monteCarlo.runs); k++) {
      // The stated tolerance is treated as three standard deviations.
      const v: Record<string, number> = {}; for (const c of parts) v[c.ref] = parseValue(c.value) * (1 + Math.max(-1, Math.min(1, gauss() / 3)) * (c.tolerance ?? 5) / 100)
      const r = shape(await run(buildSpice(p, req.setup, v).netlist), req.setup, names); if (k < 40) out.family.push({ label: `run ${k + 1}`, traces: r.traces.map(t => ({ ...t, x: thin(t.x, 300), y: thin(t.y, 300), phase: undefined })) })
      for (const t of r.traces) for (const [m, x] of Object.entries(measure(t, req.setup.kind))) if (Number.isFinite(x)) { const key = t.name + '\u0000' + m; all.set(key, [...(all.get(key) ?? []), x]) }
    }
    out.spread = [...all].map(([k, v]) => { const [probe, metric] = k.split('\u0000'), mean = v.reduce((a, b) => a + b, 0) / v.length; return { probe, metric, min: Math.min(...v), max: Math.max(...v), mean, sigma: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length), values: v } })
  }
  out.ms = Date.now() - t0; return out
}
