// Timer and presentation tests run entirely in Node with an in-memory clock.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { mkdtempSync, rmSync } = require('node:fs')
const { buildSync } = require('esbuild')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const root = join(__dirname, '..')
const temp = mkdtempSync(join(root, '.monitor-test-'))
const savedTimeout = global.setTimeout
const savedClear = global.clearTimeout
async function run() {
  buildSync({
    stdin: {
      contents:
        "export { UpdateMonitor } from './src/main/update-monitor'; export { Preferences } from './src/ui/Settings'; export { defaults } from './src/shared'",
      resolveDir: root,
    },
    bundle: true,
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    loader: { '.css': 'empty' },
    outfile: join(temp, 'monitor.cjs'),
  })
  const { UpdateMonitor, Preferences, defaults } = require(join(temp, 'monitor.cjs'))
  // Restore old settings URLs with just a mock window and no web contents.
  const { EventEmitter } = require('node:events')
  const win = Object.assign(new EventEmitter(), { webContents: new EventEmitter(), isDestroyed: () => false })
  buildSync({
    entryPoints: [join(root, 'src/main/tabs.ts')],
    bundle: true,
    platform: 'node',
    alias: { electron: 'node:events' },
    outfile: join(temp, 'tabs.cjs'),
  })
  const { Tabs } = require(join(temp, 'tabs.cjs'))
  const tabs = new Tabs(win, new EventEmitter(), { changed() {}, settings: () => defaults })
  try {
    for (const [section, expected] of [
      ['passwords', 'appearance'],
      ['settings/passwords', 'appearance'],
      ['updates', 'updates'],
      ['settings/updates', 'updates'],
      ['storage', 'storage'],
    ]) {
      tabs.restore({ active: 'old', tabs: [{ url: '', id: 'old', internal: 'settings', section }] })
      assert.ok(tabs.showingSettings(expected))
      assert.equal(tabs.snapshot().tabs[0].section, expected)
    }
  } finally {
    tabs.destroy()
  }
  console.log('PASS removed settings section fallback and update settings session restore')
  const jobs = new Set()
  global.setTimeout = (cb, ms) => {
    const job = {
      cb,
      ms,
      unref() {
        return job
      },
    }
    jobs.add(job)
    return job
  }
  global.clearTimeout = (job) => {
    jobs.delete(job)
  }
  let count = 0
  const states = []
  let result = () => Promise.resolve({ phase: 'current' })
  const monitor = new UpdateMonitor(
    (signal) => {
      count++
      return result(signal)
    },
    () => states.push(monitor.status.phase),
  )
  const tick = async (ms) => {
    assert.equal(jobs.size, 1)
    const [job] = jobs
    assert.equal(job.ms, ms)
    jobs.delete(job)
    job.cb()
    await new Promise((resolve) => setImmediate(resolve))
  }
  monitor.automatic(false)
  assert.equal(jobs.size, 0)
  monitor.automatic(true)
  monitor.automatic(true)
  await tick(15000)
  assert.equal(count, 1)
  assert.deepEqual(states, ['checking', 'current'])
  result = async () => {
    throw Error('offline')
  }
  await tick(6 * 3600000)
  assert.equal(monitor.status.phase, 'error')
  assert.ok(monitor.status.checkedAt)
  result = async () => ({ phase: 'available', version: '3.7.11' })
  await tick(6 * 3600000)
  assert.equal(monitor.status.version, '3.7.11')
  assert.equal(count, 3)
  monitor.automatic(false)
  assert.equal(jobs.size, 0)
  const first = monitor.check()
  assert.equal(first, monitor.check())
  await first
  assert.equal(count, 4)
  assert.equal(jobs.size, 0)
  let signal, resolve
  result = (s) =>
    new Promise((done) => {
      signal = s
      resolve = done
    })
  monitor.automatic(true)
  const cancelled = monitor.check()
  await Promise.resolve()
  monitor.automatic(false)
  assert.equal(signal.aborted, true)
  resolve({ phase: 'current' })
  await cancelled
  assert.equal(monitor.status.phase, 'idle')
  const closed = monitor.check()
  await Promise.resolve()
  monitor.dispose()
  assert.equal(signal.aborted, true)
  resolve({ phase: 'current' })
  await closed
  const n = states.length
  monitor.automatic(true)
  await monitor.check()
  assert.equal(states.length, n)
  assert.equal(jobs.size, 0)
  global.setTimeout = savedTimeout
  global.clearTimeout = savedClear
  console.log(
    'PASS startup delay, 6-hour checks, offline retry, sharing, manual mode, cancellation and teardown',
  )
  const render = (phase, privateMode = false, english = false) =>
    renderToStaticMarkup(
      createElement(Preferences, {
        section: 'updates',
        state: {
          version: '1.3.1',
          settings: defaults,
          privateMode,
          tabs: [],
          updates: { phase, version: '3.7.11', checkedAt: Date.now() },
        },
        t: (ru, en) => (english ? en : ru),
        call: async () => {},
        go: () => {},
      }),
    )
  const current = render('current')
  assert.ok(!current.includes('Пароли и аккаунты'))
  assert.match(current, /Новых стабильных версий нет/)
  assert.match(current, /Проверять автоматически/)
  assert.match(render('error'), /Не удалось проверить выпуск/)
  assert.match(render('checking'), /Проверяем выпуски/)
  assert.match(render('unsigned'), /Загрузка недоступна/)
  assert.match(render('available'), /Скачать 3.7.11/)
  assert.match(render('available', false, true), /Download 3.7.11/)
  const priv = render('available', true)
  assert.doesNotMatch(priv, /Проверять автоматически|Скачать 3.7.11|Проверить сейчас|3.7.11/)
  assert.match(priv, /Откройте обычное окно/)
  console.log(
    'PASS React settings for current, error, checking, unsigned, available, English and private states',
  )
}
run()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => {
    global.setTimeout = savedTimeout
    global.clearTimeout = savedClear
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
  })
