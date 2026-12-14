// Run with node test/vault.cjs. Two Electron launches share a disposable Windows profile.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

if (process.platform !== 'win32') {
  console.log('SKIP Windows safeStorage vault test requires Windows')
} else if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..')
  const dir = fs.mkdtempSync(path.join(root, '.vault-test-'))
  try {
    require('esbuild').buildSync({
      entryPoints: [path.join(root, 'src/main/vault.ts')],
      bundle: true,
      outfile: path.join(dir, 'vault.cjs'),
      platform: 'node',
      external: ['electron'],
    })
    for (const phase of ['create', 'reopen']) {
      const run = spawnSync(require('electron'), [__filename, dir, phase, '--user-data-dir=' + dir], {
        stdio: 'inherit',
        timeout: 60000,
      })
      if (run.error) throw run.error
      if (run.status !== 0) {
        process.exitCode = run.status ?? 1
        break
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
} else {
  const { app, BrowserWindow, safeStorage } = require('electron')
  const [, , dir, phase] = process.argv
  assert.equal(path.dirname(dir), path.resolve(__dirname, '..'))
  assert.match(path.basename(dir), /^.vault-test-[a-zA-Z0-9]+$/)
  app.setPath('userData', dir)
  app.setPath('sessionData', dir)
  app.disableHardwareAcceleration()
  app
    .whenReady()
    .then(async () => {
      assert.equal(await safeStorage.isAsyncEncryptionAvailable(), true)
      const { Vault } = require(path.join(dir, 'vault.cjs'))
      const makeWindow = () =>
        new BrowserWindow({
          show: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        })
      const first = makeWindow()
      const second = makeWindow()
      const a = first.id
      const b = second.id
      const profile = path.join(dir, 'profile-one')
      const file = path.join(profile, 'accounts.vault')
      const locked = []
      const vault = new Vault(profile, 'one', (id) => locked.push(id))
      const request = (owner, op, data = {}) => vault.request(owner, { op, ...data })
      const marker = path.basename(dir)
      const master = 'test-master-' + marker
      const password = 'тест-пароль-' + marker
      const login = 'test-login-' + marker
      const site = 'https://vault.example.invalid'
      const entry = { site, login, password }
      const lockedStatus = { exists: true, items: undefined }
      const verifyList = (result) => {
        const id = result.items?.[0]?.id
        assert.ok(typeof id === 'string' && id.length > 0)
        assert.deepEqual(result, { exists: true, items: [{ id, site, login }] })
        for (const value of [password, master]) assert.equal(JSON.stringify(result).includes(value), false)
        return id
      }
      const verifyDisk = () => {
        assert.deepEqual(fs.readdirSync(profile), ['accounts.vault'])
        const bytes = fs.readFileSync(file)
        assert.ok(bytes.length > 0)
        for (const value of [master, password, login, site]) {
          for (const encoding of ['utf8', 'utf16le'])
            assert.equal(bytes.includes(Buffer.from(value, encoding)), false)
        }
        return bytes
      }
      if (phase === 'create') {
        fs.mkdirSync(profile)
        assert.deepEqual(await request(a, 'status'), { exists: false, items: undefined })
        assert.deepEqual(await request(a, 'create', { master: 'short' }), { error: 'length' })
        assert.equal(fs.existsSync(file), false)
        assert.deepEqual(await request(a, 'create', { master }), { exists: true, items: [] })
        assert.deepEqual(await request(a, 'create', { master }), { error: 'changed' })
        assert.deepEqual(await request(a, 'save', { ...entry, site: 'http://vault.example.invalid' }), {
          error: 'site',
        })
        const id = verifyList(
          await request(a, 'save', { ...entry, site: site + '/login', login: '  ' + login + ' ' }),
        )
        assert.equal(verifyList(await request(a, 'status')), id)
        assert.deepEqual(await request(a, 'save', entry), { error: 'duplicate' })
        assert.deepEqual(await request(a, 'reveal', { id }), { password })
        assert.deepEqual(await request(a, 'lock'), lockedStatus)
        assert.deepEqual(locked, [a])
        verifyDisk()
        console.log('PASS Windows safeStorage vault creation, validation, redacted lists and encrypted file')
      } else {
        assert.equal(phase, 'reopen')
        const original = verifyDisk()
        assert.deepEqual(await request(a, 'status'), lockedStatus)
        assert.deepEqual(await request(a, 'unlock', { master: master + '-wrong' }), { error: 'master' })
        assert.equal(vault.owns(a), false)
        assert.deepEqual(await request(a, 'status'), lockedStatus)
        const id = verifyList(await request(a, 'unlock', { master }))
        assert.deepEqual(await request(a, 'reveal', { id }), { password })
        assert.deepEqual(await request(b, 'status'), lockedStatus)
        assert.deepEqual(await request(b, 'reveal', { id }), { error: 'locked' })
        assert.deepEqual(await request(b, 'lock'), lockedStatus)
        assert.equal(vault.owns(a), true)
        assert.equal(verifyList(await request(b, 'unlock', { master })), id)
        assert.deepEqual(locked, [a])
        assert.deepEqual(await request(a, 'status'), lockedStatus)
        assert.deepEqual(await request(a, 'reveal', { id }), { error: 'locked' })
        assert.deepEqual(await request(a, 'remove', { id }), { error: 'locked' })
        assert.deepEqual(await request(b, 'reveal', { id }), { password })
        console.log('PASS real Electron restart, wrong master password and exclusive window ownership')

        const otherDir = path.join(dir, 'profile-two')
        const otherFile = path.join(otherDir, 'accounts.vault')
        fs.mkdirSync(otherDir)
        const other = new Vault(otherDir, 'two', () => {})
        assert.deepEqual(await other.request(a, { op: 'status' }), { exists: false, items: undefined })
        fs.copyFileSync(file, otherFile)
        assert.deepEqual(await other.request(a, { op: 'unlock', master }), { error: 'master' })
        assert.deepEqual(await other.request(a, { op: 'reveal', id }), { error: 'locked' })
        fs.unlinkSync(otherFile)
        assert.deepEqual(await other.request(a, { op: 'create', master }), { exists: true, items: [] })
        assert.deepEqual(await other.request(a, { op: 'reveal', id }), { error: 'invalid' })
        other.lock()
        assert.deepEqual(await request(b, 'reveal', { id }), { password })
        console.log('PASS separate profiles and rejection of a copied vault under a different profile ID')

        // No sleeps or mocked encryption. Lock before the outstanding Promise can resume.
        const saving = request(b, 'save', { ...entry, id, password: 'discarded-' + marker })
        vault.lock(b)
        assert.ok(['locked', 'write'].includes((await saving).error))
        assert.deepEqual(await request(b, 'status'), lockedStatus)
        const opening = request(a, 'unlock', { master })
        const overlapping = request(b, 'unlock', { master })
        vault.lock(a)
        assert.deepEqual(await overlapping, { error: 'busy' })
        assert.deepEqual(await opening, { error: 'locked' })
        assert.deepEqual(locked, [a, b, a])
        assert.deepEqual(await request(a, 'reveal', { id }), { error: 'locked' })
        assert.ok(original.equals(verifyDisk()))
        assert.equal(verifyList(await request(a, 'unlock', { master })), id)
        assert.deepEqual(await request(a, 'reveal', { id }), { password })
        console.log(
          'PASS lock during saving and authentication, concurrent request rejection, original retained',
        )

        const damaged = original.subarray(0, Math.floor(original.length / 2))
        fs.writeFileSync(file, damaged)
        assert.deepEqual(await request(a, 'remove', { id }), { error: 'write' })
        assert.ok(fs.readFileSync(file).equals(damaged))
        vault.lock()
        const invalidVersion = await safeStorage.encryptStringAsync(JSON.stringify({ version: 999 }))
        for (const bytes of [damaged, invalidVersion, Buffer.alloc(8 * 1024 * 1024 + 1)]) {
          fs.writeFileSync(file, bytes)
          assert.deepEqual(await request(a, 'unlock', { master }), { error: 'format' })
          assert.deepEqual(await request(a, 'status'), lockedStatus)
          assert.deepEqual(await request(a, 'reveal', { id }), { error: 'locked' })
          assert.deepEqual(await request(a, 'create', { master }), { error: 'changed' })
          assert.ok(fs.readFileSync(file).equals(bytes))
        }
        fs.writeFileSync(file, original)
        assert.equal(verifyList(await request(a, 'unlock', { master })), id)
        assert.deepEqual(await request(a, 'remove', { id }), { exists: true, items: [] })
        vault.lock()
        assert.deepEqual(await request(b, 'unlock', { master }), { exists: true, items: [] })
        assert.deepEqual(await request(b, 'reveal', { id }), { error: 'invalid' })
        vault.lock()
        verifyDisk()
        console.log('PASS changed, truncated, wrong-version and oversized files rejected, removal persisted')
      }
      second.destroy()
      first.destroy()
      app.exit(0)
    })
    .catch((error) => {
      console.error(error)
      app.exit(1)
    })
}
