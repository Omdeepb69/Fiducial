import type { Project, Pt } from './types.ts'
import { copperLayers } from './ops.ts'
import { outlinePolygon } from './geometry.ts'

const q = (s: string) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ') + '"', n = (v: number) => String(+v.toFixed(4))
/** Stable ids, so exporting twice gives the same file. */
const uuid = (s: string) => { let a = 0x811c9dc5, h = ''; for (let k = 0; k < 4; k++) { for (const c of s + k) a = Math.imul(a ^ c.charCodeAt(0), 0x01000193) >>> 0; h += a.toString(16).padStart(8, '0') } return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}` }

/** Writes a KiCad 8 board file with the placement, copper, zones and nets. */
export function toKicadPcb(p: Project): string {
  const nets = ['', ...Object.values(p.nets).map(x => x.id)], num = new Map(nets.map((x, i) => [x, i])), name = (id: string) => p.nets[id]?.name ?? '', cu = copperLayers(p.board), o: string[] = []
  const at = (c: Pt, r = 0) => `(at ${n(c.x)} ${n(c.y)}${r ? ` ${n(r)}` : ''})`
  o.push(`(kicad_pcb (version 20240108) (generator "fiducial") (generator_version "0.1")`, `(general (thickness ${n(p.board.stack.reduce((s, l) => s + l.thickness, 0))}))`, '(paper "A4")', `(title_block (title ${q(p.name)}) (rev "${p.rev}"))`)
  o.push(`(layers ${cu.map((l, i) => `(${l === 'F.Cu' ? 0 : l === 'B.Cu' ? 31 : i} ${q(l)} signal)`).join(' ')} (34 "B.Paste" user) (35 "F.Paste" user) (36 "B.SilkS" user) (37 "F.SilkS" user) (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) (46 "B.CrtYd" user) (47 "F.CrtYd" user) (48 "B.Fab" user) (49 "F.Fab" user))`, `(setup (pad_to_mask_clearance ${p.board.rules.maskExpansion}))`)
  nets.forEach((id, i) => o.push(`(net ${i} ${q(name(id))})`))
  for (const c of Object.values(p.components)) {
    const f = p.footprints[c.footprint], b = c.board; if (!f || !b) continue
    // KiCad mirrors a back-side footprint by flipping its local Y axis.
    const back = b.side === 'B', S = back ? 'B' : 'F', flip = back ? -1 : 1, rot = ((b.rot + (back ? 180 : 0)) % 360 + 360) % 360
    const ly = (y: number) => n(y * flip), lay = (s: string) => q(`${S}.${s}`)
    o.push(`(footprint ${q(f.id)} (layer ${lay('Cu')}) (uuid "${uuid(c.id)}") ${at(b, rot)} (descr ${q(f.description)})`, `(property "Reference" ${q(c.ref)} (at 0 ${n(-(Math.abs(f.courtyard.y1) + 1) * flip)} ${n(rot)}) (layer ${lay('SilkS')}) (uuid "${uuid(c.id + 'r')}") (effects (font (size 0.8 0.8) (thickness 0.12))${back ? ' (justify mirror)' : ''}))`, `(property "Value" ${q(c.value)} (at 0 ${n((Math.abs(f.courtyard.y2) + 1) * flip)} ${n(rot)}) (layer ${lay('Fab')}) (uuid "${uuid(c.id + 'v')}") (effects (font (size 0.8 0.8) (thickness 0.12))${back ? ' (justify mirror)' : ''}))`, `(attr ${f.smd ? 'smd' : 'through_hole'}${c.dnp ? ' dnp' : ''})`)
    f.silk.forEach((l, i) => { const id = `(uuid "${uuid(c.id + 's' + i)}")`, st = `(stroke (width ${n(l.w)}) (type solid))`; o.push(l.k === 'line' ? `(fp_line (start ${n(l.x1)} ${ly(l.y1)}) (end ${n(l.x2)} ${ly(l.y2)}) ${st} (layer ${lay('SilkS')}) ${id})` : l.k === 'circle' ? `(fp_circle (center ${n(l.x)} ${ly(l.y)}) (end ${n(l.x + l.r)} ${ly(l.y)}) ${st} (fill none) (layer ${lay('SilkS')}) ${id})` : `(fp_poly (pts ${l.pts.map(k => `(xy ${n(k.x)} ${ly(k.y)})`).join(' ')}) ${st} (fill solid) (layer ${lay('SilkS')}) ${id})`) })
    f.pads.forEach((d, i) => {
      const net = Object.values(p.nets).find(x => x.pins.some(k => k[0] === c.id && k[1] === d.num)), pr = ((rot + (back ? -d.rot : d.rot)) % 360 + 360) % 360, th = d.type !== 'smd', shape = d.shape === 'custom' ? 'rect' : d.shape
      const layers = th ? `"*.Cu"${d.mask ? ' "*.Mask"' : ''}` : [lay('Cu'), d.paste && lay('Paste'), d.mask && lay('Mask')].filter(Boolean).join(' ')
      o.push(`(pad ${q(d.num)} ${d.type === 'thru' ? 'thru_hole' : d.type === 'npth' ? 'np_thru_hole' : 'smd'} ${shape} (at ${n(d.x)} ${ly(d.y)}${pr ? ` ${n(pr)}` : ''}) (size ${n(d.w)} ${n(d.h)})${d.drill ? ` (drill ${d.drill.w === d.drill.h ? n(d.drill.w) : `oval ${n(d.drill.w)} ${n(d.drill.h)}`})` : ''} (layers ${layers})${shape === 'roundrect' ? ` (roundrect_rratio ${n(d.rr ?? 0.25)})` : ''}${net ? ` (net ${num.get(net.id)} ${q(net.name)})` : ''} (uuid "${uuid(c.id + 'p' + i)}"))`)
    })
    if (f.model3d) o.push(`(model ${q(f.model3d)} (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))`)
    o.push(')')
  }
  const edge = outlinePolygon(p.board.outline); edge.forEach((a, i) => { const b = edge[(i + 1) % edge.length]; o.push(`(gr_line (start ${n(a.x)} ${n(a.y)}) (end ${n(b.x)} ${n(b.y)}) (stroke (width 0.05) (type default)) (layer "Edge.Cuts") (uuid "${uuid('edge' + i)}"))`) })
  p.board.holes.forEach((h, i) => o.push(`(gr_circle (center ${n(h.x)} ${n(h.y)}) (end ${n(h.x + h.d / 2)} ${n(h.y)}) (stroke (width 0.05) (type default)) (fill none) (layer "Edge.Cuts") (uuid "${uuid('hole' + i)}"))`))
  for (const t of p.board.tracks) t.pts.slice(1).forEach((b, i) => o.push(`(segment (start ${n(t.pts[i].x)} ${n(t.pts[i].y)}) (end ${n(b.x)} ${n(b.y)}) (width ${n(t.w)}) (layer ${q(t.layer)}) (net ${num.get(t.net) ?? 0}) (uuid "${uuid(t.id + i)}"))`))
  for (const v of p.board.vias) o.push(`(via (at ${n(v.x)} ${n(v.y)}) (size ${n(v.dia)}) (drill ${n(v.drill)}) (layers "F.Cu" "B.Cu") (net ${num.get(v.net) ?? 0}) (uuid "${uuid(v.id)}"))`)
  for (const z of p.board.zones) o.push(`(zone (net ${num.get(z.net) ?? 0}) (net_name ${q(name(z.net))}) (layer ${q(z.layer)}) (uuid "${uuid(z.id)}") (hatch edge 0.5) (priority ${z.priority}) (connect_pads (clearance ${n(z.clearance)})) (min_thickness ${n(z.minWidth)}) (fill yes (thermal_gap 0.3) (thermal_bridge_width 0.4)) (polygon (pts ${z.outline.map(k => `(xy ${n(k.x)} ${n(k.y)})`).join(' ')})))`)
  return o.join('\n') + '\n)\n'
}
