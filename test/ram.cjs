// Windows only. Run separately: node test/ram.cjs <path-to-Vela.exe> [both|tabs|sites|home] [saver]
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { spawn, execFile } = require('node:child_process')
const { once } = require('node:events')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const { DatabaseSync } = require('node:sqlite')
const root = path.resolve(__dirname, '..')
const exe = fs.realpathSync(process.argv[2] || path.join(root, 'release', 'win-unpacked', 'Vela.exe'))
assert.equal(process.platform, 'win32')
assert.equal(path.basename(exe).toLowerCase(), 'vela.exe')

async function powershell(command, timeout = 12000, temp = root) {
  const { stdout } = await promisify(execFile)(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop';" + command],
    { windowsHide: true, timeout, env: { ...process.env, VELA_RAM_EXE: exe, TEMP: temp, TMP: temp } },
  )
  return stdout.trim()
}

// Follow parent IDs from the spawned PID. Other Vela instances are never counted.
async function sample(pid, start, seconds) {
  const rows = await powershell(
    [
      '$rootId = ' + pid,
      '$start = ' + start,
      'foreach ($t in ' + [seconds - 1, seconds, seconds + 1].join(',') + ') {',
      '  $ms = $start + 1000 * $t - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()',
      '  if ($ms -gt 0) { Start-Sleep -Milliseconds $ms }',
      '  for ($i=0; $i -lt 24; $i++) {',
      '    $rows = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "Name LIKE \'Vela%\'"',
      '    if ($rootId -in $rows.IDProcess -and $rootId -in $rows.CreatingProcessID -and ($rows | Where-Object { $_.IDProcess -eq $rootId }).WorkingSetPrivate -gt 0) { break }',
      '    Start-Sleep -Milliseconds 250',
      '  }',
      '  $tree = @{$rootId = $true}',
      '  do {',
      '    $count = $tree.Count',
      '    foreach ($r in $rows) { if ($tree.ContainsKey([int]$r.CreatingProcessID)) { $tree[[int]$r.IDProcess] = $true } }',
      '  } while ($tree.Count -ne $count)',
      '  $own = @($rows | Where-Object { $tree.ContainsKey([int]$_.IDProcess) })',
      '  if ($own.Count -lt 2 -or $own.Count -ne $tree.Count) { throw "Missing Vela process counters" }',
      '  $bytes = ($own | Measure-Object WorkingSetPrivate -Sum).Sum',
      '  $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $start',
      '  Write-Output "$age $bytes $($own.Count)"',
      '}',
    ].join('\n'),
    40000,
  )
  const samples = rows.split(/\r?\n/).map((line) => {
    const [ms, bytes, processes] = line.split(' ').map(Number)
    assert.ok(bytes > 0 && processes > 1 && ms > 0)
    return { seconds: ms / 1000, privateMiB: +(bytes / 1048576).toFixed(2), processes }
  })
  assert.equal(samples.length, 3)
  const median = samples.map((s) => s.privateMiB).sort((a, b) => a - b)[1]
  return { atSeconds: seconds, medianPrivateMiB: median, samples }
}

async function measure(tabs) {
  const temp = fs.mkdtempSync(path.join(root, '.ram-test-'))
  const dir = path.join(temp, 'Profiles', 'default')
  const file = path.join(dir, 'vela.sqlite')
  const loaded = new Set()
  const separateSites = process.argv[3] === 'sites'
  const servers = []
  const urls = []
  const serve = (req, res) => {
    const ready = /^\/ready\/(\d)$/.exec(req.url)
    if (ready) loaded.add(ready[1])
    const page = /^\/page\/(\d)$/.exec(req.url)
    if (!page) return res.writeHead(204).end()
    const id = page[1]
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(
      '<!doctype html><title>RAM ' +
        id +
        '</title><main>Vela local page ' +
        id +
        '</main>' +
        '<script>window.onload = () => {fetch("/ready/' +
        id +
        '");' +
        (id === '0'
          ? 'for(const url of ' + JSON.stringify(urls.slice(1)) + ') window.open(url,"_blank");'
          : '') +
        '}</script>',
    )
  }
  let child, done
  try {
    if (tabs) {
      for (let i = 0; i < 10; i++) {
        const host = '127.0.0.' + (separateSites ? i + 1 : 1)
        if (i === 0 || separateSites) {
          const server = http.createServer(serve)
          servers.push(server)
          server.listen(0, host)
          await once(server, 'listening')
        }
        urls.push('http://' + host + ':' + servers.at(-1).address().port + '/page/' + i)
      }
      const url = urls[0]
      // Restore only the opener. The other nine pages open at runtime.
      fs.mkdirSync(dir, { recursive: true })
      const seed = new DatabaseSync(file)
      try {
        seed.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
        if (process.argv[4] === 'saver')
          seed
            .prepare('INSERT INTO meta VALUES(?,?)')
            .run('prefs', JSON.stringify({ sleepMinutes: 5, maxLiveTabs: 3 }))
        seed
          .prepare('INSERT INTO meta VALUES(?,?)')
          .run(
            'windows',
            JSON.stringify([
              { active: 'opener', tabs: [{ id: 'opener', url, title: 'RAM 0', pinned: false }] },
            ]),
          )
      } finally {
        seed.close()
      }
    }
    child = spawn(exe, ['--user-data-dir=' + temp], {
      stdio: 'inherit',
      windowsHide: false,
      env: { ...process.env, APPDATA: temp, LOCALAPPDATA: temp },
    })
    await once(child, 'spawn')
    done = once(child, 'exit')
    const pid = child.pid
    const version = await powershell(
      [
        '$p = Get-Process -Id ' + pid,
        'if ($p.Path -ne $env:VELA_RAM_EXE) { throw "Unexpected executable" }',
        'for ($i=0; $i -lt 90; $i++) { $p.Refresh(); if ($p.MainWindowHandle -ne 0) { break }; Start-Sleep -Milliseconds 100 }',
        'if (!$p.MainWindowHandle) { throw "No Vela window" }',
        // Keep this disposable test window behind the user's other windows, without minimizing it.
        'Add-Type -Namespace VelaTest -Name Window -MemberDefinition \'[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr win, System.IntPtr after, int x, int y, int cx, int cy, uint flags);\'',
        'if (![VelaTest.Window]::SetWindowPos($p.MainWindowHandle, [IntPtr]1, 0, 0, 0, 0, 19)) { throw "Cannot position test window" }',
        '$p.MainModule.FileVersionInfo.ProductVersion',
      ].join('\n'),
      12000,
      temp,
    )
    if (tabs) {
      for (let i = 0; i < 200 && loaded.size < 10 && child.exitCode === null; i++) await delay(75)
      assert.equal(loaded.size, 10, 'Expected 10 unique document load acknowledgments')
    }
    const start = Date.now()
    console.log(
      JSON.stringify({
        exe,
        version,
        pid,
        preset: process.argv[4] || 'default',
        scenario: separateSites ? 'ten local sites' : tabs ? 'ten local tabs' : 'home',
        loaded: loaded.size,
      }),
    )
    for (const seconds of [10, 35]) {
      const result = await sample(pid, start, seconds)
      assert.equal(child.exitCode, null)
      const db = new DatabaseSync(file, { readOnly: true })
      try {
        const windows = JSON.parse(db.prepare("SELECT value FROM meta WHERE key='windows'").get().value)
        assert.equal(windows.length, 1, 'Expected a single window')
        assert.equal(windows[0].tabs.length, tabs ? 10 : 1)
        if (!tabs) assert.equal(windows[0].tabs[0].url, '')
        else
          assert.equal(
            db.prepare("SELECT count(DISTINCT url) AS n FROM visits WHERE title GLOB 'RAM [0-9]'").get().n,
            10,
          )
      } finally {
        db.close()
      }
      console.log(JSON.stringify(result))
    }
  } finally {
    try {
      if (child?.pid && child.exitCode === null) {
        const closed = await powershell(
          '$p=Get-Process -Id ' + child.pid + '; if ($p.Path -eq $env:VELA_RAM_EXE) { $p.CloseMainWindow() }',
        )
        assert.match(closed, /true/i)
        const [exit] = await Promise.race([done, delay(8000, [-1], { ref: false })])
        assert.equal(exit, 0, 'Vela failed to close normally')
      }
    } finally {
      if (child?.pid && child.exitCode === null) {
        child.kill()
        await delay(700)
      }
      for (const server of servers) server.close()
      fs.rmSync(temp, { force: true, recursive: true, maxRetries: 12, retryDelay: 300 })
    }
  }
}

async function run() {
  const mode = process.argv[3] || 'both'
  assert.ok(['both', 'tabs', 'sites', 'home'].includes(mode), 'Expected both, tabs, sites or home')
  if (mode !== 'home') await measure(true)
  if (mode === 'home' || mode === 'both') await measure(false)
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
