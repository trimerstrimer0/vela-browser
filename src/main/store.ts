import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Parser } from 'htmlparser2'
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
const seed = [
  ['YouTube', 'https://www.youtube.com/'],
  ['GitHub', 'https://github.com/'],
  ['Google', 'https://www.google.com/'],
  ['Telegram', 'https://web.telegram.org/'],
  ['Wikipedia', 'https://www.wikipedia.org/'],
  ['Reddit', 'https://www.reddit.com/'],
]
const clean = (s: string, n: number) =>
  String(s ?? '')
    .replaceAll('\0', '')
    .trim()
    .slice(0, n)
const escapeHtml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

function webURL(input: string) {
  const url = URL.parse(input)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.href.length > 32768) return null
  url.username = url.password = ''
  return url
}

/** One instance per profile or private session. No filesystem paths are opened in private mode. */
export class Store {
  private readonly db: DatabaseSync
  private prefs: Settings
  private popular?: Visit[]
  private closed = false

  constructor(
    dir: string,
    readonly incognito: boolean,
  ) {
    if (!incognito) mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(incognito ? ':memory:' : join(dir, 'vela.sqlite'))
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA trusted_schema=OFF;
      PRAGMA secure_delete=ON;
      PRAGMA temp_store=MEMORY;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS visits(id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, title TEXT NOT NULL,
        time INTEGER NOT NULL, host TEXT NOT NULL, search TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS visits_by_host ON visits(host, id);
      CREATE TABLE IF NOT EXISTS bookmarks(id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL, folder TEXT NOT NULL, favorite INTEGER NOT NULL, sidebar INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS folders(name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, time INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS recent(n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, tab TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS downloads(id TEXT PRIMARY KEY, name TEXT, path TEXT, state TEXT, received INTEGER, total INTEGER, time INTEGER);
      CREATE TABLE IF NOT EXISTS permissions(origin TEXT NOT NULL, permission TEXT NOT NULL, allow INTEGER NOT NULL, PRIMARY KEY(origin, permission));
      UPDATE downloads SET state='interrupted' WHERE state IN ('paused','progressing');
    `)
    this.prefs = { ...defaults, ...this.read<Partial<Settings>>('prefs', {}) }
    if (!incognito && !this.read('initialized', false))
      this.atomic(() => {
        const insert = this.db.prepare(
          "INSERT OR IGNORE INTO bookmarks(url,title,folder,favorite,sidebar) VALUES(?,?,'',1,?)",
        )
        for (const [title, url] of seed)
          insert.run(url, title, Number(['YouTube', 'GitHub', 'Telegram'].includes(title)))
        this.write('initialized', true)
      })
  }

  private atomic<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  private read<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM meta WHERE key=?').get(key)
    if (row) {
      try {
        return JSON.parse(String(row.value)) as T
      } catch {
        /* a corrupt preference can be reset individually */
      }
    }
    return fallback
  }
  private write(key: string, value: unknown) {
    this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key, JSON.stringify(value))
  }
  settings(): Settings {
    return this.prefs
  }
  set(patch: Partial<Settings>) {
    const next = { ...this.prefs }
    for (const key of Object.keys(defaults) as (keyof Settings)[]) {
      const value = patch[key]
      if (
        value !== undefined &&
        value !== null &&
        typeof value === typeof defaults[key] &&
        Array.isArray(value) === Array.isArray(defaults[key])
      ) {
        Object.assign(next, { [key]: value })
      }
    }
    this.write('prefs', next)
    this.prefs = next
  }
  saveSession(w: SavedWindow[]) {
    if (!this.incognito) this.write('windows', w)
  }
  session(): SavedWindow[] {
    return this.incognito ? [] : this.read<SavedWindow[]>('windows', [])
  }

  visit(input: string, title: string) {
    if (this.incognito) return
    const url = webURL(input)
    if (!url) return
    const label = clean(title, 1024) || url.hostname
    this.db
      .prepare('INSERT INTO visits(url,title,time,host,search) VALUES(?,?,?,?,?)')
      .run(url.href, label, Date.now(), url.hostname, (label + ' ' + url.href).toLowerCase())
    this.popular = undefined
  }
  addClosed(tab: Tab) {
    if (this.incognito) return
    const url = webURL(tab.url)
    if (!url) return
    this.db
      .prepare('INSERT OR REPLACE INTO recent(id,tab) VALUES(?,?)')
      .run(tab.id, JSON.stringify({ ...tab, url: url.href }))
    this.db.exec('DELETE FROM recent WHERE n NOT IN (SELECT n FROM recent ORDER BY n DESC LIMIT 30)')
  }
  takeClosed(id?: string): Tab | undefined {
    const row = id
      ? this.db.prepare('SELECT * FROM recent WHERE id=?').get(id)
      : this.db.prepare('SELECT * FROM recent ORDER BY n DESC LIMIT 1').get()
    if (!row) return
    this.db.prepare('DELETE FROM recent WHERE n=?').run(row.n)
    return JSON.parse(String(row.tab)) as Tab
  }
  forget(id: number) {
    this.db.prepare('DELETE FROM visits WHERE id=?').run(id)
    this.popular = undefined
  }
  clearHistory() {
    this.atomic(() =>
      this.db.exec("DELETE FROM visits; DELETE FROM recent; DELETE FROM meta WHERE key='windows'"),
    )
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    this.popular = undefined
  }

  private bookmarks(): Bookmark[] {
    const rows = this.db.prepare('SELECT * FROM bookmarks ORDER BY id').all()
    return rows.map((row) => ({ ...row, sidebar: !!row.sidebar, favorite: !!row.favorite })) as Bookmark[]
  }
  bookmark(b: BookmarkDraft) {
    const url = webURL(b.url)
    if (!url) throw new Error('Закладка должна содержать адрес HTTP или HTTPS.')
    const title = clean(b.title, 1024) || url.hostname
    const folder = clean(b.folder, 240)
    const args = [url.href, title, folder, Number(!!b.favorite), Number(!!b.sidebar)]
    this.atomic(() => {
      if (folder) this.addFolder(folder)
      if (b.id !== undefined) {
        const conflict = this.db.prepare('SELECT id FROM bookmarks WHERE url=? AND id<>?').get(url.href, b.id)
        if (conflict) throw new Error('Этот адрес уже есть в закладках.')
        this.db
          .prepare('UPDATE bookmarks SET url=?,title=?,folder=?,favorite=?,sidebar=? WHERE id=?')
          .run(...args, b.id)
      } else {
        this.db
          .prepare(
            `INSERT INTO bookmarks(url,title,folder,favorite,sidebar) VALUES(?,?,?,?,?)
          ON CONFLICT(url) DO UPDATE SET title=excluded.title, folder=excluded.folder, favorite=excluded.favorite, sidebar=excluded.sidebar`,
          )
          .run(...args)
      }
    })
  }
  removeBookmark(id: number) {
    this.db.prepare('DELETE FROM bookmarks WHERE id=?').run(id)
  }
  addFolder(input: string) {
    const name = clean(input, 240)
    if (!name) throw new Error('Укажите имя папки.')
    this.db.prepare('INSERT OR IGNORE INTO folders(name) VALUES(?)').run(name)
  }
  removeFolder(name: string) {
    this.atomic(() => {
      this.db.prepare("UPDATE bookmarks SET folder='' WHERE folder=?").run(name)
      this.db.prepare('DELETE FROM folders WHERE name=?').run(name)
    })
  }

  /** Read Netscape bookmark files as inert markup. Never navigate to imported URLs here. */
  importHtml(file: string): number {
    if (statSync(file).size > 32 * 1024 * 1024) throw new Error('Файл закладок превышает 32 МБ.')
    const source = readFileSync(file, 'utf8')
    const link = this.db.prepare(
      'INSERT OR IGNORE INTO bookmarks(url,title,folder,favorite,sidebar) VALUES(?,?,?,0,0)',
    )
    const folder = this.db.prepare('INSERT OR IGNORE INTO folders(name) VALUES(?)')
    return this.atomic(() => {
      let count = 0,
        text = '',
        field = '',
        href = '',
        pending = ''
      const paths: string[] = []
      const parser = new Parser(
        {
          onopentag(tag, attrs) {
            if (tag === 'dl') {
              const parent = paths.at(-1) || ''
              const path = clean([parent, pending].filter(Boolean).join(' / '), 240)
              paths.push(path)
              if (path) folder.run(path)
              pending = ''
            }
            if (tag === 'a' || tag === 'h3') {
              field = tag
              text = ''
              href = attrs.href ?? ''
            }
          },
          ontext(part) {
            if (field && text.length < 1024) text += part.slice(0, 1024)
          },
          onclosetag(tag) {
            if (tag === 'dl') paths.pop()
            if (tag !== field) return
            if (tag === 'h3') pending = clean(text, 240)
            if (tag === 'a') {
              const url = webURL(href)
              if (url)
                count += Number(
                  link.run(url.href, clean(text, 1024) || url.hostname, paths.at(-1) || '').changes,
                )
            }
            field = ''
          },
        },
        { decodeEntities: true },
      )
      parser.end(source)
      return count
    })
  }
  exportHtml(file: string) {
    const list = [
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
      '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
      '<TITLE>Vela</TITLE>',
      '<H1>Vela</H1>',
      '<DL><p>',
    ]
    const groups = new Map<string, Bookmark[]>([['', []]])
    for (const row of this.db.prepare('SELECT name FROM folders ORDER BY name').all())
      groups.set(String(row.name), [])
    for (const b of this.bookmarks()) groups.get(b.folder)?.push(b)
    for (const [folder, items] of groups) {
      if (folder) list.push('<DT><H3>' + escapeHtml(folder) + '</H3>', '<DL><p>')
      for (const b of items)
        list.push('<DT><A HREF="' + escapeHtml(b.url) + '">' + escapeHtml(b.title) + '</A>')
      if (folder) list.push('</DL><p>')
    }
    list.push('</DL><p>')
    writeFileSync(file, list.join('\r\n'), 'utf8')
  }

  note(id: number | undefined, text: string) {
    if (!String(text).trim()) throw new Error('Введите текст заметки.')
    if (text.length > 200000) throw new Error('Для одной заметки доступно 200 000 символов.')
    if (id) this.db.prepare('UPDATE notes SET text=?,time=? WHERE id=?').run(text, Date.now(), id)
    else this.db.prepare('INSERT INTO notes(text,time) VALUES(?,?)').run(text, Date.now())
  }
  removeNote(id: number) {
    this.db.prepare('DELETE FROM notes WHERE id=?').run(id)
  }

  recordDownload(d: Download) {
    this.db
      .prepare('INSERT OR REPLACE INTO downloads VALUES(?,?,?,?,?,?,?)')
      .run(d.id, d.name, d.path, d.state, d.received, d.total, d.time)
  }
  getDownload(id: string) {
    return this.db.prepare('SELECT * FROM downloads WHERE id=?').get(id) as Download | undefined
  }
  removeDownload(id: string) {
    this.db.prepare('DELETE FROM downloads WHERE id=?').run(id)
  }
  clearDownloads() {
    this.db.exec("DELETE FROM downloads WHERE state NOT IN ('progressing','paused')")
  }
  decision(origin: string, permission: string): boolean | undefined {
    const row = this.db
      .prepare('SELECT allow FROM permissions WHERE origin=? AND permission=?')
      .get(origin, permission)
    return row ? !!row.allow : undefined
  }
  setDecision(origin: string, permission: string, allow: boolean | null) {
    if (allow === null)
      this.db.prepare('DELETE FROM permissions WHERE origin=? AND permission=?').run(origin, permission)
    else
      this.db
        .prepare('INSERT OR REPLACE INTO permissions VALUES(?,?,?)')
        .run(origin, permission, Number(allow))
  }
  clearPermissions() {
    this.db.exec('DELETE FROM permissions')
  }

  data(query = ''): Library {
    const filter = clean(query, 1024).toLowerCase()
    const history = filter
      ? this.db
          .prepare(
            'SELECT id,url,title,time FROM visits WHERE instr(search,?) > 0 ORDER BY id DESC LIMIT 300',
          )
          .all(filter)
      : this.db.prepare('SELECT id,url,title,time FROM visits ORDER BY id DESC LIMIT 300').all()
    this.popular ??= this.db
      .prepare(
        `SELECT id,url,title,time FROM visits JOIN
      (SELECT max(id) AS latest, count(*) AS hits FROM visits GROUP BY host ORDER BY hits DESC, latest DESC LIMIT 6)
      ON id=latest ORDER BY hits DESC, id DESC`,
      )
      .all() as unknown as Visit[]
    return {
      bookmarks: this.bookmarks(),
      folders: this.db
        .prepare('SELECT name FROM folders ORDER BY name COLLATE NOCASE')
        .all()
        .map((r) => String(r.name)),
      notes: this.db.prepare('SELECT * FROM notes ORDER BY time DESC, id DESC').all() as Library['notes'],
      history: history as unknown as Visit[],
      frequent: this.popular,
      closed: this.db
        .prepare('SELECT tab FROM recent ORDER BY n DESC')
        .all()
        .map((r) => JSON.parse(String(r.tab)) as Tab),
      downloads: this.db.prepare('SELECT * FROM downloads ORDER BY time DESC').all() as unknown as Download[],
      permissions: this.db
        .prepare('SELECT * FROM permissions ORDER BY origin,permission')
        .all()
        .map((row) => ({
          origin: String(row.origin),
          permission: String(row.permission),
          allow: !!row.allow,
        })),
    }
  }
  close() {
    if (this.closed) return
    this.db.close()
    this.closed = true
  }
}
