/** What the Android app offers this page. Calls return at once with their answer. The Kotlin side is Engine.kt. */
export interface Native {
  ready(): void
  failed(message: string): void
  /** Runs one statement. Answers {"c": column names, "r": rows} or {"e": message}. Bytes travel as {"b": base64}. */
  sql(db: string, sql: string, args: string): string
  seal(s: string): string
  open(s: string): string
  read(name: string): string
  write(name: string, base64: string): void
  /** The request that waits under this number, as JSON. */
  take(id: number): string
  reply(id: number, status: number, json: string): void
  file(id: number, name: string, type: string, base64: string): void
  event(json: string): void
  fetch(id: number, json: string): void
  abort(id: number): void
  /** What the network delivered since the last call, as a JSON list. */
  net(id: number): string
}
export const native = (globalThis as unknown as { phone: Native }).phone

export function toBase64(b: Uint8Array): string { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s) }
export function fromBase64(t: string): Uint8Array<ArrayBuffer> { const s = atob(t), b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b }
