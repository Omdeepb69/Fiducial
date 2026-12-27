import { useState } from 'react'
import { use } from './api.ts'
import { Logic, Serial, Virtual } from './bench.tsx'
import { Simulate } from './simulate.tsx'

const MODES = [['sim', 'Simulation'], ['virtual', 'Virtual board'], ['serial', 'Serial port'], ['logic', 'Logic signals']] as const
export function Test() {
  const p = use(s => s.project)!, scopes = use(s => s.scopes), hosted = use(s => s.hosted), ser = use(s => s.serialState), lines = use(s => s.serial), [mode, setMode] = useState<(typeof MODES)[number][0]>('sim')
  return <div className="view pad"><div className="stack" style={{ gap: 22 }}><div className="row"><h2 className="grow big">Test</h2><div className="segments" role="group" aria-label="What to test with" style={{ flexWrap: 'wrap' }}>{MODES.map(([k, n]) => <button key={k} aria-pressed={mode === k} onClick={() => setMode(k)}>{n}</button>)}</div></div>{mode === 'sim' ? <Simulate /> : mode === 'serial' ? hosted ? <p className="empty">A hosted copy cannot reach your USB ports. Use the desktop app for this.</p> : <Serial can={scopes.includes('hardware')} state={ser} lines={lines} /> : mode === 'logic' ? <Logic id={p.id} /> : <Virtual id={p.id} />}</div></div>
}
