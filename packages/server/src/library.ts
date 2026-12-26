import { DatabaseSync } from 'node:sqlite'
import { inflateSync } from 'node:zlib'
import type { Footprint, PartDef } from '../../core/src/types.ts'
import type { Library } from '../../core/src/compose.ts'
import { enrich } from '../../core/src/specs.ts'

export interface PartHit { id: string; name: string; lib: string; description: string; footprint: string; datasheet: string; pins: number }

const read = <T>(b: unknown): T => JSON.parse(inflateSync(b as Uint8Array).toString()) as T

export class PartLibrary implements Library {
  readonly db: DatabaseSync
  private parts = new Map<string, PartDef>()
  private fps = new Map<string, Footprint>()
  constructor(path: string) { this.db = new DatabaseSync(path, { readOnly: true }) }

  part(id: string): PartDef | undefined {
    const hit = this.parts.get(id); if (hit) return hit
    const r = this.db.prepare('SELECT body FROM part WHERE id=?').get(id) as { body: Uint8Array } | undefined
    if (!r) return undefined
    const p = enrich(read<PartDef>(r.body)); this.parts.set(id, p); return p
  }
  footprint(id: string): Footprint | undefined {
    const hit = this.fps.get(id); if (hit) return hit
    const r = this.db.prepare('SELECT body FROM footprint WHERE id=?').get(id) as { body: Uint8Array } | undefined
    if (!r) return undefined
    const f = read<Footprint>(r.body); this.fps.set(id, f); return f
  }
  search(q: string, limit = 40, lib?: string): PartHit[] {
    const terms = q.toLowerCase().match(/[a-z0-9.\-_]+/g) ?? []
    const cols = 'p.id, p.name, p.lib, p.description, p.footprint, p.datasheet, p.npins pins'
    if (!terms.length) return this.db.prepare(`SELECT ${cols} FROM part p ${lib ? 'WHERE p.lib=?' : ''} ORDER BY p.id LIMIT ?`).all(...(lib ? [lib, limit] : [limit])) as unknown as PartHit[]
    const match = terms.map(t => `"${t}"*`).join(' AND ')
    return this.db.prepare(`SELECT ${cols} FROM part_fts f JOIN part p ON p.id=f.id WHERE part_fts MATCH ? ${lib ? 'AND p.lib=?' : ''} ORDER BY (lower(p.name)=?) DESC, (lower(p.name) LIKE ?) DESC, bm25(part_fts, 4, 10, 3, 2), length(p.name) LIMIT ?`)
      .all(match, ...(lib ? [lib] : []), terms.join(''), terms[0] + '%', limit) as unknown as PartHit[]
  }
  libraries() { return this.db.prepare('SELECT lib name, count(*) count FROM part GROUP BY lib ORDER BY lib').all() as { name: string; count: number }[] }
  searchFootprints(q: string, limit = 30) {
    const t = q.toLowerCase().split(/\s+/).filter(Boolean)
    return this.db.prepare(`SELECT id, description, npads pads FROM footprint WHERE ${t.map(() => "lower(id||' '||description) LIKE ?").join(' AND ') || '1'} ORDER BY length(id) LIMIT ?`).all(...t.map(x => `%${x}%`), limit) as { id: string; description: string; pads: number }[]
  }
  meta() { const m = Object.fromEntries((this.db.prepare('SELECT k,v FROM meta').all() as { k: string; v: string }[]).map(r => [r.k, r.v])); const c = this.db.prepare('SELECT (SELECT count(*) FROM part) parts,(SELECT count(*) FROM footprint) footprints').get() as { parts: number; footprints: number }; return { ...m, ...c } }
}
