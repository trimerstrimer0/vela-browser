import {
  app,
  BrowserWindow,
  dialog,
  shell,
  type DownloadItem,
  type Session,
  type WebContents,
} from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join } from 'node:path'
import { blockRequest, site } from './native'
import type { Download } from '../shared'
import type { Store } from './store'

function webOrigin(input: string) {
  const url = URL.parse(input)
  return url && /^https?:$/.test(url.protocol) ? url.origin : ''
}
type Request = Electron.OnBeforeSendHeadersListenerDetails | Electron.OnHeadersReceivedListenerDetails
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
const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const automatic =
  /^\.(?:avif|bmp|gif|jpeg|jpg|png|webp|heic|tiff?|wav|mp3|ogg|flac|m4a|aac|mp4|mov|webm|mkv|txt|md|csv|json|pdf|zip|7z|rar|gz|tar|bz2|epub)$/i
function safeName(raw: string) {
  const name = basename(raw)
    .replace(/[\\/\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
  const suffix = extname(name)
  if (!name || reserved.test(name) || name.startsWith('.')) return 'download' + suffix.slice(0, 16)
  if (name.length < 180) return name
  return name.slice(0, 150) + suffix.slice(0, 16)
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
  private readonly prompts = new Map<string, number>()
  private readonly mediaGrants = new Map<WebContents, () => void>()
  private disposed = false
  constructor(
    private readonly ses: Session,
    private readonly store: Store,
    private readonly changed: () => void,
    private readonly downloadsChanged: () => void = changed,
  ) {
    const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }
    ses.webRequest.onBeforeRequest(filter, (details, respond) => {
      if (details.resourceType === 'mainFrame') return respond({})
      const { blockAds, blockTrackers } = store.settings()
      if (!blockAds && !blockTrackers) return respond({})
      respond({ cancel: blockRequest(details.url, blockAds, blockTrackers) })
    })
    ses.webRequest.onBeforeSendHeaders(filter, (details, respond) => {
      const headers = details.requestHeaders
      if (!store.settings().blockCookies) return respond({})
      const keys = Object.keys(headers).filter((k) => /^cookie2?$/i.test(k))
      if (!keys.length || !thirdParty(details)) return respond({})
      for (const key of keys) delete headers[key]
      respond({ requestHeaders: headers })
    })
    ses.webRequest.onHeadersReceived(filter, (details, respond) => {
      const headers = details.responseHeaders
      if (!store.settings().blockCookies || !headers) return respond({})
      const keys = Object.keys(headers).filter((k) => /^set-cookie2?$/i.test(k))
      if (!keys.length || !thirdParty(details)) return respond({})
      for (const key of keys) delete headers[key]
      respond({ responseHeaders: headers, statusLine: details.statusLine })
    })
    ses.setDevicePermissionHandler(() => false)
    ses.setDisplayMediaRequestHandler((_request, reply) => reply(null))
    ses.setPermissionCheckHandler((wc, kind, requestingOrigin, details) => {
      const origin = webOrigin(requestingOrigin || details.requestingUrl || '')
      if (!origin || !Object.hasOwn(permissionNames, kind) || !wc || wc.isDestroyed()) return false
      if (origin !== webOrigin(wc.getURL()) && kind !== 'fullscreen') return false
      const allowed = this.allowed(origin, kind) ?? false
      if (allowed && kind === 'media') this.holdMedia(wc)
      return allowed
    })
    ses.setPermissionRequestHandler((wc, kind, callback, details) => {
      const origin = webOrigin(details.requestingUrl)
      if (!origin || !Object.hasOwn(permissionNames, kind) || !wc || wc.isDestroyed())
        return callback(false)
      if (origin !== webOrigin(wc.getURL()) && kind !== 'fullscreen') return callback(false)
      const choice = this.allowed(origin, kind)
      if (choice !== undefined) {
        if (choice && kind === 'media') this.holdMedia(wc)
        return callback(choice)
      }
      const key = origin + '|' + kind
      if (this.prompts.has(key) || this.disposed) return callback(false)
      this.prompts.set(key, wc.id)
      const options: Electron.MessageBoxOptions = {
        type: 'question',
        title: 'Vela',
        message: 'Разрешить доступ к ' + permissionNames[kind] + '?',
        detail: origin + '\nВыбор для этого сайта можно изменить в настройках безопасности.',
        buttons: ['Запретить', 'Разрешить', 'Не сейчас'],
        defaultId: 2,
        cancelId: 2,
        noLink: true,
      }
      const parent = BrowserWindow.fromWebContents(wc) || BrowserWindow.getFocusedWindow()
      const request = parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
      void request
        .then(({ response }) => {
          if (this.disposed || wc.isDestroyed() || origin !== webOrigin(wc.getURL()) || response === 2)
            return false
          this.permission(origin, kind, response === 1)
          if (response === 1 && kind === 'media') this.holdMedia(wc)
          return response === 1
        })
        .catch(() => false)
        .then(callback)
        .finally(() => this.prompts.delete(key))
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
    if (this.disposed || wc.isDestroyed() || wc.session !== this.ses || this.mediaGrants.has(wc))
      return false
    for (const owner of this.prompts.values()) if (owner === wc.id) return false
    for (const transfer of this.active.values()) if (transfer.ownerId === wc.id) return false
    return this.store.decision(webOrigin(wc.getURL()), 'media') !== true
  }
  private allowed(origin: string, permission: string): boolean | undefined {
    const decision = this.store.decision(origin, permission)
    if (decision !== undefined) return decision
    if (permission === 'fullscreen' || permission === 'clipboard-sanitized-write') return true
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
    this.store.setDecision(origin, permission, allow)
    this.changed()
  }
  private start = (event: Electron.Event, item: DownloadItem, wc?: WebContents) => {
    if (this.disposed) return event.preventDefault()
    const prefs = this.store.settings()
    const name = safeName(item.getFilename())
    const ext = extname(name)
    let target: ReturnType<typeof reserveTarget> | undefined
    let path = ''
    try {
      const dir = prefs.downloadDir || app.getPath('downloads')
      if (!isAbsolute(dir)) throw new Error('Выберите папку загрузок в настройках.')
      if (!prefs.downloadDir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
      if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory())
        throw new Error('Выберите папку загрузок в настройках.')
      target = reserveTarget(dir, name)
      if (prefs.askDownloadLocation || !automatic.test(ext)) {
        item.setSaveDialogOptions({
          defaultPath: target.path,
          title: automatic.test(ext) ? 'Сохранить файл' : 'Проверьте источник перед сохранением файла',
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
    let last = 0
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
    if (types.includes('permissions')) this.store.clearPermissions()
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
