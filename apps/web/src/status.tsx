import { copperLayers } from '../../../packages/core/src/ops.ts'
import { select, set, use } from './api.ts'
import { active } from './draw.tsx'
import { Icon } from './icons.tsx'

const GRIDS = [0.05, 0.1, 0.25, 0.5, 1, 1.27, 2.54]
/** One quiet line along the bottom: what the rules say, what the board measures, where the pointer is. */
export function StatusBar() {
  const p = use(s => s.project)!, c = use(s => s.checks), job = use(s => s.job), online = use(s => s.online), unit = use(s => s.unit), grid = use(s => s.grid), view = use(s => s.view), second = use(s => s.second)
  const all = [...(c?.erc ?? []), ...(c?.drc?.findings ?? []), ...(c?.firmware.findings ?? [])], errors = all.filter(f => f.severity === 'error').length, rest = all.length - errors, placed = Object.values(p.components).some(x => x.board), O = p.board.outline, canvas = [view, second].some(v => v === 'circuit' || v === 'board')
  const setGrid = (n: number) => { localStorage.grid = String(n); set({ grid: n }) }, flip = () => { const u = unit === 'mm' ? 'mil' : 'mm'; localStorage.unit = u; set({ unit: u }) }
  return (
    <footer className="statusbar" aria-label="Status">
      <button onClick={() => { select({}); set({ side: 'inspect' }) }} title="Show what the checks found" aria-live="polite">{!c ? <><i className="dot hollow" />Checking</> : all.length ? <><i className={`dot ${errors ? 'bad' : 'hollow'}`} />{errors} {errors === 1 ? 'error' : 'errors'}<i className={`dot ${rest ? 'warn' : 'hollow'}`} style={{ marginLeft: 6 }} />{rest} to look at</> : <><i className="dot good" />No problems</>}</button>
      {c?.drc && <span className="wide">{c.drc.routed} of {c.drc.total} links routed</span>}
      {placed && <span className="wide num">{+O.w.toFixed(2)} × {+O.h.toFixed(2)} mm, {copperLayers(p.board).length} layers</span>}
      {job && <span className="job" role="progressbar" aria-label={job.title} aria-valuenow={job.done} aria-valuemax={job.total || 100}><span className="gauge"><i style={{ width: job.total ? `${Math.max(4, 100 * job.done / job.total)}%` : '30%' }} /></span>{job.title}{job.total ? ` ${job.done}/${job.total}` : ''}</span>}
      <span className="grow" />
      {!online && <span role="status"><i className="dot warn" />Offline, reconnecting</span>}
      <span className="num wide" title="Revision">Rev {p.rev}</span>
      {canvas && <>
        <span className="num pointer" title="Pointer position"><Icon n="select" size={12} /><span id="status-cursor">0, 0</span></span>
        <label className="wide" title="Placement and routing grid">Grid<select aria-label="Grid" className="num" value={grid} onChange={e => setGrid(+e.target.value)}>{[...new Set([...GRIDS, grid])].sort((a, b) => a - b).map(g => <option key={g} value={g}>{g} mm</option>)}</select></label>
        <button className="num" onClick={flip} title="Switch between millimetres and mils" aria-label={`Unit: ${unit}`}>{unit}</button>
        <button className="num" onClick={() => { active.view = view; dispatchEvent(new CustomEvent('fiducial-zoom', { detail: 'fit' })) }} title="Zoom. 100% is real size. Click to fit, F" aria-label="Fit the drawing to the view"><span id="status-zoom">100%</span></button>
      </>}
    </footer>
  )
}
