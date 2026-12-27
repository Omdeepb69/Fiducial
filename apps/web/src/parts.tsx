import { useEffect, useMemo, useRef, useState } from 'react'
import type { Footprint, PartDef } from '../../../packages/core/src/types.ts'
import type { PartHit } from '../../../packages/server/src/library.ts'
import { footprintPrims, symbolPrims, type Prim, type Scene } from '../../../packages/core/src/scene.ts'
import { api, attempt, startPlacing } from './api.ts'
import { BED, Drawing, paintBoard, paintCircuit, palette } from './draw.tsx'
import { Pic, usePockets } from './dock.tsx'
import { Icon } from './icons.tsx'

export function useParts(q: string, lib?: string) { const [r, set] = useState<{ q: string; hits: PartHit[]; error?: string }>(); useEffect(() => { let on = true; const t = setTimeout(async () => { try { const hits = await api<PartHit[]>(`/parts?limit=60&q=${encodeURIComponent(q)}${lib ? `&lib=${encodeURIComponent(lib)}` : ''}`); if (on) set({ q, hits }) } catch (e) { if (on) set({ q, hits: [], error: (e as Error).message }) } }, 120); return () => { on = false; clearTimeout(t) } }, [q, lib]); return r }
export const QUICK = [['Device:R', 'Resistor'], ['Device:C', 'Capacitor'], ['Device:LED', 'LED'], ['Device:D', 'Diode'], ['Device:L', 'Inductor'], ['Connector_Generic:Conn_01x04', '4-pin header'], ['Simulation_SPICE:VDC', 'Voltage source'], ['Simulation_SPICE:VSIN', 'Sine source']]
export function PartPicker({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState(''), [i, setI] = useState(0), r = useParts(q), ref = useRef<HTMLDialogElement>(null), hits = q ? r?.hits ?? [] : QUICK.map(([id, name]) => ({ id, name, lib: id.split(':')[0], description: '' })), pic = usePockets(hits.slice(0, 40).map(h => h.id))
  useEffect(() => ref.current?.showModal(), [])
  const take = (id: string) => { onClose(); void startPlacing(id) }
  const key = (e: React.KeyboardEvent) => { if (e.key === 'ArrowDown') { setI(Math.min(hits.length - 1, i + 1)); e.preventDefault() } if (e.key === 'ArrowUp') { setI(Math.max(0, i - 1)); e.preventDefault() } if (e.key === 'Enter' && hits[i] && (!q || r?.q === q)) take(hits[i].id) }
  return (
    <dialog ref={ref} className="palette" aria-label="Add a part" onClose={onClose} onPointerDown={e => { if (e.target === ref.current) onClose() }}>
      <div className="palettefield"><Icon n="search" size={18} /><input autoFocus aria-label="Search parts" placeholder="Name, function or part number" value={q} onChange={e => { setQ(e.target.value); setI(0) }} onKeyDown={key} /></div>
      <div className="list pad" role="listbox" aria-label="Matching parts">{hits.slice(0, 40).map((h, k) => <button key={h.id} role="option" aria-selected={k === i} className="partoption" onClick={() => take(h.id)}><span className="chip"><Pic pocket={pic(h.id)} id={h.id} w={48} h={28} /></span><span><strong>{h.name}</strong> <span className="source">{h.lib}</span>{h.description && <span className="small muted ellipsis">{h.description}</span>}</span></button>)}{q && r?.q === q && !hits.length && <p className="empty">{r.error ?? `No part matches "${q}".`}</p>}</div>
    </dialog>
  )
}
export function Figure({ prims, schematic, label }: { prims: Prim[]; schematic?: boolean; label: string }) { const box = useMemo((): Scene['box'] => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const q of prims) { const p = q.pts ?? [q.x! - (q.r ?? 0), q.y! - (q.r ?? 0), q.x! + (q.r ?? 0), q.y! + (q.r ?? 0)]; for (let i = 0; i < p.length; i += 2) { a = Math.min(a, p[i]); c = Math.max(c, p[i]); b = Math.min(b, p[i + 1]); d = Math.max(d, p[i + 1]) } } return { x1: a - 2, y1: b - 2, x2: c + 2, y2: d + 2 } }, [prims]); return <div className="fig" style={schematic ? undefined : { background: BED.bed }} data-kind={schematic ? 'symbol' : 'footprint'}><Drawing free box={box} label={label} deps={[prims]} onPaint={(g, c) => schematic ? paintCircuit(g, prims, c.k, palette(), {}) : paintBoard(g, prims, c.k, {})} /></div> }

const SPEC: Record<string, string> = { vcc: 'Supply', vcc_abs: 'Supply, absolute limit', vout: 'Output', iout_max: 'Output current limit', icc_active: 'Current, active', icc_peak: 'Current, peak', vin_dropout: 'Dropout', vio_max: 'Pin voltage limit', i_gpio_max: 'Pin current limit', temp: 'Temperature' }
const CONF: Record<string, string> = { datasheet: 'From the manufacturer datasheet', library: 'From the KiCad library', community: 'Added by a community member', generated: 'Estimated by Fiducial', ai: 'Suggested by AI, unchecked' }
export function Ratings({ part }: { part: PartDef }) {
  const s = Object.entries(part.specs ?? {})
  if (!s.length) return <p className="small muted">No ratings are on file for this part. Checks report it as unknown. {/^http/.test(part.datasheet) && <a href={part.datasheet} target="_blank" rel="noreferrer">Open the datasheet</a>}</p>
  return <div className="scroll"><table><tbody>{s.map(([k, v]) => <tr key={k}><th scope="row">{SPEC[k] ?? k}</th><td>{[v.min, v.typ, v.max].map((x, i) => x === undefined ? '' : `${['min ', 'typ ', 'max '][i]}${x}`).filter(Boolean).join(', ')} {v.unit}<br /><span className="source">{v.url ? <a href={v.url} target="_blank" rel="noreferrer">{v.source}</a> : v.source}{v.page ? `, page ${v.page}` : ''}</span></td></tr>)}</tbody></table></div>
}
export function PartsPage() {
  const params = new URLSearchParams(location.search), [q, setQ] = useState(params.get('q') ?? ''), [lib, setLib] = useState(''), [meta, setMeta] = useState<{ parts: number; footprints: number; libraries: { name: string; count: number }[]; [k: string]: unknown }>(), [open, setOpen] = useState<{ part: PartDef; footprint?: Footprint }>(), [pin, setPin] = useState<{ part: PartDef }[]>([]), r = useParts(q, lib || undefined)
  useEffect(() => { void attempt(async () => setMeta(await api('/library'))) }, []); const show = (id: string) => attempt(async () => setOpen(await api(`/part?id=${encodeURIComponent(id)}`)))
  const keys = [...new Set(pin.flatMap(x => Object.keys(x.part.specs ?? {})))]
  const pic = usePockets((r?.hits ?? []).slice(0, 60).map(h => h.id))
  useEffect(() => { const id = params.get('open'); if (id) void show(id) }, [])
  const comparing = (id: string) => pin.some(x => x.part.id === id), compare = (x: { part: PartDef }) => setPin(comparing(x.part.id) ? pin.filter(y => y.part.id !== x.part.id) : [...pin, x].slice(-4)), d = open?.part
  return (
    <main className="page catalog">
      <header className="pagehead"><div className="grow"><h1>Components</h1><p className="muted">{meta ? <><span className="num">{meta.parts.toLocaleString('en')}</span> symbols and <span className="num">{meta.footprints.toLocaleString('en')}</span> footprints from the KiCad libraries. Ratings appear only where someone read them from a datasheet.</> : 'Loading the library'}</p></div>
        <label className="search"><Icon n="search" size={14} /><input type="search" aria-label="Search parts" placeholder="CO2 sensor, 3.3V LDO, RP2040" value={q} onChange={e => setQ(e.target.value)} autoFocus /></label><select aria-label="Library" value={lib} onChange={e => setLib(e.target.value)}><option value="">All libraries</option>{meta?.libraries.map(l => <option key={l.name} value={l.name}>{l.name} ({l.count})</option>)}</select></header>
      {pin.length > 1 && <section className="panel"><header><h2 className="grow">Side by side</h2><button className="bare dense" onClick={() => setPin([])}>Clear</button></header><div className="in scroll"><table><thead><tr><th />{pin.map(x => <th key={x.part.id} scope="col"><strong>{x.part.name}</strong></th>)}</tr></thead><tbody><tr><th scope="row">Description</th>{pin.map(x => <td key={x.part.id}>{x.part.description}</td>)}</tr><tr><th scope="row">Pins</th>{pin.map(x => <td key={x.part.id} className="num">{x.part.pins.length}</td>)}</tr><tr><th scope="row">Footprint</th>{pin.map(x => <td key={x.part.id} className="mono">{x.part.footprint.split(':')[1] ?? 'None'}</td>)}</tr>{keys.map(k => <tr key={k}><th scope="row">{SPEC[k] ?? k}</th>{pin.map(x => { const v = (x.part.specs as Record<string, { min?: number; typ?: number; max?: number; unit: string }>)?.[k]; return <td key={x.part.id} className="num">{v ? `${[v.min, v.typ, v.max].filter(z => z !== undefined).join(' / ')} ${v.unit}` : <span className="muted">Not on file</span>}</td> })}</tr>)}</tbody></table></div></section>}
      <div className={`browse ${d ? 'open' : ''}`}>
        <div className="partgrid">{r?.hits.map(h => <button key={h.id} aria-current={d?.id === h.id || undefined} onClick={() => show(h.id)}><span className="chip"><Pic pocket={pic(h.id)} id={h.id} w={120} h={64} /></span><span className="what"><strong className="ellipsis">{h.name}</strong><span className="small muted clamp">{h.description}</span><span className="small muted num">{h.pins} pins</span></span></button>)}{r && !r.hits.length && <p className="empty">{r.error ?? 'Nothing matches. Try fewer words.'}</p>}</div>
        {open && d && <article className="panel datasheet"><header><h2 className="grow ellipsis">{d.name}</h2><button className="dense" aria-pressed={comparing(d.id)} onClick={() => compare(open)}>Compare</button><button className="tool" aria-label="Close" onClick={() => setOpen(undefined)}><Icon n="close" /></button></header>
          <div className="in stack"><p>{d.description}</p><p className="source">{CONF[d.provenance.confidence]}, {d.provenance.source}. {/^http/.test(d.datasheet) && <a href={d.datasheet} target="_blank" rel="noreferrer">Datasheet</a>}</p>
            <div className="figures"><figure><Figure schematic prims={symbolPrims(d, { x: 0, y: 0, rot: 0 })} label={`Symbol of ${d.name}`} /><figcaption className="small muted">Symbol</figcaption></figure>{open.footprint && <figure><Figure prims={footprintPrims(open.footprint)} label={`Footprint ${open.footprint.id}`} /><figcaption className="small muted ellipsis" title={open.footprint.id}>{open.footprint.id.split(':')[1]}</figcaption></figure>}</div>
            {!open.footprint && <p className="small muted">The library sets no default footprint for this part.</p>}
            <h3>Ratings</h3><Ratings part={d} /><details><summary>Pinout, {d.pins.length} pins</summary><table><tbody>{d.pins.map(k => <tr key={k.num}><td className="mono">{k.num}</td><td className="mono">{k.name}</td><td className="muted">{k.type.replace('_', ' ')}</td></tr>)}</tbody></table></details></div></article>}
      </div>
    </main>
  )
}
