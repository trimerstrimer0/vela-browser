// Node-only regression checks. The session, native core, filesystem, clock and transfers are synthetic.
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { join, win32 } = require('node:path')
const { compileFunction } = require('node:vm')
const { buildSync } = require('esbuild')

const folder = win32.resolve('C:/Fixture/Downloads')
let now = 1000
function loadProtection() {
  const filename = join(__dirname, '../src/main/protection.ts')
  const { outputFiles } = buildSync({
    entryPoints: [filename],
    platform: 'node',
    bundle: true,
    write: false,
    external: ['electron', './native'],
  })
  const imports = {
    electron: {
      app: { getPath: () => folder },
      dialog: { showErrorBox: (_title, message) => assert.fail(message) },
    },
    './native': { site: (url) => URL.parse(url)?.hostname || '' },
    'node:fs': {
      existsSync: () => true,
      statSync: () => ({ isDirectory: () => true }),
      realpathSync: { native: (dir) => dir },
      lstatSync: () => undefined,
    },
    'node:crypto': require('node:crypto'),
    'node:path': win32,
  }
  const mod = { exports: {} }
  compileFunction(outputFiles[0].text, ['require', 'module', 'exports', 'Date'], { filename })(
    (name) => {
      assert.ok(Object.hasOwn(imports, name), 'Unexpected dependency: ' + name)
      return imports[name]
    },
    mod,
    mod.exports,
    { now: () => now },
  )
  return mod.exports.Protection
}

let receive
const session = Object.assign(new EventEmitter(), {
  webRequest: {
    onBeforeRequest() {},
    onBeforeSendHeaders() {},
    onHeadersReceived(_filter, handler) {
      receive = handler
    },
  },
  setDevicePermissionHandler() {},
  setDisplayMediaRequestHandler() {},
  setPermissionCheckHandler() {},
  setPermissionRequestHandler() {},
})
const settings = { allowPasskeys: false, blockCookies: false, askDownloadLocation: false }
const rows = new Map()
const store = {
  settings: () => settings,
  recordDownload: (row) => rows.set(row.id, { ...row }),
}
const events = []
const Protection = loadProtection()
const manager = new Protection(
  session,
  store,
  () => {},
  () => {},
  (owner, phase, row) => {
    events.push({ owner, phase, ...row })
  },
)

const login = 'https://accounts.google.com/signin'
const statusLine = 'HTTP/1.1 200 OK'
function response(url, resourceType, responseHeaders) {
  const replies = []
  receive({ url, resourceType, responseHeaders, statusLine, referrer: 'https://example.test/' }, (reply) =>
    replies.push(reply),
  )
  assert.equal(replies.length, 1)
  return replies[0]
}

function checkHeaders() {
  const existing = {
    'pErMiSsIoNs-PoLiCy': ['camera=()', 'geolocation=(self)'],
    'Content-Security-Policy': ["default-src 'self'"],
    'Set-Cookie': ['fixture=1'],
  }
  const policy = 'publickey-credentials-get=(), publickey-credentials-create=()'
  const result = response(login, 'mainFrame', structuredClone(existing))
  assert.deepEqual(result, {
    statusLine,
    responseHeaders: { ...existing, 'pErMiSsIoNs-PoLiCy': [...existing['pErMiSsIoNs-PoLiCy'], policy] },
  })
  assert.deepEqual(response(login, 'subFrame'), {
    statusLine,
    responseHeaders: { 'Permissions-Policy': [policy] },
  })
  for (const url of [
    'http://accounts.google.com/',
    'https://accounts.google.com:8443/',
    'https://accounts.google.com.example.test/',
    'https://myaccount.google.com/',
    'https://example.test/?return=' + login,
  ]) {
    for (const type of ['mainFrame', 'subFrame'])
      assert.deepEqual(response(url, type, {}).responseHeaders, { 'Permissions-Policy': [policy] }, url)
  }
  for (const url of ['about:blank', 'file:///local.html', 'wss://example.test/'])
    assert.deepEqual(response(url, 'mainFrame', {}), {}, url)
  const mixed = response(login, 'mainFrame', {
    'Permissions-Policy': ['camera=()', ''],
    'permissions-policy': ['publickey-credentials-get=*'],
  })
  assert.deepEqual(mixed.responseHeaders, {
    'Permissions-Policy': ['camera=()', 'publickey-credentials-get=*', policy],
  })
  for (const invalid of ['camera=(), geolocation=(self', 'camera=("unclosed', 'Camera=()', 'camera=(),,']) {
    const result = response(login, 'mainFrame', { 'Permissions-Policy': [invalid] })
    assert.deepEqual(result.responseHeaders, { 'Permissions-Policy': [policy] }, invalid)
  }
  for (const type of ['script', 'xhr', 'image']) assert.deepEqual(response(login, type, {}), {}, type)
  settings.allowPasskeys = true
  for (const type of ['mainFrame', 'subFrame']) {
    const headers = structuredClone(existing)
    assert.deepEqual(response(login, type, headers), {})
    assert.deepEqual(headers, existing)
  }
  settings.allowPasskeys = false
  settings.blockCookies = true
  const nested = response(login, 'subFrame', structuredClone(existing)).responseHeaders
  assert.equal(nested['Set-Cookie'], undefined)
  assert.deepEqual(nested['pErMiSsIoNs-PoLiCy'], result.responseHeaders['pErMiSsIoNs-PoLiCy'])
  assert.deepEqual(nested['Content-Security-Policy'], existing['Content-Security-Policy'])
  console.log('PASS passkey preference for HTTP(S) documents, existing policies and cookie filtering')
}

function start(askDownloadLocation = false) {
  settings.askDownloadLocation = askDownloadLocation
  const owner = { id: rows.size + 1, session, isDestroyed: () => false }
  const item = Object.assign(new EventEmitter(), {
    path: '',
    received: 0,
    getFilename: () => 'sample.txt',
    getMimeType: () => 'text/plain',
    getContentDisposition: () => '',
    getSavePath: () => item.path,
    setSavePath: (path) => {
      item.path = path
    },
    setSaveDialogOptions: (options) => {
      item.options = options
    },
    getTotalBytes: () => 100,
    getReceivedBytes: () => item.received,
    isPaused: () => !!item.paused,
    pause: () => {
      item.paused = true
    },
    resume: () => {
      item.paused = false
    },
    cancel: () => item.emit('done', {}, 'cancelled'),
  })
  const since = events.length
  session.emit('will-download', { preventDefault: () => assert.fail('Unexpected cancellation') }, item, owner)
  const id = Array.from(rows.keys()).at(-1)
  const check = (...phases) => {
    const actual = events.slice(since)
    assert.deepEqual(
      actual.map((event) => event.phase),
      phases,
    )
    for (const event of actual) {
      assert.equal(event.owner, owner)
      assert.equal(event.id, id)
      assert.equal(event.path, item.path)
      assert.equal(event.name, win32.basename(item.path))
    }
  }
  function update(received) {
    now += 300
    item.received = received
    item.emit('updated', {}, 'progressing')
  }
  function finish(state) {
    if (state === 'completed') item.received = 100
    item.emit('done', {}, state)
    assert.equal(rows.get(id).state, state)
    assert.equal(item.listenerCount('updated'), 0)
    assert.equal(item.listenerCount('done'), 0)
  }
  return { id, item, update, finish, check }
}

function checkDownloads() {
  const auto = start()
  assert.equal(auto.item.path, win32.join(folder, 'sample.txt'))
  auto.check('started')
  auto.update(10)
  manager.download(auto.id, 'pause')
  manager.download(auto.id, 'resume')
  auto.update(90)
  auto.check('started')
  auto.finish('completed')
  auto.check('started', 'completed')
  assert.equal(events.at(-1).received, 100)

  const saveAs = start(true)
  assert.equal(saveAs.item.options.defaultPath, auto.item.path)
  saveAs.update(0)
  saveAs.check()
  saveAs.item.path = win32.join(folder, 'renamed.txt')
  saveAs.update(10)
  saveAs.check('started')
  saveAs.finish('interrupted')
  saveAs.check('started', 'interrupted')

  const fast = start(true)
  fast.check()
  fast.item.path = win32.join(folder, 'instant.txt')
  fast.finish('completed')
  fast.check('started', 'completed')
  const cancelled = start(true)
  cancelled.finish('cancelled')
  cancelled.check()
  const active = start()
  active.check('started')
  manager.dispose()
  assert.equal(session.listenerCount('will-download'), 0)
  assert.equal(rows.get(active.id).state, 'cancelled')
  assert.equal(active.item.listenerCount('done'), 0)
  active.check('started')
  console.log('PASS download start once, completion, interruption, Save As, cancellation and cleanup')
}

try {
  checkHeaders()
  checkDownloads()
} finally {
  manager.dispose()
}
