import { useSyncExternalStore } from 'react'
import type { Finding, Footprint, PartDef, Project } from '../../../packages/core/src/types.ts'
import { applyOps, type Op } from '../../../packages/core/src/ops.ts'
import type { Goal } from '../../../packages/core/src/command.ts'
import type { Airwire } from '../../../packages/core/src/connectivity.ts'
import type { Filled } from '../../../packages/core/src/pour.ts'
import type { RailLoad } from '../../../packages/core/src/erc.ts'
import type { Drift, McuPins } from '../../../packages/core/src/firmware.ts'
import type { ProjectCard, Proposal, Role } from '../../../packages/server/src/store.ts'
import type { Summary } from '../../../packages/server/src/summary.ts'

export type { ProjectCard, Role, Summary }
export type ProposalCard = Omit<Proposal, 'ops'> & { count: number; projectName?: string }
export interface Checks { rev: number; erc: Finding[]; power: RailLoad[]; firmware: { drift: Drift[]; findings: Finding[] }; pins?: McuPins; drc?: { findings: Finding[]; airwires: Airwire[]; routed: number; total: number; fills: Filled[]; ms: number } }
/** `comp` is the part that details are shown for. `all` lists every chosen part when there is more than one. `copper` is one track or via. */
export interface Selection { comp?: string; net?: string; all?: string[]; copper?: string }
export const picked = (s: Selection): string[] => s.all ?? (s.comp ? [s.comp] : [])
export const pick = (ids: string[]): Selection => ids.length > 1 ? { comp: ids[ids.length - 1], all: ids } : ids.length ? { comp: ids[0] } : {}
export type View = 'circuit' | 'board' | 'body' | 'code' | 'test' | 'make'
export type SideTab = 'inspect' | 'agent' | 'review' | 'people'
export type DockTab = 'library' | 'outline'
export type TestMode = 'sim' | 'virtual' | 'serial' | 'logic'
export interface Placing { part: PartDef; fp?: Footprint }
export interface AgentLog { agent: string; text: string; steps: { name: string; input: unknown; ok?: boolean; preview?: string }[]; state: 'running' | 'done' | 'failed'; proposal?: string }
export interface Run { id: string; log: AgentLog[]; usd: number | null; tokens: number; done: boolean }
export interface State {
  user?: { id: string; name: string; handle: string }; hosted: boolean; scopes: string[]; ready: boolean; signedOut: boolean; online: boolean
  project?: Project; role?: Role; checks?: Checks; checking: boolean; proposals: ProposalCard[]; preview?: { id: string; project: Project }
  sel: Selection; hover?: string; op?: Record<string, number>; focus?: { x: number; y: number; n: number; view: View }; undo: number[]; redo: number[]
  who: { name: string; device: string }[]; job?: { title: string; done: number; total: number }; run?: Run; toast?: { text: string; bad: boolean; n: number }; buildLog: string; serial: { t: number; text: string; dir: string }[]; serialState: { open: boolean; path?: string; baud?: number }; tick: number
  view: View; second?: View; side?: SideTab; dock?: DockTab; test: TestMode; creating: boolean; placing?: Placing; goal?: Goal; replay?: number; unit: 'mm' | 'mil'; grid: number; about?: number; trail: boolean; agent: string
}
let state: State = { hosted: false, scopes: [], ready: false, signedOut: false, online: true, checking: false, proposals: [], sel: {}, undo: [], redo: [], who: [], buildLog: '', serial: [], serialState: { open: false }, tick: 0, view: 'circuit', test: 'sim', creating: false, unit: localStorage.unit === 'mil' ? 'mil' : 'mm', grid: Number(localStorage.grid) || 0.1, trail: false, agent: 'auto' }
const subs = new Set<() => void>()
export const set = (p: Partial<State>) => { state = { ...state, ...p }; for (const f of subs) f() }
export const get = () => state
export function use<T>(pick: (s: State) => T): T { return useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f) }, () => pick(state)) }
/** The desktop app also tells you when its window is not the one in front. */
const notify = (body: string) => { if (navigator.userAgent.includes('Electron') && !document.hasFocus()) new Notification('Fiducial', { body }) }
export const toast = (text: string, bad = false) => { const n = Date.now(); notify(text); set({ toast: { text, bad, n } }); setTimeout(() => { if (state.toast?.n === n) set({ toast: undefined }) }, bad ? 7000 : 3500) }

export class ApiError extends Error { status: number; constructor(s: number, m: string) { super(m); this.status = s } }
export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let r: Response; try { r = await fetch('/api' + path, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body, (_, v) => v === undefined ? null : v) }) } catch { throw new ApiError(0, 'The Fiducial server is not answering. Check that it is running.') }
  const d = await r.json().catch(() => ({})) as { error?: string }; if (r.status === 401 && path !== '/session' && path !== '/login') set({ signedOut: true }); if (!r.ok) throw new ApiError(r.status, d.error ?? `The server answered ${r.status}`); return d as T
}
/** Runs an action and shows what went wrong, if anything did. */
export const attempt = async <T,>(f: () => Promise<T>): Promise<T | undefined> => { try { return await f() } catch (e) { toast((e as Error).message, true); return undefined } }
export function download(path: string) { const a = document.createElement('a'); a.href = '/api' + path; a.download = ''; document.body.append(a); a.click(); a.remove() }

export async function openSession() { try { const s = await api<{ user: State['user']; scopes: string[]; hosted: boolean }>('/session'); set({ user: s.user, scopes: s.scopes, hosted: s.hosted, ready: true, signedOut: false }); live() } catch { const st = await api<{ hosted: boolean }>('/status').catch(() => ({ hosted: false })); set({ ready: true, signedOut: true, hosted: st.hosted }) } }

let ws: WebSocket | undefined, retry = 500
// A page the browser keeps for the back button would otherwise go on counting as someone in the project.
addEventListener('pagehide', () => ws?.close())
function live() {
  if (ws && ws.readyState < 2) return; ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/live`)
  ws.onopen = () => { retry = 500; set({ online: true }); if (state.project) { watch(state.project.id); void refresh() } }
  ws.onclose = () => { set({ online: false }); setTimeout(live, retry = Math.min(8000, retry * 2)) }
  ws.onmessage = m => {
    const d = JSON.parse(m.data)
    if (d.type === 'project') { if (d.project === state.project?.id) { if (d.rev !== state.project?.rev) void refresh(); void loadProposals() } set({ tick: state.tick + 1 }) }
    else if (d.type === 'presence') { if (d.project === state.project?.id) set({ who: d.who }) }
    else if (d.type === 'job') { if (d.project === state.project?.id && d.kind !== 'agent') set({ job: d.state === 'running' ? { title: d.title, ...(d.progress ?? { done: 0, total: 0 }) } : undefined }) }
    else if (d.type === 'build') { if (d.project === state.project?.id) set({ buildLog: (state.buildLog + d.text).slice(-60000) }) }
    else if (d.type === 'serial') { if (d.lines) set({ serial: [...state.serial, ...d.lines].slice(-2000) }); if (d.state) set({ serialState: d.state }); if (d.error) toast(d.error, true) }
    else if (d.type === 'agent') agent(d); else if (d.type === 'alerts') toast(d.count === 1 ? '1 new result for something you watch' : `${d.count} new results for things you watch`); else if (d.type === 'paired') toast(`${d.device} is now paired`)
    if (d.type === 'research' || d.type === 'paired' || d.type === 'alerts') set({ tick: state.tick + 1 })
  }
}
function agent(d: any) {
  if (d.project !== state.project?.id) return; const r: Run = state.run?.id === d.run ? { ...state.run!, log: [...state.run!.log] } : { id: d.run, log: [], usd: 0, tokens: 0, done: false }; const i = r.log.length - 1, L = r.log[i] && { ...r.log[i], steps: [...r.log[i].steps] }; if (L) r.log[i] = L
  if (d.event === 'start') r.log.push({ agent: d.agent, text: '', steps: [], state: 'running' }); else if (!L && d.event === 'error') { r.log.push({ agent: d.agent, text: d.message, steps: [], state: 'failed' }); r.done = true } else if (L) { if (d.event === 'text') L.text += d.text; if (d.event === 'tool') { L.steps.push({ name: d.name, input: d.input }); L.text = '' } if (d.event === 'tool_done') { const s = L.steps.length - 1; L.steps[s] = { ...L.steps[s], ok: d.ok, preview: d.preview } } if (d.event === 'usage') { r.tokens += d.tin + d.tout; r.usd = r.usd === null || d.usd === null ? null : r.usd + d.usd } if (d.event === 'done') { L.text = d.text; L.state = 'done'; if (d.proposal) L.proposal = d.proposal; r.done = 'proposal' in d } if (d.event === 'error') { L.text = d.message; L.state = 'failed'; r.done = true } }
  set({ run: r }); if (d.event === 'done') { void loadProposals(); if (d.proposal) notify('An agent has changes ready for you to review') }
}
const watch = (id?: string) => { if (ws?.readyState === 1) ws.send(JSON.stringify({ project: id })) }

export async function openProject(id: string) { set({ project: undefined, checks: undefined, proposals: [], sel: {}, preview: undefined, op: undefined, undo: [], redo: [], run: undefined, buildLog: '', placing: undefined, goal: undefined, replay: undefined, trail: false }); const r = await api<{ project: Project; role: Role }>(`/projects/${id}`); set({ project: r.project, role: r.role }); watch(id); void check(); void loadProposals() }
export function closeProject() { set({ project: undefined, who: [] }); watch(undefined) }
export async function refresh() { const id = state.project?.id; if (!id) return; const r = await attempt(() => api<{ project: Project; role: Role }>(`/projects/${id}`)); if (r && state.project?.id === id) { adopt(r.project); set({ role: r.role }) } }
export const loadProposals = async () => { const id = state.project?.id; if (!id) return; const p = await api<ProposalCard[]>(`/projects/${id}/proposals`).catch(() => undefined); if (p && state.project?.id === id) set({ proposals: p }) }
export function adopt(p: Project) { const left = picked(state.sel).filter(id => p.components[id]), sel = left.length !== picked(state.sel).length ? pick(left) : state.sel.net && !p.nets[state.sel.net] ? {} : state.sel; set({ project: p, sel }); void check() }
let timer: ReturnType<typeof setTimeout> | undefined
function check() { clearTimeout(timer); set({ checking: true }); timer = setTimeout(async () => { const id = state.project?.id; if (!id) return; const c = await api<Checks>(`/projects/${id}/checks`).catch(() => undefined); if (state.project?.id !== id) return; if (c && c.rev < state.project.rev) return check(); set({ checks: c ?? state.checks, checking: false }) }, 180) }

let queue: Promise<unknown> = Promise.resolve()
/** Applies edits on screen at once, then saves them. If someone else got there first, the latest design is loaded instead. */
export function edit(ops: Op[], summary?: string) {
  const p = state.project; if (!p || !ops.length) return; if (state.role !== 'owner' && state.role !== 'editor') return toast(`Your role here is ${state.role}. Copy the project to change it.`, true)
  let next: Project; try { next = applyOps(p, ops) } catch (e) { return toast((e as Error).message, true) }
  const base = p.rev; set({ project: { ...next, rev: base + 1 }, undo: [...state.undo, base], redo: [], op: undefined })
  queue = queue.then(async () => { try { const r = await api<{ project: Project }>(`/projects/${p.id}/ops`, 'POST', { ops, summary, baseRev: base }); if (state.project?.id === p.id && state.project.rev === r.project.rev) adopt(r.project) } catch (e) { const c = e as ApiError; toast(c.status === 409 ? 'Someone else changed the design first, so it was reloaded. Make your change again.' : c.message, true); await refresh() } }); return queue
}
export const settled = () => queue
async function go(rev: number) { await queue; const p = state.project!; const r = await attempt(() => api<{ project: Project }>(`/projects/${p.id}/revert`, 'POST', { rev })); if (r) adopt(r.project); return r?.project.rev }
export async function undo() { const u = [...state.undo], to = u.pop(); if (to === undefined || !state.project) return; const from = state.project.rev; set({ undo: u }); if (await go(to)) set({ redo: [...state.redo, from] }) }
export async function redo() { const r = [...state.redo], to = r.pop(); if (to === undefined || !state.project) return; const from = state.project.rev; set({ redo: r }); if (await go(to)) set({ undo: [...state.undo, from] }) }
/** For server actions that return a new revision of the project. */
export async function act(path: string, body: unknown = {}) { await queue; const p = state.project!, r = await attempt(() => api<{ project?: Project; failed?: unknown[] }>(`/projects/${p.id}${path}`, 'POST', body)); if (r?.project) { set({ undo: [...state.undo, p.rev], redo: [] }); adopt(r.project) } return r }
export const select = (sel: Selection) => set({ sel })
export const goTo = (at: { x: number; y: number }, view: View = 'board') => { show(view); set({ focus: { x: at.x, y: at.y, n: Date.now(), view } }) }
/** Brings a view to the front unless it is already on screen. */
export const show = (view: View) => { if (state.view !== view && state.second !== view) set({ view }) }
export const canEdit = (s: State) => !s.preview && (s.role === 'owner' || s.role === 'editor')
/** Coordinates in the unit the person reads them in. */
export const len = (mm: number, digits = 2) => state.unit === 'mil' ? `${(mm / 0.0254).toFixed(0)}` : mm.toFixed(digits)
export async function layOut(body: object) { const r = await act('/layout', body); if (r?.project) { show('board'); set({ replay: Date.now() }) } return r }
export async function startPlacing(part: string) { const p = state.project!, r = await attempt(() => api<{ part: PartDef; footprint?: Footprint }>(`/projects/${p.id}/part`, 'POST', { part })); if (r) { show('circuit'); set({ placing: { part: r.part, fp: r.footprint }, sel: {} }) } }
export const partOf = (p: Project, id: string): PartDef => p.parts[p.components[id].part]
