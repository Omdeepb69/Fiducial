import { fromBase64, native, toBase64 } from './native.ts'

type Part = { status: number; text: string; headers: [string, string][]; url: string } | { data: string } | { end: true } | { error: string }
let last = 0; const open = new Map<number, () => void>()
/** Called by the app when something arrived. */
export const arrived = (id: number) => open.get(id)?.()

/** Sends requests through the app. A web page may not read answers from most research services, the app may. */
async function outside(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const q = new Request(input, { ...init, signal: null }), signal = init?.signal ?? (input instanceof Request ? input.signal : undefined), id = ++last
  // A page may not set these itself, so they are read from what the caller passed.
  const headers = new Map<string, string>(q.headers); new Headers(init?.headers).forEach((v, k) => headers.set(k, v)); for (const [k, v] of Object.entries(init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers) ? init.headers : {})) if (typeof v === 'string') headers.set(k.toLowerCase(), v)
  const body = q.method === 'GET' || q.method === 'HEAD' ? undefined : toBase64(new Uint8Array(await q.arrayBuffer()))
  signal?.throwIfAborted()
  return new Promise((ok, no) => {
    let out: ReadableStreamDefaultController<Uint8Array> | undefined, over = false
    const stop = () => { over = true; open.delete(id); signal?.removeEventListener('abort', abort) }
    const fail = (e: unknown) => { if (over) return; stop(); if (out) out.error(e); else no(e) }
    const abort = () => { native.abort(id); fail(signal!.reason ?? new DOMException('Stopped', 'AbortError')) }
    let hold: ReadableStreamDefaultController<Uint8Array> | undefined; const stream = new ReadableStream<Uint8Array>({ start(c) { hold = c }, cancel() { native.abort(id); stop() } })
    open.set(id, () => {
      for (const p of JSON.parse(native.net(id)) as Part[]) {
        if (over) return
        if ('status' in p) { out = hold!; const none = p.status === 204 || p.status === 304, r = new Response(none ? null : stream, { status: p.status, statusText: p.text, headers: p.headers }); Object.defineProperty(r, 'url', { value: p.url }); ok(r) }
        else if ('data' in p) out!.enqueue(fromBase64(p.data)); else if ('end' in p) { stop(); out!.close() } else fail(new TypeError(p.error))
      }
    })
    signal?.addEventListener('abort', abort); native.fetch(id, JSON.stringify({ url: q.url, method: q.method, headers: [...headers], body }))
  })
}
export function install() {
  const inside = globalThis.fetch.bind(globalThis)
  globalThis.fetch = (input, init) => new URL(input instanceof Request ? input.url : String(input), location.href).origin === location.origin ? inside(input, init) : outside(input, init)
  // Older web views cannot loop over a stream.
  const S = ReadableStream.prototype as unknown as { [Symbol.asyncIterator]?: unknown }
  if (!S[Symbol.asyncIterator]) S[Symbol.asyncIterator] = async function* (this: ReadableStream) { const r = this.getReader(); try { for (;;) { const { done, value } = await r.read(); if (done) return; yield value } } finally { r.releaseLock() } }
}
