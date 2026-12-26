import { Worker } from 'node:worker_threads'
import type { Project } from '../../core/src/types.ts'
import type { Tasks } from './worker.ts'

interface Job { task: string; project: Project; args: unknown; done: (v: unknown) => void; fail: (e: Error) => void; progress?: (p: { done: number; total: number }) => void; timeout: number }

/** Heavy engineering work runs here so the interface never waits for it. */
export class Pool {
  private idle: Worker[] = []; private all = new Set<Worker>(); private queue: Job[] = []
  private size: number; private script: URL
  constructor(size: number, script: URL) { this.size = size; this.script = script }
  run<K extends keyof Tasks>(task: K, project: Project, args: Parameters<Tasks[K]>[1] extends infer A ? A : never, progress?: Job['progress'], timeout = 90000): Promise<Awaited<ReturnType<Tasks[K]>>> {
    return new Promise((done, fail) => { this.queue.push({ task, project, args, done: done as Job['done'], fail, progress, timeout }); this.pump() })
  }
  private pump() {
    while (this.queue.length) {
      let w = this.idle.pop()
      if (!w) { if (this.all.size >= this.size) return; w = new Worker(this.script, { execArgv: ['--no-warnings'] }); w.unref(); this.all.add(w) }
      const j = this.queue.shift()!, me = w
      const kill = (e: Error) => { off(); this.all.delete(me); void me.terminate(); j.fail(e); this.pump() }
      const timer = setTimeout(() => kill(new Error(`${j.task} took longer than ${j.timeout / 1000} seconds and was stopped`)), j.timeout)
      const msg = (m: { progress?: { done: number; total: number }; result?: unknown; error?: string }) => { if (m.progress) return j.progress?.(m.progress); off(); this.idle.push(me); if (m.error !== undefined) j.fail(new Error(m.error)); else j.done(m.result); this.pump() }
      const err = (e: Error) => kill(e), exit = () => kill(new Error('The worker stopped unexpectedly'))
      const off = () => { clearTimeout(timer); me.off('message', msg); me.off('error', err); me.off('exit', exit) }
      me.on('message', msg); me.on('error', err); me.on('exit', exit); me.postMessage({ task: j.task, project: j.project, args: j.args })
    }
  }
  close() { for (const w of this.all) void w.terminate() }
}
