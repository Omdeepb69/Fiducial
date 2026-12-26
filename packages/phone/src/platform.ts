// Stands in for packages/server/src/platform.ts when the engine is built for a phone.
import { strFromU8, strToU8, unzlibSync, zlibSync } from 'fflate'
import type { Cache, Database, Secrets, Value } from '../../server/src/platform.ts'
import { fromBase64, native, toBase64 } from './native.ts'

export type { Cache, Database, Secrets, Statement, Value } from '../../server/src/platform.ts'
export const deflate = (s: string): Uint8Array => zlibSync(strToU8(s), { level: 6 })
export const inflate = (b: unknown): string => strFromU8(unzlibSync(b as Uint8Array))

function database(name: string): Database {
  const run = (sql: string, a: Value[]): Record<string, unknown>[] => {
    const r = JSON.parse(native.sql(name, sql, JSON.stringify(a.map(v => v instanceof Uint8Array ? { b: toBase64(v) } : v)))) as { c: string[]; r: unknown[][]; e?: string }
    if (r.e !== undefined) throw new Error(r.e)
    return r.r.map(row => Object.fromEntries(row.map((v, i) => [r.c[i], v && typeof v === 'object' ? fromBase64((v as { b: string }).b) : v])))
  }
  // None of the statements given to exec holds a semicolon inside a text.
  return { prepare: sql => ({ get: (...a) => run(sql, a)[0], all: (...a) => run(sql, a), run: (...a) => run(sql, a) }), exec: sql => { for (const s of sql.split(';')) if (s.trim()) run(s, []) } }
}
export const openData = (_dir: string): { db: Database; secrets: Secrets } => ({ db: database('data'), secrets: { seal: s => native.seal(s), open(s) { try { return native.open(s) } catch { throw new Error('The saved AI key cannot be read on this phone. Enter it again in Settings.') } } } })
export const openLibrary = (_path: string): Database => database('library')
export const openCache = (_dir: string): Cache => ({ read: n => { const t = native.read(n); return t ? fromBase64(t) : undefined }, write: (n, b) => native.write(n, toBase64(b)) })

// Accounts, passwords and pairing codes belong to a server that others connect to. A phone is never one.
const never = (): never => { throw new Error('A phone does not accept connections') }
export const sha256: (s: string) => string = never
export const hmac: (key: string, text: string) => string = never
export const sameHex: (a: string, b: string) => boolean = never
export const newToken: () => string = never
export const hashPassword: (password: string) => string = never
export const checkPassword: (password: string, stored: string) => boolean = never
export const random = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n))

export const cadOptions = () => ({ locateFile: () => '/cad.wasm' })
export const claudeEnv = () => false
/** The key comes from the phone's own key store, and requests leave through the app, not a web page. */
export const claudeOptions = { dangerouslyAllowBrowser: true }
export const onPhone = true
