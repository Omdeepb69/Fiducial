import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListPromptsRequestSchema, GetPromptRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Store } from '../../server/src/store.ts'
import { PartLibrary } from '../../server/src/library.ts'
import { ModelStore } from '../../server/src/models3d.ts'
import { Research } from '../../server/src/research.ts'
import { Builder } from '../../server/src/build.ts'
import { Pool } from '../../server/src/pool.ts'
import { callTool, Draft, jsonSchema, propose, summary, toolByName, TOOLS, type Ctx, type Services } from '../../server/src/tools.ts'
import { AGENTS } from '../../server/src/ai.ts'

const ROOT = process.env.FIDUCIAL_ROOT ?? resolve(import.meta.dirname, '../../..'), cache = process.env.FIDUCIAL_CACHE ?? join(homedir(), '.cache/fiducial')
const store = new Store(process.env.FIDUCIAL_DATA ?? join(homedir(), '.local/share/fiducial')), lib = new PartLibrary(process.env.FIDUCIAL_LIBRARY ?? join(ROOT, 'data/library.sqlite'))
const readOnly = process.argv.includes('--read-only'), user = store.localUser()
const s: Services = { store, lib, pool: new Pool(2, new URL('../../server/src/worker.ts', import.meta.url)), models: new ModelStore(join(cache, 'models')), research: new Research(store, lib), builder: new Builder(join(cache, 'builds'), join(cache, 'arduino')), changed: () => {} }
const c: Ctx = { s, user, agent: 'MCP client', open: id => { store.require(id, user.id, 'read'); c.draft = new Draft(store.get(id)) }, propose: async (t, w) => { store.require(c.draft!.base.id, user.id, 'edit'); const q = await propose(s, c.draft!, user.name, server.getClientVersion()?.name ?? 'MCP client', t, w); c.draft = new Draft(store.get(q.project)); return q } }
const offered = TOOLS.filter(t => t.name !== 'serial_tail' && (!readOnly || t.group !== 'edit'))

const server = new Server({ name: 'fiducial', version: (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version }, { capabilities: { tools: {}, resources: {}, prompts: {} }, instructions: 'Fiducial holds hardware projects: schematic, board, firmware and research. Call list_projects, then open_project. Edits collect in a private draft. Call submit_changes to send them to the user, who approves or rejects them in the app. Never invent parts; search_parts lists what exists.' })
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: offered.map(t => ({ name: t.name, description: t.description, inputSchema: jsonSchema(t), annotations: { readOnlyHint: t.group === 'read', destructiveHint: false, openWorldHint: t.group === 'research' } })) }))
server.setRequestHandler(CallToolRequestSchema, async q => { try { const t = toolByName.get(q.params.name); if (!t || !offered.includes(t)) throw new Error(`${q.params.name} is not available`); return { content: [{ type: 'text', text: await callTool(q.params.name, q.params.arguments, c) }] } } catch (e) { return { isError: true, content: [{ type: 'text', text: (e as Error).message }] } } })
server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: store.list(user.id).map(p => ({ uri: `fiducial://project/${p.id}`, name: p.name, description: `${p.parts} parts, revision ${p.rev}`, mimeType: 'application/json' })) }))
server.setRequestHandler(ReadResourceRequestSchema, q => { const id = /^fiducial:\/\/project\/([\w-]+)$/.exec(q.params.uri)?.[1]; if (!id) throw new Error('There is no such resource'); store.require(id, user.id, 'read'); return { contents: [{ uri: q.params.uri, mimeType: 'application/json', text: JSON.stringify(summary(store.get(id))) }] } })
server.setRequestHandler(ListPromptsRequestSchema, () => ({ prompts: AGENTS.map(a => ({ name: a.id, description: `${a.name}. ${a.job}`, arguments: [{ name: 'task', description: 'What you need', required: true }] })) }))
server.setRequestHandler(GetPromptRequestSchema, q => { const a = AGENTS.find(x => x.id === q.params.name); if (!a) throw new Error('There is no such prompt'); return { messages: [{ role: 'user', content: { type: 'text', text: `Act as the ${a.name.toLowerCase()} for a Fiducial project. ${a.prompt}\n\nTask: ${q.params.arguments?.task ?? ''}` } }] } })
await server.connect(new StdioServerTransport())
