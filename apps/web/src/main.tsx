import { StrictMode, Suspense, lazy, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '@fontsource-variable/jetbrains-mono'
import './styles/tokens.css'
import './styles/base.css'
import './styles/controls.css'
import './styles/shell.css'
import './styles/home.css'
import './styles/studio.css'
import './styles/views.css'
import './styles/pages.css'
import { closeProject, edit, openProject, openSession, redo, set, undo, use, type SideTab, type State, type TestMode, type View } from './api.ts'
import { active, typing } from './draw.tsx'
import { Circuit } from './circuit.tsx'
import { Board } from './board.tsx'
import { CommandLine, Keys } from './cli.tsx'
import { Dock } from './dock.tsx'
import { Home, NewProject } from './home.tsx'
import { Tool } from './icons.tsx'
import { Make } from './make.tsx'
import { Side } from './side.tsx'
import { AppHeader, Brand, go, newProject, openFile, PAGES, Palette } from './shell.tsx'
import { StatusBar } from './status.tsx'
import { PartsPage } from './parts.tsx'
import { Community, ResearchPage, SignIn } from './pages.tsx'
import { Settings } from './settings.tsx'
import { STAGES, StageTabs } from './stages.tsx'
import { applyTheme } from './theme.ts'
const BodyView = lazy(() => import('./body.tsx').then(m => ({ default: m.BodyView }))), Code = lazy(() => import('./code.tsx').then(m => ({ default: m.Code }))), Test = lazy(() => import('./test.tsx').then(m => ({ default: m.Test })))

function App() {
  const ready = use(s => s.ready), out = use(s => s.signedOut), toast = use(s => s.toast), creating = use(s => s.creating), [path, setPath] = useState(location.pathname), [find, setFind] = useState(false), [, page, id] = path.split('/'), studio = page === 'p' && !!id
  useEffect(() => { void openSession(); const f = () => setPath(location.pathname); addEventListener('popstate', f); addEventListener('fiducial-new', newProject); addEventListener('fiducial-open', openFile); return () => { removeEventListener('popstate', f); removeEventListener('fiducial-new', newProject); removeEventListener('fiducial-open', openFile) } }, [])
  useEffect(() => { const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); if (studio) dispatchEvent(new Event('fiducial-cli')); else setFind(true) } }; addEventListener('keydown', k); return () => removeEventListener('keydown', k) }, [studio])
  useEffect(() => { if (!studio) document.title = `${page === 'settings' ? 'Settings' : PAGES.find(n => n[0] === page)?.[1] ?? 'Projects'} - Fiducial` }, [page, studio])
  if (!ready) return <div className="app" aria-busy="true" />
  return <>
    {out ? <div className="app"><header className="topbar"><div className="start"><Brand /></div></header><SignIn /></div>
      : studio ? <Studio key={id} id={id} />
      : <div className="app"><AppHeader page={page} find={() => setFind(true)} />{page === 'parts' ? <PartsPage /> : page === 'research' ? <ResearchPage id={id} /> : page === 'community' ? <Community /> : page === 'settings' ? <Settings /> : <Home />}</div>}
    {find && <Palette close={() => setFind(false)} />}
    {creating && <NewProject close={() => set({ creating: false })} />}
    {toast && <div className="toast" role={toast.bad ? 'alert' : 'status'} key={toast.n}><i className={`dot ${toast.bad ? 'bad' : 'good'}`} />{toast.text}</div>}
  </>
}

function Stage({ v }: { v: View }) { return <Suspense fallback={<div className="view page-view"><p className="empty">Loading</p></div>}>{v === 'circuit' ? <Circuit /> : v === 'board' ? <Board /> : v === 'body' ? <BodyView /> : v === 'code' ? <Code /> : v === 'test' ? <Test /> : <Make />}</Suspense> }

/** The panels a person had open, and any view the address asks for. */
function layout(): Partial<State> {
  const kept = JSON.parse(sessionStorage.studio ?? '{}') as Partial<Pick<State, 'view' | 'second' | 'side' | 'dock' | 'test'>>, ask = new URLSearchParams(location.search), wide = innerWidth > 1100, view = ask.get('view') as View | null
  if (location.search) history.replaceState(null, '', location.pathname)
  return {
    view: STAGES.some(s => s[0] === view) ? view! : kept.view ?? 'circuit', test: (ask.get('test') as TestMode | null) ?? kept.test ?? 'sim',
    second: wide ? kept.second : undefined, dock: innerWidth > 1240 ? 'dock' in kept ? kept.dock : 'library' : undefined,
    side: (ask.get('panel') as SideTab | null) ?? (wide ? 'side' in kept ? kept.side : 'inspect' : undefined),
  }
}

function Studio({ id }: { id: string }) {
  const p = use(s => s.project), role = use(s => s.role), pv = use(s => s.preview), props = use(s => s.proposals), who = use(s => s.who), un = use(s => s.undo.length), re = use(s => s.redo.length), view = use(s => s.view), second = use(s => s.second), side = use(s => s.side), dock = use(s => s.dock), test = use(s => s.test)
  const [err, setErr] = useState(''), [split, setSplit] = useState('1fr'), [keys, setKeys] = useState(false), first = useRef<HTMLElement>(null), bench = useRef<HTMLDivElement>(null)
  useEffect(() => { set(layout()); openProject(id).catch(e => setErr((e as Error).message)); return closeProject }, [id])
  useEffect(() => { active.view = view; sessionStorage.studio = JSON.stringify({ view, second, side: side ?? null, dock: dock ?? null, test }) }, [view, second, side, dock, test])
  useEffect(() => { if (p) document.title = `${p.name} - Fiducial` }, [p?.name])
  useEffect(() => {
    const old: Record<string, View> = { simulate: 'test', bench: 'test' }
    const k = (e: KeyboardEvent) => {
      if (typing(e)) return; const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); void (e.shiftKey ? redo() : undo()) }
      else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); void redo() }
      else if (!mod && !e.altKey && /^[1-6]$/.test(e.key)) set({ view: STAGES[+e.key - 1][0] })
      else if (e.key === '?') setKeys(true)
      else if (e.key === '/') { e.preventDefault(); dispatchEvent(new Event('fiducial-cli')) }
    }
    const v = (e: Event) => { const d = (e as CustomEvent).detail; set({ view: old[d] ?? d }) }, s = (e: Event) => set({ side: (e as CustomEvent).detail })
    addEventListener('keydown', k); addEventListener('fiducial-view', v); addEventListener('fiducial-side', s)
    return () => { removeEventListener('keydown', k); removeEventListener('fiducial-view', v); removeEventListener('fiducial-side', s) }
  }, [])
  if (err) return <div className="app"><header className="topbar"><div className="start"><Brand /></div></header><main className="page"><h1>This project did not open</h1><p className="muted">{err}</p><p><a className="button" href="/" onClick={go}>Back to your projects</a></p></main></div>
  if (!p) return <div className="app" aria-busy="true"><header className="topbar"><div className="start"><Brand /></div></header></div>

  const can = role === 'owner' || role === 'editor', two = !!second && second !== view, drawn = (v?: View) => v === 'circuit' || v === 'board' ? v : undefined, mode = drawn(view) ?? (two ? drawn(second) : undefined), docked = !!dock && (!!mode || view === 'body')
  const resize = (e: React.PointerEvent) => {
    const left = first.current!.getBoundingClientRect().left, most = bench.current!.clientWidth * 0.6, t = e.currentTarget as HTMLElement; t.setPointerCapture(e.pointerId)
    const mv = (v: PointerEvent) => setSplit(`${Math.min(most, Math.max(300, v.clientX - left))}px`), up = () => { t.removeEventListener('pointermove', mv); t.removeEventListener('pointerup', up) }
    t.addEventListener('pointermove', mv); t.addEventListener('pointerup', up)
  }
  const nudge = (e: React.KeyboardEvent) => { const w = first.current!.getBoundingClientRect().width; if (e.key === 'ArrowLeft') setSplit(`${w - 40}px`); if (e.key === 'ArrowRight') setSplit(`${w + 40}px`) }
  const rename = (e: React.FocusEvent<HTMLInputElement>) => { const v = e.target.value.trim(); if (v && v !== p.name) edit([{ op: 'set_meta', patch: { name: v } }], `Renamed to ${v}`); else e.target.value = p.name }
  return (
    <div className="app studio">
      <header className="topbar">
        <div className="start"><Brand /><span className="slash" aria-hidden="true">/</span><input className="title" aria-label="Project name" defaultValue={p.name} key={p.name} disabled={!can} onBlur={rename} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} /></div>
        <StageTabs />
        <div className="end">
          {who.length > 1 && <span className="tag">{who.length} here</span>}{!can && <span className="tag">{role}</span>}
          <Tool icon="undo" label="Undo" keys="Ctrl Z" disabled={!un || !can} act={() => void undo()} /><Tool icon="redo" label="Redo" keys="Ctrl Shift Z" disabled={!re || !can} act={() => void redo()} />
          <span className="bar" aria-hidden="true" />
          <Tool icon="keys" label="Commands and keys" keys="?" act={() => setKeys(true)} />
          <Tool icon="dock" label={docked ? 'Hide the navigator' : 'Show the navigator'} on={docked} disabled={!mode && view !== 'body'} act={() => set({ dock: dock ? undefined : 'library' })} />
          <span className="onlywide"><Tool icon="split" label={two ? 'One view' : 'Two views'} on={two} act={() => set({ second: two ? undefined : view === 'board' ? 'circuit' : 'board' })} /></span>
          <Tool icon="side" label={side ? 'Hide the inspector' : 'Show the inspector'} on={!!side} act={() => set({ side: side ? undefined : 'inspect' })} />
        </div>
      </header>
      <div className={`bench ${docked ? 'docked' : ''} ${two ? 'two' : ''} ${side ? 'sided' : ''}`} ref={bench} style={{ '--split': split } as React.CSSProperties}>
        {docked && <Dock tab={dock!} mode={mode} />}
        <main className="pane" ref={first} aria-label={STAGES.find(x => x[0] === view)![1]} onPointerEnter={() => { active.view = view }} onFocus={() => { active.view = view }}>
          <Stage v={view} key={view} /><CommandLine />
          {pv && <p className="hint top">Showing a suggestion{props.find(q => q.id === pv.id) ? `: ${props.find(q => q.id === pv.id)!.title}` : ''}</p>}
        </main>
        {two && <>
          <div className="divider" role="separator" aria-orientation="vertical" aria-label="Resize the views" tabIndex={0} onPointerDown={resize} onDoubleClick={() => setSplit('1fr')} onKeyDown={nudge} />
          <section className="pane second" aria-label="Second view" onPointerEnter={() => { active.view = second! }} onFocus={() => { active.view = second! }}>
            <header className="panelbar"><select className="which" aria-label="What the second view shows" value={second} onChange={e => set({ second: e.target.value as View })}>{STAGES.filter(q => q[0] !== view).map(q => <option key={q[0]} value={q[0]}>{q[1]}</option>)}</select><span className="grow" /><Tool icon="close" label="Close the second view" act={() => set({ second: undefined })} /></header>
            <Stage v={second!} key={second} />
          </section></>}
        {side && <Side tab={side} />}
      </div>
      <StatusBar />
      {keys && <Keys close={() => setKeys(false)} />}
    </div>
  )
}

// Canvas text only uses a font once it is loaded, so ask for it and redraw.
void Promise.all(["12px 'JetBrains Mono Variable'", "600 12px 'Geist Variable'", "450 12px 'Geist Variable'"].map(f => document.fonts.load(f))).then(() => dispatchEvent(new Event('fiducial-theme')))
applyTheme(); createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
