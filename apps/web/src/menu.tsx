import { useEffect, useLayoutEffect, useRef } from 'react'
import { Icon } from './icons.tsx'
export type Item = { name: string; icon?: string; keys?: string; act: () => void; danger?: boolean; agent?: boolean; off?: boolean } | '-'
export function Menu({ x, y, items, close }: { x: number; y: number; items: Item[]; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null), back = useRef(document.activeElement as HTMLElement | null)
  useLayoutEffect(() => { const e = ref.current!, r = e.getBoundingClientRect(); e.style.left = `${Math.max(6, Math.min(x, innerWidth - r.width - 6))}px`; e.style.top = `${Math.max(6, Math.min(y, innerHeight - r.height - 6))}px`; e.querySelector('button')?.focus() }, [x, y])
  useEffect(() => { const f = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close() }; addEventListener('pointerdown', f, true); addEventListener('blur', close); return () => { removeEventListener('pointerdown', f, true); removeEventListener('blur', close); back.current?.focus?.() } }, [])
  return <div ref={ref} className="menu" role="menu" onKeyDown={e => { if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close() } if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const b = [...ref.current!.querySelectorAll('button:not(:disabled)')] as HTMLElement[], i = b.indexOf(document.activeElement as HTMLElement); b[(i + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length]?.focus() } }}>{items.map((q, i) => q === '-' ? <hr key={i} /> : <button key={i} role="menuitem" disabled={q.off} className={`${q.danger ? 'danger' : ''} ${q.agent ? 'agent' : ''}`} onClick={() => { close(); q.act() }}>{q.icon && <Icon n={q.icon} />}{q.name}{q.keys && <kbd>{q.keys}</kbd>}</button>)}</div>
}
