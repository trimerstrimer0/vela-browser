// node test/protection.cjs. Only uses temporary profiles and the local HTTP server.
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
if (!process.versions.electron) {
  const root = path.join(__dirname, '..')
  const dir = fs.mkdtempSync(path.join(root, '.protection-test-'))
  try {
    require('esbuild').buildSync({
      stdin: {
        contents:
          'export { Store } from "./src/main/store"; export { Protection } from "./src/main/protection"',
        resolveDir: root,
      },
      bundle: true,
      platform: 'node',
      external: ['electron'],
      outfile: path.join(dir, 'core.cjs'),
    })
    const run = spawnSync(require('electron'), [__filename, dir], { stdio: 'inherit', timeout: 45000 })
    if (run.error) throw run.error
    process.exitCode = run.status ?? 1
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
} else {
  const { app, BrowserWindow, WebContentsView, dialog, session } = require('electron')
  const dir = process.argv[2]
  const downloads = path.join(dir, 'Загрузки')
  fs.mkdirSync(downloads)
  app.setPath('userData', dir)
  app.setPath('downloads', downloads)
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch(
    'host-resolver-rules',
    'MAP *.doubleclick.net 127.0.0.1, MAP *.statcounter.com 127.0.0.1',
  )
  app.commandLine.appendSwitch('no-proxy-server')
  app
    .whenReady()
    .then(async () => {
      const { Store, Protection } = require(path.join(dir, 'core.cjs'))
      const store = new Store(dir, false)
      assert.equal(store.settings().downloadDir, '')
      assert.equal(store.settings().askDownloadLocation, false)
      assert.equal(app.getPath('downloads'), downloads)
      const ses = session.fromPartition('persist:protection-test')
      let changes = 0
      let downloadChanges = 0
      const manager = new Protection(
        ses,
        store,
        () => changes++,
        () => downloadChanges++,
      )
      const win = new BrowserWindow({
        show: false,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      const web = win.webContents

      let trackingRequests = 0
      const pending = []
      const chunk = Buffer.alloc(65536, 'A')
      const server = http.createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*')
        if (req.url.startsWith('/parallel/')) {
          res.writeHead(200, {
            'Content-Disposition': 'attachment; filename="report.txt"',
            'Content-Type': 'text/plain',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          })
          // Send a full chunk before holding the response open for the collision test.
          res.write(('fixture ' + req.url.slice('/parallel/'.length)).padEnd(65536))
          pending.push(res)
        } else if (req.url.startsWith('/prompt/')) {
          const ext = req.url.slice(8)
          res.setHeader(
            'Content-Disposition',
            ext === 'bidi'
              ? "attachment; filename*=UTF-8''sample%E2%80%AEtxt.pdf"
              : 'attachment; filename="sample.' + ext + '"',
          )
          res.setHeader(
            'Content-Type',
            ext === 'jpg' ? 'application/x-msdownload' : 'application/octet-stream',
          )
          res.end('plain fixture')
        } else if (req.url === '/file') {
          res.writeHead(200, {
            'Content-Disposition': 'attachment; filename="sample.txt"',
            'Content-Length': chunk.length * 32,
          })
          let count = 0
          const timer = setInterval(() => {
            res.write(chunk)
            if (++count === 32) {
              clearInterval(timer)
              res.end()
            }
          }, 35)
          res.on('close', () => clearInterval(timer))
        } else if (req.url === '/metric') {
          trackingRequests++
          res.end('ok')
        } else if (req.url.startsWith('/cookie/')) {
          res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:' + server.address().port)
          res.setHeader('Access-Control-Allow-Credentials', 'true')
          res.setHeader('Cache-Control', 'no-store')
          res.setHeader('Set-Cookie', 'probe=' + req.url.slice(8) + '; Path=/; Secure; SameSite=None')
          res.end(req.headers.cookie || '')
        } else {
          res.setHeader('Set-Cookie', 'profile=vela; Path=/')
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end('<!doctype html><title>Vela</title><script>localStorage.setItem("test", "test")</script>')
        }
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const port = server.address().port
      const url = 'http://127.0.0.1:' + port
      const wait = async (fn) => {
        for (let n = 0; n < 150; n++) {
          if (fn()) return
          await delay(50)
        }
        throw new Error('Timed out waiting for ' + fn + ' ' + JSON.stringify(store.data().downloads))
      }
      await web.loadURL(url + '/')
      assert.equal((await ses.cookies.get({ url }))[0].value, 'vela')
      assert.equal(await web.executeJavaScript('localStorage.getItem("test")'), 'test')
      manager.permission(url + '/x', 'notifications', true)
      assert.equal(await web.executeJavaScript('Notification.permission'), 'granted')
      manager.permission(url, 'notifications', false)
      assert.equal(await web.executeJavaScript('Notification.permission'), 'denied')
      manager.permission(url, 'notifications', null)
      assert.equal(store.decision(url, 'notifications'), undefined)
      assert.throws(() => manager.permission('file:///tmp', 'media', true))
      assert.throws(() => manager.permission(url, 'openExternal', true))
      for (const origin of [
        'http://example.test',
        'http://localhost.example.test',
        'http://127.1.2.3.example.test',
        'http://192.168.0.1',
      ]) {
        assert.throws(() => manager.permission(origin, 'media', true), /HTTPS/)
        manager.permission(origin, 'media', false)
        assert.equal(store.decision(origin, 'media'), false)
        manager.permission(origin, 'media', null)
      }
      for (const origin of ['http://localhost', 'http://127.1.2.3', 'http://[::1]', 'https://example.test']) {
        manager.permission(origin, 'notifications', true)
        assert.equal(store.decision(origin, 'notifications'), true)
        manager.permission(origin, 'notifications', null)
      }
      console.log('PASS persistent Chromium permissions, revocation and invalid inputs')
      assert.equal(manager.canSleep(web), true)
      // Exercise a real pending permission request without interacting with a native dialog.
      const show = dialog.showMessageBox
      let respond
      dialog.showMessageBox = () =>
        new Promise((resolve) => {
          respond = resolve
        })
      try {
        const pending = web.executeJavaScript('Notification.requestPermission()', true)
        await wait(() => !!respond)
        assert.equal(manager.canSleep(web), false)
        respond({ response: 0 })
        assert.equal(await pending, 'denied')
        assert.equal(manager.canSleep(web), true)
      } finally {
        dialog.showMessageBox = show
      }
      manager.permission(url, 'notifications', null)
      // Use a real tab view, as in Vela. A new document on the same origin must
      // never receive a permission from the previous document's dialog.
      const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true } })
      win.contentView.addChildView(view)
      const tab = view.webContents
      let promptOptions, owner
      dialog.showMessageBox = (parent, options) =>
        new Promise((resolve) => {
          owner = parent
          promptOptions = options
          respond = resolve
        })
      try {
        await tab.loadURL(url + '/first')
        const before = tab.listenerCount('did-start-navigation')
        for (const test of ['navigate', 'clear', 'hide']) {
          respond = undefined
          await tab.executeJavaScript('void Notification.requestPermission()', true)
          await wait(() => !!respond)
          assert.equal(owner, win)
          assert.equal(promptOptions.signal.aborted, false)
          assert.equal(manager.canSleep(tab), false)
          if (test === 'navigate') await tab.loadURL(url + '/different')
          if (test === 'clear') await manager.clear(['permissions'])
          if (test === 'hide') view.setVisible(false)
          else assert.equal(promptOptions.signal.aborted, true)
          respond({ response: 1 })
          await wait(() => manager.canSleep(tab))
          assert.equal(store.decision(url, 'notifications'), undefined)
          assert.equal(tab.listenerCount('did-start-navigation'), before)
        }
        respond = undefined
        assert.equal(await tab.executeJavaScript('Notification.requestPermission()', true), 'denied')
        assert.equal(respond, undefined)
        view.setVisible(true)
        const accepted = tab.executeJavaScript('Notification.requestPermission()', true)
        await wait(() => !!respond)
        respond({ response: 1 })
        assert.equal(await accepted, 'granted')
        assert.equal(store.decision(url, 'notifications'), true)
        const childPermission = await tab.executeJavaScript(
          'new Promise(resolve => { const f=document.createElement("iframe");' +
            'f.onload=()=>resolve(f.contentWindow.Notification.permission);f.src="/embedded";document.body.append(f) })',
        )
        assert.equal(childPermission, 'denied')
        manager.permission(url, 'notifications', null)
      } finally {
        dialog.showMessageBox = show
        win.contentView.removeChildView(view)
        tab.close()
      }
      console.log(
        'PASS secure permission origins, real tab ownership, hidden and embedded documents, stale dialogs',
      )
      // Query a stored grant only. No camera or microphone device is opened.
      manager.permission(url, 'media', true)
      assert.equal(manager.canSleep(web), false)
      assert.equal(
        await web.executeJavaScript('navigator.permissions.query({name:"camera"}).then(p=>p.state)'),
        'granted',
      )
      manager.permission(url, 'media', false)
      assert.equal(manager.canSleep(web), false)
      await web.executeJavaScript('location.hash="same-document"')
      assert.equal(manager.canSleep(web), false)
      await web.loadURL(url + '/fresh')
      assert.equal(manager.canSleep(web), true)
      console.log('PASS tab sleep guards for pending requests and media grants until document replacement')
      const fetchMetric = (host) =>
        web.executeJavaScript(
          'fetch(' +
            JSON.stringify('http://test.' + host + ':' + port + '/metric') +
            ').then(r=>r.text()).catch(()=>"blocked")',
        )
      for (const host of ['doubleclick.net', 'statcounter.com'])
        assert.equal(await fetchMetric(host), 'blocked')
      assert.equal(trackingRequests, 0)
      store.set({ blockAds: false, blockTrackers: false })
      for (const host of ['doubleclick.net', 'statcounter.com']) assert.equal(await fetchMetric(host), 'ok')
      assert.equal(trackingRequests, 2)
      console.log('PASS local ad and tracker filtering and live settings changes')
      // Both origins use the same loopback server. Chromium treats localhost and 127.0.0.1
      // as distinct, trustworthy sites, allowing Secure cookies without a test certificate.
      const third = 'http://localhost:' + port
      const cookieProbe = (origin, value) =>
        web.executeJavaScript(
          'fetch(' +
            JSON.stringify(origin + '/cookie/' + value) +
            ', {credentials:"include"}).then(r=>r.text())',
        )
      const storedProbe = async (origin) => (await ses.cookies.get({ url: origin, name: 'probe' }))[0]?.value
      store.set({ blockCookies: false })
      assert.equal(await cookieProbe(third, 'before'), '')
      assert.equal(await storedProbe(third), 'before')
      assert.equal(await cookieProbe(third, 'allowed'), 'probe=before')
      store.set({ blockCookies: true })
      assert.equal(await cookieProbe(third, 'blocked'), '')
      assert.equal(await storedProbe(third), 'allowed')
      assert.equal(await cookieProbe(url, 'first'), 'profile=vela')
      assert.equal(await storedProbe(url), 'first')
      store.set({ blockCookies: false })
      assert.equal(await cookieProbe(third, 'after'), 'probe=allowed')
      assert.equal(await storedProbe(third), 'after')
      store.set({ blockCookies: true })
      console.log('PASS third-party Cookie and Set-Cookie filtering, first-party access and live toggles')
      // A 1.1 profile persisted the old prompt default alongside the selected directory.
      const profile = path.join(dir, 'upgraded')
      const legacy = new (require('../dist/vela.node').Database)(profile, false)
      legacy.call('set', JSON.stringify({ askDownload: true, downloadDir: downloads }))
      legacy.close()
      const upgraded = new Store(profile, false)
      assert.equal(upgraded.settings().downloadDir, downloads)
      assert.equal(upgraded.settings().askDownloadLocation, false)
      const otherSession = session.fromPartition('persist:protection-upgraded')
      const otherManager = new Protection(otherSession, upgraded, () => {})
      const other = new BrowserWindow({
        show: false,
        webPreferences: {
          session: otherSession,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      })
      await other.loadURL(url + '/')
      fs.writeFileSync(path.join(downloads, 'report.txt'), 'keep')
      const parallel = () => [...store.downloads(), ...upgraded.downloads()]
      web.downloadURL(url + '/parallel/one')
      web.downloadURL(url + '/parallel/two')
      other.webContents.downloadURL(url + '/parallel/three')
      // No response can finish before paths have been picked for all three items.
      await wait(() => pending.length === 3 && parallel().length === 3)
      const names = ['report (1).txt', 'report (2).txt', 'report (3).txt']
      assert.deepEqual(
        parallel()
          .map((d) => d.path)
          .sort(),
        names.map((n) => path.join(downloads, n)),
      )
      for (const response of pending) response.end()
      await wait(() => parallel().every((d) => d.state === 'completed'))
      assert.equal(fs.readFileSync(path.join(downloads, 'report.txt'), 'utf8'), 'keep')
      assert.deepEqual(names.map((n) => fs.readFileSync(path.join(downloads, n), 'utf8').trimEnd()).sort(), [
        'fixture one',
        'fixture three',
        'fixture two',
      ])
      other.destroy()
      otherManager.dispose()
      upgraded.set({ askDownloadLocation: true })
      upgraded.close()
      const reopened = new Store(profile, false)
      assert.equal(reopened.settings().askDownloadLocation, true)
      assert.equal(reopened.settings().downloadDir, downloads)
      reopened.close()
      console.log(
        'PASS automatic Windows Downloads, 1.1 settings upgrade, concurrent filenames across profiles',
      )

      // Inspect the actual DownloadItem before Chromium opens a native dialog. Route the
      // inert test response to a temporary text file to avoid interaction on test machines.
      async function prompt(ext, expectedTitle) {
        const destination = path.join(downloads, 'prompt-' + ext + '.txt')
        let options
        ses.once('will-download', (_, item) => {
          options = item.getSaveDialogOptions()
          item.setSavePath(destination)
        })
        web.downloadURL(url + '/prompt/' + ext)
        await wait(() => store.downloads().some((d) => d.path === destination && d.state === 'completed'))
        assert.equal(options.title, expectedTitle)
        if (ext === 'bidi') {
          assert.equal(path.dirname(options.defaultPath), downloads)
          assert.doesNotMatch(options.defaultPath, /\p{Cf}/u)
        } else assert.equal(options.defaultPath, path.join(downloads, 'sample.' + ext))
        assert.equal(fs.readFileSync(destination, 'utf8'), 'plain fixture')
      }
      for (const ext of ['exe', 'exe.txt', 'cmd.zip', 'jpg', 'bidi'])
        await prompt(ext, 'Проверьте источник перед сохранением файла')
      store.set({ askDownloadLocation: true })
      await prompt('txt', 'Сохранить файл')
      store.set({ askDownloadLocation: false, downloadDir: dir })
      store.clearDownloads()
      console.log(
        'PASS warnings for executable names, double extensions, active content, directional controls and optional save dialog',
      )
      const first = () => store.data().downloads[0]
      const beforeDownload = changes
      fs.writeFileSync(path.join(dir, 'sample.txt'), 'original')
      web.downloadURL(url + '/file')
      await wait(() => first()?.received > 0)
      assert.equal(manager.canSleep(web), false)
      const id = first().id
      manager.download(id, 'pause')
      await wait(() => first().state === 'paused')
      assert.equal(manager.canSleep(web), false)
      manager.download(id, 'resume')
      await wait(() => first().state === 'completed')
      assert.equal(manager.canSleep(web), true)
      assert.equal(first().received, chunk.length * 32)
      assert.equal(fs.readFileSync(path.join(dir, 'sample.txt'), 'utf8'), 'original')
      assert.equal(fs.statSync(path.join(dir, 'sample (1).txt')).size, chunk.length * 32)
      web.downloadURL(url + '/file')
      await wait(() => first().id !== id)
      manager.download(first().id, 'cancel')
      await wait(() => first().state === 'cancelled')
      assert.equal(manager.canSleep(web), true)
      manager.download(first().id, 'remove')
      assert.equal(first().id, id)
      assert.equal(changes, beforeDownload)
      assert.ok(downloadChanges >= 7)
      console.log('PASS real Chromium downloads, collision handling, pause, resume, cancellation and removal')
      await manager.clear(['cookies', 'cache', 'permissions', 'downloads', 'history'])
      assert.equal(changes, beforeDownload + 1)
      assert.equal((await ses.cookies.get({ url })).length, 0)
      assert.equal(await web.executeJavaScript('localStorage.getItem("test")'), null)
      assert.equal(store.data().downloads.length, 0)
      assert.ok(fs.existsSync(path.join(dir, 'sample (1).txt')))
      win.destroy()
      manager.dispose()
      store.close()
      server.close()
      console.log('PASS real cookies, site storage and download-list clearing without deleting files')
      app.exit(0)
    })
    .catch((e) => {
      console.error(e)
      app.exit(1)
    })
}
