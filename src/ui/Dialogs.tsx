import { useState, useRef, useLayoutEffect, type ReactNode } from 'react'
import { X, Star, Search, CornerDownLeft, Trash2 } from 'lucide-react'
import SiteIcon from './SiteIcon'
import { tabAddress, type Bookmark, type State, type Tab } from '../shared'
import { call, type Translate } from './Home'
export type Draft = Omit<Bookmark, 'id'> & { id?: number }
export type Command = [string, string, string?, Tab?]
export function Overlay({ close, children }: { close: () => void; children: ReactNode }) {
  const dlg = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dlg.current!
    el.showModal()
    el.querySelector('input')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dlg}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      {children}
    </dialog>
  )
}
export function Editor({
  draft,
  state,
  t,
  close,
  error,
}: {
  draft: Draft
  state: State
  t: Translate
  close: () => void
  error: string
}) {
  const [d, set] = useState(draft)
  return (
    <Overlay close={close}>
      <form
        className="bookmark-editor"
        onSubmit={async (e) => {
          e.preventDefault()
          const v = d.url.trim()
          if (await call('bookmark', { ...d, url: /^[a-z]+:/i.test(v) ? v : 'https://' + v })) close()
        }}
      >
        <header>
          <Star size={19} />
          <strong>
            {d.id ? t('Изменить закладку', 'Edit bookmark') : t('Новая закладка', 'New bookmark')}
          </strong>
          <button className="ib" type="button" title={t('Закрыть', 'Close')} onClick={close}>
            <X />
          </button>
        </header>
        <label>
          {t('Название', 'Name')}
          <input
            value={d.title}
            maxLength={1024}
            placeholder={t('Название сайта', 'Website name')}
            onChange={(e) => set({ ...d, title: e.target.value })}
          />
        </label>
        <label>
          {t('Адрес', 'URL')}
          <input
            required
            value={d.url}
            placeholder="https://"
            onChange={(e) => set({ ...d, url: e.target.value })}
          />
        </label>
        <label>
          {t('Папка', 'Folder')}
          <input
            list="folders"
            placeholder={t('Без папки', 'No folder')}
            maxLength={240}
            value={d.folder}
            onChange={(e) => set({ ...d, folder: e.target.value })}
          />
          <datalist id="folders">
            {state.library.folders.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={d.favorite}
            onChange={(e) => set({ ...d, favorite: e.target.checked })}
          />
          {t('На стартовой странице', 'Show on start page')}
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={d.sidebar}
            onChange={(e) => set({ ...d, sidebar: e.target.checked })}
          />
          {t('На боковой панели', 'Pin to sidebar')}
        </label>
        {error && (
          <div role="alert" style={{ fontSize: 13, color: 'var(--accent)', overflowWrap: 'anywhere' }}>
            {error}
          </div>
        )}
        <footer>
          {d.id && (
            <button
              className="ib remove"
              type="button"
              title={t('Удалить', 'Delete')}
              onClick={async () => {
                if (await call('removeBookmark', d.id)) close()
              }}
            >
              <Trash2 />
            </button>
          )}
          <button type="button" className="neutral" onClick={close}>
            {t('Отмена', 'Cancel')}
          </button>
          <button className="primary">{t('Сохранить', 'Save')}</button>
        </footer>
      </form>
    </Overlay>
  )
}
export function TabBookmarks({
  state,
  t,
  close,
  error,
}: {
  state: State
  t: Translate
  close: (saved?: number) => void
  error: string
}) {
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const cancel = () => {
    if (!busy) close()
  }
  return (
    <Overlay close={cancel}>
      <form
        className="bookmark-editor bookmark-tabs"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || !folder.trim()) return
          setBusy(true)
          try {
            const count = await call('bookmarkTabs', folder.trim())
            if (typeof count === 'number') close(count)
          } finally {
            setBusy(false)
          }
        }}
      >
        <header>
          <Star size={19} />
          <strong>{t('Сохранить вкладки в папку', 'Bookmark all tabs')}</strong>
          <button className="ib" type="button" title={t('Закрыть', 'Close')} disabled={busy} onClick={cancel}>
            <X />
          </button>
        </header>
        <label>
          {t('Папка закладок', 'Bookmarks folder')}
          <input
            list="tab-folders"
            maxLength={240}
            required
            disabled={busy}
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder={t('Введите название или выберите папку', 'Enter a name or select a folder')}
          />
          <datalist id="tab-folders">
            {state.library.folders.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </label>
        <p>
          {t(
            'Vela добавит сайты из этого окна. Повторы и уже сохранённые адреса будут пропущены.',
            'Vela will add sites from this window and skip duplicates and existing bookmarks.',
          )}
        </p>
        {state.privateMode && (
          <p>
            {t(
              'Закладки будут доступны только в этом сеансе инкогнито.',
              'These bookmarks last only for this private session.',
            )}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" className="neutral" disabled={busy} onClick={cancel}>
            {t('Отмена', 'Cancel')}
          </button>
          <button className="primary" disabled={busy || !folder.trim()}>
            {t('Сохранить', 'Save')}
          </button>
        </footer>
      </form>
    </Overlay>
  )
}
export function Palette({
  tabsOnly,
  t,
  commands,
  run,
  close,
}: {
  t: Translate
  tabsOnly: boolean
  commands: Command[]
  run: (name: string) => void
  close: () => void
}) {
  const [q, set] = useState(''),
    [index, pick] = useState(0)
  const query = q.trim().toLowerCase()
  const list = commands.filter(
    ([_, title, , tab]) =>
      title.toLowerCase().includes(query) || (tab && tabAddress(tab).toLowerCase().includes(query)),
  )
  const current = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    void current.current?.scrollIntoView({ block: 'nearest' })
  }, [index])
  return (
    <Overlay close={close}>
      <div className="palette">
        <header>
          <Search size={18} />
          <input
            placeholder={
              tabsOnly
                ? t('Найти вкладку по названию или адресу', 'Find a tab by title or address')
                : t('Введите команду или название вкладки', 'Search commands and tabs')
            }
            value={q}
            onChange={(e) => {
              set(e.target.value)
              pick(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && list[index]) run(list[index][0])
              if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault()
                pick((index + list.length + (e.key === 'ArrowUp' ? -1 : 1)) % (list.length || 1))
              }
            }}
          />
          <button className="ib" onClick={close}>
            <X />
          </button>
        </header>
        <div>
          {list.map(([id, label, binding, tab], i) => (
            <button
              key={id}
              ref={index === i ? current : null}
              className={index === i ? 'picked' : ''}
              onMouseMove={() => pick(i)}
              onClick={() => run(id)}
            >
              {tab &&
                (tab.icon ? (
                  <img width={16} height={16} src={tab.icon} alt="" />
                ) : tab.url ? (
                  <SiteIcon url={tab.url} size={16} />
                ) : (
                  <img width={16} height={16} src="vela.svg" alt="" />
                ))}
              <span>
                {label}
                {tab && (tabsOnly || tab.internal) && tabAddress(tab) && (
                  <small dir="ltr">{tabAddress(tab)}</small>
                )}
              </span>
              {binding ? <kbd>{binding}</kbd> : <CornerDownLeft size={14} />}
            </button>
          ))}
          {!list.length && <p>{t('Совпадений нет', 'No results')}</p>}
        </div>
      </div>
    </Overlay>
  )
}
