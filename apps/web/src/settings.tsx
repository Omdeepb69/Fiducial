import { useEffect, useState, type ReactNode } from 'react'
import { api, attempt, set, toast, use } from './api.ts'
import { Icon } from './icons.tsx'
import { applyTheme } from './theme.ts'
import { Confirm, plural } from './ui.tsx'

interface Service { id: string; kind: 'anthropic' | 'openai'; name: string; baseUrl?: string; hasKey?: boolean; key?: string }
interface Route { provider: string; model: string; effort: string }
interface Flow { id: string; name: string; description: string; steps: { agent: string; instruction: string }[] }
interface Limits { dailyUsd: number | null; dailyTokens: number | null; maxTurns: number }
interface Use { day: string; agent: string; model: string; calls: number; tin: number; tout: number; usd: number | null }
interface Ai {
  providers: Service[]; routes: Record<string, Route>; limits: Limits; workflows: Flow[]; builtinWorkflows: Flow[]
  presets: { kind: Service['kind']; name: string; baseUrl: string; key: boolean }[]; agents: { id: string; name: string; job: string }[]
  current: { provider: string; name: string; model: string; effort: string; priced: boolean } | null
  usage: { today: { usd: number | null; tokens: number | null }; rows: Use[] }
}
interface Devices { devices: { id: string; device: string; scopes: string; seen: string; current: boolean }[]; companion: { on: boolean; addresses: string[]; fingerprint: string } }
type Save = (patch: Partial<Pick<Ai, 'providers' | 'routes' | 'limits' | 'workflows'>>, said?: string) => Promise<boolean>

const CAN: Record<string, string> = { read: 'See projects and results', approve: 'Approve or reject changes and comment', edit: 'Edit designs and start agents', hardware: 'Use the serial port and flash boards', admin: 'Change settings' }
const TABS = [['general', 'General', 'settings'], ['ai', 'AI', 'agent'], ['devices', 'Devices', 'people']] as const
/** Links from elsewhere point at one part of a tab. */
const PART: Record<string, string> = { tools: 'general', phone: 'devices' }
const tabOf = (hash: string) => { const h = hash.slice(1), t = PART[h] ?? h; return TABS.some(x => x[0] === t) ? t : 'general' }
const newId = (letter: string) => letter + Date.now().toString(36)

function Group({ id, title, note, children }: { id?: string; title: string; note?: ReactNode; children: ReactNode }) {
  return <section className="setgroup" id={id}><h2>{title}</h2>{note && <p className="muted prose">{note}</p>}<div className="rows">{children}</div></section>
}
function Line({ name, note, children }: { name: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return <div className="line"><div className="grow"><strong>{name}</strong>{note && <span className="small muted">{note}</span>}</div>{children}</div>
}

export function Settings() {
  const admin = use(s => s.scopes.includes('admin')), tick = use(s => s.tick), [tab, setTab] = useState(tabOf(location.hash)), [ai, setAi] = useState<Ai>()
  const load = () => attempt(async () => setAi(await api('/ai')))
  useEffect(() => { void load() }, [tick])
  useEffect(() => { const f = () => setTab(tabOf(location.hash)); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  const save: Save = async (patch, said = 'Saved') => { let ok = false; await attempt(async () => { await api('/ai', 'PUT', patch); await load(); toast(said); ok = true }); return ok }
  return (
    <main className="page settings">
      <nav className="sections" aria-label="Settings"><h1>Settings</h1>{TABS.map(([k, n, icon]) => <a key={k} href={`#${k}`} aria-current={tab === k ? 'page' : undefined}><Icon n={icon} />{n}</a>)}</nav>
      <div className="settingsbody" key={tab}>
        {tab === 'general' && <General />}
        {tab === 'ai' && (ai ? <AiTab a={ai} admin={admin} save={save} /> : <span className="skeleton" style={{ display: 'block', height: 160, maxWidth: 760 }} />)}
        {tab === 'devices' && <DevicesTab admin={admin} />}
      </div>
    </main>
  )
}

function General() {
  const user = use(s => s.user), hosted = use(s => s.hosted), [theme, setTheme] = useState(localStorage.theme ?? 'dark'), [tools, setTools] = useState<{ name: string; path: string }[]>()
  useEffect(() => { if (!hosted) void api<{ toolchains: { name: string; path: string }[] }>('/hardware').then(h => setTools(h.toolchains)).catch(() => setTools([])) }, [])
  return <>
    <Group title="Appearance">
      <Line name="Theme" note="Boards keep the same colours in every theme."><div className="segments" role="group" aria-label="Theme">{[['dark', 'Dark'], ['light', 'Light'], ['auto', 'System']].map(([k, n]) => <button key={k} aria-pressed={theme === k} onClick={() => { localStorage.theme = k; setTheme(k); applyTheme() }}>{n}</button>)}</div></Line>
    </Group>
    {!hosted && <Group id="tools" title="Tools on this computer" note="Fiducial finds these by itself. They build firmware and load it onto a board.">
      {!tools ? <span className="skeleton" style={{ display: 'block', height: 44 }} /> : tools.length ? tools.map(t => <Line key={t.name} name={t.name}><span className="mono small muted path">{t.path}</span></Line>) : <Line name="Nothing found" note="Install arduino-cli or PlatformIO to build firmware." />}
    </Group>}
    {hosted && <Group title="Account"><Line name={user?.name ?? 'Signed in'}><button onClick={() => void attempt(async () => { await api('/logout', 'POST', {}); set({ signedOut: true, user: undefined }) })}>Sign out</button></Line></Group>}
  </>
}

/** A list of the models a service offers, or a text field when it has no list. */
function ModelPicker({ label, value, models, disabled, done }: { label: string; value: string; models?: string[]; disabled: boolean; done: (m: string) => void }) {
  const [typing, setTyping] = useState(false)
  if (typing || !models?.length) return <input aria-label={label} className="mono" key={value} defaultValue={value} disabled={disabled} autoFocus={typing} placeholder="Model name" spellCheck={false} autoCapitalize="none" onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} onBlur={e => { const v = e.target.value.trim(); setTyping(false); if (v && v !== value) done(v) }} />
  return <select aria-label={label} value={value} disabled={disabled} onChange={e => e.target.value === '\n' ? setTyping(true) : done(e.target.value)}>{!value && <option value="">Choose a model</option>}{value && !models.includes(value) && <option value={value}>{value}</option>}{models.map(m => <option key={m} value={m}>{m}</option>)}<option value={'\n'}>Type another name</option></select>
}

function AiTab({ a, admin, save }: { a: Ai; admin: boolean; save: Save }) {
  const [lists, setLists] = useState<Record<string, string[]>>({}), [adding, setAdding] = useState(false), [drop, setDrop] = useState<Service>()
  // A service found in the environment works without being connected here.
  const services: Service[] = a.current && !a.providers.some(p => p.id === a.current!.provider) ? [{ id: a.current.provider, kind: 'anthropic', name: a.current.name }, ...a.providers] : a.providers
  const now = a.routes.default ?? a.current ?? undefined, main = services.find(s => s.id === now?.provider) ?? services[0], own = a.agents.filter(g => a.routes[g.id])
  const list = async (id: string) => { if (!admin || lists[id]) return; const m = await api<string[]>(`/ai/models/${id}`).catch(() => []); setLists(l => ({ ...l, [id]: m })) }
  const used = [main?.id, ...own.map(g => a.routes[g.id].provider)].filter(Boolean).join()
  useEffect(() => { for (const id of new Set(used.split(','))) if (services.some(s => s.id === id)) void list(id) }, [used])
  const put = (agent: string, r: Route | undefined, said?: string) => { const routes = { ...a.routes }; if (r) routes[agent] = r; else delete routes[agent]; return save({ routes }, said) }
  const remove = (s: Service) => save({ providers: a.providers.filter(p => p.id !== s.id), routes: Object.fromEntries(Object.entries(a.routes).filter(([, r]) => r.provider !== s.id)) }, `${s.name} removed`)
  const connect = async (s: Service, models: string[]) => {
    const first = !a.routes.default?.model && !a.current?.model
    setLists(l => ({ ...l, [s.id]: models }))
    // One model leaves nothing to choose. With more, the person decides, because the price differs.
    if (await save({ providers: [...a.providers, s], ...(first ? { routes: { ...a.routes, default: { provider: s.id, model: models.length === 1 ? models[0] : '', effort: 'medium' } } } : {}) }, first && models.length !== 1 ? `${s.name} is connected. Now choose a model.` : `${s.name} is connected`)) setAdding(false)
  }
  const pick = (agent: string, name: string, r: Route | undefined, fallback: Service | undefined) => {
    const s = services.find(x => x.id === r?.provider) ?? fallback; if (!s) return null
    const route = r ?? { provider: s.id, model: '', effort: 'medium' }
    return <div className="pick">
      {services.length > 1 && <select aria-label={`Service for ${name}`} value={s.id} disabled={!admin} onChange={e => { void list(e.target.value); void put(agent, { ...route, provider: e.target.value, model: '' }, 'Now choose a model') }}>{services.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
      <ModelPicker label={`Model for ${name}`} value={route.model} models={lists[s.id]} disabled={!admin} done={model => void put(agent, { ...route, provider: s.id, model })} />
      {s.kind === 'anthropic' && route.model && <select aria-label={`Effort for ${name}`} title="How long the model may think" className="short" value={route.effort} disabled={!admin} onChange={e => void put(agent, { ...route, effort: e.target.value })}>{['low', 'medium', 'high', 'xhigh', 'max'].map(x => <option key={x} value={x}>{x === 'xhigh' ? 'very high' : x}</option>)}</select>}
    </div>
  }
  return <>
    <Group title="AI service" note="Agents and photo recognition need a model. Everything else works without one.">
      {services.map(s => <Line key={s.id} name={s.name} note={a.providers.includes(s) ? s.baseUrl && !a.presets.some(p => p.baseUrl === s.baseUrl) ? s.baseUrl : s.hasKey ? 'Key stored on this computer, encrypted' : 'No key needed' : 'Found in this computer\'s environment'}>{admin && a.providers.includes(s) && <button className="bare" onClick={() => setDrop(s)}>Remove</button>}</Line>)}
      {admin && (adding || !services.length ? <Connect a={a} done={connect} cancel={services.length ? () => setAdding(false) : undefined} /> : <div className="line"><button onClick={() => setAdding(true)}><Icon n="add" />Connect another service</button></div>)}
      {!admin && !services.length && <Line name="Not connected" note="Someone who may change settings has to connect one." />}
    </Group>
    {main && <Group title="Model">
      <Line name="All agents" note={now?.model ? 'Used unless an agent has its own model below.' : 'Choose one to start using agents.'}>{pick('default', 'all agents', a.routes.default ?? (a.current ? { provider: a.current.provider, model: a.current.model, effort: a.current.effort } : undefined), main)}</Line>
      {own.map(g => <Line key={g.id} name={g.name} note={g.job}>{pick(g.id, g.name, a.routes[g.id], undefined)}{admin && <button className="tool" aria-label={`Use the shared model for ${g.name}`} title="Use the shared model" onClick={() => void put(g.id, undefined, `${g.name} uses the shared model`)}><Icon n="close" /></button>}</Line>)}
      {admin && now?.model && own.length < a.agents.length && <Line name={<label htmlFor="own-model">Different model for one agent</label>} note="For example a cheaper one for documentation."><select id="own-model" value="" onChange={e => { const g = a.agents.find(x => x.id === e.target.value); if (g) void put(g.id, { provider: now.provider, model: now.model, effort: now.effort }, `${g.name} has its own model now`) }}><option value="">Choose an agent</option>{a.agents.filter(g => !a.routes[g.id]).map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Line>}
    </Group>}
    {main && <Spending a={a} admin={admin} save={save} />}
    {(main || a.workflows.length > 0) && <Workflows a={a} admin={admin} save={save} />}
    {drop && <Confirm title={`Remove ${drop.name}?`} text={`${drop.hasKey ? 'Its key is deleted from this computer. ' : ''}Agents that use it stop working until you choose another model.`} button="Remove" done={() => void remove(drop)} close={() => setDrop(undefined)} />}
  </>
}

/** Nothing is saved until the service has answered. */
function Connect({ a, done, cancel }: { a: Ai; done: (s: Service, models: string[]) => Promise<void>; cancel?: () => void }) {
  const [at, setAt] = useState(''), [key, setKey] = useState(''), [name, setName] = useState(''), [url, setUrl] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const p = a.presets.find(x => x.name === at), other = at === 'other', group = (l: string, k: boolean) => <optgroup label={l}>{a.presets.filter(x => x.key === k).map(x => <option key={x.name} value={x.name}>{x.name.replace(' on this computer', '')}</option>)}</optgroup>
  const send = async () => {
    const s: Service = { id: newId('v'), kind: p?.kind ?? 'openai', name: p?.name ?? name.trim(), baseUrl: (p?.baseUrl ?? url.trim()) || undefined, key: key.trim() || undefined }
    setBusy(true); setError('')
    try { await done(s, await api<string[]>('/ai/check', 'POST', s)) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <form className="connect" onSubmit={e => { e.preventDefault(); if (!busy) void send() }}>
      <label className="field"><span>Service</span><select required value={at} onChange={e => { setAt(e.target.value); setError(''); setKey('') }}><option value="">Choose a service</option>{group('Online, with your own key', true)}{a.presets.some(x => !x.key) && group('On this computer, free and private', false)}<option value="other">Another service</option></select></label>
      {other && <><label className="field"><span>Name</span><input required value={name} onChange={e => setName(e.target.value)} /></label><label className="field"><span>Address</span><input required type="url" className="mono" placeholder="https://example.com/v1" value={url} onChange={e => setUrl(e.target.value)} /><small className="muted">It has to speak the OpenAI chat format, as most do.</small></label></>}
      {(p?.key || other) && <label className="field"><span>API key{other || p?.kind === 'anthropic' ? ' (optional)' : ''}</span><input type="password" autoComplete="off" required={p?.kind === 'openai'} value={key} onChange={e => setKey(e.target.value)} aria-describedby={error ? 'connect-error' : undefined} />{p?.kind === 'anthropic' && <small className="muted">Leave it empty to use a sign-in that is already on this computer.</small>}</label>}
      {at && <p className="small muted">{p && !p.key ? 'Designs stay on this computer. The model has to support tool calls.' : 'Agents send the parts of a project they work on to this service. Its own prices and data rules apply.'}</p>}
      {error && <p className="wrong" role="alert" id="connect-error">{error}</p>}
      <div className="row"><button className="primary" disabled={!at || busy}>{busy ? 'Connecting' : 'Connect'}</button>{cancel && <button type="button" className="bare" onClick={cancel}>Cancel</button>}</div>
    </form>
  )
}

function Spending({ a, admin, save }: { a: Ai; admin: boolean; save: Save }) {
  const t = a.usage.today, field = (k: keyof Limits, label: string, unit: string) => <span className="unit"><input type="number" min={k === 'maxTurns' ? 1 : 0} step={k === 'dailyUsd' ? 'any' : 1} aria-label={label} placeholder="No limit" key={String(a.limits[k])} defaultValue={a.limits[k] ?? ''} disabled={!admin} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} onBlur={e => { const v = e.target.value === '' ? (k === 'maxTurns' ? 30 : null) : +e.target.value; if (v !== a.limits[k]) void save({ limits: { ...a.limits, [k]: v } }) }} />{unit}</span>
  return (
    <Group title="Limits">
      <Line name="Spending per day" note={a.current && !a.current.priced ? `The price of ${a.current.model} is not known here, so this cannot stop it. Set a token limit instead.` : 'Agents stop when this is reached.'}>{field('dailyUsd', 'Dollars per day', 'US$')}</Line>
      <Line name="Tokens per day" note={`${(t.tokens ?? 0).toLocaleString('en')} used today${t.usd ? `, about $${t.usd.toFixed(2)}` : ''}.`}>{field('dailyTokens', 'Tokens per day', 'tokens')}</Line>
      <Line name="Steps per run" note="How many times an agent may act before it has to stop.">{field('maxTurns', 'Steps per run', 'steps')}</Line>
      {a.usage.rows.length > 0 && <details><summary>Use by day</summary><div className="scroll"><table><thead><tr><th>Day</th><th>Agent</th><th>Model</th><th className="right">Calls</th><th className="right">Tokens</th><th className="right">Cost</th></tr></thead><tbody>{a.usage.rows.slice(0, 30).map((r, i) => <tr key={i}><td>{r.day}</td><td>{a.agents.find(g => g.id === r.agent)?.name ?? r.agent}</td><td className="mono">{r.model}</td><td className="right num">{r.calls}</td><td className="right num">{(r.tin + r.tout).toLocaleString('en')}</td><td className="right num">{r.usd === null ? 'Unknown' : `$${r.usd.toFixed(3)}`}</td></tr>)}</tbody></table></div></details>}
    </Group>
  )
}

function Workflows({ a, admin, save }: { a: Ai; admin: boolean; save: Save }) {
  const [d, setD] = useState<Flow>(), step = (i: number, s: Partial<Flow['steps'][number]>) => setD({ ...d!, steps: d!.steps.map((x, k) => k === i ? { ...x, ...s } : x) }), names = (w: Flow) => w.steps.map(s => a.agents.find(g => g.id === s.agent)?.name ?? s.agent).join(', then ')
  return (
    <Group title="Workflows">
      {a.workflows.map(w => <Line key={w.id} name={w.name} note={w.description || names(w)}>{admin && <button className="bare" onClick={() => void save({ workflows: a.workflows.filter(x => x.id !== w.id) }, `${w.name} removed`)}>Remove</button>}</Line>)}
      <details><summary>{plural(a.builtinWorkflows.length, 'built-in workflow')}</summary>{a.builtinWorkflows.map(w => <Line key={w.id} name={w.name} note={<>{w.description}<br />{names(w)}</>} />)}</details>
      {admin && (d ? <form className="connect" onSubmit={e => { e.preventDefault(); void save({ workflows: [...a.workflows, d] }, 'Workflow saved').then(ok => { if (ok) setD(undefined) }) }}>
        <label className="field"><span>Name</span><input required autoFocus value={d.name} onChange={e => setD({ ...d, name: e.target.value })} /></label>
        <label className="field"><span>What it is for (optional)</span><input value={d.description} onChange={e => setD({ ...d, description: e.target.value })} /></label>
        {d.steps.map((s, i) => <div key={i} className="field"><span>Step {i + 1}</span><div className="row"><select className="grow" aria-label={`Agent for step ${i + 1}`} value={s.agent} onChange={e => step(i, { agent: e.target.value })}>{a.agents.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select>{d.steps.length > 1 && <button type="button" className="tool" aria-label={`Remove step ${i + 1}`} onClick={() => setD({ ...d, steps: d.steps.filter((_, k) => k !== i) })}><Icon n="close" /></button>}</div><textarea required rows={2} aria-label={`Instruction for step ${i + 1}`} placeholder="What this agent should do. {input} is replaced by your message." value={s.instruction} onChange={e => step(i, { instruction: e.target.value })} /></div>)}
        <div className="row"><button className="primary">Save workflow</button><button type="button" onClick={() => setD({ ...d, steps: [...d.steps, { agent: 'circuit', instruction: '' }] })}>Add a step</button><button type="button" className="bare" onClick={() => setD(undefined)}>Cancel</button></div>
      </form> : <Line name="Your own workflow" note="Agents that work one after another on the same draft. You approve once, at the end."><button onClick={() => setD({ id: newId('w'), name: '', description: '', steps: [{ agent: 'architect', instruction: '{input}' }] })}><Icon n="add" />New workflow</button></Line>)}
    </Group>
  )
}

function DevicesTab({ admin }: { admin: boolean }) {
  const hosted = use(s => s.hosted), tick = use(s => s.tick), [d, setD] = useState<Devices>(), [grant, setGrant] = useState(['read', 'approve']), [pair, setPair] = useState<{ code: string; expires: string; addresses: string[] }>()
  const load = () => attempt(async () => setD(await api('/devices')))
  useEffect(() => { if (admin) void load() }, [tick, admin])
  if (!admin) return <Group title="Devices"><Line name="Not available here" note="This device may not change settings." /></Group>
  if (!d) return <span className="skeleton" style={{ display: 'block', height: 160, maxWidth: 760 }} />
  return <>
    {!hosted && <Group id="phone" title="Phone" note="The Android app can reach this computer over your own network. The connection is encrypted.">
      <Line name={<label htmlFor="companion">Accept phones on this network</label>}><input id="companion" type="checkbox" checked={d.companion.on} onChange={e => void attempt(async () => { await api('/companion', 'POST', { on: e.target.checked }); setPair(undefined); await load() })} /></Line>
      {d.companion.on && <div className="connect">
        <fieldset><legend>The next phone may</legend>{['read', 'approve', 'edit', 'hardware'].map(s => <label key={s} className="check"><input type="checkbox" checked={grant.includes(s)} disabled={s === 'read'} onChange={() => setGrant(grant.includes(s) ? grant.filter(x => x !== s) : [...grant, s])} />{CAN[s]}</label>)}</fieldset>
        {pair && <div className="stack" role="status"><p>In the Android app, enter <strong className="mono">{pair.addresses[0] ?? 'this computer and port 7443'}</strong> and this code:</p><p className="pairing">{pair.code}</p><p className="small muted">It works once and expires at {new Date(pair.expires).toLocaleTimeString()}.{pair.addresses.length > 1 ? ` Other addresses: ${pair.addresses.slice(1).join(', ')}.` : ''}</p></div>}
        <div className="row"><button className={pair ? '' : 'primary'} onClick={() => void attempt(async () => setPair(await api('/pair/start', 'POST', { scopes: grant })))}>{pair ? 'New code' : 'Pair a phone'}</button></div>
      </div>}
    </Group>}
    <Group title="Signed in">
      {d.devices.map(x => <Line key={x.id} name={<>{x.device}{x.current && <span className="muted"> (this one)</span>}</>} note={<>{x.scopes.split(',').length === Object.keys(CAN).length ? 'Can do everything' : x.scopes.split(',').map(s => CAN[s]).join(', ')}<br />Seen {new Date(x.seen).toLocaleString()}</>}>{!x.current && <button className="bare" onClick={() => void attempt(async () => { await api(`/devices/${x.id}`, 'DELETE'); await load() })}>Remove</button>}</Line>)}
    </Group>
  </>
}
