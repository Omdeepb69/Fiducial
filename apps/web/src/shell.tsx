import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { api, attempt, set, use, type ProjectCard } from './api.ts'
import { Pic, usePockets } from './dock.tsx'
import { Icon, Mark } from './icons.tsx'
import { useParts } from './parts.tsx'
import { applyTheme } from './theme.ts'
import { ago, pickFile, plural, Popover } from './ui.tsx'

export function go(e: string | MouseEvent<HTMLAnchorElement>) {
  if (typeof e !== 'string') { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault() }
  history.pushState(null, '', typeof e === 'string' ? e : e.currentTarget.href)
  dispatchEvent(new Event('popstate'))
}

export const PAGES: [path: string, name: string, icon: string][] = [['', 'Projects', 'boards'], ['parts', 'Components', 'chip'], ['research', 'Research', 'book'], ['community', 'Community', 'globe']]

export const newProject = () => set({ creating: true })
export const openFile = () => pickFile('.json', text => void attempt(async () => {
  let project: unknown
  try { project = JSON.parse(text) } catch { throw new Error('That file is not a Fiducial project') }
  const r = await api<{ project: string }>('/projects/import', 'POST', { project })
  go(`/p/${r.project}`)
}))

export const Brand = () => <a className="brand" href="/" onClick={go} aria-label="Fiducial, all projects"><Mark /><span>Fiducial</span></a>

export function AppHeader({ page, find }: { page: string; find: () => void }) {
  const online = use(s => s.online)
  return (
    <header className="topbar">
      <a className="skip" href="#root">Skip to content</a>
      <div className="start"><Brand />
        <nav className="mainnav" aria-label="Main">{PAGES.map(([k, n, i]) => <a key={k} href={'/' + k} onClick={go} aria-label={n} aria-current={page === k ? 'page' : undefined}><Icon n={i} /><span>{n}</span></a>)}</nav>
      </div>
      <button className="finder" onClick={find} aria-keyshortcuts="Control+K"><Icon n="search" /><span className="grow">Search projects and components</span><kbd>Ctrl K</kbd></button>
      <div className="end">
        {!online && <span className="state" role="status"><i className="dot warn" />Reconnecting</span>}
        <Notifications />
        <a className="tool" href="/settings" onClick={go} aria-label="Settings" aria-current={page === 'settings' ? 'page' : undefined}><Icon n="settings" /><span className="tooltip" role="presentation">Settings</span></a>
        <Profile />
      </div>
    </header>
  )
}

interface Alert { id: string; title: string; url: string; detail: string; source: string; at: string; read: number }
function Notifications() {
  const tick = use(s => s.tick), [alerts, setAlerts] = useState<Alert[]>([]), [waiting, setWaiting] = useState<ProjectCard[]>([])
  useEffect(() => {
    void api<{ alerts: Alert[] }>('/research').then(r => setAlerts(r.alerts)).catch(() => {})
    void api<ProjectCard[]>('/projects').then(l => setWaiting(l.filter(p => p.openProposals > 0))).catch(() => {})
  }, [tick])
  const fresh = alerts.filter(a => !a.read), n = fresh.length + waiting.length
  return (
    <Popover label={n ? `Notifications, ${n} new` : 'Notifications'} button={<><Icon n="bell" />{n > 0 && <i className="badge" />}</>}>{close => <>
      <header className="pophead"><h2 className="grow">Notifications</h2>{fresh.length > 0 && <button className="bare dense" onClick={() => void attempt(async () => { await api('/alerts/read', 'POST', {}); setAlerts(alerts.map(a => ({ ...a, read: 1 }))) })}>Mark as read</button>}</header>
      <div className="list pad">
        {waiting.map(p => <a key={p.id} href={`/p/${p.id}?panel=review`} onClick={e => { close(); go(e) }}><strong>{p.name}</strong><span className="small muted">{plural(p.openProposals, 'suggested change')} to review</span></a>)}
        {fresh.slice(0, 12).map(a => <a key={a.id} href={a.url} target="_blank" rel="noreferrer"><strong>{a.title}</strong><span className="small muted">{a.detail}. {ago(a.at)}</span></a>)}
        {!n && <p className="empty small">Nothing new. Changes suggested by agents and new results for topics you watch appear here.</p>}
      </div></>}
    </Popover>
  )
}

function Profile() {
  const user = use(s => s.user), hosted = use(s => s.hosted), [theme, setTheme] = useState(localStorage.theme ?? 'dark'), name = user?.name && user.name !== 'You' ? user.name : 'Local workspace'
  return (
    <Popover label="Profile" className="profile" button={<span className="avatar" aria-hidden="true">{user?.name && user.name !== 'You' ? user.name[0].toUpperCase() : <Icon n="user" size={14} />}</span>}>{close => <>
      <header className="pophead"><div className="grow"><h2>{name}</h2><p className="small muted">{hosted ? user?.handle : 'Projects are stored on this computer'}</p></div></header>
      <div className="popbody">
        <div className="row"><span className="grow">Theme</span><div className="segments" role="group" aria-label="Theme">{[['dark', 'Dark'], ['light', 'Light'], ['auto', 'System']].map(([k, n]) => <button key={k} aria-pressed={theme === k} onClick={() => { localStorage.theme = k; setTheme(k); applyTheme() }}>{n}</button>)}</div></div>
      </div>
      <div className="list pad line"><a href="/settings" onClick={e => { close(); go(e) }}>Settings</a>{hosted && <button onClick={() => void attempt(async () => { await api('/logout', 'POST', {}); set({ signedOut: true, user: undefined }) })}>Sign out</button>}</div></>}
    </Popover>
  )
}

interface Hit { key: string; group: string; name: string; detail?: string; icon?: string; part?: string; run: () => void }
/** One search for everything: projects, library components, pages and the actions of the launcher. */
export function Palette({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), list = useRef<HTMLDivElement>(null), [q, setQ] = useState(''), [i, setI] = useState(0), [projects, setProjects] = useState<ProjectCard[]>([]), parts = useParts(q.trim())
  useEffect(() => { ref.current?.showModal(); void api<ProjectCard[]>('/projects').then(setProjects).catch(() => {}) }, [])
  const has = (t: string) => q.toLowerCase().split(/\s+/).every(w => t.toLowerCase().includes(w)), to = (path: string) => () => go(path)
  const hits: Hit[] = [
    ...projects.filter(p => has(`${p.name} ${p.mcu}`)).slice(0, q ? 6 : 5).map(p => ({ key: p.id, group: 'Projects', name: p.name, detail: ago(p.updated), icon: 'board', run: to(`/p/${p.id}`) })),
    ...(q.trim().length > 1 && parts?.q === q.trim() ? parts.hits.slice(0, 5).map(h => ({ key: h.id, group: 'Components', name: h.name, detail: h.description, part: h.id, run: to(`/parts?q=${encodeURIComponent(h.name)}&open=${encodeURIComponent(h.id)}`) })) : []),
    ...[{ key: 'new', group: 'Actions', name: 'New project', icon: 'add', run: newProject }, { key: 'open', group: 'Actions', name: 'Open a project file', icon: 'folder', run: openFile }].filter(x => has(x.name)),
    ...[...PAGES, ['settings', 'Settings', 'settings'] as const].filter(x => has(x[1])).map(([k, n, icon]) => ({ key: 'page-' + k, group: 'Go to', name: n, icon, run: to('/' + k) })),
  ]
  const pic = usePockets(hits.filter(h => h.part).map(h => h.part!)), run = (h?: Hit) => { if (h) { close(); h.run() } }
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [i])
  return (
    <dialog ref={ref} className="palette" aria-label="Search" onClose={close} onPointerDown={e => { if (e.target === ref.current) close() }}>
      <div className="palettefield"><Icon n="search" size={18} /><input autoFocus role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={hits[i] ? `hit-${i}` : undefined} aria-label="Search projects, components and pages" placeholder="Search projects, components and pages" value={q} onChange={e => { setQ(e.target.value); setI(0) }} onKeyDown={e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setI((i + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % Math.max(1, hits.length)) }
        if (e.key === 'Enter') { e.preventDefault(); run(hits[i]) }
      }} /></div>
      <div className="list pad" role="listbox" id="palette-list" aria-label="Results" ref={list}>
        {hits.map((h, k) => [
          h.group !== hits[k - 1]?.group && <p key={h.group} className="grouphead" role="presentation">{h.group}</p>,
          <button key={h.key} id={`hit-${k}`} role="option" tabIndex={-1} aria-selected={k === i} className="hit" onPointerMove={() => setI(k)} onClick={() => run(h)}>{h.part ? <span className="chip"><Pic pocket={pic(h.part)} id={h.part} w={26} h={18} /></span> : <Icon n={h.icon!} />}<span className="ellipsis">{h.name}</span><span className="small muted ellipsis">{h.detail}</span></button>,
        ])}
        {!hits.length && <p className="empty pad">Nothing matches "{q}".</p>}
      </div>
    </dialog>
  )
}
