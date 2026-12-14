import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Bookmark, History, CornerDownLeft } from 'lucide-react'
import type { State, Suggestion } from '../shared'
import type { Translate } from './Home'
import './suggestions.css'

export function useSuggestions(state: State, t: Translate, navigate: (url: string) => void) {
  const mode = state.privateMode ? 'off' : state.settings.suggestions
  const id = useId()
  const [text, setText] = useState('')
  const [items, setItems] = useState<Suggestion[]>([])
  const [selected, select] = useState(-1)
  const sequence = useRef(0)
  const change = (value: string) => {
    sequence.current++
    select(-1)
    setItems([])
    setText(mode === 'off' || value.length > 256 ? '' : value)
  }
  const dismiss = () => change('')
  useEffect(() => {
    if (!text.trim() || mode === 'off') return
    const key = ++sequence.current
    const timer = setTimeout(async () => {
      const rows = await window.vela.request('suggest', text).catch(() => [])
      if (sequence.current === key && Array.isArray(rows)) setItems(rows)
    }, 90)
    return () => {
      sequence.current++
      clearTimeout(timer)
    }
  }, [text, mode])
  useEffect(dismiss, [state.active, mode])
  useEffect(() => {
    document.getElementById(id + '-' + selected)?.scrollIntoView({ block: 'nearest' })
  }, [selected, id])
  const open = items.length > 0 && mode !== 'off'
  function choose(row: Suggestion) {
    dismiss()
    navigate(row.url)
  }
  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || !open) return
    if (e.key === 'ArrowDown') select((selected + 1) % items.length)
    else if (e.key === 'ArrowUp') select(selected <= 0 ? items.length - 1 : selected - 1)
    else if (e.key === 'Escape') dismiss()
    else if (e.key === 'Enter' && items[selected]) choose(items[selected])
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return {
    change,
    dismiss,
    height: open ? items.length * 42 + 12 : 0,
    inputProps: {
      role: 'combobox',
      'aria-autocomplete': 'list' as const,
      'aria-expanded': open,
      'aria-controls': open ? id : undefined,
      'aria-activedescendant': open && selected >= 0 ? id + '-' + selected : undefined,
      onKeyDown,
      onBlur: dismiss,
    },
    list: open && (
      <div className="suggestions" role="listbox" id={id} aria-label={t('Подсказки', 'Suggestions')}>
        {items.map((row, index) => (
          <button
            type="button"
            role="option"
            aria-selected={index === selected}
            key={row.url}
            id={id + '-' + index}
            title={row.url}
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => choose(row)}
          >
            {row.count ? <History size={16} /> : <Bookmark size={16} />}
            <span>
              <b dir="auto">{row.title || row.url}</b>
              <small dir="ltr">{row.url}</small>
            </span>
            {index === selected ? <CornerDownLeft size={15} /> : row.count > 1 ? <em>×{row.count}</em> : null}
          </button>
        ))}
      </div>
    ),
  }
}
