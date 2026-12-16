// node test/storage.cjs
const { DatabaseSync } = require('node:sqlite') // Independent fixture writer for Vela 1.0 + Chromium databases.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = path.join(__dirname, '..')
const testDir = fs.mkdtempSync(path.join(root, '.storage-test-'))
const dbDir = path.join(testDir, 'profile-1')
function legacyProfile(dir) {
  fs.mkdirSync(dir)
  const db = new DatabaseSync(path.join(dir, 'vela.sqlite'))
  try {
    db.exec(`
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
      INSERT INTO meta VALUES('initialized','true'),('prefs','{"engine":"Bing","restore":"wrong","unknown":5,"googlePasskeys":true}'),
          ('windows','[{"active":"old","tabs":[{"id":"old","title":"Статья","url":"https://old.example/","pinned":true}]}]');
      INSERT INTO visits VALUES(12,'https://old.example/','Статья',2000,'old.example','статья https://old.example/');
      INSERT INTO folders VALUES('Архив');
      INSERT INTO bookmarks VALUES(9,'https://old.example/','Статья','Архив',1,0);
      INSERT INTO notes VALUES(4,'Старая заметка',77);
      INSERT INTO recent(id,tab) VALUES('old','{"id":"old","url":"https://old.example/","title":"Статья","pinned":true}'),('broken','{');
      INSERT INTO downloads VALUES('old','old.txt','','progressing',5,15,125);
      INSERT INTO permissions VALUES('https://old.example','media',0);`)
  } finally {
    db.close()
  }
}

async function run() {
  let s, other, memory, legacy
  const localAppData = process.env.LOCALAPPDATA
  try {
    process.env.LOCALAPPDATA = testDir
    const entry = path.join(testDir, 'store.cjs')
    require('esbuild').buildSync({
      entryPoints: [path.join(root, 'src/main/store.ts')],
      bundle: true,
      platform: 'node',
      outfile: entry,
    })
    const { Store } = require(entry)
    const legacyDir = path.join(testDir, 'профиль 1.0')
    legacyProfile(legacyDir)
    const legacyMarker = path.join(legacyDir, 'accounts.vault')
    fs.writeFileSync(legacyMarker, 'synthetic data', { flag: 'wx' })
    const oldWindow = new DatabaseSync(path.join(legacyDir, 'vela.sqlite'))
    const damaged = [
      {
        active: 'old',
        tabs: [{ id: 'old', title: 'Окно\ud83d', url: 'https://old.example/', pinned: true }],
      },
    ]
    oldWindow.prepare("INSERT INTO meta VALUES('tmp',?)").run(JSON.stringify(damaged))
    oldWindow.exec(
      "UPDATE meta SET value=(SELECT value FROM meta WHERE key='tmp') WHERE key='windows'; DELETE FROM meta WHERE key='tmp'",
    )
    oldWindow.close()
    legacy = new Store(legacyDir, false)
    assert.equal(legacy.session()[0].tabs[0].title, 'Окно�')
    legacy.saveSession([{ active: 'old', tabs: legacy.data().closed }])
    const initial = legacy.data()
    assert.equal(initial.bookmarks.length, 1)
    assert.deepEqual(initial.bookmarks[0], {
      id: 9,
      url: 'https://old.example/',
      title: 'Статья',
      folder: 'Архив',
      favorite: true,
      sidebar: false,
    })
    assert.equal(legacy.settings().engine, 'Bing')
    assert.equal(legacy.settings().restore, true)
    assert.equal(legacy.settings().autoCheckUpdates, true)
    assert.equal(legacy.settings().googlePasskeys, undefined)
    assert.equal(legacy.settings().allowPasskeys, false, 'Google-only preference cannot opt in every site')
    assert.equal(legacy.settings().downloadNotifications, true)
    assert.equal(fs.readFileSync(legacyMarker, 'utf8'), 'synthetic data')
    assert.equal(legacy.settings().unknown, undefined)
    assert.equal(legacy.settings().maxLiveTabs, 3)
    assert.equal(legacy.settings().sleepMinutes, 5)
    assert.deepEqual(legacy.history('СТАТЬЯ'), initial.history)
    assert.equal(initial.frequent[0].id, 12)
    assert.deepEqual(initial.closed, legacy.session()[0].tabs)
    assert.equal(initial.notes[0].text, 'Старая заметка')
    assert.equal(legacy.downloads()[0].state, 'interrupted')
    assert.equal(legacy.decision('https://old.example', 'media'), false)
    legacy.setDecision('https://old.example', 'media', null)
    assert.equal(legacy.decision('https://old.example', 'media'), undefined)
    console.log('PASS existing Vela 1.0 profile, missing preferences, partial JSON corruption and upgrade')

    const chromium = path.join(testDir, 'Google/Chrome/User Data/Profile 987654')
    fs.mkdirSync(chromium, { recursive: true })
    fs.writeFileSync(
      path.join(chromium, 'Bookmarks'),
      JSON.stringify({
        roots: {
          bookmark_bar: {
            name: 'Бар',
            children: [{ type: 'url', name: 'Импорт', url: 'https://import.example/' }],
          },
        },
      }),
    )
    const history = new DatabaseSync(path.join(chromium, 'History'))
    try {
      history.exec(`CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT);
      CREATE TABLE visits(url INTEGER, visit_time INTEGER);
      INSERT INTO urls VALUES(1,'https://old.example/past','Прошлое'),(2,'https://import.example/','Импорт');
      INSERT INTO visits VALUES(1,11644473601000000),(2,11644473600500000);`)
    } finally {
      history.close()
    }
    assert.deepEqual(await legacy.importBrowser('chrome:987654', true, true), { bookmarks: 1, history: 2 })
    assert.deepEqual(await legacy.importBrowser('chrome:987654', true, true), { bookmarks: 0, history: 0 })
    assert.deepEqual(
      legacy.history().map((v) => v.time),
      [2000, 1000, 500],
    )
    assert.equal(legacy.data().bookmarks.at(-1).folder, 'Бар')
    assert.deepEqual(
      legacy.data().frequent.map((v) => v.title),
      ['Статья', 'Импорт'],
    )
    console.log(
      'PASS Chromium fixture via async native import, deduplication, chronological order, updated frequent sites',
    )

    const incomplete = path.join(testDir, 'Google/Chrome/User Data/Profile 987655')
    fs.mkdirSync(incomplete)
    const partialUrl = 'https://partial.example/'
    fs.writeFileSync(
      path.join(incomplete, 'Bookmarks'),
      JSON.stringify({
        roots: {
          bookmark_bar: {
            name: 'Бар',
            children: [{ type: 'url', name: 'Доступная закладка', url: partialUrl }],
          },
        },
      }),
    )
    const incompleteHistory = new DatabaseSync(path.join(incomplete, 'History'))
    try {
      // A readable SQLite database with a Chromium urls table but no visits table.
      incompleteHistory.exec('CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT)')
    } finally {
      incompleteHistory.close()
    }
    const before = legacy.history()
    for (const bookmarks of [1, 0]) {
      assert.deepEqual(await legacy.importBrowser('chrome:987655', true, true), {
        bookmarks,
        history: 0,
        historyWarning: 'format',
      })
      assert.deepEqual(legacy.history(), before)
      assert.equal(legacy.data().bookmarks.filter((b) => b.url === partialUrl).length, 1)
    }
    console.log('PASS missing visits table preserves bookmarks and reports a warning even on repeat import')

    const brokenTitle = 'x'.repeat(255) + '\ud83d'
    const concurrent = legacy.importBrowser('chrome:987654', true, true)
    assert.throws(() => legacy.forgetMany([12]), /импорта/)
    assert.throws(() => legacy.bookmarkTabs('While importing', []), /импорта/)
    legacy.visit('https://concurrent.example/', brokenTitle)
    legacy.saveSession([{ active: 'stale', tabs: [] }])
    legacy.saveSession([
      { active: 'new', tabs: [{ id: 'new', title: brokenTitle, url: 'https://concurrent.example/' }] },
    ])
    legacy.addClosed({ id: 'concurrent', title: brokenTitle, url: 'https://concurrent.example/' })
    await concurrent
    assert.equal(legacy.history()[0].title, brokenTitle.toWellFormed())
    assert.equal(legacy.session()[0].active, 'new')
    assert.equal(legacy.session()[0].tabs[0].title, brokenTitle.toWellFormed())
    assert.equal(legacy.takeClosed('concurrent').title, brokenTitle.toWellFormed())
    const failed = legacy.importBrowser('chrome:123456', true, true)
    legacy.visit('https://failure.example/', 'Still saved')
    await assert.rejects(failed)
    assert.equal(legacy.history()[0].url, 'https://failure.example/')
    console.log('PASS pending writes during successful and failed imports, truncated Unicode in a title')

    const [original, imported] = legacy.historyForHost('OLD.EXAMPLE')
    assert.equal(original.id, 12)
    assert.equal(imported.time, 1000)
    const prior = legacy.data()
    for (const bad of [0, -1, 1.5, NaN, Infinity, '12', null, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => legacy.forgetMany([imported.id, bad]))
    }
    assert.throws(() => legacy.forgetMany(null))
    assert.throws(() => legacy.forgetMany([imported.id, , original.id]))
    assert.throws(() => legacy.forgetMany(Array(301).fill(original.id)))
    assert.equal(legacy.forgetMany([]), 0)
    assert.deepEqual(legacy.data(), prior)
    const local = prior.history[0]
    const selected = [local.id, imported.id, imported.id, Number.MAX_SAFE_INTEGER]
    assert.equal(legacy.forgetMany(selected), 2)
    assert.deepEqual(
      legacy.history(),
      prior.history.filter((v) => !selected.includes(v.id)),
    )
    assert.deepEqual(legacy.historyForHost('old.example'), [original])
    assert.deepEqual(legacy.data().bookmarks, prior.bookmarks)
    assert.deepEqual(legacy.data().closed, prior.closed)
    assert.equal(
      legacy.data().frequent.some((v) => selected.includes(v.id)),
      false,
    )
    assert.deepEqual(await legacy.importBrowser('chrome:987654', false, true), { bookmarks: 0, history: 1 })
    assert.equal(legacy.forgetMany(selected), 0)
    const reimported = legacy.historyForHost('old.example')[1]
    assert.equal(reimported.url, imported.url)
    assert.notEqual(reimported.id, imported.id)
    console.log('PASS atomic selection validation, mixed imported and local visits, stale IDs after reimport')

    s = new Store(dbDir, false)
    const seed = s.data().bookmarks
    assert.equal(seed.length, 6)
    assert.equal(seed.filter((row) => row.sidebar).length, 3)
    s.removeBookmark(seed[0].id)
    assert.ok(!fs.existsSync(path.join(dbDir, 'accounts.vault')))
    s.set({
      theme: 'light',
      autoCheckUpdates: false,
      allowPasskeys: true,
      downloadNotifications: false,
      restore: false,
      engine: 'Bing',
      sleepMinutes: 2,
      maxLiveTabs: 8,
      bogus: 'no',
    })
    s.set({ restore: 'oops!' })
    assert.equal(s.settings().restore, false)
    assert.equal(s.settings().bogus, undefined)
    const tab = { id: 'a', title: 'Статья о вёслах', url: 'https://site.example/news', pinned: true }
    const windows = [{ active: 'a', tabs: [tab] }]
    s.saveSession(windows)
    s.visit(tab.url, tab.title)
    s.visit('https://site.example/other', 'News')
    s.visit('https://other.example/news', 'Bitcoin')
    s.visit('file:///sensitive.txt', 'Private')
    assert.equal(s.data('ВЁСЛА').history[0].url, tab.url)
    assert.equal(s.data('bitCOin').history.length, 1)
    assert.equal(s.data('news').history.length, 3)
    assert.equal(s.data().frequent[0].title, 'News')
    assert.equal(s.data().history.length, 3)
    const prefs = {
      id: 'prefs',
      title: 'Настройки',
      internal: 'settings',
      section: 'privacy',
      url: '',
      pinned: false,
    }
    s.addClosed(prefs)
    s.addClosed(tab)
    assert.deepEqual(s.takeClosed('prefs'), prefs)
    assert.equal(s.takeClosed('prefs'), undefined)
    s.addClosed({ ...tab, id: 'b' })
    assert.equal(s.takeClosed().id, 'b')
    s.forget(s.data().history[0].id)
    s.note(undefined, 'Один')
    s.note(s.data().notes[0].id, 'Два')
    s.bookmark({ title: 'Hi <A & B>', url: tab.url, favorite: true, sidebar: true, folder: 'A & B' })
    assert.throws(() => s.bookmark({ title: 'Bad', url: 'javascript:alert(1)' }))
    assert.throws(() => s.bookmark({ ...s.data().bookmarks.at(-1), folder: 'rollback', url: seed[1].url }))
    assert.ok(!s.data().folders.includes('rollback'))
    s.setDecision('https://site.example', 'media', false)
    s.recordDownload({
      id: '1',
      name: 'file.txt',
      path: '',
      state: 'paused',
      received: 10,
      total: 20,
      time: Date.now(),
    })
    s.clearDownloads()
    assert.equal(s.getDownload('1').state, 'paused')
    assert.deepEqual(s.downloads(), s.data().downloads)
    assert.deepEqual(s.history('ВЁСЛА'), s.data('ВЁСЛА').history)
    s.close()
    s = new Store(dbDir, false)
    assert.equal(
      s.data().bookmarks.some((b) => b.url === seed[0].url),
      false,
    )
    assert.deepEqual(s.session(), windows)
    assert.equal(s.settings().engine, 'Bing')
    assert.equal(s.settings().theme, 'light')
    assert.equal(s.settings().autoCheckUpdates, false)
    assert.equal(s.settings().allowPasskeys, true)
    assert.equal(s.settings().sleepMinutes, 2)
    assert.equal(s.settings().maxLiveTabs, 8)
    assert.equal(s.settings().downloadNotifications, false)
    console.log('PASS update preference persisted, old marker unchanged, new profile has no vault')
    assert.equal(s.data().history.length, 2)
    assert.equal(s.data().notes[0].text, 'Два')
    assert.equal(s.data().downloads[0].state, 'interrupted')
    assert.equal(s.decision('https://site.example', 'media'), false)
    assert.equal(s.data().closed[0].url, tab.url)
    console.log(
      'PASS SQLite persistence, Russian search, recent tabs, notes, permission and interrupted transfers',
    )
    other = new Store(path.join(testDir, 'profile-2'), false)
    assert.equal(other.settings().allowPasskeys, false)
    assert.equal(other.data().history.length, 0)
    assert.equal(other.data().notes.length, 0)
    assert.deepEqual(other.session(), [])
    other.visit('https://sub.site.example/', 'site.example')
    other.visit('https://other.example/site.example', 'site.example')
    other.visit('https://site.example:8443/path', 'First')
    other.visit('https://site.example:8443/path', 'Second')
    const matching = other.historyForHost('SITE.EXAMPLE')
    assert.deepEqual(
      matching.map((v) => v.title),
      ['Second', 'First'],
    )
    assert.equal(other.forgetMany([matching[0].id, matching[0].id]), 1)
    assert.deepEqual(other.historyForHost('site.example'), [matching[1]])
    assert.equal(other.history().length, 3)
    assert.equal(s.history().length, 2)
    console.log('PASS exact hostname filter and independent deletion of repeated visits to one URL')
    const exported = path.join(testDir, 'export.html')
    s.exportHtml(exported)
    assert.ok(fs.readFileSync(exported, 'utf8').includes('Hi &lt;A &amp; B&gt;'))
    assert.equal(other.importHtml(exported), 1)
    assert.equal(other.importHtml(exported), 0)
    assert.equal(other.data().bookmarks.at(-1).folder, 'A & B')
    other.removeFolder('A & B')
    assert.equal(other.data().bookmarks.at(-1).folder, '')
    const input = path.join(testDir, 'import.html')
    fs.writeFileSync(
      input,
      '<DL><p><DT><H3>Работа</H3><DL><p><DT><H3>Важное</H3><DL><p><DT><A HREF="https://read.example/">Читать</A><DT><A HREF="data:text/plain,example">ignore</A></DL></DL></DL>',
    )
    assert.equal(other.importHtml(input), 1)
    assert.equal(other.data().bookmarks.at(-1).folder, 'Работа / Важное')
    fs.writeFileSync(
      input,
      '<DL><script><A HREF="https://ignore.example/">ignored</A></script><DT><A HREF="https://user:pw@safe.example?a=1&amp;b=2">A &amp; B</A></DL>',
    )
    assert.equal(other.importHtml(input), 1)
    assert.equal(other.data().bookmarks.at(-1).url, 'https://safe.example/?a=1&b=2')
    assert.equal(other.data().bookmarks.at(-1).title, 'A & B')
    fs.writeFileSync(input, '<A HREF="https://rollback.example/">Rollback</A>' + '<DL>'.repeat(257))
    assert.throws(() => other.importHtml(input))
    assert.ok(!other.data().bookmarks.some((b) => b.url === 'https://rollback.example/'))
    console.log(
      'PASS profile separation, folder rollback, safe HTML bookmark import, deduplication and export',
    )
    const previous = s.data().bookmarks
    const group = [
      { url: tab.url, title: 'Do not rename' },
      { url: 'https://GROUP.example:443', title: 'First' },
      { url: 'https://group.example/', title: 'Duplicate' },
      { url: 'http://group.example/page', title: '' },
      { url: 'vela://settings/', title: 'Settings' },
      { url: 'file:///local.pdf', title: 'Local' },
    ]
    for (const name of ['', '  ', '🪁'.repeat(121)]) assert.throws(() => s.bookmarkTabs(name, group))
    assert.equal(s.bookmarkTabs('  Вкладки  ', group), 2)
    const saved = s.data()
    assert.deepEqual(saved.bookmarks.slice(0, previous.length), previous)
    assert.deepEqual(
      saved.bookmarks.slice(previous.length).map(({ id, ...item }) => item),
      [
        { url: 'https://group.example/', title: 'First', folder: 'Вкладки', favorite: false, sidebar: false },
        {
          url: 'http://group.example/page',
          title: 'group.example',
          folder: 'Вкладки',
          favorite: false,
          sidebar: false,
        },
      ],
    )
    assert.equal(s.bookmarkTabs('Пустая', group), 0)
    assert.equal(s.bookmarkTabs('Пустая', []), 0)
    assert.deepEqual(s.data(), saved)
    assert.equal(s.bookmarkTabs('Вкладки', [{ url: 'https://another.example/', title: 'Next' }]), 1)
    assert.deepEqual(s.data().folders, saved.folders)
    assert.throws(() =>
      s.bookmarkTabs('Rollback', [{ url: 'https://rollback.example/', title: 'New' }, null]),
    )
    assert.ok(!s.data().folders.includes('Rollback'))
    assert.ok(!s.data().bookmarks.some((item) => item.url === 'https://rollback.example/'))
    console.log(
      'PASS saving tabs to new and existing folders, preserving previous bookmarks and rolling back errors',
    )
    const privateDir = path.join(testDir, 'private')
    memory = new Store(privateDir, true)
    memory.visit(tab.url, tab.title)
    memory.addClosed(tab)
    memory.saveSession(windows)
    memory.note(undefined, 'private note')
    assert.equal(memory.data().history.length, 0)
    assert.equal(memory.data().closed.length, 0)
    assert.deepEqual(memory.session(), [])
    await assert.rejects(memory.importBrowser('chrome:987654', true, true))
    memory.close()
    assert.equal(fs.existsSync(privateDir), false)
    s.clearHistory()
    s.clearDownloads()
    s.clearPermissions()
    assert.equal(s.data().history.length, 0)
    assert.equal(s.data().closed.length, 0)
    assert.equal(s.data().downloads.length, 0)
    assert.equal(s.data().permissions.length, 0)
    assert.deepEqual(s.session(), [])
    assert.equal(s.data().notes.length, 1)
    console.log('PASS in-memory private mode and selective data clearing')
  } finally {
    if (localAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = localAppData
    legacy?.close()
    s?.close()
    other?.close()
    memory?.close()
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 5 })
  }
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
