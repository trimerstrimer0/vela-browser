// Optional live Internet check. Build first, then run node test/online.cjs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { setTimeout: wait } = require('node:timers/promises')
const target = 'https://example.com/'

if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..')
  assert.ok(fs.existsSync(path.join(root, 'dist/main.cjs')), 'Build Vela first')
  const dir = fs.mkdtempSync(path.join(root, '.online-test-'))
  try {
    const run = spawnSync(require('electron'), [__filename, dir], { stdio: 'inherit', timeout: 50000 })
    if (run.error) throw run.error
    assert.equal(run.status, 0)
    assert.ok(fs.existsSync(path.join(dir, 'passed')), 'Electron stopped before finishing the test')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
} else {
  const { app, BrowserWindow } = require('electron')
  const dir = process.argv[2]
  app.setPath('userData', dir)
  app.setPath('sessionData', dir)
  app.disableHardwareAcceleration()
  let status, failure
  app.on('web-contents-created', (_, wc) => {
    wc.on('did-navigate', (_, url, code) => {
      if (url === target) status = code
    })
    wc.on('did-fail-load', (_, code, message, url, mainFrame) => {
      if (mainFrame && url === target && code !== -3) failure = new Error(message + ' (' + code + ')')
    })
  })
  require('../dist/main.cjs')
  const deadline = Date.now() + 40000
  async function until(test, label) {
    do {
      if (failure) throw failure
      const result = await test()
      if (result) return result
      await wait(50)
    } while (Date.now() < deadline)
    throw new Error('Timed out waiting for ' + label)
  }
  app
    .whenReady()
    .then(async () => {
      const w = await until(
        () =>
          BrowserWindow.getAllWindows().find(
            (w) => w.webContents.getURL() === 'vela://app/index.html' && !w.webContents.isLoadingMainFrame(),
          ),
        'Vela',
      )
      const ui = (script) => w.webContents.executeJavaScript(script)
      await until(
        () => ui('!!document.querySelector(".start-search input")?.getClientRects().length'),
        'home search field',
      )
      await ui(
        '(() => {const el = document.querySelector(".start-search input"); el.focus(); el.value = ' +
          JSON.stringify(target) +
          '; el.dispatchEvent(new Event("input", {bubbles:true})); el.form.requestSubmit()})()',
      )
      const view = await until(
        () =>
          w.contentView.children.find(
            (v) =>
              v.webContents?.getURL() === target &&
              !v.webContents.isLoadingMainFrame() &&
              v.getVisible() &&
              v.getBounds().width > 150,
          ),
        'visible page',
      )
      assert.equal(status, 200)
      const page = await view.webContents.executeJavaScript(
        '({title:document.title, text:document.body.innerText.slice(0,300), secure:isSecureContext})',
      )
      assert.match(page.text, /Example Domain|documentation examples|примерах документации/i)
      assert.equal(page.secure, true)
      await until(
        () => ui('!!document.querySelector(".omnibox .secure")?.getClientRects().length'),
        'HTTPS indicator',
      )
      const indicator = await ui('document.querySelector(".omnibox .secure").title')
      assert.match(indicator, /HTTPS/)
      assert.equal(await ui('document.querySelector(".omnibox input").value'), target)
      console.log('Live navigation passed', target, status, page.title, indicator)
      fs.writeFileSync(path.join(dir, 'passed'), 'ok')
      w.close()
    })
    .catch((error) => {
      console.error(error)
      app.exit(1)
    })
}
