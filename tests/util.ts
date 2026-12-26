import { PartLibrary } from '../packages/server/src/library.ts'
import { compose, interpretBrief } from '../packages/core/src/compose.ts'
import { applyOps, newProject, type Op } from '../packages/core/src/ops.ts'
import type { Project } from '../packages/core/src/types.ts'
export const lib = new PartLibrary(new URL('../data/library.sqlite', import.meta.url).pathname)
export const FLAGSHIP = 'Build me an ESP32-based environmental monitoring device with temperature, humidity, CO2 sensing, a small display, battery power and wireless connectivity.'
export const from = (text: string): Project => compose(interpretBrief(text).spec, lib).project
export function circuit(parts: [id: string, part: string, value: string, tolerance?: number][], nets: Record<string, [string, string][]>): Project {
  const ops: Op[] = parts.map(([id, part, value, tolerance]) => ({ op: 'add_component', part: lib.part(part)!, component: { id, ref: id, part, value, footprint: '', x: 0, y: 0, rot: 0, sheet: 'main', tolerance } }))
  for (const [net, pins] of Object.entries(nets)) ops.push({ op: 'connect', net, pins })
  return applyOps(newProject('Test'), ops)
}
