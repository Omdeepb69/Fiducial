import { set, use, type TestMode } from './api.ts'
import { Logic, Serial, Virtual } from './bench.tsx'
import { Icon } from './icons.tsx'
import { Simulate } from './simulate.tsx'

const MODES: [id: TestMode, name: string, does: string, icon: string][] = [
  ['sim', 'Simulation', 'Run the circuit in ngspice', 'wave'], ['virtual', 'Virtual board', 'Run the program without hardware', 'chip'],
  ['serial', 'Serial port', 'Talk to a real board', 'plug'], ['logic', 'Logic signals', 'Decode a capture', 'probe'],
]
export function Test() {
  const p = use(s => s.project)!, scopes = use(s => s.scopes), hosted = use(s => s.hosted), ser = use(s => s.serialState), lines = use(s => s.serial), mode = use(s => s.test), now = MODES.find(m => m[0] === mode) ?? MODES[0]
  return (
    <div className="view split-view">
      <nav className="sections" aria-label="What to test with">{MODES.map(([k, n, d, i]) => <button key={k} aria-current={now[0] === k || undefined} title={d} onClick={() => set({ test: k })}><Icon n={i} />{n}</button>)}</nav>
      <div className="doc"><section className="docpart"><h2>{now[1]}</h2>
        {now[0] === 'sim' ? <Simulate /> : now[0] === 'virtual' ? <Virtual id={p.id} /> : now[0] === 'logic' ? <Logic id={p.id} /> : hosted ? <p className="empty">A hosted copy cannot reach your USB ports. Use the desktop app for this.</p> : <Serial can={scopes.includes('hardware')} state={ser} lines={lines} />}
      </section></div>
    </div>
  )
}
