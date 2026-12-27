import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './icons.tsx'

const STEPS: [number, Intl.RelativeTimeFormatUnit][] = [[60, 'second'], [60, 'minute'], [24, 'hour'], [7, 'day'], [4.35, 'week'], [12, 'month'], [Infinity, 'year']]
const words = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'long' })
export function ago(iso: string) {
  let n = (new Date(iso).getTime() - Date.now()) / 1000
  if (n > -45) return 'just now'
  for (const [size, unit] of STEPS) { if (Math.abs(n) < size) return words.format(Math.round(n), unit); n /= size }
  return new Date(iso).toLocaleDateString()
}
export const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

export function Dialog({ title, close, children, foot, width }: { title: string; close: () => void; children: ReactNode; foot?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDialogElement>(null)
  // A closed dialog cannot take focus, so React's autoFocus comes too early. The first field, or the safe button, gets it here.
  useEffect(() => { const d = ref.current!; d.showModal(); (d.querySelector<HTMLElement>('.body :is(input, textarea, select)') ?? d.querySelector<HTMLElement>('footer button'))?.focus() }, [])
  return (
    <dialog ref={ref} aria-label={title} onClose={close} onPointerDown={e => { if (e.target === ref.current) close() }} style={width ? { width: `min(${width}px, calc(100vw - 24px))` } : undefined}>
      <header className="bar"><h2 className="grow">{title}</h2><button type="button" className="tool" aria-label="Close" onClick={close}><Icon n="close" /></button></header>
      <div className="body">{children}</div>
      {foot && <footer className="bar">{foot}</footer>}
    </dialog>
  )
}

/** Asks for one line of text. */
export function Ask({ title, label, button, done, close, value = '' }: { title: string; label: string; button: string; done: (v: string) => void; close: () => void; value?: string }) {
  const [v, setV] = useState(value), form = 'ask-form'
  return (
    <Dialog title={title} close={close} width={420} foot={<><button type="button" className="bare" onClick={close}>Cancel</button><button form={form} className="primary" disabled={!v.trim()}>{button}</button></>}>
      <form id={form} onSubmit={e => { e.preventDefault(); if (v.trim()) { done(v.trim()); close() } }}>
        <label className="field"><span>{label}</span><input autoFocus value={v} onFocus={e => e.target.select()} onChange={e => setV(e.target.value)} /></label>
      </form>
    </Dialog>
  )
}

export function Confirm({ title, text, button, done, close }: { title: string; text: string; button: string; done: () => void; close: () => void }) {
  return (
    <Dialog title={title} close={close} width={420} foot={<><button className="bare" autoFocus onClick={close}>Cancel</button><button className="danger" onClick={() => { done(); close() }}>{button}</button></>}>
      <p className="muted">{text}</p>
    </Dialog>
  )
}

/** A button that opens a panel under itself. The panel closes on Escape, on a click elsewhere and when focus leaves. */
export function Popover({ label, button, children, className = '' }: { label: string; button: ReactNode; children: (close: () => void) => ReactNode; className?: string }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), close = () => setOpen(false)
  useEffect(() => {
    if (!open) return
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) close() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); box.current?.querySelector('button')?.focus() } }
    addEventListener('pointerdown', out, true); addEventListener('focusin', out); addEventListener('keydown', key, true)
    return () => { removeEventListener('pointerdown', out, true); removeEventListener('focusin', out); removeEventListener('keydown', key, true) }
  }, [open])
  return (
    <div className={`anchor ${className}`} ref={box}>
      <button className="tool" aria-label={label} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>{button}{!open && <span className="tooltip" role="presentation">{label}</span>}</button>
      {open && <div className="popover" role="dialog" aria-label={label}>{children(close)}</div>}
    </div>
  )
}

/** Lets the person choose a project file from this computer and hands back its text. */
export function pickFile(accept: string, done: (text: string) => void) {
  const e = document.createElement('input'); e.type = 'file'; e.accept = accept
  e.onchange = async () => { const f = e.files?.[0]; if (f) done(await f.text()) }
  e.click()
}
