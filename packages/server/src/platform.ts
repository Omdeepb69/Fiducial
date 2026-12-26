// What the engine needs from the machine it runs on. The phone build swaps this file for packages/phone/src/platform.ts.
import { DatabaseSync } from 'node:sqlite'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'

export type Value = string | number | null | Uint8Array
export interface Statement { get(...a: Value[]): unknown; all(...a: Value[]): unknown[]; run(...a: Value[]): unknown }
export interface Database { prepare(sql: string): Statement; exec(sql: string): void }
export interface Secrets { seal(s: string): string; open(s: string): string }

export const deflate = (s: string): Uint8Array => deflateSync(s)
export const inflate = (b: unknown): string => inflateSync(b as Uint8Array).toString()

export function openData(dir: string): { db: Database; secrets: Secrets } {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const kf = join(dir, 'secret.key'); if (!existsSync(kf)) { writeFileSync(kf, randomBytes(32), { mode: 0o600 }); chmodSync(kf, 0o600) }
  const key = readFileSync(kf), db = new DatabaseSync(join(dir, 'fiducial.db')); chmodSync(join(dir, 'fiducial.db'), 0o600)
  return { db: db as unknown as Database, secrets: {
    seal(s) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), b = Buffer.concat([c.update(s, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), b]).toString('base64') },
    open(s) { const b = Buffer.from(s, 'base64'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8') },
  } }
}
export const openLibrary = (path: string): Database => new DatabaseSync(path, { readOnly: true }) as unknown as Database

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
export const hmac = (key: string, text: string) => createHmac('sha256', key).update(text).digest('hex')
export const sameHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
export const random = (n: number): Uint8Array => randomBytes(n)
export const newToken = () => 'fid_' + randomBytes(32).toString('base64url')
export const hashPassword = (password: string) => { const salt = randomBytes(16); return salt.toString('hex') + ':' + scryptSync(password, salt, 32).toString('hex') }
export const checkPassword = (password: string, stored: string) => { const [s, h] = stored.split(':'); return timingSafeEqual(scryptSync(password, Buffer.from(s, 'hex'), 32), Buffer.from(h, 'hex')) }

/** A folder for things that can be fetched again. */
export interface Cache { read(name: string): Uint8Array | undefined; write(name: string, b: Uint8Array): void }
export function openCache(dir: string): Cache { mkdirSync(dir, { recursive: true }); return { read: n => existsSync(join(dir, n)) ? readFileSync(join(dir, n)) : undefined, write: (n, b) => writeFileSync(join(dir, n), b) } }

/** Where the solid modeller finds its binary. */
export const cadOptions = () => ({ wasmBinary: readFileSync(process.env.FIDUCIAL_OCC_WASM ?? createRequire(import.meta.url).resolve('replicad-opencascadejs/wasm')) })
/** Claude can also find a key or sign-in that already exists on a computer. */
export const claudeEnv = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)
export const claudeOptions = {}
export const onPhone = false
