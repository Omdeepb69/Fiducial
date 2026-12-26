import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { findTool } from './build.ts'
import { parseLogicCsv, type Capture } from '../../core/src/decode.ts'

export interface Device { path?: string; kind: 'serial' | 'probe' | 'analyzer' | 'usb'; name: string; vid?: string; pid?: string; note: string; board?: string }
/** USB identifiers published by the vendors or the Linux USB ID list. */
const USB: Record<string, [string, Device['kind'], string]> = {
  '303a:1001': ['Espressif USB serial and JTAG', 'serial', 'Built into ESP32-S3 and ESP32-C3. It carries both the console and JTAG.'], '10c4:ea60': ['Silicon Labs CP210x bridge', 'serial', 'Common on ESP32 development boards.'], '1a86:7523': ['WCH CH340 bridge', 'serial', 'Common on low-cost Arduino boards.'], '1a86:55d4': ['WCH CH9102 bridge', 'serial', ''], '0403:6001': ['FTDI FT232R bridge', 'serial', ''], '0403:6010': ['FTDI FT2232', 'probe', 'Two channels. Can act as a JTAG adapter with OpenOCD.'], '0403:6015': ['FTDI FT231X bridge', 'serial', ''],
  '2341:0043': ['Arduino Uno', 'serial', ''], '2341:0010': ['Arduino Mega 2560', 'serial', ''], '2341:8036': ['Arduino Leonardo', 'serial', ''], '2e8a:000a': ['Raspberry Pi Pico', 'serial', 'Running firmware with a USB console.'], '2e8a:0003': ['RP2040 in boot mode', 'usb', 'Ready to accept a UF2 file.'], '2e8a:000c': ['Raspberry Pi Debug Probe', 'probe', 'CMSIS-DAP over SWD.'],
  '0483:3748': ['ST-LINK/V2', 'probe', 'SWD and JTAG.'], '0483:374b': ['ST-LINK/V2-1', 'probe', 'SWD plus a serial port.'], '0483:374e': ['STLINK-V3', 'probe', 'SWD plus a serial port.'], '0483:5740': ['STM32 virtual COM port', 'serial', ''], '0483:df11': ['STM32 in DFU mode', 'usb', 'Ready for a USB firmware update.'], '1366:0101': ['SEGGER J-Link', 'probe', ''], '0d28:0204': ['CMSIS-DAP probe', 'probe', ''],
  '0925:3881': ['8-channel logic analyzer (FX2)', 'analyzer', 'Works with sigrok.'], '21a9:1001': ['Saleae Logic', 'analyzer', ''], '1d50:606f': ['CAN adapter (gs_usb)', 'usb', 'Shows up as a SocketCAN interface.'],
}
interface Port { write(b: Buffer | string, cb?: (e?: Error | null) => void): void; close(cb?: () => void): void; on(e: string, f: (x: never) => void): void; isOpen: boolean }
export interface Line { t: number; text: string; dir: 'in' | 'out' }

export class Hardware {
  private port?: Port; path?: string; baud = 115200; private lines: Line[] = []; private rest = ''; private emit: (m: object) => void
  readonly series = new Map<string, { t: number; v: number }[]>()
  constructor(emit: (m: object) => void) { this.emit = emit }

  async devices(): Promise<Device[]> {
    const out: Device[] = [], seen = new Set<string>()
    try { const { SerialPort } = await import('serialport'); for (const p of await SerialPort.list()) { if (!p.vendorId && /ttyS\d+$/.test(p.path)) continue; const id = `${p.vendorId}:${p.productId}`.toLowerCase(), k = USB[id]; seen.add(id); out.push({ path: p.path, kind: 'serial', name: k?.[0] ?? p.manufacturer ?? 'Serial port', vid: p.vendorId, pid: p.productId, note: k?.[2] ?? 'This USB identifier is not in the device list.' }) } } catch (e) { out.push({ kind: 'usb', name: 'Serial support is unavailable', note: (e as Error).message }) }
    const root = '/sys/bus/usb/devices'; if (existsSync(root)) for (const d of readdirSync(root)) { try { const vid = readFileSync(`${root}/${d}/idVendor`, 'utf8').trim(), pid = readFileSync(`${root}/${d}/idProduct`, 'utf8').trim(), id = `${vid}:${pid}`, k = USB[id]; if (k && !seen.has(id)) { seen.add(id); out.push({ kind: k[1], name: k[0], vid, pid, note: k[2] }) } } catch { /* an interface, not a device */ } }
    if (existsSync('/sys/class/net')) for (const n of readdirSync('/sys/class/net')) if (/^v?s?l?can\d+$/.test(n)) out.push({ kind: 'usb', name: `CAN interface ${n}`, note: 'SocketCAN' })
    return out
  }
  async open(path: string, baud: number) {
    if (this.port) await this.close()
    if (!/^(\/dev\/[\w./-]+|COM\d+)$/.test(path) || path.includes('..')) throw new Error('That is not a serial port')
    const { SerialPort } = await import('serialport')
    await new Promise<void>((ok, no) => { const p = new SerialPort({ path, baudRate: baud, autoOpen: false }); p.open(e => { if (e) return no(new Error(/denied|EACCES/i.test(e.message) ? `Permission denied for ${path}. Add your user to the dialout group, then sign in again.` : e.message)); this.port = p as unknown as Port; ok() }) })
    this.path = path; this.baud = baud; this.rest = ''
    this.port!.on('data', ((b: Buffer) => this.take(b)) as never); this.port!.on('close', (() => { this.port = undefined; this.path = undefined; this.emit({ type: 'serial', state: this.state() }) }) as never); this.port!.on('error', ((e: Error) => this.emit({ type: 'serial', error: e.message, state: this.state() })) as never)
    this.emit({ type: 'serial', state: this.state() })
  }
  private take(b: Buffer) { const parts = (this.rest + b.toString('utf8')).split(/\r?\n/); this.rest = parts.pop()!.slice(-4000); const add = parts.map(text => ({ t: Date.now(), text: text.slice(0, 2000), dir: 'in' as const })); if (!add.length) return; for (const l of add) this.read(l); this.lines.push(...add); if (this.lines.length > 5000) this.lines.splice(0, this.lines.length - 5000); this.emit({ type: 'serial', lines: add }) }
  /** Numbers in JSON lines, "name: value" and "name=value" pairs become live series. */
  read(l: Line) { const put = (k: string, v: number) => { if (!Number.isFinite(v) || (!this.series.has(k) && this.series.size >= 24)) return; const a = this.series.get(k) ?? []; this.series.set(k, a); a.push({ t: l.t, v }); if (a.length > 2000) a.shift() }; try { const o = JSON.parse(l.text); if (o && typeof o === 'object') { for (const [k, v] of Object.entries(o)) if (typeof v === 'number') put(k, v); return } } catch { /* not JSON */ } for (const m of l.text.matchAll(/([A-Za-z_][\w .-]{0,30}?)\s*[:=]\s*(-?\d+(?:\.\d+)?)/g)) put(m[1].trim(), +m[2]) }
  async send(text: string) { if (!this.port?.isOpen) throw new Error('No serial port is open'); await new Promise<void>((ok, no) => this.port!.write(text, e => e ? no(e) : ok())); const l: Line = { t: Date.now(), text: text.replace(/[\r\n]+$/, ''), dir: 'out' }; this.lines.push(l); this.emit({ type: 'serial', lines: [l] }) }
  async close() { const p = this.port; this.port = undefined; this.path = undefined; if (p?.isOpen) await new Promise<void>(ok => p.close(() => ok())); this.emit({ type: 'serial', state: this.state() }) }
  state() { return { open: !!this.port, path: this.path, baud: this.baud } }
  tail(n: number) { return this.port || this.lines.length ? this.lines.slice(-n) : undefined }
  telemetry() { return Object.fromEntries(this.series) }
  clear() { this.lines = []; this.series.clear() }

  /** Live capture through sigrok, for any analyzer it supports. */
  async capture(rate: number, ms: number): Promise<Capture> {
    const s = findTool('sigrok-cli'); if (!s) throw new Error('Live capture needs sigrok-cli. Install it, or import a VCD or CSV file from your analyzer.')
    if (!(rate >= 1000 && rate <= 1e8) || !(ms > 0 && ms <= 10000)) throw new Error('Use a rate from 1 kHz to 100 MHz and at most 10 seconds')
    const out = await new Promise<string>((ok, no) => { let o = '', e = ''; const c = spawn(s, ['--driver', 'fx2lafw', '--config', `samplerate=${Math.round(rate)}`, '--time', String(Math.round(ms)), '-O', 'csv:header=false'], { timeout: ms + 15000 }); c.stdout.on('data', b => { o += b }); c.stderr.on('data', b => { e += b }); c.on('error', no); c.on('close', k => k === 0 && o ? ok(o) : no(new Error(e.trim().split('\n').pop() || 'sigrok found no analyzer'))) })
    return parseLogicCsv(out, rate)
  }
}
