// Starts the desktop app. Fetches the official Electron build once, checks it against the published checksum, and keeps it outside the project.
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
export const VERSION = '45.8.2', here = dirname(fileURLToPath(import.meta.url)), os = process.platform, dir = join(process.env.FIDUCIAL_CACHE ?? join(homedir(), '.cache/fiducial'), 'electron', VERSION)
export const binary = join(dir, os === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : os === 'win32' ? 'electron.exe' : 'electron')
/** Windows has its own tar, which reads and writes zip files. Another one may come first in PATH. */
export const tar = os === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/tar.exe') : 'tar'
export async function ensure() {
  if (existsSync(binary)) return binary
  const name = `electron-v${VERSION}-${os}-${process.arch}.zip`, base = `https://github.com/electron/electron/releases/download/v${VERSION}/`; console.log(`Fetching Electron ${VERSION} for the first start, about 120 MB`)
  const [zip, sums] = await Promise.all([fetch(base + name).then(async r => { if (!r.ok) throw Error(`${name}: ${r.status}`); return Buffer.from(await r.arrayBuffer()) }), fetch(base + 'SHASUMS256.txt').then(r => r.text())])
  if (!sums.includes(`${createHash('sha256').update(zip).digest('hex')} *${name}`)) throw Error('The download does not match the published checksum, so it was not used')
  mkdirSync(dir, { recursive: true }); const file = join(dir, name); writeFileSync(file, zip)
  const r = os === 'linux' ? spawnSync('unzip', ['-q', '-o', file, '-d', dir], { stdio: 'inherit' }) : spawnSync(tar, ['-xf', file, '-C', dir], { stdio: 'inherit' }); rmSync(file); if (r.status !== 0) throw Error('Electron could not be unpacked. On Linux this needs the unzip program.'); return binary
}
/** Some Linux systems block the browser sandbox for programs outside the system folders. */
export const flags = () => { if (os !== 'linux') return []; try { if (readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1') return ['--no-sandbox'] } catch { /* not this kind of system */ } return spawnSync('unshare', ['--user', '--map-root-user', 'true']).status === 0 ? [] : ['--no-sandbox'] }
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!existsSync(join(here, '../../dist/web/index.html'))) { console.log('Building the interface'); if (spawnSync('npm', ['run', 'build'], { cwd: join(here, '../..'), stdio: 'inherit', shell: os === 'win32' }).status) process.exit(1) }
  const f = flags(); if (f.length) console.log('This system blocks the browser sandbox for unpackaged apps, so it is off for this window. The window only shows the local app.')
  spawn(await ensure(), [...f, here, ...process.argv.slice(2)], { stdio: 'inherit' }).on('exit', c => process.exit(c ?? 0))
}
