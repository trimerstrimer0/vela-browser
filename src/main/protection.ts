import {
  app,
  BrowserWindow,
  dialog,
  shell,
  WebContentsView,
  type DownloadItem,
  type Session,
  type WebContents,
} from 'electron'
import { randomUUID } from 'node:crypto'
import { parseDictionary } from 'structured-headers'
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join } from 'node:path'
import { blockRequest, site } from './native'
import type { Download } from '../shared'
import { hasActiveExtension } from '../download-types'
import type { Store } from './store'

function webOrigin(input: string) {
  const url = URL.parse(input)
  return url && /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.origin : ''
}
function trustedOrigin(origin: string) {
  const url = URL.parse(origin)
  if (!url) return false
  if (url.protocol === 'https:') return true
  // URL normalizes IPv4 literals before this check. Never infer trust from DNS.
  return url.protocol === 'http:' && /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(url.hostname)
}
function currentOrigin(wc: WebContents, origin: string) {
  if (wc.isDestroyed() || !trustedOrigin(origin)) return false
  try {
    return wc.mainFrame.origin === origin && webOrigin(wc.getURL()) === origin
  } catch {
    return false // The frame can detach during a navigation.
  }
}
function permissionWindow(wc: WebContents) {
  // A tab is a WebContentsView. Never present its prompt on another focused window.
  return BrowserWindow.getAllWindows().find(
    (w) =>
      w.webContents === wc ||
      w.contentView.children.some(
        (v) => v instanceof WebContentsView && v.webContents === wc && v.getVisible(),
      ),
  )
}
type Request =
  | Electron.OnBeforeRequestListenerDetails
  | Electron.OnBeforeSendHeadersListenerDetails
  | Electron.OnHeadersReceivedListenerDetails
// Never use the subresource, referrer or initiating iframe to grant an exception.
// A detached document must not inherit the next page's exception during navigation.
function compatibilityCheck(store: Store) {
  let cached = ''
  let origins = new Set<string>()
  return (details: Request) => {
    const entries = store.settings().compatibilitySites
    if (!entries || details.resourceType === 'mainFrame') return false
    if (cached !== entries) {
      cached = entries
      origins = new Set(
        entries
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && line === webOrigin(line)),
      )
    }
    try {
      const frame = details.frame
      const top = frame?.top
      const wc = details.webContents
      return !!(
        frame &&
        !frame.detached &&
        top &&
        !top.detached &&
        wc &&
        !wc.isDestroyed() &&
        top === wc.mainFrame &&
        origins.has(top.origin) &&
        webOrigin(wc.getURL()) === top.origin
      )
    } catch {
      return false
    }
  }
}
function thirdParty(details: Request) {
  if (details.resourceType === 'mainFrame') return false
  let page = ''
  try {
    page = details.frame?.top?.url || details.webContents?.getURL() || ''
  } catch {
    /* A frame may detach in flight. */
  }
  const first = site(page) || site(details.initiatorOrigin || '') || site(details.referrer)
  return !!first && first !== site(details.url)
}
const permissionNames: Record<string, string> = {
  media: 'камере и микрофону',
  notifications: 'уведомлениям',
  geolocation: 'геопозиции',
  'geolocation-approximate': 'приблизительной геопозиции',
  'clipboard-read': 'чтению буфера обмена',
  'clipboard-sanitized-write': 'записи в буфер обмена',
  fullscreen: 'полноэкранному режиму',
  pointerLock: 'захвату указателя мыши',
  'persistent-storage': 'постоянному хранилищу',
  'screen-wake-lock': 'управлению спящим режимом экрана',
  'local-fonts': 'локальным шрифтам',
}
const reserved = /^(con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i
// Unknown document formats can save automatically. Flag known active formats even
// when a second extension follows them or Unicode disguises the extension.
const activeContent =
  /^(?:application\/(?:vnd\.microsoft\.portable-executable|x-msdownload|x-dosexec|x-msdos-program|x-msi|x-sh|x-executable|java-archive|xhtml\+xml|(?:x-)?javascript)|text\/(?:html|javascript)|image\/svg\+xml)(?:$|;)/i
function requiresConfirmation(item: DownloadItem, name: string) {
  const raw = item.getFilename()
  if (name !== raw || hasActiveExtension(name) || activeContent.test(item.getMimeType())) return true
  // Chromium may already have replaced Unicode control marks in the suggested name.
  const header = item.getContentDisposition()
  if (/[\p{Cf}\p{Zl}\p{Zp}]/u.test(header)) return true
  if (/filename\*\s*=/i.test(header) && header.includes('%')) {
    try {
      if (/[\p{Cf}\p{Zl}\p{Zp}]/u.test(decodeURIComponent(header))) return true
    } catch {
      return true
    }
  }
  return false
}
function confirmDownload(item: DownloadItem, name: string, english: boolean, wc?: WebContents) {
  const source = URL.parse(item.getURL())?.origin
  const origin = (source && webOrigin(source)) || (english ? 'Unknown source' : 'Неизвестный источник')
  const options: Electron.MessageBoxSyncOptions = {
    type: 'warning',
    title: 'Vela',
    message: english ? 'Download a potentially unsafe file?' : 'Скачать потенциально опасный файл?',
    detail:
      name +
      '\n' +
      origin +
      '\n\n' +
      (english
        ? 'Only download files from sources you trust.'
        : 'Скачивайте файлы только из надёжных источников.'),
    buttons: english ? ['Cancel', 'Download'] : ['Отмена', 'Скачать'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  }
  // Chromium needs a path or a cancellation before will-download returns.
  const parent = wc && permissionWindow(wc)
  return (parent ? dialog.showMessageBoxSync(parent, options) : dialog.showMessageBoxSync(options)) === 1
}
function safeName(raw: string) {
  const name = basename(raw)
    .replace(/[\\/<>:"|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '_')
    .trim()
    .replace(/[. ]+$/, '')
  const suffix = extname(name)
  const ext = suffix.length <= 16 ? suffix : ''
  if (!name || reserved.test(name) || name.startsWith('.') || /^desktop\.ini$/i.test(name))
    return 'download' + ext
  if (name.length < 180) return name
  return (
    name
      .slice(0, 150)
      .toWellFormed()
      .replace(/[. ]+$/, '') + ext
  )
}

// All profiles and private windows share the main process. Chromium may not create
// the final file until the download finishes, so a directory check alone can race.
const reservedTargets = new Set<string>()
function reserveTarget(dir: string, filename: string) {
  const folder = realpathSync.native(dir)
  const ext = extname(filename)
  const stem = basename(filename, ext)
  for (let i = 0; i <= 10000; i++) {
    const name = i === 0 ? filename : stem + ' (' + i + ')' + ext
    const key = join(folder, name).toLowerCase()
    if (reservedTargets.has(key)) continue
    const path = join(dir, name)
    // Treat even dangling links as existing entries, and fail on access errors.
    if (lstatSync(path, { throwIfNoEntry: false })) continue
    reservedTargets.add(key)
    return { path, release: () => reservedTargets.delete(key) }
  }
  throw new Error('В папке слишком много одноимённых файлов.')
}

type Transfer = {
  item: DownloadItem
  row: Download
  ownerId?: number
  refresh: () => void
  detach: () => void
}

/** Install once per Chromium session, shared by every window in the same profile. */
export class Protection {
  private readonly active = new Map<string, Transfer>()
  private readonly prompts = new Map<string, { owner: number; controller: AbortController }>()
  private readonly mediaGrants = new Map<WebContents, () => void>()
  private disposed = false
  constructor(
    private readonly ses: Session,
    private readonly store: Store,
    private readonly changed: () => void,
    private readonly downloadsChanged: () => void = changed,
    private readonly downloadEvent?: (
      wc: WebContents | undefined,
      phase: 'started' | 'completed' | 'interrupted',
      row: Download,
    ) => void,
  ) {
    const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }
    const compatible = compatibilityCheck(store)
    ses.webRequest.onBeforeRequest(filter, (details, respond) => {
      if (details.resourceType === 'mainFrame') return respond({})
      const { blockAds, blockTrackers } = store.settings()
      if (!blockAds && !blockTrackers) return respond({})
      respond({ cancel: blockRequest(details.url, blockAds, blockTrackers) && !compatible(details) })
    })
    ses.webRequest.onBeforeSendHeaders(filter, (details, respond) => {
      const headers = details.requestHeaders
      if (!store.settings().blockCookies) return respond({})
      const keys = Object.keys(headers).filter((k) => /^cookie2?$/i.test(k))
      if (!keys.length || !thirdParty(details) || compatible(details)) return respond({})
      for (const key of keys) delete headers[key]
      respond({ requestHeaders: headers })
    })
    ses.webRequest.onHeadersReceived(filter, (details, respond) => {
      const headers = details.responseHeaders ?? {}
      const prefs = store.settings()
      let changed = false
      if (
        !prefs.allowPasskeys &&
        (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') &&
        /^https?:\/\//i.test(details.url)
      ) {
        // Chromium resolves duplicate dictionary keys using the last value. Keep all other site policies.
        const keys = Object.keys(headers).filter((key) => key.toLowerCase() === 'permissions-policy')
        const policies = keys.flatMap((key) => headers[key]).filter((value) => value.trim())
        // An invalid Structured Field invalidates the whole combined header in Chromium,
        // including our appended restriction. Such a site header already has no effect.
        try {
          parseDictionary(policies.join(', '))
        } catch {
          policies.length = 0
        }
        for (const key of keys) delete headers[key]
        headers[keys[0] || 'Permissions-Policy'] = [
          ...policies,
          'publickey-credentials-get=(), publickey-credentials-create=()',
        ]
        changed = true
      }
      if (prefs.blockCookies) {
        const keys = Object.keys(headers).filter((k) => /^set-cookie2?$/i.test(k))
        if (keys.length && thirdParty(details) && !compatible(details)) {
          for (const key of keys) delete headers[key]
          changed = true
        }
      }
      respond(changed ? { responseHeaders: headers, statusLine: details.statusLine } : {})
    })
    ses.setDevicePermissionHandler(() => false)
    ses.setDisplayMediaRequestHandler((_request, reply) => reply(null))
    ses.setPermissionCheckHandler((wc, kind, requestingOrigin, details) => {
      const origin = webOrigin(requestingOrigin || details.requestingUrl || '')
      if (
        this.disposed ||
        !wc ||
        !Object.hasOwn(permissionNames, kind) ||
        (!details.isMainFrame && (kind !== 'fullscreen' || !permissionWindow(wc))) ||
        !currentOrigin(wc, origin) ||
        (details.requestingUrl !== undefined && webOrigin(details.requestingUrl) !== origin) ||
        (details.embeddingOrigin !== undefined && webOrigin(details.embeddingOrigin) !== origin) ||
        (details.securityOrigin !== undefined && webOrigin(details.securityOrigin) !== origin)
      )
        return false
      const allowed = this.allowed(origin, kind) ?? false
      if (allowed && kind === 'media') this.holdMedia(wc)
      return allowed
    })
    ses.setPermissionRequestHandler((wc, kind, callback, details) => {
      const origin = webOrigin(details.requestingUrl)
      if (
        this.disposed ||
        !wc ||
        !Object.hasOwn(permissionNames, kind) ||
        // Only same-origin, secure embedded players can pass the origin checks below.
        // Chromium also requires user activation and the document's fullscreen policy.
        (!details.isMainFrame && (kind !== 'fullscreen' || !permissionWindow(wc))) ||
        !currentOrigin(wc, origin) ||
        ('securityOrigin' in details &&
          details.securityOrigin !== undefined &&
          webOrigin(details.securityOrigin) !== origin)
      )
        return callback(false)
      const choice = this.allowed(origin, kind)
      if (choice !== undefined) {
        if (choice && kind === 'media') this.holdMedia(wc)
        return callback(choice)
      }
      const key = origin + '|' + kind
      const parent = permissionWindow(wc)
      if (!parent || this.prompts.has(key)) return callback(false)
      for (const prompt of this.prompts.values()) if (prompt.owner === wc.id) return callback(false)
      const controller = new AbortController()
      const cancel = () => controller.abort()
      const navigate = (event: Electron.WebContentsDidStartNavigationEventParams) => {
        if (event.isMainFrame && !event.isSameDocument) cancel()
      }
      this.prompts.set(key, { owner: wc.id, controller })
      wc.on('did-start-navigation', navigate)
      wc.once('did-navigate', cancel)
      wc.once('destroyed', cancel)
      wc.once('render-process-gone', cancel)
      const options: Electron.MessageBoxOptions = {
        signal: controller.signal,
        type: 'question',
        title: 'Vela',
        message: 'Разрешить доступ к ' + permissionNames[kind] + '?',
        detail: origin + '\nВыбор для этого сайта можно изменить в настройках безопасности.',
        buttons: ['Запретить', 'Разрешить', 'Не сейчас'],
        defaultId: 2,
        cancelId: 2,
        noLink: true,
      }
      void Promise.resolve()
        .then(() => dialog.showMessageBox(parent, options))
        .then(({ response }) => {
          if (
            this.disposed ||
            controller.signal.aborted ||
            !currentOrigin(wc, origin) ||
            permissionWindow(wc) !== parent ||
            this.allowed(origin, kind) !== undefined ||
            (response !== 0 && response !== 1)
          )
            return false
          this.store.setDecision(origin, kind, response === 1)
          this.changed()
          if (response === 1 && kind === 'media') this.holdMedia(wc)
          return response === 1
        })
        .catch(() => false)
        .finally(() => {
          wc.off('did-start-navigation', navigate)
          wc.off('did-navigate', cancel)
          wc.off('destroyed', cancel)
          wc.off('render-process-gone', cancel)
          this.prompts.delete(key)
        })
        .then(callback)
    })
    ses.on('will-download', this.start)
  }
  // Revoking a permission does not necessarily stop an existing call. Keep the
  // document awake until a committed navigation, including after a settings reset.
  private holdMedia(wc: WebContents) {
    if (this.mediaGrants.has(wc)) return
    const release = () => {
      this.mediaGrants.delete(wc)
      wc.off('did-navigate', release)
      wc.off('destroyed', release)
    }
    this.mediaGrants.set(wc, release)
    wc.once('did-navigate', release)
    wc.once('destroyed', release)
  }
  canSleep(wc: WebContents): boolean {
    if (this.disposed || wc.isDestroyed() || wc.session !== this.ses || this.mediaGrants.has(wc)) return false
    for (const { owner } of this.prompts.values()) if (owner === wc.id) return false
    for (const transfer of this.active.values()) if (transfer.ownerId === wc.id) return false
    const origin = webOrigin(wc.getURL())
    return !trustedOrigin(origin) || this.store.decision(origin, 'media') !== true
  }
  private allowed(origin: string, permission: string): boolean | undefined {
    const decision = this.store.decision(origin, permission)
    if (decision !== undefined) return decision
    if (permission === 'fullscreen') return true
    return this.store.settings().permissions === 'deny' ? false : undefined
  }
  permission(input: string, permission: string, allow: boolean | null) {
    const origin = webOrigin(input)
    if (
      !origin ||
      !Object.hasOwn(permissionNames, permission) ||
      (allow !== null && typeof allow !== 'boolean')
    ) {
      throw new Error('Проверьте адрес сайта и тип разрешения.')
    }
    if (allow && !trustedOrigin(origin))
      throw new Error('Для выдачи разрешений требуется HTTPS или локальный адрес.')
    this.prompts.get(origin + '|' + permission)?.controller.abort()
    this.store.setDecision(origin, permission, allow)
    this.changed()
  }
  private start = (event: Electron.Event, item: DownloadItem, wc?: WebContents) => {
    if (this.disposed) return event.preventDefault()
    const prefs = this.store.settings()
    const english = prefs.language === 'en'
    let name: string
    let target: ReturnType<typeof reserveTarget> | undefined
    let path = ''
    try {
      name = safeName(item.getFilename())
      if (requiresConfirmation(item, name) && !confirmDownload(item, name, english, wc))
        return event.preventDefault()
      if (this.disposed) return event.preventDefault()
      const dir = prefs.downloadDir || app.getPath('downloads')
      if (!isAbsolute(dir)) throw new Error('Выберите папку загрузок в настройках.')
      if (!prefs.downloadDir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
      if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory())
        throw new Error('Выберите папку загрузок в настройках.')
      target = reserveTarget(dir, name)
      if (prefs.askDownloadLocation) {
        item.setSaveDialogOptions({
          defaultPath: target.path,
          title: english ? 'Save file' : 'Сохранить файл',
        })
      } else {
        path = target.path
        item.setSavePath(path)
      }
    } catch (error) {
      target?.release()
      event.preventDefault()
      dialog.showErrorBox(
        'Не удалось начать загрузку',
        error instanceof Error ? error.message : 'Проверьте папку загрузок.',
      )
      return
    }
    const release = target.release
    const id = randomUUID()
    const row: Download = {
      id,
      name,
      path,
      state: 'progressing',
      received: 0,
      total: item.getTotalBytes(),
      time: Date.now(),
    }
    let last = 0,
      announced = false
    const refresh = (finalState?: string) => {
      if (this.disposed) return
      row.path = item.getSavePath() || row.path
      if (row.path) row.name = basename(row.path)
      row.state = finalState || (item.isPaused() ? 'paused' : 'progressing')
      row.received = item.getReceivedBytes()
      row.total = item.getTotalBytes()
      last = Date.now()
      try {
        this.store.recordDownload(row)
        this.downloadsChanged()
        if (!announced && row.path && (row.state === 'progressing' || row.state === 'completed')) {
          announced = true
          this.downloadEvent?.(wc, 'started', row)
        }
        if (finalState === 'completed' || finalState === 'interrupted')
          this.downloadEvent?.(wc, finalState, row)
      } catch (error) {
        console.error('Vela download state', error)
      }
    }
    const update = () => {
      if (Date.now() - last > 220 || (row.state === 'paused') !== item.isPaused()) refresh()
    }
    const done = (_: Electron.Event, state: string) => {
      detach()
      this.active.delete(id)
      refresh(state)
    }
    const detach = () => {
      release()
      item.off('updated', update)
      item.off('done', done)
    }
    this.active.set(id, { item, row, ownerId: wc?.id, refresh, detach })
    item.on('updated', update)
    item.once('done', done)
    refresh()
  }
  download(id: string, action: string) {
    const live = this.active.get(id)
    if (action === 'remove' && !live) {
      this.store.removeDownload(id)
      this.downloadsChanged()
      return
    }
    if (action === 'reveal') {
      const path = this.store.getDownload(id)?.path
      if (!path || !isAbsolute(path) || !existsSync(path))
        throw new Error('Файл не найден. Возможно, его переместили или удалили.')
      shell.showItemInFolder(path)
      return
    }
    if (!live) throw new Error('Загрузка уже завершена.')
    if (action === 'cancel') return live.item.cancel()
    if (action === 'pause') live.item.pause()
    else if (action === 'resume') live.item.resume()
    else throw new Error('Недоступное действие с загрузкой.')
    if (this.active.has(id)) live.refresh()
  }
  async clear(types: string[]) {
    const dataTypes: NonNullable<Electron.ClearDataOptions['dataTypes']> = []
    if (types.includes('history')) this.store.clearHistory()
    if (types.includes('permissions')) {
      if (this.store.settings().compatibilitySites) this.store.set({ compatibilitySites: '' })
      for (const { controller } of this.prompts.values()) controller.abort()
      this.store.clearPermissions()
    }
    if (types.includes('downloads')) {
      this.store.clearDownloads()
      dataTypes.push('downloads')
    }
    if (types.includes('cookies'))
      dataTypes.push(
        'cookies',
        'localStorage',
        'indexedDB',
        'serviceWorkers',
        'backgroundFetch',
        'fileSystems',
        'webSQL',
      )
    if (types.includes('cache')) dataTypes.push('cache')
    try {
      if (dataTypes.length) await this.ses.clearData({ dataTypes })
      if (types.includes('cookies')) await this.ses.clearAuthCache()
      if (types.includes('cache')) await this.ses.clearHostResolverCache()
    } finally {
      if (!this.disposed) {
        if (types.length === 1 && types[0] === 'downloads') this.downloadsChanged()
        else this.changed()
      }
    }
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const { controller } of this.prompts.values()) controller.abort()
    this.prompts.clear()
    for (const release of this.mediaGrants.values()) release()
    this.ses.off('will-download', this.start)
    for (const { detach, item, row } of this.active.values()) {
      detach()
      item.cancel()
      this.store.recordDownload({ ...row, state: 'cancelled' })
    }
    this.active.clear()
    this.ses.webRequest.onBeforeRequest(null)
    this.ses.webRequest.onBeforeSendHeaders(null)
    this.ses.webRequest.onHeadersReceived(null)
    this.ses.setPermissionRequestHandler(null)
    this.ses.setPermissionCheckHandler(null)
    this.ses.setDevicePermissionHandler(null)
    this.ses.setDisplayMediaRequestHandler(null)
  }
}
