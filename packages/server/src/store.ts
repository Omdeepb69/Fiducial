import { DatabaseSync } from 'node:sqlite'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import type { Project } from '../../core/src/types.ts'
import { applyOps, describeOp, uid, type Op } from '../../core/src/ops.ts'

export class HttpError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status } }
export type Role = 'owner' | 'editor' | 'reviewer' | 'viewer'
export type Scope = 'read' | 'approve' | 'edit' | 'hardware' | 'admin'
export interface User { id: string; name: string; handle: string }
export interface Session { user: User; scopes: Scope[]; tokenId: string; device: string }
export interface Checks { erc: { error: number; warning: number; unknown: number }; drc?: { error: number; warning: number; open: number } }
export interface Proposal { id: string; project: string; baseRev: number; author: string; agent?: string; title: string; rationale: string; ops: Op[]; steps: string[]; status: 'open' | 'approved' | 'rejected'; created: string; decided?: string; decidedBy?: string; before?: Checks; after?: Checks }
export interface Revision { rev: number; at: string; author: string; summary: string; steps: string[] }
export interface ProjectCard { id: string; name: string; description: string; rev: number; updated: string; owner: string; ownerName: string; role?: Role; visibility: 'private' | 'public'; parts: number; mcu: string; stars: number; starred: boolean; forkedFrom?: string; license: string; openProposals: number }

const z = (o: unknown) => deflateSync(JSON.stringify(o)), unz = <T>(b: unknown) => JSON.parse(inflateSync(b as Uint8Array).toString()) as T
const sha = (s: string) => createHash('sha256').update(s).digest('hex'), now = () => new Date().toISOString()

export class Store {
  readonly db: DatabaseSync; private key: Buffer; private version = 0
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const kf = join(dir, 'secret.key'); if (!existsSync(kf)) { writeFileSync(kf, randomBytes(32), { mode: 0o600 }); chmodSync(kf, 0o600) } this.key = readFileSync(kf)
    this.db = new DatabaseSync(join(dir, 'fiducial.db')); chmodSync(join(dir, 'fiducial.db'), 0o600)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS user(id TEXT PRIMARY KEY, name TEXT NOT NULL, handle TEXT UNIQUE NOT NULL, pass TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS token(id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, user TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE, device TEXT, scopes TEXT, created TEXT, seen TEXT, expires TEXT);
CREATE TABLE IF NOT EXISTS project(id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES user(id), name TEXT, description TEXT, rev INT, updated TEXT, visibility TEXT DEFAULT 'private', license TEXT DEFAULT '', forked TEXT, parts INT, mcu TEXT, body BLOB);
CREATE TABLE IF NOT EXISTS revision(project TEXT REFERENCES project(id) ON DELETE CASCADE, rev INT, at TEXT, author TEXT, summary TEXT, steps TEXT, body BLOB, PRIMARY KEY(project, rev));
CREATE TABLE IF NOT EXISTS proposal(id TEXT PRIMARY KEY, project TEXT REFERENCES project(id) ON DELETE CASCADE, status TEXT, created TEXT, body BLOB);
CREATE TABLE IF NOT EXISTS member(project TEXT REFERENCES project(id) ON DELETE CASCADE, user TEXT REFERENCES user(id) ON DELETE CASCADE, role TEXT, PRIMARY KEY(project, user));
CREATE TABLE IF NOT EXISTS star(project TEXT REFERENCES project(id) ON DELETE CASCADE, user TEXT, PRIMARY KEY(project, user));
CREATE TABLE IF NOT EXISTS comment(id TEXT PRIMARY KEY, project TEXT REFERENCES project(id) ON DELETE CASCADE, user TEXT, target TEXT, body TEXT, at TEXT, resolved INT DEFAULT 0);
CREATE TABLE IF NOT EXISTS report(id TEXT PRIMARY KEY, user TEXT, question TEXT, status TEXT, at TEXT, project TEXT, body BLOB);
CREATE TABLE IF NOT EXISTS monitor(id TEXT PRIMARY KEY, user TEXT, kind TEXT, query TEXT, every INT, last TEXT, seen TEXT DEFAULT '[]', created TEXT);
CREATE TABLE IF NOT EXISTS alert(id TEXT PRIMARY KEY, user TEXT, monitor TEXT, title TEXT, url TEXT, detail TEXT, source TEXT, at TEXT, read INT DEFAULT 0);
CREATE TABLE IF NOT EXISTS node(id TEXT PRIMARY KEY, kind TEXT, title TEXT, url TEXT, date TEXT, source TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS edge(a TEXT, b TEXT, rel TEXT, source TEXT, confidence TEXT, at TEXT, PRIMARY KEY(a, b, rel));
CREATE TABLE IF NOT EXISTS usage(at TEXT, user TEXT, provider TEXT, model TEXT, agent TEXT, project TEXT, tin INT, tout INT, tcache INT, usd REAL);
CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY, project TEXT, agent TEXT, role TEXT, body TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS setting(user TEXT, k TEXT, v TEXT, PRIMARY KEY(user, k));`)
    this.version = this.dataVersion()
  }
  private one<T>(sql: string, ...a: (string | number | null)[]) { return this.db.prepare(sql).get(...a) as T | undefined }
  private many<T>(sql: string, ...a: (string | number | null)[]) { return this.db.prepare(sql).all(...a) as T[] }
  private exec(sql: string, ...a: (string | number | null | Uint8Array)[]) { return this.db.prepare(sql).run(...a) }
  private tx<T>(f: () => T): T { this.db.exec('BEGIN IMMEDIATE'); try { const r = f(); this.db.exec('COMMIT'); return r } catch (e) { this.db.exec('ROLLBACK'); throw e } }
  private dataVersion() { return (this.db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version }
  /** True when another process, such as the MCP server, has written since the last call. */
  changedOutside() { const v = this.dataVersion(); if (v === this.version) return false; this.version = v; return true }
  revisions() { return new Map(this.many<{ id: string; rev: number }>('SELECT id, rev FROM project').map(r => [r.id, r.rev])) }
  proposalCount() { return this.one<{ n: number }>("SELECT count(*) n FROM proposal WHERE status='open'")!.n }

  seal(s: string) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', this.key, iv), b = Buffer.concat([c.update(s, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), b]).toString('base64') }
  open(s: string) { const b = Buffer.from(s, 'base64'), d = createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8') }

  // Accounts and devices
  localUser(): User { const u = this.one<User>('SELECT id, name, handle FROM user ORDER BY created LIMIT 1'); return u ?? this.createUser('You', 'me') }
  createUser(name: string, handle: string, password?: string): User {
    const h = handle.trim().toLowerCase(); if (!/^[a-z0-9][a-z0-9_-]{1,29}$/.test(h)) throw new HttpError(400, 'Use 2 to 30 letters, digits, dashes or underscores for the handle')
    if (password !== undefined && password.length < 10) throw new HttpError(400, 'Use a password of at least 10 characters')
    if (this.one('SELECT 1 FROM user WHERE handle=?', h)) throw new HttpError(409, 'That handle is taken')
    const u = { id: uid('u'), name: name.trim().slice(0, 60) || h, handle: h }, salt = randomBytes(16)
    this.exec('INSERT INTO user VALUES(?,?,?,?,?)', u.id, u.name, u.handle, password === undefined ? null : salt.toString('hex') + ':' + scryptSync(password, salt, 32).toString('hex'), now()); return u
  }
  login(handle: string, password: string): User { const r = this.one<User & { pass: string | null }>('SELECT id, name, handle, pass FROM user WHERE handle=?', handle.trim().toLowerCase()), [s, h] = (r?.pass ?? '00:' + '00'.repeat(32)).split(':'); if (!timingSafeEqual(scryptSync(password, Buffer.from(s, 'hex'), 32), Buffer.from(h, 'hex')) || !r?.pass) throw new HttpError(401, 'That handle and password do not match'); return { id: r.id, name: r.name, handle: r.handle } }
  issue(user: string, device: string, scopes: Scope[], days = 90) { const t = 'fid_' + randomBytes(32).toString('base64url'), id = uid('d'); this.exec('INSERT INTO token VALUES(?,?,?,?,?,?,?,?)', id, sha(t), user, device.slice(0, 80), scopes.join(), now(), now(), new Date(Date.now() + days * 864e5).toISOString()); return { token: t, id } }
  session(t: string | undefined): Session | undefined { if (!t) return undefined; const r = this.one<{ id: string; user: string; device: string; scopes: string; expires: string; name: string; handle: string; seen: string }>('SELECT t.*, u.name, u.handle FROM token t JOIN user u ON u.id=t.user WHERE hash=?', sha(t)); if (!r || r.expires < now()) return undefined; if (Date.now() - Date.parse(r.seen) > 60000) this.exec('UPDATE token SET seen=? WHERE id=?', now(), r.id); return { user: { id: r.user, name: r.name, handle: r.handle }, scopes: r.scopes.split(',') as Scope[], tokenId: r.id, device: r.device } }
  devices(user: string) { return this.many<{ id: string; device: string; scopes: string; created: string; seen: string }>('SELECT id, device, scopes, created, seen FROM token WHERE user=? AND expires>? ORDER BY seen DESC', user, now()) }
  revoke(user: string, id: string) { this.exec('DELETE FROM token WHERE id=? AND user=?', id, user) }
  private pairs = new Map<string, { user: string; scopes: Scope[]; until: number }>()
  private pairFails: number[] = []
  /** 60 bits from an alphabet without look-alikes, so a recorded exchange cannot be guessed offline. */
  pairCode(user: string, scopes: Scope[]) { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; for (const [k, v] of this.pairs) if (v.until < Date.now() || v.user === user) this.pairs.delete(k); const c = Array.from(randomBytes(12), b => A[b & 31]).join(''); this.pairs.set(c, { user, scopes, until: Date.now() + 5 * 60000 }); return { code: c.match(/.{4}/g)!.join('-'), expires: new Date(Date.now() + 5 * 60000).toISOString() } }
  /** The phone proves it knows the code and names the certificate it saw. A machine in the middle shows a different certificate, so its proof fails. */
  claim(proof: string, nonce: string, fingerprint: string, device: string) {
    this.pairFails = this.pairFails.filter(t => t > Date.now() - 60000); if (this.pairFails.length >= 5) throw new HttpError(429, 'Too many failed attempts. Wait a minute and try again.')
    if (!/^[0-9a-f]{64}$/.test(proof) || !/^[0-9a-f]{16,64}$/.test(nonce)) throw new HttpError(400, 'The pairing request is malformed')
    for (const [code, p] of this.pairs) if (p.until > Date.now() && timingSafeEqual(createHmac('sha256', code).update(`phone:${nonce}:${fingerprint}`).digest(), Buffer.from(proof, 'hex'))) { this.pairs.delete(code); return { ...this.issue(p.user, device, p.scopes, 365), scopes: p.scopes, confirm: createHmac('sha256', code).update(`desktop:${nonce}:${fingerprint}`).digest('hex') } }
    this.pairFails.push(Date.now()); throw new HttpError(401, 'That code is wrong or has expired')
  }

  // Projects
  role(id: string, user: string): Role | undefined { const p = this.one<{ owner: string; visibility: string }>('SELECT owner, visibility FROM project WHERE id=?', id); if (!p) return undefined; if (p.owner === user) return 'owner'; const m = this.one<{ role: Role }>('SELECT role FROM member WHERE project=? AND user=?', id, user); return m?.role ?? (p.visibility === 'public' ? 'viewer' : undefined) }
  require(id: string, user: string, need: 'read' | 'review' | 'edit' | 'own'): Role { const r = this.role(id, user), ok = r && { read: true, review: r !== 'viewer', edit: r === 'owner' || r === 'editor', own: r === 'owner' }[need]; if (!r) throw new HttpError(404, 'That project does not exist or is not shared with you'); if (!ok) throw new HttpError(403, `Your role on this project is ${r}, which does not allow that`); return r }
  get(id: string): Project { const r = this.one<{ body: Uint8Array }>('SELECT body FROM project WHERE id=?', id); if (!r) throw new HttpError(404, 'That project does not exist'); return unz<Project>(r.body) }
  private cards(where: string, user: string, ...a: (string | number)[]): ProjectCard[] { return this.many<Record<string, never>>(`SELECT p.id, p.name, p.description, p.rev, p.updated, p.owner, u.name ownerName, p.visibility, p.license, p.forked forkedFrom, p.parts, p.mcu, (SELECT count(*) FROM star s WHERE s.project=p.id) stars, EXISTS(SELECT 1 FROM star s WHERE s.project=p.id AND s.user=?) starred, (SELECT count(*) FROM proposal q WHERE q.project=p.id AND q.status='open') openProposals FROM project p JOIN user u ON u.id=p.owner WHERE ${where}`, user, ...a).map(r => ({ ...(r as unknown as ProjectCard), starred: !!(r as unknown as { starred: number }).starred, role: this.role((r as unknown as { id: string }).id, user) })) }
  list(user: string) { return this.cards('p.owner=? OR p.id IN (SELECT project FROM member WHERE user=?) ORDER BY p.updated DESC', user, user, user) }
  community(user: string, q = '') { return this.cards("p.visibility='public' AND (p.name LIKE ? OR p.description LIKE ? OR p.mcu LIKE ?) ORDER BY stars DESC, p.updated DESC LIMIT 100", user, ...Array(3).fill(`%${q.replace(/[%_]/g, '')}%`)) }
  private mcu(p: Project) { return Object.values(p.components).map(c => c.part).find(x => /^(RF_Module:ESP|MCU_)/.test(x))?.split(':')[1] ?? '' }
  private write(p: Project, author: string, summary: string, steps: string[]) { const b = z(p); this.exec('UPDATE project SET name=?, description=?, rev=?, updated=?, parts=?, mcu=?, body=? WHERE id=?', p.name, p.description, p.rev, p.updated, Object.keys(p.components).length, this.mcu(p), b, p.id); this.exec('INSERT INTO revision VALUES(?,?,?,?,?,?,?)', p.id, p.rev, p.updated, author, summary.slice(0, 300), JSON.stringify(steps.slice(0, 60)), b) }
  create(p: Project, user: string, summary = 'Created the project', forked?: string): Project { const q = { ...p, rev: 1, updated: now() }; this.tx(() => { this.exec('INSERT INTO project(id, owner, forked) VALUES(?,?,?)', q.id, user, forked ?? null); this.write(q, this.name(user), summary, []) }); return q }
  private name(user: string) { return this.one<{ name: string }>('SELECT name FROM user WHERE id=?', user)?.name ?? user }
  commit(id: string, ops: Op[], author: string, summary?: string, baseRev?: number): Project {
    return this.tx(() => { const p = this.get(id); if (baseRev !== undefined && baseRev !== p.rev) throw new HttpError(409, `The project moved on to revision ${p.rev} while you were editing revision ${baseRev}`); const steps = ops.map(o => describeOp(p, o)), n = applyOps(p, ops); n.rev = p.rev + 1; this.write(n, author, summary ?? (steps.length === 1 ? steps[0] : `${steps[0]} and ${steps.length - 1} more`), steps); return n })
  }
  history(id: string): Revision[] { return this.many<{ rev: number; at: string; author: string; summary: string; steps: string }>('SELECT rev, at, author, summary, steps FROM revision WHERE project=? ORDER BY rev DESC LIMIT 300', id).map(r => ({ ...r, steps: JSON.parse(r.steps) })) }
  at(id: string, rev: number): Project { const r = this.one<{ body: Uint8Array }>('SELECT body FROM revision WHERE project=? AND rev=?', id, rev); if (!r) throw new HttpError(404, `Revision ${rev} does not exist`); return unz<Project>(r.body) }
  revert(id: string, rev: number, author: string): Project { return this.tx(() => { const cur = this.get(id), n = { ...this.at(id, rev), rev: cur.rev + 1, updated: now() }; this.write(n, author, `Went back to revision ${rev}`, []); return n }) }
  remove(id: string) { this.exec('DELETE FROM project WHERE id=?', id) }
  publish(id: string, visibility: 'private' | 'public', license: string) { this.exec('UPDATE project SET visibility=?, license=? WHERE id=?', visibility, license.slice(0, 60), id) }
  star(id: string, user: string, on: boolean) { if (on) this.exec('INSERT OR IGNORE INTO star VALUES(?,?)', id, user); else this.exec('DELETE FROM star WHERE project=? AND user=?', id, user) }
  members(id: string) { return this.many<{ id: string; name: string; handle: string; role: Role }>("SELECT u.id, u.name, u.handle, 'owner' role FROM project p JOIN user u ON u.id=p.owner WHERE p.id=? UNION ALL SELECT u.id, u.name, u.handle, m.role FROM member m JOIN user u ON u.id=m.user WHERE m.project=?", id, id) }
  setMember(id: string, handle: string, role: Role | null) { const u = this.one<{ id: string }>('SELECT id FROM user WHERE handle=?', handle.toLowerCase()); if (!u) throw new HttpError(404, `There is no account called ${handle}`); if (role === null) this.exec('DELETE FROM member WHERE project=? AND user=?', id, u.id); else this.exec('INSERT INTO member VALUES(?,?,?) ON CONFLICT DO UPDATE SET role=excluded.role', id, u.id, role) }
  comments(id: string) { return this.many<{ id: string; author: string; target: string; body: string; at: string; resolved: number }>('SELECT c.id, u.name author, c.target, c.body, c.at, c.resolved FROM comment c JOIN user u ON u.id=c.user WHERE project=? ORDER BY at', id) }
  comment(id: string, user: string, target: string, body: string) { const c = uid('m'); this.exec('INSERT INTO comment VALUES(?,?,?,?,?,?,0)', c, id, user, target.slice(0, 80), body.slice(0, 4000), now()); return c }
  resolve(id: string, project: string) { this.exec('UPDATE comment SET resolved=1 WHERE id=? AND project=?', id, project) }

  // Proposals: the only way an agent's edits reach a project
  propose(q: Omit<Proposal, 'id' | 'status' | 'created' | 'steps'>): Proposal { const p = this.get(q.project); applyOps(p, q.ops); const full: Proposal = { ...q, id: uid('c'), status: 'open', created: now(), steps: q.ops.map(o => describeOp(p, o)) }; let d = p; full.steps = q.ops.map(o => { const s = describeOp(d, o); try { d = applyOps(d, [o]) } catch { d = p } return s }); this.exec('INSERT INTO proposal VALUES(?,?,?,?,?)', full.id, full.project, 'open', full.created, z(full)); return full }
  proposals(project: string) { return this.many<{ body: Uint8Array }>('SELECT body FROM proposal WHERE project=? ORDER BY created DESC LIMIT 60', project).map(r => unz<Proposal>(r.body)) }
  proposal(id: string): Proposal { const r = this.one<{ body: Uint8Array }>('SELECT body FROM proposal WHERE id=?', id); if (!r) throw new HttpError(404, 'That proposal does not exist'); return unz<Proposal>(r.body) }
  decide(id: string, approve: boolean, by: string): { proposal: Proposal; project?: Project } {
    const q = this.proposal(id); if (q.status !== 'open') throw new HttpError(409, `This proposal was already ${q.status}`)
    let project: Project | undefined
    if (approve) { try { project = this.commit(q.project, q.ops, `${q.agent ?? q.author}, approved by ${by}`, q.title) } catch (e) { throw new HttpError(409, `It no longer fits the current design: ${(e as Error).message}. Ask the agent to redo it.`) } }
    const d: Proposal = { ...q, status: approve ? 'approved' : 'rejected', decided: now(), decidedBy: by }; this.exec('UPDATE proposal SET status=?, body=? WHERE id=?', d.status, z(d), id); return { proposal: d, project }
  }

  // Settings, usage, chat
  setting<T>(user: string, k: string, fallback: T): T { const r = this.one<{ v: string }>('SELECT v FROM setting WHERE user=? AND k=?', user, k); return r ? JSON.parse(r.v) as T : fallback }
  setSetting(user: string, k: string, v: unknown) { this.exec('INSERT INTO setting VALUES(?,?,?) ON CONFLICT DO UPDATE SET v=excluded.v', user, k, JSON.stringify(v)) }
  addUsage(u: { user: string; provider: string; model: string; agent: string; project: string; tin: number; tout: number; tcache: number; usd: number | null }) { this.exec('INSERT INTO usage VALUES(?,?,?,?,?,?,?,?,?,?)', now(), u.user, u.provider, u.model, u.agent, u.project, u.tin, u.tout, u.tcache, u.usd) }
  usage(user: string) { const day = now().slice(0, 10); return { today: this.one<{ usd: number | null; tokens: number | null }>('SELECT sum(usd) usd, sum(tin+tout) tokens FROM usage WHERE user=? AND at>=?', user, day)!, rows: this.many('SELECT substr(at,1,10) day, model, agent, sum(tin) tin, sum(tout) tout, sum(usd) usd, count(*) calls FROM usage WHERE user=? GROUP BY 1,2,3 ORDER BY 1 DESC LIMIT 100', user) } }
  chat(project: string) { return this.many<{ id: number; agent: string; role: string; body: string; at: string }>('SELECT * FROM (SELECT * FROM chat WHERE project=? ORDER BY id DESC LIMIT 80) ORDER BY id', project) }
  say(project: string, agent: string, role: 'user' | 'agent' | 'note', body: string) { this.exec('INSERT INTO chat(project, agent, role, body, at) VALUES(?,?,?,?,?)', project, agent, role, body, now()) }

  // Research
  saveReport(r: { id: string; user: string; question: string; status: string; at: string; project?: string }, body: unknown) { this.exec('INSERT INTO report VALUES(?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET status=excluded.status, body=excluded.body', r.id, r.user, r.question, r.status, r.at, r.project ?? null, z(body)) }
  reports(user: string) { return this.many<{ id: string; question: string; status: string; at: string; project: string | null }>('SELECT id, question, status, at, project FROM report WHERE user=? ORDER BY at DESC LIMIT 60', user) }
  report<T>(id: string, user: string): T { const r = this.one<{ body: Uint8Array }>('SELECT body FROM report WHERE id=? AND user=?', id, user); if (!r) throw new HttpError(404, 'That report does not exist'); return unz<T>(r.body) }
  link(nodes: { id: string; kind: string; title: string; url: string; date?: string; source: string; detail?: string }[], edges: { a: string; b: string; rel: string; source: string; confidence: string }[]) { this.tx(() => { for (const n of nodes) this.exec('INSERT INTO node VALUES(?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET title=excluded.title, url=excluded.url, date=coalesce(excluded.date, date)', n.id, n.kind, n.title, n.url, n.date ?? null, n.source, n.detail ?? ''); for (const e of edges) this.exec('INSERT OR IGNORE INTO edge VALUES(?,?,?,?,?,?)', e.a, e.b, e.rel, e.source, e.confidence, now()) }) }
  graph(q = '', limit = 120) { const nodes = this.many<{ id: string; kind: string; title: string; url: string; date: string | null; source: string }>('SELECT id, kind, title, url, date, source FROM node WHERE title LIKE ? ORDER BY rowid DESC LIMIT ?', `%${q.replace(/[%_]/g, '')}%`, limit), ids = new Set(nodes.map(n => n.id)); return { nodes, edges: this.many<{ a: string; b: string; rel: string; source: string; confidence: string }>('SELECT * FROM edge LIMIT 4000').filter(e => ids.has(e.a) && ids.has(e.b)) } }
  monitors(user?: string) { return (user ? this.many<Monitor & { seen: string }>('SELECT * FROM monitor WHERE user=? ORDER BY created DESC', user) : this.many<Monitor & { seen: string }>('SELECT * FROM monitor')).map(m => ({ ...m, seen: JSON.parse(m.seen as unknown as string) as string[] })) }
  addMonitor(user: string, kind: string, query: string, every: number) { const id = uid('w'); this.exec('INSERT INTO monitor(id, user, kind, query, every, created) VALUES(?,?,?,?,?,?)', id, user, kind, query.slice(0, 200), Math.max(1, every), now()); return id }
  dropMonitor(user: string, id: string) { this.exec('DELETE FROM monitor WHERE id=? AND user=?', id, user) }
  monitorRan(id: string, seen: string[]) { this.exec('UPDATE monitor SET last=?, seen=? WHERE id=?', now(), JSON.stringify(seen.slice(-400)), id) }
  addAlert(a: { user: string; monitor: string; title: string; url: string; detail: string; source: string }) { this.exec('INSERT INTO alert VALUES(?,?,?,?,?,?,?,?,0)', uid('a'), a.user, a.monitor, a.title, a.url, a.detail.slice(0, 500), a.source, now()) }
  alerts(user: string) { return this.many<{ id: string; title: string; url: string; detail: string; source: string; at: string; read: number }>('SELECT id, title, url, detail, source, at, read FROM alert WHERE user=? ORDER BY at DESC LIMIT 100', user) }
  readAlerts(user: string) { this.exec('UPDATE alert SET read=1 WHERE user=?', user) }
}
export interface Monitor { id: string; user: string; kind: string; query: string; every: number; last: string | null; created: string }
