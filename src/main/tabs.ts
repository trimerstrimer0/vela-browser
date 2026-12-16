import { BrowserWindow, Menu, WebContentsView, clipboard, dialog } from 'electron'
import type {
  ContextMenuParams,
  Input,
  MenuItemConstructorOptions,
  NavigationEntry,
  Rectangle,
  Session,
  WebContents,
} from 'electron'
import { randomUUID } from 'node:crypto'
import type { Tab, Settings, SavedWindow } from '../shared'
import { sleepPlan } from './native'

type Hooks = {
  changed: () => void
  visit: (url: string, title: string) => void
  closed: (tab: Tab) => void
  canReopen?: () => boolean
  key: (input: Input) => boolean
  shellNavigation?: (direction: 'back' | 'forward') => void
  settings: () => Settings
  canSleep?: (wc: WebContents) => boolean
  command: (name: string, arg?: any) => void
}

function allowed(value: string): boolean {
  if (typeof value !== 'string' || value.length > 65536) return false
  try {
    const u = new URL(value)
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password
  } catch {
    return false
  }
}

function pagePreferences(ses: Session, zoom?: number): Electron.WebPreferences {
  return {
    session: ses,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    backgroundThrottling: true,
    plugins: true,
    safeDialogs: true,
    spellcheck: true,
    zoomFactor: (zoom || 100) / 100,
  }
}

// Blob URLs are transient capabilities. Only accept a blob from the current
// site's own origin and never expose it as a restorable session or history item.
function sameSiteBlob(value: string, source: string) {
  if (!value.startsWith('blob:') || value.length > 65536) return false
  const origin = URL.parse(source)?.origin
  return !!origin && origin !== 'null' && URL.parse(value)?.origin === origin && /^https?:/.test(origin)
}

const clean = (value: string) =>
  value
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .slice(0, 256)
    .toWellFormed()
const clampZoom = (percent: number) => Math.max(25, Math.min(500, Math.round(percent) || 100))
const separator: MenuItemConstructorOptions = { type: 'separator' }
const settingsSections = new Set([
  'appearance',
  'search',
  'home',
  'tabs',
  'privacy',
  'security',
  'downloads',
  'keys',
  'language',
  'profiles',
  'storage',
  'extra',
  'updates',
])
const sectionId = (value?: string) => {
  const id = typeof value === 'string' ? value.replace(/^settings\//, '') : ''
  return settingsSections.has(id) ? id : undefined
}

// The only value returned from the isolated world is a boolean. No field contents,
// form values or page scripts are exposed to the shell. Unknown frames veto sleep.
const sleepWorld = 726
const installGuard = `(() => {
  if (Object.hasOwn(globalThis, '__velaIdle')) return
  let edited = false
  const mark = () => { edited = true }
  const seen = new WeakSet()
  const watch = doc => {
    if (!doc || seen.has(doc)) return
    seen.add(doc)
    for (const event of ['input', 'change', 'beforeinput']) doc.addEventListener(event, mark, true)
    doc.addEventListener('load', e => {
      if (e.target instanceof HTMLIFrameElement) watch(e.target.contentDocument)
    }, true)
    for (const frame of doc.querySelectorAll('iframe,frame')) watch(frame.contentDocument)
  }
  watch(document)
  const idle = doc => {
    if (!doc || !seen.has(doc) || doc.pictureInPictureElement || doc.fullscreenElement) return false
    if (doc.activeElement?.isContentEditable || doc.activeElement?.matches('input,textarea,select')) return false
    for (const media of doc.querySelectorAll('audio,video')) {
      if (!media.paused && !media.ended) return false
    }
    for (const frame of doc.querySelectorAll('iframe,frame')) {
      if (!idle(frame.contentDocument)) return false
    }
    return true
  }
  Object.defineProperty(globalThis, '__velaIdle', {value: () => !edited && idle(document)})
})()`

// A tab can change owners without replacing its live WebContents. Event handlers
// read the current owner at dispatch time, including pending download and popup actions.
class Page {
  readonly data: Tab
  view?: WebContentsView
  lastActive = Date.now()
  edited = false
  playing = false
  private history?: { entries: NavigationEntry[]; index: number }
  private pendingVisit?: string
  private iconRequest?: AbortController
  private lastIcon = ''
  private request = 0
  private committed = false
  private openerOrigin = ''
  private blankPopup = false
  // A newly opened, uncommitted tab might deliver an attachment instead of a document.
  initial = false
  returnAfterDownload?: string
  settingsReturnId?: string
  private deferredIcon?: string
  // These entries exist only in the shell. Chromium only sees web URLs.
  private previousShell?: 'home' | 'settings'
  private previousSection?: string
  private documentVersion = 0
  private checking?: Promise<boolean>
  private trail?: { url: string; title: string }

  constructor(
    public owner: Tabs,
    url: string,
    saved?: Partial<Tab>,
  ) {
    const internal = url === '' && saved?.internal === 'settings' ? 'settings' : undefined
    this.data = {
      id: saved?.id || randomUUID(),
      url,
      internal,
      section: internal ? sectionId(saved?.section) || 'appearance' : undefined,
      pinned: !!saved?.pinned,
      muted: !!saved?.muted,
      title: url ? clean(saved?.title || '') || new URL(url).hostname : owner.shellTitle(internal),
      zoom: clampZoom(saved?.zoom || owner.hooks.settings().defaultZoom),
      sleeping: !!url && !!saved,
    }
  }

  get wc() {
    const c = this.view?.webContents
    return c && !c.isDestroyed() ? c : undefined
  }

  private updateNavigation() {
    const h = this.wc?.navigationHistory
    this.data.back = !!this.data.url && (!!h?.canGoBack() || !!this.previousShell)
    this.data.forward = !!this.trail || !!h?.canGoForward()
  }

  showShell(internal?: Tab['internal']) {
    if (!this.data.url && this.data.internal === internal) return
    this.trail = allowed(this.data.url) ? { url: this.data.url, title: this.data.title } : undefined
    this.previousShell = undefined
    this.history = undefined
    this.release()
    Object.assign(this.data, {
      internal,
      section: internal ? this.previousSection || 'appearance' : undefined,
      title: this.owner.shellTitle(internal),
      url: '',
      icon: undefined,
      error: undefined,
      loading: false,
      sleeping: false,
    })
    this.updateNavigation()
    this.owner.pageChanged(this)
  }

  back() {
    const history = this.wc?.navigationHistory
    if (history?.canGoBack()) history.goBack()
    else if (this.previousShell === 'settings') this.showShell('settings')
    else if (this.previousShell === 'home') this.showShell()
  }

  forward() {
    if (this.trail) this.load(this.trail.url)
    else if (this.wc?.navigationHistory.canGoForward()) this.wc.navigationHistory.goForward()
  }

  load(url: string, resume = false) {
    if (!allowed(url)) return
    if (!resume) this.initial = false
    if (!this.data.url) {
      this.previousShell = this.data.internal || 'home'
      this.previousSection = this.data.section
    }
    this.data.internal = undefined
    this.data.section = undefined
    this.trail = undefined
    const previous = this.history
    this.history = undefined
    if (this.wc?.isCrashed()) this.release()
    if (!this.wc) this.create()
    const wc = this.wc!
    const seq = ++this.request
    if (!this.committed || this.data.error) {
      this.data.url = url
      if (!resume) this.data.title = new URL(url).hostname
    }
    Object.assign(this.data, { loading: true, sleeping: false, error: undefined })
    this.updateNavigation()
    const task = resume && previous ? wc.navigationHistory.restore(previous) : wc.loadURL(url)
    void task.catch((e: { errno?: number; code?: string }) => {
      if (
        this.wc !== wc ||
        seq !== this.request ||
        !this.data.loading ||
        e.errno === -3 ||
        e.code === 'ERR_ABORTED' ||
        this.data.error
      )
        return
      this.fail(url, e.code || 'ERR_FAILED')
    })
  }

  canRestore() {
    // Deferred links and unopened folder bookmarks are restorable until their first request starts.
    return (!this.initial || !!this.data.sleeping) && (!this.data.url || allowed(this.data.url))
  }

  // A will-download event may be delivered immediately before or after
  // did-stop-loading. Defer disposal until all session listeners have run.
  downloadStarted() {
    const wc = this.wc
    if (!wc || (!this.initial && !this.blankPopup)) return
    const version = this.documentVersion
    const current = () => this.wc === wc && version === this.documentVersion
    setImmediate(() => {
      if (!current()) return
      if (this.initial && !this.committed) return this.owner.dismissAttachment(this)
      // Sites sometimes open a blank window synchronously and set its location
      // after preparing a file. A populated document.write preview must stay open.
      const candidate = () =>
        current() &&
        this.blankPopup &&
        !this.data.error &&
        !this.data.pinned &&
        !this.edited &&
        !this.playing &&
        !this.data.audible &&
        wc.getURL() === 'about:blank' &&
        !wc.isLoadingMainFrame() &&
        !wc.navigationHistory.canGoBack()
      if (!candidate()) return
      void wc
        .executeJavaScriptInIsolatedWorld(sleepWorld, [
          {
            code: `(() => document.URL === 'about:blank' && document.documentElement?.childNodes.length === 2 &&
          document.head?.childNodes.length === 0 && document.body?.childNodes.length === 0 &&
          !document.documentElement.hasAttributes() && !document.body.hasAttributes())()`,
          },
        ])
        .then((empty) => {
          if (empty === true && candidate()) this.owner.dismissAttachment(this)
        })
        .catch(() => {
          /* Keep the page whenever the inspection is inconclusive. */
        })
    })
  }

  wake() {
    if (this.data.url && !this.wc && !this.data.error) this.load(this.data.url, true)
  }

  async idleDocument(wc: WebContents) {
    if (this.checking) return false
    const version = this.documentVersion
    let timeout: NodeJS.Timeout | undefined
    const check = wc
      .executeJavaScriptInIsolatedWorld(sleepWorld, [{ code: 'globalThis.__velaIdle?.() === true' }])
      .then(
        (result) => result === true,
        () => false,
      )
    this.checking = check
    void check.then(() => {
      if (this.checking === check) this.checking = undefined
    })
    try {
      const idle = await Promise.race([
        check,
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), 1000)
        }),
      ])
      return idle && this.documentVersion === version && this.wc === wc
    } finally {
      clearTimeout(timeout)
    }
  }

  sleep(wc: WebContents) {
    const entries = wc.navigationHistory.getAllEntries()
    const index = wc.navigationHistory.getActiveIndex()
    // Keep Chromium navigation state (which may contain form values) only in memory.
    if (index < 0 || !entries[index] || !entries.every((e) => allowed(e.url))) return false
    this.history = { entries, index }
    this.data.sleeping = true
    this.data.icon = undefined
    this.release()
    this.owner.pageChanged(this)
    return true
  }

  private flushVisit() {
    const url = this.pendingVisit
    this.pendingVisit = undefined
    if (url) this.owner.hooks.visit(url, this.data.title)
  }

  release() {
    const v = this.view
    if (!v) return
    this.flushVisit()
    this.iconRequest?.abort()
    this.checking = undefined
    this.lastIcon = ''
    this.deferredIcon = undefined
    this.blankPopup = false
    this.committed = this.playing = this.edited = false
    this.data.audible = false
    this.view = undefined
    this.owner.detachView(v)
    if (!v.webContents.isDestroyed()) v.webContents.close()
  }

  private fail(url: string, message: string) {
    this.initial = false
    this.pendingVisit = undefined
    if (allowed(url)) this.data.url = url
    this.data.loading = false
    this.data.error = clean(message)
    this.data.title = new URL(this.data.url).hostname
    this.data.icon = undefined
    this.updateNavigation()
    this.owner.pageChanged(this)
  }

  updateIcon() {
    if (this.deferredIcon) {
      const url = this.deferredIcon
      this.deferredIcon = undefined
      void this.favicon(url)
    }
  }

  private async favicon(url: string) {
    if (
      !allowed(url) ||
      !this.data.url ||
      this.lastIcon === url ||
      new URL(url).origin !== new URL(this.data.url).origin
    )
      return
    if (!this.view?.getVisible()) {
      this.deferredIcon = url
      return
    }
    this.lastIcon = url
    this.iconRequest?.abort()
    const controller = (this.iconRequest = new AbortController())
    const deadline = setTimeout(() => controller.abort(), 5000)
    try {
      // The trusted shell never loads a site-controlled resource over the network.
      const result = await this.owner.ses.fetch(url, {
        signal: controller.signal,
        credentials: 'omit',
        redirect: 'error',
      })
      const mime = result.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || ''
      if (
        !result.ok ||
        !result.body ||
        !/^image\/(?:png|x-icon|vnd\.microsoft\.icon|jpeg|webp|gif)$/.test(mime)
      )
        return
      const reader = result.body.getReader()
      const chunks: Uint8Array[] = []
      let size = 0
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.length
        if (size > 32768) return
        chunks.push(value)
      }
      if (size && !controller.signal.aborted && this.wc && this.lastIcon === url) {
        this.data.icon = 'data:' + mime + ';base64,' + Buffer.concat(chunks).toString('base64')
        this.owner.hooks.changed()
      }
    } catch {
      /* Missing icons leave the local globe in place. */
    } finally {
      clearTimeout(deadline)
      controller.abort()
    }
  }

  adopt(guest: WebContents, openerOrigin: string) {
    this.openerOrigin = openerOrigin
    this.blankPopup = this.data.url === 'about:blank'
    this.initial = true
    this.data.loading = true
    this.create(guest)
  }

  private create(guest?: WebContents) {
    const view = (this.view = new WebContentsView(
      guest
        ? { webContents: guest }
        : {
            webPreferences: pagePreferences(this.owner.ses, this.data.zoom),
          },
    ))
    view.setVisible(false)
    this.owner.win.contentView.addChildView(view)
    const wc = view.webContents
    pagesByContent.set(wc, this)
    const tab = this.data
    wc.setAudioMuted(!!tab.muted)
    const current = () => this.view === view && !wc.isDestroyed()
    const source = () => (wc.getURL() && wc.getURL() !== 'about:blank' ? wc.getURL() : this.openerOrigin)
    const valid = (url: string) =>
      allowed(url) || sameSiteBlob(url, source()) || (!!guest && url === 'about:blank')
    wc.on('will-attach-webview', (e) => e.preventDefault())
    wc.on('content-bounds-updated', (e) => e.preventDefault())
    wc.on('will-navigate', (e) => {
      if (!valid(e.url)) e.preventDefault()
    })
    wc.on('will-frame-navigate', (e) => {
      if (valid(e.url)) return
      if (!e.isMainFrame && /^(about:(blank|srcdoc)|blob:|data:|chrome-extension:)/i.test(e.url)) return
      e.preventDefault()
    })
    wc.on('will-redirect', (e) => {
      if (!allowed(e.url)) e.preventDefault()
    })
    wc.setWindowOpenHandler(({ url, disposition }) => {
      const origin = URL.parse(source())?.origin || ''
      if (
        !current() ||
        !allowed(origin) ||
        !(allowed(url) || url === 'about:blank' || sameSiteBlob(url, origin))
      )
        return { action: 'deny' }
      // Adopt Chromium's own child, preserving POST bodies, referrers, opener
      // messaging and the original storage partition. Never use page-provided
      // window options to construct privileged UI.
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: { show: false, webPreferences: pagePreferences(this.owner.ses) },
        createWindow: (options) => {
          const child = (options as Electron.WebContentsViewConstructorOptions).webContents!
          if (!current() || child.session !== this.owner.ses) {
            setImmediate(() => {
              if (!child.isDestroyed()) child.close()
            })
          } else this.owner.popup(this, child, url, origin, disposition !== 'background-tab')
          return child
        },
      }
    })
    wc.on('will-prevent-unload', (e) => {
      if (!current()) return
      const en = this.owner.english()
      const leave = dialog.showMessageBoxSync(this.owner.win, {
        type: 'question',
        title: 'Vela',
        message: en ? 'Leave this page?' : 'Покинуть страницу?',
        detail: en ? 'Unsaved changes may be lost.' : 'Несохранённые изменения могут быть потеряны.',
        buttons: en ? ['Stay', 'Leave'] : ['Остаться', 'Выйти'],
        defaultId: 0,
        cancelId: 0,
      })
      if (leave === 1) e.preventDefault()
    })
    wc.on('did-start-navigation', (e) => {
      if (!current() || !e.isMainFrame || e.isSameDocument) return
      this.documentVersion++
      this.flushVisit()
      tab.loading = true
      tab.error = undefined
      this.owner.pageChanged(this)
    })
    wc.on('dom-ready', () => {
      if (!current()) return
      void wc.executeJavaScriptInIsolatedWorld(sleepWorld, [{ code: installGuard }]).catch(() => {
        // An absent guard makes the subsequent eligibility check fail closed.
      })
    })
    wc.on('did-navigate', (_e, url) => {
      if (!current() || !valid(url)) return
      this.committed = true
      if (url !== 'about:blank') this.blankPopup = false
      this.initial = false
      this.edited = this.playing = false
      this.iconRequest?.abort()
      this.lastIcon = ''
      this.deferredIcon = undefined
      tab.icon = undefined
      tab.error = undefined
      tab.url = url
      tab.title = new URL(url).hostname || url
      this.pendingVisit = allowed(url) ? url : undefined
      this.updateNavigation()
      this.owner.pageChanged(this)
    })
    wc.on('did-navigate-in-page', (_e, url, main) => {
      if (!current() || !main || !valid(url) || tab.error) return
      this.documentVersion++
      const samePath = url.split('#')[0] === tab.url.split('#')[0]
      tab.url = url
      this.updateNavigation()
      if (!samePath && allowed(url)) {
        this.pendingVisit = url
        if (!wc.isLoadingMainFrame()) this.flushVisit()
      }
      this.owner.hooks.changed()
    })
    wc.on('did-fail-load', (_e, code, description, url, main) => {
      if (current() && main && code !== -3) this.fail(url, description || 'ERR_' + code)
    })
    wc.on('did-stop-loading', () => {
      if (!current()) return
      tab.loading = false
      if (!tab.error && this.committed) {
        tab.title = clean(wc.getTitle()) || tab.title
        this.flushVisit()
      } else if (!this.committed && !tab.error && !wc.getURL()) {
        // A direct download or cancelled first request leaves an empty renderer.
        if (this.initial) this.downloadStarted()
        else if (this.previousShell === 'settings') this.showShell('settings')
        else this.showShell()
        return
      }
      this.updateNavigation()
      this.owner.pageChanged(this)
      this.owner.afterLoad()
    })
    wc.on('page-title-updated', (_e, title) => {
      if (!current() || tab.error || !this.committed) return
      const next = clean(title)
      if (next && next !== tab.title) {
        tab.title = next
        this.owner.hooks.changed()
      }
    })
    wc.on('page-favicon-updated', (_e, icons) => {
      if (current() && icons[0] && !tab.error) void this.favicon(icons[0])
    })
    wc.on('audio-state-changed', (e) => {
      if (current() && !!tab.audible !== e.audible) {
        tab.audible = e.audible
        this.owner.hooks.changed()
      }
    })
    wc.on('media-started-playing', () => {
      if (current()) this.playing = true
    })
    wc.on('media-paused', () => {
      if (current()) this.playing = false
    })
    wc.on('render-process-gone', (_e, details) => {
      if (current()) this.fail(tab.url, 'ERR_RENDERER_' + details.reason.toUpperCase())
    })
    wc.on('destroyed', () => {
      if (this.view === view) {
        this.owner.detachView(view)
        this.view = undefined
        this.owner.pageDestroyed(this)
      }
    })
    wc.on('focus', () => {
      if (current()) this.owner.focused(this)
    })
    if (process.platform === 'win32')
      wc.on('before-mouse-event', (event, mouse) => {
        if (current()) this.owner.sideButton(event, mouse)
      })
    wc.on('before-input-event', (event, input) => {
      if (!current()) return
      if (input.type === 'keyDown' && input.key === 'Escape' && this.owner.exitPageFullscreen()) {
        event.preventDefault()
      } else if (this.owner.hooks.key(input)) event.preventDefault()
      else if (
        input.type === 'keyDown' &&
        (input.control
          ? ['x', 'v'].includes(input.key.toLowerCase())
          : input.key.length === 1 || ['Backspace', 'Delete'].includes(input.key))
      )
        this.edited = true
    })
    wc.on('zoom-changed', (_e, direction) => {
      if (current()) this.owner.zoom(direction === 'in' ? 10 : -10)
    })
    wc.on('enter-html-full-screen', () => {
      if (current()) this.owner.pageFullscreen(this)
    })
    wc.on('leave-html-full-screen', () => {
      if (current()) this.owner.exitPageFullscreen(false)
    })
    wc.on('context-menu', (_e, params) => {
      if (current()) this.owner.context(this, params)
    })
  }
}

// Registered once per Session, irrespective of window count or tab transfers.
const pagesByContent = new WeakMap<WebContents, Page>()
const sessionUsers = new WeakMap<Session, number>()
function onDownload(_event: Electron.Event, _item: Electron.DownloadItem, wc: WebContents) {
  pagesByContent.get(wc)?.downloadStarted()
}

export class Tabs {
  static ownerOf(wc: WebContents) {
    return pagesByContent.get(wc)?.owner
  }
  private pages: Page[] = []
  private readonly pending = new Map<Page, { openerId: string; foreground: boolean; timer: NodeJS.Timeout }>()
  private readonly visible = new Set<WebContentsView>()
  private focusOnLayout?: Page
  private selected?: Page
  private companion?: Page
  private activeRight = false
  private bounds: Rectangle | null = null
  private full?: Page
  private pageFullscreenWindow = false
  private gone = false
  private scanning?: Promise<number>
  private readonly sleeper: NodeJS.Timeout
  private burst?: NodeJS.Timeout
  private readonly resize = () => this.paint()
  // Windows emits an app command for buttons outside Chromium's input target
  // and for mouse drivers that send browser commands directly.
  private readonly appCommand = (_event: Electron.Event, command: string) => {
    if (command === 'browser-backward') this.navigateHistory('back')
    else if (command === 'browser-forward') this.navigateHistory('forward')
  }

  readonly sideButton = (event: Electron.Event, mouse: Electron.MouseInputEvent) => {
    // Electron 45 reports these Chromium buttons at runtime but omits them in its types.
    const button: string | undefined = mouse.button
    if (button !== 'back' && button !== 'forward') return
    event.preventDefault()
    if (mouse.type !== 'mouseUp') return
    const selected = this.selected
    // Returning to a shell tab can destroy the event source. Leave the native
    // input callback first. Cancelling the event prevents Chromium's own history step.
    setImmediate(() => {
      if (selected && selected === this.selected) this.navigateHistory(button)
    })
  }

  private navigateHistory(direction: 'back' | 'forward') {
    // The renderer owns reader mode and dialogs. It decides whether to close
    // its overlay, ignore the command, or invoke the normal navigation action.
    if (!this.bounds && !this.full && this.hooks.shellNavigation) this.hooks.shellNavigation(direction)
    else this[direction]()
  }

  constructor(
    readonly win: BrowserWindow,
    readonly ses: Session,
    readonly hooks: Hooks,
  ) {
    const users = sessionUsers.get(ses) || 0
    if (!users) ses.on('will-download', onDownload)
    sessionUsers.set(ses, users + 1)
    win.on('resize', this.resize)
    if (process.platform === 'win32') {
      win.on('app-command', this.appCommand)
      win.webContents.on('before-mouse-event', this.sideButton)
    }
    this.sleeper = setInterval(() => {
      void this.reclaim('auto').catch(() => {})
    }, 5000)
    this.sleeper.unref()
  }

  private canReclaim(page: Page, wc: WebContents) {
    if (
      this.gone ||
      this.win.isDestroyed() ||
      page.owner !== this ||
      page.wc !== wc ||
      page === this.selected ||
      page === this.companion ||
      page === this.full ||
      !page.data.url ||
      !page.canRestore() ||
      page.data.pinned ||
      page.data.sleeping ||
      page.data.error ||
      page.data.loading ||
      page.edited ||
      page.playing ||
      page.data.audible
    )
      return false
    return (
      !wc.isCrashed() &&
      !wc.isLoading() &&
      !wc.isCurrentlyAudible() &&
      !wc.isBeingCaptured() &&
      !wc.isDevToolsOpened() &&
      (!this.hooks.canSleep || this.hooks.canSleep(wc) === true)
    )
  }

  private liveCountExceeds(limit: number) {
    let live = 0
    for (const page of this.pages) if (page.data.url && page.wc && ++live > limit) return true
    return false
  }

  afterLoad() {
    // Batch simultaneous completions. Rust decides which pages are old enough.
    if (this.gone || this.burst || this.pages.length <= 12) return
    const { sleepMinutes, maxLiveTabs } = this.hooks.settings()
    if (!(sleepMinutes > 0 && maxLiveTabs > 0) || this.pages.length <= maxLiveTabs * 4) return
    this.burst = setTimeout(() => {
      this.burst = undefined
      if (this.liveCountExceeds(Math.max(12, maxLiveTabs * 4))) void this.reclaim('auto').catch(() => {})
    }, 75).unref()
  }

  private atLimit(minimum: number) {
    return minimum > 0 && !this.liveCountExceeds(minimum)
  }

  private async scan(mode: 'manual' | 'auto') {
    let count = 0
    const { sleepMinutes, maxLiveTabs } = this.hooks.settings()
    const live = this.pages.filter((p) => p.wc && p.data.url)
    if (!live.some((p) => p !== this.selected && p !== this.companion && !p.data.pinned)) return 0
    const { candidates, minimum, expired } = sleepPlan(
      live.map((p) => ({ id: p.data.id, lastActive: p.lastActive })),
      Date.now(),
      sleepMinutes,
      maxLiveTabs,
      mode === 'manual',
    )
    if (!candidates.length) return 0
    const byId = new Map(
      live
        .filter((p) => p !== this.selected && p !== this.companion)
        .map((p) => [p.data.id, { page: p, wc: p.wc, lastActive: p.lastActive }]),
    )
    const stale = () => {
      if (this.gone) return true
      if (mode === 'manual') return false
      const settings = this.hooks.settings()
      return settings.sleepMinutes !== sleepMinutes || settings.maxLiveTabs !== maxLiveTabs
    }
    for (const [index, id] of candidates.entries()) {
      if (stale() || (index >= expired && this.atLimit(minimum))) break
      const item = byId.get(id)
      if (!item) continue
      const { page, wc, lastActive } = item
      try {
        if (
          !wc ||
          page.lastActive !== lastActive ||
          !this.canReclaim(page, wc) ||
          !(await page.idleDocument(wc))
        )
          continue
        // Tab focus, ownership, navigation, downloads and settings can change during the IPC round trip.
        if (stale() || (index >= expired && this.atLimit(minimum))) break
        if (page.lastActive === lastActive && this.canReclaim(page, wc) && page.sleep(wc)) count++
      } catch {
        // A failed inspection must never discard a live document.
      }
    }
    return count
  }

  async reclaim(mode: 'manual' | 'auto'): Promise<number> {
    if (this.gone || (mode === 'auto' && (this.scanning || !(this.hooks.settings().sleepMinutes > 0))))
      return 0
    while (this.scanning) await this.scanning
    if (this.gone) return 0
    try {
      this.scanning = this.scan(mode)
      return await this.scanning
    } finally {
      this.scanning = undefined
    }
  }

  english() {
    return this.hooks.settings().language.startsWith('en')
  }
  shellTitle(internal?: Tab['internal']) {
    if (internal === 'settings') return this.english() ? 'Settings' : 'Настройки'
    return this.english() ? 'New tab' : 'Новая вкладка'
  }
  private lookup(id: string) {
    return this.pages.find((p) => p.data.id === id)
  }

  restore(data?: SavedWindow) {
    if (this.gone) return
    this.exitPageFullscreen()
    for (const p of this.pages) p.release()
    this.clearPopups()
    this.focusOnLayout = undefined
    this.pages = []
    this.selected = this.companion = undefined
    this.activeRight = false
    for (const tab of data?.tabs || []) {
      if (!tab || (tab.url !== '' && !allowed(tab.url))) continue
      const page = new Page(this, tab.url, tab)
      this.pages.push(page)
      if (tab.id === data?.active) this.selected = page
      if (tab.id === data?.split) this.companion = page
    }
    if (!this.pages.length) this.pages.push(new Page(this, ''))
    this.pages.sort((a, b) => Number(b.data.pinned) - Number(a.data.pinned))
    this.selected ??= this.pages[0]
    if (!this.selected?.data.url || !this.companion?.data.url || this.companion === this.selected)
      this.companion = undefined
    this.selected?.wake()
    this.companion?.wake()
    this.refresh()
  }

  showingSettings(section: string) {
    return this.selected?.data.internal === 'settings' && this.selected.data.section === section
  }
  snapshot(persist = false): SavedWindow {
    const pages = persist ? this.pages.filter((p) => p.canRestore()) : this.pages
    const active =
      persist && !this.selected?.canRestore() ? pages[0]?.data.id || '' : this.selected?.data.id || ''
    const split = persist && !this.companion?.canRestore() ? undefined : this.companion?.data.id
    return {
      tabs: pages.map((p) => ({
        ...p.data,
        title: p.data.url ? p.data.title : this.shellTitle(p.data.internal),
      })),
      active,
      split: split === active ? undefined : split,
    }
  }

  private focusSelected() {
    const page = this.selected
    this.focusOnLayout = undefined
    if (!page || this.gone || this.win.isDestroyed()) return
    if (!page.data.url || page.data.error) {
      if (this.win.isFocused()) this.win.webContents.focus()
      return
    }
    if (!page.view?.getVisible()) {
      this.focusOnLayout = page
      return
    }
    if (this.win.isFocused()) page.wc?.focus()
  }

  layout(bounds: Rectangle | null) {
    this.bounds = bounds
    this.paint()
    if (bounds && this.focusOnLayout && this.focusOnLayout === this.selected) this.focusSelected()
  }

  detachView(view: WebContentsView) {
    this.visible.delete(view)
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view)
  }

  private paint() {
    if (this.gone || this.win.isDestroyed()) return
    let b = this.bounds
    if (this.full) {
      const [width, height] = this.win.getContentSize()
      b = { x: 0, y: 0, width, height }
    }
    const split = !!this.companion && !this.full
    const visible =
      b && b.width >= 4 && b.height >= 1 ? [this.selected, split ? this.companion : undefined] : []
    // Hidden views are already throttled. Updating only the old and new visible
    // pair avoids native work proportional to the total number of background tabs.
    for (const view of this.visible) {
      if (!visible.some((p) => p?.view === view && !p.data.error)) {
        view.setVisible(false)
        this.visible.delete(view)
      }
    }
    if (!b) return
    for (const p of visible) {
      const view = p?.view
      if (!view || !p?.wc || p.data.error) continue
      let rect = b
      if (split) {
        const left = Math.floor((b.width - 4) / 2)
        const right = (p === this.selected) === this.activeRight
        rect = { ...b, x: right ? b.x + left + 4 : b.x, width: right ? b.width - left - 4 : left }
      }
      const prev = view.getBounds()
      if (prev.x !== rect.x || prev.y !== rect.y || prev.width !== rect.width || prev.height !== rect.height)
        view.setBounds(rect)
      if (!this.visible.has(view)) {
        view.setVisible(true)
        this.visible.add(view)
        p.updateIcon()
      }
    }
  }

  private refresh() {
    if (this.gone) return
    this.paint()
    this.hooks.changed()
  }

  pageChanged(page: Page) {
    if (this.pending.has(page)) {
      if (!page.initial) this.showPopup(page)
      return
    }
    if (page !== this.selected && page !== this.companion) {
      this.hooks.changed()
      return
    }
    if (page.data.error || !page.data.url) {
      if (page === this.full) this.exitPageFullscreen()
      if (page === this.selected || page === this.companion) {
        if (this.companion) this.companion.lastActive = Date.now()
        this.companion = undefined
      }
    }
    this.refresh()
  }

  activeWeb(): WebContents | undefined {
    return this.selected?.data.error ? undefined : this.selected?.wc
  }

  popup(opener: Page, child: WebContents, url: string, origin: string, foreground: boolean) {
    const page = new Page(this, url)
    // Keep a prospective child hidden until it becomes a document. Attachments
    // go straight to the download manager without changing selection or split.
    // If no headers arrive, let the user inspect, stop or close the slow request.
    const timer = setTimeout(() => this.showPopup(page), 15000).unref()
    this.pending.set(page, { openerId: opener.data.id, foreground, timer })
    page.returnAfterDownload = opener.data.id
    page.adopt(child, origin)
  }

  private takePopup(page: Page) {
    const waiting = this.pending.get(page)
    if (waiting) {
      clearTimeout(waiting.timer)
      this.pending.delete(page)
    }
    return waiting
  }

  private clearPopups() {
    for (const page of this.pending.keys()) {
      this.takePopup(page)
      page.release()
    }
  }

  private showPopup(page: Page) {
    const waiting = this.takePopup(page)
    if (!waiting || this.gone) return
    this.pages.push(page)
    if (waiting.foreground && waiting.openerId === this.selected?.data.id) this.select(page.data.id)
    else this.hooks.changed()
  }

  pageDestroyed(page: Page) {
    if (!this.takePopup(page)) this.close(page.data.id)
  }

  dismissAttachment(page: Page) {
    if (this.gone || page.owner !== this) return
    if (this.takePopup(page)) page.release()
    else if (this.pages.includes(page)) {
      page.release()
      this.remove(page, true)
    }
  }

  open(url = '', foreground = true) {
    if (this.gone || (url && !allowed(url))) return
    const page = new Page(this, url)
    page.initial = !!url
    if (url && foreground) page.returnAfterDownload = this.selected?.data.id
    this.pages.push(page)
    if (foreground || !this.selected) this.select(page.data.id)
    else {
      // Plain background links can wait for selection. Never defer a site-owned popup or POST.
      const { sleepMinutes, maxLiveTabs } = this.hooks.settings()
      if (url && sleepMinutes > 0 && maxLiveTabs > 0 && this.liveCountExceeds(maxLiveTabs - 1)) {
        page.data.sleeping = true
      } else page.wake()
      this.refresh()
    }
  }

  openGroup(rows: { url: string; title: string }[]): number {
    if (this.gone || this.win.isDestroyed()) return 0
    const start = this.pages.length
    for (const { url, title } of rows) {
      if (!allowed(url)) continue
      // As in restore(), only a selected page needs a live WebContentsView.
      const page = new Page(this, url, { title })
      page.initial = true
      this.pages.push(page)
    }
    const count = this.pages.length - start
    if (count) {
      const first = this.pages[start]
      first.returnAfterDownload = this.selected?.data.id
      this.select(first.data.id)
    }
    return count
  }

  openSettings(section?: string, mode: 'reuse' | 'new' | 'search' = 'reuse') {
    if (this.gone) return
    const target = sectionId(section)
    const current = this.selected?.data.internal === 'settings' ? this.selected : undefined
    let page: Page | undefined
    if (mode === 'reuse') page = current || this.pages.find((p) => p.data.internal === 'settings')
    if (
      mode === 'search' &&
      target &&
      !this.pages.some((p) => p.data.internal === 'settings' && p.data.section === target)
    )
      page = current
    if (!page) {
      page = new Page(this, '', { internal: 'settings' })
      this.pages.push(page)
    }
    page.data.section = target || page.data.section || 'appearance'
    this.select(page.data.id)
  }

  duplicate(id: string) {
    const source = this.lookup(id)?.data
    if (!source) return
    if (source.internal === 'settings') this.openSettings(source.section, 'new')
    else this.open(source.url)
  }

  navigateFromSearch(url: string) {
    if (url && this.pages.some((p) => p.data.url === url)) this.open(url)
    else this.navigate(url)
  }

  navigate(url: string) {
    if (url !== '' && !allowed(url)) return
    if (!this.selected) return this.open(url)
    this.exitPageFullscreen()
    if (url) this.selected.load(url)
    else this.selected.showShell()
    this.refresh()
    this.focusSelected()
  }

  focused(page: Page) {
    if (page !== this.companion || this.full) return
    this.companion = this.selected
    this.selected = page
    this.activeRight = !this.activeRight
    this.hooks.changed()
  }

  select(id: string) {
    const page = this.lookup(id)
    if (!page || this.gone) return
    if (page !== this.selected) {
      this.exitPageFullscreen()
      if (page.data.internal === 'settings') page.settingsReturnId = this.selected?.data.id
      if (this.selected) this.selected.lastActive = Date.now()
      if (this.companion) this.companion.lastActive = Date.now()
      if (this.companion === page) this.focused(page)
      else {
        this.companion = undefined
        this.selected = page
      }
    }
    page.wake()
    this.refresh()
    this.focusSelected()
  }

  private remove(page: Page, attachment = false) {
    const index = this.pages.indexOf(page)
    if (index === -1) return
    const wasSelected = this.selected === page
    if (page === this.full) this.exitPageFullscreen()
    this.pages.splice(index, 1)
    if (page === this.companion) this.companion = undefined
    if (page === this.selected) {
      const previous =
        page.data.internal === 'settings' && page.settingsReturnId
          ? this.lookup(page.settingsReturnId)
          : (attachment || page.initial) && page.returnAfterDownload
            ? this.lookup(page.returnAfterDownload)
            : undefined
      this.selected = this.companion || previous || this.pages[index] || this.pages[index - 1]
      this.companion = undefined
      this.selected?.wake()
    }
    if (!this.selected) this.open()
    else {
      this.refresh()
      if (wasSelected) this.focusSelected()
    }
  }

  close(id: string) {
    const page = this.lookup(id)
    if (!page || this.gone) return
    if (page.canRestore() && (page.data.url || page.data.internal))
      this.hooks.closed({
        ...page.data,
        title: page.data.url ? page.data.title : this.shellTitle(page.data.internal),
        icon: undefined,
      })
    if (page === this.full) this.exitPageFullscreen()
    page.release()
    this.remove(page)
  }

  pin(id: string) {
    const page = this.lookup(id)
    if (!page) return
    this.pages.splice(this.pages.indexOf(page), 1)
    page.data.pinned = !page.data.pinned
    this.pages.splice(this.pinnedCount(), 0, page)
    this.refresh()
  }

  private pinnedCount() {
    return this.pages.filter((p) => p.data.pinned).length
  }

  private insert(page: Page, index: number) {
    const boundary = this.pinnedCount()
    const requested = Number.isFinite(index) ? Math.trunc(index) : this.pages.length
    const place = page.data.pinned
      ? Math.min(boundary, Math.max(0, requested))
      : Math.max(boundary, requested)
    this.pages.splice(place, 0, page)
  }

  move(id: string, index: number) {
    const page = this.lookup(id)
    if (!page) return
    this.pages.splice(this.pages.indexOf(page), 1)
    this.insert(page, index)
    this.refresh()
  }

  transfer(id: string, destination: Tabs, index: number) {
    if (destination === this) return this.move(id, index)
    if (destination.ses !== this.ses)
      throw new Error(
        this.english() ? 'Choose a window of this profile.' : 'Выберите окно того же профиля и режима.',
      )
    const page = this.lookup(id)
    if (!page || this.gone || destination.gone || destination.win.isDestroyed()) return
    if (page === this.full) this.exitPageFullscreen()
    if (page.view) {
      page.view.setVisible(false)
      this.detachView(page.view)
      destination.win.contentView.addChildView(page.view)
    }
    this.remove(page)
    page.owner = destination
    destination.insert(page, index)
    destination.select(id)
  }

  split(id?: string) {
    this.exitPageFullscreen()
    if (this.companion && (!id || id === this.companion.data.id)) {
      this.companion.lastActive = Date.now()
      this.companion = undefined
      this.refresh()
      return
    }
    const page = this.selected
    if (!page?.data.url || page.data.error)
      throw new Error(this.english() ? 'Open a site first.' : 'Сначала откройте сайт.')
    let other = id ? this.lookup(id) : this.pages.find((p) => p !== page && p.data.url && !p.data.error)
    if (id && (!other || !other.data.url || other.data.error || other === page)) return
    if (!other) {
      if (!allowed(page.data.url))
        throw new Error(this.english() ? 'Open another site first.' : 'Сначала откройте второй сайт.')
      other = new Page(this, page.data.url)
      this.pages.push(other)
    }
    if (this.companion) this.companion.lastActive = Date.now()
    this.companion = other
    this.activeRight = false
    other.wake()
    this.refresh()
  }

  pageFullscreen(page: Page) {
    if (this.selected !== page || !this.bounds) {
      void page.wc
        ?.executeJavaScriptInIsolatedWorld(502, [{ code: 'void document.exitFullscreen()' }])
        .catch(() => {})
      return
    }
    this.full = page
    if (!this.win.isFullScreen()) {
      this.pageFullscreenWindow = true
      this.win.setFullScreen(true)
    }
    this.paint()
  }

  exitPageFullscreen(request = true) {
    const page = this.full
    if (!page) return false
    this.full = undefined
    if (this.pageFullscreenWindow && !this.win.isDestroyed()) {
      this.pageFullscreenWindow = false
      this.win.setFullScreen(false)
    }
    if (request)
      void page.wc
        ?.executeJavaScriptInIsolatedWorld(502, [
          { code: 'if (document.fullscreenElement) void document.exitFullscreen()' },
        ])
        .catch(() => {})
    this.paint()
    return true
  }

  zoom(delta: number) {
    const page = this.selected
    const wc = this.activeWeb()
    if (!page || !wc || !Number.isFinite(delta)) return
    const next = clampZoom(delta ? 100 * wc.getZoomFactor() + delta : this.hooks.settings().defaultZoom)
    wc.setZoomFactor(next / 100)
    page.data.zoom = next
    this.hooks.changed()
  }

  back() {
    this.selected?.back()
    this.focusSelected()
  }
  forward() {
    this.selected?.forward()
    this.focusSelected()
  }
  reload() {
    if (!this.selected?.data.url) return
    if (this.selected.data.error || !this.activeWeb()) this.navigate(this.selected.data.url)
    else {
      this.activeWeb()?.reload()
      this.focusSelected()
    }
  }
  stop() {
    this.activeWeb()?.stop()
  }
  find(text: string, forward = true, next = false) {
    if (text) this.activeWeb()?.findInPage(text, { forward, findNext: next })
    else this.stopFind()
  }
  stopFind() {
    this.activeWeb()?.stopFindInPage('clearSelection')
  }

  private openRight(anchor: Page) {
    const index = this.pages.indexOf(anchor)
    if (index < 0 || this.gone || this.win.isDestroyed()) return
    const page = new Page(this, '')
    this.insert(page, index + 1)
    this.select(page.data.id)
    this.hooks.command('focusAddress')
  }

  private closeRelative(anchor: Page, rightOnly: boolean) {
    const index = this.pages.indexOf(anchor)
    if (index < 0 || this.gone || this.win.isDestroyed()) return
    const targets = this.pages.filter(
      (page, i) => page !== anchor && !page.data.pinned && (!rightOnly || i > index),
    )
    // Avoid waking discarded pages in succession as the active tab closes.
    if (this.selected && targets.includes(this.selected)) this.select(anchor.data.id)
    // The existing reopen command pops one entry at a time and appends it on the right.
    for (const page of targets.reverse()) this.close(page.data.id)
  }

  private reloadTab(page: Page) {
    if (this.gone || this.win.isDestroyed() || !this.pages.includes(page)) return
    if (!allowed(page.data.url) || page.data.loading) return
    if (page === this.selected) return this.reload()
    if (page.data.error) page.load(page.data.url)
    else if (page.wc) page.wc.reload()
    else page.wake()
    this.refresh()
  }

  menu(id: string) {
    const p = this.lookup(id)
    if (!p || this.win.isDestroyed()) return
    const en = this.english()
    const { url, muted, pinned } = p.data
    const index = this.pages.indexOf(p)
    const menu: MenuItemConstructorOptions[] = [
      { label: en ? 'New tab' : 'Новая вкладка', click: () => this.open() },
      { label: en ? 'New tab to the right' : 'Новая вкладка справа', click: () => this.openRight(p) },
      separator,
      {
        label: en ? 'Reload tab' : 'Обновить вкладку',
        enabled: allowed(url) && !p.data.loading,
        click: () => this.reloadTab(p),
      },
      {
        label: en ? 'Duplicate' : 'Дублировать',
        enabled: !url || allowed(url),
        click: () => this.duplicate(id),
      },
      { label: pinned ? (en ? 'Unpin' : 'Открепить') : en ? 'Pin' : 'Закрепить', click: () => this.pin(id) },
      {
        label: muted ? (en ? 'Unmute tab' : 'Включить звук') : en ? 'Mute tab' : 'Выключить звук',
        enabled: !!url,
        click: () => {
          p.data.muted = !muted
          p.wc?.setAudioMuted(!muted)
          this.hooks.changed()
        },
      },
      {
        label: en ? 'Move to new window' : 'Перенести в новое окно',
        click: () => this.hooks.command('detach', id),
      },
      {
        label: en ? 'Copy address' : 'Скопировать адрес',
        enabled: allowed(url),
        click: () => clipboard.writeText(url),
      },
      separator,
      {
        label: en ? 'Close other tabs' : 'Закрыть другие вкладки',
        enabled: this.pages.some((x) => !x.data.pinned && x !== p),
        click: () => this.closeRelative(p, false),
      },
      {
        label: en ? 'Close tabs to the right' : 'Закрыть вкладки справа',
        enabled: this.pages.some((x, i) => i > index && !x.data.pinned),
        click: () => this.closeRelative(p, true),
      },
      { label: en ? 'Close tab' : 'Закрыть вкладку', click: () => this.close(id) },
      {
        label: en ? 'Reopen closed tab' : 'Вернуть закрытую вкладку',
        accelerator: 'Ctrl+Shift+T',
        enabled: !!this.hooks.canReopen?.(),
        click: () => {
          if (!this.gone && !this.win.isDestroyed() && this.hooks.canReopen?.()) this.hooks.command('reopen')
        },
      },
    ]
    Menu.buildFromTemplate(menu).popup({ window: this.win })
  }

  context(page: Page, params: ContextMenuParams) {
    const wc = page.wc
    if (!wc || this.win.isDestroyed()) return
    if (page !== this.selected && page !== this.companion) this.select(page.data.id)
    else if (page === this.companion) this.focused(page)
    const en = this.english()
    const { linkURL, srcURL, editFlags: flags, selectionText } = params
    const menu: MenuItemConstructorOptions[] = []
    if (allowed(linkURL))
      menu.push(
        {
          label: en ? 'Open link in new tab' : 'Открыть ссылку в новой вкладке',
          click: () => this.open(linkURL, false),
        },
        {
          label: en ? 'Open link in new window' : 'Открыть ссылку в новом окне',
          click: () => this.hooks.command('newWindow', linkURL),
        },
        {
          label: en ? 'Copy link address' : 'Скопировать адрес ссылки',
          click: () => clipboard.writeText(linkURL),
        },
        { label: en ? 'Download link' : 'Скачать по ссылке', click: () => page.wc?.downloadURL(linkURL) },
        separator,
      )
    if (params.mediaType === 'image' && allowed(srcURL))
      menu.push(
        {
          label: en ? 'Open image in new tab' : 'Открыть изображение в новой вкладке',
          click: () => this.open(srcURL),
        },
        {
          label: en ? 'Copy image' : 'Скопировать изображение',
          click: () => page.wc?.copyImageAt(params.x, params.y),
        },
        { label: en ? 'Save image' : 'Сохранить изображение', click: () => page.wc?.downloadURL(srcURL) },
        separator,
      )
    if (params.isEditable)
      menu.push(
        { label: en ? 'Undo' : 'Отменить', enabled: flags.canUndo, click: () => page.wc?.undo() },
        { label: en ? 'Redo' : 'Повторить', enabled: flags.canRedo, click: () => page.wc?.redo() },
        separator,
        { label: en ? 'Cut' : 'Вырезать', enabled: flags.canCut, click: () => page.wc?.cut() },
        { label: en ? 'Copy' : 'Копировать', enabled: flags.canCopy, click: () => page.wc?.copy() },
        {
          label: en ? 'Paste' : 'Вставить',
          enabled: flags.canPaste,
          click: () => {
            page.edited = true
            page.wc?.paste()
          },
        },
        {
          label: en ? 'Select all' : 'Выделить всё',
          enabled: flags.canSelectAll,
          click: () => page.wc?.selectAll(),
        },
      )
    else if (selectionText.trim())
      menu.push(
        { label: en ? 'Copy' : 'Копировать', click: () => page.wc?.copy() },
        {
          label: en ? 'Search the web' : 'Найти в интернете',
          click: () => this.hooks.command('search', selectionText.trim().slice(0, 2048)),
        },
      )
    else
      menu.push(
        { label: en ? 'Back' : 'Назад', enabled: !!page.data.back, click: () => this.back() },
        { label: en ? 'Forward' : 'Вперёд', enabled: !!page.data.forward, click: () => this.forward() },
        { label: en ? 'Reload' : 'Обновить', click: () => this.reload() },
        separator,
        ...(allowed(page.data.url)
          ? [{ label: en ? 'Bookmark' : 'В закладки', click: () => this.hooks.command('bookmark') }]
          : []),
        { label: en ? 'Reader mode' : 'Режим чтения', click: () => this.hooks.command('reader') },
        { label: en ? 'Screenshot' : 'Снимок страницы', click: () => this.hooks.command('capture') },
        { label: en ? 'Print…' : 'Печать…', click: () => page.wc?.print() },
      )
    Menu.buildFromTemplate(menu).popup({ window: this.win })
  }

  destroy() {
    if (this.gone) return
    this.gone = true
    clearInterval(this.sleeper)
    clearTimeout(this.burst)
    const users = (sessionUsers.get(this.ses) || 1) - 1
    if (users) sessionUsers.set(this.ses, users)
    else {
      sessionUsers.delete(this.ses)
      this.ses.off('will-download', onDownload)
    }
    this.clearPopups()
    this.focusOnLayout = undefined
    this.win.removeListener('resize', this.resize)
    this.win.removeListener('app-command', this.appCommand)
    if (!this.win.isDestroyed()) this.win.webContents.removeListener('before-mouse-event', this.sideButton)
    for (const page of this.pages) page.release()
    this.pages = []
    this.selected = this.companion = this.full = undefined
  }
}
