import { useEffect, useRef, useState, type ReactNode } from 'react'

export interface DocPart { id: string; name: string; title?: string; body: ReactNode }
/** A stage that is read rather than drawn: its sections on the left, their content beside them. */
export function Doc({ label, parts }: { label: string; parts: DocPart[] }) {
  const box = useRef<HTMLDivElement>(null), [at, setAt] = useState<string | undefined>(parts[0]?.id), key = parts.map(p => p.id).join()
  useEffect(() => {
    const root = box.current!, f = () => { const top = root.scrollTop + 60, all = [...root.querySelectorAll<HTMLElement>('[data-part]')], end = root.scrollTop + root.clientHeight >= root.scrollHeight - 4; setAt((end ? all[all.length - 1] : all.filter(e => e.offsetTop <= top).pop() ?? all[0])?.dataset.part) }
    root.addEventListener('scroll', f, { passive: true }); return () => root.removeEventListener('scroll', f)
  }, [key])
  const show = (id: string) => { const e = box.current?.querySelector<HTMLElement>(`[data-part=${id}]`); if (e) box.current!.scrollTop = e.offsetTop - 16; setAt(id) }
  return (
    <div className="view split-view">
      <nav className="sections" aria-label={label}>{parts.map(p => <button key={p.id} aria-current={at === p.id || undefined} onClick={() => show(p.id)}>{p.name}</button>)}</nav>
      <div className="doc" ref={box}>{parts.map(p => <section key={p.id} data-part={p.id} className="docpart"><h2>{p.title ?? p.name}</h2>{p.body}</section>)}</div>
    </div>
  )
}
