// Run with node test/shell.cjs after building. Both Electron processes use
// the same disposable profile and a loopback origin owned by this test.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
    // Keep Electron's reported app name and version consistent with a regular launch.
    const { name, productName, version } = require('../package.json')
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name, productName, version, main: 'entry.cjs' }),
    )
    fs.writeFileSync(path.join(dir, 'entry.cjs'), 'require(' + JSON.stringify(__filename) + ')')
    for (const phase of ['initial', 'restored']) {
      const child = spawn(require('electron'), [dir, dir, phase], {
        stdio: 'inherit',
        timeout: 65000,
        env: { ...process.env, VELA_TEST_ORIGIN: origin },
      })
      const [code, signal] = await once(child, 'close')
      assert.equal(code, 0, 'Electron failed during ' + phase + (signal ? ' (' + signal + ')' : ''))
      assert.ok(
        fs.existsSync(path.join(dir, phase + '.passed')),
        'Electron exited before completing ' + phase,
      )
    }
    console.log('Shell integration passed, including a second launch with saved data.')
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
  const origin = process.env.VELA_TEST_ORIGIN
  const article = origin + '/overview',
    second = origin + '/second',
    secret = origin + '/private'
  app.setPath('userData', dir)
  app.setPath('sessionData', dir)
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
    await preview(w, 'home')
    const { dialog } = require('electron')
    const choose = dialog.showOpenDialog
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
      dialog.showOpenDialog = choose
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
    await until(async () => (await evaluate(w, 'innerWidth')) === previousSize[0], 'normal size')
    console.log('Compact home and settings layout passed at 760 x 510.')
    await click(w, '.rail button[title="Настройки"]')
    await rendered(w, '.settings-slot .vp-settings')
    await preview(w, 'settings')
    const nav = '.vp-settings nav button'
    const sections = await evaluate(w, 'Array.from(document.querySelectorAll("' + nav + '"), b => b.title)')
    assert.equal(new Set(sections).size, 12)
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
      if (i === 1) {
        await evaluate(
          w,
          '(() => { const el = document.querySelector(".vp-content select"); el.value="DuckDuckGo"; el.dispatchEvent(new Event("change",{bubbles:true})) })()',
        )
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
      view.webContents.focus()
      for (const type of ['mouseDown', 'mouseUp'])
        view.webContents.sendInputEvent({ type, button: 'right', x: 120, y: 120, clickCount: 1 })
      await until(() => items.some((item) => item.label === 'В закладки'), 'webpage context menu')
      items.find((item) => item.label === 'В закладки').click()
      await rendered(w, '.bookmark-editor')
      await click(w, '.bookmark-editor .neutral')
      await absent(w, '.bookmark-editor')
      await visiblePage(w, article)
      console.log('Application, tab and site context menus, mute and bookmark actions passed.')
    } finally {
      Menu.prototype.popup = popup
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
    const key = (keyCode, modifiers = []) => {
      w.focus()
      w.webContents.focus()
      for (const type of ['keyDown', 'keyUp']) w.webContents.sendInputEvent({ type, keyCode, modifiers })
    }
    key('F11')
    await until(() => w.isFullScreen(), 'F11 fullscreen entry')
    await until(
      async () => (await evaluate(w, 'window.innerWidth')) === w.getContentSize()[0],
      'fullscreen viewport resize',
    )
    await visiblePage(w, article)
    key('F11')
    await until(() => !w.isFullScreen(), 'F11 fullscreen exit')
    await until(
      async () => (await evaluate(w, 'window.innerWidth')) === w.getContentSize()[0],
      'restored viewport resize',
    )
    await visiblePage(w, article)
    key('T', ['control'])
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
      await (phase === 'initial' ? initial(w) : restored(w))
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
