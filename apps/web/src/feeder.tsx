import { useEffect, useMemo, useState } from 'react'
import { partScene, type Scene } from '../../../packages/core/src/scene.ts'
import type { Footprint } from '../../../packages/core/src/types.ts'
import { api, canEdit, edit, goTo, picked, select, startPlacing, use } from './api.ts'
import { Lying } from './draw.tsx'
import { Icon } from './icons.tsx'
import { QUICK, useParts } from './parts.tsx'

export interface Pocket { id: string; name: string; scene?: Scene; symbol?: Scene }
const cache = new Map<string, Pocket>()
/** Pictures of library parts, fetched once and kept. */
export function usePockets(ids: string[]): (id: string) => Pocket | undefined {
  const [, bump] = useState(0), key = ids.join()
  useEffect(() => { let on = true; const want = [...new Set(ids)].filter(i => !cache.has(i)); if (!want.length) return; void (async () => { for (let i = 0; i < want.length; i += 30) { const r = await api<Pocket[]>(`/tape?${want.slice(i, i + 30).map(x => 'id=' + encodeURIComponent(x)).join('&')}`).catch(() => []); for (const q of r) cache.set(q.id, q); if (on) bump(v => v + 1) } })(); return () => { on = false } }, [key])
  return id => cache.get(id)
}
const drawn = new WeakMap<Footprint, Scene>()
/** What lies in the pocket: the part itself, or its symbol when no footprint has been chosen for it yet. */
export function Pic({ fp, pocket, id, w, h }: { fp?: Footprint; pocket?: Pocket; id: string; w: number; h: number }) { let s = pocket?.scene; if (fp) { s = drawn.get(fp); if (!s) drawn.set(fp, s = partScene(fp)) } return s ? <Lying scene={s} w={w} h={h} id={id} /> : pocket?.symbol ? <Lying scene={pocket.symbol} w={w} h={h * 0.9} symbol /> : null }
/** Parts wait in their carrier tape: the library while drawing, this board's own parts while laying out. */
export function Feeder({ mode }: { mode: 'circuit' | 'board' }) {
  const p = use(s => s.project)!, sel = use(s => s.sel), can = use(canEdit), placing = use(s => s.placing), [q, setQ] = useState(''), [shut, setShut] = useState(sessionStorage.feeder === 'shut'), found = useParts(mode === 'circuit' ? q : ''), chosen = new Set(picked(sel))
  const used = useMemo(() => [...new Set(Object.values(p.components).filter(c => !/^(Device:[RCL]|power:|Simulation)/.test(c.part)).map(c => c.part))], [p]), lib: [string, string][] = q ? (found?.hits ?? []).map(h => [h.id, h.name]) : [...QUICK.map(([i, n]): [string, string] => [i, n]), ...used.filter(i => !QUICK.some(k => k[0] === i)).map((i): [string, string] => [i, p.parts[i]?.name ?? i])]
  const all = useMemo(() => Object.values(p.components).filter(c => c.footprint && !c.dnp).sort((a, b) => Number(!!a.board) - Number(!!b.board) || a.ref.localeCompare(b.ref, 'en', { numeric: true })), [p]), loose = all.filter(c => !c.board).length, own = all.filter(c => !q || `${c.ref} ${c.value} ${c.block ?? ''}`.toLowerCase().includes(q.toLowerCase())), pic = usePockets((mode === 'circuit' ? lib.map(x => x[0]) : own.map(c => c.part)).slice(0, 60)); useEffect(() => setQ(''), [mode])
  const hide = () => { sessionStorage.feeder = shut ? '' : 'shut'; setShut(!shut) }
  if (shut) return <div className="feeder" style={{ gridTemplateColumns: '1fr auto', padding: '4px 12px' }}><span className="small muted">Parts tape</span><button className="bare small" style={{ minHeight: 28 }} aria-expanded="false" onClick={hide}>Show the tape</button></div>
  const drop = (id: string) => { const o = p.board.outline, c = p.components[id]; edit([{ op: 'place', placements: [{ id, x: Math.round(o.x + o.w / 2), y: Math.round(o.y + o.h / 2), rot: 0, side: 'F' }] }], `Placed ${c.ref}`); select({ comp: id }) }
  return <section className="feeder" aria-label="Parts tape"><div className="find"><input aria-label={mode === 'circuit' ? 'Search the part library' : 'Find a part on this board'} placeholder={mode === 'circuit' ? 'Search the library' : 'Find a part'} value={q} onChange={e => setQ(e.target.value)} /><p>{mode === 'circuit' ? placing ? `Placing ${placing.part.name}` : 'Click or drag one onto the sheet' : loose ? `${loose} not on the board yet` : `${all.length} parts, all placed`}</p></div>
    <div className="tape" tabIndex={-1}>{mode === 'circuit' ? lib.map(([id, name]) => { const k = pic(id); return <button key={id} className="pocket" disabled={!can} aria-current={placing?.part.id === id || undefined} title={name} onClick={() => void startPlacing(id)} onPointerLeave={e => { if (e.buttons === 1 && can && placing?.part.id !== id) void startPlacing(id) }}><span className="hollow"><Pic fp={p.footprints[Object.values(p.components).find(c => c.part === id)?.footprint ?? '']} pocket={k} id={id} w={76} h={38} /></span><span className="label">{name}</span></button> }) : own.map(c => { const k = pic(c.part); return <button key={c.id} className={`pocket ${c.board ? 'gone' : ''}`} aria-current={chosen.has(c.id) || undefined} title={`${c.ref} ${c.value}`} onClick={() => { if (c.board) { select({ comp: c.id }); goTo(c.board) } else if (can) drop(c.id) }}><span className="hollow"><Pic fp={p.footprints[c.footprint]} pocket={k} id={c.part} w={76} h={38} /></span><span className="label"><b>{c.ref}</b> {c.value}</span></button> })}{(mode === 'circuit' ? q && found?.q === q && !lib.length : !own.length) && <p className="empty">{mode === 'circuit' ? found?.error ?? `No part matches "${q}".` : 'No parts here.'}</p>}<span className="holes" style={{ width: Math.max(0, (mode === 'circuit' ? lib.length : own.length) * 104) }} aria-hidden="true" /></div>
    <button className="bare" aria-label="Hide the tape" aria-expanded="true" onClick={hide}><Icon n="down" /></button></section>
}
