import type { Component, Finding, Net, PartDef, Project, Severity, Spec } from './types.ts'
import { parseValue, fmt } from './units.ts'
import { mcuInfo } from './mcu.ts'

export const isGround = (n: Net) => /^(A|D|P|S)?GND\w*$|^VSS\w*$|^0V?$/i.test(n.name)
export const isRail = (n: Net) => n.volts !== undefined || (/^\+|^(VCC|VDD|VBUS|VBAT|VIN|VSYS|AVDD|DVDD)/i.test(n.name) && !/(SENSE|MON|ADC|_EN|_G)\d*$/i.test(n.name))
const passive = (d: PartDef) => /^(R|C|L|FB)$/.test(d.prefix)

export function runErc(p: Project): Finding[] {
  const out: Finding[] = []
  const seen = new Map<string, number>()
  const add = (rule: string, severity: Severity, title: string, detail: string, x: Partial<Finding> = {}) => {
    const key = rule + ':' + (x.components ?? []).join() + ':' + (x.nets ?? []).join()
    const k = seen.get(key) ?? 0; seen.set(key, k + 1)
    out.push({ id: `${key}#${k}`, rule, severity, title, detail, ...x })
  }
  const comps = Object.values(p.components), nets = Object.values(p.nets)
  const pinNet = new Map<string, Net>()
  for (const n of nets) for (const [c, q] of n.pins) pinNet.set(c + '|' + q, n)
  const N = (c: Component, pin: string) => pinNet.get(c.id + '|' + pin)
  const D = (c: Component) => p.parts[c.part]
  const on = (n: Net) => n.pins.map(([c, q]) => ({ c: p.components[c], d: p.parts[p.components[c]?.part], pin: p.parts[p.components[c]?.part]?.pins.find(x => x.num === q) })).filter(x => x.c && x.d && x.pin) as { c: Component; d: PartDef; pin: PartDef['pins'][0] }[]
  const gnd = new Set(nets.filter(isGround).map(n => n.id))
  /** Two-terminal parts of one kind bridging two nets. */
  const bridge = (prefix: string, a: Net, test: (other: Net) => boolean) => on(a).filter(x => x.d.prefix === prefix && x.d.pins.some(q => { const o = N(x.c, q.num); return o && o.id !== a.id && test(o) })).map(x => x.c)

  const refs = new Map<string, Component[]>()
  for (const c of comps) refs.set(c.ref, [...(refs.get(c.ref) ?? []), c])
  for (const [r, l] of refs) if (l.length > 1) add('duplicate-ref', 'error', `${r} is used ${l.length} times`, 'Each component needs its own reference designator.', { components: l.map(c => c.id) })

  for (const c of comps) {
    const d = D(c)
    if (!d) { add('missing-part', 'error', `${c.ref} has no part definition`, `"${c.part}" is not in the project library.`, { components: [c.id] }); continue }
    if (d.power || c.dnp) continue
    if (!c.footprint || !p.footprints[c.footprint]) add('no-footprint', 'warning', `${c.ref} has no footprint`, 'It cannot be placed on the board or ordered until one is assigned.', { components: [c.id] })
    const wired = d.pins.filter(q => N(c, q.num))
    if (!wired.length) { add('unconnected-part', 'warning', `${c.ref} is not connected to anything`, d.description || d.name, { components: [c.id] }); continue }
    for (const q of d.pins) {
      const n = N(c, q.num)
      if (q.type === 'no_connect' && n && n.pins.length > 1) add('nc-connected', 'error', `${c.ref} pin ${q.num} must stay unconnected`, `The library marks ${q.name || q.num} as no-connect, but it is on ${n.name}.`, { components: [c.id], nets: [n.id] })
      if (n || q.type === 'no_connect') continue
      const twin = d.pins.some(o => o !== q && o.name === q.name && N(c, o.num))
      if (q.type === 'power_in' && !(q.hidden && twin)) add('power-pin-open', 'error', `${c.ref} power pin ${q.name || q.num} is open`, `Pin ${q.num} of ${d.name} is a supply input and is not on any net.`, { components: [c.id], fix: 'Connect it to the supply the datasheet names.' })
      else if (q.type === 'input') add('input-open', /^(EN|CE|~?\{?(RST|RESET|SHDN|CS|OE)\}?|CHIP_PU)$/i.test(q.name) ? 'error' : 'warning', `${c.ref} input ${q.name || q.num} is floating`, 'An undriven input can settle at any level.', { components: [c.id], fix: 'Drive it, or tie it high or low.' })
    }
  }

  for (const n of nets) {
    const m = on(n)
    if (m.length === 1 && m[0].d && !m[0].d.power) add('single-pin-net', 'warning', `${n.name} has only one connection`, `Only ${m[0].c.ref} pin ${m[0].pin.num} is on it.`, { nets: [n.id], components: [m[0].c.id] })
    const outs = m.filter(x => x.pin.type === 'output' || x.pin.type === 'power_out')
    const uniq = new Set(outs.map(x => x.c.id))
    if (uniq.size > 1) add('output-conflict', 'error', `${uniq.size} outputs drive ${n.name}`, `${outs.map(x => `${x.c.ref}.${x.pin.name || x.pin.num}`).join(' and ')} would fight each other.`, { nets: [n.id], components: [...uniq] })
    const internal = new Set(m.filter(x => x.d.prefix === 'U').map(x => x.c.id)).size === 1 && m.every(x => x.d.prefix === 'C' || /^(VINT|VCAP|VREG|VDDA?_?CAP|BYP)/i.test(x.pin.name))
    if (!internal && m.some(x => x.pin.type === 'power_in') && !gnd.has(n.id) && !m.some(x => x.pin.type === 'power_out') && !m.some(x => /^(J|BT|P|CN|VS|V)$/.test(x.d.prefix) || x.d.power) && !n.pins.some(([c]) => fedThrough(p, c, n, pinNet)))
      add('unpowered-net', 'error', `Nothing supplies ${n.name}`, `${m.filter(x => x.pin.type === 'power_in').map(x => x.c.ref).join(', ')} take power from it, but no regulator, connector or battery feeds it.`, { nets: [n.id] })
    if (gnd.has(n.id) && n.volts) add('ground-volts', 'error', `${n.name} is a ground net set to ${n.volts} V`, 'Ground has to be 0 V.', { nets: [n.id] })
  }
  if (comps.length > 1 && !gnd.size) add('no-ground', 'error', 'There is no ground net', 'Name one net GND so returns, pours and checks have a reference.')

  // Supply voltage against datasheet limits.
  for (const c of comps) {
    const d = D(c)
    if (!d || passive(d) || c.dnp || d.power) continue
    // A rail the chip makes for itself, such as a core regulator output, is not one of its supplies.
    const own = new Set(d.pins.filter(q => q.type === 'power_out').map(q => N(c, q.num)?.id))
    const supplies = d.pins.filter(q => q.type === 'power_in' && !/^(VINT|VCAP|VREG_?CAP)/i.test(q.name)).map(q => N(c, q.num)).filter((n): n is Net => !!n && !gnd.has(n.id) && !own.has(n.id))
    const s = d.specs?.vcc, abs = d.specs?.vcc_abs
    for (const n of new Set(supplies)) {
      if (n.volts === undefined) { add('rail-voltage-unknown', 'unknown', `${n.name} has no voltage set`, `${c.ref} is powered from it, so its supply cannot be checked.`, { nets: [n.id], components: [c.id], fix: `Set the voltage of ${n.name}.` }); continue }
      if (!s && !abs) { add('supply-spec-unknown', 'unknown', `Supply range of ${c.ref} is not on file`, `${d.name} runs from ${n.volts} V here. No sourced rating is in the library, so this was not checked.`, { components: [c.id], fix: d.datasheet ? `Check ${d.datasheet}` : 'Check the datasheet.' }); continue }
      if (abs?.max !== undefined && n.volts > abs.max) add('over-abs-max', 'error', `${c.ref} would be damaged by ${n.volts} V`, `The absolute maximum is ${abs.max} V (${cite(abs)}).`, { components: [c.id], nets: [n.id] })
      else if (s && ((s.max !== undefined && n.volts > s.max) || (s.min !== undefined && n.volts < s.min))) add('supply-range', 'error', `${c.ref} is outside its supply range`, `${n.volts} V on ${n.name}; ${d.name} needs ${s.min ?? '?'} to ${s.max ?? '?'} V (${cite(s)}).`, { components: [c.id], nets: [n.id] })
    }
  }

  // Logic levels: a signal must not exceed what each receiver tolerates.
  const supplyOf = (c: Component) => { const v = D(c).pins.filter(q => q.type === 'power_in').map(q => N(c, q.num)).filter((n): n is Net => !!n && !gnd.has(n.id) && n.volts !== undefined).map(n => n.volts!); return v.length ? Math.max(...v) : undefined }
  for (const n of nets) {
    if (gnd.has(n.id) || isRail(n)) continue
    const sig = on(n).filter(x => ['input', 'output', 'bidirectional', 'tri_state'].includes(x.pin.type) && !passive(x.d))
    const drv = sig.filter(x => x.pin.type !== 'input').map(x => ({ x, v: supplyOf(x.c) })).filter(q => q.v !== undefined)
    for (const { x: r } of sig.map(x => ({ x }))) {
      const lim = r.d.specs?.vio_max?.max
      const hi = drv.filter(q => q.x.c.id !== r.c.id).sort((a, b) => b.v! - a.v!)[0]
      if (hi && lim !== undefined && hi.v! > lim) add('logic-level', 'error', `${hi.x.c.ref} drives ${r.c.ref} above its pin limit`, `${n.name} swings to ${hi.v} V; ${r.d.name} allows ${lim} V (${cite(r.d.specs!.vio_max!)}).`, { nets: [n.id], components: [hi.x.c.id, r.c.id], fix: 'Add a level shifter or run both parts from one rail.' })
    }
  }

  // I2C: pull-ups, and two devices answering to one address.
  for (const n of nets.filter(n => /(^|_)(SDA|SCL)\d*$/i.test(n.name))) {
    const ics = on(n).filter(x => !passive(x.d))
    if (ics.length < 2) continue
    const pu = bridge('R', n, o => isRail(o) && !gnd.has(o.id))
    if (!pu.length) add('i2c-pullup', 'error', `${n.name} has no pull-up resistor`, 'I2C lines are open-drain and never go high without one.', { nets: [n.id], fix: 'Add 4.7 kΩ to the logic rail.' })
    else {
      const r = 1 / pu.map(c => 1 / parseValue(c.value)).reduce((a, b) => a + b, 0)
      const v = Math.max(...pu.flatMap(c => D(c).pins.map(q => N(c, q.num)?.volts ?? 0)))
      if (v && (v - 0.4) / r > 0.003) add('i2c-pullup-strong', 'warning', `${n.name} pull-ups are too strong`, `${fmt(r, 'Ω')} in parallel makes each device sink ${fmt((v - 0.4) / r, 'A')}; standard I2C allows 3 mA.`, { nets: [n.id], components: pu.map(c => c.id) })
    }
    if (/SDA/i.test(n.name)) {
      const by = new Map<number, Component[]>()
      for (const x of ics) if (x.d.i2c && !x.d.i2c.selectable) for (const a of x.d.i2c.addresses) by.set(a, [...(by.get(a) ?? []), x.c])
      for (const [a, l] of by) if (new Set(l.map(c => c.id)).size > 1) add('i2c-address', 'error', `${l.map(c => c.ref).join(' and ')} share I2C address 0x${a.toString(16)}`, 'Neither address can be changed, so the bus cannot tell them apart.', { components: l.map(c => c.id), nets: [n.id] })
    }
  }

  // Decoupling: every IC supply net needs a capacitor in the same block.
  for (const c of comps) {
    const d = D(c)
    if (!d || d.prefix !== 'U' || c.dnp) continue
    for (const n of new Set(d.pins.filter(q => q.type === 'power_in').map(q => N(c, q.num)).filter((n): n is Net => !!n && !gnd.has(n.id)))) {
      const caps = bridge('C', n, o => gnd.has(o.id))
      if (!caps.length) add('decoupling', 'warning', `${c.ref} has no decoupling capacitor on ${n.name}`, 'Fast supply current has no local source.', { components: [c.id], nets: [n.id], fix: 'Add 100 nF from the pin to ground.' })
      else if (c.block && !caps.some(k => k.block === c.block)) add('decoupling-shared', 'info', `${c.ref} relies on another block's capacitor`, `The capacitors on ${n.name} belong to other blocks. Place one next to ${c.ref}.`, { components: [c.id], nets: [n.id] })
    }
  }

  // LEDs need something limiting current.
  for (const c of comps) {
    const d = D(c)
    if (!d || d.lib !== 'Device' || !/^LED/.test(d.name) || d.pins.length !== 2) continue
    const sides = d.pins.map(q => N(c, q.num)).filter((n): n is Net => !!n)
    if (sides.length === 2 && !sides.some(n => on(n).some(x => x.d.prefix === 'R' || (x.d.prefix === 'U' && x.pin.type === 'open_collector')))) add('led-resistor', 'error', `${c.ref} has no series resistor`, 'Nothing limits the LED current.', { components: [c.id] })
  }

  // Regulator load and heat.
  for (const r of powerTree(p)) {
    const c = p.components[r.source]
    if (r.unknown.length) add('load-unknown', 'unknown', `Load on ${r.rail} is not fully known`, `No sourced current figure for ${r.unknown.join(', ')}. The known parts add up to ${fmt(r.peak, 'A')}.`, { components: [r.source] })
    if (r.limit !== undefined && r.peak > r.limit) add('regulator-overload', 'error', `${c.ref} cannot supply ${r.rail}`, `Peak load is ${fmt(r.peak, 'A')}; the regulator is rated ${fmt(r.limit, 'A')}.`, { components: [r.source] })
    else if (r.limit !== undefined && r.peak > r.limit * 0.8) add('regulator-margin', 'warning', `${c.ref} is close to its limit`, `Peak load ${fmt(r.peak, 'A')} of ${fmt(r.limit, 'A')}.`, { components: [r.source] })
    if (r.headroom !== undefined && r.dropout !== undefined && r.headroom < r.dropout) add('dropout', 'warning', `${c.ref} has too little input headroom`, `Input is only ${fmt(r.headroom, 'V')} above the output; it needs ${fmt(r.dropout, 'V')} at full load.`, { components: [r.source] })
  }

  for (const c of comps) {
    const info = D(c) && mcuInfo(D(c))
    if (!info) continue
    for (const q of D(c).pins) {
      const n = N(c, q.num); if (!n) continue
      const note = info.caution(q)
      if (!note) continue
      const others = on(n).filter(x => x.c.id !== c.id)
      if (note.kind === 'reserved') add('mcu-reserved', 'error', `${c.ref} ${q.name} is reserved`, `${note.text} (${note.source})`, { components: [c.id], nets: [n.id] })
      else if (note.kind === 'input-only' && others.some(x => x.pin.type === 'input')) add('mcu-input-only', 'error', `${c.ref} ${q.name} cannot drive ${n.name}`, `${note.text} (${note.source})`, { components: [c.id], nets: [n.id] })
      else if (note.kind === 'strap') {
        const held = others.some(x => x.d.prefix === 'R'), sw = others.some(x => x.d.prefix === 'SW')
        if (!sw && others.some(x => !passive(x.d))) add('mcu-strap', 'warning', `${c.ref} ${q.name} sets the boot mode`, `${note.text} ${held ? 'A resistor holds it, but check the level the attached part drives at reset.' : 'Whatever is attached must not drive it at reset.'} (${note.source})`, { components: [c.id], nets: [n.id] })
      }
    }
  }
  const rank: Record<Severity, number> = { error: 0, warning: 1, unknown: 2, info: 3 }
  return out.sort((a, b) => rank[a.severity] - rank[b.severity])
}

const cite = (s: Spec) => `${s.confidence === 'datasheet' ? 'datasheet' : s.confidence}${s.page ? ` p. ${s.page}` : ''}`

/** True when a net is reached from a source through a series element: switch, diode, ferrite, fuse or MOSFET. */
function fedThrough(p: Project, comp: string, n: Net, pinNet: Map<string, Net>): boolean {
  const d = p.parts[p.components[comp]?.part]
  if (!d || !/^(D|FB|L|F|Q|SW|R|JP)$/.test(d.prefix)) return false
  return d.pins.some(q => { const o = pinNet.get(comp + '|' + q.num); return !!o && o.id !== n.id && !isGround(o) && isRail(o) })
}

export interface RailLoad { source: string; rail: string; net: string; volts?: number; vin?: number; typical: number; peak: number; limit?: number; unknown: string[]; headroom?: number; dropout?: number; loss?: number; loads: { ref: string; typ?: number; peak?: number }[] }

/** Current drawn from each regulator output, from sourced figures only. Parts without figures are listed, not guessed. */
export function powerTree(p: Project): RailLoad[] {
  const pinNet = new Map<string, Net>()
  for (const n of Object.values(p.nets)) for (const [c, q] of n.pins) pinNet.set(c + '|' + q, n)
  const out: RailLoad[] = []
  for (const c of Object.values(p.components)) {
    const d = p.parts[c.part]
    if (!d || d.prefix !== 'U') continue
    const o = d.pins.find(q => q.type === 'power_out' && pinNet.has(c.id + '|' + q.num) && !isGround(pinNet.get(c.id + '|' + q.num)!))
    if (!o || !(d.specs?.iout_max || d.spice?.kind === 'LDO')) continue
    const net = pinNet.get(c.id + '|' + o.num)!
    const vin = Math.max(...d.pins.filter(q => q.type === 'power_in').map(q => pinNet.get(c.id + '|' + q.num)?.volts ?? -1))
    const loads: RailLoad['loads'] = [], unknown: string[] = []
    let typical = 0, peak = 0
    for (const id of new Set(net.pins.map(q => q[0]))) {
      const l = p.components[id], ld = p.parts[l.part]
      if (l.id === c.id || l.dnp || !ld.pins.some(q => q.type === 'power_in' && pinNet.get(id + '|' + q.num)?.id === net.id)) continue
      const t = ld.specs?.icc_active, k = ld.specs?.icc_peak
      const tv = t?.typ ?? t?.max, pv = k?.max ?? k?.typ ?? t?.max ?? t?.typ
      if (pv === undefined) unknown.push(l.ref); else { typical += tv ?? pv; peak += pv }
      loads.push({ ref: l.ref, typ: tv, peak: pv })
    }
    const lim = d.specs?.iout_max, volts = net.volts
    out.push({ source: c.id, rail: net.name, net: net.id, volts, vin: vin > 0 ? vin : undefined, typical, peak, limit: lim?.max ?? lim?.min ?? lim?.typ, unknown, loads, headroom: vin > 0 && volts ? vin - volts : undefined, dropout: d.specs?.vin_dropout?.max ?? d.specs?.vin_dropout?.typ, loss: d.lib === 'Regulator_Linear' && vin > 0 && volts ? (vin - volts) * typical : undefined })
  }
  return out
}
