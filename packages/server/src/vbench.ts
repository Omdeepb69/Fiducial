import { CPU, avrInstruction, AVRIOPort, AVRTimer, AVRTWI, AVRUSART, AVRADC, adcConfig, portBConfig, portCConfig, portDConfig, timer0Config, timer1Config, timer2Config, twiConfig, usart0Config } from 'avr8js'
import type { Channel } from '../../core/src/decode.ts'

export interface BenchInput { temperatureC: number; humidityPct: number; co2Ppm: number }
export interface BenchResult { serial: string; seconds: number; channels: Channel[]; bus: string[]; missing: number[]; cycles: number }

function loadHex(src: string) { const prog = new Uint8Array(0x8000); for (const l of src.split('\n')) { if (l[0] !== ':' || l.slice(7, 9) !== '00') continue; const n = parseInt(l.slice(1, 3), 16), a = parseInt(l.slice(3, 7), 16); for (let i = 0; i < n; i++) prog[a + i] = parseInt(l.slice(9 + i * 2, 11 + i * 2), 16) } return new Uint16Array(prog.buffer) }
const crc = (a: number, b: number) => { let c = 0xFF; for (const d of [a, b]) { c ^= d; for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x31) & 0xFF : (c << 1) & 0xFF } return c }
const words = (...w: number[]) => w.flatMap(v => [v >> 8 & 0xFF, v & 0xFF, crc(v >> 8 & 0xFF, v & 0xFF)])

/** Runs compiled ATmega328P firmware in an instruction-level emulator. The I2C sensors answer with the values the user typed in, not with measurements. */
export function runBench(hex: string, input: BenchInput, o: { mhz: number; ms: number; addresses: number[]; low?: string[] }): BenchResult {
  const cpu = new CPU(loadHex(hex)), hz = o.mhz * 1e6, B = new AVRIOPort(cpu, portBConfig), C = new AVRIOPort(cpu, portCConfig), D = new AVRIOPort(cpu, portDConfig)
  void [new AVRTimer(cpu, timer0Config), new AVRTimer(cpu, timer1Config), new AVRTimer(cpu, timer2Config)]
  const adc = new AVRADC(cpu, adcConfig); adc.avcc = 3.3; adc.channelValues.fill(1.65)
  const uart = new AVRUSART(cpu, usart0Config, hz), twi = new AVRTWI(cpu, twiConfig, hz), have = new Set(o.addresses), bus: string[] = [], missing = new Set<number>()
  let serial = ''; uart.onByteTransmit = b => { if (serial.length < 60000) serial += String.fromCharCode(b) }
  const chans = new Map<string, Channel>(), watch = (name: string, port: AVRIOPort, base: string) => port.addListener((v, old) => { const t = cpu.cycles / hz; for (let i = 0; i < 8; i++) if ((v ^ old) >> i & 1) { const k = base + i, c = chans.get(k) ?? { name: k, edges: [{ t: 0, v: (old >> i & 1) as 0 | 1 }] }; chans.set(k, c); if (c.edges.length < 20000) c.edges.push({ t, v: (v >> i & 1) as 0 | 1 }) } void name }); watch('B', B, 'PB'); watch('C', C, 'PC'); watch('D', D, 'PD')
  for (let i = 0; i < 8; i++) { B.setPin(i, true); C.setPin(i, true); D.setPin(i, true) } for (const n of o.low ?? []) ({ PB: B, PC: C, PD: D } as Record<string, AVRIOPort>)[n.slice(0, 2)]?.setPin(+n[2], false)
  let addr = 0, reading = false, sent: number[] = [], reply: number[] = []
  const answer = (a: number, w: number[]): number[] => {
    const u16 = (v: number) => Math.max(0, Math.min(65535, Math.round(v))), T = u16((input.temperatureC + 45) / 175 * 65535)
    if (a === 0x44 && w[0] === 0xFD) return words(T, u16((input.humidityPct + 6) / 125 * 65535))
    if (a === 0x62) { const c = w[0] << 8 | w[1]; if (c === 0xE4B8) return words(0x8001); if (c === 0xEC05) return words(u16(input.co2Ppm), T, u16(input.humidityPct / 100 * 65535)) }
    return []
  }
  twi.eventHandler = {
    start: () => { twi.completeStart() }, stop: () => { if (sent.length || reading) bus.length < 400 && bus.push(`${reading ? 'read' : 'write'} 0x${addr.toString(16)} ${sent.map(b => b.toString(16).padStart(2, '0')).join(' ')}`); twi.completeStop() },
    connectToSlave: (a, write) => { if (!write) reply = answer(a, sent); addr = a; reading = !write; if (write) sent = []; const ok = have.has(a); if (!ok) missing.add(a); twi.completeConnect(ok) },
    writeByte: v => { if (sent.length < 200) sent.push(v); twi.completeWrite(true) }, readByte: () => { twi.completeRead(reply.shift() ?? 0xFF) },
  }
  const end = Math.min(o.ms, 20000) / 1000 * hz, stop = Date.now() + 20000; let n = 0
  while (cpu.cycles < end) { avrInstruction(cpu); cpu.tick(); if ((++n & 0xFFFFF) === 0 && Date.now() > stop) break }
  return { serial, seconds: cpu.cycles / hz, channels: [...chans.values()], bus, missing: [...missing], cycles: cpu.cycles }
}
