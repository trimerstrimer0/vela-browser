import React, { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Palette,
  Search,
  Home,
  PanelsTopLeft,
  EyeOff,
  ShieldCheck,
  ArrowDownToLine,
  Keyboard,
  Languages,
  Users,
  HardDrive,
  Boxes,
  RefreshCw,
  X,
  Check,
  Plus,
  FolderOpen,
  ImagePlus,
  Trash2,
  UserRound,
  Puzzle,
  ArrowUpRight,
  ChevronRight,
  LoaderCircle,
  type LucideIcon,
} from 'lucide-react'
import { engines, type State, type Settings } from '../shared'
import './settings.css'
import SiteIcon from './SiteIcon'
import { ImportPanel } from './ImportPanel'

type Props = {
  state: State
  section: string
  go: (page: string) => void
  call: (name: string, arg?: any) => Promise<any>
  t: (ru: string, en: string) => string
}
const navigation: [string, LucideIcon, string, string][] = [
  ['appearance', Palette, 'Внешний вид', 'Appearance'],
  ['search', Search, 'Поисковая система', 'Search engine'],
  ['home', Home, 'Стартовая страница', 'Start page'],
  ['tabs', PanelsTopLeft, 'Вкладки', 'Tabs'],
  ['privacy', EyeOff, 'Приватность', 'Privacy'],
  ['security', ShieldCheck, 'Безопасность', 'Security'],
  ['downloads', ArrowDownToLine, 'Загрузки', 'Downloads'],
  ['keys', Keyboard, 'Горячие клавиши', 'Keyboard shortcuts'],
  ['language', Languages, 'Язык', 'Language'],
  ['profiles', Users, 'Профили', 'Profiles'],
  ['storage', HardDrive, 'Хранение данных', 'Data storage'],
  ['extra', Boxes, 'Дополнительно', 'Advanced'],
  ['updates', RefreshCw, 'Обновления', 'Updates'],
]
const topics: Record<string, [string, string]> = {
  appearance: [
    'Тема, цвет, масштаб, панель избранного и анимации',
    'Theme, color, zoom, favorites bar and motion',
  ],
  search: ['Google, Яндекс, подсказки и ярлыки', 'Google, Yandex, suggestions and aliases'],
  home: [
    'Фон, обои, часы, дата, виджеты и избранное',
    'Background, wallpaper, clock, date, widgets and favorites',
  ],
  tabs: [
    'Память RAM, экономия, сон, выгрузка, двойной щелчок и сессия',
    'RAM, memory saver, sleeping tabs, double-click and session',
  ],
  privacy: [
    'Реклама, трекеры, cookies, режим совместимости, исключения и очистка при выходе',
    'Ads, trackers, cookies, compatibility mode, exceptions and clearing data on exit',
  ],
  security: [
    'HTTPS, ключи доступа, Google, Windows Hello, WebAuthn, разрешения, камера, микрофон и уведомления',
    'HTTPS, passkeys, Google, Windows Hello, WebAuthn, permissions, camera, microphone and notifications',
  ],
  downloads: ['Папка, уведомления и сохранение файлов', 'Folder, notifications and saving files'],
  keys: ['Команды и сочетания клавиш', 'Commands and key bindings'],
  language: ['Язык интерфейса и перевод страниц', 'Interface language and translation'],
  profiles: [
    'Аккаунт Google, импорт из Chrome и Яндекса, закладки, история, пароли и настройки cookies',
    'Google account, Chrome and Yandex import, bookmarks, history, passwords and cookie preferences',
  ],
  storage: [
    'Удаление истории, данных сайтов, cookies и кэша',
    'Delete history, site data, cookies and cache',
  ],
  extra: ['Расширения, AI-помощник и API', 'Extensions, AI assistant and API'],
  updates: ['Версия Vela, проверка и загрузка обновлений с GitHub', 'Vela version and GitHub release checks'],
}
const memoryPresets = [
  { ru: 'Экономия', en: 'Saver', sleepMinutes: 5, maxLiveTabs: 3 },
  { ru: 'Баланс', en: 'Balanced', sleepMinutes: 30, maxLiveTabs: 5 },
  { ru: 'Комфорт', en: 'Comfort', sleepMinutes: 60, maxLiveTabs: 8 },
]
const accentColors = [
  ['#7185ff', 'Индиго', 'Indigo'],
  ['#4a98fa', 'Синий', 'Blue'],
  ['#a37af6', 'Фиолетовый', 'Violet'],
  ['#e272a5', 'Розовый', 'Pink'],
  ['#e38b53', 'Мандарин', 'Tangerine'],
  ['#42b5a2', 'Нефрит', 'Jade'],
]
const bindings = [
  ['Новая вкладка', 'New tab', 'Ctrl T'],
  ['Закрыть вкладку', 'Close tab', 'Ctrl W'],
  ['Вернуть закрытую вкладку', 'Reopen closed tab', 'Ctrl Shift T'],
  ['Новое окно', 'New window', 'Ctrl N'],
  ['Окно инкогнито', 'Private window', 'Ctrl Shift P'],
  ['Адресная строка', 'Address bar', 'Ctrl L'],
  ['Открыть адрес в новой вкладке', 'Open address in a new tab', 'Alt Enter'],
  ['Адресная строка', 'Address bar', 'Alt D'],
  ['Адресная строка', 'Address bar', 'F6'],
  ['Открыть файл', 'Open file', 'Ctrl O'],
  ['Поиск по вкладкам', 'Search tabs', 'Ctrl Shift A'],
  ['Управление данными', 'Manage browsing data', 'Ctrl Shift Delete'],
  ['Следующая вкладка', 'Next tab', 'Ctrl Tab'],
  ['Предыдущая вкладка', 'Previous tab', 'Ctrl Shift Tab'],
  ['Поиск на странице', 'Find on page', 'Ctrl F'],
  ['Добавить закладку', 'Add bookmark', 'Ctrl D'],
  ['Сохранить вкладки в папку', 'Bookmark all tabs', 'Ctrl Shift D'],
  ['Выбрать все показанные посещения', 'Select displayed visits', 'Ctrl A'],
  ['Удалить выбранные посещения', 'Delete selected visits', 'Delete'],
  ['Закладки', 'Bookmarks', 'Ctrl Shift B'],
  ['История', 'History', 'Ctrl H'],
  ['Загрузки', 'Downloads', 'Ctrl J'],
  ['Снимок страницы', 'Page capture', 'Ctrl Shift S'],
  ['Режим чтения', 'Reader mode', 'Ctrl Shift R'],
  ['Разделить экран', 'Split screen', 'Ctrl Shift L'],
  ['Полный экран', 'Fullscreen', 'F11'],
  ['Увеличить', 'Zoom in', 'Ctrl +'],
  ['Уменьшить', 'Zoom out', 'Ctrl −'],
  ['Сбросить масштаб', 'Reset zoom', 'Ctrl 0'],
  ['Настройки', 'Settings', 'Ctrl ,'],
]
const permissionLabels: Record<string, [string, string]> = {
  media: ['Камера и микрофон', 'Camera and microphone'],
  notifications: ['Уведомления', 'Notifications'],
  geolocation: ['Геопозиция', 'Location'],
  'geolocation-approximate': ['Приблизительная геопозиция', 'Approximate location'],
  'clipboard-read': ['Чтение буфера обмена', 'Read clipboard'],
  'clipboard-sanitized-write': ['Запись в буфер обмена', 'Write to clipboard'],
  fullscreen: ['Полный экран', 'Fullscreen'],
  pointerLock: ['Захват указателя', 'Pointer lock'],
  'persistent-storage': ['Постоянное хранилище', 'Persistent storage'],
  'screen-wake-lock': ['Управление спящим режимом', 'Screen wake lock'],
  'local-fonts': ['Локальные шрифты', 'Local fonts'],
}
function Row({ title, hint, children }: { title: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="vp-row">
      <div className="vp-copy">
        <div>{title}</div>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  )
}
function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="vp-group">
      {title && <h3>{title}</h3>}
      <div className="vp-box">{children}</div>
    </section>
  )
}
function validApi(input: string) {
  try {
    const url = new URL(input)
    return /^https:\/\//i.test(input) && !url.username && !url.password && !/[\s\\#?]/.test(input)
  } catch {
    return false
  }
}
function checkAliases(input: string) {
  const taken = new Set<string>()
  for (const line of input.split('\n')) {
    if (!line.trim()) continue
    const [key, pattern, rest] = line.trim().split(/\s+/)
    if (!key || !pattern || rest || !pattern.includes('%s') || taken.has(key.toLowerCase())) return false
    try {
      const url = new URL(pattern)
      if (url.protocol !== 'https:' || url.username || url.password || url.host.includes('%s')) return false
    } catch {
      return false
    }
    taken.add(key.toLowerCase())
  }
  return true
}

export function Preferences({ state, section, go, call, t }: Props) {
  const current = navigation.find(([id]) => section === id) ?? navigation[0]
  const pane = useRef<HTMLDivElement>(null)
  const p = state.settings
  const [query, search] = useState('')
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const results = !terms.length
    ? []
    : navigation.filter(([id, , ru, en]) => {
        const words = [ru, en, ...topics[id]].join(' ').toLowerCase()
        return terms.every((term) => words.includes(term))
      })
  const selectSection = (id: string, fromSearch = false) => {
    search('')
    if (fromSearch) void call('settingsSearch', id)
    else go('settings/' + id)
  }
  const [aliases, setAliases] = useState(p.shortcuts)
  const [model, setModel] = useState(p.model)
  const [endpoint, setEndpoint] = useState(p.endpoint)
  const [key, setKey] = useState('')
  const [profile, setProfile] = useState('')
  const [feed, setFeed] = useState(p.updateUrl)
  const [aiMessage, setAIMessage] = useState('')
  const [checked, setChecked] = useState(['history', 'cache'])
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [confirm, setConfirm] = useState<{
    title: string
    details: string
    run: () => Promise<unknown>
  } | null>(null)
  const modal = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    setAliases(p.shortcuts)
  }, [p.shortcuts])
  useEffect(() => {
    setModel(p.model)
    setEndpoint(p.endpoint)
  }, [p.model, p.endpoint])
  useEffect(() => {
    setFeed(p.updateUrl)
  }, [p.updateUrl])
  useEffect(() => {
    pane.current?.scrollTo(0, 0)
    search('')
    setFeedback('')
    setAIMessage('')
    setConfirm(null)
    setKey('')
  }, [section])
  useEffect(() => {
    if (confirm) modal.current?.showModal()
    else modal.current?.close()
  }, [confirm])
  const set = (patch: Partial<Settings>) => call('set', patch)
  const closeText = t('Закрыть настройки', 'Close settings')
  const saveText = t('Сохранить', 'Save')
  const removeText = t('Удалить', 'Remove')
  const doneText = t('Изменения сохранены', 'Changes saved')
  const privateText = t(
    'Откройте обычное окно, чтобы изменить эти параметры.',
    'Open a regular window to change these settings.',
  )
  const flag = (name: keyof Settings, title: string, hint?: string, disabled = false) => (
    <Row key={name} title={title} hint={hint}>
      <button
        type="button"
        role="switch"
        aria-label={title}
        aria-checked={name === 'restore' && p.clearOnExit ? false : !!p[name]}
        disabled={disabled}
        className="vp-switch"
        onClick={() => {
          if (name === 'clearOnExit' && !p.clearOnExit)
            setConfirm({
              title: t('Очищать данные при выходе?', 'Clear data on exit?'),
              details: t(
                'При закрытии последнего окна профиля будут удалены история, сессия, разрешения сайтов, список загрузок, cookies и кэш.',
                'Closing the last profile window will delete history, session, site permissions, download list, cookies and cache.',
              ),
              run: () => set({ clearOnExit: true }),
            })
          else void set({ [name]: !p[name] })
        }}
      >
        <span />
      </button>
    </Row>
  )
  const select = (
    name: keyof Settings,
    title: string,
    options: [string | number, string][],
    hint?: string,
  ) => (
    <Row title={title} hint={hint}>
      <select
        aria-label={title}
        value={String(p[name])}
        onChange={(e) =>
          set({ [name]: typeof p[name] === 'number' ? Number(e.target.value) : e.target.value })
        }
      >
        {options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </Row>
  )
  const clearOptions = [
    ['history', t('История и закрытые вкладки', 'History and recently closed tabs')],
    ['cookies', t('Cookies и хранилища сайтов', 'Cookies and site data')],
    ['cache', t('Кэш изображений и файлов', 'Cached images and files')],
    ['downloads', t('История загрузок', 'Download history')],
    ['permissions', t('Разрешения сайтов и исключения', 'Site permissions and exceptions')],
  ]
  const showResult = (message: string) => (
    <div role="status" className="vp-message">
      {message}
    </div>
  )
  const saveAI = async () => {
    const api = endpoint.trim()
    setAIMessage('')
    if (!validApi(api) || !model.trim()) {
      setAIMessage(t('Проверьте HTTPS-адрес и название модели.', 'Check the HTTPS endpoint and model name.'))
      return
    }
    if ((!state.aiConfigured || api !== p.endpoint) && !key.trim()) {
      setAIMessage(t('Для выбранного адреса нужен API-ключ.', 'Enter an API key for this endpoint.'))
      return
    }
    if (key.trim() && !(await call('key', { key: key.trim(), endpoint: api }))) return
    setKey('')
    if (await set({ endpoint: api, model: model.trim() })) setAIMessage(doneText)
  }
  const saveFeed = async (check: boolean) => {
    setFeedback('')
    const url = feed.trim()
    if ((url || check) && !validApi(url)) {
      setFeedback(
        t('Укажите HTTPS-адрес манифеста без параметров.', 'Enter an HTTPS manifest URL without parameters.'),
      )
      return
    }
    setBusy(true)
    try {
      if (url !== p.updateUrl && !(await set({ updateUrl: url }))) return
      const result = check ? await call('update', url) : doneText
      if (typeof result === 'string') setFeedback(result)
    } finally {
      setBusy(false)
    }
  }
  function content() {
    switch (current[0]) {
      case 'appearance':
        return (
          <>
            <Group title={t('Оформление', 'Theme')}>
              <div className="vp-themes">
                {['dark', 'light'].map((theme) => (
                  <button
                    key={theme}
                    className="vp-theme"
                    aria-pressed={p.theme === theme}
                    onClick={() => set({ theme })}
                  >
                    <span className={'vp-mini vp-' + theme}>
                      <i />
                      <i />
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                    <span>
                      {theme === 'dark' ? t('Тёмная', 'Dark') : t('Светлая', 'Light')}
                      {p.theme === theme && <Check size={15} />}
                    </span>
                  </button>
                ))}
              </div>
              <Row title={t('Акцентный цвет', 'Accent color')}>
                <div className="vp-colors">
                  {accentColors.map(([accent, ru, en]) => (
                    <button
                      key={accent}
                      title={t(ru, en)}
                      aria-label={t(ru, en)}
                      aria-pressed={p.accent === accent}
                      style={{ background: accent }}
                      onClick={() => set({ accent })}
                    >
                      {p.accent === accent && <Check size={13} strokeWidth={3} />}
                    </button>
                  ))}
                </div>
              </Row>
              {select(
                'defaultZoom',
                t('Масштаб новых вкладок', 'Default zoom for new tabs'),
                [75, 80, 90, 100, 110, 125, 150, 175, 200].map((value) => [value, value + '%']),
              )}
            </Group>
            <Group title={t('Интерфейс', 'Interface')}>
              {flag(
                'showBookmarksBar',
                t('Панель избранного', 'Favorites bar'),
                t(
                  'Показывать избранные сайты под адресной строкой.',
                  'Show favorite sites below the address bar.',
                ),
              )}
              {flag(
                'reducedMotion',
                t('Меньше анимаций', 'Reduce motion'),
                t(
                  'Отключить переходы и анимации интерфейса Vela.',
                  'Disable transitions and animations in Vela.',
                ),
              )}
            </Group>
            <Group title={t('Боковая панель', 'Sidebar')}>
              {flag('sidebar', t('Показывать панель', 'Show sidebar'))}
              {flag(
                'railPins',
                t('Закреплённые сайты', 'Pinned sites'),
                t('Выберите сайты при редактировании закладок.', 'Choose sites when editing bookmarks.'),
                !p.sidebar,
              )}
              {flag('railTools', t('Дополнительные инструменты', 'Extra tools'), undefined, !p.sidebar)}
            </Group>
          </>
        )
      case 'search':
        return (
          <>
            <Group>
              {select(
                'engine',
                t('Поиск по умолчанию', 'Default search engine'),
                Object.keys(engines).map((name) => [name, name]),
                t(
                  'Для адресной строки и стартовой страницы.',
                  'Used in the address bar and on the start page.',
                ),
              )}
              {select(
                'suggestions',
                t('Подсказки при вводе', 'Typing suggestions'),
                [
                  ['popular', t('По популярности', 'Most visited')],
                  ['recent', t('По истории', 'Most recent')],
                  ['off', t('Отключены', 'Off')],
                ],
                t(
                  'В адресной строке и на стартовой странице. Используются только история и закладки этого профиля. В инкогнито подсказки отключены.',
                  'Uses only this profile’s history and bookmarks in the address bar and on the start page. Disabled in private windows.',
                ),
              )}
            </Group>
            <Group title={t('Поисковые ярлыки', 'Search shortcuts')}>
              <div className="vp-form">
                <p>
                  {t(
                    'Введите «ya погода» для поиска в Яндексе или «yt музыка» для YouTube. Свой ярлык ya можно задать ниже.',
                    'Use “ya weather” for Yandex or “yt music” for YouTube. You can override ya below.',
                  )}
                </p>
                <label>
                  {t(
                    'Один ярлык и HTTPS-адрес на строку. Место запроса обозначьте %s.',
                    'One shortcut and HTTPS URL per line. Use %s for the search query.',
                  )}
                  <textarea
                    rows={6}
                    value={aliases}
                    maxLength={12000}
                    onChange={(e) => {
                      setAliases(e.target.value)
                      setFeedback('')
                    }}
                    spellCheck={false}
                    placeholder="w https://en.wikipedia.org/w/index.php?search=%s"
                  />
                </label>
                {!checkAliases(aliases) &&
                  showResult(
                    t(
                      'Проверьте адреса, уникальность ярлыков и наличие %s.',
                      'Check the URLs, unique shortcuts and %s placeholders.',
                    ),
                  )}
                <div className="vp-actions">
                  <button
                    className="vp-primary"
                    disabled={p.shortcuts === aliases || !checkAliases(aliases)}
                    onClick={async () => {
                      if (await set({ shortcuts: aliases.trim() })) setFeedback(doneText)
                    }}
                  >
                    {saveText}
                  </button>
                  {feedback && showResult(feedback)}
                </div>
              </div>
            </Group>
          </>
        )
      case 'home':
        return (
          <>
            <Group title={t('Фон новой вкладки', 'New tab background')}>
              <div className="vp-walls">
                {[
                  ['alpine', t('Альпы', 'Alpine')],
                  ['dusk', t('Сумерки', 'Dusk')],
                  ['plain', t('Без фото', 'Solid')],
                  ['custom', t('Своё фото', 'Choose photo')],
                ].map(([wallpaper, label]) => (
                  <button
                    key={wallpaper}
                    aria-pressed={p.wallpaper === wallpaper}
                    onClick={() => (wallpaper === 'custom' ? call('pickWallpaper') : set({ wallpaper }))}
                  >
                    <span>
                      {wallpaper === 'alpine' || wallpaper === 'dusk' ? (
                        <img alt="" src={wallpaper + '.jpg'} />
                      ) : wallpaper === 'custom' ? (
                        <>
                          {state.wallpaper && <img alt="" src={state.wallpaper} />}
                          <ImagePlus size={19} />
                        </>
                      ) : null}
                      {p.wallpaper === wallpaper && (
                        <i>
                          <Check size={12} strokeWidth={3} />
                        </i>
                      )}
                    </span>
                    {label}
                  </button>
                ))}
              </div>
            </Group>
            <Group title={t('Что показывать', 'Visible sections')}>
              {flag('showClock', t('Часы', 'Clock'))}
              {flag('showDate', t('Дата', 'Date'))}
              {flag('showSearch', t('Строка поиска', 'Search box'))}
              {flag('showFavorites', t('Избранное', 'Favorites'))}
              {!state.privateMode &&
                flag(
                  'showYandex',
                  t('Яндекс в избранном', 'Yandex in favorites'),
                  t(
                    'Скрыть плитку можно и правой кнопкой мыши.',
                    'You can also right-click the tile to hide it.',
                  ),
                  !p.showFavorites,
                )}
              {flag(
                'showFrequent',
                t('Часто посещаемые сайты', 'Frequently visited sites'),
                undefined,
                state.privateMode,
              )}
              {flag(
                'showClosed',
                t('Недавно закрытые вкладки', 'Recently closed tabs'),
                undefined,
                state.privateMode,
              )}
            </Group>
          </>
        )
      case 'tabs':
        return (
          <>
            <Group>
              {flag(
                'restore',
                t('Восстанавливать сессию', 'Restore the previous session'),
                p.clearOnExit
                  ? t(
                      'Сначала отключите очистку данных при выходе в разделе «Приватность».',
                      'First turn off clearing data on exit in Privacy.',
                    )
                  : t(
                      'При запуске открыть вкладки предыдущей сессии.',
                      'Reopen your previous tabs on startup.',
                    ),
                state.privateMode || p.clearOnExit,
              )}
              {flag(
                'closeOnDoubleClick',
                t('Закрывать вкладку двойным щелчком', 'Double-click to close a tab'),
                t('Закреплённые вкладки останутся открытыми.', 'Pinned tabs stay open.'),
              )}
            </Group>
            <Group title={t('Экономия памяти', 'Memory saver')}>
              <div className="vp-presets" role="group" aria-label={t('Режим экономии памяти', 'Memory mode')}>
                {memoryPresets.map(({ ru, en, sleepMinutes, maxLiveTabs }) => (
                  <button
                    key={ru}
                    aria-pressed={sleepMinutes === p.sleepMinutes && maxLiveTabs === p.maxLiveTabs}
                    onClick={() => set({ sleepMinutes, maxLiveTabs })}
                  >
                    <strong>{t(ru, en)}</strong>
                    <span>
                      {maxLiveTabs}
                      {t(' в памяти · ', ' kept · ')}
                      {sleepMinutes}
                      {t(' мин', ' min')}
                    </span>
                  </button>
                ))}
              </div>
              {select(
                'sleepMinutes',
                t('Выгружать неактивные вкладки', 'Unload inactive tabs'),
                [0, 1, 5, 15, 30, 60, 120].map((minutes) => [
                  minutes,
                  minutes ? minutes + t(' мин', ' min') : t('Никогда', 'Never'),
                ]),
                t(
                  'Страница загрузится заново, когда вы к ней вернётесь. Несохранённые изменения могут пропасть.',
                  'Pages reload when you return. Unsaved changes can be lost.',
                ),
              )}
              {p.sleepMinutes > 0 &&
                select(
                  'maxLiveTabs',
                  t('Сайтов в памяти на окно', 'Sites in memory per window'),
                  [
                    [0, t('Без лимита', 'Unlimited')],
                    [3, '3'],
                    [5, '5'],
                    [8, '8'],
                    [12, '12'],
                    [20, '20'],
                  ],
                  t(
                    'Сверх лимита фоновые ссылки из меню ждут выбора. Неактивные страницы обычно выгружаются через 5–20 секунд. При массовом открытии старые вкладки могут выгрузиться сразу.',
                    'At the limit, background links from the menu wait until selected. Excess idle tabs can sleep after 5–20 seconds, or immediately when many tabs open at once.',
                  ),
                )}
              <Row
                title={t('В этом окне', 'In this window')}
                hint={
                  t('В памяти — ', 'Loaded — ') +
                  state.tabs.filter((b) => b.url && !b.sleeping && !b.error).length +
                  t(' · Выгружено — ', ' · Unloaded — ') +
                  state.tabs.filter((b) => b.sleeping).length
                }
              >
                <button
                  className="vp-btn vp-reclaim"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      const count = await call('reclaim')
                      if (typeof count === 'number')
                        setFeedback(
                          count
                            ? t('Выгружено вкладок — ', 'Tabs unloaded — ') + count
                            : t('Нет вкладок для выгрузки.', 'No eligible tabs to unload.'),
                        )
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  {busy ? t('Проверяем…', 'Checking…') : t('Освободить память', 'Free up memory')}
                </button>
              </Row>
              <div className="vp-form">
                <p style={{ margin: 0, lineHeight: 1.5, color: 'var(--muted)' }}>
                  {t(
                    'Активные и закреплённые вкладки остаются в памяти. Vela также проверяет воспроизведение медиа, загрузки и заполненные формы.',
                    'Active and pinned tabs stay loaded. Vela also checks media playback, downloads and forms with input.',
                  )}
                </p>
                {feedback && showResult(feedback)}
              </div>
            </Group>
          </>
        )
      case 'privacy':
        return (
          <>
            <Group title={t('Защита от отслеживания', 'Tracking protection')}>
              {flag(
                'blockAds',
                t('Блокировать рекламу', 'Block ads'),
                t(
                  'Блокирует запросы к известным рекламным доменам.',
                  'Blocks requests to known advertising domains.',
                ),
              )}
              {flag(
                'blockTrackers',
                t('Блокировать трекеры', 'Block trackers'),
                t(
                  'Использует встроенный список сервисов аналитики.',
                  'Uses a built-in list of analytics services.',
                ),
              )}
              {flag(
                'blockCookies',
                t('Блокировать сторонние cookies', 'Block third-party cookies'),
                t(
                  'Может повлиять на вход через сторонний аккаунт.',
                  'This can affect sign-in through other services.',
                ),
              )}
            </Group>
            <Group title={t('Режим совместимости', 'Compatibility mode')}>
              <Row
                title={t('Исключения для сайтов', 'Site exceptions')}
                hint={t(
                  'Если сайт работает неправильно, нажмите щит рядом с адресом и включите режим совместимости. Он разрешает рекламу, трекеры и сторонние cookies только для выбранного адреса.',
                  'If a site does not work, use the shield next to its address to allow ads, trackers and third-party cookies for that origin.',
                )}
              />
              {p.compatibilitySites
                .split('\n')
                .filter(Boolean)
                .map((origin) => (
                  <Row key={origin} title={<bdi dir="ltr">{origin}</bdi>}>
                    <button className="vp-btn" onClick={() => call('removeCompatibility', origin)}>
                      {removeText}
                    </button>
                  </Row>
                ))}
            </Group>
            <Group title={t('Локальные данные', 'Local data')}>
              {flag(
                'clearOnExit',
                t('Очищать данные при выходе', 'Clear browsing data on exit'),
                t(
                  'Отключает восстановление вкладок. При следующем запуске может потребоваться вход на сайты.',
                  'Disables session restore. You may have to sign in again after closing Vela.',
                ),
                state.privateMode,
              )}
              <Row title={t('Управление данными', 'Manage data')}>
                <button className="vp-btn" onClick={() => go('settings/storage')}>
                  {t('Открыть', 'Open')}
                  <ChevronRight size={14} />
                </button>
              </Row>
            </Group>
          </>
        )
      case 'security':
        return (
          <>
            <Group>
              {flag(
                'alwaysHttps',
                t('Предпочитать HTTPS', 'Prefer HTTPS'),
                t(
                  'Использовать защищённое соединение при вводе адреса.',
                  'Use a secure connection for typed addresses.',
                ),
              )}
              {flag(
                'allowPasskeys',
                t('Разрешить сайтам использовать ключи доступа', 'Allow sites to use passkeys'),
                t(
                  'По умолчанию Vela блокирует запросы ключей доступа, в том числе через Windows Hello. Если сайт требует ключ для входа, включите эту настройку и обновите страницу.',
                  'Vela blocks passkey requests by default, including Windows Hello prompts. If a site requires a passkey, turn this on and reload the page.',
                ),
              )}
              {select(
                'permissions',
                t('Новые запросы разрешений', 'New permission requests'),
                [
                  ['ask', t('Спрашивать', 'Ask')],
                  ['deny', t('Запрещать', 'Deny')],
                ],
                t(
                  'Для камеры, микрофона, геопозиции и других функций.',
                  'For the camera, microphone, location and other features.',
                ),
              )}
            </Group>
            <Group title={t('Разрешения сайтов', 'Site permissions')}>
              {!state.library.permissions.length && (
                <Row
                  title={t('Сохранённых решений пока нет', 'No saved decisions yet')}
                  hint={t(
                    'После запроса сайта здесь можно изменить ответ или сбросить его.',
                    'Change or reset a decision here after a site asks for permission.',
                  )}
                />
              )}
              {state.library.permissions.map(({ origin, permission, allow }) => (
                <Row
                  key={origin + '|' + permission}
                  title={origin}
                  hint={permissionLabels[permission] ? t(...permissionLabels[permission]) : permission}
                >
                  <select
                    aria-label={origin + ' ' + permission}
                    value={allow ? 'yes' : 'no'}
                    onChange={(e) => {
                      const value = e.target.value
                      const run = () =>
                        call('permission', {
                          origin,
                          permission,
                          allow: value === 'reset' ? null : value === 'yes',
                        })
                      if (value === 'reset')
                        setConfirm({
                          title: t('Сбросить разрешение?', 'Reset permission?'),
                          details: origin,
                          run,
                        })
                      else void run()
                    }}
                  >
                    <option value="yes">{t('Разрешить', 'Allow')}</option>
                    <option value="no">{t('Запретить', 'Deny')}</option>
                    <option value="reset">{t('Сбросить', 'Reset')}</option>
                  </select>
                </Row>
              ))}
            </Group>
          </>
        )
      case 'downloads':
        return (
          <Group>
            <Row
              title={t('Папка для файлов', 'Download location')}
              hint={p.downloadDir || t('Папка «Загрузки» Windows', 'Windows Downloads folder')}
            >
              {p.downloadDir && (
                <button className="vp-btn" onClick={() => call('resetFolder')}>
                  {t('В «Загрузки»', 'Use Downloads')}
                </button>
              )}
              <button className="vp-btn" onClick={() => call('folder')}>
                <FolderOpen size={15} />
                {t('Изменить', 'Change')}
              </button>
            </Row>
            {flag(
              'downloadNotifications',
              t('Уведомления о загрузках', 'Download notifications'),
              t(
                'Показывать в Vela, когда файл скачан или загрузка прервана.',
                'Show a notice in Vela when a download finishes or is interrupted.',
              ),
            )}
            {flag(
              'askDownloadLocation',
              t('Спрашивать, куда сохранить файл', 'Ask where to save files'),
              t(
                'Если выключено, файлы сразу попадают в выбранную папку. Для программ, скриптов и подозрительных имён нужно отдельное подтверждение.',
                'When off, files go straight to this folder. Programs, scripts and suspicious names still require confirmation.',
              ),
            )}
          </Group>
        )
      case 'keys':
        return (
          <>
            <Group>
              {select('commandKey', t('Палитра команд', 'Command palette'), [
                ['K', 'Ctrl + K'],
                ['E', 'Ctrl + E'],
              ])}
            </Group>
            <Group title={t('Сочетания клавиш', 'Shortcuts')}>
              {bindings.map(([ru, en, keys]) => (
                <Row key={keys} title={t(ru, en)}>
                  <div className="vp-kb">
                    {keys.split(' ').map((part) => (
                      <kbd key={part}>{part}</kbd>
                    ))}
                  </div>
                </Row>
              ))}
            </Group>
          </>
        )
      case 'language':
        return (
          <Group>
            {select('language', t('Язык интерфейса', 'Interface language'), [
              ['ru', 'Русский'],
              ['en', 'English'],
            ])}
            {select('target', t('Переводить страницы на', 'Translate pages into'), [
              ['ru', 'Русский'],
              ['en', 'English'],
              ['de', 'Deutsch'],
              ['es', 'Español'],
              ['fr', 'Français'],
              ['it', 'Italiano'],
              ['pt', 'Português'],
              ['zh-CN', '简体中文'],
              ['ja', '日本語'],
              ['ko', '한국어'],
              ['tr', 'Türkçe'],
            ])}
          </Group>
        )
      case 'profiles':
        return state.privateMode ? (
          <Group>
            <Row title={privateText} />
          </Group>
        ) : (
          <>
            <ImportPanel t={t} call={call} profile={state.profile.name} />
            <Group title={t('Вход на сайты', 'Sign in on the web')}>
              <div className="vp-row">
                <div className="vp-actions vp-accounts">
                  <button className="vp-btn" onClick={() => void call('googleAccount')}>
                    <SiteIcon url="https://google.com/" size={17} />
                    {t('Аккаунт Google', 'Google Account')}
                    <ArrowUpRight size={15} />
                  </button>
                  <button className="vp-btn" onClick={() => void call('open', 'https://id.yandex.ru/')}>
                    <SiteIcon url="https://ya.ru/" size={17} />
                    {t('Яндекс ID', 'Yandex ID')}
                    <ArrowUpRight size={15} />
                  </button>
                  <p>
                    {t(
                      'Google откроется в браузере по умолчанию. Этот вход действует только там. Яндекс ID откроется в новой вкладке Vela.',
                      'Google opens in your default browser. Sign-in stays there. Yandex ID opens in a new Vela tab.',
                    )}
                  </p>
                </div>
              </div>
            </Group>
            <Group title={t('Профили на этом компьютере', 'Profiles on this computer')}>
              {state.profiles.map(({ name, id }) => (
                <Row
                  key={id}
                  title={
                    <span className="vp-person">
                      <UserRound size={17} />
                      {name}
                    </span>
                  }
                >
                  {state.profile.id === id ? (
                    <span className="vp-person vp-ok">
                      <Check size={15} />
                      {t('Текущий', 'Current')}
                    </span>
                  ) : (
                    <button className="vp-btn" onClick={() => call('profile', id)}>
                      {t('Открыть', 'Open')}
                      <ArrowUpRight size={15} />
                    </button>
                  )}
                </Row>
              ))}
            </Group>
            <Group title={t('Новый профиль', 'New profile')}>
              <form
                className="vp-form"
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (profile.trim() && (await call('createProfile', profile.trim()))) setProfile('')
                }}
              >
                <p>
                  {t(
                    'У каждого профиля свои вкладки, данные сайтов, история, закладки и настройки.',
                    'Each profile has its own tabs, site data, history, bookmarks and settings.',
                  )}
                </p>
                <div className="vp-actions">
                  <input
                    aria-label={t('Имя профиля', 'Profile name')}
                    value={profile}
                    onChange={(e) => setProfile(e.target.value)}
                    maxLength={40}
                    placeholder={t('Имя профиля', 'Profile name')}
                  />
                  <button className="vp-primary" disabled={!profile.trim()}>
                    <Plus size={15} />
                    {t('Создать', 'Create')}
                  </button>
                </div>
              </form>
            </Group>
          </>
        )
      case 'storage':
        return (
          <Group title={t('Очистка за всё время', 'Clear data for all time')}>
            <div className="vp-form">
              {clearOptions.map(([value, label]) => (
                <label key={value} className="vp-check">
                  <input
                    type="checkbox"
                    checked={checked.includes(value)}
                    onChange={(e) => {
                      setFeedback('')
                      setChecked(e.target.checked ? [...checked, value] : checked.filter((v) => v !== value))
                    }}
                  />
                  {label}
                </label>
              ))}
              <p>
                {t(
                  'Закладки, заметки и файлы на диске сохранятся. При удалении cookies вы выйдете из аккаунтов на сайтах.',
                  'Bookmarks, notes and downloaded files are kept. Clearing cookies signs you out of sites.',
                )}
              </p>
              <div className="vp-actions">
                <button
                  disabled={!checked.length}
                  className="vp-btn vp-danger"
                  onClick={() =>
                    setConfirm({
                      title: t('Очистить данные профиля?', 'Clear profile data?'),
                      details: clearOptions
                        .filter(([v]) => checked.includes(v))
                        .map(([, label]) => label)
                        .join(', '),
                      run: async () => {
                        if (await call('clear', checked)) setFeedback(t('Данные очищены', 'Data cleared'))
                      },
                    })
                  }
                >
                  <Trash2 size={15} />
                  {t('Очистить выбранное', 'Clear selected data')}
                </button>
                {feedback && showResult(feedback)}
              </div>
            </div>
          </Group>
        )
      case 'extra':
        return state.privateMode ? (
          <Group>
            <Row title={privateText} />
          </Group>
        ) : (
          <>
            <Group title={t('Расширения', 'Extensions')}>
              <Row
                title={t('Распакованное расширение', 'Unpacked extension')}
                hint={t(
                  'Выберите папку с manifest.json на диске профиля Vela. После изменения файлов снова нажмите «Добавить» и проверьте права. Поддерживается часть API Chromium.',
                  'Choose a folder containing manifest.json on your Vela profile drive. After a file changes, click Add to review permissions again. A subset of Chromium APIs is supported.',
                )}
              >
                <button className="vp-btn" onClick={() => call('install')}>
                  <Puzzle size={15} />
                  {t('Добавить', 'Add')}
                </button>
              </Row>
              {state.extensions.map((ext) => (
                <Row
                  key={ext.id}
                  title={ext.name}
                  hint={
                    ext.version ||
                    t(
                      'Отключено. Чтобы проверить права заново, выберите папку через «Добавить».',
                      'Disabled. Use Add to select the folder and review its permissions again.',
                    )
                  }
                >
                  <button
                    className="vp-btn"
                    onClick={() =>
                      setConfirm({
                        title: t('Удалить расширение?', 'Remove extension?'),
                        details: ext.name,
                        run: () => call('removeExt', ext.id),
                      })
                    }
                  >
                    {removeText}
                  </button>
                </Row>
              ))}
            </Group>
            <Group title={t('AI-помощник', 'AI assistant')}>
              {flag(
                'aiEnabled',
                t('Показывать помощника', 'Show assistant'),
                t(
                  'По вашему запросу помощник отправляет вопрос и до 24 000 символов текста страницы выбранному провайдеру.',
                  'On request, the assistant sends your question and up to 24,000 characters of page text to your provider.',
                ),
              )}
              {(p.aiEnabled || state.aiConfigured) && (
                <div className="vp-form">
                  <label>
                    {t('Полный адрес API Chat Completions', 'Full Chat Completions API URL')}
                    <input
                      type="url"
                      spellCheck={false}
                      autoComplete="off"
                      value={endpoint}
                      onChange={(e) => {
                        setEndpoint(e.target.value)
                        setAIMessage('')
                      }}
                      maxLength={2048}
                      placeholder="https://api.example.org/v1/chat/completions"
                    />
                  </label>
                  <label>
                    {t('Модель', 'Model')}
                    <input
                      value={model}
                      spellCheck={false}
                      maxLength={200}
                      onChange={(e) => {
                        setModel(e.target.value)
                        setAIMessage('')
                      }}
                      placeholder={t('Идентификатор модели у провайдера', 'Provider model ID')}
                    />
                  </label>
                  <label>
                    {t('API-ключ', 'API key')}
                    <input
                      autoComplete="new-password"
                      spellCheck={false}
                      type="password"
                      value={key}
                      maxLength={4096}
                      onChange={(e) => {
                        setKey(e.target.value)
                        setAIMessage('')
                      }}
                      placeholder={
                        state.aiConfigured
                          ? t('Ключ сохранён в зашифрованном виде', 'Key stored with encryption')
                          : t('Ключ провайдера', 'Provider key')
                      }
                    />
                  </label>
                  <p>
                    {t(
                      'Хранится на этом устройстве с защитой Windows. При смене адреса введите ключ заново. Провайдер может взимать плату за запросы.',
                      'Protected locally by Windows. Enter the key again if the URL changes. Provider charges may apply.',
                    )}
                  </p>
                  {aiMessage && showResult(aiMessage)}
                  <div className="vp-actions">
                    <button
                      className="vp-primary"
                      onClick={saveAI}
                      disabled={!key.trim() && endpoint === p.endpoint && model === p.model}
                    >
                      {saveText}
                    </button>
                    {state.aiConfigured && (
                      <button
                        className="vp-btn"
                        onClick={() =>
                          setConfirm({
                            title: t('Удалить ключ?', 'Remove key?'),
                            details: t(
                              'Помощнику понадобится новый ключ.',
                              'The assistant will need a new key.',
                            ),
                            run: async () => {
                              setKey('')
                              await call('key', { key: '', endpoint: p.endpoint })
                            },
                          })
                        }
                      >
                        {t('Удалить ключ', 'Remove key')}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </Group>
          </>
        )
      case 'updates': {
        const info = state.updates
        if (state.privateMode || !info)
          return (
            <Group>
              <Row title={privateText} />
            </Group>
          )
        const checking = info.phase === 'checking' || info.phase === 'downloading'
        const message = {
          downloading: t('Обновление скачивается в фоне…', 'Downloading the update in the background…'),
          ready: t('Vela ' + info.version + ' скачана и проверена.', 'Vela ' + info.version + ' is downloaded and verified.'),
          idle: t('Проверок в этом сеансе ещё не было.', 'No checks yet in this session.'),
          checking: t('Проверяем выпуски на GitHub…', 'Checking GitHub releases…'),
          current: t('Новых стабильных версий нет.', 'No newer stable version is available.'),
          error: t(
            'Не удалось проверить выпуск. Проверьте сеть и повторите попытку.',
            'Could not verify the release. Check your connection and try again.',
          ),
          unsigned: t(
            'Выпуск ' + info.version + ' неполный или без манифеста. Загрузка недоступна.',
            'Release ' + info.version + ' is incomplete or lacks a manifest. Download unavailable.',
          ),
          available: t(
            'Доступна Vela ' + info.version + '. Подпись манифеста проверена.',
            'Vela ' + info.version + ' is available. Manifest signature verified.',
          ),
        }[info.phase]
        const run = async (action: 'checkOfficial' | 'downloadOfficial') => {
          setFeedback('')
          setBusy(true)
          try {
            const result = await call(action)
            if (typeof result === 'string') setFeedback(result)
          } finally {
            setBusy(false)
          }
        }
        return (
          <>
            <Group title={t('Стабильный канал · GitHub', 'Stable channel · GitHub')}>
              <Row
                title={'Vela ' + state.version}
                hint={
                  <span role="status">
                    {message}
                    {info.checkedAt && (
                      <>
                        <br />
                        {t('Последняя проверка — ', 'Last checked on ')}
                        {new Date(info.checkedAt).toLocaleString(p.language === 'en' ? 'en-US' : 'ru-RU', {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </>
                    )}
                  </span>
                }
              >
                <button className="vp-btn" disabled={busy || checking} onClick={() => run('checkOfficial')}>
                  {checking ? <LoaderCircle className="vp-spin" size={15} /> : <RefreshCw size={15} />}
                  {t('Проверить сейчас', 'Check now')}
                </button>
              </Row>
              {(info.phase === 'available' || info.phase === 'ready') && (
                <Row
                  title={t('Обновление Windows x64', 'Windows x64 update')}
                  hint={t(
                    'После проверки файла закройте Vela и запустите установщик из Проводника.',
                    'After verification, close Vela and run the installer from File Explorer.',
                  )}
                >
                  <button className="vp-primary" disabled={busy} onClick={() => run('downloadOfficial')}>
                    <ArrowDownToLine size={15} />
                    {info.phase === 'ready' ? t('Показать установщик ', 'Show installer ') : t('Скачать ', 'Download ')}
                    {info.version}
                  </button>
                </Row>
              )}
              {flag(
                'autoCheckUpdates',
                t('Проверять автоматически', 'Check automatically'),
                t(
                  'При запуске и каждые 6 часов, пока открыто обычное окно профиля.',
                  'At startup and every 6 hours while this profile has a regular window open.',
                ),
              )}
            </Group>
            {feedback && showResult(feedback)}
            <Group>
              {flag('autoDownloadUpdates',
                t('Скачивать обновления автоматически', 'Download updates automatically'),
                t('Проверенные обновления загружаются в фоне.', 'Verified updates download in the background.'))}
            </Group>
            <details className="vp-update-source">
              <summary>{t('Свой сервер обновлений', 'Custom update server')}</summary>
              <Group>
                <div className="vp-form">
                  <p>
                    {t(
                      'Только для ручной проверки. Нужен прямой HTTPS-адрес подписанного манифеста.',
                      'Manual checks only. Enter the direct HTTPS URL of a signed manifest.',
                    )}
                  </p>
                  <label>
                    {t('Адрес манифеста', 'Manifest URL')}
                    <input
                      type="url"
                      autoComplete="off"
                      value={feed}
                      maxLength={2048}
                      spellCheck={false}
                      onChange={(e) => {
                        setFeed(e.target.value)
                        setFeedback('')
                      }}
                      placeholder="https://example.org/latest.json"
                    />
                  </label>
                  <div className="vp-actions">
                    <button
                      className="vp-btn"
                      disabled={busy || feed.trim() === p.updateUrl}
                      onClick={() => saveFeed(false)}
                    >
                      {saveText}
                    </button>
                    <button
                      className="vp-primary"
                      disabled={busy || !feed.trim()}
                      onClick={() => saveFeed(true)}
                    >
                      {busy && <LoaderCircle className="vp-spin" size={15} />}
                      {busy ? t('Проверка…', 'Checking…') : t('Проверить обновления', 'Check for updates')}
                    </button>
                  </div>
                </div>
              </Group>
            </details>
          </>
        )
      }
    }
  }
  return (
    <div className="vp-settings">
      <nav aria-label={t('Настройки', 'Settings')}>
        <h2>{t('Настройки', 'Settings')}</h2>
        {navigation.map(([id, Icon, ru, en]) => (
          <button
            key={id}
            title={t(ru, en)}
            aria-label={t(ru, en)}
            aria-current={current[0] === id ? 'page' : undefined}
            onClick={() => selectSection(id)}
          >
            <Icon size={16} />
            <span>{t(ru, en)}</span>
          </button>
        ))}
        <small>Vela {state.version}</small>
      </nav>
      <div className="vp-pane" ref={pane}>
        <div className="vp-content">
          <div className="vp-search">
            <Search size={16} />
            <input
              type="search"
              autoComplete="off"
              placeholder={t('Поиск по настройкам', 'Search settings')}
              aria-label={t('Поиск по настройкам', 'Search settings')}
              value={query}
              onChange={(e) => {
                search(e.currentTarget.value)
                pane.current?.scrollTo(0, 0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') search('')
                if (e.key === 'Enter' && results.length) selectSection(results[0][0], true)
              }}
            />
            {!query && <kbd>Ctrl F</kbd>}
          </div>
          {terms.length ? (
            <>
              <h1>{t('Результаты поиска', 'Search results')}</h1>
              <Group>
                {results.map(([id, Icon, ru, en]) => (
                  <button className="vp-result" key={id} onClick={() => selectSection(id, true)}>
                    <Icon size={17} />
                    <span>
                      {t(ru, en)}
                      <small>{t(...topics[id])}</small>
                    </span>
                    <ChevronRight size={15} />
                  </button>
                ))}
                {!results.length && (
                  <Row
                    title={t('Раздел не найден', 'No section found')}
                    hint={t(
                      'Попробуйте другое слово или выберите раздел слева.',
                      'Try another word or choose a section in the sidebar.',
                    )}
                  />
                )}
              </Group>
            </>
          ) : (
            <>
              <h1>{t(current[2], current[3])}</h1>
              {state.privateMode && (
                <p className="vp-private">
                  {t(
                    'Изменения действуют до закрытия окна инкогнито.',
                    'Changes last until the private window closes.',
                  )}
                </p>
              )}
              {content()}
            </>
          )}
        </div>
      </div>
      <button
        className="vp-close"
        title={closeText}
        aria-label={closeText}
        onClick={() => call('close', state.active)}
      >
        <X size={18} />
      </button>
      <dialog ref={modal} onCancel={() => setConfirm(null)} aria-labelledby="vp-confirm-title">
        {confirm && (
          <>
            <h3 id="vp-confirm-title">{confirm.title}</h3>
            <p>{confirm.details}</p>
            <div className="vp-actions">
              <button className="vp-btn" autoFocus onClick={() => setConfirm(null)}>
                {t('Отмена', 'Cancel')}
              </button>
              <button
                className="vp-btn vp-danger"
                onClick={() => {
                  setConfirm(null)
                  void confirm.run()
                }}
              >
                {t('Подтвердить', 'Confirm')}
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  )
}
