// Run with node test/update.cjs. No external requests or real installer execution.
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { execFileSync } = require('node:child_process')
const {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  copyFileSync,
  rmSync,
  existsSync,
} = require('node:fs')
const { join } = require('node:path')
const { buildSync } = require('esbuild')
const project = join(__dirname, '..')
const tmp = mkdtempSync(join(project, '.test-update-'))
const root = join(tmp, 'fixture')
const exe = join(tmp, 'example.exe')
const saved = join(tmp, 'verified.exe')
const key = join(tmp, 'test.pem')
const manifestPath = join(tmp, 'latest.json')
const url = 'https://updates.example.invalid/Vela.exe'
const source = 'https://updates.example.invalid/latest.json'
const data = Buffer.from('An inert text fixture for the Vela update test.\n'.repeat(4096))
const run = (...args) =>
  execFileSync(process.execPath, [join(root, 'tools/release.mjs'), ...args], { stdio: 'pipe' })
const originalFetch = global.fetch

async function test() {
  mkdirSync(join(root, 'tools'), { recursive: true })
  mkdirSync(join(root, 'src/main'), { recursive: true })
  for (const file of ['tools/release.mjs', 'src/main/update.ts'])
    copyFileSync(join(project, file), join(root, file))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.10.1' }))
  writeFileSync(exe, data)
  run('--init', key)
  assert.throws(() => run('--init', key))
  assert.throws(() => run(exe, 'http://ex.invalid/test.exe', key, manifestPath))
  run(exe, url, key, manifestPath)
  const signed = JSON.parse(readFileSync(manifestPath, 'utf8'))
  let manifest = signed
  let binary = data
  const mock = join(root, 'electron.cjs')
  writeFileSync(mock, 'module.exports = globalThis.velaElectronTest')
  let version = '1.9.2',
    confirmations = 0,
    requests = 0,
    response = 1
  globalThis.velaElectronTest = {
    app: { getVersion: () => version, getPath: () => tmp },
    dialog: {
      showMessageBox: async () => {
        confirmations++
        return { response }
      },
      showSaveDialog: async () => ({ filePath: saved, canceled: false }),
    },
  }
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, setProgressBar: () => {} })
  global.fetch = async (input, settings) => {
    requests++
    assert.equal(settings.redirect, 'error')
    assert.equal(settings.credentials, 'omit')
    if (String(input) === source) return Response.json(manifest)
    assert.equal(String(input), url)
    return new Response(
      new ReadableStream({
        start(controller) {
          for (let i = 0; i < binary.length; i += 14037) controller.enqueue(binary.subarray(i, i + 14037))
          controller.close()
        },
      }),
    )
  }
  buildSync({
    entryPoints: [join(root, 'src/main/update.ts')],
    bundle: true,
    platform: 'node',
    alias: { electron: mock },
    outfile: join(root, 'update.cjs'),
  })
  const { checkUpdate } = require(join(root, 'update.cjs'))
  await assert.rejects(checkUpdate(win, 'http://example.invalid/'))
  await assert.rejects(checkUpdate(win, 'https://user@example.invalid/'))
  assert.equal(requests, 0)
  manifest = { ...signed, signature: Buffer.alloc(64).toString('base64') }
  await assert.rejects(checkUpdate(win, source), /подпись/)
  const modified = JSON.parse(Buffer.from(signed.payload, 'base64'))
  modified.version = '9.9.9'
  manifest = { ...signed, payload: Buffer.from(JSON.stringify(modified)).toString('base64') }
  await assert.rejects(checkUpdate(win, source), /подпись/)
  manifest = signed
  version = '1.10.2'
  assert.match(await checkUpdate(win, source), /Новых версий/)
  assert.equal(confirmations, 0)
  version = '1.9.2'
  response = 0
  assert.match(await checkUpdate(win, source), /отменена/)
  assert.equal(requests, 4)
  assert.ok(!existsSync(saved))
  response = 1
  writeFileSync(saved, 'original')
  binary = Buffer.alloc(data.length)
  await assert.rejects(checkUpdate(win, source), /сумма/)
  binary = data.subarray(0, data.length - 1)
  await assert.rejects(checkUpdate(win, source), /Размер/)
  binary = Buffer.concat([data, Buffer.from('x')])
  await assert.rejects(checkUpdate(win, source), /Размер/)
  assert.equal(readFileSync(saved, 'utf8'), 'original')
  assert.equal(readdirSync(tmp).filter((file) => file.endsWith('.part')).length, 0)
  binary = data
  const completed = checkUpdate(win, source)
  await assert.rejects(checkUpdate(win, source), /уже выполняется/)
  assert.match(await completed, /1\.10\.1/)
  assert.deepEqual(readFileSync(saved), data)
  if (process.platform === 'win32') assert.match(readFileSync(saved + ':Zone.Identifier', 'utf8'), /ZoneId=3/)
  assert.equal(win.listenerCount('closed'), 0)
  console.log(
    'PASS update signing, HTTPS, signature, versions, cancellation, size and SHA-256, atomic save and cleanup',
  )
}

test()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => {
    global.fetch = originalFetch
    delete globalThis.velaElectronTest
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
  })
