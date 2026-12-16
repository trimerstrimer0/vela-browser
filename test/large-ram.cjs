// Windows. Build first. Run with node test/large-ram.cjs background|foreground [build directory] [count].
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { spawnSync, execFile } = require('node:child_process')
const { once } = require('node:events')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const root = path.resolve(__dirname, '..')
assert.equal(process.platform, 'win32')

async function waitFor(test, description) {
  const end = Date.now() + 30000
  do {
    const result = await test()
    if (result) return result
    await delay(80)
  } while (Date.now() < end)
  throw Error('Timed out waiting for ' + description)
}

if (!process.versions.electron) {
  const mode = process.argv[2] || 'background'
  const build = path.resolve(process.argv[3] || root)
  const count = Number(process.argv[4] || 32)
  assert.ok(['background', 'foreground'].includes(mode))
  assert.ok(Number.isInteger(count) && count >= 10 && count <= 128)
  const { name, productName, version } = require(path.join(build, 'package.json'))
  const dir = fs.mkdtempSync(path.join(root, '.heavy-test-'))
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name, productName, version, main: 'entry.cjs' }),
    )
    fs.writeFileSync(path.join(dir, 'entry.cjs'), 'require(' + JSON.stringify(__filename) + ')')
    const child = spawnSync(
      require('electron'),
      [dir, dir, mode, build, String(count), '--user-data-dir=' + dir],
      {
        stdio: 'inherit',
        windowsHide: true,
        timeout: 115000,
        env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir, TEMP: dir, TMP: dir },
      },
    )
    if (child.error) throw child.error
    assert.equal(child.status, 0)
    assert.ok(fs.existsSync(path.join(dir, 'passed')), 'Test exited prematurely')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
} else {
  const { app, BrowserWindow, Menu, dialog } = require('electron')
  const [dir, mode, build, number] = process.argv.slice(2)
  const count = Number(number)
  assert.equal(process.env.LOCALAPPDATA, dir)
  assert.equal(process.env.APPDATA, dir)
  app.setPath('userData', dir)
  app.setPath('sessionData', dir)
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
  app.commandLine.appendSwitch('no-proxy-server')
  app.on('browser-window-created', (_, w) => {
    w.show = () => {}
  })
  dialog.showErrorBox = (title, reason) => {
    console.error(title, reason)
    app.exit(1)
  }
  require(path.join(build, 'dist/main.cjs'))
  const ready = new Set()
  const server = http.createServer((req, res) => {
    const match = /^\/(ready|tab)\/(\d+)$/.exec(req.url)
    if (!match) return res.writeHead(204).end()
    const i = Number(match[2])
    if (match[1] === 'ready') {
      ready.add(i)
      return res.writeHead(204).end()
    }
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    res.end(
      '<!doctype html><title>Fixture ' +
        i +
        '</title><textarea></textarea><main></main><script>' +
        'window.payload=new Uint8Array(24*1024*1024).fill(' +
        (i + 1) +
        ');' +
        'const main=document.querySelector("main");for(let j=0;j<1000;j++){const p=document.createElement("p");p.textContent="Row "+j;main.append(p)}' +
        'fetch("/ready/' +
        i +
        '")</script>',
    )
  })

  async function measure() {
    const pids = app.getAppMetrics().map((m) => m.pid)
    assert.ok(pids.includes(process.pid) && pids.length >= 3)
    const script = [
      "$ErrorActionPreference='Stop'",
      '$ids=@(' + pids.join(',') + ')',
      'for($i=0;$i -lt 3;$i++) {',
      '  $rows=@(Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "Name LIKE \'electron%\'" | Where-Object { $_.IDProcess -in $ids })',
      '  if ($rows.Count -ne $ids.Count) {exit 0}',
      '  ($rows | Measure-Object WorkingSetPrivate -Sum).Sum',
      '  Start-Sleep -Milliseconds 160',
      '}',
    ].join('\n')
    const { stdout } = await promisify(execFile)(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 12000 },
    )
    const values = stdout
      .trim()
      .split(/\s+/)
      .map(Number)
      .sort((a, b) => a - b)
    if (values.length !== 3 || !values[0]) return false
    return { processes: pids.length, privateMiB: Math.round(values[1] / 1048576) }
  }

  async function run() {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = (i) => 'http://127.0.0.1:' + server.address().port + '/tab/' + i
    const win = await waitFor(
      () =>
        BrowserWindow.getAllWindows().find(
          (w) => w.webContents.getURL() === 'vela://app/index.html' && !w.webContents.isLoadingMainFrame(),
        ),
      'shell',
    )
    const ui = (script) => win.webContents.executeJavaScript(script)
    const request = (name, arg) =>
      ui('window.vela.request(' + JSON.stringify(name) + ',' + JSON.stringify(arg) + ')')
    const state = () => request('init')
    const page = (i) =>
      waitFor(
        () =>
          win.contentView.children.find(
            (v) => v.webContents?.getURL() === url(i) && !v.webContents.isLoading(),
          )?.webContents,
        'page ' + i,
      )
    await waitFor(() => ui('!!document.querySelector(".shell")'), 'React')
    await request('navigate', url(0))
    const first = await page(0)
    await first.executeJavaScript(
      '(()=>{const t=document.querySelector("textarea"); t.value="draft";t.dispatchEvent(new Event("input",{bubbles:true}))})()',
    )
    // Sample committed private bytes separately from Windows resident working sets.
    let maxPrivateKiB = 0
    let peakProcesses = 0
    const sample = () => {
      const metrics = app.getAppMetrics()
      peakProcesses = Math.max(peakProcesses, metrics.length)
      maxPrivateKiB = Math.max(
        maxPrivateKiB,
        metrics.reduce((n, m) => n + (m.memory.privateBytes ?? 0), 0),
      )
    }
    sample()
    const sampler = setInterval(sample, 100)
    const start = Date.now()
    const menu = Menu.buildFromTemplate
    try {
      if (mode === 'background')
        Menu.buildFromTemplate = (items) => ({
          popup() {
            const action = items.find((item) =>
              ['Open link in new tab', 'Открыть ссылку в новой вкладке'].includes(item.label),
            )
            assert.ok(action)
            action.click()
          },
        })
      for (let i = 1; i < count; i++) {
        if (mode === 'foreground') await request('open', url(i))
        else
          first.emit(
            'context-menu',
            {},
            {
              linkURL: url(i),
              srcURL: '',
              selectionText: '',
              mediaType: 'none',
              editFlags: {},
              isEditable: false,
            },
          )
      }
    } finally {
      Menu.buildFromTemplate = menu
    }
    const loaded = (s) => s.tabs.filter((t) => !t.sleeping).length
    const initial = await waitFor(async () => {
      const s = await state()
      assert.equal(s.tabs.length, count)
      assert.ok(s.tabs.every((t, i) => !t.error && t.url === url(i)))
      return s.tabs.every((t, i) => t.sleeping || (!t.loading && ready.has(i))) && s
    }, 'fixture allocations')
    const completed = Date.now()
    const ids = initial.tabs.map((t) => t.id)
    assert.equal(new Set(ids).size, count)
    const target = initial.settings.maxLiveTabs
    console.log(
      JSON.stringify({
        version: app.getVersion(),
        mode,
        count,
        target,
        loadedPages: ready.size,
        loadMS: completed - start,
      }),
    )
    if (mode === 'foreground') assert.equal(ready.size, count)
    if (mode === 'background' && build === root) assert.equal(ready.size, target)
    for (const seconds of [0, 12, 30]) {
      await delay(Math.max(0, completed + seconds * 1000 - Date.now()))
      const stats = await waitFor(measure, 'Windows process counters')
      const s = await state()
      console.log(JSON.stringify({ seconds, elapsedMS: Date.now() - completed, live: loaded(s), ...stats }))
      assert.deepEqual(
        s.tabs.map((t) => t.id),
        ids,
      )
      assert.ok(!s.tabs[0].sleeping)
      if (seconds === 30 || (seconds === 12 && build === root)) assert.ok(loaded(s) <= target)
      if (seconds === 12) {
        clearInterval(sampler)
        console.log(
          JSON.stringify({ peakProcesses, sampledPeakPrivateBytesMiB: Math.round(maxPrivateKiB / 1024) }),
        )
      }
    }
    const cold = (await state()).tabs.findIndex((t) => t.sleeping)
    assert.ok(cold > 0)
    const wake = Date.now()
    await request('select', ids[cold])
    assert.equal(await (await page(cold)).executeJavaScript('window.payload?.at(-1)'), cold + 1)
    const wakeMS = Date.now() - wake
    await request('select', ids[0])
    assert.equal(await (await page(0)).executeJavaScript('document.querySelector("textarea").value'), 'draft')
    assert.deepEqual(
      (await state()).tabs.map((t) => t.id),
      ids,
    )
    console.log(JSON.stringify({ wakeMS, draftPreserved: true }))
    fs.writeFileSync(path.join(dir, 'passed'), 'ok')
    server.close()
    win.close()
  }
  app
    .whenReady()
    .then(run)
    .catch((e) => {
      console.error(e)
      app.exit(1)
    })
}
