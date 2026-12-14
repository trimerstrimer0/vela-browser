import { app, BrowserWindow, dialog, shell, type DownloadItem, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join } from 'node:path'
import { getDomain } from 'tldts'
import type { Download } from '../shared'
import type { Store } from './store'

// Local network rules. No blocklist lookups or browsing data leave the device.
const ads = new Set([
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'adnxs.com',
  'adsrvr.org',
  'adform.net',
  'rubiconproject.com',
  'amazon-adsystem.com',
  'advertising.com',
  'adroll.com',
  'ads-twitter.com',
  'bidswitch.net',
  'pubmatic.com',
  'openx.net',
  'smartadserver.com',
  'adfox.ru',
  'ad.mail.ru',
  'admanmedia.com',
  'ads.yahoo.com',
  'ads.linkedin.com',
  'ads.reddit.com',
  'an.yandex.ru',
  'yandexadexchange.net',
  'ads.youtube.com',
  'servedbyadbutler.com',
  'criteo.com',
  'criteo.net',
  'outbrain.com',
  'taboola.com',
  'moatads.com',
  'teads.tv',
  'casalemedia.com',
  'yieldmo.com',
  'mgid.com',
  'contextweb.com',
  'lijit.com',
  'adsafeprotected.com',
  'adzerk.net',
  'adcolony.com',
  '33across.com',
  'trafficjunky.net',
  'smaato.net',
  'adtechus.com',
  'inmobi.com',
  'smartclip.net',
  'spotxchange.com',
])
const trackers = new Set([
  'google-analytics.com',
  'analytics.google.com',
  'googletagmanager.com',
  'analytics.twitter.com',
  'bat.bing.com',
  'clarity.ms',
  'mc.yandex.ru',
  'mc.yandex.com',
  'metrika.yandex.ru',
  'top-fwz1.mail.ru',
  'hotjar.com',
  'hotjar.io',
  'fullstory.com',
  'segment.io',
  'cdn.segment.com',
  'mixpanel.com',
  'api.amplitude.com',
  'api2.amplitude.com',
  'heap.io',
  'heapanalytics.com',
  'mouseflow.com',
  'stats.g.doubleclick.net',
  'matomo.cloud',
  'statcounter.com',
  'scorecardresearch.com',
  'quantserve.com',
  'demdex.net',
  'omtrdc.net',
  'chartbeat.com',
  'chartbeat.net',
  'pixel.wp.com',
  'stats.wp.com',
  'analytics.tiktok.com',
  'snap.licdn.com',
  'tr.snapchat.com',
  'analytics.pinterest.com',
  'cdn.mxpnl.com',
  'newrelic.com',
  'nr-data.net',
])
function matches(host: string, rules: Set<string>) {
  let start = 0
  while (start < host.length) {
    if (rules.has(host.slice(start))) return true
    const dot = host.indexOf('.', start)
    if (dot === -1) return false
    start = dot + 1
  }
  return false
}
function webOrigin(input: string) {
  const url = URL.parse(input)
  return url && /^https?:$/.test(url.protocol) ? url.origin : ''
}
function site(input: string) {
  const url = URL.parse(input)
  if (!url || !/^(https?|wss?):$/.test(url.protocol)) return ''
  const host = url.hostname.replace(/\.$/, '')
  return url.protocol.replace(/^ws/, 'http') + '//' + (getDomain(host, { allowPrivateDomains: true }) || host)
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

type Transfer = { item: DownloadItem; row: Download; refresh: () => void; detach: () => void }

/** Install once per Chromium session, shared by every window in the same profile. */
export class Protection {
  private readonly active = new Map<string, Transfer>()
  private readonly prompts = new Set<string>()
  private disposed = false
  constructor(
    private readonly ses: Session,
    private readonly store: Store,
    private readonly changed: () => void,
  ) {
    const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }
    ses.webRequest.onBeforeRequest(filter, (details, respond) => {
      if (details.resourceType === 'mainFrame') return respond({})
      const { blockAds, blockTrackers } = store.settings()
      if (!blockAds && !blockTrackers) return respond({})
      const uri = URL.parse(details.url)
      if (!uri) return respond({})
      const host = uri.hostname.replace(/\.$/, '')
      const pixel =
        (host === 'connect.facebook.net' && uri.pathname.endsWith('/fbevents.js')) ||
        (host === 'www.facebook.com' && /^\/tr\/?$/.test(uri.pathname))
      respond({
        cancel: (blockAds && matches(host, ads)) || (blockTrackers && (matches(host, trackers) || pixel)),
      })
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
      return this.allowed(origin, kind) ?? false
    })
    ses.setPermissionRequestHandler((wc, kind, callback, details) => {
      const origin = webOrigin(details.requestingUrl)
      if (!origin || !Object.hasOwn(permissionNames, kind) || !wc || wc.isDestroyed()) return callback(false)
      if (origin !== webOrigin(wc.getURL()) && kind !== 'fullscreen') return callback(false)
      const choice = this.allowed(origin, kind)
      if (choice !== undefined) return callback(choice)
      const key = origin + '|' + kind
      if (this.prompts.has(key) || this.disposed) return callback(false)
      this.prompts.add(key)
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
          return response === 1
        })
        .catch(() => false)
        .then(callback)
        .finally(() => this.prompts.delete(key))
    })
    ses.on('will-download', this.start)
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
  private start = (event: Electron.Event, item: DownloadItem) => {
    if (this.disposed) return event.preventDefault()
    const prefs = this.store.settings()
    const dir = prefs.downloadDir || app.getPath('downloads')
    const name = safeName(item.getFilename())
    const ext = extname(name)
    let path = ''
    try {
      if (!isAbsolute(dir) || !statSync(dir).isDirectory())
        throw new Error('Выберите папку загрузок в настройках.')
      const taken = new Set(Array.from(this.active.values(), (v) => v.row.path.toLowerCase()))
      let target = join(dir, name)
      for (let i = 1; existsSync(target) || taken.has(target.toLowerCase()); i++) {
        target = join(dir, basename(name, ext) + ' (' + i + ')' + ext)
        if (i > 10000) throw new Error('В папке слишком много одноимённых файлов.')
      }
      if (prefs.askDownload || !automatic.test(ext)) {
        item.setSaveDialogOptions({
          defaultPath: target,
          title: automatic.test(ext) ? 'Сохранить файл' : 'Проверьте источник перед сохранением файла',
        })
      } else {
        path = target
        item.setSavePath(target)
      }
    } catch (error) {
      event.preventDefault()
      dialog.showErrorBox(
        'Не удалось начать загрузку',
        error instanceof Error ? error.message : 'Проверьте папку загрузок.',
      )
      return
    }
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
        this.changed()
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
      item.off('updated', update)
      item.off('done', done)
    }
    this.active.set(id, { item, row, refresh, detach })
    item.on('updated', update)
    item.once('done', done)
    refresh()
  }
  download(id: string, action: string) {
    const live = this.active.get(id)
    if (action === 'remove' && !live) {
      this.store.removeDownload(id)
      this.changed()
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
      if (!this.disposed) this.changed()
    }
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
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
