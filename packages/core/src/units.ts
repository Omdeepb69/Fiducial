const SI: Record<string, number> = { f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3, '': 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9 }

/** Reads engineering values: 4k7, 100n, 0R1, 10uF, 5.1kΩ. Returns NaN when it is not a value. */
export function parseValue(s: string): number {
  const t = s.trim().replace(/\s+/g, '').replace(/(ohms?|Ω|F|H|V|A|Hz)$/i, '').replace(/,/g, '.')
  let m = /^([\d.]+)([fpnuµμmkKMG]?)$/.exec(t)
  if (m) return parseFloat(m[1]) * SI[m[2]]
  m = /^(\d+)([fpnuµμmkKMGR])(\d+)$/.exec(t)
  if (m) return parseFloat(`${m[1]}.${m[3]}`) * (m[2] === 'R' ? 1 : SI[m[2]])
  m = /^([\d.]+)R$/.exec(t)
  return m ? parseFloat(m[1]) : NaN
}

export function fmt(v: number, unit = '', digits = 3): string {
  if (!Number.isFinite(v)) return '—'
  if (v === 0) return `0 ${unit}`.trim()
  const a = Math.abs(v)
  const p: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']]
  const [d, s] = p.find(([d]) => a >= d * 0.99999) ?? p[p.length - 1]
  return `${Number((v / d).toPrecision(digits))} ${s}${unit}`.trim()
}

/** ngspice reads M as milli, so mega has to be written out. */
export const spiceNum = (v: number) => v.toExponential(6)
