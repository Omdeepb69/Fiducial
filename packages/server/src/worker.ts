import { parentPort } from 'node:worker_threads'
import type { Project } from '../../core/src/types.ts'
import { tasks, type Tasks } from './tasks.ts'

parentPort!.on('message', async (m: { task: keyof Tasks; project: Project; args: never }) => {
  try { parentPort!.postMessage({ result: await tasks[m.task](m.project, m.args, progress => parentPort!.postMessage({ progress })) }) } catch (e) { parentPort!.postMessage({ error: (e as Error).message || String(e) }) }
})
