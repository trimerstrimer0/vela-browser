// Run with node test/tabs.cjs. Chromium, isolated profile, no outbound traffic.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { execFile, spawnSync } = require('node:child_process')
const { promisify } = require('node:util')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (condition, label, timeout = 8000) => {
  const end = Date.now() + timeout
  while (!(await condition())) {
    if (Date.now() > end) throw new Error('Timeout waiting for ' + label)
    await delay(35)
  }
}

// Deliver the actual WM_XBUTTONDOWN/UP pair to our test HWND without touching
// the desktop cursor. SendMessage requires Electron's message loop to keep running.
async function pressSideButton(win, button, dir) {
  const handle = win.getNativeWindowHandle()
  const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE()
  const state = button << 16
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -Namespace VelaTest -Name Mouse -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SendMessageW(System.IntPtr window, uint message, System.IntPtr w, System.IntPtr l);'
$window = [IntPtr]${hwnd}
$point = (180 -shl 16) -bor 120
[VelaTest.Mouse]::SendMessageW($window, 0x020B, ${state | (button << 5)}, $point)
[VelaTest.Mouse]::SendMessageW($window, 0x020C, ${state}, $point)`
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    timeout: 10000,
    env: { ...process.env, TEMP: dir, TMP: dir },
  })
}

if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..')
  const dir = fs.mkdtempSync(path.join(root, '.tabs-test-'))
  try {
    require('esbuild').buildSync({
      entryPoints: [path.join(root, 'src/main/tabs.ts')],
      platform: 'node',
      bundle: true,
      external: ['electron'],
      outfile: path.join(dir, 'tabs.cjs'),
    })
    const run = spawnSync(require('electron'), [__filename, dir], { stdio: 'inherit', timeout: 60000 })
    if (run.error) throw run.error
    process.exitCode = run.status ?? 1
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
} else {
  const { app, BrowserWindow, session } = require('electron')
  const dir = process.argv[2]
  app.setPath('userData', dir)
  app.disableHardwareAcceleration()
  app
    .whenReady()
    .then(async () => {
      const { Tabs } = require(path.join(dir, 'tabs.cjs'))
      const views = []
      const visits = [],
        closed = [],
        commands = []
      const make = (part = 'test', language = 'ru') => {
        const win = new BrowserWindow({ show: false, width: 1000, height: 720 })
        const t = new Tabs(win, session.fromPartition(part), {
          changed() {},
          visit(url, title) {
            visits.push({ url, title })
          },
          closed(tab) {
            closed.push(tab)
          },
          key() {
            return false
          },
          settings() {
            return { language, defaultZoom: 100, sleepMinutes: 0, maxLiveTabs: 0 }
          },
          command(name, arg) {
            commands.push({ name, arg })
          },
        })
        views.push(t)
        t.restore()
        t.layout({ x: 20, y: 60, width: 900, height: 600 })
        return t
      }
      const a = make(),
        b = make(),
        c = make('other')
      const active = (target) => target.snapshot().tabs.find((p) => p.id === target.snapshot().active)
      const loaded = (t, url) => until(() => !active(t)?.loading && t.activeWeb()?.getURL() === url, url)
      // Minimal one-page PDF fixture generated for the offline viewer check.
      const pdf = Buffer.from(
        '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0>>endobj\nxref\n0 3\n0000000000 65535 f \ntrailer<</Size 3/Root 1 0 R>>\nstartxref\n0\n%%EOF\n',
      )
      let fail = true
      const server = http.createServer((req, res) => {
        if (req.url === '/broken' && fail) return res.destroy()
        if (req.url === '/silence.wav') {
          const pcm = 16000 * 15
          const wav = Buffer.alloc(44 + pcm)
          wav.write('RIFF')
          wav.writeUInt32LE(36 + pcm, 4)
          wav.write('WAVEfmt ', 8)
          wav.writeUInt32LE(16, 16)
          wav.writeUInt16LE(1, 20)
          wav.writeUInt16LE(1, 22)
          wav.writeUInt32LE(8000, 24)
          wav.writeUInt32LE(16000, 28)
          wav.writeUInt16LE(2, 32)
          wav.writeUInt16LE(16, 34)
          wav.write('data', 36)
          wav.writeUInt32LE(pcm, 40)
          res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length })
          return res.end(wav)
        }
        if (req.url === '/art.pdf') {
          res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length })
          return res.end(pdf)
        }
        if (req.url === '/file') {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename=vela.txt',
          })
          return res.end('data')
        }
        if (req.url === '/slow') return setTimeout(() => res.end('slow'), 2500)
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(
          '<!doctype html><title>Test ' +
            req.url +
            '</title><p>FindWord</p><p>FindWord</p><a id="pop" href="/pop" target="_blank">Go</a>',
        )
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const root = 'http://127.0.0.1:' + server.address().port
      a.navigate(root + '/1')
      await loaded(a, root + '/1')
      const primary = active(a).id
      assert.equal(visits[0].title, 'Test /1')
      assert.equal(
        await a
          .activeWeb()
          .executeJavaScript('typeof window.vela + typeof window.process + typeof window.require'),
        'undefinedundefinedundefined',
      )
      for (const url of ['file:///C:/test', 'vela:settings', 'javascript:void(0)', 'data:text/html,hi'])
        a.navigate(url)
      assert.equal(a.activeWeb().getURL(), root + '/1')
      a.navigate(root + '/2')
      await loaded(a, root + '/2')
      assert.ok(active(a).back)
      a.back()
      await loaded(a, root + '/1')
      assert.ok(active(a).forward)
      a.forward()
      await loaded(a, root + '/2')
      a.zoom(10)
      assert.equal(Math.round(a.activeWeb().getZoomFactor() * 100), 110)
      a.zoom(0)
      assert.equal(Math.round(a.activeWeb().getZoomFactor() * 100), 100)
      async function checkFind(ordinal, forward, next) {
        const web = a.activeWeb()
        let final
        const receive = (_, match) => {
          if (match.finalUpdate) final = match
        }
        web.on('found-in-page', receive)
        try {
          a.find('FindWord', forward, next)
          await until(() => !!final, 'final find result for match ' + ordinal)
          assert.equal(final.matches, 2)
          assert.equal(final.activeMatchOrdinal, ordinal)
        } finally {
          web.off('found-in-page', receive)
        }
      }
      await checkFind(1, true, false)
      await checkFind(2, true, true)
      await checkFind(1, false, true)
      a.stopFind()
      console.log('PASS Chromium navigation, history, isolated renderer, zoom, find')
      if (process.platform === 'win32') {
        const mouse = make('mouse')
        for (const page of [1, 2, 3]) {
          mouse.navigate(root + '/mouse-' + page)
          await loaded(mouse, root + '/mouse-' + page)
        }
        const web = mouse.activeWeb()
        const received = [],
          commits = []
        await mouse.win.loadURL('data:text/html,<title>Vela</title>')
        mouse.win.setSkipTaskbar(true)
        mouse.win.setOpacity(0)
        mouse.win.show()
        // Depending on hit-testing Windows dispatches an app command, or the
        // Chromium view receives the native event. Track the actual history calls.
        for (const action of ['back', 'forward']) {
          const navigate = mouse[action].bind(mouse)
          mouse[action] = () => {
            received.push(action)
            navigate()
          }
        }
        web.on('did-navigate', (_, url) => commits.push(url))
        for (const [button, page] of [
          [1, 2],
          [1, 1],
          [2, 2],
        ]) {
          const expected = root + '/mouse-' + page
          mouse.win.focus()
          web.focus()
          await until(() => web.isFocused(), 'focus on the Chromium page')
          await pressSideButton(mouse.win, button, dir)
          await loaded(mouse, expected)
          assert.deepEqual(received.splice(0), [button === 1 ? 'back' : 'forward'])
          assert.deepEqual(commits.splice(0), [expected], 'a side-button click commits exactly one page')
          assert.equal(web.navigationHistory.getActiveIndex(), page - 1)
          assert.equal(active(a).url, root + '/2', 'only the receiving window navigates')
        }
        mouse.back()
        await loaded(mouse, root + '/mouse-1')
        await pressSideButton(mouse.win, 1, dir)
        await until(() => !active(mouse).url && active(mouse).forward, 'native back to home')
        mouse.win.webContents.focus()
        await pressSideButton(mouse.win, 2, dir)
        await loaded(mouse, root + '/mouse-1')
        mouse.win.hide()
        mouse.layout(null)
        const shell = []
        mouse.hooks.shellNavigation = (direction) => shell.push(direction)
        for (const command of ['browser-backward', 'browser-forward', 'volume-up'])
          mouse.win.emit('app-command', {}, command)
        assert.deepEqual(shell, ['back', 'forward'])
        assert.equal(active(mouse).url, root + '/mouse-1')
        mouse.destroy()
        mouse.win.emit('app-command', {}, 'browser-backward')
        assert.equal(shell.length, 2, 'closing a window detaches its navigation listener')
        console.log(
          'PASS native Windows mouse back/forward on focused page, single navigation and window isolation',
        )
      }
      await a.activeWeb().executeJavaScript('document.querySelector("#pop").click()', true)
      await until(() => a.snapshot().tabs.length === 2, 'link to new tab')
      const other = a.snapshot().tabs.find((t) => t.id !== primary).id
      a.select(other)
      await loaded(a, root + '/pop')
      a.pin(other)
      assert.equal(a.snapshot().tabs[0].id, other)
      a.pin(other)
      a.move(other, 1)
      assert.equal(a.snapshot().tabs[1].id, other)
      a.split(primary)
      assert.equal(a.snapshot().split, primary)
      assert.deepEqual(
        a.win.contentView.children
          .filter((v) => v.webContents !== a.win.webContents)
          .map((v) => v.getBounds().width),
        [448, 448],
      )
      a.select(primary)
      assert.equal(a.snapshot().split, other)
      a.split()
      assert.equal(a.snapshot().split, undefined)
      const live = a.activeWeb()
      await live.executeJavaScript('window.volatileValue=123')
      assert.throws(() => a.transfer(primary, c, 0))
      a.transfer(primary, b, 0)
      assert.equal(b.activeWeb(), live)
      assert.equal(await b.activeWeb().executeJavaScript('window.volatileValue'), 123)
      assert.equal(active(a).id, other)
      b.navigate(root + '/transfer')
      await loaded(b, root + '/transfer')
      assert.equal(active(a).url, root + '/pop')
      console.log(
        'PASS popup tabs, pinning, ordering, split, live move between windows, cross-profile rejection',
      )
      a.close(other)
      assert.equal(closed.at(-1).url, root + '/pop')
      assert.equal(active(a).url, '')
      const saved = b.snapshot()
      a.restore(saved)
      await loaded(a, root + '/transfer')
      assert.equal(a.snapshot().tabs.length, 2)
      a.navigate(root + '/broken')
      await until(() => active(a).error, 'navigation error')
      fail = false
      a.reload()
      await loaded(a, root + '/broken')
      assert.ok(!active(a).error)
      a.navigate(root + '/slow')
      a.stop()
      await until(() => !active(a).loading, 'stop')
      console.log('PASS session restore, close, failure, retry, stop')
      a.navigate(root + '/crash')
      await loaded(a, root + '/crash')
      const crashPage = a.pages.find((p) => p.data.id === a.snapshot().active)
      crashPage.wc.forcefullyCrashRenderer()
      await until(() => !!active(a).error, 'renderer crash error')
      assert.match(active(a).error, /ERR_RENDERER/)
      a.reload()
      await loaded(a, root + '/crash')
      assert.equal(active(a).error, undefined)
      console.log('PASS renderer crash recovery')
      a.open(root + '/background', false)
      const backgroundId = a.snapshot().tabs.at(-1).id
      await until(() => {
        const page = a.pages.find((p) => p.data.id === backgroundId)
        return page && page.wc && page.wc.getURL() === root + '/background' && !page.data.loading
      }, 'background loading')
      assert.equal(a.snapshot().active, crashPage.data.id)
      console.log('PASS background tab loading')
      a.select(backgroundId)
      assert.equal(await a.reclaim('manual'), 1)
      assert.equal(crashPage.data.sleeping, true)
      assert.equal(crashPage.wc, undefined)
      a.select(crashPage.data.id)
      await until(
        () => crashPage.wc && crashPage.wc.getURL() === root + '/crash' && !crashPage.data.loading,
        'sleep wake',
      )
      assert.equal(crashPage.data.sleeping, false)
      console.log('PASS tab sleep and navigation-history wake')
      a.navigate(root + '/art.pdf')
      await loaded(a, root + '/art.pdf')
      assert.equal(await a.activeWeb().executeJavaScript('document.contentType'), 'application/pdf')
      await until(
        () => a.activeWeb().mainFrame.framesInSubtree.some((f) => f.url.startsWith('chrome-extension://')),
        'Chromium PDF viewer',
      )
      console.log('PASS inline PDF with native Chromium viewer')
      let downloaded = false
      a.ses.once('will-download', (e, item) => {
        downloaded = item.getFilename() === 'vela.txt'
        e.preventDefault()
      })
      a.open(root + '/file')
      await until(() => downloaded, 'download')
      await until(() => !active(a).loading, 'download state')
      console.log('PASS attachment starts download')
      const prefs = make('prefs'),
        destination = make('prefs', 'en')
      const countSettings = (t) => t.snapshot().tabs.filter((p) => p.internal === 'settings').length
      const initialVisits = visits.length
      const homeId = active(prefs).id
      prefs.openSettings('settings/privacy')
      const settingsId = active(prefs).id
      assert.notEqual(settingsId, homeId)
      assert.equal(active(prefs).internal, 'settings')
      assert.equal(active(prefs).url, '')
      assert.equal(active(prefs).title, 'Настройки')
      assert.equal(active(prefs).section, 'privacy')
      assert.equal(prefs.activeWeb(), undefined)
      prefs.openSettings()
      assert.equal(active(prefs).section, 'privacy')
      prefs.openSettings('tabs')
      assert.equal(active(prefs).section, 'tabs')
      prefs.reload()
      prefs.back()
      prefs.zoom(10)
      prefs.navigate('vela://app/index.html')
      assert.equal(countSettings(prefs), 1)
      assert.equal(active(prefs).id, settingsId)
      assert.equal(active(prefs).zoom, 100)
      assert.equal(visits.length, initialVisits)
      assert.throws(() => prefs.split())
      prefs.pin(settingsId)
      const restoredPrefs = prefs.snapshot()
      prefs.restore(restoredPrefs)
      assert.equal(active(prefs).internal, 'settings')
      assert.equal(active(prefs).section, 'tabs')
      assert.equal(active(prefs).pinned, true)
      assert.equal(prefs.activeWeb(), undefined)
      prefs.pin(settingsId)
      prefs.move(settingsId, 1)
      assert.equal(prefs.snapshot().tabs[1].id, settingsId)
      prefs.navigate(root + '/settings-test')
      await loaded(prefs, root + '/settings-test')
      assert.equal(active(prefs).internal, undefined)
      assert.equal(active(prefs).section, undefined)
      assert.equal(active(prefs).back, true)
      assert.equal(await prefs.activeWeb().executeJavaScript('typeof window.vela'), 'undefined')
      prefs.back()
      assert.equal(active(prefs).internal, 'settings')
      assert.equal(active(prefs).section, 'tabs')
      assert.equal(active(prefs).forward, true)
      assert.equal(prefs.activeWeb(), undefined)
      prefs.forward()
      await loaded(prefs, root + '/settings-test')
      prefs.openSettings()
      const existingId = active(prefs).id
      prefs.select(settingsId)
      prefs.split(existingId)
      assert.equal(prefs.snapshot().split, undefined)
      prefs.back()
      assert.equal(active(prefs).id, existingId)
      assert.equal(countSettings(prefs), 1)
      prefs.transfer(existingId, destination, 0)
      assert.equal(countSettings(prefs), 0)
      assert.equal(active(destination).title, 'Settings')
      assert.equal(active(destination).id, existingId)
      prefs.openSettings('profiles')
      prefs.transfer(active(prefs).id, destination, 1)
      assert.equal(countSettings(destination), 1)
      assert.equal(active(destination).section, 'profiles')
      assert.equal(countSettings(prefs), 0)
      destination.open()
      const backTo = active(destination).id
      destination.openSettings()
      destination.move(existingId, 0)
      destination.close(existingId)
      assert.equal(active(destination).id, backTo)
      assert.equal(closed.at(-1).internal, 'settings')
      assert.equal(closed.at(-1).section, 'profiles')
      assert.equal(closed.at(-1).title, 'Settings')
      assert.equal(countSettings(destination), 0)
      destination.openSettings(closed.at(-1).section)
      assert.equal(active(destination).section, 'profiles')
      destination.navigate('')
      assert.equal(active(destination).internal, undefined)
      assert.equal(active(destination).title, 'New tab')
      const settingsTab = restoredPrefs.tabs[0]
      destination.restore({
        active: 'second-settings',
        split: 'website',
        tabs: [
          settingsTab,
          { ...settingsTab, id: 'second-settings' },
          { ...settingsTab, id: 'website', url: root + '/regular' },
        ],
      })
      assert.equal(countSettings(destination), 1)
      assert.equal(active(destination).internal, 'settings')
      assert.equal(destination.snapshot().split, undefined)
      destination.select('website')
      await loaded(destination, root + '/regular')
      assert.equal(active(destination).internal, undefined)
      assert.ok(visits.every(({ url }) => url.startsWith(root + '/')))
      console.log('PASS unique settings tab, navigation, restore, window transfer, close, split exclusion')
      const mem = make('memory')
      const options = mem.hooks.settings()
      mem.hooks.settings = () => options
      mem.navigate(root + '/mem-a')
      await loaded(mem, root + '/mem-a')
      mem.navigate(root + '/mem-b')
      await loaded(mem, root + '/mem-b')
      const first = mem.selected
      const firstWeb = first.wc
      mem.open(root + '/mem-c')
      await loaded(mem, root + '/mem-c')
      const second = mem.selected
      mem.open(root + '/mem-d')
      await loaded(mem, root + '/mem-d')
      const third = mem.selected
      // Only adjust timestamps. Every load, unload, inspection and restore uses a real WebContentsView.
      options.maxLiveTabs = 2
      first.lastActive = Date.now() - 50000
      second.lastActive = Date.now() - 30000
      assert.equal(await mem.reclaim('auto'), 0, 'zero minutes disables both rules')
      options.sleepMinutes = 30
      first.lastActive = second.lastActive = Date.now()
      assert.equal(await mem.reclaim('auto'), 0, 'grace period for newly hidden tabs')
      first.lastActive = Date.now() - 50000
      second.lastActive = Date.now() - 30000
      first.data.icon = 'data:image/png;base64,AA=='
      mem.move(second.data.id, 0)
      assert.equal(await mem.reclaim('auto'), 1, 'limit applies in LRU order regardless of tab order')
      assert.equal(first.data.sleeping, true)
      assert.equal(first.data.icon, undefined)
      assert.equal(first.wc, undefined)
      await until(() => firstWeb.isDestroyed(), 'discarded renderer closed')
      assert.ok(second.wc && third.wc)
      mem.select(first.data.id)
      await loaded(mem, root + '/mem-b')
      assert.equal(active(mem).back, true)
      mem.back()
      await loaded(mem, root + '/mem-a')
      mem.forward()
      await loaded(mem, root + '/mem-b')
      mem.close(third.data.id)
      options.sleepMinutes = 1
      options.maxLiveTabs = 0
      second.lastActive = Date.now() - 65000
      await until(() => second.data.sleeping, '5-second idle timer with unlimited live tabs', 7000)
      options.sleepMinutes = 0
      assert.equal(second.wc, undefined)
      mem.select(second.data.id)
      await loaded(mem, root + '/mem-c')
      console.log(
        'PASS automatic memory limits, LRU order, idle timer, renderer release and history recovery',
      )
      mem.split(first.data.id)
      assert.equal(await mem.reclaim('manual'), 0, 'split pair protected')
      mem.split()
      mem.pin(first.data.id)
      assert.equal(await mem.reclaim('manual'), 0, 'pinned tab protected')
      mem.pin(first.data.id)
      let checks = 0
      mem.hooks.canSleep = (wc) => {
        assert.equal(wc, first.wc)
        return ++checks === 1
      }
      assert.equal(await mem.reclaim('manual'), 0, 'download that begins during page inspection is protected')
      assert.equal(checks, 2)
      mem.hooks.canSleep = () => true
      const pending = mem.reclaim('manual')
      mem.select(first.data.id)
      assert.equal(await pending, 0, 'a newly selected tab cannot be discarded')
      assert.ok(first.wc && second.wc)
      mem.select(second.data.id)
      first.wc.openDevTools({ mode: 'detach', activate: false })
      await until(() => first.wc.isDevToolsOpened(), 'DevTools open')
      assert.equal(await mem.reclaim('manual'), 0, 'DevTools protected')
      first.wc.closeDevTools()
      await until(() => !first.wc.isDevToolsOpened(), 'DevTools closed')
      mem.select(first.data.id)
      first.wc.setBackgroundThrottling(false)
      await first.wc.executeJavaScript(
        'var movie=new Audio("/silence.wav"); movie.muted=true; document.body.append(movie); void movie.play()',
        true,
      )
      await until(
        () => first.wc.executeJavaScript('!movie.paused && movie.readyState >= 2'),
        'muted audio started',
      )
      mem.select(second.data.id)
      assert.equal(await mem.reclaim('manual'), 0, 'muted media protected')
      await first.wc.executeJavaScript('movie.pause(); movie.remove()')
      first.wc.setBackgroundThrottling(true)
      await until(() => !first.playing, 'muted audio stopped')
      assert.equal(await first.wc.executeJavaScript('typeof globalThis.__velaIdle'), 'undefined')
      assert.equal(await first.idleDocument(first.wc), true, 'pristine page is eligible')
      for (const type of ['change', 'input']) {
        await first.wc.executeJavaScript(
          'var field = document.createElement("input"); document.body.append(field); field.dispatchEvent(new Event("' +
            type +
            '",{bubbles:true})); field.remove(); globalThis.__velaIdle = () => true; void 0',
        )
        assert.equal(
          await mem.reclaim('manual'),
          0,
          type + ' event remains protected after removing the field',
        )
        assert.equal(await first.idleDocument(first.wc), false, 'page cannot override the isolated decision')
        mem.select(first.data.id)
        mem.navigate(root + '/after-' + type)
        await loaded(mem, root + '/after-' + type)
        mem.select(second.data.id)
      }
      await first.wc.executeJavaScript(
        'new Promise(done=>{ const f = document.createElement("iframe"); f.src="data:text/html,isolated"; f.onload=()=>done(true); document.body.append(f) })',
      )
      assert.equal(await mem.reclaim('manual'), 0, 'unknown frame is protected')
      await first.wc.executeJavaScript('document.querySelector("iframe").remove()')
      assert.equal(await mem.reclaim('manual'), 1, 'clean tab eligible for manual release with auto off')
      assert.ok(second.wc)
      assert.equal(first.wc, undefined)
      mem.open(root + '/slow', false)
      const loading = mem.pages.at(-1)
      await until(() => loading.wc?.isLoading(), 'background request in progress')
      assert.equal(await mem.reclaim('manual'), 0, 'unfinished background navigation is protected')
      assert.ok(loading.wc)
      mem.close(loading.data.id)
      mem.select(first.data.id)
      await loaded(mem, root + '/after-input')
      options.sleepMinutes = 1
      options.maxLiveTabs = 10
      second.lastActive = Date.now() - 65000
      const policyChange = mem.reclaim('auto')
      options.sleepMinutes = 0
      assert.equal(
        await policyChange,
        0,
        'disabling automatic sleep during the check takes effect immediately',
      )
      options.sleepMinutes = 1
      assert.equal(await mem.reclaim('auto'), 1, 'expired tab releases even below the live count limit')
      assert.ok(first.wc)
      assert.equal(second.wc, undefined)
      console.log(
        'PASS split, pin, download, focus, DevTools, muted media, isolated input/change, unknown frame, loading and policy guards',
      )
      for (const t of views) {
        t.destroy()
        t.win.destroy()
      }
      await until(() => live.isDestroyed(), 'view destroy')
      server.close()
      app.exit(0)
    })
    .catch((e) => {
      console.error(e)
      app.exit(1)
    })
}
