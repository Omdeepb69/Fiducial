// Builds the engine for the Android app: node packages/phone/build.mjs [folder]. Gradle runs this before it packs the app.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../..'), out = resolve(process.argv[2] ?? join(root, 'dist/phone')), www = join(out, 'engine'), server = join(root, 'packages/server/src')
rmSync(out, { recursive: true, force: true }); mkdirSync(www, { recursive: true })
const swap = { name: 'phone', enforce: 'pre', resolveId(id, from) { if (from && dirname(from) === server && (id === './platform.ts' || id === './pool.ts')) return join(here, 'src', id); if (id === '../../server/src/pool.ts') return join(here, 'src/pool.ts'); if (id.startsWith('node:')) { if (!from?.includes('node_modules')) this.error(`${from} needs ${id}, which a phone does not have`); return '\0' + id } },
  // Libraries that also run in Node keep a branch for it that never runs here.
  load(id) { if (id.startsWith('\0node:')) return 'export default {}; export const createRequire = undefined' } }
await build({
  configFile: false, root: here, logLevel: 'warn', plugins: [swap], define: { 'process.env': '({})' },
  build: { outDir: www, emptyOutDir: false, target: 'chrome111', modulePreload: false, chunkSizeWarningLimit: 1e5, reportCompressedSize: false, rollupOptions: { input: { main: join(here, 'src/main.ts'), worker: join(here, 'src/worker.ts') }, output: { entryFileNames: '[name].js', chunkFileNames: 'part-[name]-[hash].js', assetFileNames: '[name]-[hash][extname]' }, onwarn(w, next) { if (/externalized for browser/.test(w.message)) throw Error(w.message); next(w) } } },
})
writeFileSync(join(www, 'index.html'), '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Fiducial engine</title><script src="/boot.js"></script></head><body></body></html>\n'); copyFileSync(join(here, 'boot.js'), join(www, 'boot.js'))
copyFileSync(join(root, 'node_modules/replicad-opencascadejs/dist/replicad_single.wasm'), join(www, 'cad.wasm'))
// The modeller is told to use cad.wasm, so the copy its own loader would fetch is not needed.
for (const f of readdirSync(www)) if (/^replicad_single-.*\.wasm$/.test(f)) rmSync(join(www, f))
copyFileSync(join(root, 'data/library.sqlite'), join(out, 'library.sqlite'))
for (const f of ['main.js', 'worker.js']) if (/\bnode:(fs|crypto|sqlite|zlib|worker_threads)\b/.test(readFileSync(join(www, f), 'utf8'))) throw Error(`${f} still asks for Node`)
console.log(`${out}: main ${Math.round(statSync(join(www, 'main.js')).size / 1024)} KB`)
