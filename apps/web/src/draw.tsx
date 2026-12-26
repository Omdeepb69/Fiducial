import { useEffect, useRef, type ReactNode } from 'react'
import type { Prim, Scene } from '../../../packages/core/src/scene.ts'
import { use } from './api.ts'

export interface Cam { x: number; y: number; k: number }
export interface At { x: number; y: number; shift: boolean; k: number }
let cache: { key: string; v: Record<string, string> } | undefined
/** Canvas cannot read CSS variables, so the palette is resolved once per theme. */
export function palette(): Record<string, string> {
  const key = (document.documentElement.dataset.theme ?? '') + matchMedia('(prefers-color-scheme: dark)').matches; if (cache?.key === key) return cache.v
  const s = getComputedStyle(document.documentElement), v: Record<string, string> = {}; for (const n of ['ground', 'mask', 'raised', 'sunk', 'ink', 'ink-2', 'line', 'edge', 'gold', 'on-gold', 'gold-ink', 'bad', 'warn', 'good', 'wire', 'body', 'f', 'b', 'in', 'board', 'board-ink']) v[n] = s.getPropertyValue('--' + n).trim(); cache = { key, v }; return v
}
export const layerColor = (c: Record<string, string>, l: string) => l === 'F.Cu' ? c.f : l === 'B.Cu' ? c.b : c.in

export interface Look { sel?: string; net?: string; dim?: boolean; hide?: Set<string>; volts?: Record<string, string>; schematic?: boolean }
export function paint(g: CanvasRenderingContext2D, prims: Prim[], k: number, c: Record<string, string>, L: Look) {
  g.lineJoin = 'round'; g.lineCap = 'round'; const px = 1 / k
  for (const q of prims) {
    const [role, layer] = q.role.split(':'); if (L.hide?.has(layer ?? role) || L.hide?.has(role)) continue
    const on = (!!L.net && q.net === L.net) || (!!L.sel && q.id === L.sel); let fill = '', stroke = '', w = 0, a = 1
    if (L.schematic) switch (role) {
      case 'frame': stroke = c.line; w = px; break; case 'frametitle': fill = c['ink-2']; break
      case 'wire': stroke = c.wire; w = Math.max(0.18, 1.3 * px); break; case 'junction': fill = c.wire; break; case 'label': fill = c['gold-ink']; break
      case 'ground': stroke = c.ink; w = 0.2; break; case 'rail': stroke = c.bad; fill = c.bad; w = 0.2; break; case 'open': stroke = c.warn; w = 0.2; break; case 'fault': stroke = c.bad; w = Math.max(0.3, 1.5 * px); break
      case 'body': fill = c.body; stroke = c.ink; w = 0.22; break; case 'symbol': stroke = c.ink; w = 0.22; break; case 'pin': stroke = c.ink; w = 0.16; break; case 'pinname': fill = c['ink-2']; break; case 'ref': fill = c.ink; break; case 'value': fill = c['ink-2']; break
    } else switch (role) {
      case 'board': fill = c.board; break; case 'pour': fill = layerColor(c, layer); a = layer === 'B.Cu' ? 0.2 : 0.12; break; case 'track': stroke = layerColor(c, layer); w = q.w!; break
      case 'pad': fill = layer === 'thru' ? c.gold : layer === 'F' ? c.f : c.b; break; case 'via': fill = c.gold; break; case 'drill': case 'hole': fill = c.mask; break
      case 'silk': stroke = c['board-ink']; fill = q.k === 'text' ? c['board-ink'] : ''; w = q.w ?? 0.12; a = layer === 'B' ? 0.55 : 0.95; break
    }
    if (on && role !== 'frame') { if (stroke) stroke = L.schematic ? c['gold-ink'] : c.gold; if (fill && role !== 'body') fill = L.schematic ? c['gold-ink'] : c.gold; if (role === 'body') fill = c.gold; w = Math.max(w * (L.schematic ? 1.8 : 1), 2 * px); a = 1 } else if (L.dim && L.net && ['track', 'pour', 'pad', 'via'].includes(role)) a *= 0.28
    g.globalAlpha = a; g.fillStyle = fill; g.strokeStyle = stroke; g.lineWidth = w
    if (q.k === 'text') { if (q.size! * k < 4.5) continue; g.font = `${q.size! * 1.25}px ${role === 'pinname' ? "'Commit Mono'" : "'B612'"}, sans-serif`; g.textAlign = q.align ?? 'left'; g.textBaseline = 'middle'; g.fillText(q.s!, q.x!, q.y!); continue }
    g.beginPath(); if (q.k === 'circle') g.arc(q.x!, q.y!, q.r!, 0, 7); else { const p = q.pts!; g.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); if (p.length === 2) g.lineTo(p[0] + 0.001, p[1]) }
    if (fill) g.fill(); if (stroke && w) g.stroke()
  }
  g.globalAlpha = 1
}
/** One side of a board as it looks when it comes back from the factory. */
export function paintReal(g: CanvasRenderingContext2D, prims: Prim[], side: 'F' | 'B', body = true) {
  g.lineCap = g.lineJoin = 'round'
  for (const q of prims) {
    const [r, l] = q.role.split(':'); if (r === 'board' ? !body : !(l === side + '.Cu' || l === side || l === 'thru' || r === 'via' || r === 'drill' || r === 'hole')) continue
    g.fillStyle = r === 'board' ? '#12493a' : r === 'pour' ? '#17594a' : r === 'pad' ? '#d8b45a' : r === 'via' ? '#23705b' : r === 'silk' ? '#f1f3ee' : '#0b1512'; g.strokeStyle = r === 'silk' ? '#f1f3ee' : '#227560'; g.lineWidth = q.w ?? 0.12
    if (q.k === 'text') { g.save(); g.translate(q.x!, q.y!); if (side === 'B') g.scale(-1, 1); g.font = `${q.size! * 1.2}px B612, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(q.s!, 0, 0); g.restore(); continue }
    g.beginPath(); if (q.k === 'circle') g.arc(q.x!, q.y!, q.r!, 0, 7); else { g.moveTo(q.pts![0], q.pts![1]); for (let i = 2; i < q.pts!.length; i += 2) g.lineTo(q.pts![i], q.pts![i + 1]) }
    if (q.k === 'line' || (r === 'silk' && q.k === 'circle')) g.stroke(); else g.fill()
  }
}
/** The registration mark that shows the same component in every view. */
export function mark(g: CanvasRenderingContext2D, x: number, y: number, r: number, k: number, c: Record<string, string>) { const u = 1 / k; g.strokeStyle = c['gold-ink']; g.lineWidth = 2 * u; g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke(); for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { g.beginPath(); g.moveTo(x + dx * (r + 3 * u), y + dy * (r + 3 * u)); g.lineTo(x + dx * (r + 13 * u), y + dy * (r + 13 * u)); g.stroke() } }

export function Drawing({ box, label, onPaint, down, move, up, dbl, deps, children, cursor }: { box: Scene['box']; label: string; onPaint: (g: CanvasRenderingContext2D, cam: Cam, c: Record<string, string>) => void; down?: (a: At) => boolean | void; move?: (a: At, held: boolean) => void; up?: (a: At, moved: boolean) => void; dbl?: (a: At) => void; deps: unknown[]; children?: ReactNode; cursor?: string }) {
  const ref = useRef<HTMLCanvasElement>(null), cam = useRef<Cam | undefined>(undefined), paintRef = useRef(onPaint), frame = useRef(0), focus = use(s => s.focus); paintRef.current = onPaint
  const cb = useRef({ down, move, up, dbl }); cb.current = { down, move, up, dbl }; const B = useRef(box); B.current = box
  const fit = () => { const r = ref.current!.getBoundingClientRect(), b = B.current, top = 52, k = Math.min((r.width - 24) / (b.x2 - b.x1), (r.height - top - 24) / (b.y2 - b.y1)); if (r.width > 10 && k > 0) cam.current = { k, x: (b.x1 + b.x2) / 2 - r.width / 2 / k, y: (b.y1 + b.y2) / 2 - (r.height + top - 12) / 2 / k } }
  const draw = () => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(() => { const e = ref.current; if (!e) return; const r = e.getBoundingClientRect(), d = devicePixelRatio || 1; if (r.width < 2) return; if (!cam.current) fit(); const v = cam.current; if (!v) return; if (e.width !== Math.round(r.width * d) || e.height !== Math.round(r.height * d)) { e.width = Math.round(r.width * d); e.height = Math.round(r.height * d) } const g = e.getContext('2d')!; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, e.width, e.height); g.setTransform(d * v.k, 0, 0, d * v.k, -v.x * v.k * d, -v.y * v.k * d); paintRef.current(g, v, palette()) }) }
  useEffect(draw, deps)
  useEffect(() => { if (!focus || !cam.current) return; const r = ref.current!.getBoundingClientRect(); cam.current.k = Math.max(cam.current.k, 9); cam.current.x = focus.x - r.width / 2 / cam.current.k; cam.current.y = focus.y - r.height / 2 / cam.current.k; draw() }, [focus?.n])
  useEffect(() => {
    const e = ref.current!, pts = new Map<number, { x: number; y: number }>(); let grab: { x: number; y: number } | undefined, start = { x: 0, y: 0 }, moved = false, pinch = 0
    const at = (v: MouseEvent): At => { const r = e.getBoundingClientRect(), c = cam.current ?? { x: 0, y: 0, k: 1 }; return { x: (v.clientX - r.left) / c.k + c.x, y: (v.clientY - r.top) / c.k + c.y, shift: v.shiftKey, k: c.k } }
    const zoom = (f: number, cx: number, cy: number) => { const r = e.getBoundingClientRect(), c = cam.current; if (!c) return; const k = Math.min(400, Math.max(0.5, c.k * f)), px = cx - r.left, py = cy - r.top; c.x += px / c.k - px / k; c.y += py / c.k - py / k; c.k = k; draw() }
    const pd = (v: PointerEvent) => { e.setPointerCapture(v.pointerId); pts.set(v.pointerId, { x: v.clientX, y: v.clientY }); if (pts.size > 1) { grab = undefined; pinch = 0; return } start = { x: v.clientX, y: v.clientY }; moved = false; const took = v.button === 0 && cb.current.down?.(at(v)); if (!took) grab = { x: v.clientX, y: v.clientY } }
    const pm = (v: PointerEvent) => { if (pts.has(v.pointerId)) pts.set(v.pointerId, { x: v.clientX, y: v.clientY }); if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) zoom(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2); pinch = d; moved = true; return } if (Math.hypot(v.clientX - start.x, v.clientY - start.y) > 4) moved = true; if (grab && cam.current) { cam.current.x -= (v.clientX - grab.x) / cam.current.k; cam.current.y -= (v.clientY - grab.y) / cam.current.k; grab = { x: v.clientX, y: v.clientY }; draw() } cb.current.move?.(at(v), pts.size > 0 && !grab) }
    const pu = (v: PointerEvent) => { const had = pts.delete(v.pointerId); grab = undefined; pinch = 0; if (had) cb.current.up?.(at(v), moved) }, wh = (v: WheelEvent) => { v.preventDefault(); zoom(Math.exp(-v.deltaY * (v.ctrlKey ? 0.01 : 0.0016)), v.clientX, v.clientY) }, dc = (v: MouseEvent) => cb.current.dbl?.(at(v))
    const key = (v: KeyboardEvent) => { const r = e.getBoundingClientRect(), c = cam.current, s = 60; if (!c) return; if (v.key === 'f') { fit(); draw() } else if (v.key === '+' || v.key === '=') zoom(1.25, r.left + r.width / 2, r.top + r.height / 2); else if (v.key === '-') zoom(0.8, r.left + r.width / 2, r.top + r.height / 2); else if (v.key.startsWith('Arrow')) { c.x += (v.key === 'ArrowRight' ? s : v.key === 'ArrowLeft' ? -s : 0) / c.k; c.y += (v.key === 'ArrowDown' ? s : v.key === 'ArrowUp' ? -s : 0) / c.k; v.preventDefault(); draw() } }
    e.addEventListener('pointerdown', pd); e.addEventListener('pointermove', pm); e.addEventListener('pointerup', pu); e.addEventListener('pointercancel', pu); e.addEventListener('wheel', wh, { passive: false }); e.addEventListener('dblclick', dc); e.addEventListener('keydown', key)
    let first = true; const ro = new ResizeObserver(() => { if (first) first = false; else fit(); draw() }); ro.observe(e); const mq = matchMedia('(prefers-color-scheme: dark)'); mq.addEventListener('change', draw); const re = () => draw(); addEventListener('fiducial-theme', re); void document.fonts?.ready.then(draw)
    return () => { ro.disconnect(); mq.removeEventListener('change', draw); removeEventListener('fiducial-theme', re); e.replaceWith(e) }
  }, [])
  return <div className="view"><canvas ref={ref} className="draw" tabIndex={0} role="img" aria-label={label} style={{ cursor }} />{children}</div>
}
export function Still({ scene, k, look, label }: { scene: Scene; k: number; look?: Look; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null), b = scene.box, w = (b.x2 - b.x1) * k, h = (b.y2 - b.y1) * k
  useEffect(() => { const go = () => { const e = ref.current; if (!e) return; const d = devicePixelRatio || 1; e.width = Math.round(w * d); e.height = Math.round(h * d); const g = e.getContext('2d')!; g.setTransform(d * k, 0, 0, d * k, -b.x1 * k * d, -b.y1 * k * d); if (look) paint(g, scene.prims, k, palette(), look); else { const cut = scene.prims.filter(q => q.role.startsWith('hole')); paintReal(g, scene.prims.filter(q => !q.role.startsWith('hole')), 'F'); g.globalCompositeOperation = 'destination-out'; paintReal(g, cut, 'F'); g.globalCompositeOperation = 'source-over' } }; go(); const mq = matchMedia('(prefers-color-scheme: dark)'); mq.addEventListener('change', go); addEventListener('fiducial-theme', go); return () => { mq.removeEventListener('change', go); removeEventListener('fiducial-theme', go) } }, [scene, k])
  return <canvas ref={ref} role="img" aria-label={label} style={{ width: w, height: 'auto', aspectRatio: `${w} / ${h}` }} />
}
