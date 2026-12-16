import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  session,
  shell,
  type Input,
  type MenuItemConstructorOptions,
  type Session,
} from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { browserProfiles, suggestions } from './native'
import { Store } from './store'
import { Tabs } from './tabs'
import { Protection } from './protection'
import { ImportReview } from './import-review'
import { Extras } from './extras'
import { cacheOfficial, showCachedUpdate, checkOfficial, checkUpdate } from './update'
import { UpdateMonitor } from './update-monitor'
import { isLocalInput, openLocalFile, openDownload } from './local-files'
import { resolveInput } from './address'
import { defaults, engines, type Profile, type State, type SavedWindow, type Settings } from '../shared'

if (!app.isReady()) app.enableSandbox()
app.setName('Vela')
app.setAppUserModelId('studio.vela.browser')
const root = join(app.getPath('userData'), 'Profiles')
const indexPath = join(root, 'profiles.json')
let profiles: Profile[] = [{ id: 'default', name: 'Личный' }],
  last = 'default'
let quitting = false,
  finishing = false
const start = 'vela://app/index.html'
protocol.registerSchemesAsPrivileged([
  { scheme: 'vela', privileges: { standard: true, secure: true, supportFetchAPI: true } },
])
const windows = new Map<number, Shell>()
const spaces = new Map<string, Space>()
const closing = new Set<Promise<void>>()
function saveProfiles() {
  writeFileSync(indexPath + '.tmp', JSON.stringify({ profiles, last }))
  renameSync(indexPath + '.tmp', indexPath)
}
function loadProfiles() {
  mkdirSync(root, { recursive: true })
  if (!existsSync(indexPath)) return saveProfiles()
  const data = JSON.parse(readFileSync(indexPath, 'utf8'))
  if (
    !Array.isArray(data.profiles) ||
    !data.profiles.length ||
    !data.profiles.every((p: Profile) => /^(default|[0-9a-f-]{36})$/.test(p.id) && typeof p.name === 'string')
  )
    throw new Error('Повреждён список профилей Vela.')
  profiles = data.profiles
  last = profiles.find((p) => p.id === data.last)?.id || profiles[0].id
}
function describe(e: unknown) {
  return e instanceof Error ? e.message : 'Не удалось завершить действие.'
}
function setupProtocol() {
  const types: Record<string, string> = {
    html: 'text/html; charset=utf-8',
    css: 'text/css',
    js: 'text/javascript',
    woff2: 'font/woff2',
    jpg: 'image/jpeg',
    svg: 'image/svg+xml',
  }
  protocol.handle('vela', async (request) => {
    const u = new URL(request.url),
      file = u.pathname.slice(1)
    if (
      request.method !== 'GET' ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      u.host !== 'app' ||
      !/^(index\.html|app\.(js|css)|vela\.svg|alpine\.jpg|dusk\.jpg|inter-(latin|cyrillic)\.woff2)$/.test(
        file,
      )
    )
      return new Response(null, { status: 404 })
    try {
      return new Response(new Uint8Array(await readFile(join(__dirname, file))), {
        headers: {
          'Content-Type': types[file.split('.').at(-1)!],
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; worker-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        },
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
  // Web pages live in separate partitions. The shell only consumes bundled assets and IPC.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, respond) => respond({ cancel: true }),
  )
  session.defaultSession.on('will-download', (event) => event.preventDefault())
  session.defaultSession.setDevicePermissionHandler(() => false)
  session.defaultSession.setDisplayMediaRequestHandler((_request, reply) => reply(null))
  session.defaultSession.setPermissionCheckHandler(() => false)
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false))
}
class Space {
  readonly dir: string
  readonly store: Store
  readonly ses: Session
  readonly protection: Protection
  readonly extras: Extras
  readonly updates?: UpdateMonitor
  readonly ready: Promise<void>
  readonly members = new Set<Shell>()
  wallpaper?: string
  timer?: NodeJS.Timeout
  released = false
  constructor(
    readonly key: string,
    readonly profile: Profile,
    readonly priv: boolean,
  ) {
    this.dir = join(root, profile.id)
    this.store = new Store(this.dir, priv)
    if (!priv)
      this.updates = new UpdateMonitor(async (signal) => {
        if (!this.store.settings().autoDownloadUpdates) return checkOfficial(signal)
        return cacheOfficial(join(this.dir, 'updates'), signal, (status) => this.updates?.progress(status))
      }, () => {
        for (const w of this.members) w.refresh()
      })
    if (priv) {
      const parent = spaces.get(profile.id)
      if (parent)
        this.store.set({
          ...parent.store.settings(),
          compatibilitySites: '',
          aiEnabled: false,
          restore: false,
          wallpaper: 'dusk',
          updateUrl: '',
          autoCheckUpdates: false,
          autoDownloadUpdates: false,
          endpoint: '',
          model: '',
        })
    }
    this.ses = session.fromPartition(priv ? 'private-' + randomUUID() : 'persist:vela-' + profile.id)
    this.ses.setUserAgent(this.ses.getUserAgent().replace(/ (?:Vela|Electron|vela)\/[^ ]+/gi, ''))
    this.protection = new Protection(
      this.ses,
      this.store,
      () => this.changed(),
      () => this.downloadsChanged(),
      (wc, phase, row) => {
        const owner = wc && Tabs.ownerOf(wc)
        const target =
          [...this.members].find((w) => w.tabs === owner) ??
          [...this.members].find((w) => w.win.isFocused()) ??
          this.members.values().next().value
        target?.send('downloadEvent', { phase, name: row.name })
      },
    )
    this.extras = new Extras(this.dir, this.ses, priv)
    this.ready = this.extras.init()
    if (!priv && existsSync(join(this.dir, 'background.jpg')))
      this.wallpaper =
        'data:image/jpeg;base64,' + readFileSync(join(this.dir, 'background.jpg')).toString('base64')
  }
  private cached?: State['library']
  get library() {
    return (this.cached ??= this.store.data())
  }
  confirmingImport = false
  importing?: Promise<unknown>
  downloadsChanged() {
    if (!this.cached) return this.changed()
    const downloads = this.store.downloads()
    this.cached.downloads = downloads
    for (const w of this.members) w.send('downloads', downloads)
  }
  changed() {
    this.cached = undefined
    for (const w of this.members) w.refresh()
  }
  persist() {
    clearTimeout(this.timer)
    if (!this.priv && !this.released && this.members.size) {
      const prefs = this.store.settings()
      const data = Array.from(this.members, (w) => w.tabs.snapshot(true)).map((w) => ({
        ...w,
        tabs: w.tabs.map(({ id, url, title, pinned, muted, zoom, internal, section }) => ({
          id,
          internal,
          section,
          url,
          title,
          pinned,
          muted,
          zoom,
        })),
      }))
      this.store.saveSession(prefs.restore && !prefs.clearOnExit ? data : [])
    }
  }
  schedule() {
    if (!this.priv && !quitting) {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.persist(), 450)
    }
  }
  async release() {
    this.released = true
    this.updates?.dispose()
    clearTimeout(this.timer)
    try {
      await this.importing?.catch(() => {})
      if (this.priv || this.store.settings().clearOnExit)
        await this.protection.clear(['history', 'downloads', 'cache', 'cookies', 'permissions'])
    } finally {
      try {
        this.extras.dispose()
        this.protection.dispose()
        if (this.priv || this.store.settings().clearOnExit) this.store.clearDownloads()
      } finally {
        this.store.close()
        if (spaces.get(this.key) === this) spaces.delete(this.key)
      }
    }
  }
}
async function create(profile: Profile, priv = false, saved?: SavedWindow, url?: string) {
  const key = profile.id + (priv ? '_private' : '')
  if (spaces.get(key)?.released) await Promise.allSettled([...closing])
  let s = spaces.get(key)
  if (!s) {
    s = new Space(key, profile, priv)
    spaces.set(key, s)
  }
  await s.ready
  const w = new Shell(s, saved)
  if (url) w.tabs.navigate(url)
  return w
}
class Shell {
  private readonly review = new ImportReview()
  readonly win: BrowserWindow
  readonly tabs: Tabs
  private timer?: NodeJS.Timeout
  private ready = false
  private crash = 0
  constructor(
    readonly space: Space,
    saved?: SavedWindow,
  ) {
    const win = (this.win = new BrowserWindow({
      width: 1392,
      height: 900,
      minWidth: 760,
      minHeight: 510,
      frame: false,
      show: false,
      backgroundColor: '#101113',
      title: space.priv ? 'Vela • Инкогнито' : 'Vela',
      icon: join(__dirname, 'vela.ico'),
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        navigateOnDragDrop: false,
        allowRunningInsecureContent: false,
        webviewTag: false,
        webSecurity: true,
        preload: join(__dirname, 'preload.cjs'),
        spellcheck: false,
        devTools: !app.isPackaged,
      },
    }))
    windows.set(win.webContents.id, this)
    space.members.add(this)
    space.updates?.automatic(app.isPackaged && space.store.settings().autoCheckUpdates)
    const ui = win.webContents
    ui.setWindowOpenHandler(() => ({ action: 'deny' }))
    ui.on('will-navigate', (e) => e.preventDefault())
    ui.on('will-frame-navigate', (e) => e.preventDefault())
    ui.on('will-redirect', (e) => e.preventDefault())
    ui.on('will-attach-webview', (e) => e.preventDefault())
    ui.on('before-input-event', (e, i) => {
      if (this.shortcut(i)) e.preventDefault()
    })
    ui.on('context-menu', (_e, p) => {
      if (p.isEditable)
        Menu.buildFromTemplate([
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ]).popup({ window: win })
    })
    this.tabs = new Tabs(win, space.ses, {
      changed: () => {
        if (!this.tabs.showingSettings('profiles')) this.review.cancel()
        this.refresh()
        space.schedule()
      },
      visit: (u, t) => {
        space.store.visit(u, t)
        space.changed()
      },
      canReopen: () => !space.priv && space.library.closed.length > 0,
      closed: (tab) => {
        space.store.addClosed(tab)
        space.changed()
      },
      key: (i) => this.shortcut(i),
      shellNavigation: (direction) => this.send('action', direction),
      settings: () => space.store.settings(),
      canSleep: (wc) => space.protection.canSleep(wc),
      command: (name, arg) => this.action(name, arg),
    })
    this.tabs.restore(saved)
    const id = ui.id
    win.on('maximize', () => this.refresh())
    win.on('unmaximize', () => this.refresh())
    win.on('enter-full-screen', () => this.refresh())
    win.on('leave-full-screen', () => this.refresh())
    ui.on('render-process-gone', () => {
      this.review.cancel()
      this.ready = false
      this.tabs.layout(null)
      if (!win.isDestroyed() && this.crash++ < 2) void ui.loadURL(start)
      else dialog.showErrorBox('Vela', 'Не удалось восстановить интерфейс. Перезапустите Vela.')
    })
    win.on('close', () => {
      this.review.cancel()
      if (!quitting && space.members.size === 1) space.persist()
      this.ready = false
      clearTimeout(this.timer)
      windows.delete(id)
      space.members.delete(this)
      this.tabs.destroy()
      if (space.members.size) {
        if (!quitting) space.persist()
      } else {
        const task = space.release().catch((e) => dialog.showErrorBox('Vela', describe(e)))
        closing.add(task)
        void task.finally(() => closing.delete(task))
      }
    })
    win.once('ready-to-show', () => win.show())
    void ui.loadURL(start).catch((e) => dialog.showErrorBox('Vela', describe(e)))
  }
  state(): State {
    const s = this.space
    return {
      ...this.tabs.snapshot(),
      library: s.library,
      settings: s.store.settings(),
      privateMode: s.priv,
      profile: s.profile,
      profiles: s.priv ? [s.profile] : profiles,
      windowId: this.win.id,
      maximized: this.win.isMaximized(),
      fullscreen: this.win.isFullScreen(),
      extensions: s.extras.list(),
      aiConfigured: s.extras.aiConfigured(),
      version: app.getVersion(),
      updates: s.updates?.status,
    }
  }
  private lastLibrary?: State['library']
  send(name: string, value?: unknown) {
    if (this.ready && !this.win.isDestroyed()) this.win.webContents.send('vela:event', name, value)
  }
  refresh() {
    if (this.timer || !this.ready) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.ready || this.win.isDestroyed()) return
      const { library, ...state } = this.state()
      // Loading and audio events usually change just the tabs. Avoid resending all notes and bookmarks.
      this.send('state', library === this.lastLibrary ? state : { ...state, library })
      this.lastLibrary = library
    }, 24)
  }
  signal(name: string) {
    if (!this.win.isDestroyed()) {
      this.tabs.exitPageFullscreen()
      this.win.webContents.focus()
      this.send('action', name)
    }
  }
  action(name: string, arg?: any) {
    if (
      [
        'bookmark',
        'bookmarkTabs',
        'reader',
        'capture',
        'focusAddress',
        'palette',
        'tabSearch',
        'settings/storage',
        'findBar',
        'settings/',
        'bookmarks',
        'history',
        'downloads',
        'notes',
        'assistant',
        'settings/extra',
        'settings/updates',
        'settings/profiles',
      ].includes(name)
    )
      return this.signal(name)
    void this.run(name, arg).catch((e) => this.send('error', describe(e)))
  }
  shortcut(i: Input) {
    if (i.type !== 'keyDown' || i.isComposing) return false
    let name = '',
      arg: any
    const code = (i.code || (i.key.length === 1 ? i.key.toUpperCase() : i.key)).replace(/^Key/, '')
    if (i.control && !i.alt) {
      if (i.shift)
        name =
          (
            {
              A: 'tabSearch',
              Delete: 'settings/storage',
              P: 'private',
              N: 'private',
              T: 'reopen',
              B: 'bookmarks',
              D: 'bookmarkTabs',
              S: 'capture',
              R: 'reader',
              L: 'split',
              Tab: 'prev',
              W: 'closeWindow',
            } as Record<string, string>
          )[code] || ''
      else
        name =
          (
            {
              L: 'focusAddress',
              O: 'openFile',
              T: 'new',
              N: 'newWindow',
              W: 'close',
              R: 'reload',
              H: 'history',
              J: 'downloads',
              D: 'bookmark',
              F: 'findBar',
              P: 'print',
              Tab: 'next',
              PageDown: 'next',
              PageUp: 'prev',
              Comma: 'settings/',
              [this.space.store.settings().commandKey]: 'palette',
            } as Record<string, string>
          )[code] || ''
      if (['Equal', 'NumpadAdd', 'Minus', 'NumpadSubtract', 'Digit0', 'Numpad0'].includes(code)) {
        name = 'zoom'
        arg = code.endsWith('0') ? 0 : ['Minus', 'NumpadSubtract'].includes(code) ? -10 : 10
      }
      if (/^Digit[1-9]$/.test(code)) {
        name = 'tabIndex'
        arg = Number(code.at(-1))
      }
    } else if (i.alt && !i.control)
      name =
        (
          {
            D: 'focusAddress',
            ArrowLeft: 'back',
            ArrowRight: 'forward',
            Home: 'home',
            F4: 'closeWindow',
          } as Record<string, string>
        )[code] || ''
    else if (code === 'F6') name = 'focusAddress'
    else if (code === 'F11') name = 'fullscreen'
    else if (code === 'F5') name = 'reload'
    else if (code === 'Escape') {
      this.send('action', 'escape')
      return false
    }
    if (!name) return false
    if (!i.isAutoRepeat || ['zoom', 'next', 'prev'].includes(name)) this.action(name, arg)
    return true
  }
  popup(mode: string) {
    const s = this.space,
      p = s.store.settings(),
      w = this.win,
      t = this.tabs,
      web = !!t.activeWeb(),
      en = p.language === 'en'
    const tr = (ru: string, eng: string) => (en ? eng : ru)
    const sep: MenuItemConstructorOptions = { type: 'separator' }
    const item = (
      ru: string,
      eng: string,
      cmd: string,
      accelerator?: string,
      enabled = true,
    ): MenuItemConstructorOptions => ({
      label: tr(ru, eng),
      accelerator,
      enabled,
      click: () => this.action(cmd),
    })
    const address = t.activeWeb()?.getURL() || ''
    const origin = /^https?:\/\//.test(address) ? new URL(address).origin : ''
    const excepted = !!origin && p.compatibilitySites.split('\n').includes(origin)
    const list: MenuItemConstructorOptions[] =
      mode === 'engine'
        ? Object.keys(engines).map((engine) => ({
            label: engine,
            type: 'radio',
            checked: engine === p.engine,
            click: () => this.action('set', { engine }),
          }))
        : mode === 'security'
          ? [
              {
                label: t.activeWeb()?.getURL().startsWith('https:')
                  ? 'HTTPS • ' + tr('Соединение зашифровано', 'Encrypted connection')
                  : tr('Нет подтверждённого HTTPS', 'No confirmed HTTPS'),
                enabled: false,
              },
              sep,
              {
                label: tr('Режим совместимости для этого сайта', 'Compatibility mode for this site'),
                enabled: !!origin,
                type: 'checkbox',
                checked: excepted,
                click: () => this.action(excepted ? 'removeCompatibility' : 'enableCompatibility', origin),
              },
              sep,
              { label: tr('Для всех сайтов', 'For all sites'), enabled: false },
              ...(['blockAds', 'blockTrackers', 'blockCookies'] as const).map((k, i) => ({
                label: [
                  tr('Блокировать рекламу', 'Block ads'),
                  tr('Блокировать трекеры', 'Block trackers'),
                  tr('Защита от сторонних cookies', 'Block third-party cookies'),
                ][i],
                type: 'checkbox' as const,
                checked: p[k],
                click: () => this.action('set', { [k]: !p[k] }),
              })),
              {
                label: tr('Разрешения сайтов…', 'Site permissions…'),
                click: () => this.signal('settings/security'),
              },
            ]
          : [
              item('Новая вкладка', 'New tab', 'new', 'Ctrl+T'),
              item('Новое окно', 'New window', 'newWindow', 'Ctrl+N'),
              item('Окно инкогнито', 'Private window', 'private', 'Ctrl+Shift+P'),
              item(
                'Вернуть вкладку',
                'Reopen closed tab',
                'reopen',
                'Ctrl+Shift+T',
                !!s.library.closed.length,
              ),
              sep,
              item('Открыть файл…', 'Open file…', 'openFile', 'Ctrl+O'),
              item('Поиск по вкладкам', 'Search tabs', 'tabSearch', 'Ctrl+Shift+A'),
              item('Быстрые команды', 'Commands', 'palette', 'Ctrl+' + p.commandKey),
              item('Закладки', 'Bookmarks', 'bookmarks', 'Ctrl+Shift+B'),
              item(
                'Все вкладки в закладки…',
                'Bookmark all tabs…',
                'bookmarkTabs',
                'Ctrl+Shift+D',
                t.snapshot().tabs.some((tab) => /^https?:/.test(tab.url)),
              ),
              item('История', 'History', 'history', 'Ctrl+H'),
              item('Загрузки', 'Downloads', 'downloads', 'Ctrl+J'),
              item('Заметки', 'Notes', 'notes'),
              sep,
              {
                label:
                  tr('Масштаб', 'Zoom') +
                  '   ' +
                  Math.round((t.activeWeb()?.getZoomFactor() || 1) * 100) +
                  '%',
                enabled: web,
                submenu: [
                  { label: tr('Увеличить', 'Zoom in'), accelerator: 'Ctrl+=', click: () => t.zoom(10) },
                  { label: tr('Уменьшить', 'Zoom out'), accelerator: 'Ctrl+-', click: () => t.zoom(-10) },
                  { label: tr('Сбросить', 'Reset'), accelerator: 'Ctrl+0', click: () => t.zoom(0) },
                ],
              },
              item('Найти на странице', 'Find on page', 'findBar', 'Ctrl+F', web),
              item('Режим чтения', 'Reader', 'reader', 'Ctrl+Shift+R', web),
              item('Перевести страницу…', 'Translate page…', 'translate', undefined, web),
              item('Снимок страницы', 'Screenshot', 'capture', 'Ctrl+Shift+S', web),
              item('Разделение экрана', 'Split view', 'split', 'Ctrl+Shift+L', web),
              item('Печать', 'Print', 'print', 'Ctrl+P', web),
              item('Полный экран', 'Full screen', 'fullscreen', 'F11'),
              sep,
              item('Расширения и AI', 'Extensions and AI', 'settings/extra'),
              ...(s.updates
                ? [
                    s.updates.status.phase === 'available'
                      ? item(
                          'Доступна Vela ' + s.updates.status.version,
                          'Vela ' + s.updates.status.version + ' available',
                          'settings/updates',
                        )
                      : item('Обновления Vela', 'Vela updates', 'settings/updates'),
                  ]
                : []),
              item('Настройки', 'Settings', 'settings/', 'Ctrl+,'),
              item('Выйти из Vela', 'Quit Vela', 'quit'),
            ]
    Menu.buildFromTemplate(list).popup({ window: w })
  }
  async run(name: string, a?: any): Promise<any> {
    if (
      this.space.importing &&
      [
        'set',
        'enableCompatibility',
        'removeCompatibility',
        'permission',
        'reopen',
        'forget',
        'forgetMany',
        'bookmarkTabs',
        'bookmark',
        'removeBookmark',
        'addFolder',
        'removeFolder',
        'import',
        'note',
        'removeNote',
        'folder',
        'resetFolder',
        'pickWallpaper',
        'clear',
        'download',
      ].includes(name)
    ) {
      await this.space.importing.catch(() => {})
      if (this.space.released || this.win.isDestroyed()) return
    }
    const t = this.tabs,
      win = this.win,
      s = this.space,
      db = s.store,
      p = db.settings(),
      web = t.activeWeb(),
      current = () => t.snapshot(),
      lib = () => s.changed()
    const string = (x: any, n = 32768) => {
      if (typeof x !== 'string' || x.length > n) throw new Error('Некорректный параметр.')
      return x
    }
    const page = () => {
      if (!web) throw new Error('Сначала откройте сайт.')
      return web
    }
    const settingsActive = (section: string) =>
      !s.priv &&
      !s.released &&
      !win.isDestroyed() &&
      win.isVisible() &&
      win.isFocused() &&
      t.showingSettings(section)
    if (['update', 'checkOfficial', 'downloadOfficial'].includes(name) && !settingsActive('updates'))
      throw new Error('Откройте раздел «Обновления» в обычном окне.')
    if (['install', 'removeExt', 'key'].includes(name) && !settingsActive('extra'))
      throw new Error('Откройте дополнительные настройки обычного профиля.')
    switch (name) {
      case 'init':
        this.ready = true
        return this.state()
      case 'wallpaper':
        return s.wallpaper
      case 'focusPage':
        if (
          win.isFocused() &&
          web &&
          !web.isDestroyed() &&
          win.contentView.children.some((v) => 'webContents' in v && v.webContents === web && v.getVisible())
        )
          web.focus()
        break
      case 'layout': {
        if (!a) {
          t.layout(null)
          break
        }
        const [w, h] = win.getContentSize()
        const { x, y, width, height } = a
        if (
          [x, y, width, height].every((v) => Number.isSafeInteger(v) && v >= 0) &&
          y >= 75 &&
          x < w &&
          y < h
        )
          t.layout({ x, y, width: Math.min(w - x, width), height: Math.min(h - y, height) })
        break
      }
      case 'minimize':
        win.minimize()
        break
      case 'maximize':
        win.isMaximized() ? win.unmaximize() : win.maximize()
        break
      case 'fullscreen':
        if (!t.exitPageFullscreen()) win.setFullScreen(!win.isFullScreen())
        break
      case 'closeWindow':
        win.close()
        break
      case 'quit':
        app.quit()
        break
      case 'menu':
        this.popup(a)
        break
      case 'tabMenu':
        t.menu(a)
        break
      case 'pin':
        t.pin(a || current().active)
        break
      case 'split':
        t.split(a)
        break
      case 'close':
        t.close(a || current().active)
        break
      case 'select':
        t.select(a)
        break
      case 'duplicate':
        t.duplicate(string(a, 128))
        break
      case 'settingsSearch':
        t.openSettings(string(a, 32), 'search')
        break
      case 'prev':
      case 'next':
      case 'tabIndex': {
        const { tabs, active } = current(),
          i = tabs.findIndex((tab) => tab.id === active)
        const idx =
          name === 'tabIndex'
            ? a === 9
              ? tabs.length - 1
              : a - 1
            : (i + (name === 'next' ? 1 : -1) + tabs.length) % tabs.length
        if (tabs[idx]) t.select(tabs[idx].id)
        break
      }
      case 'transfer': {
        const other = [...windows.values()].find((w) => w.win.id === a.windowId)
        if (other && other.space === s && Number.isSafeInteger(a.index))
          other.tabs.transfer(string(a.id, 64), t, a.index)
        else throw new Error('Перенос доступен между окнами одного профиля и режима.')
        break
      }
      case 'detach': {
        const dest = await create(s.profile, s.priv)
        const placeholder = dest.tabs.snapshot().active
        t.transfer(a, dest.tabs, 0)
        dest.tabs.close(placeholder)
        break
      }
      case 'newWindow':
      case 'private':
        await create(
          s.profile,
          name === 'private' || s.priv,
          undefined,
          a ? resolveInput(string(a), p) : undefined,
        )
        break
      case 'settings':
        t.openSettings(a ? string(a, 32) : undefined)
        break
      case 'reclaim':
        return t.reclaim('manual')
      case 'suggest': {
        if (s.priv || p.suggestions === 'off' || typeof a !== 'string' || !a.trim() || a.length > 256)
          return []
        return suggestions(s.dir, a, p.suggestions === 'popular').catch(() => [])
      }
      case 'openFile':
        return openLocalFile(win, undefined, p.language === 'en')
      case 'search':
      case 'open':
      case 'navigateFromSearch':
      case 'navigate': {
        const value = string(a)
        if (name !== 'search' && isLocalInput(value)) return openLocalFile(win, value, p.language === 'en')
        const internal = /^vela:\/\/settings(?:\/([a-z][a-z0-9-]{0,31}))?\/?$/i.exec(value.trim())
        if (internal && name !== 'search') t.openSettings(internal[1]?.toLowerCase(), 'new')
        else if (name === 'navigateFromSearch') t.navigateFromSearch(resolveInput(value, p))
        else if (name === 'navigate') t.navigate(resolveInput(value, p))
        else t.open(resolveInput(value, p, name === 'search'))
        break
      }
      case 'new':
        t.open()
        this.signal('focusAddress')
        break
      case 'home':
        t.navigate('')
        break
      case 'reopen': {
        const tab = db.takeClosed(a)
        if (tab) {
          if (!tab.url && tab.internal === 'settings') t.openSettings(tab.section, 'new')
          else t.open(tab.url)
          if (tab.pinned && !current().tabs.find((b) => b.id === current().active)?.pinned)
            t.pin(current().active)
          lib()
        }
        break
      }
      case 'reload':
        t.reload()
        break
      case 'stop':
        t.stop()
        break
      case 'back':
        t.back()
        break
      case 'forward':
        t.forward()
        break
      case 'zoom':
        t.zoom(a)
        break
      case 'print':
        page().print()
        break
      case 'find':
        t.find(string(a.text, 2000), a.forward, a.next)
        break
      case 'stopFind':
        t.stopFind()
        break
      case 'history':
        return db.history(string(a, 1024))
      case 'historyForHost':
        return s.priv ? [] : db.historyForHost(string(a, 253))
      case 'forgetMany':
      case 'forget': {
        const ids = name === 'forget' ? [a] : a
        if (
          s.priv ||
          !Array.isArray(ids) ||
          !ids.length ||
          ids.length > 300 ||
          !ids.every((id) => Number.isSafeInteger(id) && id > 0)
        )
          throw new Error(p.language === 'en' ? 'Select visits from history.' : 'Выберите записи в истории.')
        const removed = db.forgetMany(ids)
        lib()
        for (const member of s.members) member.send('historyChanged')
        return name === 'forget' ? true : removed
      }
      case 'bookmarkTabs': {
        const folder = string(a, 240).trim()
        const tabs = current()
          .tabs.filter((tab) => /^https?:\/\//.test(tab.url))
          .map(({ url, title }) => ({ url, title }))
        const count = db.bookmarkTabs(folder, tabs)
        if (count > 0) lib()
        return count
      }
      case 'openFolder': {
        const folder = string(a, 240)
        if (!folder) return 0
        return t.openGroup(s.library.bookmarks.filter((b) => b.folder === folder))
      }
      case 'bookmark':
        db.bookmark({ ...a, url: string(a.url), title: string(a.title, 1024) })
        lib()
        break
      case 'removeBookmark':
        db.removeBookmark(a)
        lib()
        break
      case 'addFolder':
        db.addFolder(string(a, 240))
        lib()
        break
      case 'removeFolder':
        db.removeFolder(string(a, 240))
        lib()
        break
      case 'googleAccount': {
        const login =
          !s.priv &&
          !s.released &&
          win.isFocused() &&
          win.isVisible() &&
          web &&
          !web.isDestroyed() &&
          URL.parse(web.getURL())?.origin === 'https://accounts.google.com'
        if (!login && !settingsActive('profiles'))
          throw new Error('Откройте страницу входа Google или раздел «Профили».')
        // No URL, query parameter or authentication state from the web page leaves Vela.
        await shell.openExternal('https://myaccount.google.com/')
        break
      }
      case 'browserProfiles': {
        if (!settingsActive('profiles')) return []
        const found = await browserProfiles()
        return settingsActive('profiles') ? found : []
      }
      case 'prepareImport': {
        if (!settingsActive('profiles')) throw new Error('Откройте раздел «Профили» для импорта.')
        if (s.importing || s.confirmingImport) throw new Error('Дождитесь завершения импорта.')
        const id = string(a.profile, 64),
          tab = current().active
        const bookmarks = a.bookmarks === true,
          history = a.history === true
        s.confirmingImport = true
        this.review.cancel()
        try {
          const source = (await browserProfiles()).find((item) => item.id === id)
          if (
            !source ||
            !settingsActive('profiles') ||
            current().active !== tab ||
            (!bookmarks && !history) ||
            (bookmarks && !source.bookmarks) ||
            (history && !source.history)
          )
            throw new Error(
              p.language === 'en'
                ? 'Update the profile list and select available data.'
                : 'Обновите список профилей и выберите доступные данные.',
            )
          return this.review.prepare(source, bookmarks, history, s.profile.name, tab)
        } finally {
          s.confirmingImport = false
        }
      }
      case 'cancelImport':
        this.review.cancel(string(a?.ticket, 64))
        break
      case 'importBrowser': {
        if (!settingsActive('profiles')) throw new Error('Откройте раздел «Профили» для импорта.')
        const pending = this.review.take(a?.ticket, current().active)
        const en = p.language === 'en'
        if (!pending) throw new Error(en ? 'Confirm the import again.' : 'Подтвердите импорт заново.')
        if (s.importing || s.confirmingImport)
          throw new Error(en ? 'An import is in progress.' : 'Дождитесь завершения импорта.')
        const job = db.importBrowser(pending.profile, pending.bookmarks, pending.history)
        s.importing = job
        try {
          const result = await job
          if (!s.released && a.cookiePreference === true) {
            try {
              db.set({ blockCookies: pending.blockThirdParty ?? true })
            } catch {
              this.send(
                'error',
                en ? 'Could not save cookie preference.' : 'Не удалось сохранить настройку cookies.',
              )
            }
          }
          if (a.passwordManager === true && !s.released && !win.isDestroyed())
            await shell
              .openExternal('https://passwords.google.com/')
              .catch(() =>
                this.send(
                  'error',
                  en
                    ? 'Could not open Google Password Manager.'
                    : 'Не удалось открыть Google Менеджер паролей.',
                ),
              )
          return result
        } finally {
          s.importing = undefined
          if (!s.released) lib()
        }
      }
      case 'import': {
        if (s.priv) return
        const r = await dialog.showOpenDialog(win, {
          properties: ['openFile'],
          filters: [{ name: 'HTML', extensions: ['html', 'htm'] }],
        })
        if (r.canceled) return
        const n = db.importHtml(r.filePaths[0])
        lib()
        return n
      }
      case 'export': {
        const r = await dialog.showSaveDialog(win, {
          defaultPath: 'Vela.html',
          filters: [{ name: 'HTML', extensions: ['html'] }],
        })
        if (r.canceled || !r.filePath) return false
        if (!/\.html?$/i.test(r.filePath)) throw new Error('Укажите файл HTML.')
        db.exportHtml(r.filePath)
        break
      }
      case 'note':
        db.note(a.id, string(a.text, 200000))
        lib()
        break
      case 'removeNote':
        db.removeNote(a)
        lib()
        break
      case 'download':
        if (a.action === 'open')
          return openDownload(win, db.getDownload(string(a.id, 128)), p.language === 'en')
        if (a.action === 'preview') {
          const file = db.getDownload(string(a.id, 128))
          if (!file?.path || file.state !== 'completed') throw new Error('Файл недоступен.')
          return openLocalFile(win, file.path, p.language === 'en')
        }
        s.protection.download(a.id, a.action)
        break
      case 'permission':
        s.protection.permission(a.origin, a.permission, a.allow)
        break
      case 'enableCompatibility':
      case 'removeCompatibility': {
        const origin = string(a, 2048)
        if (!/^https?:\/\//.test(origin) || new URL(origin).origin !== origin) return
        const activeOrigin = () => {
          const url = t.activeWeb()?.getURL() || ''
          return /^https?:\/\//.test(url) ? new URL(url).origin : ''
        }
        const enable = name === 'enableCompatibility'
        if (enable) {
          if (activeOrigin() !== origin || !win.isFocused()) return
          const en = p.language === 'en'
          const result = await dialog.showMessageBox(win, {
            type: 'question',
            title: 'Vela',
            message: en
              ? 'Use compatibility mode for ' + origin + '?'
              : 'Включить режим совместимости для ' + origin + '?',
            detail: en
              ? 'Vela will allow third-party cookies, trackers and ads on this site. You can undo this in Privacy settings. The page will reload.'
              : 'На этом сайте Vela разрешит сторонние cookies, трекеры и рекламу. Исключение можно удалить в разделе «Приватность». Страница обновится.',
            buttons: en ? ['Cancel', 'Enable'] : ['Отмена', 'Включить'],
            defaultId: 0,
            cancelId: 0,
          })
          if (
            result.response !== 1 ||
            win.isDestroyed() ||
            s.released ||
            activeOrigin() !== origin ||
            web !== t.activeWeb()
          )
            return
        }
        const sites = new Set(db.settings().compatibilitySites.split('\n').filter(Boolean))
        if (enable) sites.add(origin)
        else sites.delete(origin)
        const compatibilitySites = [...sites].join('\n')
        if (compatibilitySites.length > 16000) throw new Error('Список исключений заполнен.')
        db.set({ compatibilitySites })
        for (const w of s.members) w.refresh()
        if (activeOrigin() === origin) t.reload()
        break
      }
      case 'clear':
        if (!s.released && Array.isArray(a)) {
          await s.protection.clear(a)
          if (a.includes('history')) for (const member of s.members) member.send('historyChanged')
        }
        break
      case 'set': {
        const patch: Partial<Settings> = {}
        for (const [k, v] of Object.entries(a)) {
          if (
            !Object.hasOwn(defaults, k) ||
            k === 'downloadDir' ||
            k === 'compatibilitySites' ||
            typeof v !== typeof defaults[k as keyof Settings]
          )
            continue
          if (typeof v === 'string' && v.length > 16000) throw new Error('Слишком длинное значение.')
          if (k === 'commandKey' && v !== 'K' && v !== 'E') continue
          if (k === 'suggestions' && !['popular', 'recent', 'off'].includes(String(v))) continue
          if (k === 'engine' && !Object.hasOwn(engines, v as string)) continue
          if (k === 'accent' && !/^#[a-f\d]{6}$/i.test(String(v))) continue
          if (typeof v === 'number' && (!Number.isSafeInteger(v) || v < 0 || v > 1440)) continue
          Object.assign(patch, { [k]: v })
        }
        db.set(patch)
        if ('autoDownloadUpdates' in patch) {
          s.updates?.automatic(false)
          s.updates?.automatic(app.isPackaged && db.settings().autoCheckUpdates)
        }
        if ('autoCheckUpdates' in patch)
          s.updates?.automatic(app.isPackaged && db.settings().autoCheckUpdates)
        if ('restore' in patch || 'clearOnExit' in patch) s.persist()
        for (const w of s.members) w.refresh()
        break
      }
      case 'resetFolder':
        db.set({ downloadDir: '' })
        lib()
        break
      case 'folder': {
        const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
        if (r.canceled) return
        db.set({ downloadDir: r.filePaths[0] })
        lib()
        break
      }
      case 'pickWallpaper': {
        const r = await dialog.showOpenDialog(win, {
          properties: ['openFile'],
          filters: [{ name: 'Фото', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
        })
        if (r.canceled) return
        const file = r.filePaths[0]
        if (statSync(file).size > 16000000) throw new Error('Выберите изображение меньше 16 МБ.')
        let photo = nativeImage.createFromPath(file)
        if (photo.isEmpty()) throw new Error('Не удалось прочитать изображение.')
        const { width, height } = photo.getSize()
        if (Math.max(width, height) > 3000)
          photo = photo.resize(width >= height ? { width: 3000 } : { height: 3000 })
        const jpg = photo.toJPEG(90)
        if (!s.priv) writeFileSync(join(s.dir, 'background.jpg'), jpg)
        s.wallpaper = 'data:image/jpeg;base64,' + jpg.toString('base64')
        db.set({ wallpaper: 'custom' })
        for (const w of s.members) w.send('wallpaper', s.wallpaper)
        lib()
        break
      }
      case 'profile':
      case 'createProfile': {
        if (s.priv) throw new Error('Откройте обычное окно для управления профилями.')
        if (name === 'createProfile') {
          const title = string(a, 60).trim()
          if (!title || profiles.some((p) => p.name.toLowerCase() === title.toLowerCase()))
            throw new Error('Введите уникальное имя профиля.')
          a = randomUUID()
          profiles.push({ id: a, name: title })
        }
        const profile = profiles.find((p) => p.id === a)
        if (!profile) throw new Error('Профиль не найден.')
        last = profile.id
        saveProfiles()
        for (const w of windows.values()) w.refresh()
        const old = spaces.get(last)?.members.values().next().value
        if (old) {
          old.win.restore()
          old.win.focus()
        } else await restoreProfile(profile)
        break
      }
      case 'install': {
        const result = await s.extras.install(win)
        lib()
        return result
      }
      case 'removeExt':
        await s.extras.remove(a)
        lib()
        break
      case 'capture':
        return s.extras.capture(win, page())
      case 'reader':
        return s.extras.reader(page())
      case 'translate': {
        const u = new URL(page().getURL())
        if (!/^https?:$/.test(u.protocol)) throw new Error('Откройте сайт.')
        const answer = await dialog.showMessageBox(win, {
          type: 'question',
          message: 'Открыть перевод в Google Translate?',
          detail:
            'Сервис получит полный адрес страницы. Перевод доступен для общедоступных сайтов.\n\n' + u.href,
          buttons: ['Отмена', 'Перевести'],
          defaultId: 0,
          cancelId: 0,
        })
        if (answer.response === 1)
          t.open(
            'https://translate.google.com/translate?sl=auto&tl=' +
              encodeURIComponent(p.target) +
              '&u=' +
              encodeURIComponent(u.href),
          )
        break
      }
      case 'key':
        await s.extras.saveKey(a.key, a.endpoint)
        lib()
        break
      case 'ask': {
        if (s.priv || !p.aiEnabled) throw new Error('Включите помощника в настройках обычного профиля.')
        const url = page().getURL()
        if (a.url !== url) throw new Error('Страница изменилась. Повторите запрос.')
        const answer = await dialog.showMessageBox(win, {
          type: 'question',
          message: 'Отправить вопрос и текст страницы помощнику?',
          detail:
            'До 24 000 символов со страницы ' +
            new URL(url).origin +
            ' будут переданы на ' +
            p.endpoint +
            '. Текст может содержать личные данные.',
          buttons: ['Отмена', 'Отправить'],
          defaultId: 0,
          cancelId: 0,
        })
        if (answer.response !== 1) return
        return s.extras.ask(page(), a.question, p.endpoint, p.model, url)
      }
      case 'checkOfficial':
        return s.updates?.check()
      case 'downloadOfficial': {
        const status = s.updates?.status
        if (status?.phase === 'ready' && status.version)
          return showCachedUpdate(join(s.dir, 'updates'), status.version)
        if (status?.phase !== 'available' || !status.version) throw new Error('Проверьте наличие обновлений.')
        return checkUpdate(win, '', status.version)
      }
      case 'update':
        if (!s.priv) return checkUpdate(win, string(a, 2048))
        break
      default:
        throw new Error('Недоступное действие.')
    }
    return true
  }
}
async function restoreProfile(profile: Profile) {
  if (spaces.get(profile.id)?.released) await Promise.allSettled([...closing])
  const previous = spaces.get(profile.id)
  if (previous) {
    await previous.ready
    previous.members.values().next().value?.win.focus()
    return
  }
  const s = new Space(profile.id, profile, false)
  spaces.set(profile.id, s)
  await s.ready
  const saved = s.store.settings().restore && !s.store.settings().clearOnExit ? s.store.session() : []
  if (saved.length) for (const data of saved) new Shell(s, data)
  else new Shell(s)
}
function finish() {
  if (finishing) return
  finishing = true
  void Promise.allSettled([...closing]).then(() => app.quit())
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    const w = Array.from(windows.values())[0]
    if (w) {
      if (w.win.isMinimized()) w.win.restore()
      w.win.focus()
    }
  })
  app.on('before-quit', (event) => {
    if (!quitting) {
      quitting = true
      for (const s of spaces.values()) s.persist()
    }
    if (closing.size && !windows.size) {
      event.preventDefault()
      finish()
    }
  })
  app.on('will-quit', (event) => {
    if (closing.size) {
      event.preventDefault()
      finish()
    }
  })
  app.on('window-all-closed', finish)
  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null)
      setupProtocol()
      loadProfiles()
      ipcMain.handle('vela:request', async (e, name, a) => {
        const shell = windows.get(e.sender.id)
        if (
          !shell ||
          e.senderFrame !== e.sender.mainFrame ||
          e.senderFrame.url !== start ||
          typeof name !== 'string'
        )
          throw new Error('Доступ запрещён.')
        try {
          return await shell.run(name, a)
        } catch (err) {
          if (name === 'importBrowser' || name === 'prepareImport' || name === 'browserProfiles')
            return { error: describe(err) }
          shell.send('error', describe(err))
          return undefined
        }
      })
      await restoreProfile(profiles.find((p) => p.id === last)!)
    })
    .catch((e) => {
      dialog.showErrorBox('Не удалось запустить Vela', describe(e))
      app.quit()
    })
}
