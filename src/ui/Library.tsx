import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Bookmark as BookmarkIcon,
  BookmarkPlus,
  Check,
  ChevronDown,
  CirclePause,
  CirclePlay,
  CircleX,
  Clock3,
  Download as DownloadIcon,
  ExternalLink,
  File,
  FileSearch,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderX,
  History,
  LoaderCircle,
  ListFilter,
  NotebookPen,
  Pencil,
  Pin,
  Plus,
  Search,
  SendHorizontal,
  Settings2,
  Sparkles,
  Star,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { Bookmark, Download, State, Visit } from '../shared'
import { downloadTarget } from '../download-types'
import SiteIcon from './SiteIcon'
import { selectVisits, visitRange } from './visit-selection'
import './library.css'

type Props = {
  state: State
  page: string
  go: (page: string) => void
  call: (name: string, arg?: any) => Promise<any>
  t: (ru: string, en: string) => string
  edit: (bookmark?: Bookmark) => void
}
type T = Props['t']
const hostname = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, '') || url
function Tool({
  icon: Icon,
  title,
  onClick,
  disabled,
  danger,
}: {
  icon: LucideIcon
  title: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
}) {
  return (
    <button
      type="button"
      className={'vl-icon' + (danger ? ' vl-danger' : '')}
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={16} />
    </button>
  )
}
function Hint({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="vl-hint">
      <Icon size={26} strokeWidth={1.5} />
      <strong>{title}</strong>
      {children && <div>{children}</div>}
    </div>
  )
}
function Filter({
  value,
  onChange,
  placeholder,
  t,
}: {
  value: string
  onChange: (s: string) => void
  placeholder: string
  t: T
}) {
  return (
    <div className="vl-search">
      <Search size={15} />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        maxLength={1024}
      />
      {value && <Tool icon={X} title={t('Очистить поиск', 'Clear search')} onClick={() => onChange('')} />}
    </div>
  )
}
function Confirm({
  text,
  yes,
  cancel,
  t,
  busy,
}: {
  text: string
  yes: () => void
  cancel: () => void
  t: T
  busy?: boolean
}) {
  return (
    <div className="vl-confirm" role="alert">
      <span>{text}</span>
      <div className="vl-actions">
        <button type="button" className="vl-dismiss" disabled={busy} onClick={cancel}>
          {t('Отмена', 'Cancel')}
        </button>
        <button type="button" className="vl-delete" disabled={busy} onClick={yes}>
          {t('Удалить', 'Delete')}
        </button>
      </div>
    </div>
  )
}
function SiteRow({
  title,
  url,
  second,
  leading,
  go,
  call,
  children,
}: Pick<Props, 'go' | 'call'> & {
  title: string
  url: string
  second?: ReactNode
  leading?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="vl-row">
      {leading}
      <button
        type="button"
        onClick={async () => {
          if ((await call('open', url)) !== undefined) go('')
        }}
        className="vl-main"
        title={title + '\n' + url}
      >
        <SiteIcon url={url} size={18} />
        <span className="vl-info">
          <span dir="auto">{title || hostname(url)}</span>
          <small>{second || hostname(url)}</small>
        </span>
      </button>
      {children}
    </div>
  )
}
function Bookmarks({ state, call, go, t, edit }: Props) {
  const { bookmarks, folders } = state.library
  const [query, setQuery] = useState('')
  const [selected, select] = useState('all')
  const [creating, create] = useState(false)
  const [name, setName] = useState('')
  const [status, setStatus] = useState('')
  const [remove, setRemove] = useState<number | 'folder' | 'openFolder' | null>(null)
  const [count, setCount] = useState(80)
  const folder = selected.startsWith('folder:') ? selected.slice(7) : ''
  const chosen = folder && !folders.includes(folder) ? 'all' : selected
  const q = query.trim().toLowerCase()
  const matches = bookmarks.filter(
    (b) =>
      (chosen === 'all' ||
        (chosen === 'fav' ? b.favorite : chosen === 'pin' ? b.sidebar : b.folder === folder)) &&
      (!q || [b.title, b.url, b.folder].some((s) => s.toLowerCase().includes(q))),
  )
  const change = (s: string) => {
    setCount(80)
    setRemove(null)
    setStatus('')
    select(s)
  }
  const clear = () => {
    create(false)
    setName('')
  }
  const submit = async () => {
    if (name.trim() && (await call('addFolder', name.trim()))) {
      change('folder:' + name.trim())
      clear()
    }
  }
  return (
    <>
      <div className="vl-tools">
        <Filter
          value={query}
          onChange={(value) => {
            setQuery(value)
            setCount(80)
            setRemove(null)
          }}
          placeholder={t('Поиск по закладкам', 'Search bookmarks')}
          t={t}
        />
        <div className="vl-actions">
          <label className="vl-select">
            <Folder size={15} />
            <select aria-label={t('Папка', 'Folder')} value={chosen} onChange={(e) => change(e.target.value)}>
              <option value="all">{t('Все закладки', 'All bookmarks')}</option>
              <option value="fav">{t('Избранное', 'Favorites')}</option>
              <option value="pin">{t('На боковой панели', 'Sidebar pins')}</option>
              <option value="folder:">{t('Без папки', 'Unfiled')}</option>
              {folders.map((f) => (
                <option key={f} value={'folder:' + f}>
                  {f}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </label>
          {folder && chosen !== 'all' && (
            <Tool
              icon={FolderX}
              title={t('Удалить папку', 'Remove folder')}
              onClick={() => setRemove('folder')}
              danger
            />
          )}
          <Tool
            icon={FolderPlus}
            title={t('Новая папка', 'New folder')}
            onClick={() => {
              setRemove(null)
              create(!creating)
            }}
          />
          <Tool icon={BookmarkPlus} title={t('Добавить закладку', 'Add bookmark')} onClick={() => edit()} />
        </div>
        {creating && (
          <form
            className="vl-actions"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <input
              className="vl-field"
              autoFocus
              maxLength={240}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('Название папки', 'Folder name')}
              aria-label={t('Название папки', 'Folder name')}
            />
            <Tool
              icon={Check}
              title={t('Создать папку', 'Create folder')}
              disabled={!name.trim()}
              onClick={submit}
            />
            <Tool icon={X} title={t('Отмена', 'Cancel')} onClick={clear} />
          </form>
        )}
        {folder && chosen !== 'all' && !q && matches.length > 0 && !creating && !remove && (
          <button type="button" className="vl-more vl-open-folder" onClick={() => setRemove('openFolder')}>
            {t('Открыть все', 'Open all')} ({matches.length})
          </button>
        )}
        {remove === 'openFolder' && folder && chosen !== 'all' && !q && matches.length > 0 && (
          <div className="vl-confirm" role="group">
            <span>
              {t(
                'Открыть вкладки (' + matches.length + ')? Сразу загрузится только первая.',
                'Open tabs (' + matches.length + ')? Only the first will load now.',
              )}
            </span>
            <div className="vl-actions">
              <button type="button" className="vl-dismiss" onClick={() => setRemove(null)}>
                {t('Отмена', 'Cancel')}
              </button>
              <button
                type="button"
                className="vl-primary"
                onClick={async () => {
                  setRemove(null)
                  if (await call('openFolder', folder)) go('')
                }}
              >
                {t('Открыть', 'Open')}
              </button>
            </div>
          </div>
        )}
        {remove === 'folder' && folder && chosen !== 'all' && (
          <Confirm
            t={t}
            text={t(
              'Удалить папку? Закладки останутся в общем списке.',
              'Remove this folder? Bookmarks will remain in the main list.',
            )}
            cancel={() => setRemove(null)}
            yes={async () => {
              if (await call('removeFolder', folder)) change('all')
            }}
          />
        )}
      </div>
      {state.privateMode && (
        <div className="vl-notice">
          {t(
            'Здесь закладки хранятся только до завершения приватного сеанса.',
            'These bookmarks last only for this private session.',
          )}
        </div>
      )}
      {status && (
        <div className="vl-notice" role="status">
          {status}
        </div>
      )}
      <div className="vl-scroll">
        {matches.length === 0 && (
          <Hint
            icon={BookmarkIcon}
            title={q ? t('Ничего не найдено', 'No matches') : t('Пока нет закладок', 'No bookmarks yet')}
          >
            {q
              ? t('Попробуйте другой адрес или название.', 'Try a different address or title.')
              : t(
                  'Нажмите на звезду в адресной строке, чтобы сохранить страницу.',
                  'Select the star in the address bar to save a page.',
                )}
          </Hint>
        )}
        {matches.slice(0, count).map((b) => (
          <div key={b.id}>
            <SiteRow
              title={b.title}
              url={b.url}
              go={go}
              call={call}
              second={
                <>
                  {hostname(b.url)}
                  {b.folder && ' · ' + b.folder}
                </>
              }
            >
              <div className="vl-markers">
                {b.favorite && <Star size={12} fill="currentColor" />}
                {b.sidebar && <Pin size={12} />}
              </div>
              <div className="vl-rowtools">
                <Tool title={t('Изменить закладку', 'Edit bookmark')} icon={Pencil} onClick={() => edit(b)} />
                <Tool
                  title={t('Удалить закладку', 'Remove bookmark')}
                  icon={Trash2}
                  danger
                  onClick={() => setRemove(b.id)}
                />
              </div>
            </SiteRow>
            {remove === b.id && (
              <Confirm
                t={t}
                text={t('Удалить закладку?', 'Delete this bookmark?')}
                cancel={() => setRemove(null)}
                yes={async () => {
                  await call('removeBookmark', b.id)
                  setRemove(null)
                }}
              />
            )}
          </div>
        ))}
        {count < matches.length && (
          <button className="vl-more" onClick={() => setCount(count + 80)}>
            {t('Показать ещё', 'Show more')}
          </button>
        )}
      </div>
      {!state.privateMode && (
        <div className="vl-foot">
          <button
            type="button"
            onClick={async () => {
              const n = await call('import')
              if (typeof n === 'number') {
                change('all')
                setQuery('')
                setStatus(t('Добавлено закладок — ', 'Bookmarks added — ') + n)
              }
            }}
          >
            <ArrowDownToLine size={15} />
            {t('Импорт', 'Import')}
          </button>
          <button
            type="button"
            onClick={async () => {
              if (await call('export')) setStatus(t('Закладки сохранены в HTML.', 'Bookmarks saved as HTML.'))
            }}
          >
            <ArrowUpFromLine size={15} />
            {t('Экспорт', 'Export')}
          </button>
        </div>
      )}
    </>
  )
}

function Visits({ state, call, go, t }: Props) {
  const [query, setQuery] = useState('')
  const [host, setHost] = useState('')
  const [results, setResults] = useState<Visit[]>([])
  const [loading, setLoading] = useState(false)
  const [selected, select] = useState(new Set<number>())
  const [confirm, review] = useState<number[]>()
  const [busy, setBusy] = useState(false)
  const [message, report] = useState('')
  const [revision, refresh] = useState(0)
  const anchor = useRef<number | undefined>(undefined)
  const panel = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const search = useRef(call)
  search.current = call
  const recent = state.library.history
  const change = recent.length + '/' + (recent[0]?.id ?? 0) + '/' + (recent.at(-1)?.id ?? 0)
  const q = query.trim()
  const list = host || q ? results : recent
  const visible = list.map((v) => v.id)
  const chosen = visible.filter((id) => selected.has(id))
  const all = chosen.length === visible.length && !!visible.length
  const locked = busy || loading || !!confirm
  const reset = () => {
    select(new Set())
    anchor.current = undefined
    review(undefined)
    report('')
  }
  const filter = (text: string, site = '') => {
    if (busy) return
    reset()
    setHost(site)
    setQuery(text)
    if (site !== host || text.trim() !== q) {
      setResults([])
      setLoading(!!site || !!text.trim())
    }
    listRef.current?.scrollTo(0, 0)
  }
  useEffect(() => {
    panel.current?.focus({ preventScroll: true })
    return window.vela.listen((key) => {
      if (key === 'historyChanged') {
        refresh((n) => n + 1)
        reset()
      }
    })
  }, [])
  useEffect(() => {
    if ((!q && !host) || state.privateMode) {
      setLoading(false)
      return
    }
    setLoading(true)
    let current = true
    const timer = setTimeout(
      async () => {
        const found = await search
          .current(host ? 'historyForHost' : 'history', host || q)
          .catch(() => undefined)
        if (current) {
          setResults(Array.isArray(found) ? found : [])
          setLoading(false)
        }
      },
      host ? 0 : 150,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [q, host, change, revision, state.privateMode])
  useEffect(() => {
    const ids = new Set(list.map((v) => v.id))
    select((prev) =>
      [...prev].every((id) => ids.has(id)) ? prev : new Set([...prev].filter((id) => ids.has(id))),
    )
    review((prev) => (prev?.some((id) => !ids.has(id)) ? undefined : prev))
  }, [list])
  if (state.privateMode)
    return (
      <Hint icon={History} title={t('История отключена', 'History is off')}>
        {t(
          'В режиме инкогнито Vela не записывает посещённые страницы.',
          'Vela does not record browsing history in private windows.',
        )}
      </Hint>
    )
  function check(ids: number[], checked: boolean) {
    if (locked) return
    report('')
    select((prev) => selectVisits(prev, ids, checked))
  }
  async function remove(ids: number[]) {
    if (busy || !ids.length) return
    setBusy(true)
    try {
      const count = await call('forgetMany', ids)
      if (typeof count !== 'number') return
      const removed = new Set(ids)
      setResults((prev) => prev.filter((r) => !removed.has(r.id)))
      reset()
      report(t('Удалено записей — ', 'Visits removed — ') + count)
      panel.current?.focus({ preventScroll: true })
    } finally {
      setBusy(false)
      review(undefined)
    }
  }
  const locale = t('ru-RU', 'en-US')
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' })
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false })
  const now = new Date(),
    yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const today = date.format(now),
    prior = date.format(yesterday)
  const groups = new Map<string, Visit[]>()
  for (const v of list) {
    const day = date.format(v.time)
    if (!groups.has(day)) groups.set(day, [])
    groups.get(day)!.push(v)
  }
  const label = (day: string) =>
    day === today ? t('Сегодня', 'Today') : day === prior ? t('Вчера', 'Yesterday') : day
  return (
    <div
      ref={panel}
      className="vl-visits"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (
          locked ||
          e.nativeEvent.isComposing ||
          (e.target instanceof HTMLInputElement && e.target.type !== 'checkbox')
        )
          return
        if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA' && visible.length) {
          e.preventDefault()
          anchor.current = undefined
          check(visible, true)
        } else if (e.key === 'Delete' && chosen.length && !e.shiftKey && !e.ctrlKey) {
          e.preventDefault()
          review(chosen)
        }
      }}
    >
      <div className="vl-tools vl-visit-tools">
        {host ? (
          <div className="vl-host">
            <ListFilter size={15} />
            <bdi title={host}>{host}</bdi>
            <button
              className={chosen.length ? '' : 'vl-dismiss'}
              disabled={busy}
              aria-label={t('Сбросить фильтр', 'Reset filter')}
              onClick={() => filter(query)}
            >
              <X size={15} />
            </button>
          </div>
        ) : (
          <Filter
            value={query}
            onChange={filter}
            placeholder={t('Поиск в истории', 'Search history')}
            t={t}
          />
        )}
        {confirm ? (
          <Confirm
            text={
              t('Удалить записи из истории? Выбрано — ', 'Delete selected visits? Total — ') + confirm.length
            }
            yes={() => void remove(confirm)}
            cancel={() => review(undefined)}
            busy={busy}
            t={t}
          />
        ) : (
          !loading &&
          !!visible.length && (
            <div className="vl-select-visits">
              <label title={t('Выбрать все показанные записи (Ctrl+A)', 'Select all shown visits (Ctrl+A)')}>
                <input
                  type="checkbox"
                  aria-label={t('Выбрать все показанные', 'Select all shown')}
                  checked={all}
                  disabled={busy}
                  ref={(el) => {
                    if (el) el.indeterminate = !!chosen.length && !all
                  }}
                  onChange={(e) => {
                    anchor.current = undefined
                    check(visible, e.target.checked)
                  }}
                />
                <span aria-live="polite">
                  {chosen.length
                    ? t('Выбрано — ', 'Selected — ') + chosen.length
                    : t('Выбрать все', 'Select all')}
                </span>
              </label>
              {chosen.length ? (
                <>
                  <button
                    type="button"
                    className="vl-remove-visits"
                    disabled={busy}
                    onClick={() => review(chosen)}
                  >
                    <Trash2 size={14} />
                    {t('Удалить', 'Delete')}
                  </button>
                  <button
                    className="vl-dismiss"
                    aria-label={t('Снять выделение', 'Clear selection')}
                    title={t('Снять выделение (Esc)', 'Clear selection (Esc)')}
                    onClick={reset}
                  >
                    <X size={15} />
                  </button>
                </>
              ) : (
                <span className="vl-shortcut">{t('Shift для диапазона', 'Shift for range')}</span>
              )}
            </div>
          )
        )}
        {message && (
          <div className="vl-completed" role="status">
            <Check size={15} />
            {message}
            <button aria-label={t('Скрыть', 'Dismiss')} onClick={() => report('')}>
              <X size={14} />
            </button>
          </div>
        )}
      </div>
      <div className="vl-scroll" ref={listRef} aria-busy={loading}>
        {loading && (
          <span className="vl-busy">
            <LoaderCircle className="vl-spin" size={16} />
            {t('Поиск…', 'Searching…')}
          </span>
        )}
        {!loading && !list.length && (
          <Hint
            icon={Clock3}
            title={q || host ? t('Ничего не найдено', 'No matches') : t('История пуста', 'History is empty')}
          >
            {q || host
              ? t('Попробуйте другое название или адрес.', 'Try a different title or address.')
              : t('Здесь появятся посещённые страницы.', 'Pages you visit will appear here.')}
          </Hint>
        )}
        {!loading &&
          [...groups].map(([day, visits]) => {
            const ids = visits.map((v) => v.id),
              n = ids.filter((id) => selected.has(id)).length
            return (
              <section key={day}>
                <h3>
                  <label className="vl-day">
                    <input
                      type="checkbox"
                      disabled={locked}
                      checked={n === ids.length}
                      aria-label={t('Выбрать записи за ', 'Select visits for ') + day}
                      ref={(el) => {
                        if (el) el.indeterminate = n > 0 && n < ids.length
                      }}
                      onChange={(e) => {
                        anchor.current = undefined
                        check(ids, e.target.checked)
                      }}
                    />
                    {label(day)}
                  </label>
                </h3>
                {visits.map((v) => (
                  <SiteRow
                    title={v.title}
                    key={v.id}
                    url={v.url}
                    go={go}
                    call={call}
                    leading={
                      <label className="vl-visit-check">
                        <input
                          type="checkbox"
                          disabled={locked}
                          checked={selected.has(v.id)}
                          aria-label={
                            t('Выбрать ', 'Select ') + (v.title || v.url) + ' · ' + time.format(v.time)
                          }
                          onChange={(e) => {
                            check(
                              (e.nativeEvent as MouseEvent).shiftKey
                                ? visitRange(list, anchor.current, v.id)
                                : [v.id],
                              e.target.checked,
                            )
                            anchor.current = v.id
                          }}
                        />
                      </label>
                    }
                    second={
                      <>
                        {time.format(v.time)} <span className="vl-dot">·</span> {hostname(v.url)}
                      </>
                    }
                  >
                    <div className="vl-rowtools">
                      {!host && (
                        <Tool
                          title={t('Ещё с этого сайта', 'More from this site')}
                          disabled={locked}
                          icon={ListFilter}
                          onClick={() => filter(query, new URL(v.url).hostname)}
                        />
                      )}
                      <Tool
                        title={t('Удалить из истории', 'Remove from history')}
                        icon={X}
                        disabled={locked}
                        danger
                        onClick={() => review([v.id])}
                      />
                    </div>
                  </SiteRow>
                ))}
              </section>
            )
          })}
        {!loading && list.length === 300 && (
          <div className="vl-caption">
            {t(
              'Показаны последние 300 совпадений. Выделение действует только на этот список.',
              'Showing the latest 300 matches. Selection applies only to this list.',
            )}
          </div>
        )}
      </div>
      <div className="vl-foot">
        <button onClick={() => go('settings/storage')}>
          <Trash2 size={14} />
          {t('Очистить данные…', 'Clear data…')}
        </button>
      </div>
    </div>
  )
}

function sizeLabel(bytes: number, t: T) {
  if (!bytes || bytes < 0) return '0 ' + t('Б', 'B')
  const unit = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
  return (
    (bytes / 1024 ** unit).toLocaleString(t('ru-RU', 'en-US'), { maximumFractionDigits: 1 }) +
    ' ' +
    t('Б КБ МБ ГБ ТБ', 'B KB MB GB TB').split(' ')[unit]
  )
}
function Transfer({ row, call, t }: Pick<Props, 'call' | 't'> & { row: Download }) {
  const action = (action: string) => () => {
    void call('download', { id: row.id, action })
  }
  const target = downloadTarget(row)
  const openLabel =
    target === 'preview'
      ? t('Открыть в Vela', 'Open in Vela')
      : t('Открыть в приложении Windows', 'Open in Windows app')
  const [opening, setOpening] = useState(false)
  const openFile = async () => {
    if (!target || opening) return
    setOpening(true)
    try {
      await call('download', { id: row.id, action: 'open' })
    } finally {
      setOpening(false)
    }
  }
  const live = row.state === 'progressing' || row.state === 'paused'
  const paused = row.state === 'paused'
  const labels: Record<string, string> = {
    completed: t('Готово', 'Complete'),
    cancelled: t('Отменено', 'Cancelled'),
    interrupted: t('Прервано', 'Interrupted'),
    paused: t('Пауза', 'Paused'),
    progressing: t('Загрузка', 'Downloading'),
  }
  return (
    <div className="vl-row vl-transfer">
      <File size={19} strokeWidth={1.6} />
      <div className="vl-info" title={row.path || row.name}>
        {target ? (
          <button
            type="button"
            className="vl-file-name"
            dir="auto"
            title={openLabel + ' — ' + row.name}
            disabled={opening}
            onClick={openFile}
          >
            {row.name}
          </button>
        ) : (
          <span dir="auto">{row.name}</span>
        )}
        <small>
          {labels[row.state]} <span className="vl-dot">·</span> {sizeLabel(row.received, t)}
          {live && row.total > 0 && ' / ' + sizeLabel(row.total, t)}
        </small>
        {live && (
          <progress
            max={row.total || 1}
            value={row.total > 0 ? row.received : undefined}
            aria-label={row.name}
          />
        )}
      </div>
      {live ? (
        <>
          <Tool
            icon={paused ? CirclePlay : CirclePause}
            title={paused ? t('Продолжить', 'Resume') : t('Пауза', 'Pause')}
            onClick={action(paused ? 'resume' : 'pause')}
          />
          <Tool
            icon={CircleX}
            title={t('Отменить загрузку', 'Cancel download')}
            danger
            onClick={action('cancel')}
          />
        </>
      ) : (
        <>
          {target && (
            <Tool
              icon={target === 'preview' ? FileSearch : ExternalLink}
              title={openLabel}
              disabled={opening}
              onClick={openFile}
            />
          )}
          {row.state === 'completed' && (
            <Tool
              icon={FolderOpen}
              title={t('Показать в папке', 'Show in folder')}
              onClick={action('reveal')}
            />
          )}
          <Tool icon={X} title={t('Убрать из списка', 'Remove from list')} onClick={action('remove')} />
        </>
      )}
    </div>
  )
}
function Downloads({ state, t, call, go }: Props) {
  const [query, setQuery] = useState('')
  const matches = state.library.downloads.filter((row) =>
    row.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const active = matches.filter((row) => ['progressing', 'paused'].includes(row.state))
  const rest = matches.filter((row) => !['progressing', 'paused'].includes(row.state))
  return (
    <>
      <div className="vl-tools">
        <Filter value={query} onChange={setQuery} placeholder={t('Найти файл', 'Find a file')} t={t} />
      </div>
      {state.privateMode && (
        <div className="vl-notice">
          {t(
            'После закрытия приватного окна файлы останутся на диске.',
            'Downloaded files remain on disk after the private window closes.',
          )}
        </div>
      )}
      <div className="vl-scroll">
        {!matches.length && (
          <Hint
            icon={DownloadIcon}
            title={
              query ? t('Файл не найден', 'No matching files') : t('Загрузок пока нет', 'No downloads yet')
            }
          >
            {query
              ? t('Проверьте название файла.', 'Check the file name.')
              : t(
                  'Нажмите на имя загруженного файла, чтобы открыть его. Значок папки покажет файл в Проводнике.',
                  'Click a downloaded file’s name to open it. Use the folder icon to show it in File Explorer.',
                )}
          </Hint>
        )}
        {!!active.length && <h3>{t('Текущие', 'In progress')}</h3>}
        {active.map((row) => (
          <Transfer key={row.id} row={row} t={t} call={call} />
        ))}
        {!!rest.length && <h3>{t('Журнал загрузок', 'Download history')}</h3>}
        {rest.map((row) => (
          <Transfer key={row.id} row={row} t={t} call={call} />
        ))}
      </div>
      <div className="vl-foot">
        <button onClick={() => go('settings/downloads')}>
          <Settings2 size={15} />
          {t('Настройки загрузок', 'Download settings')}
        </button>
      </div>
    </>
  )
}

type Note = State['library']['notes'][number]
function Notes({ state, call, t }: Props) {
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<{ id?: number; text: string } | null>(null)
  const [removing, remove] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const formatDate = new Intl.DateTimeFormat(t('ru-RU', 'en-US'), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
  const matches = state.library.notes.filter((n) => n.text.toLowerCase().includes(query.trim().toLowerCase()))
  const start = (note?: Note) => {
    remove(null)
    setDraft({ id: note?.id, text: note?.text || '' })
  }
  const save = async () => {
    if (!draft?.text.trim() || saving) return
    setSaving(true)
    if (await call('note', draft)) {
      setDraft(null)
      setQuery('')
    }
    setSaving(false)
  }
  return (
    <>
      {state.privateMode && (
        <div className="vl-notice">
          {t(
            'Приватные заметки удалятся вместе с сеансом.',
            'Private notes are cleared when this session ends.',
          )}
        </div>
      )}
      {draft ? (
        <div className="vl-editor">
          <textarea
            aria-label={t('Текст заметки', 'Note text')}
            placeholder={t('Запишите мысль…', 'Write a note…')}
            autoFocus
            maxLength={200000}
            value={draft.text}
            disabled={saving}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.ctrlKey && e.key === 'Enter') {
                e.preventDefault()
                void save()
              }
            }}
          />
          <div className="vl-actions">
            <button onClick={() => setDraft(null)} disabled={saving}>
              {t('Отмена', 'Cancel')}
            </button>
            <button
              className="vl-primary"
              title="Ctrl+Enter"
              disabled={saving || !draft.text.trim()}
              onClick={save}
            >
              <Check size={14} />
              {t('Сохранить', 'Save')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="vl-tools">
            <div className="vl-actions">
              <Filter
                value={query}
                onChange={setQuery}
                placeholder={t('Поиск в заметках', 'Search notes')}
                t={t}
              />
              <Tool icon={Plus} title={t('Новая заметка', 'New note')} onClick={() => start()} />
            </div>
          </div>
          <div className="vl-scroll">
            {!matches.length && (
              <Hint
                icon={NotebookPen}
                title={query ? t('Нет совпадений', 'No matches') : t('Заметок пока нет', 'No notes yet')}
              >
                {query
                  ? t('Попробуйте другой запрос.', 'Try another search.')
                  : t(
                      'Сохраните мысль или ссылку, пока читаете страницу.',
                      'Save a thought or a link as you browse.',
                    )}
              </Hint>
            )}
            {matches.map((n) => (
              <div key={n.id}>
                <div className="vl-row vl-note">
                  <button
                    className="vl-main"
                    onClick={() => start(n)}
                    title={t('Изменить заметку', 'Edit note')}
                  >
                    <span className="vl-info">
                      <span dir="auto">{n.text.trim().split('\n')[0]}</span>
                      <small dir="auto">{n.text.trim().split('\n').slice(1).join(' ').trim()}</small>
                      <time>{formatDate.format(n.time)}</time>
                    </span>
                  </button>
                  <div className="vl-rowtools">
                    <Tool
                      icon={Trash2}
                      title={t('Удалить заметку', 'Delete note')}
                      danger
                      onClick={() => remove(n.id)}
                    />
                  </div>
                </div>
                {removing === n.id && (
                  <Confirm
                    text={t('Удалить заметку?', 'Delete this note?')}
                    yes={async () => {
                      await call('removeNote', n.id)
                      remove(null)
                    }}
                    cancel={() => remove(null)}
                    t={t}
                  />
                )}
              </div>
            ))}
          </div>
          <div className="vl-foot">
            <button onClick={() => start()}>
              <Plus size={15} />
              {t('Новая заметка', 'New note')}
            </button>
          </div>
        </>
      )}
    </>
  )
}
function Assistant({ state, go, call, t }: Props) {
  const [question, setQuestion] = useState('')
  const [reply, setReply] = useState<{ question: string; answer: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const current = state.tabs.find((tab) => tab.id === state.active)
  if (state.privateMode)
    return (
      <Hint icon={Sparkles} title={t('Приватное окно', 'Private window')}>
        {t(
          'Помощник доступен только в обычном окне.',
          'The assistant is only available in a regular window.',
        )}
      </Hint>
    )
  const settings = (
    <button onClick={() => go('settings/extra')}>
      <Settings2 size={15} />
      {t('Настроить помощника', 'Configure assistant')}
    </button>
  )
  if (!state.settings.aiEnabled || !state.aiConfigured || !state.settings.endpoint || !state.settings.model)
    return (
      <>
        <div className="vl-scroll">
          <Hint icon={Sparkles} title={t('Подключите свой AI', 'Connect your AI provider')}>
            {t(
              'Укажите адрес API, модель и ключ, чтобы задавать вопросы по странице и получать краткие пересказы.',
              'Enter an API endpoint, model and key to ask questions and summarize pages.',
            )}
          </Hint>
        </div>
        <div className="vl-foot">{settings}</div>
      </>
    )
  if (!current || !/^https?:/.test(current.url) || current.error)
    return (
      <>
        <div className="vl-scroll">
          <Hint icon={Sparkles} title={t('Откройте сайт', 'Open a website')}>
            {t(
              'Для ответа помощнику нужен текст открытой страницы.',
              'The assistant needs text from the current page.',
            )}
          </Hint>
        </div>
        <div className="vl-foot">{settings}</div>
      </>
    )
  const ask = async (query: string) => {
    if (busy || !query.trim()) return
    setBusy(true)
    const answer = await call('ask', { question: query.trim(), url: current.url })
    if (typeof answer === 'string' && answer) {
      setReply({ question: query.trim(), answer })
      setQuestion('')
    }
    setBusy(false)
  }
  const short = t(
    'Кратко перескажи страницу. Выдели главные факты.',
    'Summarize this page and highlight the key facts.',
  )
  const more = t(
    'Какие поисковые запросы помогут подробнее изучить тему страницы?',
    'Suggest search queries to learn more about the topic of this page.',
  )
  return (
    <>
      <div className="vl-source" title={current.url}>
        <SiteIcon url={current.url} size={18} />
        <span className="vl-info">
          <span dir="auto">{current.title}</span>
          <small>{hostname(current.url)}</small>
        </span>
        <Tool
          icon={Settings2}
          title={t('Настройки AI', 'AI settings')}
          onClick={() => go('settings/extra')}
        />
      </div>
      <div className="vl-scroll vl-conversation" aria-live="polite">
        {busy ? (
          <span className="vl-busy">
            <LoaderCircle className="vl-spin" size={16} />
            {t('Ждём ответ…', 'Waiting for a reply…')}
          </span>
        ) : reply ? (
          <>
            <div className="vl-asked">{reply.question}</div>
            <div className="vl-answer" dir="auto">
              {reply.answer}
            </div>
          </>
        ) : (
          <div className="vl-prompts">
            <button onClick={() => ask(short)}>
              {t('Кратко пересказать страницу', 'Summarize this page')}
            </button>
            <button onClick={() => ask(more)}>
              {t('Подобрать поисковые запросы', 'Suggest search queries')}
            </button>
          </div>
        )}
      </div>
      <div className="vl-compose">
        <div className="vl-caption">
          {t(
            'После подтверждения вопрос и текст страницы получит сервис ',
            'After confirmation, your question and page text will be sent to ',
          )}
          {hostname(state.settings.endpoint)}.
        </div>
        <div className="vl-entry">
          <textarea
            aria-label={t('Вопрос по странице', 'Question about this page')}
            placeholder={t('Спросить о странице…', 'Ask about this page…')}
            maxLength={4000}
            value={question}
            disabled={busy}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void ask(question)
              }
            }}
          />
          <Tool
            icon={SendHorizontal}
            title={t('Отправить', 'Send')}
            disabled={busy || !question.trim()}
            onClick={() => ask(question)}
          />
        </div>
      </div>
    </>
  )
}
export function LibraryPanel(props: Props) {
  const { page, go, t, state } = props
  const pages: Record<string, [LucideIcon, string, (props: Props) => ReactNode]> = {
    bookmarks: [BookmarkIcon, t('Закладки', 'Bookmarks'), Bookmarks],
    history: [History, t('История', 'History'), Visits],
    downloads: [DownloadIcon, t('Загрузки', 'Downloads'), Downloads],
    notes: [NotebookPen, t('Заметки', 'Notes'), Notes],
    assistant: [Sparkles, t('AI-помощник', 'AI assistant'), Assistant],
  }
  if (!Object.hasOwn(pages, page)) return null
  const [Icon, title, Body] = pages[page]
  const key =
    page === 'assistant' ? state.active + ':' + state.tabs.find((tab) => tab.id === state.active)?.url : page
  return (
    <aside aria-label={title} className="vela-library">
      <div className="vl-header">
        <Icon size={18} />
        <h2>{title}</h2>
        <Tool icon={X} title={t('Закрыть панель', 'Close panel')} onClick={() => go('')} />
      </div>
      <Body key={key} {...props} />
    </aside>
  )
}
