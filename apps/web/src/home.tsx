import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Brief } from '../../../packages/core/src/compose.ts'
import type { Scene } from '../../../packages/core/src/scene.ts'
import { api, attempt, download, toast, use, type ProjectCard, type Summary, type TestMode, type View } from './api.ts'
import { Lying, Still, typing } from './draw.tsx'
import { Icon } from './icons.tsx'
import { Menu, type Item } from './menu.tsx'
import { go, newProject, openFile } from './shell.tsx'
import { ago, Ask, Confirm, Dialog, plural } from './ui.tsx'

const summaries = new Map<string, Summary>()
/** Facts about each project, read from the design itself. Kept until the project has a newer revision. */
export function useSummaries(list: ProjectCard[]) {
  const [, bump] = useState(0), key = list.map(c => c.id + ':' + c.rev).join()
  useEffect(() => {
    let on = true
    const old = (c: ProjectCard) => { const s = summaries.get(c.id); return s?.rev !== c.rev || !s.checked }, fresh = list.filter(old)
    // Pictures first, for every project. Then the rules, which take longer.
    const read = async (query: string) => { const want = fresh.filter(old), next = async (): Promise<void> => {
      const c = want.shift(); if (!c || !on) return
      const s = await api<Summary>(`/projects/${c.id}/card${query}`).catch(() => undefined)
      if (s) { summaries.set(c.id, s); if (on) bump(n => n + 1) }
      return next()
    }; await Promise.all([next(), next(), next()]) }
    void read('?quick').then(() => read(''))
    return () => { on = false }
  }, [key])
  return (id: string) => summaries.get(id)
}

/** Where a project stands, in words. */
export function status(s?: Summary): [look: string, text: string] {
  if (!s) return ['hollow', 'Reading']
  if (s.stage === 'empty') return ['hollow', 'Empty']
  if (s.stage === 'schematic') return ['hollow info', 'Schematic']
  if (s.stage === 'placing') return ['info', `${plural(s.parts - s.placed, 'part')} to place`]
  if (!s.checked) return ['hollow', 'Checking']
  if (s.stage === 'routing') return ['warn', `${plural(s.total - s.routed, 'link')} to route`]
  if (s.stage === 'errors') return ['bad', plural(s.errors, 'error')]
  return ['good', 'Ready to order']
}
const mm = (n: number) => n.toFixed(1)

/** The project drawn as large as its frame allows: the finished board, or the schematic until there is one. */
export function Preview({ summary, name, measured }: { summary?: Summary; name: string; measured?: boolean }) {
  const box = useRef<HTMLDivElement>(null), [room, setRoom] = useState({ w: 0, h: 0 }), pic = summary?.picture, scene = pic?.scene
  useLayoutEffect(() => { const e = box.current!, o = new ResizeObserver(() => setRoom({ w: e.clientWidth, h: e.clientHeight })); o.observe(e); return () => o.disconnect() }, [])
  const edge = pic?.kind === 'board' ? measured ? 56 : 18 : 14, w = scene ? scene.box.x2 - scene.box.x1 : 1, h = scene ? scene.box.y2 - scene.box.y1 : 1, k = Math.min((room.w - 2 * edge) / w, (room.h - 2 * edge) / h, pic?.kind === 'board' ? 14 : 5)
  return (
    <div className={`preview ${pic?.kind ?? ''}`} ref={box}>
      {scene && k > 0 && <div className="drawn"><Still scene={scene} k={k} look={pic!.kind === 'circuit' ? 'circuit' : undefined} label={`${pic!.kind === 'board' ? 'Board' : 'Schematic'} of ${name}`} />
        {measured && summary?.size && summary.origin && <><span className="measure across num" style={{ left: (summary.origin.x - scene.box.x1) * k, width: summary.size.w * k }}><i>{mm(summary.size.w)}</i></span><span className="measure down num" style={{ top: (summary.origin.y - scene.box.y1) * k, height: summary.size.h * k }}><i>{mm(summary.size.h)}</i></span></>}</div>}
      {summary && !scene && <div className="nothing"><Icon n="circuit" size={22} /><span className="small">No parts yet</span></div>}
      {!summary && <span className="skeleton" style={{ width: '46%', height: '52%' }} />}
    </div>
  )
}

function useMore(c: ProjectCard, reload: () => void) {
  const [menu, setMenu] = useState<{ x: number; y: number }>(), [ask, setAsk] = useState<'rename' | 'delete'>(), own = c.role === 'owner', can = own || c.role === 'editor', open = (view: View) => () => go(`/p/${c.id}?view=${view}`)
  const items: Item[] = [
    { name: 'Open schematic', act: open('circuit') }, { name: 'Open PCB', act: open('board') }, { name: 'Open 3D view', act: open('body') }, { name: 'Open firmware', act: open('code') }, '-',
    { name: 'Rename', off: !can, act: () => setAsk('rename') }, { name: 'Duplicate', act: () => void attempt(async () => { await api(`/projects/${c.id}/fork`, 'POST', {}); toast(`Copied ${c.name}`); reload() }) }, { name: 'Export project file', act: () => download(`/projects/${c.id}/export/project`) }, '-',
    { name: 'Delete project', danger: true, off: !own, act: () => setAsk('delete') },
  ]
  return { show: (x: number, y: number) => setMenu({ x, y }), ui: <>
    {menu && <Menu {...menu} items={items} close={() => setMenu(undefined)} />}
    {ask === 'rename' && <Ask title="Rename project" label="Name" button="Rename" value={c.name} close={() => setAsk(undefined)} done={name => void attempt(async () => { await api(`/projects/${c.id}/ops`, 'POST', { ops: [{ op: 'set_meta', patch: { name } }], summary: `Renamed to ${name}` }); reload() })} />}
    {ask === 'delete' && <Confirm title={`Delete ${c.name}?`} text="This removes the design, its revisions and its comments from this computer. It cannot be undone. Export the project file first if you may need it again." button="Delete project" close={() => setAsk(undefined)} done={() => void attempt(async () => { await api(`/projects/${c.id}`, 'DELETE'); toast(`Deleted ${c.name}`); reload() })} />}
  </> }
}

export function Card({ c, s, lead, place, reload }: { c: ProjectCard; s?: Summary; lead: boolean; place?: React.CSSProperties; reload: () => void }) {
  const more = useMore(c, reload), [look, text] = status(s), chip = s?.chip || c.mcu
  const known = (k: string) => k === 'Parts' || !!s && (s.checked || !['Routed', 'Checks'].includes(k))
  const facts: [string, string][] = [['Size', s?.size ? `${mm(s.size.w)} × ${mm(s.size.h)} mm` : 'Not laid out'], ['Parts', String(c.parts)], ['Main chip', chip || 'None']]
  if (lead) facts.push(['Copper', s?.size ? `${s.layers} layers` : 'None yet'], ['Routed', s?.total ? `${s.routed} of ${s.total}` : 'None yet'], ['Checks', s ? s.errors || s.warnings ? [s.errors && plural(s.errors, 'error'), s.warnings && plural(s.warnings, 'warning')].filter(Boolean).join(', ') : 'No problems' : ''], ['Firmware', s?.files ? plural(s.files, 'file') : 'None yet'])
  return (
    <article className={`card ${lead ? 'lead' : ''}`} style={place} onContextMenu={e => { e.preventDefault(); more.show(e.clientX, e.clientY) }}>
      <Preview summary={s} name={c.name} measured={lead} />
      <div className="about">
        <header><h3><a href={`/p/${c.id}`} data-card onClick={go}>{c.name}</a></h3><button className="tool" aria-label={`Actions for ${c.name}`} aria-haspopup="menu" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); more.show(r.right - 210, r.bottom + 4) }}><Icon n="more" /></button></header>
        {lead && c.description && <p className="small muted describe">{c.description}</p>}
        <dl className="facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="num" title={known(k) ? v : undefined}>{known(k) ? v : <span className="skeleton line" />}</dd></div>)}</dl>
        {lead && <nav className="stages" aria-label={`Open ${c.name} in`}>{([['circuit', 'Schematic', 'circuit'], ['board', 'PCB', 'board'], ['body', '3D', 'cube'], ['code', 'Firmware', 'code'], ['test', 'Test', 'test'], ['make', 'Manufacture', 'order']] as const).map(([v, n, i]) => <a key={v} className="button dense" href={`/p/${c.id}?view=${v}`} onClick={go}><Icon n={i} size={14} />{n}</a>)}</nav>}
        <footer><span className="state"><i className={`dot ${look}`} />{text}</span>{c.openProposals > 0 && <span className="state"><i className="dot accent" />{c.openProposals} to review</span>}<time className="small muted" dateTime={c.updated} title={new Date(c.updated).toLocaleString()}>{ago(c.updated)}</time></footer>
      </div>
      {more.ui}
    </article>
  )
}

const GAP = 16, NARROWEST = 272
/** Fills whole rows at any width: the newest project takes the columns that would otherwise stay empty. */
export function ProjectGrid({ list, reload, all }: { list: ProjectCard[]; reload: () => void; all: boolean }) {
  const box = useRef<HTMLDivElement>(null), [fit, setFit] = useState(3), of = useSummaries(list), n = list.length
  useLayoutEffect(() => { const e = box.current!, o = new ResizeObserver(() => setFit(Math.max(1, Math.floor((e.clientWidth + GAP) / (NARROWEST + GAP))))); o.observe(e); return () => o.disconnect() }, [])
  // Two or three projects: the newest one large, the others stacked beside it. Four or more never end up in a single row.
  const few = !all && n > 1 && n < 4 && fit > 2, cols = few ? 2 : !all && n > 3 ? Math.min(fit, n - 1) : fit, wide = few || all ? 1 : cols - (n - 1) % cols, single = few || n === 1
  const move = (e: React.KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key], links = [...box.current!.querySelectorAll<HTMLElement>('[data-card]')], i = links.indexOf(document.activeElement as HTMLElement)
    if (step && i >= 0 && links[i + step]) { e.preventDefault(); links[i + step].focus() }
  }
  return <div className={`projects ${single && !all ? 'single' : ''} ${few ? 'few' : ''}`} ref={box} style={{ '--cols': cols } as React.CSSProperties} onKeyDown={move}>{list.map((c, i) => <Card key={c.id} c={c} s={of(c.id)} reload={reload} lead={i === 0 && (few || wide > 1)} place={i ? undefined : few ? { gridRow: `span ${n - 1}` } : { gridColumn: `span ${wide}` }} />)}</div>
}

type Reading = Brief & { parts: { part: string; name: string; block: string; scene?: Scene }[]; total: number }
const IDEAS: [string, string][] = [
  ['Air monitor', 'An ESP32 air monitor with temperature, humidity and CO2, a small display and a battery'],
  ['Soil logger', 'A soil moisture logger with an SD card that runs from a LiPo battery'],
  ['Motion board', 'An RP2040 board with an accelerometer, an OLED display and USB-C'],
]
/** Turns a sentence into a schematic. What it understood is shown while the person is still typing. */
export function Composer({ id, text, setText, submit, bare }: { id: string; bare?: boolean; text: string; setText: (t: string) => void; submit: () => void }) {
  const [read, setRead] = useState<Reading>()
  useEffect(() => {
    if (text.trim().length < 8) return setRead(undefined)
    let on = true; const t = setTimeout(() => void api<Reading>('/brief', 'POST', { text }).then(r => { if (on) setRead(r) }).catch(() => {}), 220)
    return () => { on = false; clearTimeout(t) }
  }, [text])
  return (
    <form id={id} className="composer" onSubmit={e => { e.preventDefault(); submit() }}>
      <label className="field"><span>What should the board do?</span><textarea id="brief" autoFocus rows={3} value={text} placeholder="Name the controller, the sensors, the display and how it is powered" onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() } }} /></label>
      {!read && !bare && <div className="row small"><span className="muted">Start from</span>{IDEAS.map(([n, t]) => <button type="button" className="dense" key={n} onClick={() => setText(t)}>{n}</button>)}</div>}
      {read && <section className="understood" aria-live="polite" aria-label="What this needs">
        <h3 className="sectionhead"><span className="grow">Understood so far</span><span className="num">{plural(read.total, 'part')}</span></h3>
        <ul className="needs">{read.parts.map(q => <li key={q.part + q.block} title={q.block}><span className="chip">{q.scene && <Lying scene={q.scene} w={44} h={26} id={q.part} />}</span><span className="ellipsis">{q.name}</span></li>)}</ul>
        <ul className="asked small">{read.requirements.map(r => <li key={r.id}><i className={`dot ${r.status === 'given' ? 'good' : r.status === 'open' ? 'warn' : 'hollow'}`} /><span>{r.text}{r.answer ? `: ${r.answer}` : ''}{r.status !== 'given' && <span className="muted">{r.status === 'assumed' ? ' (assumed)' : ' (you can decide later)'}</span>}</span></li>)}{read.unsupported.map(u => <li key={u}><i className="dot warn" /><span>{u}</span></li>)}</ul>
      </section>}
    </form>
  )
}
const useCreate = (after?: () => void) => {
  const [busy, setBusy] = useState(false)
  return [busy, async (body: object) => {
    setBusy(true); const r = await attempt(() => api<{ project: string; unsupported: string[] }>('/projects', 'POST', body)); setBusy(false)
    if (r) { if (r.unsupported.length) toast(r.unsupported.join(' ')); after?.(); go(`/p/${r.project}`) }
  }] as const
}
export function NewProject({ close }: { close: () => void }) {
  const [text, setText] = useState(''), [busy, make] = useCreate(close), ready = text.trim().length >= 8 && !busy
  return (
    <Dialog title="New project" width={640} close={close} foot={<><button className="bare" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => void make({ name: 'Untitled board' })}>Start with an empty project</button><button className="bare" onClick={close}>Cancel</button><button className="primary" form="new-project" disabled={!ready}>{busy ? 'Drawing the schematic' : 'Create project'}</button></>}>
      <Composer id="new-project" text={text} setText={setText} submit={() => { if (ready) void make({ brief: text }) }} />
    </Dialog>
  )
}

const area = (s: Scene) => (s.box.x2 - s.box.x1) * (s.box.y2 - s.box.y1)
/** Three boards to start from, each with the parts it would really use. */
function Examples({ pick }: { pick: (t: string) => void }) {
  const [read, setRead] = useState<Record<string, Reading>>({})
  useEffect(() => { let on = true; for (const [n, text] of IDEAS) void api<Reading>('/brief', 'POST', { text }).then(r => { if (on) setRead(o => ({ ...o, [n]: r })) }).catch(() => {}); return () => { on = false } }, [])
  return (
    <section className="examples"><h2>Or start from an example</h2>
      <div className="examplegrid">{IDEAS.map(([n, t]) => { const r = read[n], big = r?.parts.filter(q => q.scene).sort((a, b) => area(b.scene!) - area(a.scene!)).slice(0, 6) ?? []; return (
        <button key={n} className="example" onClick={() => { pick(t); document.getElementById('brief')?.focus() }}>
          <span className="lineup">{Array.from({ length: 6 }, (_, i) => <span className="chip" key={i}>{big[i] && <Lying scene={big[i].scene!} w={64} h={40} id={big[i].part} />}</span>)}</span>
          <span className="say"><strong>{n}</strong><span className="small muted">{t}</span><span className="small num">{r ? `${r.total} parts` : '\u00a0'}</span></span>
        </button>) })}</div>
    </section>
  )
}
function FirstProject() {
  const [text, setText] = useState(''), [busy, make] = useCreate(), ready = text.trim().length >= 8 && !busy
  return (<>
    <section className="panel first"><header><h2 className="grow">Start your first project</h2></header>
      <div className="in stack"><Composer bare id="first-project" text={text} setText={setText} submit={() => { if (ready) void make({ brief: text }) }} /></div>
      <footer><button className="primary" form="first-project" disabled={!ready}>{busy ? 'Drawing the schematic' : 'Create project'}</button><button disabled={busy} onClick={() => void make({ name: 'Untitled board' })}>Start with an empty project</button><button className="bare" onClick={openFile}>Open a project file</button></footer>
    </section>
    {text.trim().length < 8 && <Examples pick={setText} />}
  </>)
}

const TOOLS: { name: string; does: string; icon: string; view?: View; test?: TestMode; page?: string }[] = [
  { name: 'PCB design', does: 'Place, route and check the layout', icon: 'board', view: 'board' },
  { name: 'Circuit simulation', does: 'Voltages, sweeps and tolerances in ngspice', icon: 'wave', view: 'test', test: 'sim' },
  { name: 'Firmware development', does: 'Edit, build and flash with pins from the schematic', icon: 'code', view: 'code' },
  { name: 'Hardware debugging', does: 'Serial port and logic signals', icon: 'probe', view: 'test', test: 'serial' },
  { name: 'Component library', does: 'Symbols, footprints and datasheet ratings', icon: 'library', page: '/parts' },
  { name: 'Research and documentation', does: 'Search papers, watch topics, keep sources', icon: 'book', page: '/research' },
  { name: 'Community', does: 'Boards other people published', icon: 'globe', page: '/community' },
]
/** The ways into the app. Tools that work on a design open in the project chosen here. */
function Tools({ list }: { list: ProjectCard[] }) {
  const [at, setAt] = useState(''), target = list.find(p => p.id === at) ?? list[0]
  const link = (t: (typeof TOOLS)[number]) => t.page ? { href: t.page, onClick: go } : target ? { href: `/p/${target.id}?view=${t.view}${t.test ? `&test=${t.test}` : ''}`, onClick: go } : undefined
  const row = (t: (typeof TOOLS)[number]) => { const to = link(t), inside = <><span className="glyph"><Icon n={t.icon} size={18} /></span><span><strong>{t.name}</strong><span className="small muted">{t.does}</span></span></>; return to ? <a key={t.name} {...to}>{inside}</a> : <button key={t.name} onClick={newProject}>{inside}</button> }
  return (
    <section className="panel tools-panel"><header><h2 className="grow">Tools</h2>{list.length > 1 && <label className="opens small"><span className="muted">Open in</span><select aria-label="Project the tools open in" value={target.id} onChange={e => setAt(e.target.value)}>{list.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}</header>
      <div className="list pad">{TOOLS.map(row)}</div></section>
  )
}

interface Machine { library?: number; tools: string[]; devices: string[]; provider?: string }
/** What this computer can do right now, so a missing compiler or key is no surprise later. */
function ThisComputer() {
  const hosted = use(s => s.hosted), tick = use(s => s.tick), [m, setM] = useState<Machine>()
  useEffect(() => { let on = true; void (async () => {
    const [lib, hw, ai] = await Promise.all([api<{ parts: number }>('/library').catch(() => undefined), api<{ devices: { name: string }[]; toolchains: { name: string }[] }>('/hardware').catch(() => undefined), api<{ current: { name: string } | null }>('/ai').catch(() => undefined)])
    if (on) setM({ library: lib?.parts, tools: hw?.toolchains.map(t => t.name) ?? [], devices: hw?.devices.map(d => d.name) ?? [], provider: ai?.current?.name })
  })(); return () => { on = false } }, [tick])
  const compiler = m?.tools.find(t => /arduino|pio|platformio/.test(t)), rows: [string, string, boolean, string][] = m ? [
    ['Library', m.library ? `${m.library.toLocaleString('en')} symbols` : 'Not loaded', !!m.library, '/parts'],
    ['Simulator', 'ngspice, built in', true, '/settings#tools'],
    ...(hosted ? [] : [['Compiler', compiler ?? 'Not found', !!compiler, '/settings#tools'], ['Hardware', m.devices[0] ?? 'Nothing plugged in', m.devices.length > 0, '/settings#tools']] as [string, string, boolean, string][]),
    ['Agents', m.provider ?? 'Not connected', !!m.provider, '/settings#ai'],
  ] : []
  return <section className="panel machine"><header><h2>{hosted ? 'This server' : 'This computer'}</h2></header><div className="in">{m ? rows.map(([k, v, ok, to]) => <a key={k} href={to} onClick={go}><span className="muted">{k}</span><span className="num ellipsis" title={v}>{v}</span><i className={`dot ${ok ? 'good' : 'hollow'}`} role="img" aria-label={ok ? 'Available' : 'Not available'} /></a>) : <span className="skeleton" style={{ display: 'block', height: 120 }} />}</div></section>
}

type Sort = 'recent' | 'name' | 'parts'
export function Home() {
  const tick = use(s => s.tick), hosted = use(s => s.hosted), [list, setList] = useState<ProjectCard[]>(), [q, setQ] = useState(''), [sort, setSort] = useState<Sort>('recent'), [all, setAll] = useState(false), filter = useRef<HTMLInputElement>(null)
  const load = () => void attempt(async () => setList(await api('/projects')))
  useEffect(load, [tick])
  useEffect(() => { const k = (e: KeyboardEvent) => { if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return; if (e.key === 'n') { e.preventDefault(); newProject() } else if (e.key === 'o') { e.preventDefault(); openFile() } else if (e.key === '/') { e.preventDefault(); filter.current?.focus() } }; addEventListener('keydown', k); return () => removeEventListener('keydown', k) }, [])
  const shown = useMemo(() => { const has = (list ?? []).filter(c => `${c.name} ${c.mcu} ${c.description}`.toLowerCase().includes(q.trim().toLowerCase())); return sort === 'recent' ? has : [...has].sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : b.parts - a.parts) }, [list, q, sort])
  const many = !!list && list.length > 6, few = shown.slice(0, all || q ? undefined : 9), last = list?.[0]
  return (
    <main className="home">
      <header className="intro">
        <div className="grow"><h1>Projects</h1><p className="muted">{!list ? 'Reading your projects' : last ? <>{plural(list.length, 'project')} {hosted ? 'on this server' : 'on this computer'}. <a href={`/p/${last.id}`} onClick={go}>{last.name}</a> was changed {ago(last.updated)}.</> : 'Describe a board and get a schematic, a layout and firmware to start from.'}</p></div>
        {!!list?.length && <><button onClick={openFile}><Icon n="folder" />Open project file<kbd>O</kbd></button><button className="primary" onClick={newProject}><Icon n="add" />New project<kbd>N</kbd></button></>}
      </header>
      <div className="launch">
        <section className="recent" aria-label="Projects">
          {many && <div className="filterbar"><label className="search"><Icon n="search" size={14} /><input ref={filter} type="search" aria-label="Filter projects" placeholder="Filter by name or chip" value={q} onChange={e => setQ(e.target.value)} /></label><select aria-label="Sort projects" value={sort} onChange={e => setSort(e.target.value as Sort)}><option value="recent">Last changed</option><option value="name">Name</option><option value="parts">Most components</option></select></div>}
          {!list ? <div className="projects single" style={{ '--cols': 1 } as React.CSSProperties}><div className="card lead"><div className="preview"><span className="skeleton" style={{ width: '46%', height: '52%' }} /></div><div className="about" /></div></div>
            : !list.length ? <FirstProject />
            : few.length ? <ProjectGrid list={few} reload={load} all={!!q || sort !== 'recent'} /> : <div className="blank"><p>No project matches "{q}".</p><button onClick={() => setQ('')}>Clear the filter</button></div>}
          {few.length < shown.length && <button className="bare" onClick={() => setAll(true)}>Show all {shown.length} projects</button>}
        </section>
        <aside className="rail"><Tools list={list ?? []} /><ThisComputer /></aside>
      </div>
    </main>
  )
}
