import {
  memo,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from 'react'
import { createRoot } from 'react-dom/client'
import {
  PanelLeft,
  ArrowLeft,
  ArrowRight,
  RotateCw,
  Bookmark,
  Star,
  Download,
  Menu,
  Settings,
  History,
  Plus,
  X,
  Minus,
  Square,
  Copy,
  Pin,
  PanelLeftClose,
  Columns2,
  Command as CommandIcon,
  Sparkles,
  UserRound,
  EyeOff,
  LockKeyhole,
  ShieldCheck,
  ShieldAlert,
  ListFilter,
  Search,
  TriangleAlert,
  BookOpen,
  NotebookPen,
  House,
  ChevronUp,
  ChevronDown,
  Volume2,
  VolumeX,
  LoaderCircle,
  Globe2,
  Info,
  Maximize,
  type LucideIcon,
} from 'lucide-react'
import { tabAddress, type State, type Bookmark as Mark } from '../shared'
import { Preferences } from './Settings'
import { DownloadNotice } from './DownloadNotice'
import { DownloadArrival } from './DownloadArrival'
import { LibraryPanel } from './Library'
import SiteIcon from './SiteIcon'
import { Home, call, type Translate } from './Home'
import { Editor, Palette, TabBookmarks, type Draft, type Command } from './Dialogs'
import { useSuggestions } from './Suggestions'
import './app.css'
function Button({
  title,
  icon: Icon,
  active,
  disabled,
  click,
  extra = '',
  children,
}: {
  title: string
  icon?: LucideIcon
  active?: boolean
  disabled?: boolean
  click: () => void
  extra?: string
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      className={'ib ' + extra + (active ? ' on' : '')}
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={click}
    >
      {Icon && <Icon />}
      {children}
    </button>
  )
}
const Tabstrip = memo(
  function Tabstrip({
    s,
    t,
    reset,
    search,
  }: {
    s: State
    t: Translate
    reset: () => void
    search: () => void
  }) {
    const ref = useRef<HTMLDivElement>(null),
      [drop, hint] = useState(-1)
    useEffect(() => {
      ref.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }, [s.active, s.tabs.length])
    const mime = 'application/x-vela-tab'
    function dragIndex(e: DragEvent) {
      const el = (e.target as HTMLElement).closest<HTMLElement>('.tab')
      if (!el) return s.tabs.length
      const box = el.getBoundingClientRect()
      return Number(el.dataset.index) + (e.clientX > box.x + box.width / 2 ? 1 : 0)
    }
    return (
      <header className="titlebar">
        <div className="logo">
          <img src="vela.svg" alt="Vela" draggable={false} />
        </div>
        <div
          className="tabzone"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(mime)) {
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              hint(dragIndex(e))
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) hint(-1)
          }}
          onDrop={(e) => {
            e.preventDefault()
            hint(-1)
            try {
              const { id, windowId } = JSON.parse(e.dataTransfer.getData(mime))
              let index = dragIndex(e)
              const old = s.tabs.findIndex((tab) => tab.id === id)
              if (windowId === s.windowId && old >= 0 && old < index) index--
              void call('transfer', { id, windowId, index })
            } catch {}
          }}
        >
          <div
            className="tabstrip"
            role="tablist"
            aria-label={t('Открытые вкладки', 'Open tabs')}
            ref={ref}
            onWheel={(e) => {
              e.currentTarget.scrollLeft += e.deltaY
            }}
          >
            {s.tabs.map((tab, i) => (
              <div
                className={
                  'tab' +
                  (s.active === tab.id ? ' active' : '') +
                  (tab.pinned ? ' pinned' : '') +
                  (s.split === tab.id ? ' partner' : '') +
                  (drop === i ? ' marker' : '') +
                  (tab.sleeping ? ' asleep' : '')
                }
                key={tab.id}
                data-index={i}
                title={
                  tab.title +
                  (tab.url ? '\n' + tab.url : '') +
                  (tab.sleeping ? t(' · Выгружена', ' · Sleeping') : '')
                }
                role="tab"
                aria-selected={s.active === tab.id}
                tabIndex={s.active === tab.id ? 0 : -1}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(mime, JSON.stringify({ id: tab.id, windowId: s.windowId }))
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragEnd={() => hint(-1)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  call('tabMenu', tab.id)
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) call('close', tab.id)
                }}
                onClick={() => {
                  reset()
                  call('select', tab.id)
                }}
                onDoubleClick={(e) => {
                  if (
                    s.settings.closeOnDoubleClick &&
                    !tab.pinned &&
                    !(e.target as HTMLElement).closest('button')
                  )
                    call('close', tab.id)
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return
                  const next = (
                    { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: s.tabs.length - 1 } as Record<
                      string,
                      number
                    >
                  )[e.key]
                  if (typeof next === 'number') {
                    e.preventDefault()
                    const n = (next + s.tabs.length) % s.tabs.length
                    ref.current?.querySelector<HTMLElement>('[data-index="' + n + '"]')?.focus()
                  } else if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    reset()
                    call('select', tab.id)
                  } else if (e.key === 'Delete' && !tab.pinned) call('close', tab.id)
                }}
              >
                {tab.internal === 'settings' ? (
                  <Settings size={15} />
                ) : tab.loading ? (
                  <LoaderCircle size={15} className="spin" />
                ) : tab.icon ? (
                  <img draggable={false} alt="" src={tab.icon} />
                ) : tab.url ? (
                  <SiteIcon url={tab.url} size={15} />
                ) : (
                  <Globe2 size={15} />
                )}
                {tab.pinned ? (
                  <Pin size={11} />
                ) : (
                  <>
                    <span>{tab.title}</span>
                    {tab.muted ? <VolumeX size={13} /> : tab.audible ? <Volume2 size={13} /> : null}
                    <button
                      type="button"
                      aria-label={t('Закрыть вкладку', 'Close tab')}
                      onClick={(e) => {
                        e.stopPropagation()
                        call('close', tab.id)
                      }}
                    >
                      <X size={14} />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
          <Button
            title={t('Новая вкладка', 'New tab') + ' · Ctrl+T'}
            icon={Plus}
            extra={'new-tab' + (drop === s.tabs.length ? ' marker' : '')}
            click={() => call('new')}
          />
        </div>
        <div className="handle" />
        <Button
          title={t('Поиск по вкладкам', 'Search tabs') + ' · Ctrl+Shift+A'}
          icon={ListFilter}
          click={search}
          extra="search-tabs"
        />
        {s.privateMode && (
          <div className="private-badge">
            <EyeOff size={15} />
            {t('Инкогнито', 'Private')}
          </div>
        )}
        <div className="win-buttons">
          <Button title={t('Свернуть', 'Minimize')} icon={Minus} click={() => call('minimize')} />
          <Button
            title={t('Размер окна', 'Window size')}
            icon={s.fullscreen ? Maximize : s.maximized ? Copy : Square}
            click={() => call(s.fullscreen ? 'fullscreen' : 'maximize')}
          />
          <Button title={t('Закрыть окно', 'Close window')} icon={X} click={() => call('closeWindow')} />
        </div>
      </header>
    )
  },
  (prev, next) => prev.s === next.s,
)
function Browser({ raw }: { raw: State }) {
  const [wallpaper, wall] = useState<string>(),
    [page, setPage] = useState(''),
    [draft, editDraft] = useState<Draft>(),
    [saveTabs, markTabs] = useState(false),
    [palette, showPalette] = useState<false | 'commands' | 'tabs'>(false),
    [info, notify] = useState(''),
    [dismissedLogin, dismissLogin] = useState(''),
    [article, read] = useState<{ text: string; title: string; byline: string }>(),
    [addr, setAddr] = useState(''),
    [find, showFind] = useState(false),
    [term, setTerm] = useState('')
  const s = { ...raw, wallpaper },
    p = s.settings,
    l = s.library,
    tab = s.tabs.find((tab) => tab.id === s.active)!,
    web = !!tab.url && !tab.error,
    regular = /^https?:\/\//.test(tab.url),
    compatible = regular && p.compatibilitySites.split('\n').includes(new URL(tab.url).origin),
    secure = web && tab.url.startsWith('https:') && !tab.loading
  const t: Translate = (ru, en) => (p.language === 'en' ? en : ru)
  const prefs = tab.internal === 'settings',
    displayUrl = tabAddress(tab),
    library = !!page
  const googleLogin =
    !s.privateMode && web && regular && new URL(tab.url).origin === 'https://accounts.google.com'
  const showLogin = googleLogin && dismissedLogin !== tab.id && !article
  useEffect(() => {
    if (!googleLogin) dismissLogin('')
  }, [googleLogin])
  const suggest = useSuggestions(s, t, submitSearch)
  function go(name: string) {
    if (name.startsWith('settings/')) {
      reset()
      setPage('')
      void call('settings', name.slice(9))
    } else setPage(name)
  }
  const frame = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null),
    finder = useRef<HTMLInputElement>(null)
  const fullPage = !!article,
    modal = !!draft || !!palette || saveTabs
  const existing = l.bookmarks.find((b) => b.url === tab.url)
  function edit(b?: Mark, where?: string) {
    notify('')
    const blank = where === 'favorite'
    const m = b || (!blank && existing)
    editDraft(
      m
        ? { ...m, sidebar: m.sidebar || where === 'sidebar' }
        : {
            title: blank || !tab.url ? '' : tab.title,
            url: blank ? '' : tab.url,
            folder: '',
            favorite: blank,
            sidebar: where === 'sidebar',
          },
    )
  }
  function reset() {
    read(undefined)
    suggest.dismiss()
    if (find) {
      showFind(false)
      call('stopFind')
    }
  }
  function submitSearch(url: string, newTab = false) {
    if (!newTab) return navigate(url, true)
    if (!url.trim()) return
    reset()
    input.current?.blur()
    void call('open', url)
  }
  function navigate(url: string, fromSearch = false) {
    if (!url.trim()) return
    reset()
    input.current?.blur()
    void call(fromSearch ? 'navigateFromSearch' : 'navigate', url)
  }
  function toggle(name: string) {
    read(undefined)
    go(page === name ? '' : name)
  }
  const [focusRequest, requestFocus] = useState(0)
  function restorePageFocus() {
    if (web) requestFocus((n) => n + 1)
  }
  function act(name: string) {
    if (document.querySelector('.vp-settings dialog[open]')) return
    if (name === 'escape') {
      if (!modal && page === 'history' && document.activeElement !== input.current) {
        const cancel = document.querySelector<HTMLButtonElement>('.vl-visit-tools .vl-dismiss')
        if (cancel) {
          cancel.click()
          return
        }
      }
      if (
        document.activeElement?.getAttribute('aria-expanded') === 'true' &&
        document.activeElement.getAttribute('role') === 'combobox'
      )
        return
      if (modal || find || article || document.activeElement === input.current || page) restorePageFocus()
      if (modal) {
        showPalette(false)
        editDraft(undefined)
        markTabs(false)
      } else if (find) {
        showFind(false)
        call('stopFind')
      } else if (article) read(undefined)
      else if (document.activeElement === input.current) {
        setAddr(displayUrl)
        input.current?.blur()
      } else go('')
      return
    }
    if (name === 'focusAddress') {
      showPalette(false)
      editDraft(undefined)
      markTabs(false)
      reset()
      const focus = () => {
        input.current?.focus({ preventScroll: true })
        input.current?.select()
      }
      if (modal) requestAnimationFrame(focus)
      else focus()
      return
    }
    if (name === 'tabSearch' || name === 'palette') {
      if (draft || saveTabs) return
      suggest.dismiss()
      showPalette(name === 'tabSearch' ? 'tabs' : 'commands')
      return
    }
    if (modal) return
    if (fullPage && (name === 'back' || name === 'forward')) {
      if (name === 'back') reset()
      return
    }
    if (name === 'bookmarkTabs') {
      suggest.dismiss()
      if (!s.tabs.some((tab) => /^https?:/.test(tab.url))) {
        notify(t('Сначала откройте хотя бы один сайт.', 'Open a site first.'))
        return
      }
      notify('')
      markTabs(true)
      return
    }
    if (name === 'bookmark') {
      if (!prefs && (!tab.url || regular)) edit()
    } else if (name === 'findBar') {
      if (prefs) {
        const search = document.querySelector<HTMLInputElement>('.vp-search input')
        search?.focus()
        search?.select()
      } else if (web) {
        reset()
        showFind(true)
        requestAnimationFrame(() => {
          finder.current?.focus()
          finder.current?.select()
        })
      } else input.current?.focus()
    } else if (name === 'reader') {
      if (article) {
        read(undefined)
        return
      }
      reset()
      call('reader').then((a) => {
        if (a) read(a)
      })
    } else if (name === 'capture')
      call('capture').then((ok) => {
        if (ok) notify(t('Снимок сохранён', 'Screenshot saved'))
      })
    else if (
      name.startsWith('settings/') ||
      ['history', 'downloads', 'notes', 'assistant', 'bookmarks'].includes(name)
    ) {
      if (find) {
        showFind(false)
        call('stopFind')
      }
      toggle(name)
    } else if (name.startsWith('tab/')) {
      reset()
      call('duplicate', name.slice(4))
    } else {
      reset()
      call(name)
    }
  }
  const handler = useRef(act)
  handler.current = act
  const resetRef = useRef(reset)
  resetRef.current = reset
  useEffect(() => {
    void call('wallpaper').then(wall)
    const off = window.vela.listen((key, v) => {
      if (key === 'action') handler.current(v)
      else if (key === 'wallpaper') wall(v)
      else if (key === 'error') notify(v)
    })
    return off
  }, [])
  useEffect(() => {
    if (!info) return
    const timer = setTimeout(() => notify(''), 4400)
    return () => clearTimeout(timer)
  }, [info])
  useLayoutEffect(() => {
    setAddr(displayUrl)
    read(undefined)
    showPalette(false)
    editDraft(undefined)
    markTabs(false)
    showFind(false)
    setTerm('')
    if (input.current === document.activeElement) input.current?.select()
  }, [s.active])
  useEffect(() => {
    if (document.activeElement !== input.current) setAddr(displayUrl)
    read(undefined)
  }, [displayUrl])
  useEffect(() => {
    document.documentElement.lang = p.language
    document.title =
      (displayUrl ? tab.title + ' — ' : '') +
      'Vela' +
      (s.privateMode ? ' · ' + t('Инкогнито', 'Private') : '')
  }, [tab.title, displayUrl, s.privateMode, p.language])
  useLayoutEffect(() => {
    const el = frame.current
    if (!el || modal || fullPage || !web) {
      void call('layout', null)
      return
    }
    const measure = () => {
      const b = el.getBoundingClientRect()
      void call('layout', {
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: Math.round(b.width),
        height: Math.round(b.height),
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [
    web,
    modal,
    fullPage,
    showLogin,
    s.active,
    find,
    page,
    info,
    p.sidebar,
    suggest.height,
    p.showBookmarksBar,
  ])
  // React may defer closing an overlay until after the next animation frame.
  // Send focus only after the native page has been made visible again.
  useLayoutEffect(() => {
    if (
      focusRequest &&
      web &&
      !modal &&
      !fullPage &&
      !find &&
      !document.activeElement?.matches('input:focus, textarea:focus, [contenteditable=true]:focus')
    )
      void call('focusPage')
  }, [focusRequest])
  const commands: Command[] = [
    ['new', t('Новая вкладка', 'New tab'), 'Ctrl T'],
    ['openFile', t('Открыть файл…', 'Open file…'), 'Ctrl O'],
    ['tabSearch', t('Поиск по вкладкам', 'Search tabs'), 'Ctrl Shift A'],
    ['newWindow', t('Новое окно', 'New window'), 'Ctrl N'],
    ['private', t('Окно инкогнито', 'Private window'), 'Ctrl Shift P'],
    ['bookmarks', t('Закладки', 'Bookmarks'), 'Ctrl Shift B'],
    ['history', t('История', 'History'), 'Ctrl H'],
    ['downloads', t('Загрузки', 'Downloads'), 'Ctrl J'],
    ['notes', t('Заметки', 'Notes')],
    ['pin', tab.pinned ? t('Открепить вкладку', 'Unpin tab') : t('Закрепить вкладку', 'Pin tab')],
    ['settings/', t('Настройки', 'Settings'), 'Ctrl ,'],
    ['settings/extra', t('Расширения и AI', 'Extensions and AI')],
    ['fullscreen', t('Полный экран', 'Full screen'), 'F11'],
  ]
  if (s.tabs.some((tab) => /^https?:/.test(tab.url)))
    commands.push(['bookmarkTabs', t('Сохранить вкладки в папку', 'Bookmark all tabs'), 'Ctrl Shift D'])
  if (web && regular)
    commands.unshift(
      ['bookmark', t('Сохранить закладку', 'Bookmark page'), 'Ctrl D'],
      ['reader', t('Режим чтения', 'Reader mode'), 'Ctrl Shift R'],
      ['translate', t('Перевести страницу', 'Translate page')],
      ['capture', t('Снимок страницы', 'Screenshot'), 'Ctrl Shift S'],
      ['split', t('Разделение экрана', 'Split view'), 'Ctrl Shift L'],
      ['findBar', t('Найти на странице', 'Find in page'), 'Ctrl F'],
    )
  if (l.closed.length) commands.push(['reopen', t('Восстановить вкладку', 'Reopen tab'), 'Ctrl Shift T'])
  if (p.aiEnabled) commands.push(['assistant', t('AI-помощник', 'AI assistant')])
  if (!s.privateMode)
    commands.push(
      ['settings/profiles', t('Импорт из другого браузера', 'Import from another browser')],
      ['settings/updates', t('Обновления Vela', 'Vela updates')],
    )
  if (palette === 'tabs') commands.length = 0
  if (palette)
    s.tabs
      .filter((b) => !b.url || /^https?:/.test(b.url))
      .forEach((b) => commands.push(['tab/' + b.id, b.title, t('Открыть копию', 'Open copy'), b]))
  const railItem = (name: string, icon: LucideIcon, tip: string) => (
    <Button title={tip} icon={icon} active={name === page} click={() => act(name)} />
  )
  const home = () => {
    reset()
    go('')
    if (tab.url || prefs) call('home')
    else document.querySelector<HTMLInputElement>('.start-search input')?.focus()
  }
  const connection = secure
    ? t('Соединение HTTPS', 'HTTPS connection')
    : web && !tab.loading
      ? t('Соединение без HTTPS', 'No HTTPS')
      : t('Приватность и защита', 'Privacy and protection')
  return (
    <div
      className={'shell ' + p.theme + (s.privateMode ? ' private' : '') + (p.reducedMotion ? ' still' : '')}
      style={{ '--accent': s.privateMode ? '#aa86ff' : p.accent } as CSSProperties}
    >
      <Tabstrip s={raw} t={t} reset={() => resetRef.current()} search={() => handler.current('tabSearch')} />
      <div className="toolbar">
        <div className="side-button">
          <Button
            icon={PanelLeft}
            title={p.sidebar ? t('Скрыть панель', 'Hide sidebar') : t('Показать панель', 'Show sidebar')}
            click={() => call('set', { sidebar: !p.sidebar })}
          />
        </div>
        <Button
          icon={ArrowLeft}
          title={t('Назад', 'Back')}
          disabled={!tab.back && !fullPage}
          click={() => (fullPage ? reset() : call('back'))}
        />
        <Button
          icon={ArrowRight}
          title={t('Вперёд', 'Forward')}
          disabled={!tab.forward || fullPage}
          click={() => call('forward')}
        />
        <Button
          icon={tab.loading ? X : RotateCw}
          title={tab.loading ? t('Остановить', 'Stop') : t('Обновить', 'Reload')}
          disabled={!tab.url}
          click={() => {
            reset()
            call(tab.loading ? 'stop' : 'reload')
          }}
        />
        <form
          className="omnibox"
          onSubmit={(e) => {
            e.preventDefault()
            submitSearch(addr)
          }}
        >
          <Button
            icon={
              prefs
                ? Settings
                : secure
                  ? LockKeyhole
                  : web && !tab.loading
                    ? TriangleAlert
                    : tab.url
                      ? ShieldCheck
                      : Search
            }
            extra={secure ? 'secure' : web && !tab.loading ? 'unsafe' : ''}
            title={connection}
            click={() => call('menu', 'security')}
          />
          <input
            dir="ltr"
            ref={input}
            value={addr}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('Поиск или адрес сайта', 'Search or enter address')}
            aria-label={t('Адресная строка', 'Address bar')}
            onFocus={(e) => e.target.select()}
            {...suggest.inputProps}
            onChange={(e) => {
              setAddr(e.target.value)
              suggest.change(e.target.value)
            }}
            onBlur={() => {
              suggest.dismiss()
              setAddr(displayUrl)
            }}
          />
          {suggest.list}
          {web && tab.zoom !== 100 && (
            <button
              type="button"
              title={t('Сбросить масштаб', 'Reset zoom')}
              className="zoom"
              onClick={() => call('zoom', 0)}
            >
              {tab.zoom}%
            </button>
          )}
          {web && (
            <Button
              title={t('Режим чтения', 'Reader mode')}
              icon={BookOpen}
              active={!!article}
              click={() => act('reader')}
            />
          )}
          <Button
            title={
              existing ? t('Изменить закладку', 'Edit bookmark') : t('Добавить закладку', 'Add bookmark')
            }
            extra={existing ? 'saved' : ''}
            icon={Star}
            disabled={prefs || (!!tab.url && !regular)}
            click={() => edit()}
          />
        </form>
        <Button
          title={
            compatible
              ? t('Режим совместимости включён', 'Compatibility mode enabled')
              : t('Защита и разрешения', 'Privacy and permissions')
          }
          extra={compatible ? 'protect compatible' : 'protect'}
          icon={compatible ? ShieldAlert : ShieldCheck}
          click={() => call('menu', 'security')}
        />
        {web && (
          <Button
            icon={Columns2}
            active={!!s.split}
            title={t('Разделить экран', 'Split view')}
            click={() => act('split')}
          />
        )}
        <Button
          title={t('Загрузки', 'Downloads') + ' · Ctrl+J'}
          active={page === 'downloads'}
          icon={Download}
          extra={l.downloads.some((d) => d.state === 'progressing') ? 'progress' : ''}
          click={() => act('downloads')}
        >
          <DownloadArrival reduced={p.reducedMotion} />
        </Button>
        {p.downloadNotifications && (
          <DownloadNotice
            t={t}
            open={() => {
              reset()
              setPage('downloads')
            }}
          />
        )}
        <i />
        <Button
          title={s.privateMode ? t('Параметры приватности', 'Privacy settings') : s.profile.name}
          icon={s.privateMode ? EyeOff : UserRound}
          extra="avatar"
          click={() => act(s.privateMode ? 'settings/privacy' : 'settings/profiles')}
        />
        <Button
          title={
            s.updates?.phase === 'available'
              ? t('Меню Vela · Доступна версия ', 'Vela menu · Update available ') + s.updates.version
              : t('Меню Vela', 'Vela menu')
          }
          extra={s.updates?.phase === 'available' ? 'has-update' : ''}
          icon={Menu}
          click={() => call('menu')}
        />
      </div>
      {/* Native site views sit above the React shell. Reserve the menu's height while typing. */}
      {web && !fullPage && suggest.height > 0 && (
        <div aria-hidden style={{ height: suggest.height, flex: 'none', background: 'var(--bar)' }} />
      )}
      {p.showBookmarksBar && (
        <nav
          className="favorite-bar"
          aria-label={t('Панель избранного', 'Favorites bar')}
          onWheel={(e) => {
            e.currentTarget.scrollLeft += e.deltaY
          }}
        >
          <button onClick={() => act('bookmarks')} title={t('Все закладки', 'All bookmarks')}>
            <Bookmark size={14} />
            {t('Закладки', 'Bookmarks')}
          </button>
          {l.bookmarks
            .filter((b) => b.favorite)
            .map((b) => (
              <button
                key={b.id}
                title={b.title + ' · ' + b.url}
                onClick={(e) => (e.ctrlKey ? call('open', b.url) : navigate(b.url))}
                onAuxClick={(e) => {
                  if (e.button === 1) call('open', b.url)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  edit(b)
                }}
              >
                <SiteIcon size={14} url={b.url} />
                <span>{b.title}</span>
              </button>
            ))}
        </nav>
      )}
      {info && !draft && !saveTabs && (
        <div className="feedback" role="status">
          <Info size={16} aria-hidden />
          <span>{info}</span>
          <Button title={t('Закрыть', 'Close')} icon={X} click={() => notify('')} />
        </div>
      )}
      <div className="workspace">
        {p.sidebar && (
          <nav className="rail">
            <div className="rail-scroll">
              <Button
                title={t('Стартовая страница', 'Start page')}
                icon={House}
                active={!tab.url && !prefs && !page}
                click={home}
              />
              {railItem('bookmarks', Bookmark, t('Закладки', 'Bookmarks'))}
              {railItem('history', History, t('История', 'History'))}
              {railItem('downloads', Download, t('Загрузки', 'Downloads'))}
              {p.railPins && (
                <>
                  <hr />
                  {l.bookmarks
                    .filter((b) => b.sidebar)
                    .map((b) => (
                      <button
                        key={b.id}
                        className="ib pin-link"
                        title={b.title}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          edit(b)
                        }}
                        onClick={() => {
                          reset()
                          call('open', b.url)
                        }}
                      >
                        <SiteIcon url={b.url} size={20} />
                      </button>
                    ))}
                  <Button
                    title={t('Закрепить сайт', 'Pin a site')}
                    icon={Plus}
                    click={() => edit(undefined, 'sidebar')}
                  />
                </>
              )}
              {p.railTools && (
                <>
                  <hr />
                  {railItem('notes', NotebookPen, t('Заметки', 'Notes'))}
                  {!s.privateMode && railItem('assistant', Sparkles, t('AI-помощник', 'AI assistant'))}
                </>
              )}
            </div>
            <div className="rail-bottom">
              <Button
                title={t('Быстрые команды', 'Commands') + ' · Ctrl+' + p.commandKey}
                icon={CommandIcon}
                click={() => act('palette')}
              />
              <Button
                title={t('Настройки', 'Settings')}
                icon={Settings}
                active={prefs}
                click={() => go('settings/')}
              />
            </div>
          </nav>
        )}
        {prefs ? (
          <div className="settings-slot">
            <Preferences
              key={tab.id}
              state={s}
              section={tab.section || 'appearance'}
              t={t}
              go={go}
              call={call}
            />
          </div>
        ) : (
          <main className="content">
            {showLogin && (
              <div className="google-login" role="note">
                <SiteIcon url="https://google.com/" size={16} />
                <span>
                  {t(
                    'Если Google отклонит вход, откройте аккаунт отдельно. Вход останется в другом браузере.',
                    'If Google blocks sign-in, open your account separately. You’ll stay signed in only in that browser.',
                  )}
                </span>
                <button onClick={() => void call('googleAccount')}>
                  {t('Открыть в браузере по умолчанию', 'Open in default browser')}
                </button>
                <Button
                  title={t('Скрыть подсказку', 'Dismiss tip')}
                  icon={X}
                  click={() => dismissLogin(tab.id)}
                />
              </div>
            )}
            {find && web && (
              <form
                className="find"
                onSubmit={(e) => {
                  e.preventDefault()
                  call('find', { text: term, forward: true, next: true })
                }}
              >
                <Search size={15} />
                <input
                  ref={finder}
                  value={term}
                  placeholder={t('Найти на странице', 'Find in page')}
                  onChange={(e) => {
                    setTerm(e.target.value)
                    call('find', { text: e.target.value, forward: true, next: false })
                  }}
                />
                <Button
                  icon={ChevronUp}
                  title={t('Предыдущее', 'Previous')}
                  click={() => call('find', { text: term, forward: false, next: true })}
                />
                <Button
                  icon={ChevronDown}
                  title={t('Следующее', 'Next')}
                  click={() => call('find', { text: term, forward: true, next: true })}
                />
                <Button icon={X} title={t('Закрыть', 'Close')} click={() => act('escape')} />
              </form>
            )}
            {article ? (
              <div className="reader">
                <article>
                  <button className="neutral" onClick={() => read(undefined)}>
                    <ArrowLeft size={16} />
                    {t('К странице', 'Back to page')}
                  </button>
                  <h1>{article.title}</h1>
                  <aside>{article.byline}</aside>
                  <p>{article.text}</p>
                </article>
              </div>
            ) : !tab.url ? (
              <Home
                key={tab.id}
                state={s}
                t={t}
                edit={edit}
                go={go}
                navigate={navigate}
                submitSearch={submitSearch}
              />
            ) : tab.error ? (
              <div className="page-error">
                <TriangleAlert size={32} />
                <h2>{t('Не удалось открыть сайт', 'Unable to open site')}</h2>
                <p>{tab.url}</p>
                <code>{tab.error}</code>
                <div>
                  <button className="primary" onClick={() => call('reload')}>
                    {t('Повторить', 'Try again')}
                  </button>
                  <button className="neutral" onClick={home}>
                    {t('На стартовую', 'Start page')}
                  </button>
                </div>
              </div>
            ) : (
              <div ref={frame} className="site-frame" />
            )}
          </main>
        )}
        {library && (
          <aside className="library-slot">
            <LibraryPanel state={s} page={page} go={go} call={call} t={t} edit={edit} />
          </aside>
        )}
      </div>
      {saveTabs && (
        <TabBookmarks
          state={s}
          t={t}
          error={info}
          close={(count) => {
            markTabs(false)
            notify(
              count === undefined
                ? ''
                : count === 0
                  ? t('Все адреса уже в закладках.', 'All sites are already bookmarked.')
                  : t('Добавлено закладок — ', 'Bookmarks added — ') + count,
            )
            restorePageFocus()
          }}
        />
      )}
      {draft && (
        <Editor
          draft={draft}
          state={s}
          t={t}
          error={info}
          close={() => {
            notify('')
            editDraft(undefined)
            restorePageFocus()
          }}
        />
      )}
      {palette && (
        <Palette
          key={palette}
          tabsOnly={palette === 'tabs'}
          t={t}
          commands={commands}
          close={() => {
            showPalette(false)
            restorePageFocus()
          }}
          run={(name) => {
            showPalette(false)
            if (name.startsWith('settings/')) {
              reset()
              setPage('')
              void call('open', 'vela://' + name)
              return
            }
            requestAnimationFrame(() => handler.current(name))
          }}
        />
      )}
    </div>
  )
}
const root = createRoot(document.getElementById('root')!)
function App() {
  const [state, update] = useState<State>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    const off = window.vela.listen((key, value) => {
      if (key === 'state') update((prev) => (prev ? { ...prev, ...value } : prev))
      if (key === 'downloads')
        update((prev) => (prev ? { ...prev, library: { ...prev.library, downloads: value } } : prev))
    })
    void call('init')
      .then((value) => (value ? update(value) : fail(true)))
      .catch(() => fail(true))
    return off
  }, [])
  if (failed) return <p>Не удалось загрузить профиль. Перезапустите Vela.</p>
  return state && <Browser raw={state} />
}
root.render(<App />)
