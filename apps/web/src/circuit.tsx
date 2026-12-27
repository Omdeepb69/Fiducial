import { useEffect, useMemo, useRef, useState } from 'react'
import { schematicPrims, symbolPrims } from '../../../packages/core/src/scene.ts'
import { layoutSchematic, place, GRID } from '../../../packages/core/src/schematic.ts'
import { applyOps, netOfPin, nextRef, uid, type Op } from '../../../packages/core/src/ops.ts'
import { isGround } from '../../../packages/core/src/erc.ts'
import type { Component, Project } from '../../../packages/core/src/types.ts'
import { canEdit, edit, goTo, pick, picked, select, set, toast, use } from './api.ts'
import { active, bracket, Drawing, paintCircuit, palette, typing, type Area, type At } from './draw.tsx'
import { Icon, Tool } from './icons.tsx'
import { Menu, type Item } from './menu.tsx'
import { PartPicker } from './parts.tsx'
import { Ask, Dialog } from './ui.tsx'

const snap = (v: number) => Math.round(v / GRID) * GRID
type PinAt = { comp: string; num: string; name: string; x: number; y: number }
let clipboard: string[] = []

/** Copies parts with the wiring between them. Supplies stay joined to the same rails; other nets inside the group become new ones. */
export function duplicate(p: Project, ids: string[]): { ops: Op[]; ids: string[] } {
  const src = ids.map(i => p.components[i]).filter(Boolean), twin = new Map<string, string>(), ops: Op[] = []; let q = p; if (!src.length) return { ops, ids: [] }
  const dy = snap(Math.max(...src.map(c => c.y)) - Math.min(...src.map(c => c.y)) + 15.24)
  for (const c of src) { const { board, ...rest } = c, id = uid('c'), o: Op = { op: 'add_component', component: { ...rest, id, y: c.y + dy, ref: nextRef(q, c.ref.replace(/\d+$/, '')) } as Component }; void board; twin.set(c.id, id); ops.push(o); q = applyOps(q, [o]) }
  let i = 1; for (const n of Object.values(p.nets)) { const pins = n.pins.filter(k => twin.has(k[0])).map((k): [string, string] => [twin.get(k[0])!, k[1]]), shared = isGround(n) || n.volts !== undefined; if (!pins.length || (!shared && pins.length < 2)) continue; while (Object.values(q.nets).some(x => x.name === `N${i}`)) i++; const o: Op = { op: 'connect', net: shared ? n.name : `N${i}`, pins }; ops.push(o); q = applyOps(q, [o]) }
  return { ops, ids: [...twin.values()] }
}
export function Circuit() {
  const live = use(s => s.project)!, preview = use(s => s.preview), sel = use(s => s.sel), op = use(s => s.op), can = use(canEdit), placing = use(s => s.placing), p: Project = preview?.project ?? live, ids = picked(sel), chosen = useMemo(() => new Set(ids), [sel])
  const [sheet, setSheet] = useState('main'), [tool, setTool] = useState<'move' | 'wire'>('move'), [adding, setAdding] = useState(false), [n, bump] = useState(0), [naming, setNaming] = useState<PinAt>(), [menu, setMenu] = useState<{ x: number; y: number; items: Item[] }>(), [asking, setAsking] = useState(false)
  const drag = useRef<{ ids: string[]; x: number; y: number; dx: number; dy: number } | undefined>(undefined), wire = useRef<{ from: PinAt; x: number; y: number; to?: PinAt } | undefined>(undefined), ghost = useRef({ x: 0, y: 0, on: false }), again = () => bump(v => v + 1)
  const scene = useMemo(() => schematicPrims(p, sheet), [p, sheet]), frames = useMemo(() => scene.prims.filter(q => q.role === 'frame').map((q): Area => ({ x1: q.pts![0], y1: q.pts![1], x2: q.pts![4], y2: q.pts![5] })), [scene])
  const pins = useMemo(() => Object.values(p.components).filter(c => c.sheet === sheet).flatMap(c => p.parts[c.part].pins.filter(q => !q.hidden).map((q): PinAt => ({ comp: c.id, num: q.num, name: `${c.ref}.${q.name === '~' ? q.num : q.name}`, ...place(c, q) }))), [p, sheet])
  useEffect(() => { ghost.current.on = false; if (placing) { setTool('move'); active.view = 'circuit' } }, [placing])
  useEffect(() => { const c = sel.comp && p.components[sel.comp]; if (c && c.sheet !== sheet) setSheet(c.sheet) }, [sel.comp])
  const near = (a: At) => { let b: PinAt | undefined, d = Math.max(1.3, 9 / a.k); for (const q of pins) { const e = Math.hypot(q.x - a.x, q.y - a.y); if (e < d) { d = e; b = q } } return b }
  const area = (h: Area) => (h.x2 - h.x1) * (h.y2 - h.y1), within = (a: { x: number; y: number }, h: Area) => a.x >= h.x1 && a.x <= h.x2 && a.y >= h.y1 && a.y <= h.y2, hit = (a: At) => scene.hits.filter(h => within(a, h)).sort((x, y) => area(x) - area(y))[0]
  const wireAt = (a: At) => { const m = Math.max(0.8, 6 / a.k); for (const q of scene.prims) if (q.role === 'wire' && q.pts) for (let i = 2; i < q.pts.length; i += 2) { const [x1, y1, x2, y2] = [q.pts[i - 2], q.pts[i - 1], q.pts[i], q.pts[i + 1]]; if (a.x > Math.min(x1, x2) - m && a.x < Math.max(x1, x2) + m && a.y > Math.min(y1, y2) - m && a.y < Math.max(y1, y2) + m) return q.net } else if ((q.role === 'label' || q.role === 'rail' || q.role === 'ground') && q.net) { const x = q.x ?? q.pts![0], y = q.y ?? q.pts![1]; if (Math.abs(a.y - y) < 1.4 && Math.abs(a.x - x) < (q.s?.length ?? 1) * 0.9 + 0.5) return q.net } return undefined }
  const boxOf = (list: string[]): Area | undefined => { const h = scene.hits.filter(x => list.includes(x.id)); return h.length ? { x1: Math.min(...h.map(x => x.x1)), y1: Math.min(...h.map(x => x.y1)), x2: Math.max(...h.map(x => x.x2)), y2: Math.max(...h.map(x => x.y2)) } : undefined }
  const names = (l: string[]) => l.length > 3 ? `${l.length} parts` : l.map(i => p.components[i]?.ref).join(', ')
  /** A group turns about its own middle, so the parts keep their arrangement. */
  const turn = (l = ids) => { if (!l.length) return; const cs = l.map(i => p.components[i]), cx = snap(cs.reduce((s, c) => s + c.x, 0) / cs.length), cy = snap(cs.reduce((s, c) => s + c.y, 0) / cs.length); edit(cs.map(c => ({ op: 'update_component', id: c.id, patch: { rot: ((c.rot + 90) % 360) as 0, ...(l.length > 1 ? { x: cx + (c.y - cy), y: cy - (c.x - cx) } : {}) } })), `Turned ${names(l)}`) }
  const flip = (l = ids) => { if (!l.length) return; const cs = l.map(i => p.components[i]), cx = snap(cs.reduce((s, c) => s + c.x, 0) / cs.length); edit(cs.map(c => ({ op: 'update_component', id: c.id, patch: { mirror: !c.mirror, ...(l.length > 1 ? { x: 2 * cx - c.x } : {}) } })), `Mirrored ${names(l)}`) }
  const remove = () => { if (ids.length) { edit(ids.map(id => ({ op: 'remove_component', id })), `Removed ${names(ids)}`); select({}) } else if (sel.net && p.nets[sel.net]) { edit([{ op: 'disconnect', pins: p.nets[sel.net].pins }], `Removed the net ${p.nets[sel.net].name}`); select({}) } }
  const copy = (l: string[]) => { const d = duplicate(p, l); if (!d.ops.length) return; edit(d.ops, `Copied ${names(l)}`); select(pick(d.ids)) }
  const wiring = () => { set({ placing: undefined }); wire.current = undefined; setTool(tool === 'wire' ? 'move' : 'wire') }
  useEffect(() => { const k = (e: KeyboardEvent) => {
    if (typing(e) || active.view !== 'circuit') return; const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase()
    if (e.key === 'Escape') { if (placing) set({ placing: undefined }); else if (wire.current) wire.current = undefined; else if (tool === 'wire') setTool('move'); else select({}); again(); return }
    if (mod && key === 'a') { e.preventDefault(); select(pick(scene.hits.map(h => h.id))); return } if (mod && key === 'c' && ids.length && !getSelection()?.toString()) { clipboard = ids; toast(`Copied ${names(ids)}`); return } if (!can) return
    if (mod && key === 'v') { copy(clipboard.filter(i => p.components[i])); return } if (mod && key === 'd') { e.preventDefault(); copy(ids); return } if (mod || e.altKey) return
    if (key === 'r') turn(); if (key === 'x') flip(); if (e.key === 'Delete' || e.key === 'Backspace') remove(); if (key === 'w') wiring(); if (key === 'a') { e.preventDefault(); setAdding(true) } if (key === 't') edit(layoutSchematic(p), 'Tidied the circuit')
    if (e.key.startsWith('Arrow') && ids.length) { e.preventDefault(); const s = e.shiftKey ? GRID * 10 : GRID, dx = e.key === 'ArrowRight' ? s : e.key === 'ArrowLeft' ? -s : 0, dy = e.key === 'ArrowDown' ? s : e.key === 'ArrowUp' ? -s : 0; edit(ids.map(id => ({ op: 'update_component', id, patch: { x: p.components[id].x + dx, y: p.components[id].y + dy } })), `Moved ${names(ids)}`) }
  }; addEventListener('keydown', k, true); return () => removeEventListener('keydown', k, true) })
  const join = (a: PinAt, b: PinAt) => { if (a.comp === b.comp && a.num === b.num) return; const A = netOfPin(p, a.comp, a.num), B = netOfPin(p, b.comp, b.num); if (A && B && A.id !== B.id) { const keep = A.volts !== undefined || !/^N\d/.test(A.name) ? A : B, drop = keep === A ? B : A; edit([{ op: 'connect', net: keep.name, pins: drop.pins }], `Joined ${drop.name} to ${keep.name}`) } else { let i = 1; while (Object.values(p.nets).some(x => x.name === `N${i}`)) i++; edit([{ op: 'connect', net: (A ?? B)?.name ?? `N${i}`, pins: [[a.comp, a.num], [b.comp, b.num]] }], `Connected ${a.name} to ${b.name}`) } }
  const put = (x: number, y: number, more: boolean) => { const g = placing!, id = uid('c'); edit([{ op: 'add_component', part: g.part, footprint: g.fp, component: { id, ref: nextRef(p, g.part.prefix), part: g.part.id, value: /^Device:/.test(g.part.id) ? g.part.prefix : g.part.name, footprint: g.fp?.id ?? '', x: snap(x), y: snap(y), rot: 0, sheet } }], `Added ${g.part.name}`); select({ comp: id }); if (!more) set({ placing: undefined }) }
  const open = (a: At) => {
    const h = hit(a), q = near(a), t = wireAt(a), l = h ? chosen.has(h.id) ? ids : [h.id] : []; if (h && !chosen.has(h.id)) select({ comp: h.id }); else if (!h && t) select({ net: t })
    const one = l.length === 1 ? p.components[l[0]] : undefined, items: Item[] = []; if (h || t) items.push({ name: `Ask the agent about ${h ? names(l) : p.nets[t!]?.name}`, agent: true, act: () => set({ about: Date.now() }) }, '-')
    if (l.length) { if (can) items.push({ name: 'Turn', keys: 'R', act: () => turn(l) }, { name: 'Mirror', keys: 'X', act: () => flip(l) }, { name: 'Duplicate', keys: 'Ctrl D', act: () => copy(l) }); if (one?.board) items.push({ name: 'Find it on the board', act: () => goTo(one.board!) }); if (can) items.push('-', { name: l.length > 1 ? `Delete ${l.length} parts` : 'Delete', keys: 'Del', danger: true, act: remove }) }
    else if (t) { if (can) items.push({ name: 'Remove this net', danger: true, act: remove }) } else if (can) items.push({ name: 'Add a part', keys: 'A', act: () => setAdding(true) }, { name: 'Draw a wire', keys: 'W', act: wiring }, { name: 'Tidy the circuit', keys: 'T', act: () => edit(layoutSchematic(p), 'Tidied the circuit') }, { name: 'New sheet', act: () => setAsking(true) }, '-'); if (!h && !t) items.push({ name: 'Select everything', keys: 'Ctrl A', act: () => select(pick(scene.hits.map(x => x.id))) })
    if (q && can && !t) items.unshift({ name: `Name the net on ${q.name}`, act: () => setNaming(q) }); setMenu({ x: a.cx, y: a.cy, items })
  }
  return <Drawing view="circuit" box={scene.box} label={`Circuit of ${p.name}: ${Object.keys(p.components).length} parts and ${Object.keys(p.nets).length} nets`} deps={[scene, sel, tool, placing, n, op, preview]} cursor={tool === 'wire' ? 'crosshair' : placing ? 'copy' : 'default'}
    onPaint={(g, cam) => {
      const d = drag.current, moving = new Set(d?.ids), col = palette(), look = { sel: chosen, net: sel.net, dim: true, coarse: cam.k < 3.4 }; paintCircuit(g, d ? scene.prims.filter(q => !q.id || !moving.has(q.id)) : scene.prims, cam.k, col, look)
      if (d) for (const id of d.ids) { const x = p.components[id]; paintCircuit(g, symbolPrims(p.parts[x.part], { ...x, x: x.x + d.dx, y: x.y + d.dy }), cam.k, col, { sel: moving }) }
      if (placing && ghost.current.on) paintCircuit(g, symbolPrims(placing.part, { x: snap(ghost.current.x), y: snap(ghost.current.y), rot: 0, id: 'g' }), cam.k, col, { sel: new Set(['g']), ghost: true })
      if (!d) { const b = boxOf(ids); if (b) bracket(g, b, cam.k, col['accent-ink']) }
      if (tool === 'wire') { g.strokeStyle = col['accent-ink']; g.lineWidth = 1.6 / cam.k; for (const q of pins) { g.beginPath(); g.arc(q.x, q.y, 0.7, 0, 7); g.stroke() } const w = wire.current; if (w) { g.lineWidth = 2.2 / cam.k; g.beginPath(); g.moveTo(w.from.x, w.from.y); g.lineTo(w.to?.x ?? w.x, w.from.y); g.lineTo(w.to?.x ?? w.x, w.to?.y ?? w.y); g.stroke() } }
      if (op && cam.k > 3.2) { g.textBaseline = 'middle'; const seen = new Set<string>(); for (const q of pins) { const t = netOfPin(p, q.comp, q.num); if (!t || seen.has(t.id) || op[t.name] === undefined || /GND/.test(t.name)) continue; seen.add(t.id); const s = `${op[t.name].toFixed(2)} V`; g.font = "1.35px 'JetBrains Mono Variable'"; const w = g.measureText(s).width + 0.8; g.fillStyle = col.text; g.fillRect(q.x + 0.4, q.y - 2.4, w, 2); g.fillStyle = col.surface; g.textAlign = 'left'; g.fillText(s, q.x + 0.8, q.y - 1.35) } }
    }}
    down={a => { if (placing) return true; if (tool === 'wire') { const q = near(a); if (q) { if (wire.current) { join(wire.current.from, q); wire.current = undefined } else wire.current = { from: q, x: a.x, y: a.y }; again() } return !!q } const h = hit(a); if (!h) return; let l = chosen.has(h.id) ? ids : [h.id]; if (a.shift) l = chosen.has(h.id) ? ids.filter(i => i !== h.id) : [...ids, h.id]; if (a.shift || !chosen.has(h.id)) select(pick(l)); if (can && l.includes(h.id)) drag.current = { ids: l, x: a.x, y: a.y, dx: 0, dy: 0 }; return true }}
    move={a => { if (placing) { ghost.current = { x: a.x, y: a.y, on: true }; again(); return } if (wire.current) { wire.current = { ...wire.current, x: a.x, y: a.y, to: near(a) }; again() } const d = drag.current; if (d) { const dx = snap(a.x - d.x), dy = snap(a.y - d.y); if (dx !== d.dx || dy !== d.dy) { drag.current = { ...d, dx, dy }; again() } } }}
    up={(a, moved) => {
      if (placing) { if (!moved) put(a.x, a.y, a.shift); return } if (wire.current && moved) { const q = near(a); if (q && (q.comp !== wire.current.from.comp || q.num !== wire.current.from.num)) { join(wire.current.from, q); wire.current = undefined } again(); return }
      const d = drag.current; drag.current = undefined; if (d) { if (moved && (d.dx || d.dy)) edit(d.ids.map(id => ({ op: 'update_component', id, patch: { x: p.components[id].x + d.dx, y: p.components[id].y + d.dy } })), `Moved ${names(d.ids)}`); else { const h = hit(a); if (h && !a.shift && ids.length > 1) select({ comp: h.id }) } again(); return } if (!moved && tool === 'move' && !hit(a)) { const t = wireAt(a); select(t ? { net: t } : {}) }
    }}
    marquee={(r, add) => { const l = scene.hits.filter(h => h.x1 < r.x2 && h.x2 > r.x1 && h.y1 < r.y2 && h.y2 > r.y1).map(h => h.id); select(pick(add ? [...new Set([...ids, ...l])] : l)) }} menu={open}
    dbl={a => { const q = near(a); if (q && can && a.k > 4) return setNaming(q); if (hit(a) && a.k > 3.4) return set({ side: 'inspect' }); return frames.filter(f => within(a, f)).sort((x, y) => area(x) - area(y))[0] }}>
    <div className="tools" role="toolbar" aria-label="Circuit tools" aria-orientation="vertical"><Tool icon="select" label="Select and move" keys="Esc" on={tool === 'move' && !placing} act={() => { setTool('move'); set({ placing: undefined }); wire.current = undefined }} />
      {can && <><Tool icon="wire" label="Draw wires" keys="W" on={tool === 'wire'} act={wiring} /><Tool icon="add" label="Add a part" keys="A" act={() => setAdding(true)} /><hr /><Tool icon="rotate" label="Turn" keys="R" disabled={!ids.length} act={() => turn()} /><Tool icon="mirror" label="Mirror" keys="X" disabled={!ids.length} act={() => flip()} /><Tool icon="copy" label="Duplicate" keys="Ctrl D" disabled={!ids.length} act={() => copy(ids)} /><Tool icon="trash" label="Delete" keys="Del" danger disabled={!ids.length && !sel.net} act={remove} /><hr /><Tool icon="tidy" label="Tidy the circuit" keys="T" act={() => edit(layoutSchematic(p), 'Tidied the circuit')} /></>}
      <Tool icon="fit" label="Show everything" keys="F" act={() => { active.view = 'circuit'; dispatchEvent(new CustomEvent('fiducial-zoom', { detail: 'fit' })) }} /></div>
    {p.sheets.length > 1 && <select aria-label="Sheet" className="sheetpick" value={sheet} onChange={e => setSheet(e.target.value)}>{p.sheets.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}
    {(placing || tool === 'wire') && <p className="hint">{placing ? `Click to place ${placing.part.name}. Hold Shift to place more. Esc cancels.` : wire.current ? `From ${wire.current.from.name}. Click the pin to join.` : 'Click a pin, then the pin to join it to. Double-click a pin to name its net.'}</p>}
    {adding && <PartPicker onClose={() => setAdding(false)} />}{naming && <NameNet pin={naming} p={p} close={() => setNaming(undefined)} />}{menu && <Menu {...menu} close={() => setMenu(undefined)} />}
    {asking && <Ask title="New sheet" label="Name" button="Add sheet" close={() => setAsking(false)} done={name => { const id = uid('s'); edit([{ op: 'add_sheet', id, name }], `Added the sheet ${name}`); setSheet(id) }} />}
    {!Object.keys(p.components).length && !placing && <div className="vacant"><Icon n="circuit" size={26} /><h2>An empty schematic</h2><p className="muted">Take a part from the library on the left, or describe the board in the command line below and let Fiducial draw it.</p>{can && <button className="primary" onClick={() => setAdding(true)}><Icon n="add" />Add a part</button>}</div>}
  </Drawing>
}
function NameNet({ pin, p, close }: { pin: PinAt; p: Project; close: () => void }) {
  const cur = netOfPin(p, pin.comp, pin.num), [v, setV] = useState(cur?.name ?? '')
  const join = () => { const name = v.trim(); if (!name) return toast('Type a net name', true); edit([{ op: 'connect', net: name, pins: [[pin.comp, pin.num]] }], `Joined ${pin.name} to ${name}`); close() }
  const leave = () => { edit([{ op: 'disconnect', pins: [[pin.comp, pin.num]] }], `Disconnected ${pin.name}`); close() }
  return (
    <Dialog title={`Net on ${pin.name}`} width={440} close={close} foot={<>{cur && <button style={{ marginRight: 'auto' }} onClick={leave}>Disconnect</button>}<button className="bare" onClick={close}>Cancel</button><button className="primary" form="name-net">Connect</button></>}>
      <form id="name-net" onSubmit={e => { e.preventDefault(); join() }}><label className="field"><span>Net name</span><input autoFocus className="mono" value={v} onChange={e => setV(e.target.value)} list="nets" /></label><datalist id="nets">{Object.values(p.nets).map(n => <option key={n.id} value={n.name} />)}</datalist></form>
    </Dialog>
  )
}
