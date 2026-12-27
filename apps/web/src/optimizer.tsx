import { useEffect, useMemo, useRef, useState } from 'react'
import { score, type Goal, type Measure } from '../../../packages/core/src/command.ts'
import { boardPrims, type Scene } from '../../../packages/core/src/scene.ts'
import type { Op } from '../../../packages/core/src/ops.ts'
import { api, canEdit, edit, get, len, set, toast, use } from './api.ts'
import { Still } from './draw.tsx'
import { Icon } from './icons.tsx'

interface Variant { n: number; ops: Op[]; measure: Measure; scene: Scene; rev: number; score: number }
const GOALS: [Goal, string, string][] = [['small', 'Smaller', 'Smallest'], ['short', 'Less copper', 'Shortest copper'], ['vias', 'Fewer vias', 'Fewest vias'], ['cool', 'Cooler', 'Coolest']]
const value = (m: Measure, g: Goal) => g === 'small' ? m.area : g === 'short' ? m.copper : g === 'vias' ? m.vias : m.hottest
const difference = (m: Measure, now: Measure, g: Goal) => { const a = value(m, g), b = value(now, g), d = a - b; if (Math.abs(d) < 0.05) return 'The same'; if (g === 'vias') return `${Math.abs(d)} ${d < 0 ? 'fewer' : 'more'}`; if (g === 'cool') return `${Math.abs(d).toFixed(1)} °C ${d < 0 ? 'cooler' : 'hotter'}`; return `${Math.abs(100 * d / b).toFixed(0)}% ${d < 0 ? g === 'small' ? 'smaller' : 'shorter' : g === 'small' ? 'bigger' : 'longer'}` }
const ROUND = 5, SHOWN = 7
/** Real, complete layouts side by side, all drawn at one scale, with the same measurements under each. */
export function Optimizer({ goal }: { goal: Goal }) {
  const p = use(s => s.project)!, can = use(canEdit), [now, setNow] = useState<Measure>(), [list, setList] = useState<Variant[]>([]), [left, setLeft] = useState(0), [tried, setTried] = useState(0), life = useRef(0), next = useRef(0), box = useRef<HTMLDivElement>(null), mask = p.board.mask ?? 'green', mine = useMemo(() => boardPrims(p, []), [p])
  const search = async () => { const me = life.current, jobs = Array.from({ length: ROUND }, () => next.current++); setLeft(v => v + ROUND); const one = async () => { while (jobs.length && life.current === me) { const n = jobs.shift()!; try { const v = await api<Variant>(`/projects/${p.id}/variant`, 'POST', { goal, n }); if (life.current === me) setList(l => [...l, v].sort((a, b) => a.score - b.score)) } catch { /* a layout that ran out of time is not shown */ } if (life.current === me) { setLeft(v => v - 1); setTried(v => v + 1) } } }; await Promise.all([one(), one(), one()]) }
  useEffect(() => { life.current++; next.current = 0; setList([]); setLeft(0); setTried(0); void search(); return () => { life.current++ } }, [goal])
  useEffect(() => { let on = true; void api<Measure>(`/projects/${p.id}/measure`).then(m => { if (on) setNow(m) }).catch(() => {}); return () => { on = false } }, [p.rev])
  useEffect(() => { const back = document.activeElement as HTMLElement | null; box.current?.focus(); const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); set({ goal: undefined }) } }; addEventListener('keydown', k, true); return () => { removeEventListener('keydown', k, true); back?.focus?.() } }, [])
  const clean = (m: Measure) => !m.open && !m.errors, best = list[0], beats = !!best && !!now && clean(best.measure) && best.score < score(now, goal), big = Math.max(now?.w ?? 40, now?.h ?? 40, ...list.slice(0, SHOWN).map(v => Math.max(v.measure.w, v.measure.h * 1.2))), k = Math.min(4.6, Math.min(190, innerWidth - 116) / big)
  const use1 = (v: Variant) => { if (get().project?.rev !== v.rev) { toast('The design changed while these were made, so here are new ones.', true); life.current++; next.current = 0; setList([]); setLeft(0); setTried(0); void search(); return } edit(v.ops, `Chose a layout: ${v.measure.w} × ${v.measure.h} mm, ${v.measure.copper.toFixed(0)} mm of copper, ${v.measure.vias} vias`); set({ goal: undefined, replay: Date.now() }) }
  const rows = (m: Measure): [Goal | '', string, string][] => [['small', 'Size', `${len(m.w, 1)} × ${len(m.h, 1)}`], ['short', 'Copper', `${m.copper.toFixed(0)} mm`], ['vias', 'Vias', String(m.vias)], ['cool', 'Hottest', `${m.hottest.toFixed(1)} °C`]]
  const facts = (m: Measure) => <dl>{rows(m).map(([g, n, v]) => <div key={n} className={g === goal ? 'aim' : ''}><dt>{n}</dt><dd className="num">{v}</dd></div>)}</dl>
  const title = (m: Measure) => !clean(m) ? m.open ? `${m.open} ${m.open === 1 ? 'link' : 'links'} still open` : `${m.errors} rule ${m.errors === 1 ? 'error' : 'errors'}` : now ? difference(m, now, goal) : 'All links routed'
  return (
    <div className="variants" ref={box} tabIndex={-1} role="dialog" aria-label="Compare layouts" onPointerDown={e => e.stopPropagation()}>
      <header><h2>Compare layouts</h2><div className="segments goals" role="group" aria-label="What to improve">{GOALS.map(([g, n]) => <button key={g} aria-pressed={g === goal} onClick={() => set({ goal: g })}>{n}</button>)}</div><span className="grow" /><button className="tool" aria-label="Close" onClick={() => set({ goal: undefined })}><Icon n="close" /></button></header>
      <div className="cells">
        <article className="cell now"><div className="pic">{mine.hits.length ? <Still scene={mine} k={k} mask={mask} label="The board as it is now" /> : <span className="small muted">Not placed</span>}</div><h3>Now<span className="small muted">{now && !clean(now) ? now.open ? `${now.open} open` : `${now.errors} errors` : 'Your board'}</span></h3>{now && mine.hits.length > 0 && facts(now)}</article>
        {list.slice(0, SHOWN).map((v, i) => { const top = i === 0 && beats; return <article key={v.n} className={`cell ${top ? 'best' : ''}`}><div className="pic"><Still scene={v.scene} k={k} mask={mask} label={`Layout ${v.n + 1}, ${v.measure.w} by ${v.measure.h} millimetres`} /></div><h3>{title(v.measure)}{top && <span className="tag">{GOALS.find(g => g[0] === goal)![2]}</span>}</h3>{facts(v.measure)}<button className={top ? 'primary' : ''} disabled={!can} onClick={() => use1(v)}>Use this one</button></article> })}
        {Array.from({ length: Math.max(0, Math.min(left, SHOWN - list.length)) }, (_, i) => <div className="cell" key={'w' + i} aria-hidden="true"><div className="pic"><span className="skeleton" style={{ width: 96, height: 72 }} /></div><h3 className="muted">Placing and routing</h3></div>)}
      </div>
      <footer><button className={beats ? '' : 'primary'} disabled={left > 0} onClick={() => void search()}>{left ? `Making ${left} more` : 'Keep searching'}</button><p className="small muted" role="status">{left && !list.length ? 'Each one is a full layout: parts placed, copper routed, rules checked.' : `${tried} made${now && !left && !beats ? '. None of them beats what you have' : ''}. Every number is measured on the finished layout. Heat is an estimate at 25 °C.`}</p></footer>
    </div>
  )
}
