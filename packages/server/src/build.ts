import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import type { Project } from '../../core/src/types.ts'
import { mcuPins } from '../../core/src/firmware.ts'

export interface Diagnostic { file: string; line: number; column: number; severity: 'error' | 'warning' | 'note'; message: string }
export interface BuildResult { ok: boolean; tool: string; target: string; log: string; diagnostics: Diagnostic[]; flash?: { used: number; max: number }; ram?: { used: number; max: number }; artifact?: string; ms: number }
export interface Toolchain { name: string; path: string }

export function findTool(name: string, extra: string[] = []): string | undefined { for (const d of [...extra, ...(process.env.PATH ?? '').split(delimiter)]) { const f = join(d, process.platform === 'win32' ? name + '.exe' : name); if (existsSync(f)) return f } return undefined }

export class Builder {
  private root: string; private tools: string
  constructor(root: string, tools: string) { this.root = root; this.tools = tools }
  toolchains(): Toolchain[] { return ['arduino-cli', 'pio', 'platformio', 'openocd', 'avrdude', 'esptool.py', 'sigrok-cli', 'ngspice', 'gdb-multiarch', 'probe-rs', 'cargo'].map(n => ({ name: n, path: findTool(n, [this.tools]) })).filter((t): t is Toolchain => !!t.path) }
  private env() { const local = existsSync(join(this.tools, 'data')) ? { ARDUINO_DIRECTORIES_DATA: join(this.tools, 'data'), ARDUINO_DIRECTORIES_USER: join(this.tools, 'user') } : {}; return { ...process.env, ...local } }

  async build(p: Project, onLog: (s: string) => void): Promise<BuildResult> {
    const t0 = Date.now(), m = mcuPins(p); if (!m) throw new Error('There is no supported microcontroller in this design')
    if (!p.firmware.files['src/main.cpp'] && !Object.keys(p.firmware.files).some(f => /\.(cpp|ino|c)$/.test(f))) throw new Error('There is no firmware to build yet. Generate it from the board first.')
    const dir = join(this.root, p.id), name = p.id; rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, name), { recursive: true })
    const base = join(dir, name); for (const [f, s] of Object.entries(p.firmware.files)) { const w = join(base, f); mkdirSync(dirname(w), { recursive: true }); writeFileSync(w, s) }
    const cli = findTool('arduino-cli', [this.tools]), pio = findTool('pio') ?? findTool('platformio')
    const core = m.info.fqbn.split(':').slice(0, 2).join(':')
    let cmd: string, args: string[], tool: string
    if (cli && (await capture(cli, ['core', 'list'], this.env())).includes(core)) { writeFileSync(join(base, `${name}.ino`), '// The program lives in src/main.cpp.\n'); cmd = cli; tool = 'arduino-cli'; args = ['compile', '--fqbn', m.info.fqbn, '--warnings', 'default', '--output-dir', join(dir, 'out'), base] }
    else if (pio) { cmd = pio; tool = 'PlatformIO'; args = ['run', '-d', base] }
    else throw new Error(cli ? `arduino-cli is installed, but the ${core} board package is not. Run: arduino-cli core install ${core}` : 'No compiler was found. Install arduino-cli or PlatformIO, then try again.')
    let log = ''
    const code = await new Promise<number>((ok, no) => { const c = spawn(cmd, args, { env: this.env(), cwd: dir }); const t = setTimeout(() => c.kill('SIGKILL'), 600000); const on = (b: Buffer) => { const s = b.toString().replaceAll(base + '/', ''); log += s; onLog(s) }; c.stdout.on('data', on); c.stderr.on('data', on); c.on('error', no); c.on('close', k => { clearTimeout(t); ok(k ?? 1) }) })
    const diagnostics: Diagnostic[] = []; for (const x of log.matchAll(/^(?:.*?\/sketch\/)?([\w./-]+?):(\d+):(\d+):\s+(?:fatal )?(error|warning|note):\s+(.*)$/gm)) if (!diagnostics.some(d => d.file === x[1] && d.line === +x[2] && d.message === x[5])) diagnostics.push({ file: x[1], line: +x[2], column: +x[3], severity: x[4] as 'error', message: x[5] })
    const f = /uses (\d+) bytes.*?Maximum is (\d+)/.exec(log), r = /variables use (\d+) bytes.*?Maximum is (\d+)/.exec(log), out = join(dir, 'out'), art = existsSync(out) ? readdirSync(out).find(x => /\.ino\.(hex|bin)$/.test(x)) : undefined
    return { ok: code === 0, tool, target: m.info.label, log, diagnostics, ...(f ? { flash: { used: +f[1], max: +f[2] } } : {}), ...(r ? { ram: { used: +r[1], max: +r[2] } } : {}), ...(art ? { artifact: join(out, art) } : {}), ms: Date.now() - t0 }
  }
  hex(id: string): string | undefined { const out = join(this.root, id, 'out'); if (!existsSync(out)) return undefined; const f = readdirSync(out).find(x => /\.ino\.hex$/.test(x)); return f && readFileSync(join(out, f), 'utf8') }
  async upload(p: Project, port: string, onLog: (s: string) => void): Promise<{ ok: boolean; log: string }> {
    if (!/^(\/dev\/(tty|cu\.)[\w.-]+|COM\d+)$/.test(port)) throw new Error('That is not a serial port')
    const m = mcuPins(p), cli = findTool('arduino-cli', [this.tools]); if (!m || !cli) throw new Error('Flashing needs arduino-cli and a supported microcontroller')
    if (!existsSync(join(this.root, p.id, 'out'))) throw new Error('Build the firmware before flashing it')
    let log = ''; const code = await new Promise<number>((ok, no) => { const c = spawn(cli, ['upload', '--fqbn', m.info.fqbn, '--port', port, '--input-dir', join(this.root, p.id, 'out')], { env: this.env() }); const on = (b: Buffer) => { log += b; onLog(b.toString()) }; c.stdout.on('data', on); c.stderr.on('data', on); c.on('error', no); c.on('close', k => ok(k ?? 1)) })
    return { ok: code === 0, log }
  }
}
const capture = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<string>(ok => { let s = ''; const c = spawn(cmd, args, { env }); c.stdout.on('data', b => { s += b }); c.on('error', () => ok('')); c.on('close', () => ok(s)) })
