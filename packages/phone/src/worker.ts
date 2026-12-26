import type { Project } from '../../core/src/types.ts'
import { tasks, type Tasks } from '../../server/src/tasks.ts'
addEventListener('message', async (m: MessageEvent<{ task: keyof Tasks; project: Project; args: never }>) => {
  try { postMessage({ result: await tasks[m.data.task](m.data.project, m.data.args, progress => postMessage({ progress })) }) } catch (e) { postMessage({ error: (e as Error).message || String(e) }) }
})
