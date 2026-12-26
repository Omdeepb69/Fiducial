// Builds a folder that runs without npm: node apps/desktop/package.mjs [--out folder] [--install] [--archive]
// --archive also makes the file people download: a .deb on Linux, a .zip on Windows.
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { ensure, flags, here, tar } from './run.mjs'
const root = resolve(here, '../..'), { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), i = process.argv.indexOf('--out'), out = join(resolve(i > 0 ? process.argv[i + 1] : join(root, 'dist/desktop')), `Fiducial-${process.platform}-${process.arch}`)
if (process.platform === 'darwin') throw Error('On a Mac, use npm run desktop. A signed app bundle needs an Apple developer certificate.')
if (existsSync(out)) throw Error(`${out} already exists. Move it away first.`)
if (!existsSync(join(root, 'dist/web/index.html'))) throw Error('Run npm run build first')
const bin = await ensure(), app = join(out, 'resources/app'); mkdirSync(out, { recursive: true }); cpSync(resolve(bin, '..'), out, { recursive: true })
const exe = join(out, process.platform === 'win32' ? 'fiducial.exe' : 'fiducial'); renameSync(join(out, process.platform === 'win32' ? 'electron.exe' : 'electron'), exe)
for (const f of ['packages', 'data', 'dist/web', 'apps/desktop', 'LICENSES']) if (existsSync(join(root, f))) cpSync(join(root, f), join(app, f), { recursive: true, filter: s => !/\.sqlite-(shm|wal)$/.test(s) })
writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'fiducial', productName: 'Fiducial', version, type: 'module', main: 'apps/desktop/main.mjs' }))
// Only what the server needs at run time. The interface is already built into dist/web.
const want = ['@anthropic-ai/sdk', '@modelcontextprotocol/sdk', 'avr8js', 'clipper-lib', 'eecircuit-engine', 'fflate', 'replicad', 'replicad-opencascadejs', 'serialport', 'ws', 'zod'], done = new Set()
while (want.length) { const n = want.pop(), at = join(root, 'node_modules', n); if (done.has(n) || !existsSync(at)) continue; done.add(n); cpSync(at, join(app, 'node_modules', n), { recursive: true, filter: s => !/\.(map|d\.ts|d\.mts|d\.cts)$/.test(s) }); const p = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')); want.push(...Object.keys(p.dependencies ?? {}), ...Object.keys(p.optionalDependencies ?? {})) }
if (process.platform === 'linux') {
  const entry = `[Desktop Entry]\nType=Application\nName=Fiducial\nComment=Design, simulate, program and debug electronics\nExec="${exe}" ${flags().join(' ')}\nIcon=${join(app, 'apps/desktop/icon.png')}\nCategories=Development;Electronics;Engineering;\nStartupWMClass=fiducial\n`; writeFileSync(join(out, 'fiducial.desktop'), entry)
  if (process.argv.includes('--install')) { const d = join(homedir(), '.local/share/applications'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'fiducial.desktop'), entry); console.log('Added Fiducial to the application menu') }
}
console.log(out)

const run = (cmd, args, cwd) => { if (spawnSync(cmd, args, { cwd, stdio: 'inherit' }).status !== 0) throw Error(`${cmd} failed`) }
if (process.argv.includes('--archive') && process.platform === 'win32') { const zip = join(dirname(out), `Fiducial-${version}-windows-${process.arch}.zip`); run(tar, ['-a', '-cf', zip, `Fiducial-win32-${process.arch}`], dirname(out)); console.log(zip) }
if (process.argv.includes('--archive') && process.platform === 'linux') {
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch], tree = join(dirname(out), 'deb'), put = (f, text) => { mkdirSync(dirname(join(tree, f)), { recursive: true }); writeFileSync(join(tree, f), text) }; rmSync(tree, { recursive: true, force: true }); mkdirSync(join(tree, 'opt'), { recursive: true })
  renameSync(out, join(tree, 'opt/Fiducial')); rmSync(join(tree, 'opt/Fiducial/fiducial.desktop'))
  put('usr/share/applications/fiducial.desktop', '[Desktop Entry]\nType=Application\nName=Fiducial\nComment=Design, simulate, program and debug electronics\nExec=/opt/Fiducial/fiducial\nIcon=/opt/Fiducial/resources/app/apps/desktop/icon.png\nCategories=Development;Electronics;Engineering;\nStartupWMClass=fiducial\n')
  mkdirSync(join(tree, 'usr/bin'), { recursive: true }); symlinkSync('/opt/Fiducial/fiducial', join(tree, 'usr/bin/fiducial'))
  put('DEBIAN/control', `Package: fiducial\nVersion: ${version}\nArchitecture: ${arch}\nMaintainer: Omdeepb69 <144050719+Omdeepb69@users.noreply.github.com>\nHomepage: https://github.com/Omdeepb69/fiducial\nSection: electronics\nPriority: optional\nDepends: libgtk-3-0t64 | libgtk-3-0, libnss3, libgbm1, libasound2t64 | libasound2, libatspi2.0-0t64 | libatspi2.0-0, xdg-utils\nDescription: Design, simulate, program and build electronics in one project\n`)
  // Everyone may read and only root may write. The sandbox helper has to run as root, or Chromium turns to a kernel feature that Ubuntu blocks.
  run('chmod', ['-R', 'u=rwX,go=rX', tree]); chmodSync(join(tree, 'opt/Fiducial/chrome-sandbox'), 0o4755)
  const deb = join(dirname(out), `fiducial_${version}_${arch}.deb`); run('dpkg-deb', ['--root-owner-group', '-Zxz', '--build', tree, deb]); rmSync(tree, { recursive: true }); console.log(deb)
}
