// The whole engine, running on the phone. The app calls it the way the desktop interface calls the server.
import { createApi, errorCode, File, type Send } from '../../server/src/api.ts'
import { Ai } from '../../server/src/ai.ts'
import { PartLibrary } from '../../server/src/library.ts'
import { ModelStore } from '../../server/src/models3d.ts'
import { Pool } from '../../server/src/pool.ts'
import { Research } from '../../server/src/research.ts'
import { HttpError, Store, type Session } from '../../server/src/store.ts'
import type { Services } from '../../server/src/tools.ts'
import { strToU8 } from 'fflate'
import { native, toBase64 } from './native.ts'
import { arrived, install } from './net.ts'

function start() {
  install()
  const store = new Store('data'), lib = new PartLibrary('library'), user = store.localUser(), me: { s: Session } = { s: { user, scopes: ['read', 'approve', 'edit', 'admin'], tokenId: 'phone', device: 'This phone' } }
  const send: Send = (m, to) => { if (to(me)) native.event(JSON.stringify(m)) }
  const changed = (project: string) => { let rev = 0; try { rev = store.get(project).rev } catch { /* removed */ } send({ type: 'project', project, rev }, () => true) }
  const svc: Services = { store, lib, pool: new Pool(Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 2)), new URL('/worker.js', location.href)), models: new ModelStore('models'), research: new Research(store, lib), changed }
  const api = createApi(svc, new Ai(svc), send)

  const desk = (what: string) => () => { throw new HttpError(501, `${what} needs a computer. Connect one in Settings and open the board there.`) }
  api.on('POST', '/projects/:id/firmware/build', 'edit', desk('Compiling')); api.on('POST', '/projects/:id/firmware/flash', 'read', desk('Flashing')); api.on('POST', '/projects/:id/firmware/bench', 'read', desk('The virtual bench'))

  const call = async (id: number) => {
    const q = JSON.parse(native.take(id)) as { method: string; path: string; body?: Record<string, never> }
    try {
      const url = new URL('/api' + q.path, location.href), r = api.find(q.method, decodeURIComponent(url.pathname), me.s)
      const v = await r.h({ m: r.m, q: url.searchParams, body: q.body ?? {}, s: me.s, ip: '', remote: false, cookie() {} })
      if (v instanceof File) native.file(id, v.name, v.type, toBase64(typeof v.body === 'string' ? strToU8(v.body) : v.body)); else native.reply(id, 200, JSON.stringify(v ?? {}))
    } catch (e) { native.reply(id, errorCode(e), JSON.stringify({ error: (e as Error).message || String(e) })) }
  }
  Object.assign(globalThis, { fiducial: { call: (id: number) => void call(id), arrived } })
  native.ready()
  void api.watchTopics(); setInterval(() => void api.watchTopics(), 15 * 60000)
}
try { start() } catch (e) { native.failed((e as Error).message || String(e)) }
