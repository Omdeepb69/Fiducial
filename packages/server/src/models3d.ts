import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import type { Footprint, Provenance } from '../../core/src/types.ts'

export interface Mesh { color: [number, number, number]; positions: number[]; indices: number[] }
export interface Model { footprint: string; meshes: Mesh[]; height: number; provenance: Provenance }

/** Reads the coloured VRML that KiCad publishes beside its STEP models. Units there are tenths of an inch. */
export function parseVrml(src: string): Mesh[] {
  const mats = new Map<string, [number, number, number]>(), byColor = new Map<string, Mesh>()
  for (const s of src.split(/\bShape\s*\{/).slice(1)) {
    const def = /material\s+DEF\s+(\S+)\s+Material\s*\{([^}]*)\}/.exec(s), use = /material\s+USE\s+(\S+)/.exec(s), plain = /material\s+Material\s*\{([^}]*)\}/.exec(s)
    let color: [number, number, number] = [0.5, 0.5, 0.5]
    const read = (b: string) => { const d = /diffuseColor\s+([\d.e+-]+)[\s,]+([\d.e+-]+)[\s,]+([\d.e+-]+)/.exec(b); return d ? [+d[1], +d[2], +d[3]] as [number, number, number] : color }
    if (def) { color = read(def[2]); mats.set(def[1], color) } else if (use) color = mats.get(use[1]) ?? color; else if (plain) color = read(plain[1])
    const idx = /coordIndex\s*\[([^\]]*)\]/.exec(s), pts = /point\s*\[([^\]]*)\]/.exec(s); if (!idx || !pts) continue
    const P = pts[1].split(/[\s,]+/).filter(Boolean).map(Number), I = idx[1].split(/[\s,]+/).filter(Boolean).map(Number)
    const key = color.join(), m = byColor.get(key) ?? { color, positions: [], indices: [] }; byColor.set(key, m)
    const base = m.positions.length / 3; for (const v of P) m.positions.push(Math.round(v * 2540) / 1000)
    let face: number[] = []; for (const i of [...I, -1]) { if (i >= 0) face.push(i); else { for (let k = 1; k + 1 < face.length; k++) m.indices.push(base + face[0], base + face[k], base + face[k + 1]); face = [] } }
  }
  return [...byColor.values()].filter(m => m.indices.length)
}

export class ModelStore {
  private mem = new Map<string, Model | null>()
  private busy = new Map<string, Promise<Model | null>>()
  private dir: string
  constructor(dir: string) { this.dir = dir; mkdirSync(dir, { recursive: true }) }
  private file(id: string) { return join(this.dir, id.replace(/[^\w.-]+/g, '_') + '.json.z') }
  cached(id: string): Model | null | undefined { if (this.mem.has(id)) return this.mem.get(id); const f = this.file(id); if (!existsSync(f)) return undefined; const m = JSON.parse(inflateSync(readFileSync(f)).toString()) as Model; this.mem.set(id, m); return m }

  /** Null means the library has no model for this footprint. A network failure throws, so it is not remembered as "missing". */
  async get(fp: Footprint): Promise<Model | null> {
    const hit = this.cached(fp.id); if (hit !== undefined) return hit
    const path = fp.model3d?.replace(/^\$\{KICAD\d*_3DMODEL_DIR\}\//, ''); if (!path || path.includes('..') || path.includes('${')) { this.mem.set(fp.id, null); return null }
    const run = this.busy.get(fp.id) ?? this.fetch(fp, path.replace(/\.(wrl|step|stp)$/i, '')); this.busy.set(fp.id, run)
    try { return await run } finally { this.busy.delete(fp.id) }
  }
  private async fetch(fp: Footprint, path: string): Promise<Model | null> {
    const url = `https://gitlab.com/kicad/libraries/kicad-packages3D/-/raw/9.0.0/${path.split('/').map(encodeURIComponent).join('/')}.wrl`
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) })
    if (r.status === 404) { this.mem.set(fp.id, null); return null }
    if (!r.ok) throw new Error(`The 3D library answered ${r.status}`)
    const meshes = parseVrml(await r.text()); if (!meshes.length) { this.mem.set(fp.id, null); return null }
    let height = 0; for (const m of meshes) for (let i = 2; i < m.positions.length; i += 3) height = Math.max(height, m.positions[i])
    const model: Model = { footprint: fp.id, meshes, height: Math.round(height * 100) / 100, provenance: { confidence: 'library', source: 'KiCad packages3D 9.0.0', url } }
    writeFileSync(this.file(fp.id), deflateSync(JSON.stringify(model))); this.mem.set(fp.id, model); return model
  }
  heights(ids: string[]): Record<string, number> { const o: Record<string, number> = {}; for (const i of ids) { const m = this.cached(i); if (m) o[i] = m.height } return o }
}
