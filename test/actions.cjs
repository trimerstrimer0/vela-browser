// Exercise the actual main-process action dispatcher with SQLite, a synthetic profile and no Electron process.
const { transformSync, buildSync } = require('esbuild')
const { readFileSync, mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { compileFunction } = require('node:vm')
const assert = require('node:assert/strict')
const root = join(__dirname, '..')
const dir = mkdtempSync(join(root, '.actions-test-'))
function load(file, extra, imports) {
  const filename = join(root, 'src/main', file + '.ts')
  const { code } = transformSync(readFileSync(filename, 'utf8') + extra, { loader: 'ts', format: 'cjs' })
  const mod = { exports: {} }
  compileFunction(code, ['require', 'module', 'exports', '__dirname'], { filename })(
    (name) => {
      if (name.startsWith('node:')) return require(name)
      assert.ok(Object.hasOwn(imports, name), 'Unexpected dependency ' + name)
      return imports[name]
    },
    mod,
    mod.exports,
    dir,
  )
  return mod.exports
}
async function run() {
  const bundle = join(dir, 'store.cjs')
  buildSync({
    entryPoints: [join(root, 'src/main/store.ts')],
    platform: 'node',
    bundle: true,
    outfile: bundle,
  })
  const { Store } = require(bundle)
  const store = new Store(join(dir, 'profile'), false)
  try {
    const opened = [],
      events = [],
      groups = [],
      external = [],
      files = []
    const source = {
      id: 'fixture',
      name: 'Default',
      browser: 'Chrome',
      history: true,
      bookmarks: true,
      blockThirdParty: false,
    }
    const electron = {
      app: {
        isReady: () => true,
        setName() {},
        setAppUserModelId() {},
        getPath: () => dir,
        requestSingleInstanceLock: () => false,
        quit() {},
      },
      protocol: { registerSchemesAsPrivileged() {} },
      shell: { openExternal: async (url) => external.push(url) },
    }
    const review = load('import-review', '', {})
    const { Shell } = load('index', ';export {Shell}', {
      electron,
      './native': { browserProfiles: async () => [source] },
      './import-review': review,
      './tabs': {},
      './store': {},
      './protection': {},
      './extras': {},
      './update': {},
      './update-monitor': {},
      '../shared': {},
      './address': { resolveInput: (v) => v },
      './local-files': { isLocalInput: () => false, openDownload: async (_win, row) => files.push(row) },
    })
    const site = { title: 'Vela fixture', url: 'https://fixture.example.org/' }
    const member = { send: (n) => events.push(n) }
    const space = {
      store,
      priv: false,
      profile: { name: 'Test' },
      members: new Set([member]),
      get library() {
        return store.data()
      },
      changed() {
        events.push('changed')
      },
    }
    const tabs = {
      snapshot: () => ({
        active: 'first',
        tabs: [site, site, { title: 'Start', url: '' }, { title: 'Settings', url: '', internal: 'settings' }],
      }),
      openGroup: (rows) => groups.push(rows),
      activeWeb: () => undefined,
      showingSettings: (k) => k === 'profiles',
      openSettings: (...args) => opened.push(args),
      navigateFromSearch: (url) => opened.push(url),
    }
    const win = { isDestroyed: () => false, isFocused: () => true, isVisible: () => true }
    const shell = Object.assign(Object.create(Shell.prototype), {
      space,
      tabs,
      win,
      review: new review.ImportReview(),
      signal: (name) => events.push(name),
    })
    const action = (name, a) => shell.run(name, a)
    assert(shell.shortcut({ type: 'keyDown', key: 'В', code: 'KeyD', control: true, shift: true }))
    assert.deepEqual(events.splice(0), ['bookmarkTabs'])
    assert.equal(await action('bookmarkTabs', 'Study'), 1)
    assert.equal(await action('bookmarkTabs', 'Repeat'), 0)
    assert.equal(await action('openFolder', 'Study'), 1)
    assert.equal(groups[0].length, 1)
    assert.equal(groups[0][0].url, site.url)
    await action('navigateFromSearch', site.url)
    await action('navigateFromSearch', 'vela://settings/profiles')
    await action('settingsSearch', 'security')
    assert.deepEqual(opened, [site.url, ['profiles', 'new'], ['security', 'search']])
    store.visit(site.url, site.title)
    store.visit('https://unrelated.example.org/', 'Keep')
    const ids = (await action('historyForHost', 'fixture.example.org')).map((row) => row.id)
    assert.equal(ids.length, 1)
    events.length = 0
    await assert.rejects(action('forgetMany', [...ids, -1]))
    await assert.rejects(action('forgetMany', Array(301).fill(ids[0])))
    assert.equal(store.history().length, 2)
    assert.equal(await action('forgetMany', ids), 1)
    assert.deepEqual(events, ['changed', 'historyChanged'])
    assert.equal(store.history()[0].title, 'Keep')
    space.priv = true
    await assert.rejects(action('forgetMany', [store.history()[0].id]))
    await assert.rejects(action('googleAccount'))
    space.priv = false
    await action('googleAccount')
    assert.deepEqual(external.splice(0), ['https://myaccount.google.com/'])
    const request = { profile: source.id, bookmarks: true, history: false }
    store.set({ blockCookies: true })
    store.importBrowser = async (...args) => {
      assert.deepEqual(args, [source.id, true, false])
      return { bookmarks: 1, history: 0 }
    }
    const first = await action('prepareImport', request)
    await action('importBrowser', { ticket: first.ticket })
    assert.equal(store.settings().blockCookies, true)
    assert.deepEqual(external, [])
    await assert.rejects(action('importBrowser', { ticket: first.ticket }))
    const second = await action('prepareImport', request)
    await action('importBrowser', { ticket: second.ticket, passwordManager: true, cookiePreference: true })
    assert.equal(store.settings().blockCookies, false)
    assert.deepEqual(external, ['https://passwords.google.com/'])
    const testFile = { id: 'f', path: 'C:/Fixture/note.txt', name: 'note.txt', state: 'completed' }
    store.getDownload = (id) => (id === testFile.id ? testFile : undefined)
    await action('download', { action: 'open', id: 'f', path: 'ignored' })
    assert.deepEqual(files, [testFile])
    console.log(
      'PASS main action routing, shortcut, folder, history, import options, private restrictions and download by ID',
    )
  } finally {
    store.close()
  }
}
run()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
