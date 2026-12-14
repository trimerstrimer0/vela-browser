// Run with node test/extras.cjs. Uses a separate, disposable Electron profile.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { spawnSync } = require('node:child_process')

if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..')
  const dir = fs.mkdtempSync(path.join(root, '.extras-test-'))
  try {
    require('esbuild').buildSync({
      entryPoints: [path.join(root, 'src/main/extras.ts')],
      bundle: true,
      outfile: path.join(dir, 'extras.cjs'),
      platform: 'node',
      external: ['electron'],
    })
    fs.copyFileSync(
      path.join(root, 'node_modules/@mozilla/readability/Readability.js'),
      path.join(dir, 'Readability.js'),
    )
    const run = spawnSync(require('electron'), [__filename, dir], { stdio: 'inherit', timeout: 45000 })
    if (run.error) throw run.error
    process.exitCode = run.status ?? 1
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
} else {
  const { app, BrowserWindow, dialog, session } = require('electron')
  const dir = process.argv[2]
  app.setPath('userData', dir)
  app.disableHardwareAcceleration()
  app
    .whenReady()
    .then(async () => {
      const { Extras } = require(path.join(dir, 'extras.cjs'))
      const ses = session.fromPartition('persist:extras-test')
      const x = new Extras(dir, ses, false)
      await x.init()
      const win = new BrowserWindow({
        show: false,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      const web = win.webContents
      const server = http.createServer((_, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(
          '<!doctype html><title>Сад на крыше</title><article><h1>Сад на крыше</h1>' +
            '<p>На крыше городского дома есть сад. Летом здесь выращивают фрукты, цветы и овощи. В октябре собирают урожай.</p>'.repeat(
              16,
            ) +
            '<textarea>FORM_TEXT</textarea><p hidden>HIDDEN_TEXT</p><input type=password value=PASSWORD><div contenteditable>EDIT_TEXT</div></article>',
        )
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const url = 'http://127.0.0.1:' + server.address().port + '/'
      const loadArticle = () =>
        Promise.all([require('node:events').once(web, 'did-stop-loading'), web.loadURL(url)])
      await loadArticle()
      const article = await x.reader(web)
      assert.match(article.title, /Сад на крыше/)
      assert.ok(article.text.includes('урожай.\n\nНа крыше'))
      assert.doesNotMatch(article.text, /FORM_TEXT|HIDDEN_TEXT|PASSWORD|EDIT_TEXT/)
      assert.equal(await web.executeJavaScript('document.querySelector("textarea").value'), 'FORM_TEXT')
      console.log('PASS isolated plain-text Reader mode and original DOM')
      const filePath = path.join(dir, 'capture.png')
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      assert.ok(await x.capture(win, web))
      const png = fs.readFileSync(filePath)
      assert.equal(png.toString('ascii', 1, 4), 'PNG')
      assert.ok(png.byteLength > 5000)
      console.log('PASS viewport capture', png.byteLength, 'bytes')
      const ext = path.join(dir, 'extension')
      fs.mkdirSync(ext)
      fs.writeFileSync(
        path.join(ext, 'manifest.json'),
        JSON.stringify({
          name: 'Local test extension',
          version: '1.0',
          manifest_version: 3,
          permissions: ['storage'],
          optional_host_permissions: ['https://example.test/*'],
          content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['test.js'], run_at: 'document_end' }],
        }),
      )
      fs.writeFileSync(path.join(ext, 'test.js'), 'document.documentElement.dataset.vela = "ok"')
      const picked = (folder) =>
        (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }))
      dialog.showMessageBox = async () => assert.fail('Unsafe paths cannot reach the consent dialog')
      for (const bad of [
        '\\\\example.invalid\\share\\extension',
        '//example.invalid/share',
        '..\\extension',
        path.join(ext, '..', 'nested') + '\\..\\extension',
      ]) {
        picked(bad)
        await assert.rejects(x.install(win))
      }
      const linked = path.join(ext, 'linked')
      const outside = path.join(dir, 'outside')
      fs.mkdirSync(outside)
      fs.symlinkSync(outside, linked, 'junction')
      picked(ext)
      await assert.rejects(x.install(win), /без ссылок/)
      picked(linked)
      await assert.rejects(x.install(win), /без ссылок/)
      fs.unlinkSync(linked)
      fs.linkSync(path.join(ext, 'test.js'), path.join(outside, 'duplicate.js'))
      picked(ext)
      await assert.rejects(x.install(win), /без ссылок/)
      fs.unlinkSync(path.join(outside, 'duplicate.js'))
      const script = path.join(ext, 'test.js')
      const firstScript = fs.readFileSync(script)
      dialog.showMessageBox = async (_owner, prompt) => {
        assert.equal(prompt.defaultId, 0)
        assert.equal(prompt.cancelId, 0)
        assert.match(prompt.detail, /http:\/\/127\.0\.0\.1\/\*/)
        assert.match(prompt.detail, /storage/)
        assert.match(prompt.detail, /https:\/\/example\.test\/\*/)
        fs.appendFileSync(script, '\n// edit while prompt open')
        return { response: 1 }
      }
      await assert.rejects(x.install(win), /изменились/)
      assert.deepEqual(x.list(), [])
      fs.writeFileSync(script, firstScript)
      dialog.showMessageBox = async () => ({ response: 1 })
      assert.ok(await x.install(win))
      const [entry] = x.list()
      assert.equal(entry.name, 'Local test extension')
      await loadArticle()
      assert.equal(await web.executeJavaScript('document.documentElement.dataset.vela'), 'ok')
      ses.extensions.removeExtension(entry.id)
      const restarted = new Extras(dir, ses, false)
      await restarted.init()
      assert.deepEqual(restarted.list(), [entry])
      restarted.dispose()
      const savedFile = path.join(dir, 'extensions.json')
      const [saved] = JSON.parse(fs.readFileSync(savedFile, 'utf8'))
      assert.ok(saved.approval)
      dialog.showMessageBox = async () => assert.fail('Changed extensions must remain disabled on startup')
      const verifyDisabled = async () => {
        const current = new Extras(dir, ses, false)
        await current.init()
        assert.equal(current.list().length, 1)
        assert.equal(current.list()[0].version, '')
        assert.equal(ses.extensions.getExtension(entry.id), null)
        return current
      }
      fs.appendFileSync(script, '\n// updated fixture')
      const disabled = await verifyDisabled()
      assert.equal(JSON.parse(fs.readFileSync(savedFile, 'utf8'))[0].approval, undefined)
      dialog.showMessageBox = async () => ({ response: 0 })
      assert.equal(await disabled.install(win), false)
      assert.equal(ses.extensions.getExtension(entry.id), null)
      dialog.showMessageBox = async (_owner, prompt) => {
        assert.match(prompt.message, /заново/)
        return { response: 1 }
      }
      assert.ok(await disabled.install(win))
      assert.deepEqual(disabled.list(), [entry])
      disabled.dispose()
      fs.writeFileSync(script, firstScript)
      const second = path.join(dir, 'second')
      fs.cpSync(ext, second, { recursive: true })
      for (const changed of [
        { ...saved, path: second },
        { ...saved, approval: undefined },
      ]) {
        fs.writeFileSync(savedFile, JSON.stringify([changed]))
        const rejected = await verifyDisabled()
        await rejected.remove(entry.id)
        assert.deepEqual(rejected.list(), [])
        rejected.dispose()
      }
      console.log(
        'PASS extension grants, local paths, file integrity, confirmation, reapproval, persistence and removal',
      )
      const api = 'https://example.invalid/v1/chat/completions'
      const key = 'test-only-' + require('node:crypto').randomUUID()
      const incognito = new Extras(dir, session.fromPartition('extras-private'), true)
      await incognito.init()
      assert.equal(incognito.aiConfigured(), false)
      await assert.rejects(incognito.install(win))
      await assert.rejects(incognito.saveKey(key, api))
      await assert.rejects(x.saveKey(key, 'http://example.invalid/'))
      await assert.rejects(x.saveKey(key, 'https://password@example.invalid/'))
      await x.saveKey(key, api)
      assert.ok(x.aiConfigured())
      assert.equal(fs.readFileSync(path.join(dir, 'assistant.bin')).includes(key), false)
      let calls = 0
      globalThis.fetch = async (endpoint, options) => {
        calls++
        assert.equal(endpoint, api)
        assert.equal(options.redirect, 'error')
        assert.equal(options.headers.Authorization, 'Bearer ' + key)
        const body = JSON.parse(options.body)
        const data = JSON.parse(body.messages[1].content)
        assert.equal(data.question, 'О чём статья?')
        assert.match(data.pageText, /На крыше городского дома/)
        assert.doesNotMatch(data.pageText, /FORM_TEXT|HIDDEN_TEXT|PASSWORD|EDIT_TEXT/)
        assert.equal(options.body.includes(key), false)
        return Response.json({ choices: [{ message: { content: 'О саде.' } }] })
      }
      await assert.rejects(x.ask(web, 'Вопрос', api + '/changed', 'test', url))
      await assert.rejects(x.ask(web, 'Вопрос', api, 'test', url + 'changed'))
      await assert.rejects(x.ask(web, 'x'.repeat(4001), api, 'test', url))
      assert.equal(calls, 0)
      assert.equal(await x.ask(web, 'О чём статья?', api, 'test', url), 'О саде.')
      assert.equal(calls, 1)
      await x.saveKey('', api)
      assert.equal(x.aiConfigured(), false)
      console.log('PASS safeStorage, private mode, endpoint binding, AI via local fetch stub')
      server.close()
      win.destroy()
      app.exit(0)
    })
    .catch((e) => {
      console.error(e)
      app.exit(1)
    })
}
