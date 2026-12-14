// Run with node test/tabs.cjs. Chromium, isolated profile, no outbound traffic.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (condition, label, timeout = 8000) => {
  const end = Date.now() + timeout
  while (!(await condition())) {
    if (Date.now() > end) throw new Error('Timeout waiting for ' + label)
    await delay(35)
  }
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
      const make = (part = 'test') => {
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
            return { language: 'ru', defaultZoom: 100, sleepMinutes: 0 }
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
      crashPage.sleep()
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
