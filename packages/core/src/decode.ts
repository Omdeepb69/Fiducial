/** Logic capture decoding. Samples are edges: time in seconds and the level that starts there. */
export interface Channel { name: string; edges: { t: number; v: 0 | 1 }[] }
export interface Capture { channels: Channel[]; end: number }
export interface Frame { t0: number; t1: number; kind: string; text: string; value?: number; error?: boolean }

export function levelAt(c: Channel, t: number): 0 | 1 { let a = 0, b = c.edges.length - 1, r: 0 | 1 = c.edges[0]?.v ?? 1; while (a <= b) { const m = (a + b) >> 1; if (c.edges[m].t <= t) { r = c.edges[m].v; a = m + 1 } else b = m - 1 } return r }
const hex = (v: number, n = 2) => '0x' + v.toString(16).toUpperCase().padStart(n, '0')
const ascii = (v: number) => v >= 32 && v < 127 ? ` '${String.fromCharCode(v)}'` : ''

export function decodeUart(c: Channel, o: { baud?: number; bits?: number; parity?: 'none' | 'even' | 'odd'; end: number }): { frames: Frame[]; baud: number } {
  const e = c.edges, baud = o.baud ?? guessBaud(c), bit = 1 / baud, n = o.bits ?? 8, frames: Frame[] = []
  let t = 0
  for (const x of e) {
    if (x.v !== 0 || x.t < t || levelAt(c, x.t - bit * 0.05) !== 1) continue
    let v = 0; for (let i = 0; i < n; i++) v |= levelAt(c, x.t + bit * (1.5 + i)) << i
    let k = n + 1, bad = false
    if (o.parity && o.parity !== 'none') { let ones = levelAt(c, x.t + bit * (k + 0.5)) as number; for (let i = 0; i < n; i++) ones += (v >> i) & 1; bad = (ones % 2 === 0) !== (o.parity === 'even'); k++ }
    const stop = levelAt(c, x.t + bit * (k + 0.5)), t1 = x.t + bit * (k + 1); if (t1 - bit * 0.6 > o.end) break
    frames.push({ t0: x.t, t1, kind: 'byte', value: v, text: hex(v) + ascii(v) + (stop ? '' : ' framing error') + (bad ? ' parity error' : ''), error: !stop || bad }); t = t1 - bit * 0.5
  }
  return { frames, baud }
}
export function guessBaud(c: Channel): number { const w = c.edges.slice(1).map((e, i) => e.t - c.edges[i].t).filter(x => x > 1e-8).sort((a, b) => a - b); if (!w.length) return 115200; const m = 1 / w[Math.floor(w.length * 0.05)], std = [300, 1200, 2400, 4800, 9600, 14400, 19200, 28800, 38400, 57600, 74880, 115200, 230400, 250000, 460800, 500000, 921600, 1e6, 2e6, 3e6]; return std.reduce((a, b) => Math.abs(Math.log(b / m)) < Math.abs(Math.log(a / m)) ? b : a) }

export function decodeI2c(sda: Channel, scl: Channel, names: Record<number, string> = {}): Frame[] {
  const ev = [...sda.edges.slice(1).map(e => ({ ...e, s: 'd' })), ...scl.edges.slice(1).map(e => ({ ...e, s: 'c' }))].sort((a, b) => a.t - b.t || (a.s === 'c' ? -1 : 1)), out: Frame[] = []
  let active = false, bits = 0, v = 0, t0 = 0, first = true
  for (const e of ev) {
    if (e.s === 'd') { if (levelAt(scl, e.t) !== 1) continue; if (e.v === 0) { out.push({ t0: e.t, t1: e.t, kind: active ? 'restart' : 'start', text: active ? 'Repeated start' : 'Start' }); active = true; first = true; bits = 0; v = 0 } else { out.push({ t0: e.t, t1: e.t, kind: 'stop', text: 'Stop' }); active = false } continue }
    if (!active || e.v !== 1) continue
    if (!bits) t0 = e.t
    const d = levelAt(sda, e.t)
    if (bits < 8) { v = v << 1 | d; bits++; continue }
    const ack = d === 0
    if (first) { const a = v >> 1; out.push({ t0, t1: e.t, kind: 'address', value: a, text: `${v & 1 ? 'Read' : 'Write'} ${hex(a)}${names[a] ? ` ${names[a]}` : ''}${ack ? '' : ' no answer'}`, error: !ack }) } else out.push({ t0, t1: e.t, kind: 'data', value: v, text: hex(v) + (ack ? '' : ' NACK') })
    first = false; bits = 0; v = 0
  }
  return out
}
export function decodeSpi(sck: Channel, mosi?: Channel, miso?: Channel, cs?: Channel, mode: 0 | 1 | 2 | 3 = 0): Frame[] {
  const out: Frame[] = [], edge = mode === 0 || mode === 3 ? 1 : 0; let n = 0, a = 0, b = 0, t0 = 0
  for (const e of sck.edges.slice(1)) { if (cs && levelAt(cs, e.t) !== 0) { n = a = b = 0; continue } if (e.v !== edge) continue; if (!n) t0 = e.t; a = a << 1 | (mosi ? levelAt(mosi, e.t) : 0); b = b << 1 | (miso ? levelAt(miso, e.t) : 0); if (++n === 8) { out.push({ t0, t1: e.t, kind: 'byte', value: a, text: [mosi && `out ${hex(a)}`, miso && `in ${hex(b)}`].filter(Boolean).join(', ') }); n = a = b = 0 } }
  return out
}
/** CAN 2.0A and 2.0B frames from the receiver output, with bit de-stuffing and CRC-15. */
export function decodeCan(rx: Channel, bitrate: number, end: number): Frame[] {
  const bt = 1 / bitrate, out: Frame[] = []; let after = -1
  for (const s of rx.edges.slice(1)) {
    if (s.v !== 0 || s.t < after) continue
    const raw: number[] = []; let same = 0, last = -1, pos = 0, t = s.t, stuffErr = false
    const next = (stuff: boolean) => { const q = levelAt(rx, t + bt * 0.7) as number; const e = rx.edges.find(x => x.t > t + bt * 0.5 && x.t < t + bt * 1.5); t = e ? e.t : t + bt; pos++; if (stuff) { if (q === last) same++; else { same = 1; last = q } if (same === 5) { const x = levelAt(rx, t + bt * 0.7) as number; if (x === q) stuffErr = true; const y = rx.edges.find(k => k.t > t + bt * 0.5 && k.t < t + bt * 1.5); t = y ? y.t : t + bt; same = 1; last = x } } raw.push(q); return q }
    const take = (n: number) => { let v = 0; for (let i = 0; i < n; i++) v = v * 2 + next(true); return v }
    if (take(1) !== 0) continue
    let id = take(11), rtr = take(1); const ide = take(1); if (ide) { id = id * 262144 + take(18); rtr = take(1); take(1) } take(1)
    const dlc = Math.min(8, take(4)), data = rtr ? [] : Array.from({ length: dlc }, () => take(8)); let crc = 0; for (const b of raw) { const x = b ^ (crc >> 14 & 1); crc = (crc << 1) & 0x7FFF; if (x) crc ^= 0x4599 }
    const got = take(15); if (t > end || stuffErr) { after = t + bt * 7; if (stuffErr) out.push({ t0: s.t, t1: t, kind: 'frame', text: 'Stuffing error', error: true }); continue }
    next(false); const ack = next(false) === 0
    out.push({ t0: s.t, t1: t, kind: 'frame', value: id, text: `${hex(id, ide ? 8 : 3)} [${dlc}] ${rtr ? 'remote' : data.map(d => d.toString(16).toUpperCase().padStart(2, '0')).join(' ')}${got === crc ? '' : ' CRC error'}${ack ? '' : ' no ACK'}`, error: got !== crc }); after = t + bt * 7
  }
  return out
}

export function parseVcd(src: string): Capture {
  const scale = /\$timescale\s*(\d+)\s*(s|ms|us|ns|ps|fs)/.exec(src), u = scale ? +scale[1] * { s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9, ps: 1e-12, fs: 1e-15 }[scale[2] as 's'] : 1e-9
  const ch = new Map<string, Channel>(); for (const m of src.matchAll(/\$var\s+\w+\s+1\s+(\S+)\s+(\S+)[^$]*\$end/g)) ch.set(m[1], { name: m[2], edges: [] })
  let t = 0; for (const l of src.slice(src.indexOf('$enddefinitions')).split('\n').slice(1)) { const s = l.trim(); if (s[0] === '#') { t = +s.slice(1).split(/\s/)[0] * u; continue } const m = /^([01])(\S+)$/.exec(s), c = m && ch.get(m[2]); if (c && c.edges[c.edges.length - 1]?.v !== +m![1]) c.edges.push({ t, v: +m![1] as 0 | 1 }) }
  return { channels: [...ch.values()].filter(c => c.edges.length), end: t }
}
/** CSV with a time column, or plain samples when a rate is given. */
export function parseLogicCsv(src: string, rate?: number): Capture {
  const rows = src.split(/\r?\n/).filter(l => l.trim() && !l.startsWith(';') && !l.startsWith('#')).map(l => l.split(/[,;\t]/).map(s => s.trim())); if (!rows.length) return { channels: [], end: 0 }
  const head = rows[0].some(c => !/^-?[\d.eE+-]+$/.test(c)) ? rows.shift()! : rows[0].map((_, i) => `D${i}`), timed = /time|^t$/i.test(head[0]), k = timed ? 1 : 0
  const ch: Channel[] = head.slice(k).map(name => ({ name, edges: [] })); let t = 0
  rows.forEach((r, i) => { t = timed ? +r[0] : i / (rate ?? 1e6); ch.forEach((c, j) => { const v = +r[j + k] > 0.5 ? 1 : 0; if (c.edges[c.edges.length - 1]?.v !== v) c.edges.push({ t, v }) }) })
  return { channels: ch, end: t }
}
