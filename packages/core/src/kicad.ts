import type { Footprint, FpLine, Gfx, Pad, PartDef, Pin, PinType, Provenance, Pt } from './types.ts'

export type SX = string | SX[]

/** S-expression reader for KiCad files. Strings are prefixed with \u0001 so quoted text never looks like a keyword. */
export function parseSexpr(src: string): SX[] {
  const root: SX[] = []
  const stack: SX[][] = [root]
  const n = src.length
  let i = 0
  while (i < n) {
    const c = src.charCodeAt(i)
    if (c === 40) { const l: SX[] = []; stack[stack.length - 1].push(l); stack.push(l); i++ }
    else if (c === 41) { stack.pop(); if (!stack.length) throw new Error('Unbalanced parenthesis'); i++ }
    else if (c === 34) {
      let s = ''; i++
      while (i < n && src[i] !== '"') { if (src[i] === '\\') { i++; s += src[i] === 'n' ? '\n' : src[i] } else s += src[i]; i++ }
      i++; stack[stack.length - 1].push(s)
    } else if (c <= 32) i++
    else { let j = i; while (j < n) { const d = src.charCodeAt(j); if (d <= 32 || d === 40 || d === 41) break; j++ } stack[stack.length - 1].push(src.slice(i, j)); i = j }
  }
  if (stack.length !== 1) throw new Error('Unexpected end of file')
  return root
}

const kids = (s: SX[], k: string) => s.filter((e): e is SX[] => Array.isArray(e) && e[0] === k)
const kid = (s: SX[], k: string) => s.find((e): e is SX[] => Array.isArray(e) && e[0] === k)
const num = (v: SX | undefined) => (typeof v === 'string' ? parseFloat(v) : NaN)
const str = (v: SX | undefined) => (typeof v === 'string' ? v : '')
const r4 = (v: number) => Math.round(v * 1e4) / 1e4

const PIN_TYPES: Record<string, PinType> = {
  input: 'input', output: 'output', bidirectional: 'bidirectional', tri_state: 'tri_state', passive: 'passive', free: 'free',
  unspecified: 'unspecified', power_in: 'power_in', power_out: 'power_out', open_collector: 'open_collector',
  open_emitter: 'open_emitter', no_connect: 'no_connect',
}

export function parseSymbolLib(lib: string, src: string, provenance: Provenance): PartDef[] {
  const root = parseSexpr(src)[0] as SX[]
  const syms = new Map<string, SX[]>()
  for (const s of kids(root, 'symbol')) syms.set(str(s[1]), s)
  const out: PartDef[] = []
  for (const [name, s] of syms) {
    const chain = [s]
    let ext = kid(s, 'extends')
    while (ext) { const p = syms.get(str(ext[1])); if (!p) break; chain.push(p); ext = kid(p, 'extends') }
    const props: Record<string, string> = {}
    for (const c of [...chain].reverse()) for (const p of kids(c, 'property')) props[str(p[1])] = str(p[2])
    const body = chain[chain.length - 1]
    const { pins, gfx } = readUnits(kids(body, 'symbol'))
    out.push({
      id: `${lib}:${name}`, lib, name,
      prefix: (props.Reference || 'U').replace(/^#/, '#'),
      description: props.Description || '', keywords: props.ki_keywords || '',
      datasheet: /^https?:/.test(props.Datasheet || '') ? props.Datasheet : '',
      footprint: props.Footprint || '',
      fpFilters: (props.ki_fp_filters || '').split(/\s+/).filter(Boolean),
      pins, gfx, ...(chain.some(c => kid(c, 'power')) ? { power: true } : {}), provenance,
    })
  }
  return out
}

/** Multi-unit symbols are stacked vertically into one drawing so every pin stays reachable. */
function readUnits(units: SX[][]): { pins: Pin[]; gfx: Gfx[] } {
  const groups = new Map<number, { pins: Pin[]; gfx: Gfx[] }>()
  for (const u of units) {
    const m = /_(\d+)_(\d+)$/.exec(str(u[1]))
    if (!m || +m[2] > 1) continue
    const g = groups.get(+m[1]) ?? { pins: [], gfx: [] }
    groups.set(+m[1], g)
    for (const p of kids(u, 'pin')) {
      const at = kid(p, 'at')!
      const ang = ((num(at[3]) || 0) + 360) % 360
      g.pins.push({
        num: str(kid(p, 'number')?.[1]), name: str(kid(p, 'name')?.[1]).replace(/^~$/, ''),
        type: PIN_TYPES[str(p[1])] ?? 'unspecified', x: r4(num(at[1])), y: r4(-num(at[2])),
        dir: ((360 - ang) % 360) as Pin['dir'], len: num(kid(p, 'length')?.[1]) || 0,
        ...(p.includes('hide') || str(kid(p, 'hide')?.[1]) === 'yes' ? { hidden: true } : {}),
        ...(kids(p, 'alternate').length ? { alt: kids(p, 'alternate').map(a => str(a[1])) } : {}),
      })
    }
    for (const e of u) {
      if (!Array.isArray(e)) continue
      const fill = ['background', 'outline'].includes(str(kid(kid(e, 'fill') ?? [], 'type')?.[1]))
      const P = (k: string): Pt => { const q = kid(e, k)!; return { x: r4(num(q[1])), y: r4(-num(q[2])) } }
      if (e[0] === 'rectangle') { const a = P('start'), b = P('end'); g.gfx.push({ k: 'rect', x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y), fill }) }
      else if (e[0] === 'polyline') g.gfx.push({ k: 'poly', pts: kids(kid(e, 'pts')!, 'xy').map(q => ({ x: r4(num(q[1])), y: r4(-num(q[2])) })), fill })
      else if (e[0] === 'circle') { const c = P('center'); g.gfx.push({ k: 'circle', ...c, r: num(kid(e, 'radius')?.[1]), fill }) }
      else if (e[0] === 'arc' && kid(e, 'mid')) g.gfx.push({ k: 'arc', a: P('start'), m: P('mid'), b: P('end') })
      else if (e[0] === 'text') { const at = kid(e, 'at')!; g.gfx.push({ k: 'text', x: r4(num(at[1])), y: r4(-num(at[2])), s: str(e[1]), size: num(kid(kid(kid(e, 'effects') ?? [], 'font') ?? [], 'size')?.[1]) || 1.27 }) }
    }
  }
  const common = groups.get(0) ?? { pins: [], gfx: [] }
  const ids = [...groups.keys()].filter(k => k > 0).sort((a, b) => a - b)
  if (!ids.length) return common
  const pins: Pin[] = [], gfx: Gfx[] = []
  let cursor = 0
  ids.forEach((id, i) => {
    const g = groups.get(id)!
    const up = [...common.pins, ...g.pins], ug = [...common.gfx, ...g.gfx]
    const ys = [...up.map(p => p.y), ...ug.flatMap(gfxYs)]
    const top = Math.min(...ys, 0), bot = Math.max(...ys, 0)
    const dy = i === 0 ? 0 : Math.ceil((cursor - top) / 2.54) * 2.54
    cursor = bot + dy + 5.08
    for (const p of up) if (!pins.some(q => q.num === p.num)) pins.push({ ...p, y: r4(p.y + dy) })
    for (const x of ug) gfx.push(shift(x, dy))
  })
  return { pins, gfx }
}

const gfxYs = (g: Gfx): number[] => g.k === 'rect' ? [g.y1, g.y2] : g.k === 'poly' ? g.pts.map(p => p.y) : g.k === 'circle' ? [g.y - g.r, g.y + g.r] : g.k === 'arc' ? [g.a.y, g.m.y, g.b.y] : [g.y]
function shift(g: Gfx, dy: number): Gfx {
  if (!dy) return g
  const s = (p: Pt) => ({ x: p.x, y: r4(p.y + dy) })
  if (g.k === 'rect') return { ...g, y1: r4(g.y1 + dy), y2: r4(g.y2 + dy) }
  if (g.k === 'poly') return { ...g, pts: g.pts.map(s) }
  if (g.k === 'arc') return { ...g, a: s(g.a), m: s(g.m), b: s(g.b) }
  return { ...g, y: r4(g.y + dy) }
}

export function parseFootprint(id: string, src: string, provenance: Provenance): Footprint {
  const f = parseSexpr(src)[0] as SX[]
  const pads: Pad[] = []
  for (const p of kids(f, 'pad')) {
    const at = kid(p, 'at')!, size = kid(p, 'size')!, drill = kid(p, 'drill')
    const layers = (kid(p, 'layers') ?? []).slice(1).map(str)
    const kind = str(p[2]), shape = str(p[3])
    const onCu = layers.some(l => /Cu$/.test(l))
    const type: Pad['type'] = kind === 'np_thru_hole' ? 'npth' : kind === 'thru_hole' ? 'thru' : 'smd'
    let d: Pad['drill']
    if (drill) { const oval = drill[1] === 'oval'; const a = num(drill[oval ? 2 : 1]); if (a > 0) { const b = oval ? num(drill[3]) : a; d = { w: a, h: Number.isFinite(b) ? b : a } } }
    let w = num(size[1]), h = num(size[2]), x = num(at[1]), y = num(at[2])
    const rot = num(at[3]) || 0
    let outShape: Pad['shape'] = shape === 'trapezoid' ? 'rect' : (shape as Pad['shape'])
    if (shape === 'custom') {
      // The custom outline is reduced to its bounding box, which is conservative for clearance.
      const xy: Pt[] = [{ x: -w / 2, y: -h / 2 }, { x: w / 2, y: h / 2 }]
      for (const g of kids(kid(p, 'primitives') ?? [], 'gr_poly')) for (const q of kids(kid(g, 'pts')!, 'xy')) xy.push({ x: num(q[1]), y: num(q[2]) })
      const x1 = Math.min(...xy.map(q => q.x)), x2 = Math.max(...xy.map(q => q.x)), y1 = Math.min(...xy.map(q => q.y)), y2 = Math.max(...xy.map(q => q.y))
      const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, a = -rot * Math.PI / 180
      x += cx * Math.cos(a) - cy * Math.sin(a); y += cx * Math.sin(a) + cy * Math.cos(a)
      w = x2 - x1; h = y2 - y1; outShape = 'rect'
    }
    if (!onCu && type === 'smd') { if (!layers.some(l => /Paste/.test(l))) continue }
    pads.push({
      num: onCu || type !== 'smd' ? str(p[1]) : '', type, shape: outShape, x: r4(x), y: r4(y), rot, w: r4(w), h: r4(h),
      ...(shape === 'roundrect' ? { rr: num(kid(p, 'roundrect_rratio')?.[1]) || 0.25 } : {}), ...(d ? { drill: d } : {}),
      side: type !== 'smd' ? '*' : layers.some(l => l.startsWith('B.')) ? 'B' : 'F',
      paste: layers.some(l => /Paste$/.test(l)), mask: layers.some(l => /Mask$/.test(l)),
      ...(!onCu && type === 'smd' ? { mask: false } : {}),
    })
  }
  const silk: FpLine[] = [], fab: FpLine[] = []
  const cy = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity }
  const grow = (x: number, y: number) => { cy.x1 = Math.min(cy.x1, x); cy.y1 = Math.min(cy.y1, y); cy.x2 = Math.max(cy.x2, x); cy.y2 = Math.max(cy.y2, y) }
  for (const e of f) {
    if (!Array.isArray(e) || !/^fp_(line|rect|circle|poly|arc)$/.test(str(e[0]))) continue
    const layer = str(kid(e, 'layer')?.[1])
    const w = num(kid(kid(e, 'stroke') ?? [], 'width')?.[1]) || num(kid(e, 'width')?.[1]) || 0.12
    const P = (k: string): Pt => { const q = kid(e, k); return { x: num(q?.[1]), y: num(q?.[2]) } }
    const shapes: FpLine[] = []
    if (e[0] === 'fp_line') { const a = P('start'), b = P('end'); shapes.push({ k: 'line', x1: a.x, y1: a.y, x2: b.x, y2: b.y, w }) }
    else if (e[0] === 'fp_rect') { const a = P('start'), b = P('end'); shapes.push({ k: 'poly', w, pts: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }] }) }
    else if (e[0] === 'fp_circle') { const c = P('center'), q = P('end'); shapes.push({ k: 'circle', ...c, r: Math.hypot(q.x - c.x, q.y - c.y), w }) }
    else if (e[0] === 'fp_poly') shapes.push({ k: 'poly', w, pts: kids(kid(e, 'pts') ?? [], 'xy').map(q => ({ x: num(q[1]), y: num(q[2]) })) })
    else { const a = P('start'), m = P('mid'), b = P('end'); shapes.push({ k: 'line', x1: a.x, y1: a.y, x2: m.x, y2: m.y, w }, { k: 'line', x1: m.x, y1: m.y, x2: b.x, y2: b.y, w }) }
    for (const s of shapes) {
      if (/CrtYd$/.test(layer)) { if (s.k === 'line') { grow(s.x1, s.y1); grow(s.x2, s.y2) } else if (s.k === 'circle') { grow(s.x - s.r, s.y - s.r); grow(s.x + s.r, s.y + s.r) } else s.pts.forEach(q => grow(q.x, q.y)) }
      else if (layer === 'F.SilkS') silk.push(s)
      else if (layer === 'F.Fab') fab.push(s)
    }
  }
  if (!Number.isFinite(cy.x1)) { for (const p of pads) { const d = Math.max(p.w, p.h) / 2 + 0.25; grow(p.x - d, p.y - d); grow(p.x + d, p.y + d) } if (!pads.length) grow(-1, -1), grow(1, 1) }
  const model = kid(f, 'model')
  return {
    id, description: str(kid(f, 'descr')?.[1]), pads, silk, fab, courtyard: cy,
    ...(model ? { model3d: str(model[1]) } : {}), smd: str((kid(f, 'attr') ?? [])[1]) === 'smd' || pads.every(p => p.type === 'smd'), provenance,
  }
}
