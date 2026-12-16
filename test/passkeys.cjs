// The Electron fixture only reads Chromium's policy flags. It never calls an authenticator.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..')
  const dir = fs.mkdtempSync(path.join(root, '.passkeys-test-'))
  try {
    require('esbuild').buildSync({
      stdin: {
        contents:
          'export { Protection } from "./src/main/protection"; export { defaults } from "./src/shared"',
        resolveDir: root,
      },
      platform: 'node',
      bundle: true,
      external: ['electron'],
      outfile: path.join(dir, 'policy.cjs'),
    })
    const run = spawnSync(require('electron'), [__filename, dir, '--user-data-dir=' + dir], {
      stdio: 'inherit',
      timeout: 45000,
      env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir, TEMP: dir, TMP: dir },
    })
    if (run.error) throw run.error
    process.exitCode = run.status ?? 1
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 })
  }
} else {
  const { app, session, WebContentsView } = require('electron')
  const dir = process.argv[2]
  app.setPath('userData', dir)
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
  app.commandLine.appendSwitch('no-proxy-server')
  app.disableHardwareAcceleration()

  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.setHeader('Cache-Control', 'no-store')
    if (req.url === '/conflict')
      res.setHeader('Permissions-Policy', [
        'camera=(), publickey-credentials-get=*',
        'publickey-credentials-create=(self)',
      ])
    const invalid = {
      '/malformed': 'camera=(), geolocation=(self',
      '/malformed-quote': 'camera=("unterminated',
      '/malformed-key': 'Camera=()',
      '/malformed-comma': 'camera=(),,',
    }[req.url]
    if (invalid) res.setHeader('Permissions-Policy', invalid)
    if (req.url === '/child') return res.end('<!doctype html><title>Child</title>')
    res.end(
      '<!doctype html><iframe src="/child" allow="publickey-credentials-get *; publickey-credentials-create *"></iframe>',
    )
  })
  async function run() {
    const { Protection, defaults } = require(path.join(dir, 'policy.cjs'))
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const origin = 'http://127.0.0.1:' + server.address().port
    for (const partition of ['persist:test', 'private-test']) {
      const ses = session.fromPartition(partition)
      const prefs = { ...defaults }
      assert.equal(prefs.allowPasskeys, false)
      const protection = new Protection(ses, { settings: () => prefs }, () => {})
      const view = new WebContentsView({
        webPreferences: { session: ses, sandbox: true, nodeIntegration: false, contextIsolation: true },
      })
      const wc = view.webContents
      try {
        for (const enabled of [false, true, false]) {
          prefs.allowPasskeys = enabled
          for (const url of [
            '/plain',
            '/conflict',
            '/malformed',
            '/malformed-quote',
            '/malformed-key',
            '/malformed-comma',
          ]) {
            await wc.loadURL(origin + url)
            const features = await wc.executeJavaScript(
              `[document, document.querySelector('iframe').contentDocument].map(doc =>
                  ['publickey-credentials-get', 'publickey-credentials-create', 'camera'].map(key =>
                    doc.featurePolicy.allowsFeature(key)))`,
            )
            if (url.startsWith('/malformed')) {
              assert.deepEqual(
                features.map((flags) => flags.slice(0, 2)),
                [
                  [enabled, enabled],
                  [enabled, enabled],
                ],
                partition + url + ' allow=' + enabled,
              )
              continue
            }
            const expected = [enabled, enabled, url === '/plain']
            assert.deepEqual(features, [expected, expected], partition + url + ' allow=' + enabled)
          }
        }
        console.log('PASS', partition, 'WebAuthn policies, iframe, conflicting site policy, opt-in and reset')
      } finally {
        wc.close()
        protection.dispose()
      }
    }
  }
  app
    .whenReady()
    .then(run)
    .catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
    .finally(() => {
      server.close()
      app.exit(process.exitCode || 0)
    })
}
