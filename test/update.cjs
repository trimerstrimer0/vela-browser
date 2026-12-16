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
    shell: { showItemInFolder: (file) => assert.equal(file, saved) },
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
  const { checkUpdate, checkOfficial, cacheOfficial } = require(join(root, 'update.cjs'))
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

  for (const failure of ['interrupt', 'close']) {
    global.fetch = async (input) => {
      if (String(input) === source) return Response.json(signed)
      let first = true
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (first) {
              first = false
              controller.enqueue(data.subarray(0, 400))
            } else if (failure === 'interrupt') controller.error(new Error('connection interrupted'))
            else {
              win.emit('closed')
              controller.enqueue(data.subarray(400))
              controller.close()
            }
          },
        }),
      )
    }
    writeFileSync(saved, 'keep existing file')
    await assert.rejects(
      checkUpdate(win, source),
      failure === 'interrupt' ? /interrupted/ : { name: 'AbortError' },
    )
    assert.equal(readFileSync(saved, 'utf8'), 'keep existing file')
    assert.equal(readdirSync(tmp).filter((file) => file.endsWith('.part')).length, 0)
    assert.equal(win.listenerCount('closed'), 0)
  }
  console.log(
    'PASS interrupted stream and closed window preserve destination, clean temp files and listeners',
  )

  const gh = 'https://github.com/trimerstrimer0/vela-browser/releases/'
  const api = 'https://api.github.com/repos/trimerstrimer0/vela-browser/releases/latest'
  const base = gh + 'download/v1.10.1/'
  const officialExe = 'Vela-Setup-1.10.1-x64.exe'
  const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/test?exp=example'
  const officialJson = join(tmp, 'vela-update.json')
  run(exe, base + officialExe, key, officialJson)
  const official = JSON.parse(readFileSync(officialJson, 'utf8'))
  let responseManifest = official
  let target = cdn
  let fetched = 0
  let metadata = {
    draft: false,
    prerelease: false,
    tag_name: 'v1.10.1',
    html_url: gh + 'tag/v1.10.1',
    assets: ['vela-update.json', officialExe].map((name) => ({
      name,
      state: 'uploaded',
      browser_download_url: base + name,
    })),
  }
  global.fetch = async (input, options) => {
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.deepEqual(Object.keys(options.headers), ['User-Agent'])
    const uri = String(input)
    if (uri === api) {
      assert.equal(options.redirect, 'error')
      return Response.json(metadata)
    }
    if (uri === base + 'vela-update.json' || uri === base + officialExe) {
      assert.equal(options.redirect, 'manual')
      const location = target + (uri.endsWith('.exe') ? '&file=exe' : '')
      return new Response(null, { status: 302, headers: { location } })
    }
    assert.equal(options.redirect, 'error')
    if (uri === cdn) return Response.json(responseManifest)
    assert.equal(uri, cdn + '&file=exe')
    fetched++
    return new Response(data)
  }
  const query = () => checkOfficial(new AbortController().signal)
  const complete = metadata
  for (const invalid of [
    { draft: true },
    { prerelease: true },
    { html_url: 'https://other.invalid' },
    { tag_name: 'v2.0.0-beta', html_url: gh + 'tag/v2.0.0-beta' },
  ]) {
    metadata = { ...complete, ...invalid }
    await assert.rejects(query())
  }
  metadata = { ...complete, assets: [] }
  assert.deepEqual(await query(), { phase: 'unsigned', version: '1.10.1' })
  metadata = complete
  version = '1.10.1'
  assert.deepEqual(await query(), { phase: 'current' })
  version = '1.10.2'
  assert.deepEqual(await query(), { phase: 'current' })
  version = '1.9.2'
  for (target of [
    'https://other.invalid/file',
    'https://release-assets.githubusercontent.com.fake.invalid/file',
    'http://release-assets.githubusercontent.com/file',
  ])
    await assert.rejects(query(), /адрес загрузки/)
  target = cdn
  responseManifest = signed
  await assert.rejects(query(), /не соответствует/)
  responseManifest = { ...official, signature: 'bad' }
  await assert.rejects(query(), /подпись/)
  responseManifest = official
  assert.deepEqual(await query(), { phase: 'available', version: '1.10.1' })
  await assert.rejects(checkUpdate(win, '', '1.10.0'), /изменился/)
  response = 0
  assert.match(await checkUpdate(win, '', '1.10.1'), /отменена/)
  assert.equal(fetched, 0)
  response = 1
  assert.match(await checkUpdate(win, '', '1.10.1'), /загружена/)
  assert.equal(fetched, 1)
  assert.deepEqual(readFileSync(saved), data)
  const cache = join(tmp, 'cache')
  const phases = []
  const confirmationsBeforeCache = confirmations
  const cached = join(cache, officialExe)
  const background = () => cacheOfficial(cache, new AbortController().signal, s => phases.push(s.phase))
  assert.deepEqual(await background(), { phase: 'ready', version: '1.10.1' })
  assert.deepEqual(phases, ['downloading'])
  assert.equal(fetched, 2)
  assert.equal(confirmations, confirmationsBeforeCache)
  assert.deepEqual(readFileSync(cached), data)
  await background()
  assert.equal(fetched, 2)
  writeFileSync(cached, Buffer.alloc(data.length))
  await background()
  assert.equal(fetched, 3)
  assert.deepEqual(readFileSync(cached), data)
  const cancelled = new AbortController()
  cancelled.abort()
  await assert.rejects(cacheOfficial(cache, cancelled.signal, () => {}), { name: 'AbortError' })
  assert.equal(readdirSync(cache).filter(name => name.endsWith('.part')).length, 0)
  console.log('PASS background update download without dialogs, cache reuse, corruption recovery and cancellation')
  global.fetch = async () => new Response('x'.repeat(262145))
  await assert.rejects(query(), /превышает/)
  global.fetch = async () => new Response(null, { status: 403 })
  await assert.rejects(query(), /403/)
  console.log(
    'PASS GitHub stable feed, asset restrictions, signed release binding, consent, network failures and limits',
  )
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
