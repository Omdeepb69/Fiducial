import type { Footprint, Project } from './types.ts'
import { bodyBox, placedBody } from './geometry.ts'

/** Nominal seated heights in mm for package families. Used only until a real 3D model is loaded, and always labelled as an estimate. */
const HEIGHTS: [RegExp, number][] = [
  [/_0402_/, 0.4], [/_0603_/, 0.5], [/_0805_/, 1.25], [/_1206_|_2512_/, 0.7], [/SOT-23/, 1.15], [/SOT-223/, 1.7], [/SOT-(143|363|563)/, 0.9], [/D_SOD/, 1.2], [/SOIC|SSOP|TSSOP/, 1.6], [/QFP/, 1.2], [/QFN|DFN|LGA|SON/, 0.85],
  [/^RF_Module/, 3.2], [/USB_C/, 3.3], [/JST_PH/, 5.5], [/JST/, 6], [/PinHeader/, 8.6], [/TerminalBlock/, 10], [/B3U/, 1.6], [/SW_PUSH|SW_Push/, 4.3], [/Buzzer/, 9.5], [/Crystal_SMD/, 0.8], [/SCD4x/, 6.5], [/SHT4x/, 0.55], [/WS2812/, 1.6], [/LED_/, 0.7], [/MountingHole|Fiducial|TestPoint/, 0],
]
export const estimatedHeight = (f: Footprint) => HEIGHTS.find(([r]) => r.test(f.id))?.[1] ?? 2
export interface Body { id: string; ref: string; x1: number; y1: number; x2: number; y2: number; height: number; side: 'F' | 'B'; footprint: string; model?: string; color: string }

export function bodies(p: Project, heights: Record<string, number> = {}): Body[] {
  return Object.values(p.components).filter(c => c.board && p.footprints[c.footprint]).map(c => {
    const f = p.footprints[c.footprint], b = placedBody(c, f, 0)
    return { id: c.id, ref: c.ref, x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2, height: heights[f.id] ?? estimatedHeight(f), side: c.board!.side, footprint: f.id, model: f.model3d, color: /^(Resistor|Package|RF_)/.test(f.id) ? '#24282a' : /^Capacitor/.test(f.id) ? '#b59a78' : /^(Connector_USB|Crystal)/.test(f.id) ? '#b9bcc0' : /^LED/.test(f.id) ? '#e8e4d0' : /^Connector|^Terminal/.test(f.id) ? '#d9d6c8' : '#3a3f42' }
  })
}
export interface Collision { a: string; b: string; detail: string }
export const boardThickness = (p: Project) => p.board.stack.reduce((s, l) => s + l.thickness, 0)
export interface EnclosureGeometry { inner: { x1: number; y1: number; x2: number; y2: number }; floor: number; boardBottom: number; boardTop: number; ceiling: number; height: number; split: number; cutouts: { ref: string; side: 'left' | 'right' | 'top' | 'bottom'; at: number; w: number; z: number; h: number }[]; posts: { x: number; y: number }[]; problems: Collision[] }

export function enclosureGeometry(p: Project, heights: Record<string, number> = {}): EnclosureGeometry {
  const e = p.enclosure, o = p.board.outline, B = bodies(p, heights), t = boardThickness(p), problems: Collision[] = []
  const inner = { x1: o.x - e.clearance, y1: o.y - e.clearance, x2: o.x + o.w + e.clearance, y2: o.y + o.h + e.clearance }, cutouts: EnclosureGeometry['cutouts'] = []
  const under = Math.max(0, ...B.filter(b => b.side === 'B').map(b => b.height), ...(Object.values(p.components).some(c => p.footprints[c.footprint]?.pads.some(q => q.type === 'thru')) ? [2] : []))
  const floor = e.wall, boardBottom = floor + Math.max(e.floorGap, under), boardTop = boardBottom + t, tall = Math.max(0, ...B.filter(b => b.side === 'F').map(b => b.height)), ceiling = boardTop + tall + e.headroom
  if (under > e.floorGap) problems.push({ a: 'Board', b: 'Floor', detail: `Parts and leads need ${under} mm under the board; the gap was raised from ${e.floorGap} mm.` })
  for (const b of B) {
    const conn = /^(Connector_USB|Connector_JST|TerminalBlock)|Horizontal/.test(b.footprint)
    if (conn) { const d = { left: b.x1 - o.x, right: o.x + o.w - b.x2, top: b.y1 - o.y, bottom: o.y + o.h - b.y2 }, side = (Object.keys(d) as (keyof typeof d)[]).sort((x, y) => d[x] - d[y])[0]; if (d[side] < 2) { const v = side === 'left' || side === 'right'; cutouts.push({ ref: b.ref, side, at: v ? (b.y1 + b.y2) / 2 : (b.x1 + b.x2) / 2, w: (v ? b.y2 - b.y1 : b.x2 - b.x1) + 1, z: boardTop - 0.3, h: b.height + 0.9 }); continue } problems.push({ a: b.ref, b: 'Wall', detail: `The connector sits ${d[side].toFixed(1)} mm inside the board edge, so a plug may not reach it.` }) }
    // Antennas and other overhanging parts push the walls outward.
    inner.x1 = Math.min(inner.x1, b.x1 - e.clearance); inner.y1 = Math.min(inner.y1, b.y1 - e.clearance); inner.x2 = Math.max(inner.x2, b.x2 + e.clearance); inner.y2 = Math.max(inner.y2, b.y2 + e.clearance)
  }
  for (const h of p.board.holes) for (const b of B) { const dx = Math.max(b.x1 - h.x, 0, h.x - b.x2), dy = Math.max(b.y1 - h.y, 0, h.y - b.y2); if (Math.hypot(dx, dy) < 3) problems.push({ a: b.ref, b: 'Screw', detail: `${Math.hypot(dx, dy).toFixed(1)} mm from a mounting hole; an M3 screw head needs 3 mm.` }) }
  const height = ceiling + e.wall
  return { inner, floor, boardBottom, boardTop, ceiling, height, split: Math.min(height - e.wall - 1, Math.max(boardTop + 1, e.wall + (height - e.wall) * e.split)), cutouts, posts: p.board.holes.map(h => ({ x: h.x, y: h.y })), problems }
}
void bodyBox
