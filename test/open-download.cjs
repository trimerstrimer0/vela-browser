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
  for (const ext of ['txt','pdf','exe','msi','zip','unknown','html']) {
    const record = row('sample.' + ext, { received: 4 });
    fs.writeFileSync(record.path, 'test');
    assert.equal(downloadTarget(record), 'external');
    assert.equal(await open(record), true);
    assert.equal(calls.at(-1), record.path);
  }
  assert.equal(views.length, 0);
  assert.equal(prompts.length, 0);
  for (const state of ['progressing','paused','cancelled','interrupted']) {
    const record = row('sample.txt', { state });
    assert.equal(downloadTarget(record), undefined);
    await assert.rejects(open(record), /cannot be opened/);
  }
  await assert.rejects(open(row('missing.txt')), /unavailable/);
  await assert.rejects(open(row('sample.txt', { received: 1 })), /changed/);
  assert.equal(downloadTarget(row('a.txt', { path: '//server/a.txt' })), undefined);
  error = 'Windows association missing';
  await assert.rejects(open(row('sample.txt', { received: 4 })), /default app/);
  console.log('PASS downloaded files launch through Windows without preview or dialogs, completed state, size checks and association errors');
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
