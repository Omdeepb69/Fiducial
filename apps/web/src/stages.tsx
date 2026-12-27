import { set, use, type View } from './api.ts'
import { Icon } from './icons.tsx'

/** The six stages of a board, in the order an engineer works through them. Keys 1 to 6. */
export const STAGES: [id: View, name: string, icon: string][] = [['circuit', 'Schematic', 'circuit'], ['board', 'PCB', 'board'], ['body', '3D', 'cube'], ['code', 'Firmware', 'code'], ['test', 'Test', 'test'], ['make', 'Manufacture', 'order']]
const SAYS: Record<string, string> = { good: 'no problems', warn: 'things to look at', bad: 'errors' }
const worst = (l?: { severity: string }[]) => l?.some(f => f.severity === 'error') ? 'bad' : l?.some(f => f.severity === 'warning') ? 'warn' : ''

/** Each stage carries a mark only while something there needs attention. */
export function StageTabs() {
  const p = use(s => s.project)!, c = use(s => s.checks), view = use(s => s.view), placed = Object.values(p.components).some(q => q.board), open = c?.drc ? c.drc.total - c.drc.routed : 0, any = Object.keys(p.components).length > 0
  const mark: Partial<Record<View, string>> = !c || !any ? {} : { circuit: worst(c.erc), board: placed ? open ? 'warn' : worst(c.drc?.findings) : '', code: Object.keys(p.firmware.files).length ? worst(c.firmware.findings) : '', make: placed && !open && worst([...c.erc, ...(c.drc?.findings ?? [])]) !== 'bad' ? 'good' : '' }
  return <div className="stagetabs" role="tablist" aria-label="Stages">{STAGES.map(([v, n, i], k) => <button key={v} role="tab" aria-selected={v === view} aria-label={`${n}${mark[v] ? `, ${SAYS[mark[v]!]}` : ''}`} title={`${n} (${k + 1})`} onClick={() => set({ view: v })}><Icon n={i} /><span>{n}</span>{mark[v] && <i className={`dot ${mark[v]}`} />}</button>)}</div>
}
