import { useEffect, useMemo, useRef, useState } from 'react'
import { schematicPrims, symbolPrims } from '../../../packages/core/src/scene.ts'
import { layoutSchematic, place, GRID } from '../../../packages/core/src/schematic.ts'
import { netOfPin, nextRef, uid, type Op } from '../../../packages/core/src/ops.ts'
import type { PartDef, Project, Footprint } from '../../../packages/core/src/types.ts'
import { api, attempt, edit, select, use, toast } from './api.ts'
import { Drawing, mark, paint, type At } from './draw.tsx'
import { PartPicker } from './parts.tsx'

const snap = (v: number) => Math.round(v / GRID) * GRID
type PinAt = { comp: string; num: string; name: string; x: number; y: number }
export function Circuit() {
  const live = use(s => s.project)!, preview = use(s => s.preview), sel = use(s => s.sel), op = use(s => s.op), role = use(s => s.role), p: Project = preview?.project ?? live, can = !preview && (role === 'owner' || role === 'editor')
  const [sheet, setSheet] = useState('main'), [tool, setTool] = useState<'move' | 'wire'>('move'), [adding, setAdding] = useState(false), [ghost, setGhost] = useState<{ part: PartDef; fp?: Footprint; x: number; y: number }>(), [n, bump] = useState(0), [naming, setNaming] = useState<PinAt>()
  const drag = useRef<{ id: string; dx: number; dy: number; x: number; y: number } | undefined>(undefined), wire = useRef<{ from: PinAt; x: number; y: number; to?: PinAt } | undefined>(undefined)
  const scene = useMemo(() => schematicPrims(p, sheet), [p, sheet])
  const pins = useMemo(() => Object.values(p.components).filter(c => c.sheet === sheet).flatMap(c => p.parts[c.part].pins.filter(q => !q.hidden).map((q): PinAt => ({ comp: c.id, num: q.num, name: `${c.ref}.${q.name === '~' ? q.num : q.name}`, ...place(c, q) }))), [p, sheet])
  const near = (a: At) => { let b: PinAt | undefined, d = Math.max(1.3, 9 / a.k); for (const q of pins) { const e = Math.hypot(q.x - a.x, q.y - a.y); if (e < d) { d = e; b = q } } return b }
  const hit = (a: At) => scene.hits.filter(h => a.x >= h.x1 && a.x <= h.x2 && a.y >= h.y1 && a.y <= h.y2).sort((x, y) => (x.x2 - x.x1) * (x.y2 - x.y1) - (y.x2 - y.x1) * (y.y2 - y.y1))[0]
  const wireAt = (a: At) => { const m = Math.max(0.8, 6 / a.k); for (const q of scene.prims) if (q.role === 'wire' && q.pts) for (let i = 2; i < q.pts.length; i += 2) { const [x1, y1, x2, y2] = [q.pts[i - 2], q.pts[i - 1], q.pts[i], q.pts[i + 1]]; if (a.x > Math.min(x1, x2) - m && a.x < Math.max(x1, x2) + m && a.y > Math.min(y1, y2) - m && a.y < Math.max(y1, y2) + m) return q.net } else if ((q.role === 'label' || q.role === 'rail' || q.role === 'ground') && q.net) { const x = q.x ?? q.pts![0], y = q.y ?? q.pts![1]; if (Math.abs(a.y - y) < 1.4 && Math.abs(a.x - x) < (q.s?.length ?? 1) * 0.9 + 0.5) return q.net } return undefined }
  const change = (f: (o: Op[]) => void) => { const o: Op[] = []; f(o); edit(o) }, c = sel.comp ? p.components[sel.comp] : undefined
  const turn = () => { if (c) change(o => o.push({ op: 'update_component', id: c.id, patch: { rot: ((c.rot + 90) % 360) as 0 } })) }, flip = () => { if (c) change(o => o.push({ op: 'update_component', id: c.id, patch: { mirror: !c.mirror } })) }, remove = () => { if (c) { edit([{ op: 'remove_component', id: c.id }]); select({}) } else if (sel.net && p.nets[sel.net]) { edit([{ op: 'disconnect', pins: p.nets[sel.net].pins }]); select({}) } }
  useEffect(() => { const k = (e: KeyboardEvent) => { const t = e.target as HTMLElement; if (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.closest('.cm-editor,dialog')) return; if (e.key === 'Escape') { setGhost(undefined); wire.current = undefined; setTool('move'); bump(v => v + 1) } if (!can || e.ctrlKey || e.metaKey || !t.closest('[data-view=circuit]')) return; if (e.key === 'r') turn(); if (e.key === 'x') flip(); if (e.key === 'Delete' || e.key === 'Backspace') remove(); if (e.key === 'w') setTool('wire'); if (e.key === 'a') { e.preventDefault(); setAdding(true) } }; addEventListener('keydown', k); return () => removeEventListener('keydown', k) })
  const join = (a: PinAt, b: PinAt) => { if (a.comp === b.comp && a.num === b.num) return; const A = netOfPin(p, a.comp, a.num), B = netOfPin(p, b.comp, b.num); if (A && B && A.id !== B.id) { const keep = A.volts !== undefined || !/^N\d/.test(A.name) ? A : B, drop = keep === A ? B : A; edit([{ op: 'connect', net: keep.name, pins: drop.pins }], `Joined ${drop.name} to ${keep.name}`) } else { let i = 1; while (Object.values(p.nets).some(x => x.name === `N${i}`)) i++; edit([{ op: 'connect', net: (A ?? B)?.name ?? `N${i}`, pins: [[a.comp, a.num], [b.comp, b.num]] }], `Connected ${a.name} to ${b.name}`) } }
  const put = async (part: string) => { setAdding(false); const r = await attempt(() => api<{ part: PartDef; footprint?: Footprint }>(`/projects/${p.id}/part`, 'POST', { part })); if (r) setGhost({ part: r.part, fp: r.footprint, x: 0, y: 0 }) }
  const label = `Schematic of ${p.name}: ${Object.keys(p.components).length} components and ${Object.keys(p.nets).length} nets`
  return <Drawing box={scene.box} label={label} deps={[scene, sel, tool, ghost, n, op, preview]} cursor={tool === 'wire' ? 'crosshair' : ghost ? 'copy' : 'grab'}
    onPaint={(g, cam, col) => {
      const d = drag.current; paint(g, d ? scene.prims.filter(q => q.id !== d.id) : scene.prims, cam.k, col, { schematic: true, sel: sel.comp, net: sel.net })
      if (d) { const x = p.components[d.id]; paint(g, symbolPrims(p.parts[x.part], { ...x, x: d.x, y: d.y }), cam.k, col, { schematic: true, sel: d.id }) }
      if (ghost) { g.globalAlpha = 0.7; paint(g, symbolPrims(ghost.part, { x: ghost.x, y: ghost.y, rot: 0, id: 'g' }), cam.k, col, { schematic: true, sel: 'g' }) }
      if (sel.comp && !d) { const h = scene.hits.find(x => x.id === sel.comp); if (h) mark(g, (h.x1 + h.x2) / 2, (h.y1 + h.y2) / 2, Math.hypot(h.x2 - h.x1, h.y2 - h.y1) / 2 + 1, cam.k, col) }
      if (tool === 'wire') { g.strokeStyle = col['gold-ink']; g.lineWidth = 1.5 / cam.k; for (const q of pins) { g.beginPath(); g.arc(q.x, q.y, 0.7, 0, 7); g.stroke() } const w = wire.current; if (w) { g.lineWidth = 2 / cam.k; g.beginPath(); g.moveTo(w.from.x, w.from.y); g.lineTo(w.to?.x ?? w.x, w.from.y); g.lineTo(w.to?.x ?? w.x, w.to?.y ?? w.y); g.stroke() } }
      if (op && cam.k > 3.2) { g.textBaseline = 'middle'; const seen = new Set<string>(); for (const q of pins) { const t = netOfPin(p, q.comp, q.num); if (!t || seen.has(t.id) || op[t.name] === undefined || /GND/.test(t.name)) continue; seen.add(t.id); const s = `${op[t.name].toFixed(2)} V`; g.font = "1.5px 'Commit Mono'"; const w = g.measureText(s).width + 0.8; g.fillStyle = col.gold; g.fillRect(q.x + 0.4, q.y - 2.4, w, 2); g.fillStyle = col['on-gold']; g.textAlign = 'left'; g.fillText(s, q.x + 0.8, q.y - 1.35) } }
    }}
    down={a => { if (ghost) return true; if (tool === 'wire') { const q = near(a); if (q) { if (wire.current) { join(wire.current.from, q); wire.current = undefined } else wire.current = { from: q, x: a.x, y: a.y }; bump(v => v + 1) } return !!q } const h = hit(a); if (!h) return; const x = p.components[h.id]; select({ comp: h.id }); if (can) drag.current = { id: h.id, dx: a.x - x.x, dy: a.y - x.y, x: x.x, y: x.y }; return true }}
    move={a => { if (ghost) return setGhost({ ...ghost, x: snap(a.x), y: snap(a.y) }); if (wire.current) { wire.current = { ...wire.current, x: a.x, y: a.y, to: near(a) }; bump(v => v + 1) } if (drag.current) { drag.current = { ...drag.current, x: snap(a.x - drag.current.dx), y: snap(a.y - drag.current.dy) }; bump(v => v + 1) } }}
    up={(a, moved) => {
      if (ghost && !moved) { const id = uid('c'); edit([{ op: 'add_component', part: ghost.part, footprint: ghost.fp, component: { id, ref: nextRef(p, ghost.part.prefix), part: ghost.part.id, value: /^Device:/.test(ghost.part.id) ? ghost.part.prefix : ghost.part.name, footprint: ghost.fp?.id ?? '', x: snap(a.x), y: snap(a.y), rot: 0, sheet } }]); select({ comp: id }); if (!a.shift) setGhost(undefined); return }
      if (wire.current && moved) { const q = near(a); if (q && (q.comp !== wire.current.from.comp || q.num !== wire.current.from.num)) { join(wire.current.from, q); wire.current = undefined } bump(v => v + 1); return }
      const d = drag.current; drag.current = undefined; if (d) { const x = p.components[d.id]; if (moved && (x.x !== d.x || x.y !== d.y)) edit([{ op: 'update_component', id: d.id, patch: { x: d.x, y: d.y } }], `Moved ${x.ref}`); else bump(v => v + 1); return } if (!moved && tool === 'move' && !hit(a)) { const t = wireAt(a); select(t ? { net: t } : {}) }
    }}
    dbl={a => { const q = near(a); if (q && can) setNaming(q) }}>
    <div className="tools">
      {can && <><button onClick={() => setAdding(true)}>Add part</button><button aria-pressed={tool === 'wire'} onClick={() => { setTool(tool === 'wire' ? 'move' : 'wire'); wire.current = undefined }}>Wire</button><button onClick={() => edit(layoutSchematic(p), 'Tidied the schematic')}>Tidy</button></>}
      {can && c && <><button onClick={turn}>Rotate</button><button onClick={flip}>Mirror</button><button className="danger" onClick={remove}>Delete</button></>}
      {(p.sheets.length > 1 || can) && <select aria-label="Sheet" value={sheet} onChange={e => { if (e.target.value === '+') { const name = prompt('Name of the new sheet'); if (name) { const id = uid('s'); edit([{ op: 'add_sheet', id, name }]); setSheet(id) } } else setSheet(e.target.value) }}>{p.sheets.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}{can && <option value="+">New sheet</option>}</select>}
    </div>
    {(ghost || tool === 'wire') && <p className="hint">{ghost ? `Click to place ${ghost.part.name}. Hold Shift to place more. Esc cancels.` : wire.current ? `From ${wire.current.from.name}. Click the pin to join.` : 'Click a pin, then the pin to join it to. Double-click a pin to name its net.'}</p>}
    {adding && <PartPicker onPick={put} onClose={() => setAdding(false)} />}
    {naming && <NameNet pin={naming} p={p} close={() => setNaming(undefined)} />}
    {!Object.keys(p.components).length && <p className="hint">This sheet is empty. Add a part, or describe the board in the Ask panel.</p>}
  </Drawing>
}
function NameNet({ pin, p, close }: { pin: PinAt; p: Project; close: () => void }) {
  const cur = netOfPin(p, pin.comp, pin.num), [v, setV] = useState(cur?.name ?? ''), ref = useRef<HTMLDialogElement>(null); useEffect(() => ref.current?.showModal(), [])
  return <dialog ref={ref} onClose={close}><form className="stack" onSubmit={e => { e.preventDefault(); const name = v.trim(); if (!name) return toast('Type a net name', true); edit([{ op: 'connect', net: name, pins: [[pin.comp, pin.num]] }]); close() }}><h2>Net on {pin.name}</h2><label className="field"><span>Net name</span><input autoFocus value={v} onChange={e => setV(e.target.value)} list="nets" /></label><datalist id="nets">{Object.values(p.nets).map(n => <option key={n.id} value={n.name} />)}</datalist><div className="row"><button className="primary">Connect</button>{cur && <button type="button" onClick={() => { edit([{ op: 'disconnect', pins: [[pin.comp, pin.num]] }]); close() }}>Disconnect</button>}<button type="button" className="bare" onClick={close}>Cancel</button></div></form></dialog>
}
