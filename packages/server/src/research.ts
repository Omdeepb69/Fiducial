import type { Store } from './store.ts'
import type { PartLibrary } from './library.ts'

export interface Source { id: string; kind: 'paper' | 'repo'; title: string; authors: string[]; year?: number; date?: string; venue: string; url: string; pdf?: string; abstract: string; citations?: number; doi?: string; found: string[]; open: boolean; relevance?: number; retracted?: boolean }
export interface Evidence { text: string; source: string; numbers: string[] }
export interface ResearchReport { id: string; question: string; at: string; status: 'running' | 'done' | 'failed'; queries: string[]; log: { source: string; query: string; count: number; error?: string }[]; sources: Source[]; findings: Evidence[]; comparison: { source: string; title: string; year?: number; values: Record<string, string> }[]; metrics: string[]; components: { id: string; name: string; description: string; because: string }[]; disagreements: string[]; gaps: string[]; experiments: string[]; synthesis?: { text: string; model: string } }

const UA = { 'User-Agent': 'Fiducial/0.1 (hardware research client)' }
const strip = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim()
async function json(u: string, h: Record<string, string> = {}) { const r = await fetch(u, { headers: { ...UA, ...h }, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(r.status === 429 ? 'is limiting requests right now' : `answered ${r.status}`); return r.json() as Promise<never> }
const paper = (s: Partial<Source> & { title: string; url: string }): Source => ({ id: s.doi ? 'doi:' + s.doi.toLowerCase() : s.url, kind: 'paper', authors: [], venue: '', abstract: '', found: [], open: false, ...s, ...(s.doi ? { doi: s.doi.toLowerCase() } : {}) })

/** One adapter per index. Each uses the public API it is offered and returns metadata and open abstracts only. */
export const ADAPTERS: Record<string, { label: string; search(q: string, n: number, newest?: boolean): Promise<Source[]> }> = {
  arxiv: { label: 'arXiv', async search(q, n, newest) {
    const r = await fetch(`https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q.split(/\s+/).map(w => 'all:' + w).join(' AND '))}&max_results=${n}&sortBy=${newest ? 'submittedDate' : 'relevance'}`, { headers: UA, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`answered ${r.status}`)
    return (await r.text()).split('<entry>').slice(1).map(e => { const g = (t: string) => strip(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`).exec(e)?.[1] ?? ''), id = g('id').replace(/v\d+$/, ''); return paper({ title: g('title'), url: id.replace('http:', 'https:'), abstract: g('summary'), date: g('published').slice(0, 10), year: +g('published').slice(0, 4), authors: [...e.matchAll(/<name>([^<]+)</g)].map(m => m[1]), venue: 'arXiv preprint', pdf: id.replace('/abs/', '/pdf/').replace('http:', 'https:'), open: true, doi: g('arxiv:doi') || undefined, found: ['arXiv'] }) })
  } },
  openalex: { label: 'OpenAlex', async search(q, n, newest) {
    const d = await json(`https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=${n}${newest ? '&sort=publication_date:desc' : ''}`) as { results: { doi?: string; title?: string; id: string; publication_date?: string; publication_year?: number; cited_by_count: number; is_retracted?: boolean; authorships: { author: { display_name: string } }[]; primary_location?: { source?: { display_name: string } }; open_access: { is_oa: boolean; oa_url?: string }; abstract_inverted_index?: Record<string, number[]> }[] }
    return d.results.filter(w => w.title).map(w => { const a: string[] = []; for (const [k, v] of Object.entries(w.abstract_inverted_index ?? {})) for (const i of v) a[i] = k; return paper({ title: strip(w.title!), url: w.doi ?? w.id, doi: w.doi?.replace('https://doi.org/', ''), date: w.publication_date, year: w.publication_year, citations: w.cited_by_count, retracted: w.is_retracted, authors: w.authorships.map(x => x.author.display_name), venue: w.primary_location?.source?.display_name ?? '', open: w.open_access.is_oa, pdf: w.open_access.oa_url, abstract: strip(a.join(' ')), found: ['OpenAlex'] }) })
  } },
  crossref: { label: 'Crossref', async search(q, n, newest) {
    const d = await json(`https://api.crossref.org/works?query=${encodeURIComponent(q)}&rows=${n}&select=DOI,title,abstract,author,issued,container-title,is-referenced-by-count,URL${newest ? '&sort=published&order=desc' : ''}`) as { message: { items: { DOI: string; title?: string[]; abstract?: string; author?: { given?: string; family?: string }[]; issued?: { 'date-parts': number[][] }; 'container-title'?: string[]; 'is-referenced-by-count'?: number; URL: string }[] } }
    return d.message.items.filter(w => w.title?.[0]).map(w => paper({ title: strip(w.title![0]), url: w.URL, doi: w.DOI, year: w.issued?.['date-parts']?.[0]?.[0], date: w.issued?.['date-parts']?.[0]?.map(x => String(x).padStart(2, '0')).join('-'), citations: w['is-referenced-by-count'], authors: (w.author ?? []).map(a => [a.given, a.family].filter(Boolean).join(' ')), venue: w['container-title']?.[0] ?? '', abstract: strip(w.abstract ?? ''), found: ['Crossref'] }))
  } },
  semanticscholar: { label: 'Semantic Scholar', async search(q, n) {
    const d = await json(`https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(q)}&limit=${n}&fields=title,abstract,year,authors,venue,url,citationCount,externalIds,openAccessPdf,publicationDate`) as { data?: { title: string; abstract?: string; year?: number; authors: { name: string }[]; venue: string; url: string; citationCount: number; externalIds?: { DOI?: string }; openAccessPdf?: { url: string }; publicationDate?: string }[] }
    return (d.data ?? []).map(w => paper({ title: w.title, url: w.url, doi: w.externalIds?.DOI, year: w.year, date: w.publicationDate, citations: w.citationCount, authors: w.authors.map(a => a.name), venue: w.venue, abstract: w.abstract ?? '', open: !!w.openAccessPdf?.url, pdf: w.openAccessPdf?.url || undefined, found: ['Semantic Scholar'] }))
  } },
  pubmed: { label: 'PubMed', async search(q, n) {
    const E = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/', s = await json(`${E}esearch.fcgi?db=pubmed&retmode=json&retmax=${n}&term=${encodeURIComponent(q)}`) as { esearchresult: { idlist: string[] } }; if (!s.esearchresult.idlist.length) return []
    const d = await json(`${E}esummary.fcgi?db=pubmed&retmode=json&id=${s.esearchresult.idlist.join()}`) as { result: Record<string, { title: string; pubdate: string; source: string; authors: { name: string }[]; articleids: { idtype: string; value: string }[] }> }
    return s.esearchresult.idlist.map(i => [i, d.result[i]] as const).filter(([, w]) => w?.title).map(([i, w]) => paper({ title: strip(w.title), url: `https://pubmed.ncbi.nlm.nih.gov/${i}/`, doi: w.articleids.find(a => a.idtype === 'doi')?.value, year: +w.pubdate.slice(0, 4), venue: w.source, authors: w.authors.map(a => a.name), found: ['PubMed'] }))
  } },
  github: { label: 'GitHub', async search(q, n, newest) {
    const d = await json(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&per_page=${n}${newest ? '&sort=updated' : ''}`, { Accept: 'application/vnd.github+json' }) as { items: { full_name: string; html_url: string; description?: string; stargazers_count: number; pushed_at: string; license?: { spdx_id: string }; topics: string[]; owner: { login: string } }[] }
    return d.items.map(w => ({ id: w.html_url, kind: 'repo' as const, title: w.full_name, authors: [w.owner.login], date: w.pushed_at.slice(0, 10), year: +w.pushed_at.slice(0, 4), venue: `GitHub, ${w.license?.spdx_id ?? 'no license stated'}`, url: w.html_url, abstract: w.description ?? '', citations: w.stargazers_count, found: ['GitHub'], open: true }))
  } },
}

const STOP = new Set('a an and are as at be by can compare compared comparison do does find for from have how i in into is it its latest me most new of on or paper papers promising please recent research review show study that the their them this to use used using versus vs was what which with would implementations implementation approaches best'.split(' '))
export const keywords = (q: string) => [...new Set(q.toLowerCase().replace(/[^a-z0-9\s.-]/g, ' ').split(/\s+/).map(w => w.replace(/^[.-]+|[.-]+$/g, '')).filter(w => w.length > 1 && !STOP.has(w)))]

const UNITS = 'TOPS/W|GOPS/W|GSOPS/W|TOPS|GOPS|FPS|pJ|nJ|uJ|µJ|μJ|mJ|fJ|nW|uW|µW|μW|mW|kW|W|nA|uA|µA|μA|mA|mV|kV|V|MHz|GHz|kHz|Hz|nm|mm2|mm²|ms|ns|µs|us|dBm|dB|%|ppm|ppb|KB|MB|kb|Mb|bits?|µm|um'
const METRIC: [string, RegExp][] = [['Efficiency', /TOPS\/W|GOPS\/W/i], ['Energy', /[pnuµμmf]J/], ['Power', /[nuµμmk]?W$/], ['Accuracy', /%/], ['Latency', /(ms|µs|us|ns)$/], ['Process', /nm$/], ['Clock', /Hz$/], ['Voltage', /[mk]?V$/], ['Current', /[nuµμm]A$/], ['Memory', /[KM]B|[km]b$/]]
const quantities = (s: string) => [...s.matchAll(new RegExp(`(?<![\\w.])(\\d[\\d,]*\\.?\\d*)\\s?(${UNITS})(?![\\w/])`, 'g'))].map(m => `${m[1]} ${m[2]}`)

export function merge(all: Source[]): Source[] {
  const m = new Map<string, Source>(), norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80)
  for (const s of all) { const k = s.kind === 'repo' ? s.id : norm(s.title), o = m.get(k); if (!o) m.set(k, { ...s }); else { o.found = [...new Set([...o.found, ...s.found])]; if (s.abstract.length > o.abstract.length) o.abstract = s.abstract; o.citations = Math.max(o.citations ?? 0, s.citations ?? 0) || undefined; o.pdf ??= s.pdf; o.doi ??= s.doi; o.open ||= s.open; o.retracted ||= s.retracted; if (!o.venue) o.venue = s.venue } }
  return [...m.values()]
}
export function rank(list: Source[], q: string): Source[] {
  const w = keywords(q), docs = list.map(s => (s.title + ' ' + s.abstract).toLowerCase()), idf = new Map(w.map(t => [t, Math.log(1 + docs.length / (1 + docs.filter(d => d.includes(t)).length))])), year = new Date().getFullYear()
  return list.map((s, i) => { let v = 0; for (const t of w) { const f = docs[i].split(t).length - 1; v += idf.get(t)! * (f / (f + 1.2)) * (s.title.toLowerCase().includes(t) ? 2 : 1) } const max = [...idf.values()].reduce((a, b) => a + 2 * b, 0) || 1; const fresh = s.year ? Math.max(0, 1 - (year - s.year) / 12) : 0; return { ...s, relevance: Math.round(100 * Math.min(1, 0.78 * v / max * 1.35 + 0.1 * fresh + 0.07 * Math.min(1, Math.log10(1 + (s.citations ?? 0)) / 3) + 0.05 * (s.found.length > 1 ? 1 : 0))) } }).sort((a, b) => b.relevance! - a.relevance!)
}

export class Research {
  private store: Store; private lib: PartLibrary
  constructor(store: Store, lib: PartLibrary) { this.store = store; this.lib = lib }

  /** Splits a question into searches: the whole thing, each side of a comparison, and a repository search. */
  plan(q: string): string[] { const w = keywords(q), out = [w.slice(0, 7).join(' ')], parts = q.split(/\b(?:and compare|versus|vs\.?|compared (?:to|with)|, and|;)\b/i).map(s => keywords(s).slice(0, 6).join(' ')).filter(s => s.split(' ').length >= 2); out.push(...parts); if (w.length > 4) out.push(w.slice(0, 4).join(' ')); return [...new Set(out)].filter(Boolean).slice(0, 4) }

  async search(q: string, o: { sources?: string[]; limit?: number; newest?: boolean } = {}) {
    const log: ResearchReport['log'] = [], use = (o.sources ?? ['arxiv', 'openalex', 'crossref', 'semanticscholar', 'github']).filter(s => ADAPTERS[s])
    const got = await Promise.all(use.map(async s => { try { const r = await ADAPTERS[s].search(q, o.limit ?? 12, o.newest); log.push({ source: ADAPTERS[s].label, query: q, count: r.length }); return r } catch (e) { log.push({ source: ADAPTERS[s].label, query: q, count: 0, error: (e as Error).name === 'TimeoutError' ? 'did not answer in time' : (e as Error).message }); return [] } }))
    return { sources: rank(merge(got.flat()), q), log }
  }

  async investigate(id: string, user: string, question: string, project: string | undefined, step: (r: ResearchReport) => void): Promise<ResearchReport> {
    const r: ResearchReport = { id, question, at: new Date().toISOString(), status: 'running', queries: this.plan(question), log: [], sources: [], findings: [], comparison: [], metrics: [], components: [], disagreements: [], gaps: [], experiments: [] }
    const save = () => { this.store.saveReport({ id, user, question, status: r.status, at: r.at, project }, r); step(r) }; save()
    const bio = /bio|medical|ecg|eeg|glucose|wearable|patient|clinical|physiolog/i.test(question), found: Source[] = []
    // Indexes run side by side; one index gets its queries in turn, spaced out, so its rate limit is respected.
    const use = ['arxiv', 'openalex', 'crossref', 'semanticscholar', 'github', ...(bio ? ['pubmed'] : [])]
    await Promise.all(use.map(async src => {
      const single = src === 'semanticscholar' || src === 'pubmed', qs = src === 'github' ? [keywords(question).slice(0, 3).join(' ')] : single ? r.queries.slice(0, 1) : r.queries.slice(0, 3)
      for (const [i, q] of qs.entries()) {
        if (i) await new Promise(k => setTimeout(k, src === 'arxiv' ? 3100 : 1100))
        const s = await this.search(q, { sources: [src], limit: i === 0 ? 20 : 10 }); found.push(...s.sources); r.log.push(...s.log); r.sources = rank(merge(found), question).slice(0, 40); save()
      }
    }))
    const top = r.sources.filter(s => s.kind === 'paper' && s.relevance! >= 20 && !s.retracted).slice(0, 14), w = keywords(question)
    for (const s of top) for (const line of s.abstract.split(/(?<=[.!?])\s+(?=[A-Z])/)) { const n = quantities(line), hit = w.filter(t => line.toLowerCase().includes(t)).length; if (line.length > 40 && line.length < 420 && (n.length ? hit >= 1 : hit >= 3)) r.findings.push({ text: line, source: s.id, numbers: n }) }
    r.findings = r.findings.sort((a, b) => b.numbers.length - a.numbers.length).slice(0, 24)
    r.comparison = top.map(s => { const values: Record<string, string> = {}; for (const line of s.abstract.split(/(?<=[.!?])\s+/)) for (const q of quantities(line)) for (const [m, re] of METRIC) if (re.test(q)) { if (!values[m] && (m !== 'Accuracy' || /accurac/i.test(line) && parseFloat(q) >= 40)) values[m] = q; break } return { source: s.id, title: s.title, year: s.year, values } }).filter(c => Object.keys(c.values).length)
    r.metrics = METRIC.map(m => m[0]).filter(m => r.comparison.some(c => c.values[m]))
    for (const m of ['Efficiency', 'Energy', 'Accuracy']) { const v = r.comparison.filter(c => c.values[m]).map(c => ({ t: c.title, n: parseFloat(c.values[m].replace(/,/g, '')), u: c.values[m].split(' ')[1] })), u = v.filter(x => x.u === v[0]?.u); if (u.length > 1) { const a = u.reduce((x, y) => x.n > y.n ? x : y), b = u.reduce((x, y) => x.n < y.n ? x : y); if (b.n > 0 && a.n / b.n >= (m === 'Accuracy' ? 1.15 : 3)) r.disagreements.push(`${m} ranges from ${b.n} ${b.u} ("${b.t}") to ${a.n} ${a.u} ("${a.t}"). Check that they measure the same thing before comparing.`) } }
    // Only parts that a source names outright are linked, and each says where the name came from.
    const seen = new Set<string>(); for (const s of [...top, ...r.sources.filter(x => x.kind === 'repo').slice(0, 10)]) for (const m of (s.title + ' ' + s.abstract).matchAll(/\b(ESP32(?:-[SCH]\d)?|RP2040|RP2350|STM32[A-Z]\d{1,3}\w{0,4}|nRF5\d{3,4}|ATmega\d+\w*|MAX\d{4,5}\w*|ADS\d{4}\w*|AD\d{4}\w*|BME\d{3}|BMP\d{3}|MPU-?\d{4}|LSM\w{5,}|SCD\d{2}|SHT\d{2}|iCE40\w*|LMP\d{5})\b/g)) { const k = m[1].toUpperCase(); if (seen.has(k) || r.components.length >= 12) continue; seen.add(k); const h = this.lib.search(m[1].replace(/^(MPU)(\d)/, '$1-$2'), 1)[0]; if (h) r.components.push({ id: h.id, name: h.name, description: h.description, because: `Named in "${s.title}"` }) }
    const noAbs = r.sources.filter(s => s.kind === 'paper' && !s.abstract).length, down = [...new Set(r.log.filter(l => l.error).map(l => `${l.source} ${l.error}`))]
    if (!r.sources.length) r.gaps.push('No source returned a match. Try fewer or more general words.')
    if (down.length) r.gaps.push(`Not every index was searched: ${down.join('; ')}.`)
    if (noAbs) r.gaps.push(`${noAbs} papers list no public abstract, so they were ranked by title only.`)
    r.gaps.push('Findings come from abstracts, not full papers. Read the linked source before relying on a number.')
    if (r.comparison.length > 1) r.experiments.push(`Measure ${r.metrics.slice(0, 3).join(', ').toLowerCase()} on one test bench for the top ${Math.min(3, r.comparison.length)} approaches. The papers use different setups, so their numbers are not directly comparable.`)
    if (r.components.length) r.experiments.push(`Build the smallest circuit around ${r.components[0].name} and compare it with the figures in its source.`)
    const repo = r.sources.find(s => s.kind === 'repo' && s.relevance! > 25); if (repo) r.experiments.push(`Reproduce ${repo.title} first. It has working code to compare against.`)
    r.status = 'done'
    const nodes = [{ id: 'q:' + id, kind: 'question', title: question, url: '', date: r.at.slice(0, 10), source: 'You' }, ...r.sources.slice(0, 20).map(s => ({ id: s.id, kind: s.kind, title: s.title, url: s.url, date: s.date, source: s.found.join(', ') })), ...r.components.map(c => ({ id: 'part:' + c.id, kind: 'component', title: c.name, url: '', source: 'KiCad library' }))]
    const edges = [...r.sources.slice(0, 20).map(s => ({ a: 'q:' + id, b: s.id, rel: 'answered by', source: s.found[0], confidence: `${s.relevance}% keyword match` })), ...r.components.flatMap(c => { const s = r.sources.find(x => c.because.includes(x.title)); return s ? [{ a: s.id, b: 'part:' + c.id, rel: 'names', source: s.url, confidence: 'exact name in text' }] : [] })]
    this.store.link(nodes, edges); save(); return r
  }

  async runMonitor(m: ReturnType<Store['monitors']>[0]): Promise<number> {
    const src = m.kind === 'repos' ? ['github'] : ['arxiv', 'crossref'], { sources, log } = await this.search(m.query, { sources: src, newest: true, limit: 15 }); if (log.every(l => l.error)) throw new Error(log.map(l => `${l.source} ${l.error}`).join('; '))
    const seen = new Set(m.seen), fresh = sources.filter(s => !seen.has(s.id) && s.relevance! >= 15), first = !m.last
    for (const s of fresh.slice(0, first ? 3 : 10)) this.store.addAlert({ user: m.user, monitor: m.id, title: s.title, url: s.url, detail: `${s.venue}${s.date ? `, ${s.date}` : ''}`, source: s.found.join(', ') })
    this.store.monitorRan(m.id, [...m.seen, ...sources.map(s => s.id)]); return fresh.length
  }
}
