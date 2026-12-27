import type { Net, PartDef, Project, SimSetup } from './types.ts'
import { isGround } from './erc.ts'
import { parseValue, spiceNum } from './units.ts'

export interface SpiceDeck { netlist: string; nodes: Record<string, string>; approximations: string[]; skipped: string[]; components: Record<string, string> }

/** Builds an ngspice deck from the schematic. Parts without a real model are listed, so nobody mistakes an approximation for a vendor model. */
export function buildSpice(p: Project, s: SimSetup, values: Record<string, number> = {}): SpiceDeck {
  const nodes: Record<string, string> = {}, used = new Set<string>()
  for (const n of Object.values(p.nets)) { let k = isGround(n) ? '0' : 'n_' + n.name.toLowerCase().replace(/\+/g, 'p').replace(/-/g, 'm').replace(/[^a-z0-9_]/g, '_'); while (k !== '0' && used.has(k)) k += '_'; used.add(k); nodes[n.id] = k }
  const pin = new Map<string, Net>(); for (const n of Object.values(p.nets)) for (const q of n.pins) pin.set(q[0] + '|' + q[1], n)
  const el: string[] = [], models = new Set<string>(), approximations: string[] = [], skipped: string[] = [], components: Record<string, string> = {}, touched = new Set<string>(), driven = new Set<string>()
  let nc = 0
  for (const c of Object.values(p.components)) {
    const d: PartDef = p.parts[c.part]; if (!d || c.dnp || d.power) continue
    const N = (q: string) => { const n = pin.get(c.id + '|' + q); if (!n) return `nc${++nc}`; touched.add(n.id); return nodes[n.id] }
    const m = d.spice, id = c.ref.toLowerCase().replace(/[^a-z0-9]/g, '_'), val = values[c.ref] ?? parseValue(c.value.split(/[ /]/)[0])
    if (m && 'pins' in m && Array.isArray(m.pins) && typeof m.pins[0] === 'string') {
      const q = (m.pins as string[]).map(N)
      if (m.kind === 'R' || m.kind === 'C' || m.kind === 'L') { if (!(val > 0)) { skipped.push(`${c.ref}: "${c.value}" is not a value`); continue } el.push(`${m.kind.toLowerCase()}_${id} ${q[0]} ${q[1]} ${spiceNum(val)}`); components[c.ref] = `${m.kind.toLowerCase()}_${id}` }
      else if (m.kind === 'V' || m.kind === 'I') { el.push(`${m.kind.toLowerCase()}_${id} ${q[0]} ${q[1]} ${sourceValue(c.value)}`); const n = pin.get(c.id + '|' + m.pins[0]); if (n) driven.add(n.id) }
      else { const mod = `m_${id}`, def = ('model' in m && m.model) || ({ NMOS: 'NMOS(VTO=1.5 KP=2)', PMOS: 'PMOS(VTO=-1.5 KP=2)', NPN: 'NPN(BF=200 IS=1e-14)', PNP: 'PNP(BF=200 IS=1e-14)', D: 'D(IS=1e-14)' } as Record<string, string>)[m.kind]; models.add(`.model ${mod} ${def}`); el.push(m.kind === 'D' ? `d_${id} ${q[0]} ${q[1]} ${mod}` : /MOS/.test(m.kind) ? `m_${id} ${q[0]} ${q[1]} ${q[2]} ${q[2]} ${mod}` : `q_${id} ${q[0]} ${q[1]} ${q[2]} ${mod}`); if (!/^Device:(LED|D)/.test(d.id)) approximations.push(`${c.ref} ${d.name} uses a simplified model, not the vendor's`) }
    } else if (m?.kind === 'LDO') {
      const [i, g, o] = [N(m.vin), N(m.gnd), N(m.vout)], e = m.en ? N(m.en) : i
      el.push(`b_${id} ${id}_r ${g} v = v(${e},${g}) > 1.2 ? min(${m.volts}, max(v(${i},${g}) - ${m.dropout}, 0)) : 0`, `r_${id} ${id}_r ${id}_s 0.05`, `v_${id} ${id}_s ${o} 0`, `f_${id} ${i} ${g} v_${id} 1`); approximations.push(`${c.ref} ${d.name} is an ideal regulator with ${m.dropout} V dropout; its transient response is not modelled`)
    } else if (m?.kind === 'OPAMP') {
      m.pins.forEach((u, k) => { const [a, b, o, vp, vn] = [u.inp, u.inn, u.out, u.vp, u.vn].map(N), x = `${id}_${k}`; if (/^nc/.test(o)) return; el.push(`g_${x} 0 ${x}_p ${a} ${b} 1e-3`, `r_${x} ${x}_p 0 1e8`, `c_${x} ${x}_p 0 159p`, `b_${x} ${x}_o 0 v = min(max(v(${x}_p), v(${vn}) + 0.02), v(${vp}) - 0.02)`, `ro_${x} ${x}_o ${o} 100`) }); approximations.push(`${c.ref} ${d.name} is a generic 1 MHz op-amp that clips at its rails`)
    } else {
      const typ = d.specs?.icc_active?.typ ?? d.specs?.icc_active?.max ?? d.specs?.icc_peak?.max, vq = d.pins.find(q => q.type === 'power_in' && pin.get(c.id + '|' + q.num) && !isGround(pin.get(c.id + '|' + q.num)!)), gq = d.pins.find(q => pin.get(c.id + '|' + q.num) && isGround(pin.get(c.id + '|' + q.num)!)), v = vq && pin.get(c.id + '|' + vq.num)!.volts
      if (typ && vq && gq && v) { el.push(`r_${id}_load ${N(vq.num)} ${N(gq.num)} ${spiceNum(v / typ)}`); approximations.push(`${c.ref} ${d.name} is a resistor drawing its typical ${(typ * 1000).toFixed(1)} mA`) }
      else if (!/^(J|SW|BT|H|TP)$/.test(d.prefix)) skipped.push(`${c.ref} ${d.name}: no simulation model`)
    }
  }
  // Connectors and batteries become ideal supplies on the rails they feed.
  for (const n of Object.values(p.nets)) if (n.volts && !driven.has(n.id) && touched.has(n.id) && n.pins.some(([c]) => /^(J|BT)$/.test(p.parts[p.components[c].part].prefix)) && !n.pins.some(([c, q]) => p.parts[p.components[c].part].pins.find(x => x.num === q)?.type === 'power_out' && p.parts[p.components[c].part].spice?.kind === 'LDO')) { el.push(`v_ext_${nodes[n.id]} ${nodes[n.id]} 0 dc ${n.volts}`); approximations.push(`${n.name} is an ideal ${n.volts} V supply`) }
  // A net without a path for steady current cannot be solved. ngspice then times out of a start-up run and reports half-charged capacitors, so each net leaks 100 Gohm to ground.
  const leaks = [...[...touched].map(i => nodes[i]).filter(n => n !== '0'), ...Array.from({ length: nc }, (_, i) => `nc${i + 1}`)].map((n, i) => `r_leak${i} ${n} 0 1e11`)
  const P = s.params, cmd = s.kind === 'op' ? '.op' : s.kind === 'tran' ? `.tran ${P.step ?? '10u'} ${P.stop ?? '10m'}${P.start ? ` ${P.start}` : ''}${P.uic === 'yes' ? ' uic' : ''}` : s.kind === 'ac' ? `.ac dec ${P.points ?? '50'} ${P.from ?? '1'} ${P.to ?? '1meg'}` : s.kind === 'dc' ? `.dc ${P.source} ${P.from} ${P.to} ${P.step}` : `.noise v(${P.output}) ${P.source} dec ${P.points ?? '20'} ${P.from ?? '1'} ${P.to ?? '1meg'}`
  const safe = (s.extra ?? '').split('\n').filter(l => l.trim() && !/^\s*\.(include|inc|lib|control|exec|shell|end)\b/i.test(l))
  return { netlist: [`${p.name.replace(/\n/g, ' ')} - ${s.name}`, ...el, ...leaks, ...models, ...safe, cmd, '.end'].join('\n'), nodes, approximations, skipped, components }
}
/** Accepts "5", "5V", "SIN(0 1 1k)", "PULSE(...)", "AC 1". */
function sourceValue(v: string) { const t = v.trim(); if (/^(sin|pulse|pwl|exp|sffm|am)\s*\(/i.test(t)) return /ac\s/i.test(t) ? t : `${t} ac 1`; if (/ac/i.test(t)) return t; const n = parseValue(t); return Number.isFinite(n) ? `dc ${n} ac 1` : 'dc 0 ac 1' }

export interface Trace { name: string; x: number[]; y: number[]; phase?: number[] }
export interface SimResult { kind: SimSetup['kind']; xLabel: string; traces: Trace[]; op?: Record<string, number>; log?: string }
export function measure(t: Trace, kind: SimSetup['kind']): Record<string, number> {
  const y = t.y, max = Math.max(...y), min = Math.min(...y), out: Record<string, number> = { min, max, final: y[y.length - 1] }
  if (kind === 'ac') { const ref = y[0] - 3.0103; for (let i = 1; i < y.length; i++) if (y[i] <= ref) { const f = (ref - y[i - 1]) / (y[i] - y[i - 1]); out.f3db = 10 ** (Math.log10(t.x[i - 1]) + f * (Math.log10(t.x[i]) - Math.log10(t.x[i - 1]))); break } }
  if (kind === 'tran') { let s = 0; for (let i = 1; i < y.length; i++) s += (y[i] + y[i - 1]) / 2 * (t.x[i] - t.x[i - 1]); out.mean = s / (t.x[t.x.length - 1] - t.x[0]); const a = y[0], b = y[y.length - 1], c = (k: number) => { const v = a + (b - a) * k, i = y.findIndex(q => b > a ? q >= v : q <= v); return t.x[i] }; if (Math.abs(b - a) > 1e-6) out.rise = c(0.9) - c(0.1) }
  return out
}
