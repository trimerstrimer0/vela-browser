const { chromium } = require('playwright-core')
const assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url')
const { buildSync } = require('esbuild')
const { compileFunction } = require('node:vm')
const fs = require('node:fs')
const cwd = path.resolve(__dirname, '..')
const output =
  process.env.VELA_UI_OUTPUT || fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vela-ui-'))
fs.mkdirSync(output, { recursive: true })
const shared = { exports: {} }
const code = buildSync({
  entryPoints: [path.join(cwd, 'src/shared.ts')],
  bundle: true,
  platform: 'node',
  write: false,
}).outputFiles[0].text
compileFunction(code, ['module', 'exports'])(shared, shared.exports)
const { defaults } = shared.exports
;(async () => {
  const browser = await chromium.launch({
    ...(process.env.VELA_UI_CHROME ? { executablePath: process.env.VELA_UI_CHROME } : { channel: 'chrome' }),
    headless: true,
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 1180, height: 776 },
      locale: 'ru-RU',
      serviceWorkers: 'block',
    })
    const page = await context.newPage(),
      errors = []
    page.on('pageerror', (e) => {
      errors.push(e)
      console.log(e.message)
    })
    page.setDefaultTimeout(2400)
    await context.route('**/*', (r) => (r.request().url().startsWith('file:') ? r.continue() : r.abort()))
    await page.addInitScript((settings) => {
      const profile = { id: 'default', name: 'Личный' },
        tab = {
          id: 't1',
          internal: 'settings',
          section: 'profiles',
          url: '',
          title: 'Настройки',
          pinned: false,
        }
      const s = (window.fixture = {
        tabs: [tab],
        active: tab.id,
        library: {
          bookmarks: [],
          folders: [],
          closed: [],
          downloads: [],
          history: [],
          frequent: [],
          notes: [],
          permissions: [],
        },
        settings,
        version: '1.3.3',
        profile,
        profiles: [profile],
        extensions: [],
        windowId: 1,
        privateMode: false,
        fullscreen: false,
        maximized: false,
        aiConfigured: false,
      })
      const handlers = new Set(),
        calls = (window.calls = []),
        source = {
          id: 'a',
          name: 'Default',
          browser: 'Google Chrome',
          bookmarks: true,
          history: true,
          blockThirdParty: true,
        }
      window.emit = (n, p) => {
        for (const fn of handlers) fn(n, p)
      }
      window.patch = (diff) => {
        Object.assign(s, diff)
        window.emit('state', { ...s })
      }
      window.vela = {
        request: async (n, v) => {
          calls.push([n, v])
          if (n === 'init') return s
          if (n === 'browserProfiles') return [source]
          if (n === 'prepareImport') return { ...source, ...v, ticket: 'demo', destination: profile.name }
          if (n === 'importBrowser') return { bookmarks: 10, history: 36 }
          if (n === 'suggest') return []
          if (n === 'history') return window.testHistory || []
          if (n === 'set') window.patch({ settings: { ...s.settings, ...v } })
          if (window.extra) return window.extra(n, v)
        },
        listen(fn) {
          handlers.add(fn)
          return () => handlers.delete(fn)
        },
      }
    }, defaults)
    await page.goto(pathToFileURL(path.join(cwd, 'dist/index.html')).href)
    const click = (s) => page.locator(s).first().click(),
      count = (s) => page.locator(s).count()
    const ready = () =>
      page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      )
    await click('.vp-import-scan')
    await click('.vp-import-run')
    await ready()
    assert.equal(await count('.vp-import-dialog input:checked'), 0)
    assert.equal(await count('.vp-import-cancel:focus'), 1)
    await page.screenshot({ path: path.join(output, 'Vela-Import-1.3.3.png') })
    await click('[name=passwordManager]')
    await click('[name=cookiePreference]')
    await page.keyboard.press('Escape')
    await ready()
    assert.equal(await count('dialog[open]'), 0)
    assert.equal(await page.evaluate(() => calls.filter(([n]) => n === 'cancelImport').length), 1)
    assert.equal(await page.evaluate(() => calls.some(([n]) => n === 'importBrowser')), false)
    await page.setViewportSize({ width: 760, height: 510 })
    await click('.vp-import-run')
    await ready()
    assert.equal(await count('.vp-import-dialog input:checked'), 0)
    assert(
      await page
        .locator('dialog[open]')
        .evaluate((d) => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().bottom <= innerHeight),
    )
    await click('[name=cookiePreference]')
    await click('.vp-import-confirm')
    await page.waitForSelector('.vp-import-result')
    assert.deepEqual(await page.evaluate(() => calls.filter(([n]) => n === 'importBrowser')[0][1]), {
      ticket: 'demo',
      passwordManager: false,
      cookiePreference: true,
    })
    console.log('PASS import review default, cancel, reset, compact layout, opt-in, result')
    await page.fill('.vp-search input', 'ключи доступа')
    await page.keyboard.press('Enter')
    await ready()
    assert(await page.evaluate(() => calls.some(([n, arg]) => n === 'settingsSearch' && arg === 'security')))
    await page.evaluate(() =>
      patch({
        active: 't2',
        tabs: [{ id: 't2', url: 'https://accounts.google.com/', title: 'Google', zoom: 100 }],
      }),
    )
    await ready()
    await click('.google-login button')
    assert(await page.evaluate(() => calls.some(([n]) => n === 'googleAccount')))
    await click('.google-login .ib')
    await ready()
    assert.equal(await count('.google-login'), 0)
    await page.setViewportSize({ width: 1180, height: 776 })
    await page.evaluate(() => patch({ active: 't3', tabs: [{ id: 't3', url: '', title: 'Новая вкладка' }] }))
    await ready()
    await page.evaluate(() => {
      emit('downloadEvent', { phase: 'started', name: 'Архив.zip' })
      for (const a of document
        .getAnimations()
        .filter((a) => a.effect.target.className?.startsWith?.('download-'))) {
        a.pause()
        a.currentTime = 190
      }
    })
    assert.equal(await page.locator('.download-flight').evaluate((el) => el.getAnimations().length), 1)
    await page.screenshot({
      path: path.join(output, 'Vela-Flight-1.3.3.png'),
      clip: { x: 655, y: 0, width: 525, height: 90 },
    })
    await page.evaluate(() => {
      for (const animation of document.getAnimations())
        if (animation.playState === 'paused') animation.finish()
      emit('downloadEvent', { phase: 'completed', name: 'Записки.pdf' })
    })
    await ready()
    await page.waitForTimeout(180)
    await page.screenshot({
      path: path.join(output, 'Vela-Notice-1.3.3.png'),
      clip: { x: 455, y: 0, width: 725, height: 90 },
    })
    await click('.download-notice button')
    await ready()
    assert.equal(await count('.download-notice'), 0)
    assert(await page.locator('.library-slot').isVisible())
    await page.evaluate(() =>
      patch({
        library: {
          ...fixture.library,
          downloads: ['note.pdf', 'setup.exe', 'part.zip'].map((name, i) => ({
            name,
            id: String(i),
            path: 'C:/Fixture/' + name,
            received: 100,
            total: 100,
            state: i === 2 ? 'progressing' : 'completed',
            time: Date.now(),
          })),
        },
      }),
    )
    await ready()
    assert.equal(await count('.vl-file-name'), 2)
    await page.locator('.vl-file-name').first().click()
    assert.deepEqual(await page.evaluate(() => calls.find(([n]) => n === 'download')[1]), {
      id: '0',
      action: 'open',
    })
    await page.evaluate(() => {
      patch({ settings: { ...fixture.settings, reducedMotion: true } })
    })
    await ready()
    await page.evaluate(() => emit('downloadEvent', { phase: 'started', name: 'test.pdf' }))
    assert.equal(await page.locator('.download-flight').evaluate((el) => el.getAnimations().length), 0)
    await page.evaluate(() => emit('downloadEvent', { phase: 'interrupted', name: 'Эскиз.jpg' }))
    await page.waitForSelector('.download-notice[data-warning=true]')
    await click('.download-notice .ib')
    await page.evaluate(() => patch({ settings: { ...fixture.settings, downloadNotifications: false } }))
    await ready()
    await page.evaluate(() => emit('downloadEvent', { phase: 'completed', name: 'Архив.zip' }))
    await ready()
    assert.equal(await count('.download-notice'), 0)
    console.log(
      'PASS settings search, Google fallback, flight, notifications, open panel, reduced motion and disabled alerts',
    )
    await require('./history-ui.cjs')({ page, ready, click, count, output })
    console.log('UI screenshots', output)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
