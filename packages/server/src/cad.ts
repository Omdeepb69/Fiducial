import type { Project } from '../../core/src/types.ts'
import { bodies, boardThickness, enclosureGeometry, type EnclosureGeometry } from '../../core/src/bodies.ts'
import { outlinePolygon } from '../../core/src/geometry.ts'

let ready: Promise<typeof import('replicad')> | undefined
function kernel() {
  ready ??= (async () => {
    const [{ default: init }, R, { readFileSync }, { createRequire }] = await Promise.all([import('replicad-opencascadejs'), import('replicad'), import('node:fs'), import('node:module')])
    const wasmBinary = readFileSync(process.env.FIDUCIAL_OCC_WASM ?? createRequire(import.meta.url).resolve('replicad-opencascadejs/wasm'))
    R.setOC(await (init as unknown as (o: object) => Promise<never>)({ wasmBinary }))
    return R
  })()
  return ready
}
export interface CadMesh { name: string; positions: number[]; normals: number[]; indices: number[] }
export interface CadResult { geometry: EnclosureGeometry; meshes: CadMesh[]; volumeCm3: Record<string, number>; file?: Uint8Array }

/** Two-piece enclosure cut from the board it has to fit. Board coordinates have Y down; the solid flips Y so exports are not mirrored. */
export async function enclosure(p: Project, heights: Record<string, number>, want?: 'stl-base' | 'stl-lid' | 'step'): Promise<CadResult> {
  const R = await kernel(), g = enclosureGeometry(p, heights), e = p.enclosure, i = g.inner, W = i.x2 - i.x1, H = i.y2 - i.y1, cx = (i.x1 + i.x2) / 2, cy = -(i.y1 + i.y2) / 2
  type S = ReturnType<typeof R.makeBaseBox>
  const slab = (w: number, h: number, r: number, z: number, t: number) => (R.drawRoundedRectangle(w, h, Math.max(0.2, r)).sketchOnPlane('XY', z) as unknown as { extrude(d: number): S }).extrude(t).translate([cx, cy, 0]) as S
  const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) => R.makeBox([x1, y1, z1], [x2, y2, z2]) as unknown as S
  const ro = e.radius + e.wall
  let base = slab(W + 2 * e.wall, H + 2 * e.wall, ro, 0, g.split).cut(slab(W, H, e.radius, e.wall, g.split)) as S
  let lid = slab(W + 2 * e.wall, H + 2 * e.wall, ro, g.split, g.height - g.split).cut(slab(W, H, e.radius, g.split - 1, g.ceiling - g.split + 1)) as S
  const lip = slab(W - 0.3, H - 0.3, e.radius - 0.15, g.split - 1.8, 2.8).cut(slab(W - 0.3 - 2, H - 0.3 - 2, Math.max(0.3, e.radius - 1.15), g.split - 2, 4)) as S
  lid = lid.fuse(lip) as S
  for (const q of g.posts) { const post = (R.makeCylinder(3, g.boardBottom - e.wall + 0.2, [q.x, -q.y, e.wall - 0.2]) as unknown as S).cut(R.makeCylinder(1.25, g.boardBottom, [q.x, -q.y, e.wall * 0.6]) as never) as S; base = base.fuse(post) as S }
  for (const c of g.cutouts) {
    const a = c.at, h = c.w / 2, far = 4 * e.wall + 20, b = c.side === 'left' ? box(i.x1 - far, -a - h, c.z, i.x1 + 1.2, -a + h, c.z + c.h) : c.side === 'right' ? box(i.x2 - 1.2, -a - h, c.z, i.x2 + far, -a + h, c.z + c.h) : c.side === 'top' ? box(a - h, -i.y1 - 1.2, c.z, a + h, -i.y1 + far, c.z + c.h) : box(a - h, -i.y2 - far, c.z, a + h, -i.y2 + 1.2, c.z + c.h)
    base = base.cut(b) as S; lid = lid.cut(b) as S
  }
  if (e.vents) for (const b of bodies(p, heights)) { const c = p.components[b.id]; if (!/temperature|co2|regulator|pressure/i.test(c.block ?? '') || p.parts[c.part].prefix !== 'U') continue; const x = (b.x1 + b.x2) / 2, y = -(b.y1 + b.y2) / 2; for (let k = -2; k <= 2; k++) { const vx = x + k * 2.6; if (vx - 0.7 < i.x1 + 1 || vx + 0.7 > i.x2 - 1) continue; lid = lid.cut(box(vx - 0.7, Math.max(-i.y2 + 1, y - 5), g.ceiling - 0.5, vx + 0.7, Math.min(-i.y1 - 1, y + 5), g.height + 1)) as S } }
  const mesh = (name: string, s: S): CadMesh => { const m = (s as unknown as { mesh(o: object): { vertices: number[]; normals: number[]; triangles: number[] } }).mesh({ tolerance: 0.08, angularTolerance: 12 }); return { name, positions: Array.from(m.vertices, v => Math.round(v * 1e4) / 1e4), normals: Array.from(m.normals, v => Math.round(v * 1e3) / 1e3), indices: Array.from(m.triangles) } }
  const out: CadResult = { geometry: g, meshes: want ? [] : [mesh('base', base), mesh('lid', lid)], volumeCm3: { base: R.measureVolume(base as never) / 1000, lid: R.measureVolume(lid as never) / 1000 } }
  if (want) {
    let blob: Blob
    if (want === 'step') {
      const o = p.board.outline, poly = outlinePolygon(o, 0, 6); void poly
      let pcb = (R.drawRoundedRectangle(o.w, o.h, o.r).sketchOnPlane('XY', g.boardBottom) as unknown as { extrude(d: number): S }).extrude(boardThickness(p)).translate([o.x + o.w / 2, -(o.y + o.h / 2), 0]) as S
      for (const h of p.board.holes) pcb = pcb.cut(R.makeCylinder(h.d / 2, g.boardTop + 2, [h.x, -h.y, 0]) as never) as S
      blob = R.exportSTEP([{ shape: base, name: 'base', color: e.color }, { shape: lid, name: 'lid', color: e.color }, { shape: pcb, name: 'board', color: '#1f5b45' }, ...bodies(p, heights).filter(b => b.height > 0).map(b => { const z = b.side === 'F' ? g.boardTop : g.boardBottom - b.height; return { shape: box(b.x1, -b.y2, z, b.x2, -b.y1, z + b.height), name: b.ref, color: b.color } })] as never)
    } else blob = (want === 'stl-base' ? base : lid as unknown as { blobSTL(o: object): Blob } & S as never as { blobSTL(o: object): Blob }).blobSTL({ tolerance: 0.05, angularTolerance: 10, binary: true })
    out.file = new Uint8Array(await blob.arrayBuffer())
  }
  return out
}
