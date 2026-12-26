/** Builds data/library.sqlite from the pinned KiCad library archives. Run: node scripts/ingest-kicad.ts <symbols.tgz> <footprints.tgz> */
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, rmSync, renameSync } from 'node:fs'
import { gunzipSync, deflateSync } from 'node:zlib'
import { parseFootprint, parseSymbolLib } from '../packages/core/src/kicad.ts'

const VERSION = '9.0.0'
const [symTgz, fpTgz] = process.argv.slice(2)
if (!symTgz || !fpTgz) { console.error('usage: node scripts/ingest-kicad.ts <symbols.tgz> <footprints.tgz>'); process.exit(2) }

function* tar(path: string): Generator<{ name: string; body: () => string }> {
  const b = gunzipSync(readFileSync(path))
  let o = 0, long = ''
  while (o + 512 <= b.length && b[o]) {
    const s = (a: number, l: number) => { const q = b.subarray(o + a, o + a + l); const z = q.indexOf(0); return q.subarray(0, z < 0 ? l : z).toString() }
    const size = parseInt(s(124, 12).trim() || '0', 8), type = String.fromCharCode(b[o + 156]), start = o + 512
    if (type === 'L') long = b.subarray(start, start + size).toString().replace(/\0+$/, '')
    else if (type === '0' || type === '\0') { const p = s(345, 155); yield { name: long || (p ? p + '/' : '') + s(0, 100), body: () => b.subarray(start, start + size).toString() }; long = '' }
    else if (type !== 'x' && type !== 'g') long = ''
    o = start + Math.ceil(size / 512) * 512
  }
}

const out = 'data/library.sqlite', tmp = out + '.tmp'
rmSync(tmp, { force: true })
const db = new DatabaseSync(tmp)
db.exec(`PRAGMA page_size=1024; PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
CREATE TABLE part(id TEXT PRIMARY KEY, lib TEXT, name TEXT, description TEXT, keywords TEXT, footprint TEXT, datasheet TEXT, npins INT, body BLOB);
CREATE TABLE footprint(id TEXT PRIMARY KEY, description TEXT, npads INT, body BLOB);
CREATE VIRTUAL TABLE part_fts USING fts5(id, name, description, keywords, tokenize="unicode61 tokenchars '-_.'");
CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);`)
const z = (o: unknown) => deflateSync(JSON.stringify(o), { level: 9 })
const prov = (repo: string, path: string) => ({ confidence: 'library' as const, source: `KiCad official library ${VERSION}`, url: `https://gitlab.com/kicad/libraries/${repo}/-/blob/${VERSION}/${path}` })
let parts = 0, fps = 0
const failed: string[] = []
const pi = db.prepare('INSERT OR REPLACE INTO part VALUES(?,?,?,?,?,?,?,?,?)'), ft = db.prepare('INSERT INTO part_fts VALUES(?,?,?,?)'), fi = db.prepare('INSERT OR REPLACE INTO footprint VALUES(?,?,?,?)')
db.exec('BEGIN')
for (const f of tar(symTgz)) {
  const m = /([^/]+)\.kicad_sym$/.exec(f.name); if (!m) continue
  try {
    for (const p of parseSymbolLib(m[1], f.body(), prov('kicad-symbols', m[1] + '.kicad_sym'))) {
      pi.run(p.id, p.lib, p.name, p.description, p.keywords, p.footprint, p.datasheet, p.pins.length, z(p)); ft.run(p.id, p.name, p.description, p.keywords); parts++
    }
  } catch (e) { failed.push(`${f.name}: ${(e as Error).message}`) }
}
for (const f of tar(fpTgz)) {
  const m = /([^/]+)\.pretty\/([^/]+)\.kicad_mod$/.exec(f.name); if (!m) continue
  try {
    const p = parseFootprint(`${m[1]}:${m[2]}`, f.body(), prov('kicad-footprints', `${m[1]}.pretty/${encodeURIComponent(m[2])}.kicad_mod`))
    fi.run(p.id, p.description, p.pads.length, z(p)); fps++
  } catch (e) { failed.push(`${f.name}: ${(e as Error).message}`) }
}
const meta = db.prepare('INSERT INTO meta VALUES(?,?)')
meta.run('source', `KiCad official libraries ${VERSION}`); meta.run('license', 'CC-BY-SA-4.0 with KiCad library exception'); meta.run('ingested', new Date().toISOString())
db.exec("COMMIT; INSERT INTO part_fts(part_fts) VALUES('optimize'); VACUUM;")
db.close(); renameSync(tmp, out)
console.log(JSON.stringify({ parts, footprints: fps, failed: failed.length, sample: failed.slice(0, 5) }))
