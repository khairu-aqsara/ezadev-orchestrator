import { useState } from 'react'
import { Search } from 'lucide-react'
import type { Choice } from '../../shared/types.ts'
import { fontFamily } from './fonts.ts'

interface Props {
  value: string
  /** Null while the choices load. */
  choices: Choice[] | null
  /** Shows each choice in the font that it names. */
  asFont?: boolean
  onPick(value: string): void
}

/** A select with a filter, because an agent or a computer can offer hundreds of choices. */
export function Picker({ value, choices, asFont, onPick }: Props) {
  const [query, setQuery] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const all = choices ?? []
  const words = (query ?? '').toLowerCase().split(/\s+/)
  const shown = all.filter((c) => words.every((w) => `${c.name} ${c.value}`.toLowerCase().includes(w))).slice(0, asFont ? 1000 : 100)
  const pick = (c: Choice | undefined): void => {
    setQuery(null)
    if (c && c.value !== value) onPick(c.value)
  }
  const current = all.find((c) => c.value === value)?.name ?? value
  return (
    <span className="picker">
      <Search size={13} />
      <input role="combobox" aria-expanded={query !== null} placeholder={query !== null ? 'Search' : ''} style={asFont && query === null ? { fontFamily: fontFamily(value) } : undefined}
        value={query ?? (choices || value ? current : 'Loading')} disabled={!choices}
        onFocus={() => { setQuery(''); setActive(0) }} onBlur={() => setQuery(null)}
        onChange={(e) => { setQuery(e.target.value); setActive(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((a) => Math.max(0, Math.min(shown.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1))))
          } else if (e.key === 'Enter') { pick(shown[active]); e.currentTarget.blur() } else if (e.key === 'Escape') e.currentTarget.blur()
        }} />
      {query !== null && (
        <ul role="listbox">
          {shown.map((c, i) => (
            <li key={c.value} role="option" aria-selected={i === active} title={c.value} style={asFont ? { fontFamily: fontFamily(c.value) } : undefined} ref={(el) => { if (i === active) el?.scrollIntoView({ block: 'nearest' }) }}
              onMouseDown={(e) => { e.preventDefault(); pick(c); (document.activeElement as HTMLElement).blur() }}>{c.name}</li>
          ))}
          {!shown.length && <li className="muted">No match</li>}
        </ul>
      )}
    </span>
  )
}
