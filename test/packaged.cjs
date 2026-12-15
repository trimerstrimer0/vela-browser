// Windows-only. Run after npm run dist, or pass the executable from an extracted installer.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawn, spawnSync } = require('node:child_process')
const http = require('node:http')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { DatabaseSync } = require('node:sqlite')
const root = path.resolve(__dirname, '..')
const staticOnly = process.argv.includes('--static-only')
const executable = path.resolve(
  process.argv.slice(2).find((arg) => arg !== '--static-only') ||
    path.join(root, 'release', 'win-unpacked', 'Vela.exe'),
)
async function verifyPackage() {
  const { FuseVersion, FuseV1Options: F, FuseState, getCurrentFuseWire } = await import('@electron/fuses')
  const wire = await getCurrentFuseWire(executable)
  assert.equal(wire.version, FuseVersion.V1, 'Unexpected Electron fuse version')
  for (const fuse of [
    F.EnableCookieEncryption,
    F.OnlyLoadAppFromAsar,
    F.EnableEmbeddedAsarIntegrityValidation,
  ])
    assert.equal(wire[fuse], FuseState.ENABLE, 'Expected enabled fuse ' + F[fuse])
  for (const fuse of [
    F.RunAsNode,
    F.EnableNodeOptionsEnvironmentVariable,
    F.EnableNodeCliInspectArguments,
    F.GrantFileProtocolExtraPrivileges,
  ])
    assert.equal(wire[fuse], FuseState.DISABLE, 'Expected disabled fuse ' + F[fuse])
  const resources = path.join(path.dirname(executable), 'resources')
  for (const name of ['elevate.exe', 'default_app.asar'])
    assert.equal(
      fs.lstatSync(path.join(resources, name), { throwIfNoEntry: false }),
      undefined,
      'Unexpected ' + name,
    )
  const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  assert.equal(
    digest(path.join(resources, 'app.asar.unpacked', 'dist', 'vela.node')),
    digest(path.join(root, 'dist', 'vela.node')),
    'Packaged native module differs from the local build',
  )
  console.log('PASS seven Electron fuses, packaged resources and native module SHA-256')
}
async function verify() {
  assert.equal(process.platform, 'win32')
  assert.ok(fs.existsSync(executable))
  await verifyPackage()
  if (staticOnly) {
    const { extractFile } = await import('@electron/asar')
    const archive = path.join(path.dirname(executable), 'resources', 'app.asar')
    const pkg = JSON.parse(extractFile(archive, 'package.json').toString('utf8'))
    assert.equal(pkg.version, require('../package.json').version)
    for (const name of ['main.cjs', 'app.js', 'preload.cjs', 'app.css']) {
      const compiled = extractFile(archive, 'dist/' + name)
      assert.deepEqual(compiled, fs.readFileSync(path.join(root, 'dist', name)))
      assert.doesNotMatch(
        compiled.toString('utf8'),
        /accounts[.]vault|vaultLocked|vaultUnlock|settings[/]passwords|vaultList/,
      )
    }
    assert.ok(extractFile(archive, 'dist/main.cjs').includes('vela-update.json'))
    assert.ok(extractFile(archive, 'dist/app.js').includes('autoCheckUpdates'))
    console.log(
      'PASS ASAR version, UI, main process, update monitor and absence of vault handlers. No application launched.',
    )
    return
  }
  const temp = fs.mkdtempSync(path.join(root, '.packaged-test-'))
  const dir = path.join(temp, 'Profiles', 'default')
  let requested = false,
    child
  const server = http.createServer((req, res) => {
    if (req.url === '/packaged') requested = true
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<!DOCTYPE html><title>Packaged Vela</title><main>Windows smoke test</main>')
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port + '/packaged'
    const entry = path.join(temp, 'store.cjs')
    require('esbuild').buildSync({
      entryPoints: [path.join(root, 'src/main/store.ts')],
      platform: 'node',
      bundle: true,
      outfile: entry,
    })
    const { Store } = require(entry),
      store = new Store(dir, false)
    store.set({ autoCheckUpdates: false })
    store.saveSession([{ active: 'fixture', tabs: [{ title: 'Test', id: 'fixture', pinned: false, url }] }])
    store.close()
    child = spawn(executable, ['--user-data-dir=' + temp], {
      windowsHide: false,
      stdio: 'inherit',
      env: { ...process.env, APPDATA: temp, LOCALAPPDATA: temp },
    })
    const done = once(child, 'exit')
    const db = new DatabaseSync(path.join(dir, 'vela.sqlite'), { readOnly: true })
    try {
      for (let i = 0; i < 240 && child.exitCode === null; i++) {
        await delay(100)
        if (
          requested &&
          db.prepare('SELECT id FROM visits WHERE url=? AND title=?').get(url, 'Packaged Vela')
        )
          break
      }
      assert.equal(requested, true, 'Packaged browser did not request the local test page')
      assert.ok(
        db.prepare('SELECT id FROM visits WHERE url=? AND title=?').get(url, 'Packaged Vela'),
        'Expected web document title in SQLite',
      )
    } finally {
      db.close()
    }
    const closed = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$p=Get-Process -Id ' +
          child.pid +
          ';for($i=0;$i -lt 60;$i++){ $p.Refresh(); if($p.MainWindowHandle -ne 0){break};Start-Sleep -Milliseconds 100 }; $p.CloseMainWindow()',
      ],
      { windowsHide: true, encoding: 'utf8' },
    )
    assert.match(closed.stdout, /true/i)
    const [exit] = await Promise.race([done, delay(8000, [-1], { ref: false })])
    assert.equal(exit, 0)
    console.log(
      'PASS packaged Vela.exe, session restore, real HTTP navigation, SQLite history and normal exit',
    )
  } finally {
    if (child && child.exitCode === null) {
      child.kill()
      await delay(550)
    }
    server.close()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 12, retryDelay: 300 })
  }
}
verify().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
