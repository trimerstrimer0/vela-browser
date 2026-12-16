// Run with Node. Only local test files are used. Electron and system launches are mocked.
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { buildSync } = require('esbuild')
const root = path.join(__dirname, '..')
const temp = fs.mkdtempSync(path.join(root, '.open-download-'))

async function run() {
  const mock = path.join(temp, 'electron.cjs')
  fs.writeFileSync(mock, 'module.exports = globalThis.mockElectron')
  const calls = [],
    prompts = [],
    views = []
  let answer = 0,
    duringPrompt,
    error = ''
  const parent = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  globalThis.mockElectron = {
    dialog: {
      showMessageBox: async (owner, options) => {
        assert.equal(owner, parent)
        prompts.push(options)
        duringPrompt?.()
        return { response: answer }
      },
    },
    shell: {
      openPath: async (name) => {
        calls.push(name)
        return error
      },
    },
    session: {
      fromPartition: () =>
        Object.assign(new EventEmitter(), {
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
          setDevicePermissionHandler() {},
          setDisplayMediaRequestHandler() {},
          webRequest: { onBeforeRequest() {} },
          protocol: { handle() {}, unhandle() {} },
        }),
    },
    BrowserWindow: class extends EventEmitter {
      constructor(config) {
        super()
        this.config = config
        this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} })
      }
      setMenu() {}
      isDestroyed() {
        return false
      }
      async loadURL(url) {
        this.url = url
      }
      show() {
        views.push(this)
        this.emit('closed')
      }
      destroy() {
        this.emit('closed')
      }
    },
  }
  const entry = path.join(temp, 'test.cjs')
  buildSync({
    stdin: {
      contents:
        "export * from './src/download-types'; export { openDownload } from './src/main/local-files'; export { LibraryPanel } from './src/ui/Library'",
      resolveDir: root,
    },
    bundle: true,
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    alias: { electron: mock },
    loader: { '.css': 'empty' },
    outfile: entry,
  })
  const { downloadTarget, hasActiveExtension, openDownload, LibraryPanel } = require(entry)
  const row = (name, extras) => ({
    id: name,
    name,
    path: path.join(temp, name),
    state: 'completed',
    received: 8,
    total: 8,
    ...extras,
  })
  const open = (file) => openDownload(parent, file, true)
  for (const ext of ['txt', 'JPEG', 'pdf', 'html', 'mp4', 'ogg'])
    assert.equal(downloadTarget(row('document.' + ext)), 'preview')
  for (const ext of ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'zip', '7z', 'rar'])
    assert.equal(downloadTarget(row('a.' + ext)), 'external')
  assert.equal(hasActiveExtension('a.ＥＸＥ.png'), true)
  assert.equal(hasActiveExtension('a.html'), true)
  assert.equal(hasActiveExtension('a.v2.docx'), false)
  for (const file of [
    undefined,
    row('report.exe'),
    row('a.lnk'),
    row('a.vbs'),
    row('a.docm'),
    row('a.unknown'),
    row('a.exe.ZIP'),
    row('a.\u202efdp.zip'),
    row('a.txt', { path: '\\\\host\\folder\\a.txt' }),
    row('a.zip', { name: 'a.pdf' }),
    ...['progressing', 'paused', 'interrupted', 'cancelled'].map((state) => row('a.zip', { state })),
  ]) {
    assert.equal(downloadTarget(file), undefined)
    await assert.rejects(open(file), /cannot be opened/)
  }
  const downloads = [
    row('test.txt'),
    row('test.zip'),
    row('test.exe'),
    row('bad.zip', { state: 'cancelled' }),
  ]
  const html = renderToStaticMarkup(
    createElement(LibraryPanel, {
      state: { library: { downloads } },
      t: (_, en) => en,
      page: 'downloads',
    }),
  )
  assert.equal(html.match(/class="vl-file-name"/g)?.length, 2)
  assert.equal(html.match(/aria-label="Show in folder"/g)?.length, 3)
  assert.match(html, /aria-label="Open in Vela"/)
  assert.match(html, /aria-label="Open in Windows app"/)

  const fixture = (name, bytes) => {
    const file = row(name, { received: bytes.length })
    fs.writeFileSync(file.path, bytes)
    return file
  }
  assert.equal(await open(fixture('sample.txt', 'test')), true)
  assert.equal(views.length, 1)
  assert.ok(views[0].config.webPreferences.sandbox)
  assert.match(views[0].url, /^https:\/\/.+\.invalid\/preview$/)
  await assert.rejects(open(fixture('broken.pdf', 'not a PDF')), /Unrecognized PDF/)
  await assert.rejects(open(fixture('broken.zip', 'bad data')), /format/)
  await assert.rejects(open(row('missing.zip')), /unavailable/)
  fs.mkdirSync(path.join(temp, 'directory.zip'))
  await assert.rejects(open(row('directory.zip')), /unavailable/)
  const archive = fixture('sample.zip', Buffer.from('504b0506' + '00'.repeat(18), 'hex'))
  await assert.rejects(open({ ...archive, received: 1 }), /changed/)
  const link = path.join(temp, 'junction')
  fs.symlinkSync(temp, link, 'junction')
  try {
    await assert.rejects(open({ ...archive, path: path.join(link, archive.name) }), /unavailable/)
  } finally {
    fs.unlinkSync(link)
  }
  assert.equal(prompts.length, 0)
  assert.equal(await open(archive), false)
  assert.equal(prompts[0].defaultId, 0)
  assert.equal(prompts[0].cancelId, 0)
  assert.ok(prompts[0].detail.includes(archive.path))
  assert.equal(calls.length, 0)
  answer = 1
  assert.equal(await open(archive), true)
  assert.deepEqual(calls, [archive.path])
  duringPrompt = () => fs.appendFileSync(archive.path, 'changed')
  await assert.rejects(open(archive), /unavailable/)
  assert.equal(calls.length, 1)
  duringPrompt = undefined
  error = 'Windows error with private path'
  await assert.rejects(open(fixture('sample.docx', Buffer.from('504b030400000000', 'hex'))), /default app/)
  assert.equal(calls.length, 2)
  console.log('PASS download actions, preview, external confirmation, blocked formats and changed files')
}
if (process.platform !== 'win32') {
  fs.rmdirSync(temp)
  console.log('SKIP Windows download opening')
} else
  run()
    .catch((err) => {
      console.error(err)
      process.exitCode = 1
    })
    .finally(() => {
      delete globalThis.mockElectron
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    })
