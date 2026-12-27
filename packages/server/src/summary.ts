import type { Project } from '../../core/src/types.ts'
import { copperLayers } from '../../core/src/ops.ts'
import { runErc } from '../../core/src/erc.ts'
import { firmwareDrift } from '../../core/src/firmware.ts'
import { boardPrims, schematicPrims, type Scene } from '../../core/src/scene.ts'

export type Stage = 'empty' | 'schematic' | 'placing' | 'routing' | 'errors' | 'ready'
/** What a project card shows. Every value is read from the design, never estimated. */
export interface Summary {
  id: string; rev: number; stage: Stage; chip: string
  parts: number; placed: number; nets: number; layers: number; files: number
  size?: { w: number; h: number }
  /** Where the outline starts in the picture's coordinates. Parts can stick out past it. */
  origin?: { x: number; y: number }
  /** False while the layout rules have not run yet: then routed, errors and stage are not final. */
  checked: boolean
  routed: number; total: number; errors: number; warnings: number
  picture?: { kind: 'board' | 'circuit'; scene: Scene }
}
export interface LayoutResult { findings: { severity: string }[]; routed: number; total: number }

/** The controller if there is one, otherwise the chip with the most pins. */
export function mainChip(p: Project): string {
  const parts = Object.values(p.components), mcu = parts.find(c => /^(RF_Module:ESP|MCU_)/.test(c.part))
  if (mcu) return p.parts[mcu.part]?.name ?? mcu.value
  const chips = parts.filter(c => p.parts[c.part]?.prefix === 'U').sort((a, b) => p.parts[b.part].pins.length - p.parts[a.part].pins.length)
  return chips[0]?.value ?? ''
}

export function summarize(p: Project, layout?: LayoutResult): Summary {
  const parts = Object.values(p.components), fitted = parts.filter(c => c.footprint && !c.dnp), placed = parts.filter(c => c.board).length
  const findings = [...runErc(p), ...firmwareDrift(p).findings, ...(layout?.findings ?? [])], count = (s: string) => findings.filter(f => f.severity === s).length
  const errors = count('error'), open = layout ? layout.total - layout.routed : 0
  const stage: Stage = !parts.length ? 'empty' : !placed ? 'schematic' : fitted.some(c => !c.board) ? 'placing' : open ? 'routing' : errors ? 'errors' : 'ready'
  const picture = !parts.length ? undefined : placed ? { kind: 'board' as const, scene: boardPrims(p) } : { kind: 'circuit' as const, scene: schematicPrims(p, 'main') }
  return {
    id: p.id, rev: p.rev, stage, chip: mainChip(p), parts: parts.length, placed, nets: Object.keys(p.nets).length, layers: copperLayers(p.board).length, files: Object.keys(p.firmware.files).length,
    size: placed ? { w: p.board.outline.w, h: p.board.outline.h } : undefined, origin: placed ? { x: p.board.outline.x, y: p.board.outline.y } : undefined, checked: !!layout || !placed, routed: layout?.routed ?? 0, total: layout?.total ?? 0, errors, warnings: count('warning'), picture,
  }
}
