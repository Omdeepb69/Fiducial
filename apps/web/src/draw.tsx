import { useEffect, useRef, type ReactNode } from 'react'
import { MASKS, type Prim, type Scene } from '../../../packages/core/src/scene.ts'
import type { MaskColor, Pt } from '../../../packages/core/src/types.ts'
import { get, len, use, type View } from './api.ts'

export interface Cam { x: number; y: number; k: number }
export interface At { x: number; y: number; shift: boolean; k: number; cx: number; cy: number }
export interface Area { x1: number; y1: number; x2: number; y2: number }
export type Colors = Record<string, string>
let cache: { key: string; v: Colors } | undefined
/** Canvas cannot read CSS variables, so the palette is resolved once per theme. */
export function palette(): Colors {
  const key = document.documentElement.dataset.theme ?? ''; if (cache?.key === key) return cache.v
  const s = getComputedStyle(document.documentElement), v: Colors = {}; for (const n of ['bg', 'surface', 'elevated', 'text', 'text-2', 'border', 'border-2', 'accent', 'on-accent', 'accent-ink', 'bad', 'warn', 'good', 'wire', 'net', 'power']) v[n] = s.getPropertyValue('--' + n).trim(); cache = { key, v }; return v
}
/** The bed is dark in both themes, so copper always has the same colours. Selection is brighter than any copper. */
export const BED: Colors = { bed: '#0e0f11', board: '#1a1d21', rim: '#7e858f', f: '#c55a45', b: '#4a7fc6', in1: '#7f9c50', in2: '#3f9a8a', thru: '#b4b0a4', via: '#8f959e', silk: '#e3e5e8', accent: '#f2c265', 'on-accent': '#1b1507', bad: '#ff7d72', warn: '#eda06a', air: '#c9ced6', rail: '#15171a', tick: '#565c66', 'text-2': '#a4a8af' }
export const layerColor = (l: string) => l === 'F.Cu' ? BED.f : l === 'B.Cu' ? BED.b : l === 'In1.Cu' ? BED.in1 : BED.in2

export interface Look { sel?: Set<string>; net?: string; copper?: string; dim?: boolean; hide?: Set<string>; front?: string; ghost?: boolean; coarse?: boolean }
const trace = (g: CanvasRenderingContext2D, q: Prim) => { g.beginPath(); if (q.k === 'circle') return g.arc(q.x!, q.y!, q.r!, 0, 7); const p = q.pts!; g.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); if (p.length === 2) g.lineTo(p[0] + 0.001, p[1]) }
export function paintCircuit(g: CanvasRenderingContext2D, prims: Prim[], k: number, c: Colors, L: Look) {
  g.lineJoin = g.lineCap = 'round'; const px = 1 / k
  for (const q of prims) {
    const role = q.role, on = (!!L.net && q.net === L.net) || (!!q.id && !!L.sel?.has(q.id)); let fill = '', stroke = '', w = 0, a = 1
    switch (role) {
      case 'frame': fill = c.surface; a = 0.55; break; case 'frametitle': if (L.coarse) continue; fill = c['text-2']; break
      case 'wire': stroke = c.wire; w = Math.max(0.2, 1.4 * px); break; case 'junction': fill = c.wire; break; case 'label': fill = c.net; break
      case 'ground': stroke = c['text-2']; w = Math.max(0.2, px); break; case 'rail': stroke = c.power; fill = c.power; w = Math.max(0.2, px); break; case 'open': stroke = c.warn; w = 0.2; break; case 'fault': stroke = c.bad; w = Math.max(0.3, 1.6 * px); break
      case 'body': fill = c.elevated; stroke = c.text; w = Math.max(0.2, 1.1 * px); break; case 'symbol': stroke = c.text; w = Math.max(0.2, 1.1 * px); break; case 'pin': stroke = c['text-2']; w = Math.max(0.16, px); break; case 'pinname': fill = c['text-2']; break; case 'ref': fill = c.text; break; case 'value': fill = c['text-2']; break
    }
    if (on && role !== 'frame') { if (stroke) stroke = c['accent-ink']; if (role === 'body') fill = c.accent; else if (fill) fill = c['accent-ink']; w = Math.max(w * 1.7, 2 * px) } else if (L.net && L.dim && !q.net && role !== 'frame') a *= 0.5
    if (on && role === 'pinname') fill = c['on-accent']
    g.globalAlpha = a * (L.ghost ? 0.7 : 1); g.fillStyle = fill; g.strokeStyle = stroke; g.lineWidth = w
    if (q.k === 'text') { if (q.size! * k < 4.6) continue; g.font = role === 'pinname' ? `${q.size! * 1.12}px 'JetBrains Mono Variable', monospace` : `${role === 'ref' ? 600 : 450} ${q.size! * 1.3}px 'Geist Variable', sans-serif`; g.textAlign = q.align ?? 'left'; g.textBaseline = 'middle'; g.fillText(q.s!, q.x!, q.y!); continue }
    trace(g, q); if (fill) g.fill(); if (stroke && w) g.stroke()
  }
  // From far away the parts are too small to read, so each block says what it is instead.
  if (L.coarse) prims.forEach((q, i) => { if (q.role !== 'frametitle') return; const f = prims[i - 1].pts!, wide = f[2] - f[0], x = f[0], y = f[1]; let z = 13 * px; g.globalAlpha = 1; g.font = `600 ${z}px 'Geist Variable', sans-serif`; let s = q.s!; const w = g.measureText(s).width; if (w > wide) { z *= Math.max(0.8, wide / w); g.font = `600 ${z}px 'Geist Variable', sans-serif`; while (s.length > 2 && g.measureText(s).width > wide) s = s.slice(0, -2).trimEnd() + '…' } g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = c.text; g.fillText(s, x, y - 5 * px) })
  g.globalAlpha = 1
}
export function paintBoard(g: CanvasRenderingContext2D, prims: Prim[], k: number, L: Look) {
  g.lineJoin = g.lineCap = 'round'; const px = 1 / k, copper = ['track', 'pour', 'pad', 'via'], order = (q: Prim) => { const [r, l] = q.role.split(':'); return r === 'board' ? 0 : r === 'pour' ? 1 : r === 'track' ? 2 : r === 'pad' || r === 'via' ? 3 : 4 + (l === 'B' ? -0.5 : 0) }, back = L.front === 'B.Cu'
  const list = back ? [...prims].sort((a, b) => order(a) - order(b) || (a.role.endsWith('B.Cu') || a.role.endsWith(':B') ? 1 : 0) - (b.role.endsWith('B.Cu') || b.role.endsWith(':B') ? 1 : 0)) : prims
  for (const q of list) {
    const [role, layer] = q.role.split(':'); if (L.hide?.has(layer ?? role) || L.hide?.has(role) || (role === 'pad' && L.hide?.has(layer + '.Cu'))) continue
    const on = (!!L.net && q.net === L.net) || (!!q.id && !!L.sel?.has(q.id)); let fill = '', stroke = '', w = 0, a = 1
    switch (role) {
      case 'board': fill = BED.board; stroke = BED.rim; w = 1.6 * px; break; case 'pour': fill = layerColor(layer); a = 0.11; break; case 'track': stroke = layerColor(layer); w = q.w!; break
      case 'pad': fill = layer === 'thru' ? BED.thru : layer === 'F' ? BED.f : BED.b; break; case 'via': fill = BED.via; break; case 'drill': case 'hole': fill = BED.bed; if (role === 'hole') { stroke = BED.rim; w = 1.2 * px } break
      case 'silk': stroke = BED.silk; fill = q.k === 'text' || q.fill ? BED.silk : ''; w = q.w ?? 0.12; a = layer === 'B' ? 0.5 : 0.92; if (q.fill) stroke = ''; break
    }
    if (on) { if (stroke) stroke = BED.accent; if (fill) fill = BED.accent; if (role === 'silk') w = Math.max(w, 1.6 * px); a = role === 'pour' ? 0.35 : 1 } else if (L.dim && L.net && copper.includes(role)) a *= 0.25
    g.globalAlpha = a; g.fillStyle = fill; g.strokeStyle = stroke; g.lineWidth = w
    if (q.k === 'text') { if (q.size! * k < 4) continue; g.save(); g.translate(q.x!, q.y!); if (back) g.scale(-1, 1); g.font = `600 ${q.size! * 1.25}px 'Geist Variable', sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(q.s!, 0, 0); g.restore(); continue }
    trace(g, q); if (fill) g.fill(); if (stroke && w) g.stroke()
  }
  g.globalAlpha = 1
}
/** One side of a board as it looks when it comes back from the factory. */
export function paintReal(g: CanvasRenderingContext2D, prims: Prim[], side: 'F' | 'B', body = true, color: MaskColor = 'green', flipped = side === 'B') {
  g.lineCap = g.lineJoin = 'round'; const [mask, copper, ink] = MASKS[color], raised = MASKS[color][1]
  for (const q of prims) {
    const [r, l] = q.role.split(':'); if (r === 'board' ? !body : !(l === side + '.Cu' || l === side || l === 'thru' || r === 'via' || r === 'drill' || r === 'hole')) continue
    g.fillStyle = r === 'board' ? mask : r === 'pour' ? blend(mask, copper, 0.55) : r === 'pad' ? '#dcb968' : r === 'via' ? raised : r === 'silk' ? ink : '#0b0c0d'; g.strokeStyle = r === 'silk' ? ink : raised; g.lineWidth = q.w ?? 0.12
    if (q.k === 'text') { g.save(); g.translate(q.x!, q.y!); if (flipped) g.scale(-1, 1); g.font = `600 ${q.size! * 1.2}px 'Geist Variable', sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(q.s!, 0, 0); g.restore(); continue }
    trace(g, q); if (q.k === 'line' || (r === 'silk' && q.k === 'circle')) g.stroke(); else g.fill()
  }
}
/** Corner brackets around what is chosen, like the frame a placement camera draws. */
export function bracket(g: CanvasRenderingContext2D, b: Area, k: number, color: string) { const m = 5 / k, s = Math.min(12 / k, (b.x2 - b.x1) / 2.4 + m, (b.y2 - b.y1) / 2.4 + m); g.strokeStyle = color; g.lineWidth = 2.2 / k; g.lineCap = 'butt'; for (const [x, y, i, j] of [[b.x1 - m, b.y1 - m, 1, 1], [b.x2 + m, b.y1 - m, -1, 1], [b.x2 + m, b.y2 + m, -1, -1], [b.x1 - m, b.y2 + m, 1, -1]]) { g.beginPath(); g.moveTo(x + i * s, y); g.lineTo(x, y); g.lineTo(x, y + j * s); g.stroke() } }
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches
/** Pixels per millimetre at which a drawing is as large as the real thing. */
const ACTUAL = 96 / 25.4
/** The status bar shows where the pointer is. Written straight to the page, because it changes with every move. */
const report = (what: 'cursor' | 'zoom', text: string) => { const e = document.getElementById(`status-${what}`); if (e) e.textContent = text }
/** The view that keys and commands act on: the one last pointed at or focused. */
export const active: { view: View } = { view: 'circuit' }
export const typing = (e: KeyboardEvent) => { const t = e.target as HTMLElement; return /INPUT|TEXTAREA|SELECT/.test(t.tagName) || !!t.closest('.cm-editor,dialog,.menu') }

const blend = (a: string, b: string, t: number) => '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')

const RAIL = 22
export function Drawing({ box, label, view, onPaint, down, move, up, dbl, menu, marquee, deps, children, cursor, agent, mirror, free }: { box: Scene['box']; label: string; view?: View; onPaint: (g: CanvasRenderingContext2D, cam: Cam) => void; down?: (a: At) => boolean | void; move?: (a: At, held: boolean) => void; up?: (a: At, moved: boolean) => void; dbl?: (a: At) => boolean | Area | void; menu?: (a: At) => void; marquee?: (r: Area, add: boolean) => void; deps: unknown[]; children?: ReactNode; cursor?: string; agent?: Pt; mirror?: boolean; free?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null), top = useRef<HTMLCanvasElement>(null), cam = useRef<Cam | undefined>(undefined), frame = useRef(0), over = useRef(0), moved = useRef(false), bed = view === 'board', focus = use(s => s.focus), unit = use(s => s.unit)
  const cb = useRef({ down, move, up, dbl, menu, marquee, onPaint, box, mirror }); cb.current = { down, move, up, dbl, menu, marquee, onPaint, box, mirror }
  const seen = useRef<{ x: number; y: number } | undefined>(undefined), band = useRef<Area | undefined>(undefined), gantry = useRef<{ x: number; y: number; to?: Pt } | undefined>(undefined)
  const fitTo = (b: Area) => { const r = ref.current!.getBoundingClientRect(), tight = r.width < 640, L = free ? 12 : bed ? RAIL + 28 : 32, R = free ? 12 : bed ? (tight ? 28 : 216) : 32, T = free ? 12 : bed ? RAIL + 28 : 44, D = free ? 12 : 32, k = Math.min((r.width - L - R) / (b.x2 - b.x1), (r.height - T - D) / (b.y2 - b.y1)); if (r.width < 10 || !(k > 0)) return; const m = cb.current.mirror, cx = (b.x1 + b.x2) / 2; cam.current = { k, x: (m ? -cx : cx) - (L + (r.width - L - R) / 2) / k, y: (b.y1 + b.y2) / 2 - (T + (r.height - T - D) / 2) / k } }
  const fit = () => { moved.current = false; fitTo(cb.current.box) }
  const size = (e: HTMLCanvasElement) => { const r = e.getBoundingClientRect(), d = devicePixelRatio || 1; if (e.width !== Math.round(r.width * d) || e.height !== Math.round(r.height * d)) { e.width = Math.round(r.width * d); e.height = Math.round(r.height * d) } return { r, d } }
  /** Rails, crosshairs and the selection band sit on their own canvas, so following the cursor never redraws the design. */
  const overlay = () => { cancelAnimationFrame(over.current); over.current = requestAnimationFrame(() => {
    const e = top.current, v = cam.current; if (!e || !v) return; const { r, d } = size(e), g = e.getContext('2d')!; g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height); const X = (x: number) => ((cb.current.mirror ? -x : x) - v.x) * v.k, Y = (y: number) => (y - v.y) * v.k, c = palette(), gold = bed ? BED.accent : c['accent-ink'], s = seen.current
    const a = gantry.current; if (a) { const x = X(a.x), y = Y(a.y); g.strokeStyle = gold; g.lineWidth = 1; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, r.height); g.moveTo(0, y); g.lineTo(r.width, y); g.stroke(); g.globalAlpha = 1; g.lineWidth = 2.5; g.beginPath(); g.arc(x, y, 17, 0, 7); g.stroke(); g.fillStyle = gold; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); if (a.to) { const dx = a.to.x - a.x, dy = a.to.y - a.y; if (Math.hypot(dx, dy) * v.k > 0.6 && !calm()) { a.x += dx * 0.22; a.y += dy * 0.22; overlay() } else if (dx || dy) { a.x = a.to.x; a.y = a.to.y; overlay() } } }
    if (band.current) { const b = band.current, x = Math.min(X(b.x1), X(b.x2)), y = Math.min(Y(b.y1), Y(b.y2)), w = Math.abs(X(b.x2) - X(b.x1)), h = Math.abs(Y(b.y2) - Y(b.y1)); g.fillStyle = gold; g.globalAlpha = 0.14; g.fillRect(x, y, w, h); g.globalAlpha = 1; g.strokeStyle = gold; g.lineWidth = 1; g.strokeRect(x, y, w, h) }
    if (!bed) return
    if (s) { g.strokeStyle = '#ffffff'; g.globalAlpha = 0.16; g.lineWidth = 1; g.beginPath(); g.moveTo(X(s.x), 0); g.lineTo(X(s.x), r.height); g.moveTo(0, Y(s.y)); g.lineTo(r.width, Y(s.y)); g.stroke(); g.globalAlpha = 1 }
    const mil = get().unit === 'mil', u = mil ? 0.0254 : 1, step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find(q => q * u * v.k >= 58) ?? 5000, sub = step / (String(step).replace(/[.0]/g, '').startsWith('2') ? 4 : 5), text = (n: number) => String(+n.toFixed(2)); g.fillStyle = BED.rail; g.fillRect(0, 0, r.width, RAIL); g.fillRect(0, 0, RAIL, r.height); g.strokeStyle = BED.tick; g.fillStyle = BED['text-2']; g.lineWidth = 1; g.font = "400 9.5px 'JetBrains Mono Variable', monospace"; g.textBaseline = 'alphabetic'
    const m = cb.current.mirror, x0 = m ? -(v.x + r.width / v.k) : v.x, x1 = m ? -v.x : v.x + r.width / v.k; g.beginPath(); for (let i = Math.floor(x0 / u / sub); i * sub * u < x1; i++) { const x = Math.round(X(i * sub * u)) + 0.5, big = Math.abs(i * sub / step - Math.round(i * sub / step)) < 1e-6; if (x < RAIL) continue; g.moveTo(x, RAIL); g.lineTo(x, RAIL - (big ? 10 : 4)); if (big) { g.textAlign = 'left'; g.fillText(text(i * sub), x + 3, 11) } }
    for (let i = Math.floor(v.y / u / sub); i * sub * u < v.y + r.height / v.k; i++) { const y = Math.round(Y(i * sub * u)) + 0.5, big = Math.abs(i * sub / step - Math.round(i * sub / step)) < 1e-6; if (y < RAIL) continue; g.moveTo(RAIL, y); g.lineTo(RAIL - (big ? 10 : 4), y); if (big) { g.save(); g.translate(11, y - 3); g.rotate(-Math.PI / 2); g.textAlign = 'left'; g.fillText(text(i * sub), 0, 0); g.restore() } } g.stroke()
    const carriage = (x: number, y: number, color: string) => { g.fillStyle = color; if (x > RAIL) g.fillRect(x - 5, 0, 10, RAIL - 1); if (y > RAIL) g.fillRect(0, y - 5, RAIL - 1, 10); g.fillStyle = BED.rail; if (x > RAIL) g.fillRect(x - 0.5, 0, 1, RAIL); if (y > RAIL) g.fillRect(0, y - 0.5, RAIL, 1) }; if (s) carriage(X(s.x), Y(s.y), '#e9ebec'); if (a) carriage(X(a.x), Y(a.y), BED.accent); g.fillStyle = BED.rail; g.fillRect(0, 0, RAIL, RAIL); g.fillStyle = BED['text-2']; g.textAlign = 'center'; g.font = "400 8.5px 'JetBrains Mono Variable', monospace"; g.fillText(get().unit, RAIL / 2, 15)
  }) }
  const draw = () => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(() => {
    const e = ref.current; if (!e) return; const { r, d } = size(e); if (r.width < 2) return; if (!cam.current) fit(); const v = cam.current; if (!v) return; const g = e.getContext('2d')!; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, e.width, e.height)
    if (!free) { const c = palette(), base = bed ? get().grid : 1.27, step = [1, 2, 5, 10, 20, 50, 100, 200, 500].map(m => m * base).find(q => q * v.k >= 13) ?? 0; if (step) { g.setTransform(d, 0, 0, d, 0, 0); g.fillStyle = bed ? '#ffffff' : c['border-2']; g.globalAlpha = bed ? 0.13 : 0.32; const z = bed ? 1.1 : 1.2; for (let x = Math.ceil(v.x / step) * step; x < v.x + r.width / v.k; x += step) for (let y = Math.ceil(v.y / step) * step; y < v.y + r.height / v.k; y += step) g.fillRect((x - v.x) * v.k - z / 2, (y - v.y) * v.k - z / 2, z, z); g.globalAlpha = 1 } }
    g.setTransform(d * v.k, 0, 0, d * v.k, -v.x * v.k * d, -v.y * v.k * d); if (cb.current.mirror) g.scale(-1, 1); cb.current.onPaint(g, v); if (view && active.view === view) report('zoom', `${Math.round(100 * v.k / ACTUAL)}%`); overlay() }) }
  useEffect(draw, [...deps, unit]); useEffect(() => { if (cam.current) { fit(); draw() } }, [mirror])
  useEffect(() => { if (!moved.current && cam.current) { fit(); draw() } }, [box.x1, box.y1, box.x2, box.y2])
  useEffect(() => { gantry.current = agent ? { ...(gantry.current ?? agent), to: agent } : undefined; overlay() }, [agent?.x, agent?.y])
  useEffect(() => { if (!focus || focus.view !== view || !cam.current || Date.now() - focus.n > 1500) return; const r = ref.current!.getBoundingClientRect(), k = Math.max(cam.current.k, bed ? 16 : 7); moved.current = true; cam.current = { k, x: (mirror ? -focus.x : focus.x) - r.width / 2 / k, y: focus.y - r.height / 2 / k }; draw() }, [focus?.n])
  useEffect(() => {
    const e = ref.current!, pts = new Map<number, { x: number; y: number }>(); let grab: { x: number; y: number } | undefined, start = { x: 0, y: 0, sx: 0, sy: 0 }, far = false, pinch = 0, space = false, gesture = { t: 0, pan: false }
    const at = (v: MouseEvent): At => { const r = e.getBoundingClientRect(), c = cam.current ?? { x: 0, y: 0, k: 1 }, x = (v.clientX - r.left) / c.k + c.x; return { x: cb.current.mirror ? -x : x, y: (v.clientY - r.top) / c.k + c.y, shift: v.shiftKey, k: c.k, cx: v.clientX, cy: v.clientY } }
    const zoom = (f: number, cx: number, cy: number) => { const r = e.getBoundingClientRect(), c = cam.current; if (!c) return; const k = Math.min(500, Math.max(0.4, c.k * f)), px = cx - r.left, py = cy - r.top; c.x += px / c.k - px / k; c.y += py / c.k - py / k; c.k = k; moved.current = true; draw() }
    const pan = (dx: number, dy: number) => { const c = cam.current; if (!c) return; c.x += dx / c.k; c.y += dy / c.k; moved.current = true; draw() }
    const pd = (v: PointerEvent) => { e.setPointerCapture(v.pointerId); pts.set(v.pointerId, { x: v.clientX, y: v.clientY }); if (pts.size > 1) { grab = undefined; band.current = undefined; pinch = 0; return } const a = at(v); start = { x: v.clientX, y: v.clientY, sx: a.x, sy: a.y }; far = false; if (v.button || space) { grab = { x: v.clientX, y: v.clientY }; return } if (cb.current.down?.(a)) return; if (cb.current.marquee && v.pointerType === 'mouse') band.current = { x1: a.x, y1: a.y, x2: a.x, y2: a.y }; else grab = { x: v.clientX, y: v.clientY } }
    const pm = (v: PointerEvent) => {
      if (pts.has(v.pointerId)) pts.set(v.pointerId, { x: v.clientX, y: v.clientY }); if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) zoom(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2); pinch = d; far = true; return } if (Math.hypot(v.clientX - start.x, v.clientY - start.y) > 4) far = true
      if (grab) { pan(grab.x - v.clientX, grab.y - v.clientY); grab = { x: v.clientX, y: v.clientY } } const a = at(v); seen.current = a; if (view) report('cursor', `${len(a.x)}, ${len(a.y)}`); if (band.current) { band.current.x2 = a.x; band.current.y2 = a.y } overlay(); if (!band.current) cb.current.move?.(a, pts.size > 0 && !grab)
    }
    const pu = (v: PointerEvent) => { const had = pts.delete(v.pointerId), panned = !!grab && far, b = band.current; grab = undefined; pinch = 0; band.current = undefined; overlay(); if (!had) { if (get().placing && v.button === 0) cb.current.up?.(at(v), false); return } if (b && far) return cb.current.marquee?.({ x1: Math.min(b.x1, b.x2), y1: Math.min(b.y1, b.y2), x2: Math.max(b.x1, b.x2), y2: Math.max(b.y1, b.y2) }, v.shiftKey); if (v.button === 2) { if (!panned) cb.current.menu?.(at(v)); return } if (v.button === 0) cb.current.up?.(at(v), far) }
    // A mouse wheel zooms. Two fingers on a trackpad pan, and pinching zooms.
    const wh = (v: WheelEvent) => { v.preventDefault(); const now = performance.now(); if (now - gesture.t > 220) gesture.pan = !v.ctrlKey && v.deltaMode === 0 && (v.deltaX !== 0 || Math.abs(v.deltaY) < 40); gesture.t = now; if (v.ctrlKey || !gesture.pan) zoom(Math.exp(-(v.deltaMode ? v.deltaY * 30 : v.deltaY) * (v.ctrlKey ? 0.01 : 0.0016)), v.clientX, v.clientY); else pan(v.deltaX, v.deltaY) }
    const dc = (v: MouseEvent) => { const q = cb.current.dbl?.(at(v)); if (q && typeof q === 'object') { moved.current = true; fitTo(q); draw() } }, no = (v: Event) => v.preventDefault(), leave = () => { seen.current = undefined; overlay() }, mid = () => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] as const }
    const key = (v: KeyboardEvent) => { if (typing(v) || (view && active.view !== view)) return; if (v.key === ' ' && (v.target === e || v.target === document.body)) { space = v.type === 'keydown'; e.style.cursor = space ? 'grab' : ''; v.preventDefault(); return } if (v.type === 'keyup' || v.ctrlKey || v.metaKey || v.altKey) return; if (v.key === 'f') { fit(); draw() } else if (v.key === '+' || v.key === '=') zoom(1.25, ...mid()); else if (v.key === '-') zoom(0.8, ...mid()); else if (v.key.startsWith('Arrow') && v.target === e && !v.defaultPrevented) { pan(v.key === 'ArrowRight' ? 60 : v.key === 'ArrowLeft' ? -60 : 0, v.key === 'ArrowDown' ? 60 : v.key === 'ArrowUp' ? -60 : 0); v.preventDefault() } }
    const say = (v: Event) => { const d = (v as CustomEvent).detail; if (view && active.view !== view) return; if (d === 'fit') { fit(); draw() } else zoom(d === 'in' ? 1.3 : 0.77, ...mid()) }
    e.addEventListener('pointerdown', pd); e.addEventListener('pointermove', pm); e.addEventListener('pointerup', pu); e.addEventListener('pointercancel', pu); e.addEventListener('pointerleave', leave); e.addEventListener('wheel', wh, { passive: false }); e.addEventListener('dblclick', dc); e.addEventListener('contextmenu', no); addEventListener('keydown', key); addEventListener('keyup', key); addEventListener('fiducial-zoom', say)
    let first = true, last = { w: 0, h: 0 }; const ro = new ResizeObserver(([q]) => { const w = q.contentRect.width, h = q.contentRect.height, c = cam.current; if (first) first = false; else if (!moved.current || !c) fit(); else { c.x += (last.w - w) / 2 / c.k; c.y += (last.h - h) / 2 / c.k } last = { w, h }; draw() }); ro.observe(e); addEventListener('fiducial-theme', draw); void document.fonts?.ready.then(draw)
    return () => { ro.disconnect(); cancelAnimationFrame(frame.current); cancelAnimationFrame(over.current); removeEventListener('fiducial-theme', draw); removeEventListener('keydown', key); removeEventListener('keyup', key); removeEventListener('fiducial-zoom', say); for (const [n, f] of [['pointerdown', pd], ['pointermove', pm], ['pointerup', pu], ['pointercancel', pu], ['pointerleave', leave], ['wheel', wh], ['dblclick', dc], ['contextmenu', no]] as [string, EventListener][]) e.removeEventListener(n, f) }
  }, [])
  return <div className={`view ${bed ? 'bed railed' : free ? '' : 'sheet'}`}><canvas ref={ref} className="draw" tabIndex={0} role="img" aria-label={label} style={{ cursor }} /><canvas ref={top} className="draw" style={{ pointerEvents: 'none' }} aria-hidden="true" />{children}</div>
}
export function Still({ scene, k, look, label, mask }: { scene: Scene; k: number; look?: 'circuit'; label: string; mask?: MaskColor }) {
  const ref = useRef<HTMLCanvasElement>(null), b = scene.box, w = (b.x2 - b.x1) * k, h = (b.y2 - b.y1) * k
  useEffect(() => { const go = () => { const e = ref.current; if (!e) return; const d = devicePixelRatio || 1; e.width = Math.max(1, Math.round(w * d)); e.height = Math.max(1, Math.round(h * d)); const g = e.getContext('2d')!; g.setTransform(d * k, 0, 0, d * k, -b.x1 * k * d, -b.y1 * k * d); if (look) paintCircuit(g, scene.prims, k, palette(), {}); else { const cut = scene.prims.filter(q => q.role.startsWith('hole')); paintReal(g, scene.prims.filter(q => !q.role.startsWith('hole')), 'F', true, mask ?? scene.mask); g.globalCompositeOperation = 'destination-out'; paintReal(g, cut, 'F'); g.globalCompositeOperation = 'source-over' } }; go(); addEventListener('fiducial-theme', go); void document.fonts?.ready.then(go); return () => removeEventListener('fiducial-theme', go) }, [scene, k, mask])
  return <canvas ref={ref} role="img" aria-label={label} style={{ width: w, height: 'auto', aspectRatio: `${w} / ${h}` }} />
}
/** A part seen from above, scaled to fit. */
export function Lying({ scene, w, h, id = '', symbol }: { scene: Scene; w: number; h: number; id?: string; symbol?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => { const e = ref.current!, d = devicePixelRatio || 1, b = scene.box, bw = b.x2 - b.x1, bh = b.y2 - b.y1, turn = bh > bw * 1.25, k = Math.min(w / (turn ? bh : bw), h / (turn ? bw : bh), 26); e.width = w * d; e.height = h * d; const g = e.getContext('2d')!; g.setTransform(d, 0, 0, d, w * d / 2, h * d / 2); if (turn) g.rotate(Math.PI / 2); g.scale(k, k); g.translate(-(b.x1 + b.x2) / 2, -(b.y1 + b.y2) / 2); g.lineCap = g.lineJoin = 'round'; if (symbol) { g.strokeStyle = '#c3c8cf'; g.lineWidth = Math.max(0.2, 1.3 / k); for (const q of scene.prims) if (q.k !== 'text') { trace(g, q); g.stroke() } return } for (const q of scene.prims) { trace(g, q); g.fillStyle = q.role === 'lead' ? '#c9b27c' : q.role === 'pin1' ? '#8d939c' : q.role === 'chipbody' ? (/:C/.test(id) ? '#8a6a48' : /LED/.test(id) ? '#d9cfa4' : '#3a3f47') : '#3a3f47'; g.fill(); if (q.role === 'lead') { g.strokeStyle = '#8f7d52'; g.lineWidth = 0.6 / k; g.stroke() } } }, [scene, w, h, id])
  return <canvas ref={ref} style={{ width: w, height: h }} aria-hidden="true" />
}
