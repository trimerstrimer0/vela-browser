// Run with node test/shell.cjs after building. The first two Electron processes
// share a disposable profile. Import tests have a separate, clean Vela profile.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const firstVisit = Date.UTC(2026, 0, 15, 12)

function createFixtures(local, origin) {
  const { DatabaseSync } = require('node:sqlite')
  const chrome = path.join(local, 'Google/Chrome/User Data/Default')
  const yandex = path.join(local, 'Yandex/YandexBrowser/User Data/Profile 2')
  for (const [folder, name, slug] of [
    [chrome, 'Макеты', '/layout'],
    [yandex, 'Палитра', '/palette'],
  ]) {
    fs.mkdirSync(folder, { recursive: true })
    const link = { type: 'url', name, url: origin + slug }
    const group = { type: 'folder', name: 'Проекты', children: [link] }
    const bar = { type: 'folder', name: 'Панель', children: [group] }
    fs.writeFileSync(path.join(folder, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: bar } }))
  }
  // The Chrome fixture only blocks third-party cookies in private windows.
  fs.writeFileSync(path.join(chrome, 'Preferences'), JSON.stringify({ profile: { cookie_controls_mode: 2 } }))
  // Yandex deliberately has bookmarks only. All links used for navigation are local.
  const db = new DatabaseSync(path.join(chrome, 'History'))
  try {
    db.exec(
      'CREATE TABLE urls(id INTEGER PRIMARY KEY,url TEXT,title TEXT); CREATE TABLE visits(url INTEGER,visit_time INTEGER)',
    )
    const page = db.prepare('INSERT INTO urls VALUES(?,?,?)')
    const visit = db.prepare('INSERT INTO visits VALUES(?,?)')
    const rows = [
      [origin + '/journal', 'Студия · Журнал'],
      [origin + '/library', 'Студия · Библиотека'],
      ['https://www.figma.com/community', 'Дизайн-системы в Figma Community'],
      ['https://ru.wikipedia.org/wiki/Design', 'Дизайн — Википедия'],
      ['https://github.com/topics/design', 'Дизайн интерфейсов на GitHub'],
    ]
    for (const [id, [url, title]] of rows.entries()) {
      page.run(id + 1, url, title)
      visit.run(id + 1, BigInt(firstVisit + id * 60000) * 1000n + 11644473600000000n)
    }
  } finally {
    db.close()
  }
}

async function until(test, description, timeout = 12000) {
  const end = Date.now() + timeout
  do {
    const result = await test()
    if (result) return result
    await delay(40)
  } while (Date.now() < end)
  throw new Error('Timed out waiting for ' + description)
}

async function launch() {
  const root = path.resolve(__dirname, '..')
  assert.ok(fs.existsSync(path.join(root, 'dist/main.cjs')), 'Build Vela before running the shell test')
  const dir = fs.mkdtempSync(path.join(root, '.shell-test-'))
  const server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico') return res.writeHead(204).end()
    const title = {
      '/overview': 'Vela Test Article',
      '/second': 'Second article',
      '/private': 'Private article',
      '/journal': 'Студия · Журнал',
      '/library': 'Студия · Библиотека',
    }[req.url]
    if (!title) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(
      '<!doctype html><title>' +
        title +
        '</title><article><h1>' +
        title +
        '</h1><p>Local test document</p></article>',
    )
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    const local = path.join(dir, 'browser-fixtures')
    createFixtures(local, origin)
    const legacy = path.join(dir, 'features', 'Profiles', 'default', 'accounts.vault')
    fs.mkdirSync(path.dirname(legacy), { recursive: true })
    fs.writeFileSync(legacy, 'untouched synthetic marker', { flag: 'wx' })
    // Keep Electron's reported app name and version consistent with a regular launch.
    const { name, productName, version } = require('../package.json')
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name, productName, version, main: 'entry.cjs' }),
    )
    fs.writeFileSync(path.join(dir, 'entry.cjs'), 'require(' + JSON.stringify(__filename) + ')')
    const phases = process.argv.includes('--features') ? ['features'] : ['initial', 'restored', 'features']
    for (const phase of phases) {
      const child = spawn(require('electron'), [dir, dir, phase], {
        stdio: 'inherit',
        timeout: 65000,
        env: { ...process.env, VELA_TEST_ORIGIN: origin, LOCALAPPDATA: local },
      })
      const [code, signal] = await once(child, 'close')
      assert.equal(code, 0, 'Electron failed during ' + phase + (signal ? ' (' + signal + ')' : ''))
      assert.ok(
        fs.existsSync(path.join(dir, phase + '.passed')),
        'Electron exited before completing ' + phase,
      )
    }
    assert.equal(fs.readFileSync(legacy, 'utf8'), 'untouched synthetic marker')
    console.log('Shell integration passed (' + phases.join(', ') + ').')
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
}

if (!process.versions.electron) {
  launch().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
} else {
  const { app, BrowserWindow, screen } = require('electron')
  const [dir, phase] = process.argv.slice(2)
  assert.equal(process.env.LOCALAPPDATA, path.join(dir, 'browser-fixtures'), 'Refusing to scan real profiles')
  const data = phase === 'features' ? path.join(dir, 'features') : dir
  const origin = process.env.VELA_TEST_ORIGIN
  const article = origin + '/overview',
    second = origin + '/second',
    secret = origin + '/private'
  app.setPath('userData', data)
  app.setPath('sessionData', data)
  app.disableHardwareAcceleration()
  const uiErrors = []
  app.on('web-contents-created', (_, contents) => {
    contents.on('console-message', (details) => {
      if (details.level === 'error' && contents.getURL().startsWith('vela://app/')) {
        uiErrors.push(details.message)
        console.error('Renderer error', details.message)
      }
    })
  })
  require('../dist/main.cjs')

  const evaluate = (w, script) => w.webContents.executeJavaScript(script)
  const request = (w, name, arg) =>
    evaluate(w, 'window.vela.request(' + JSON.stringify(name) + ',' + JSON.stringify(arg) + ')')
  const state = (w) => request(w, 'init')
  const action = (w, name) => {
    w.webContents.focus()
    w.webContents.send('vela:event', 'action', name)
  }
  const click = (w, selector, i = 0) =>
    evaluate(w, 'document.querySelectorAll(' + JSON.stringify(selector) + ')[' + i + '].click()')
  const rendered = (w, selector) =>
    until(
      () =>
        evaluate(w, '!!document.querySelector(' + JSON.stringify(selector) + ')?.getClientRects().length'),
      selector,
    )
  const absent = (w, selector) =>
    until(
      () => evaluate(w, '!document.querySelector(' + JSON.stringify(selector) + ')'),
      'removal of ' + selector,
    )
  async function ready(exclude) {
    const w = await until(
      () =>
        BrowserWindow.getAllWindows().find(
          (w) =>
            w !== exclude &&
            w.webContents.getURL() === 'vela://app/index.html' &&
            !w.webContents.isLoadingMainFrame(),
        ),
      'Vela window',
    )
    await rendered(w, '.shell')
    assert.equal(await evaluate(w, 'typeof window.vela?.request'), 'function')
    return w
  }
  async function input(w, selector, value) {
    await rendered(w, selector)
    await evaluate(
      w,
      '(() => {const el=document.querySelector(' +
        JSON.stringify(selector) +
        '); el.focus();' +
        'Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,' +
        JSON.stringify(value) +
        ');' +
        'el.dispatchEvent(new Event("input", {bubbles:true}))})()',
    )
  }
  async function submit(w, url) {
    w.webContents.focus()
    await input(w, '.omnibox input', url)
    await evaluate(w, 'document.querySelector(".omnibox input").form.requestSubmit()')
    return visiblePage(w, url)
  }
  async function visiblePage(w, url) {
    await rendered(w, '.site-frame')
    const view = await until(
      () =>
        w.contentView.children.find(
          (v) =>
            v.webContents?.getURL() === url &&
            !v.webContents.isLoadingMainFrame() &&
            v.getVisible() &&
            v.getBounds().width > 150,
        ),
      'visible Chromium view for ' + url,
    )
    await until(async () => {
      const size = await evaluate(w, 'document.querySelector(".site-frame").getBoundingClientRect().toJSON()')
      const bounds = view.getBounds()
      return ['x', 'y', 'width', 'height'].every((k) => Math.abs(size[k] - bounds[k]) <= 2)
    }, 'native view aligned with .site-frame')
    assert.equal(await view.webContents.executeJavaScript('typeof window.vela'), 'undefined')
    return view
  }
  async function preview(w, name) {
    if (!process.env.VELA_PREVIEWS) return
    const folder = path.resolve(process.env.VELA_PREVIEWS)
    fs.mkdirSync(folder, { recursive: true })
    await evaluate(w, 'document.fonts.ready.then(() => true)')
    await delay(550)
    const image = await w.webContents.capturePage()
    assert.ok(!image.isEmpty())
    fs.writeFileSync(path.join(folder, name + '.png'), image.toPNG())
  }
  async function choose(w, selector, value) {
    await rendered(w, selector)
    await evaluate(
      w,
      '(() => { const el = document.querySelector(' +
        JSON.stringify(selector) +
        '); el.value=' +
        JSON.stringify(value) +
        '; el.dispatchEvent(new Event("change",{bubbles:true})) })()',
    )
  }
  async function settingsTab(w, section, id) {
    await rendered(w, '.settings-slot .vp-settings')
    const current = await until(async () => {
      const s = await state(w)
      const settings = s.tabs.filter((tab) => tab.internal === 'settings')
      return (
        settings.length === 1 && settings[0].id === s.active && settings[0].section === section && settings[0]
      )
    }, 'one active settings tab for ' + section)
    if (id) assert.equal(current.id, id, 'Reuse the existing settings tab')
    assert.equal(await evaluate(w, 'document.querySelectorAll(".tab").length'), 2)
    return current.id
  }
  async function closeSettings(w, id) {
    await click(w, '.vp-close')
    await absent(w, '.vp-settings')
    const s = await state(w)
    assert.equal(s.active, id, 'Close settings and return to the previous tab')
    assert.equal(s.tabs.length, 1)
    assert.ok(!s.tabs[0].internal)
  }
  async function importProfiles(w, external) {
    const sources = 'select.vp-import-source'
    const bookmarks = '.vp-import input[name="bookmarks"]'
    const history = '.vp-import input[name="history"]'
    const manager = '.vp-import-dialog input[name="passwordManager"]'
    const preference = '.vp-import-dialog input[name="cookiePreference"]'
    const review = async () => {
      const source = await evaluate(
        w,
        'document.querySelector(".vp-import-source").selectedOptions[0].textContent',
      )
      const types = await evaluate(
        w,
        'Array.from(document.querySelectorAll(".vp-import-types input:checked"), el => el.parentElement.textContent.trim())',
      )
      await click(w, '.vp-import-run')
      await rendered(w, '.vp-import-dialog[open] .vp-import-cancel:focus')
      await rendered(w, '.vp-import-confirm:enabled')
      await rendered(w, manager + ':not(:checked)')
      await rendered(w, preference + ':not(:checked)')
      assert.deepEqual(
        await evaluate(
          w,
          'Array.from(document.querySelectorAll(".vp-import-profiles dd"), el => el.textContent.trim())',
        ),
        [source, 'Vela · ' + (await state(w)).profile.name],
      )
      assert.deepEqual(
        await evaluate(
          w,
          'Array.from(document.querySelectorAll(".vp-import-categories li"), el => el.textContent.trim())',
        ),
        types,
      )
    }
    const run = async (result, options = []) => {
      await review()
      for (const selector of options) await click(w, selector)
      await click(w, '.vp-import-confirm')
      await absent(w, '.vp-import-dialog')
      await until(
        () =>
          evaluate(
            w,
            'document.querySelector(".vp-import-result")?.textContent.includes(' +
              JSON.stringify(result) +
              ')',
          ),
        result,
      )
    }
    await rendered(w, '.vp-import-scan')
    await absent(w, sources)
    await click(w, '.vp-import-scan')
    await rendered(w, sources)
    assert.deepEqual(
      await evaluate(w, 'Array.from(document.querySelectorAll(".vp-import-source option"), el => el.value)'),
      ['chrome:default', 'yandex:2'],
    )
    await rendered(w, bookmarks + ':checked:enabled')
    await rendered(w, history + ':checked:enabled')
    await evaluate(w, 'document.querySelector(".vp-import").scrollIntoView({block:"nearest"})')
    await preview(w, 'import')
    const before = await state(w)
    await review()
    await click(w, manager)
    await click(w, preference)
    await click(w, '.vp-import-cancel')
    await absent(w, '.vp-import-dialog')
    await rendered(w, '.vp-import-run:focus')
    assert.deepEqual((await state(w)).library, before.library)
    assert.equal((await state(w)).settings.blockCookies, before.settings.blockCookies)
    assert.deepEqual(external, [])
    await click(w, history)
    await click(w, bookmarks)
    await rendered(w, '.vp-import-run:disabled')
    await click(w, bookmarks)
    await run('Добавлено закладок — 1, посещений — 0')
    const library = (await state(w)).library
    assert.equal((await state(w)).settings.blockCookies, true, 'No opt-in keeps the default')
    assert.deepEqual(external, [])
    assert.equal(library.history.length, 0)
    assert.ok(library.folders.includes('Панель / Проекты'))
    assert.ok(library.bookmarks.some((b) => b.url === origin + '/layout' && b.folder === 'Панель / Проекты'))
    await click(w, history)
    await click(w, bookmarks)
    await run('Добавлено закладок — 0, посещений — 5', [manager, preference])
    assert.equal((await state(w)).settings.blockCookies, false)
    assert.deepEqual(external, ['https://passwords.google.com/'])
    await click(w, bookmarks)
    await run('Новых записей нет')
    const rows = await request(w, 'history', 'Студия')
    assert.deepEqual(
      rows.map((row) => [row.url, row.time]),
      [
        [origin + '/library', firstVisit + 60000],
        [origin + '/journal', firstVisit],
      ],
    )
    await choose(w, sources, 'yandex:2')
    await rendered(w, history + ':disabled:not(:checked)')
    await rendered(w, bookmarks + ':enabled:checked')
    await run('Добавлено закладок — 1, посещений — 0', [preference])
    assert.equal(
      (await state(w)).settings.blockCookies,
      true,
      'Explicit blocking without a source preference',
    )
    const after = (await state(w)).library
    assert.equal(after.history.length, 5)
    assert.ok(after.bookmarks.some((b) => b.url === origin + '/palette' && b.title === 'Палитра'))
    const yandexHistory = path.join(
      process.env.LOCALAPPDATA,
      'Yandex/YandexBrowser/User Data/Profile 2/History',
    )
    fs.writeFileSync(yandexHistory, 'incompatible fixture')
    await click(w, '.vp-import-scan')
    await rendered(w, history + ':checked:enabled')
    await run('История не импортирована')
    await rendered(w, '.vp-import-result[data-warning="true"]')
    assert.equal((await state(w)).library.history.length, 5)
    assert.deepEqual(external, ['https://passwords.google.com/'])
    console.log(
      'Chrome and Yandex fixture import, folder paths, type selection, visit times and duplicates passed.',
    )
  }
  function key(w, keyCode, modifiers = []) {
    w.focus()
    w.webContents.focus()
    for (const type of ['keyDown', 'keyUp']) w.webContents.sendInputEvent({ type, keyCode, modifiers })
  }
  async function suggestionNavigation(w) {
    const home = '.start-search input',
      bar = '.omnibox input'
    const option = '.suggestions [role=option]'
    const journal = origin + '/journal',
      library = origin + '/library'
    const byUrl = (url) => option + '[title="' + url + '"]'
    w.focus()
    w.webContents.focus()
    await input(w, home, 'дизайн')
    await rendered(w, '.start-search ' + option + ':nth-child(3)')
    key(w, 'Down')
    await rendered(w, option + '[aria-selected=true]')
    await rendered(w, '.suggest-icon svg')
    await preview(w, 'suggestions')
    assert.equal(
      await evaluate(w, 'document.querySelector(".start-search input").ariaExpanded'),
      'true',
      'Suggestions must remain open while the query has focus',
    )
    key(w, 'Escape')
    await absent(w, '.suggestions')
    await input(w, home, 'Студия')
    await rendered(w, '.start-search ' + byUrl(journal))
    const point = await evaluate(
      w,
      '(() => { const el=document.querySelector(' +
        JSON.stringify(byUrl(journal)) +
        ');' +
        'const b=el.getBoundingClientRect(), x=Math.floor(b.left+b.width/2), y=Math.floor(b.top+b.height/2);' +
        'return el.contains(document.elementFromPoint(x,y)) ? {x,y} : null })()',
    )
    assert.ok(point, 'Home suggestions must be clickable')
    for (const type of ['mouseDown', 'mouseUp'])
      w.webContents.sendInputEvent({ type, button: 'left', ...point, clickCount: 1 })
    const view = await visiblePage(w, journal)
    await absent(w, '.suggestions')
    w.webContents.focus()
    await input(w, bar, 'Студия')
    await rendered(w, '.omnibox ' + byUrl(library))
    await until(async () => {
      const bottom = await evaluate(
        w,
        'document.querySelector(".omnibox .suggestions").getBoundingClientRect().bottom',
      )
      return !view.getVisible() || view.getBounds().y >= bottom - 1
    }, 'suggestions visible above the native Chromium surface')
    key(w, 'Down')
    await rendered(w, option + ':first-child[aria-selected=true]')
    key(w, 'Up')
    await rendered(w, option + ':last-child[aria-selected=true]')
    if (
      !(await evaluate(
        w,
        'document.querySelector(' + JSON.stringify(byUrl(library)) + ').ariaSelected === "true"',
      ))
    )
      key(w, 'Down')
    await rendered(w, byUrl(library) + '[aria-selected=true]')
    key(w, 'Enter')
    await absent(w, '.suggestions')
    const active = await visiblePage(w, library)
    console.log('Home and omnibox suggestions, mouse navigation, Escape, arrow keys and Enter passed.')
    return active
  }
  async function checkAccountLinks(w, id, external) {
    await settingsTab(w, 'profiles', id)
    await absent(w, '.vp-settings nav button[title="Пароли и аккаунты"]')
    const ses = require('electron').session.fromPartition('persist:vela-default')
    ses.protocol.handle(
      'https',
      () => new Response('<title>Account fixture</title>', { headers: { 'Content-Type': 'text/html' } }),
    )
    try {
      const google = 'https://myaccount.google.com/'
      await rendered(w, '.vp-accounts button')
      await click(w, '.vp-accounts button', 0)
      await until(() => external.length === 1, 'Google account opened externally')
      assert.deepEqual(external, [google])
      await settingsTab(w, 'profiles', id)
      await click(w, '.vp-accounts button', 1)
      await visiblePage(w, 'https://id.yandex.ru/')
      await absent(w, '.google-login')
      await request(w, 'close')
      await request(w, 'select', id)
      await settingsTab(w, 'profiles', id)
      const login = 'https://accounts.google.com/signin?fixture=local'
      await request(w, 'open', login)
      await visiblePage(w, login)
      await rendered(w, '.google-login button')
      await click(w, '.google-login button')
      await until(() => external.length === 2, 'Google sign-in hint opened externally')
      assert.deepEqual(external, [google, google], 'Only the fixed account URL leaves Vela')
      await click(w, '.google-login button[title="Скрыть подсказку"]')
      await absent(w, '.google-login')
      await request(w, 'close')
      await request(w, 'select', id)
      await settingsTab(w, 'profiles', id)
    } finally {
      ses.protocol.unhandle('https')
    }
    console.log('Fixed external Google links and in-app Yandex tab passed with local fixtures.')
  }
  async function features(w) {
    const { width, height } = screen.getDisplayMatching(w.getBounds()).workAreaSize
    w.setContentSize(Math.min(1392, width), Math.min(900, height))
    w.center()
    await rendered(w, '.home-page')
    const start = await state(w)
    assert.equal(start.tabs.length, 1)
    assert.equal(start.library.history.length, 0)
    w.focus()
    w.webContents.focus()
    await until(() => w.isFocused(), 'focused shell')
    const prefs = w.webContents.getLastWebPreferences()
    for (const key of ['sandbox', 'contextIsolation', 'webSecurity']) assert.equal(prefs[key], true, key)
    for (const key of [
      'nodeIntegration',
      'nodeIntegrationInWorker',
      'nodeIntegrationInSubFrames',
      'webviewTag',
      'allowRunningInsecureContent',
    ])
      assert.equal(prefs[key], false, key)
    await assert.rejects(
      w.webContents.session.fetch(origin + '/shell-blocked'),
      /ERR_BLOCKED_BY_CLIENT|ERR_ABORTED|Failed to fetch/i,
    )
    assert.deepEqual(await request(w, 'browserProfiles'), [])
    const args = { profile: 'chrome:default', bookmarks: true, history: true }
    assert.match((await request(w, 'prepareImport', args)).error, /Профили/)
    await click(w, '.rail button[title="Настройки"]')
    const id = await settingsTab(w, 'appearance')
    await click(w, '.vp-settings nav button[title="Профили"]')
    await settingsTab(w, 'profiles', id)
    const { shell } = require('electron')
    const original = shell.openExternal
    const external = []
    const stub = async (url) => {
      external.push(url)
    }
    shell.openExternal = stub
    try {
      assert.equal(shell.openExternal, stub, 'Refusing to launch an external browser in the test')
      const before = (await state(w)).library
      const review = await request(w, 'prepareImport', args)
      assert.ok(typeof review.ticket === 'string' && review.ticket.length > 0)
      assert.equal(review.browser, 'Google Chrome')
      assert.equal(review.destination, start.profile.name)
      assert.equal(review.bookmarks, true)
      assert.equal(review.history, true)
      assert.equal(review.blockThirdParty, false)
      await request(w, 'cancelImport', { ticket: review.ticket })
      const stale = await request(w, 'importBrowser', {
        ticket: review.ticket,
        passwordManager: true,
        cookiePreference: true,
      })
      assert.ok(stale.error, 'A cancelled review cannot be confirmed')
      assert.deepEqual((await state(w)).library, before)
      assert.deepEqual(external, [])
      await importProfiles(w, external)
      external.length = 0
      await checkAccountLinks(w, id, external)
    } finally {
      shell.openExternal = original
    }
    // Return to another tab, then open settings again through the home shortcut.
    await click(w, '.tab', 0)
    await rendered(w, '.home-page')
    await click(w, '.customize')
    await settingsTab(w, 'home', id)
    await closeSettings(w, start.active)
    await rendered(w, '.home-page')
    const active = await suggestionNavigation(w)
    const previous = (await state(w)).active
    await click(w, '.rail button[title="Настройки"]')
    await rendered(w, '.vp-settings')
    await click(w, '.vp-settings nav button[title="Поисковая система"]')
    const settings = await settingsTab(w, 'search')
    await choose(w, '.vp-content select:has(option[value="popular"])', 'recent')
    await until(async () => (await state(w)).settings.suggestions === 'recent', 'recent suggestions')
    assert.equal((await request(w, 'suggest', 'Студия'))[0].url, origin + '/library')
    await choose(w, '.vp-content select:has(option[value="popular"])', 'off')
    await until(async () => (await state(w)).settings.suggestions === 'off', 'disable suggestions')
    assert.deepEqual(await request(w, 'suggest', 'Студия'), [])
    await click(w, '.vp-settings nav button[title="Вкладки"]')
    await settingsTab(w, 'tabs', settings)
    await rendered(w, '.vp-reclaim:enabled')
    const oldPage = active.webContents
    await click(w, '.vp-reclaim')
    await until(
      async () => (await state(w)).tabs.find((tab) => tab.id === previous)?.sleeping && oldPage.isDestroyed(),
      'manual memory release and destruction of the background renderer',
    )
    await rendered(w, '.tab.asleep')
    await preview(w, 'memory')
    await closeSettings(w, previous)
    const reloaded = await visiblePage(w, origin + '/library')
    assert.notEqual(reloaded.webContents, oldPage)
    assert.equal((await state(w)).tabs[0].sleeping, false)
    await request(w, 'back')
    await visiblePage(w, origin + '/journal')
    w.webContents.focus()
    for (const inputSelector of ['.omnibox input', '.start-search input']) {
      if (inputSelector === '.start-search input') await click(w, '.new-tab')
      await input(w, inputSelector, 'Студия')
      await delay(300)
      assert.equal(await evaluate(w, 'document.querySelector(".suggestions")'), null)
    }
    console.log(
      'Single settings tab, return to previous tab, sleeping and waking with history, suggestions off passed.',
    )
    await desktopControls(w)
  }
  async function searchTabs(w, query) {
    key(w, 'A', ['control', 'shift'])
    await input(w, '.palette input', query)
    await rendered(w, '.palette .picked')
    key(w, 'Enter')
    await absent(w, '.palette')
  }
  async function checkSearchCopy(w, before, source) {
    const after = await until(
      async () => {
        const s = await state(w)
        return s.tabs.length > before.tabs.length && s
      },
      'a new tab for ' + (source.url || source.section),
    )
    assert.equal(after.tabs.length, before.tabs.length + 1)
    assert.ok(!before.tabs.some((tab) => tab.id === after.active), 'The copy has a fresh active id')
    const destination = ({ url, internal, section }) => ({ url, internal, section })
    for (const id of [source.id, after.active]) {
      const tab = after.tabs.find((item) => item.id === id)
      assert.ok(tab, 'Both the original and the copy must exist')
      assert.deepEqual(destination(tab), destination(source))
    }
    if (source.url) await visiblePage(w, source.url)
    await until(
      () => evaluate(w, 'document.querySelectorAll(".tab").length === ' + after.tabs.length),
      'rendered search copy',
    )
    await request(w, 'close', after.active)
    const remaining = await state(w)
    assert.deepEqual(
      remaining.tabs.map((tab) => tab.id),
      before.tabs.map((tab) => tab.id),
    )
    await until(
      () => evaluate(w, 'document.querySelectorAll(".tab").length === ' + before.tabs.length),
      'closed search copy',
    )
  }
  async function desktopControls(w) {
    const { dialog } = require('electron')
    const beforeSearch = await state(w)
    const journal = beforeSearch.tabs.find((tab) => tab.url === origin + '/journal')
    assert.ok(journal && journal.id !== beforeSearch.active)
    await searchTabs(w, '/journal')
    await checkSearchCopy(w, beforeSearch, journal)
    await request(w, 'select', journal.id)
    const v = await visiblePage(w, journal.url)
    const beforeRepeat = await state(w)
    await input(w, '.omnibox input', journal.url)
    await evaluate(w, 'document.querySelector(".omnibox input").form.requestSubmit()')
    await checkSearchCopy(w, beforeRepeat, journal)
    await request(w, 'select', journal.id)
    assert.equal(await visiblePage(w, journal.url), v)
    w.focus()
    v.webContents.focus()
    for (const type of ['keyDown', 'keyUp'])
      v.webContents.sendInputEvent({ type, keyCode: 'L', modifiers: ['control'] })
    await rendered(w, '.omnibox input:focus')
    await until(
      () =>
        evaluate(
          w,
          'document.querySelector(".omnibox input").selectionEnd === document.querySelector(".omnibox input").value.length',
        ),
      'selected address from site',
    )
    key(w, 'Escape')
    await until(() => v.webContents.isFocused(), 'focus returned from address field')
    key(w, 'F', ['control'])
    await rendered(w, '.find input:focus')
    key(w, 'Escape')
    await until(() => v.webContents.isFocused(), 'focus returned from page search')
    key(w, 'A', ['control', 'shift'])
    await rendered(w, '.palette input:focus')
    key(w, 'Escape')
    await until(() => v.webContents.isFocused(), 'focus returned from tab search')
    key(w, 'F6')
    await rendered(w, '.omnibox input:focus')
    const savedDialog = dialog.showMessageBox,
      savedPicker = dialog.showOpenDialog
    try {
      dialog.showMessageBox = async () => ({ response: 1 })
      await request(w, 'enableCompatibility', origin)
      await rendered(w, '.protect.compatible')
      assert.equal((await state(w)).settings.compatibilitySites, origin)
      await request(w, 'clear', ['permissions'])
      assert.equal((await state(w)).settings.compatibilitySites, '')
      await absent(w, '.protect.compatible')
      let picked = false
      dialog.showOpenDialog = async () => {
        picked = true
        return { canceled: true, filePaths: [] }
      }
      key(w, 'O', ['control'])
      await until(() => picked, 'keyboard file picker')
    } finally {
      dialog.showMessageBox = savedDialog
      dialog.showOpenDialog = savedPicker
    }
    const file = path.join(dir, 'document.txt')
    fs.writeFileSync(file, 'Local file via address bar')
    const before = new Set(BrowserWindow.getAllWindows())
    assert.equal(await request(w, 'navigate', require('node:url').pathToFileURL(file).href), true)
    const viewer = BrowserWindow.getAllWindows().find((win) => !before.has(win))
    assert.ok(viewer)
    viewer.close()
    await until(() => viewer.isDestroyed(), 'local viewer closed')
    key(w, 'Delete', ['control', 'shift'])
    await rendered(w, '.vp-settings')
    const beforeSettingsSearch = await state(w)
    key(w, 'F', ['control'])
    await rendered(w, '.vp-search input:focus')
    await input(w, '.vp-search input', 'RAM')
    await rendered(w, '.vp-result')
    await click(w, '.vp-result')
    await rendered(w, '.vp-presets button')
    const tabsSection = await state(w)
    assert.equal(tabsSection.active, beforeSettingsSearch.active, 'First visit stays in the settings tab')
    assert.equal(tabsSection.tabs.length, beforeSettingsSearch.tabs.length)
    const source = tabsSection.tabs.find((tab) => tab.id === tabsSection.active)
    assert.equal(source.internal, 'settings')
    assert.equal(source.section, 'tabs')
    await searchTabs(w, 'vela://settings/tabs')
    await checkSearchCopy(w, tabsSection, source)
    assert.equal((await state(w)).active, source.id)
    await input(w, '.vp-search input', 'RAM')
    await rendered(w, '.vp-result')
    key(w, 'Enter')
    await checkSearchCopy(w, tabsSection, source)
    assert.equal((await state(w)).active, source.id)
    await rendered(w, '.vp-presets button')
    assert.equal((await state(w)).settings.maxLiveTabs, 3, 'new profiles use Saver')
    await click(w, '.vp-presets button', 1)
    await until(async () => (await state(w)).settings.maxLiveTabs === 5, 'Balanced RAM preset')
    await click(w, '.vp-presets button')
    await until(async () => (await state(w)).settings.maxLiveTabs === 3, 'Saver RAM preset')
    await click(w, '.vp-settings nav button[title="Внешний вид"]')
    await rendered(w, '[aria-label="Меньше анимаций"]')
    await click(w, '[aria-label="Меньше анимаций"]')
    await rendered(w, '.shell.still')
    await click(w, '[aria-label="Панель избранного"]')
    await rendered(w, '.shell.still .favorite-bar')
    await request(w, 'set', { closeOnDoubleClick: true })
    await request(w, 'close')
    await absent(w, '.vp-settings')
    await Promise.all(Array.from({ length: 23 }, () => request(w, 'new')))
    const count = (await state(w)).tabs.length
    await until(() => evaluate(w, 'document.querySelectorAll(".tab").length === ' + count), 'dense tab strip')
    const width = await evaluate(w, 'document.querySelector(".tab.active").getBoundingClientRect().width')
    assert.ok(width > 31 && width < 80, 'compact tabs ' + width)
    await preview(w, 'tabs')
    await evaluate(
      w,
      'document.querySelector(".tab.active").dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))',
    )
    await until(async () => (await state(w)).tabs.length === count - 1, 'double-click close')
    console.log(
      'Tab search, site keyboard focus, compatibility reset, local file, settings search, RAM preset, reduced motion, favorites bar and compact tabs passed.',
    )
  }
  async function initial(w) {
    const { width, height } = screen.getDisplayMatching(w.getBounds()).workAreaSize
    w.setContentSize(Math.min(1392, width), Math.min(900, height))
    w.center()
    for (const selector of [
      '.home-page',
      '.timebox time',
      '.start-search input',
      '.quick-tile:not(.add)',
      '.rail',
      '.new-tab',
      '.tab',
      '.omnibox input',
    ])
      await rendered(w, selector)
    const original = await state(w)
    assert.equal(original.tabs.length, 1)
    assert.equal(original.tabs[0].url, '')
    assert.equal(original.privateMode, false)
    assert.equal(original.settings.theme, 'dark')
    await rendered(w, '.quick-tile.yandex')
    await preview(w, 'home')
    await evaluate(
      w,
      'document.querySelector(".quick-tile.yandex").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,button:2}))',
    )
    await absent(w, '.quick-tile.yandex')
    await request(w, 'set', { showYandex: true })
    await rendered(w, '.quick-tile.yandex')
    const { dialog } = require('electron')
    const originalOpenDialog = dialog.showOpenDialog
    try {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path.resolve(__dirname, '../assets/dusk.jpg')],
      })
      assert.equal(await request(w, 'pickWallpaper'), true)
      await until(
        () =>
          evaluate(
            w,
            'document.querySelector(".home-page").style.backgroundImage.includes("data:image/jpeg;base64,")',
          ),
        'custom background',
      )
    } finally {
      dialog.showOpenDialog = originalOpenDialog
    }
    const hide = {
      showFavorites: false,
      showSearch: false,
      showClock: false,
      showDate: false,
      sidebar: false,
      language: 'en',
    }
    await request(w, 'set', hide)
    await absent(w, '.favorites,.start-search,.timebox,.rail')
    await rendered(w, 'button[title^="New tab"]')
    await request(
      w,
      'set',
      Object.fromEntries([...Object.keys(hide), 'wallpaper'].map((k) => [k, original.settings[k]])),
    )
    await rendered(w, '.rail button[title="Настройки"]')
    await rendered(w, '.quick-tile')
    console.log('Custom wallpaper, home blocks, sidebar toggle and English UI passed.')
    const previousSize = w.getContentSize()
    w.setContentSize(760, 510)
    await until(() => evaluate(w, 'innerWidth === 760 && innerHeight === 510'), 'compact window')
    const fits = (selector) =>
      evaluate(
        w,
        'Array.from(document.querySelectorAll(' +
          JSON.stringify(selector) +
          ')).every(el=>{const b=el.getBoundingClientRect();return b.left>=0 && b.right<=innerWidth+1 && b.width>0})',
      )
    assert.ok(await fits('.omnibox input, .win-buttons, .quick-tile, .start-search, .customize'))
    await click(w, '.rail button[title="Настройки"]')
    await rendered(w, '.vp-content')
    assert.ok(await fits('.vp-close,.vp-content,.vp-theme,.vp-colors'))
    await click(w, '.vp-close')
    await rendered(w, '.home-page')
    w.setContentSize(...previousSize)
    await until(
      async () => (await evaluate(w, 'innerWidth')) === w.getContentSize()[0] && w.getContentSize()[0] > 760,
      'normal size',
    )
    console.log('Compact home and settings layout passed at 760 x 510.')
    await click(w, '.rail button[title="Настройки"]')
    await rendered(w, '.settings-slot .vp-settings')
    await preview(w, 'settings')
    const nav = '.vp-settings nav button'
    const sections = await evaluate(w, 'Array.from(document.querySelectorAll("' + nav + '"), b => b.title)')
    assert.equal(new Set(sections).size, 13)
    assert.ok(sections.includes('Обновления'))
    assert.ok(!sections.includes('Пароли и аккаунты'))
    for (const [i, label] of sections.entries()) {
      await click(w, nav, i)
      await until(
        () =>
          evaluate(
            w,
            'document.querySelector(".vp-content h1")?.textContent === ' +
              JSON.stringify(label) +
              ' && document.querySelector(".vp-content").children.length > 1',
          ),
        label,
      )
      if (label === 'Обновления') {
        const auto = '.vp-settings [aria-label="Проверять автоматически"]'
        await rendered(w, auto + '[aria-checked="true"]')
        await click(w, auto)
        await until(async () => (await state(w)).settings.autoCheckUpdates === false, 'disable update checks')
        await rendered(w, auto + '[aria-checked="false"]')
      }
      if (i === 1) {
        await choose(w, '.vp-content select:has(option[value="DuckDuckGo"])', 'DuckDuckGo')
        await until(async () => (await state(w)).settings.engine === 'DuckDuckGo', 'search engine change')
      }
    }
    await click(w, nav)
    await rendered(w, '.vp-theme .vp-light')
    await click(w, '.vp-theme .vp-light')
    await until(async () => (await state(w)).settings.theme === 'light', 'light theme')
    await click(w, '.vp-close')
    await absent(w, '.vp-settings')
    await rendered(w, '.shell.light .home-page')
    await preview(w, 'light')
    console.log('Home, appearance, search engine and all settings sections passed.')

    w.focus()
    await until(() => w.isFocused(), 'foreground window before navigation')
    const view = await submit(w, article)
    const fullWidth = view.getBounds().width
    assert.equal(
      await view.webContents.executeJavaScript('document.querySelector("h1").textContent'),
      'Vela Test Article',
    )
    await view.webContents.executeJavaScript('localStorage.setItem("test-value", "public")')
    await until(
      async () => (await state(w)).library.history.some((row) => row.url === article),
      'recorded visit',
    )
    await rendered(w, '.omnibox .unsafe')
    await checkMenus(w, view)
    await click(w, '.omnibox button[title="Добавить закладку"]')
    await rendered(w, '.bookmark-editor')
    await input(w, '.bookmark-editor input[list="folders"]', 'Test folder')
    await click(w, '.bookmark-editor .primary')
    await absent(w, '.bookmark-editor')
    await until(
      async () =>
        (await state(w)).library.bookmarks.some((row) => row.url === article && row.folder === 'Test folder'),
      'saved bookmark with folder',
    )
    for (const [name, title] of Object.entries({
      bookmarks: 'Закладки',
      history: 'История',
      downloads: 'Загрузки',
      notes: 'Заметки',
      assistant: 'AI-помощник',
    })) {
      await click(w, '.rail button[title="' + title + '"]')
      await rendered(w, '.library-slot .vela-library[aria-label="' + title + '"]')
      await until(
        () => view.getVisible() && view.getBounds().width < fullWidth - 100,
        'resized view for ' + name,
      )
      if (name === 'bookmarks' || name === 'history') {
        await rendered(w, '.vl-main[title*="' + article + '"]')
        await input(w, '.vl-search input', 'missing-test-query')
        await rendered(w, '.vl-hint')
        await absent(w, '.vl-main')
        await input(w, '.vl-search input', 'overview')
        await rendered(w, '.vl-main[title*="' + article + '"]')
      }
      if (name === 'notes') {
        await click(w, '.vl-foot button')
        await input(w, '.vl-editor textarea', 'Vela local note')
        await click(w, '.vl-editor .vl-primary')
        await rendered(w, '.vl-note')
        assert.ok(
          await evaluate(w, 'document.querySelector(".vl-note").innerText.includes("Vela local note")'),
        )
      }
      await click(w, '.vl-header button')
      await absent(w, '.vela-library')
      await until(
        () => view.getVisible() && view.getBounds().width === fullWidth,
        'full view after closing ' + name,
      )
    }
    console.log('Navigation, web isolation, bookmarks, history, panels and native view layout passed.')

    action(w, 'settings/appearance')
    await rendered(w, '.vp-settings')
    await until(() => !view.getVisible(), 'hidden web content behind settings')
    await click(w, '.vp-close')
    await visiblePage(w, article)
    action(w, 'palette')
    await rendered(w, '.palette .picked')
    await until(() => !view.getVisible(), 'hidden web content behind command palette')
    await click(w, '.palette header button')
    await visiblePage(w, article)
    await click(w, '.new-tab')
    await rendered(w, '.home-page')
    await until(() => evaluate(w, 'document.querySelectorAll(".tab").length === 2'), 'new tab')
    const next = await submit(w, second)
    assert.notEqual(view, next)
    await dragTabs(w, next)
    await translationAndReopen(w, next)
    await click(w, '.tab', 0)
    await until(
      async () => (await state(w)).active === original.active && view.getVisible() && !next.getVisible(),
      'first tab selection',
    )
    await request(w, 'pin', original.active)
    await request(w, 'split')
    await until(
      () =>
        view.getVisible() &&
        next.getVisible() &&
        view.getBounds().width + next.getBounds().width <= fullWidth,
      'split view',
    )
    await request(w, 'split')
    await until(() => view.getVisible() && !next.getVisible(), 'single view')
    await request(w, 'private')
    const other = await ready(w)
    assert.equal((await state(other)).privateMode, true)
    await rendered(other, '.shell.private .private-hint')
    assert.deepEqual(await request(other, 'suggest', 'github'), [])
    assert.deepEqual(await request(other, 'browserProfiles'), [])
    await absent(other, '.quick-tile.yandex')
    const privateView = await submit(other, secret)
    assert.notEqual(view.webContents.session, privateView.webContents.session)
    assert.equal(privateView.webContents.session.isPersistent(), false)
    assert.equal(await privateView.webContents.executeJavaScript('localStorage.getItem("test-value")'), null)
    await privateView.webContents.executeJavaScript('localStorage.setItem("test-value","private")')
    assert.equal(await view.webContents.executeJavaScript('localStorage.getItem("test-value")'), 'public')
    const privateState = await state(other)
    assert.equal(privateState.library.history.length, 0)
    assert.ok(!privateState.library.bookmarks.some((b) => b.url === article))
    other.close()
    await until(() => other.isDestroyed(), 'closed private window')
    assert.equal((await request(w, 'history', '/private')).length, 0)
    console.log('Tabs, split view, private storage and private history passed.')
  }
  async function checkMenus(w, view) {
    const { Menu } = require('electron')
    const popup = Menu.prototype.popup
    const throttle = view.webContents.getBackgroundThrottling()
    view.webContents.setBackgroundThrottling(false)
    let items = []
    Menu.prototype.popup = function () {
      items = this.items
    }
    try {
      await click(w, '.toolbar button[title="Меню Vela"]')
      await until(() => items.some((item) => item.label === 'Настройки'), 'application menu')
      items = []
      await evaluate(
        w,
        'document.querySelector(".tab").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))',
      )
      await until(() => items.some((item) => item.label === 'Выключить звук'), 'tab context menu')
      const mute = items.find((item) => item.label === 'Выключить звук')
      mute.click()
      assert.ok(view.webContents.isAudioMuted())
      await request(w, 'tabMenu', (await state(w)).active)
      items.find((item) => item.label === 'Включить звук').click()
      assert.ok(!view.webContents.isAudioMuted())
      items = []
      w.focus()
      view.webContents.focus()
      await until(() => view.webContents.isFocused(), 'webpage keyboard and pointer focus')
      // An obscured Chromium window can indefinitely suspend animation frames.
      await Promise.race([
        view.webContents.executeJavaScript(
          'new Promise(resolve => requestAnimationFrame(() => resolve(true)))',
        ),
        delay(700),
      ])
      let lastClick = 0
      await until(() => {
        if (items.some((item) => item.label === 'В закладки')) return true
        if (Date.now() - lastClick > 900) {
          lastClick = Date.now()
          w.focus()
          view.webContents.focus()
          for (const type of ['mouseMove', 'mouseDown', 'mouseUp'])
            view.webContents.sendInputEvent({ type, button: 'right', x: 120, y: 120, clickCount: 1 })
        }
        return false
      }, 'webpage context menu')
      items.find((item) => item.label === 'В закладки').click()
      await rendered(w, '.bookmark-editor')
      await click(w, '.bookmark-editor .neutral')
      await absent(w, '.bookmark-editor')
      await visiblePage(w, article)
      console.log('Application, tab and site context menus, mute and bookmark actions passed.')
    } finally {
      Menu.prototype.popup = popup
      if (!view.webContents.isDestroyed()) view.webContents.setBackgroundThrottling(throttle)
    }
  }
  // Exercise DOM event handlers on both ends of a drag with a synthetic DataTransfer.
  async function dragTabs(w, live) {
    async function drag(source, index, destination, target) {
      const data = await evaluate(
        source,
        '(() => {const dt = new DataTransfer();const tab=document.querySelectorAll(".tab")[' +
          index +
          '];tab.dispatchEvent(new DragEvent("dragstart", {bubbles:true, dataTransfer:dt}));tab.dispatchEvent(new DragEvent("dragend", {bubbles:true, dataTransfer:dt}));return dt.getData("application/x-vela-tab")})()',
      )
      assert.ok(JSON.parse(data).id)
      await evaluate(
        destination,
        '(() => { const dt=new DataTransfer();dt.setData("application/x-vela-tab",' +
          JSON.stringify(data) +
          '); const el=document.querySelectorAll(".tab")[' +
          target +
          '] || document.querySelector(".new-tab"); const init={bubbles:true,cancelable:true,clientX:el.getBoundingClientRect().x+1,dataTransfer:dt};el.dispatchEvent(new DragEvent("dragover",init));el.dispatchEvent(new DragEvent("drop",init))})()',
      )
    }
    const isFirst = (w, title) =>
      evaluate(w, 'document.querySelector(".tab")?.title.startsWith(' + JSON.stringify(title) + ')')
    await until(
      () => evaluate(w, 'document.querySelectorAll(".tab")[1]?.title.startsWith("Second article")'),
      'second title',
    )
    await drag(w, 1, w, 0)
    await until(() => isFirst(w, 'Second article'), 'tab reorder')
    await request(w, 'newWindow')
    const dest = await ready(w)
    await drag(w, 0, dest, 0)
    await until(() => isFirst(dest, 'Second article'), 'transfer out')
    await until(() => isFirst(w, 'Vela Test Article'), 'source tab removed')
    assert.ok(dest.contentView.children.includes(live))
    await drag(dest, 0, w, 1)
    await until(
      () => evaluate(w, 'document.querySelectorAll(".tab")[1]?.title.startsWith("Second article")'),
      'transfer back',
    )
    await visiblePage(w, second)
    assert.ok(w.contentView.children.includes(live))
    dest.close()
    await until(() => dest.isDestroyed(), 'closing drag destination')
    console.log('Tab strip drag events, reordering and two-way live transfer between windows passed.')
  }
  async function translationAndReopen(w, view) {
    const ses = view.webContents.session,
      { dialog } = require('electron')
    const confirm = dialog.showMessageBox
    let target
    ses.protocol.handle('https', (req) => {
      if (new URL(req.url).pathname !== '/translate') return new Response(null, { status: 204 })
      target = new URL(req.url)
      return new Response('<title>Local translation fixture</title>', {
        headers: { 'Content-Type': 'text/html' },
      })
    })
    try {
      dialog.showMessageBox = async () => ({ response: 0 })
      await request(w, 'translate')
      assert.equal((await state(w)).tabs.length, 2)
      dialog.showMessageBox = async () => ({ response: 1 })
      await request(w, 'translate')
      await until(() => !!target, 'local translation fixture')
      assert.equal(target.origin, 'https://translate.google.com')
      assert.equal(target.searchParams.get('u'), second)
      assert.equal(target.searchParams.get('tl'), 'ru')
      await visiblePage(w, target.href)
      await request(w, 'close')
      await request(w, 'new')
      await rendered(w, '.recents section:nth-child(2) button')
      await click(w, '.recents section:nth-child(2) button')
      await visiblePage(w, target.href)
      await request(w, 'close')
      await rendered(w, '.home-page')
      await request(w, 'close')
      await visiblePage(w, second)
      assert.equal((await state(w)).tabs.length, 2)
    } finally {
      dialog.showMessageBox = confirm
      ses.protocol.unhandle('https')
    }
    console.log(
      'Translation consent and URL with local response, frequent and recently closed items, reopen passed.',
    )
  }
  async function restored(w) {
    const saved = await state(w)
    assert.equal(saved.settings.autoCheckUpdates, false)
    assert.equal(BrowserWindow.getAllWindows().length, 1)
    assert.equal(saved.privateMode, false)
    assert.deepEqual(
      saved.tabs.map((t) => t.url),
      [article, second],
    )
    assert.equal(saved.tabs[0].pinned, true)
    assert.equal(saved.active, saved.tabs[0].id)
    assert.equal(saved.settings.theme, 'light')
    assert.equal(saved.settings.engine, 'DuckDuckGo')
    assert.ok(saved.library.bookmarks.some((b) => b.url === article))
    assert.ok(saved.library.notes.some((n) => n.text === 'Vela local note'))
    assert.ok(saved.library.history.some((h) => h.url === second))
    assert.ok(!saved.library.history.some((h) => h.url === secret))
    const view = await visiblePage(w, article)
    assert.equal(await view.webContents.executeJavaScript('localStorage.getItem("test-value")'), 'public')
    await profiles(w, saved, view)
    await shortcuts(w, saved)
  }
  async function profiles(w, saved, originalView) {
    assert.equal(await request(w, 'createProfile', 'Independent profile'), true)
    const other = await ready(w)
    const fresh = await state(other)
    assert.equal(fresh.profile.name, 'Independent profile')
    assert.notEqual(fresh.profile.id, saved.profile.id)
    assert.equal(fresh.privateMode, false)
    assert.equal(fresh.settings.theme, 'dark')
    assert.equal(fresh.settings.engine, 'Google')
    assert.equal(fresh.library.history.length, 0)
    assert.equal(fresh.library.notes.length, 0)
    assert.ok(!fresh.library.bookmarks.some((b) => b.url === article))
    const otherView = await submit(other, second)
    assert.notEqual(otherView.webContents.session, originalView.webContents.session)
    assert.equal(otherView.webContents.session.isPersistent(), true)
    assert.equal(await otherView.webContents.executeJavaScript('localStorage.getItem("test-value")'), null)
    await otherView.webContents.executeJavaScript('localStorage.setItem("test-value", "to be cleared")')
    await until(
      async () => (await state(other)).library.history.some((h) => h.url === second),
      'visit in new profile',
    )
    assert.equal(await request(other, 'set', { clearOnExit: true }), true)
    assert.equal((await state(other)).settings.clearOnExit, true)
    other.close()
    await until(() => other.isDestroyed(), 'closed secondary profile')
    assert.equal(await request(w, 'profile', fresh.profile.id), true)
    const reopened = await ready(w)
    const cleaned = await state(reopened)
    assert.equal(cleaned.profile.id, fresh.profile.id)
    assert.equal(cleaned.settings.clearOnExit, true)
    assert.equal(cleaned.library.history.length, 0)
    assert.deepEqual(
      cleaned.tabs.map((t) => t.url),
      [''],
    )
    await rendered(reopened, '.home-page')
    const revisited = await submit(reopened, second)
    assert.equal(await revisited.webContents.executeJavaScript('localStorage.getItem("test-value")'), null)
    assert.equal(await request(reopened, 'profile', saved.profile.id), true)
    reopened.close()
    await until(() => reopened.isDestroyed(), 'secondary profile cleanup')
    const first = await state(w)
    assert.equal(first.settings.clearOnExit, false)
    assert.equal(first.settings.engine, 'DuckDuckGo')
    assert.ok(first.library.history.some((h) => h.url === article))
    assert.equal(
      await originalView.webContents.executeJavaScript('localStorage.getItem("test-value")'),
      'public',
    )
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dir, 'Profiles/profiles.json'), 'utf8')).last,
      saved.profile.id,
    )
    console.log('Independent regular profiles and selective data clearing on exit passed.')
  }
  async function shortcuts(w, saved) {
    key(w, 'F11')
    await until(() => w.isFullScreen(), 'F11 fullscreen entry')
    await until(
      async () => (await evaluate(w, 'window.innerWidth')) === w.getContentSize()[0],
      'fullscreen viewport resize',
    )
    await visiblePage(w, article)
    key(w, 'F11')
    await until(() => !w.isFullScreen(), 'F11 fullscreen exit')
    await until(
      async () => (await evaluate(w, 'window.innerWidth')) === w.getContentSize()[0],
      'restored viewport resize',
    )
    await visiblePage(w, article)
    key(w, 'T', ['control'])
    await until(async () => (await state(w)).tabs.length === saved.tabs.length + 1, 'Ctrl+T new tab')
    await rendered(w, '.home-page')
    await request(w, 'close')
    await until(() => evaluate(w, 'document.querySelectorAll(".tab").length === 2'), 'closing Ctrl+T tab')
    await request(w, 'select', saved.active)
    await rendered(w, '.tab.active.pinned')
    await visiblePage(w, article)
    console.log('F11 and Ctrl+T keyboard shortcuts passed.')
  }
  app
    .whenReady()
    .then(async () => {
      const w = await ready()
      // Keep real desktop clicks out of the disposable test window. The fixture
      // delivers its mouse input directly to the intended WebContents.
      if (phase === 'features') w.setIgnoreMouseEvents(true)
      await { initial, restored, features }[phase](w)
      assert.deepEqual(uiErrors, [], 'Unexpected shell errors')
      fs.writeFileSync(path.join(dir, phase + '.passed'), 'ok')
      app.quit()
    })
    .catch(async (error) => {
      console.error(error)
      for (const w of BrowserWindow.getAllWindows()) {
        try {
          console.error(await evaluate(w, 'document.body.innerText.slice(0, 900)'))
          console.error(
            'Window and site frame',
            w.getContentSize(),
            await evaluate(w, 'document.querySelector(".site-frame")?.getBoundingClientRect().toJSON()'),
          )
          console.error(
            'Child views',
            w.contentView.children.map((v) => [v.getVisible(), v.getBounds(), v.webContents?.getURL()]),
          )
        } catch {}
      }
      app.exit(1)
    })
}
