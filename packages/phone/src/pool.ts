// Stands in for packages/server/src/pool.ts: the same queue, with the workers a phone has.
import type { Project } from '../../core/src/types.ts'
import type { Tasks } from '../../server/src/tasks.ts'

type Tell = (p: { done: number; total: number }) => void
interface Job { task: string; project: Project; args: unknown; done: (v: unknown) => void; fail: (e: Error) => void; progress?: Tell; seconds: number }
export class Pool {
  private idle: Worker[] = []; private all = new Set<Worker>(); private queue: Job[] = []
  private size: number; private script: URL
  constructor(size: number, script: URL) { this.size = size; this.script = script }
  run<K extends keyof Tasks>(task: K, project: Project, args: Parameters<Tasks[K]>[1] extends infer A ? A : never, progress?: Tell, timeout = 300000): Promise<Awaited<ReturnType<Tasks[K]>>> {
    return new Promise((done, fail) => { this.queue.push({ task, project, args, done: done as Job['done'], fail, progress, seconds: timeout / 1000 }); this.pump() })
  }
  private pump() {
    while (this.queue.length) {
      let w = this.idle.pop()
      if (!w) { if (this.all.size >= this.size) return; w = new Worker(this.script, { type: 'module' }); this.all.add(w) }
      const j = this.queue.shift()!, me = w
      const end = () => { clearInterval(clock); me.onmessage = me.onerror = me.onmessageerror = null }
      const kill = (e: Error) => { end(); this.all.delete(me); me.terminate(); j.fail(e); this.pump() }
      // Counts seconds the app was awake. A phone may freeze it for hours, and that is not the work being slow.
      let awake = 0; const clock = setInterval(() => { if (++awake > j.seconds) kill(new Error(`${j.task} took longer than ${j.seconds} seconds and was stopped`)) }, 1000)
      me.onmessage = (m: MessageEvent<{ progress?: { done: number; total: number }; result?: unknown; error?: string }>) => { const d = m.data; if (d.progress) return j.progress?.(d.progress); end(); this.idle.push(me); if (d.error !== undefined) j.fail(new Error(d.error)); else j.done(d.result); this.pump() }
      me.onerror = e => { e.preventDefault(); kill(new Error(e.message || 'The phone stopped this work, probably because memory ran out')) }
      me.onmessageerror = () => kill(new Error('The result could not be read'))
      me.postMessage({ task: j.task, project: j.project, args: j.args })
    }
  }
  close() { for (const w of this.all) w.terminate() }
}
