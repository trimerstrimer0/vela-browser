import { NativeStore, importBrowser } from './native'
import {
  defaults,
  type Bookmark,
  type Download,
  type Library,
  type SavedWindow,
  type Settings,
  type Tab,
  type Visit,
} from '../shared'

type BookmarkDraft = Omit<Bookmark, 'id'> & { id?: number }

// Keep defaults and the list of allowed keys in one place for both new and upgraded profiles.
function merge(base: Settings, patch: Partial<Settings> | null): Settings {
  const next = { ...base }
  for (const key of Object.keys(defaults) as (keyof Settings)[]) {
    const value = patch?.[key]
    if (
      value != null &&
      typeof value === typeof defaults[key] &&
      Array.isArray(value) === Array.isArray(defaults[key])
    ) {
      Object.assign(next, { [key]: value })
    }
  }
  return next
}

/** A native SQLite connection per profile. Private profiles only use memory. */
export class Store {
  private readonly db: NativeStore
  private prefs: Settings
  private closed = false
  // Event callbacks cannot await the importer. Keep a bounded set of snapshots and
  // preserve visit timestamps until the background transaction releases the writer.
  private pending?: Map<string, () => void>
  private nextEvent = 0
  private write(key: string, operation: string, payload: unknown) {
    if (!this.pending) return this.db.call(operation, payload)
    const snapshot = structuredClone(payload)
    this.pending.set(key, () => this.db.call(operation, snapshot))
  }

  constructor(
    private readonly dir: string,
    readonly incognito: boolean,
  ) {
    this.db = new NativeStore(dir, incognito)
    this.prefs = merge(defaults, this.db.call('settings'))
  }
  settings(): Settings {
    return this.prefs
  }
  set(patch: Partial<Settings>) {
    const next = merge(this.prefs, patch)
    this.db.call('set', next)
    this.prefs = next
  }
  saveSession(w: SavedWindow[]) {
    if (!this.incognito) this.write('session', 'saveSession', w)
  }
  session(): SavedWindow[] {
    return this.db.call('session')
  }
  visit(url: string, title: string) {
    if (!this.incognito) this.write('visit:' + this.nextEvent++, 'visit', { url, title, time: Date.now() })
  }
  addClosed(tab: Tab) {
    if (!this.incognito) this.write('closed:' + this.nextEvent++, 'addClosed', tab)
  }
  takeClosed(id?: string): Tab | undefined {
    return this.db.call('takeClosed', id) ?? undefined
  }
  forget(id: number) {
    this.forgetMany([id])
  }
  forgetMany(ids: number[]): number {
    if (!Array.isArray(ids) || ids.length > 300) throw new Error('Некорректный список посещений.')
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Некорректный идентификатор посещения.')
    }
    if (!ids.length) return 0
    if (this.pending) throw new Error('Дождитесь завершения импорта.')
    return this.db.call('forgetMany', ids)
  }
  clearHistory() {
    this.db.call('clearHistory')
  }
  bookmark(b: BookmarkDraft) {
    this.db.call('bookmark', b)
  }
  bookmarkTabs(folder: string, tabs: { url: string; title: string }[]): number {
    if (this.pending) throw new Error('Дождитесь завершения импорта.')
    return this.db.call('bookmarkTabs', { folder, tabs })
  }
  removeBookmark(id: number) {
    this.db.call('removeBookmark', id)
  }
  addFolder(name: string) {
    this.db.call('addFolder', name)
  }
  removeFolder(name: string) {
    this.db.call('removeFolder', name)
  }
  importHtml(file: string): number {
    return this.db.call('importHtml', file)
  }
  exportHtml(file: string) {
    this.db.call('exportHtml', file)
  }
  async importBrowser(profile: string, bookmarks: boolean, history: boolean) {
    if (this.incognito || this.closed) throw new Error('Откройте обычный профиль для импорта.')
    if (this.pending) throw new Error('Дождитесь завершения импорта.')
    const queue = (this.pending = new Map<string, () => void>())
    try {
      return await importBrowser(this.dir, profile, bookmarks, history)
    } finally {
      this.pending = undefined
      if (!this.closed) {
        this.db.call('invalidate')
        let failure: unknown
        for (const write of queue.values()) {
          try {
            write()
          } catch (error) {
            failure ??= error
          }
        }
        if (failure) throw failure
      }
    }
  }
  note(id: number | undefined, text: string) {
    this.db.call('note', { id, text })
  }
  removeNote(id: number) {
    this.db.call('removeNote', id)
  }
  recordDownload(download: Download) {
    this.write('download:' + download.id, 'recordDownload', download)
  }
  getDownload(id: string): Download | undefined {
    return this.db.call('getDownload', id) ?? undefined
  }
  removeDownload(id: string) {
    this.db.call('removeDownload', id)
  }
  clearDownloads() {
    this.db.call('clearDownloads')
  }
  decision(origin: string, permission: string): boolean | undefined {
    return this.db.call('decision', { origin, permission }) ?? undefined
  }
  setDecision(origin: string, permission: string, allow: boolean | null) {
    this.db.call('setDecision', { origin, permission, allow })
  }
  clearPermissions() {
    this.db.call('clearPermissions')
  }
  history(query = ''): Visit[] {
    return this.db.call('history', query)
  }
  historyForHost(host: string): Visit[] {
    return this.db.call('historyForHost', host)
  }
  downloads(): Download[] {
    return this.db.call('downloads')
  }
  data(query = ''): Library {
    return this.db.call('data', query)
  }
  close() {
    if (this.closed) return
    this.db.close()
    this.closed = true
  }
}
