import { useEffect, useMemo, useState } from 'react'
import { partScene, type Scene } from '../../../packages/core/src/scene.ts'
import type { Footprint } from '../../../packages/core/src/types.ts'
import { api, canEdit, edit, goTo, picked, select, set, startPlacing, use, type DockTab } from './api.ts'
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
/** A picture of a part: the part itself, or its symbol when no footprint has been chosen for it yet. */
export function Pic({ fp, pocket, id, w, h }: { fp?: Footprint; pocket?: Pocket; id: string; w: number; h: number }) { let s = pocket?.scene; if (fp) { s = drawn.get(fp); if (!s) drawn.set(fp, s = partScene(fp)) } return s ? <Lying scene={s} w={w} h={h} id={id} /> : pocket?.symbol ? <Lying scene={pocket.symbol} w={w} h={h * 0.9} symbol /> : null }

const TABS: [DockTab, string][] = [['library', 'Library'], ['outline', 'Outline']]
/** The left panel: where parts come from, and what the design is made of. */
export function Dock({ tab, mode }: { tab: DockTab; mode?: 'circuit' | 'board' }) {
  const shown = mode ? tab : 'outline'
  return (
    <aside className="dock" aria-label="Navigator">
      <div className="panelbar" role="tablist" aria-label="Navigator">
        {TABS.filter(t => mode || t[0] === 'outline').map(([k, n]) => <button key={k} role="tab" aria-selected={shown === k} onClick={() => set({ dock: k })}>{k === 'library' && mode === 'board' ? 'Placement' : n}</button>)}
      </div>
      {shown === 'outline' ? <Outline /> : mode === 'circuit' ? <Library /> : <Placement />}
    </aside>
  )
}

/** The part library. Click a part and it follows the pointer onto the schematic, or drag it there. */
function Library() {
  const p = use(s => s.project)!, can = use(canEdit), placing = use(s => s.placing), [q, setQ] = useState(''), found = useParts(q)
  const used = useMemo(() => [...new Set(Object.values(p.components).filter(c => !/^(Device:[RCL]|power:|Simulation)/.test(c.part)).map(c => c.part))].filter(i => !QUICK.some(k => k[0] === i)), [p])
  const groups: [string, [string, string][]][] = q ? [['Matches', (found?.hits ?? []).map(h => [h.id, h.name])]] : [['Common', QUICK.map(([i, n]) => [i, n])], ['In this design', used.map(i => [i, p.parts[i]?.name ?? i])]]
  const pic = usePockets(groups.flatMap(g => g[1].map(x => x[0])).slice(0, 60)), own = (id: string) => p.footprints[Object.values(p.components).find(c => c.part === id)?.footprint ?? '']
  return <>
    <div className="dockhead"><label className="search"><Icon n="search" size={14} /><input type="search" aria-label="Search the part library" placeholder="Search the library" value={q} onChange={e => setQ(e.target.value)} /></label></div>
    <div className="dockbody">
      {groups.map(([name, items]) => items.length > 0 && <section key={name}><h3 className="sectionhead">{name}</h3><div className="tiles">
        {items.map(([id, n]) => <button key={id} className="parttile" disabled={!can} aria-current={placing?.part.id === id || undefined} title={n} onClick={() => void startPlacing(id)} onPointerLeave={e => { if (e.buttons === 1 && can && placing?.part.id !== id) void startPlacing(id) }}><span className="chip"><Pic fp={own(id)} pocket={pic(id)} id={id} w={76} h={36} /></span><span className="ellipsis">{n}</span></button>)}
      </div></section>)}
      {q && found?.q === q && !found.hits.length && <p className="empty small">{found.error ?? `No part matches "${q}".`}</p>}
    </div>
    <p className="dockfoot small muted" role="status">{placing ? `Placing ${placing.part.name}. Esc cancels.` : 'Click or drag a part onto the schematic.'}</p>
  </>
}

/** This board's own parts, the ones still to be placed first. */
function Placement() {
  const p = use(s => s.project)!, sel = use(s => s.sel), can = use(canEdit), [q, setQ] = useState(''), chosen = new Set(picked(sel))
  const all = useMemo(() => Object.values(p.components).filter(c => c.footprint && !c.dnp).sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true })), [p])
  const own = all.filter(c => !q || `${c.ref} ${c.value} ${c.block ?? ''}`.toLowerCase().includes(q.toLowerCase())), loose = own.filter(c => !c.board), set1 = own.filter(c => c.board), waiting = all.filter(c => !c.board).length, pic = usePockets(own.map(c => c.part).slice(0, 60))
  const drop = (id: string) => { const o = p.board.outline, c = p.components[id]; edit([{ op: 'place', placements: [{ id, x: Math.round(o.x + o.w / 2), y: Math.round(o.y + o.h / 2), rot: 0, side: 'F' }] }], `Placed ${c.ref}`); select({ comp: id }) }
  const row = (c: (typeof own)[number]) => <button key={c.id} className="partrow" aria-current={chosen.has(c.id) || undefined} disabled={!c.board && !can} title={c.board ? `Show ${c.ref}` : `Put ${c.ref} on the board`} onClick={() => { if (c.board) { select({ comp: c.id }); goTo(c.board) } else drop(c.id) }}><span className="chip"><Pic fp={p.footprints[c.footprint]} pocket={pic(c.part)} id={c.part} w={30} h={20} /></span><b className="mono">{c.ref}</b><span className="ellipsis muted">{c.value}</span>{!c.board && <Icon n="add" size={14} />}</button>
  return <>
    <div className="dockhead"><label className="search"><Icon n="search" size={14} /><input type="search" aria-label="Find a part on this board" placeholder="Find a part" value={q} onChange={e => setQ(e.target.value)} /></label></div>
    <div className="dockbody">
      {loose.length > 0 && <section><h3 className="sectionhead">To place</h3>{loose.map(row)}</section>}
      {set1.length > 0 && <section><h3 className="sectionhead">On the board</h3>{set1.map(row)}</section>}
      {!own.length && <p className="empty small">{q ? 'No part matches.' : 'Add parts to the schematic first.'}</p>}
    </div>
    {all.length > 0 && <p className="dockfoot small muted" role="status">{waiting ? `${waiting} not on the board yet` : `${all.length} parts, all placed`}</p>}
  </>
}

/** Every part, by the block it belongs to, or every net. */
function Outline() {
  const live = use(s => s.project)!, pv = use(s => s.preview), sel = use(s => s.sel), view = use(s => s.view), p = pv?.project ?? live, [q, setQ] = useState(''), [mode, setMode] = useState<'parts' | 'nets'>('parts')
  const on = new Set(picked(sel)), has = (t: string) => t.toLowerCase().includes(q.toLowerCase()), parts = Object.values(p.components).filter(c => has(`${c.ref} ${c.value} ${c.block ?? ''}`)).sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true })), blocks = new Map<string, typeof parts>()
  for (const c of parts) { const b = c.block ?? 'Other parts'; blocks.set(b, [...(blocks.get(b) ?? []), c]) }
  const nets = Object.values(p.nets).filter(n => has(n.name)).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
  const choose = (c: (typeof parts)[number], more: boolean) => {
    if (more) { const n = on.has(c.id) ? [...on].filter(i => i !== c.id) : [...on, c.id]; return select({ comp: n[n.length - 1], all: n.length > 1 ? n : undefined }) }
    select({ comp: c.id }); if (view === 'board' && c.board) goTo(c.board); if (view === 'circuit') goTo(c, 'circuit')
  }
  return <>
    <div className="dockhead"><label className="search"><Icon n="search" size={14} /><input type="search" aria-label="Filter the outline" placeholder="Filter" value={q} onChange={e => setQ(e.target.value)} /></label>
      <div className="segments" role="group" aria-label="What to list">{(['parts', 'nets'] as const).map(m => <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{m === 'parts' ? 'Parts' : 'Nets'}</button>)}</div></div>
    <div className="dockbody">
      {mode === 'parts' ? [...blocks].map(([b, l]) => <section key={b}><button className="sectionhead" title={`Select ${b}`} onClick={() => select({ comp: l[0].id, all: l.length > 1 ? l.map(c => c.id) : undefined })}><span className="grow ellipsis">{b}</span><span className="num">{l.length}</span></button>
        {l.map(c => <button key={c.id} className="treerow" aria-current={on.has(c.id) || undefined} onClick={e => choose(c, e.shiftKey)}><b className="mono">{c.ref}</b><span className="ellipsis muted">{c.value}</span><span className="small faint">{c.dnp ? 'left off' : c.board?.locked ? 'locked' : c.board?.side === 'B' ? 'back' : ''}</span></button>)}</section>)
        : <section>{nets.map(n => <button key={n.id} className="treerow net" aria-current={sel.net === n.id || undefined} onClick={() => select({ net: n.id })}><span className="mono ellipsis">{n.name}</span><span className="small faint">{n.volts !== undefined ? `${n.volts} V` : ''}</span><span className="num faint">{n.pins.length}</span></button>)}</section>}
      {!(mode === 'parts' ? parts : nets).length && <p className="empty small">{q ? 'Nothing matches.' : mode === 'parts' ? 'No parts yet.' : 'No nets yet.'}</p>}
    </div>
  </>
}
