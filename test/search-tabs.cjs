// Exercise the actual tab manager in Node. No Electron, native core, profile or network calls.
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { compileFunction } = require('node:vm')
const { transformSync } = require('esbuild')

const menus = new WeakMap()
const Menu = {
  buildFromTemplate: (items) => ({ popup: ({ window }) => menus.set(window, items) }),
}

let viewsCreated = 0
class WebContentsView {
  constructor() {
    viewsCreated++
  }
  webContents = Object.assign(new EventEmitter(), {
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    isDestroyed: () => false,
    isCrashed: () => false,
    setWindowOpenHandler() {},
    setAudioMuted() {},
    close() {},
    reloads: 0,
    reload() {
      this.reloads++
    },
    getTitle: () => 'Fixture',
    loadURL(url) {
      this.emit('did-navigate', {}, url)
      this.emit('did-stop-loading')
      return Promise.resolve()
    },
  })
  setVisible() {}
  getVisible() {
    return false
  }
}

function loadTabs() {
  const filename = join(__dirname, '../src/main/tabs.ts')
  const { code } = transformSync(readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs' })
  const mod = { exports: {} }
  const imports = {
    electron: { WebContentsView, Menu },
    './native': {},
    'node:crypto': require('node:crypto'),
  }
  compileFunction(code, ['require', 'module', 'exports'], { filename })(
    (name) => {
      assert.ok(Object.hasOwn(imports, name), 'Unexpected import in tab test: ' + name)
      return imports[name]
    },
    mod,
    mod.exports,
  )
  return mod.exports.Tabs
}

const Tabs = loadTabs()
const session = new EventEmitter()
function makeWindow(hooks = {}) {
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isFocused: () => false,
    webContents: new EventEmitter(),
    contentView: { addChildView() {}, removeChildView() {} },
  })
  const tabs = new Tabs(window, session, {
    settings: () => ({ language: 'en', defaultZoom: 100 }),
    changed() {},
    visit() {},
    closed() {},
    ...hooks,
  })
  tabs.restore()
  return tabs
}
const find = (tabs, id = tabs.snapshot().active) => tabs.snapshot().tabs.find((tab) => tab.id === id)
const ids = (tabs) => tabs.snapshot().tabs.map((tab) => tab.id)
function copy(tabs, original, open) {
  const before = ids(tabs)
  open()
  const result = find(tabs)
  assert.ok(!before.includes(result.id), 'The search result must open with a fresh active id')
  assert.equal(ids(tabs).length, before.length + 1)
  assert.deepEqual(find(tabs, original.id), original)
  for (const key of ['url', 'internal', 'section']) assert.equal(result[key], original[key], key)
  return result
}

const tabs = makeWindow()
const other = makeWindow()
try {
  const firstId = find(tabs).id
  const url = 'https://example.test/articles?q=test'
  tabs.navigateFromSearch(url)
  assert.deepEqual(ids(tabs), [firstId], 'A first visit uses the current tab')
  assert.equal(find(tabs).url, url)
  tabs.pin(firstId)
  const original = find(tabs)
  const firstContent = tabs.activeWeb()
  const repeated = copy(tabs, original, () => tabs.navigateFromSearch(url))
  assert.equal(repeated.pinned, false)
  assert.notEqual(tabs.activeWeb(), firstContent)
  tabs.navigateFromSearch(url + '&page=2')
  assert.equal(find(tabs).id, repeated.id)
  const backgroundMatch = copy(tabs, original, () => tabs.navigateFromSearch(url))
  assert.equal(find(tabs, repeated.id).url, url + '&page=2')
  tabs.close(backgroundMatch.id)
  copy(tabs, original, () => tabs.duplicate(firstId))
  tabs.open()
  const home = find(tabs)
  copy(tabs, home, () => tabs.duplicate(home.id))
  const beforeStaleResult = tabs.snapshot()
  tabs.duplicate(backgroundMatch.id)
  assert.deepEqual(tabs.snapshot(), beforeStaleResult, 'Ignore a result closed since the palette opened')
  console.log('PASS repeated active and background URL, tab search, home and stale result')

  tabs.openSettings('privacy')
  const settingsId = find(tabs).id
  tabs.openSettings('tabs', 'search')
  const settings = find(tabs)
  assert.equal(settings.id, settingsId)
  assert.equal(settings.section, 'tabs')
  const next = copy(tabs, settings, () => tabs.openSettings('tabs', 'search'))
  tabs.openSettings('security')
  assert.equal(find(tabs).id, next.id, 'Regular navigation edits only the selected settings tab')
  assert.equal(find(tabs, settingsId).section, 'tabs')
  const fromBackground = copy(tabs, settings, () => tabs.openSettings('tabs', 'search'))
  tabs.close(fromBackground.id)
  assert.equal(find(tabs).id, next.id)
  assert.equal(find(tabs).section, 'security')
  const fromPalette = copy(tabs, settings, () => tabs.duplicate(settingsId))
  assert.equal(tabs.activeWeb(), undefined)
  const addressCopy = copy(tabs, fromPalette, () => tabs.openSettings('tabs', 'new'))
  tabs.navigate('https://example.test/another')
  tabs.back()
  assert.equal(find(tabs).id, addressCopy.id)
  assert.equal(find(tabs).section, 'tabs')
  assert.equal(find(tabs).forward, true)
  console.log('PASS settings search, palette, explicit new settings tab, independent navigation and Back')

  const saved = tabs.snapshot(true)
  tabs.restore(saved)
  assert.deepEqual(
    ids(tabs),
    saved.tabs.map((tab) => tab.id),
  )
  assert.equal(find(tabs).id, addressCopy.id)
  assert.equal(find(tabs, next.id).section, 'security')
  assert.equal(find(tabs, fromPalette.id).section, 'tabs')
  const sleeping = find(tabs, firstId)
  assert.equal(sleeping.sleeping, true)
  copy(tabs, sleeping, () => tabs.navigateFromSearch(url))
  other.openSettings('tabs')
  const destination = find(other)
  tabs.transfer(fromPalette.id, other, 0)
  assert.equal(find(tabs, fromPalette.id), undefined)
  assert.equal(find(other).id, fromPalette.id)
  assert.deepEqual(find(other, destination.id), destination)
  other.openSettings('downloads')
  assert.equal(find(other).section, 'downloads')
  assert.equal(find(other, destination.id).section, 'tabs')
  other.close(fromPalette.id)
  assert.equal(find(other).id, destination.id)
  console.log('PASS restore duplicate ids and sections, sleeping match, transfer and close')
} finally {
  tabs.destroy()
  other.destroy()
}
assert.equal(session.listenerCount('will-download'), 0)

function menu(tabs, id) {
  menus.delete(tabs.win)
  tabs.menu(id)
  const items = menus.get(tabs.win)
  assert.ok(items)
  return (label) => {
    const found = items.find((item) => item.label === label)
    assert.ok(found, 'Missing menu command: ' + label)
    return found
  }
}

const closed = []
const commands = []
let language = 'en'
const group = makeWindow({
  settings: () => ({ language, defaultZoom: 100 }),
  closed: (tab) => closed.push(tab),
  canReopen: () => closed.length > 0,
  command: (name) => {
    commands.push(name)
    if (name !== 'reopen') return
    const tab = closed.pop()
    if (tab.internal === 'settings') group.openSettings(tab.section, 'new')
    else group.open(tab.url)
  },
})
try {
  const first = find(group).id
  const single = menu(group, first)
  for (const label of ['Reload tab', 'Close tabs to the right', 'Close other tabs', 'Reopen closed tab'])
    assert.equal(single(label).enabled, false, label)
  group.navigate('https://example.test/first')
  group.pin(first)
  const firstContent = group.activeWeb()
  group.open('https://example.test/second')
  const second = find(group).id
  group.pin(second)
  assert.equal(menu(group, first)('Close tabs to the right').enabled, false)
  group.open('https://example.test/end')
  const last = find(group).id
  const activeContent = group.activeWeb()
  menu(group, first)('Reload tab').click()
  assert.equal(firstContent.reloads, 1)
  assert.equal(activeContent.reloads, 0)
  assert.equal(group.activeWeb(), activeContent)
  menu(group, last)('Reload tab').click()
  assert.equal(activeContent.reloads, 1)
  const reloadBeforeNavigation = menu(group, last)('Reload tab')
  activeContent.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  assert.equal(menu(group, last)('Reload tab').enabled, false)
  reloadBeforeNavigation.click()
  assert.equal(activeContent.reloads, 1, 'A stale reload command should not interrupt navigation')
  activeContent.emit('did-stop-loading')
  menu(group, first)('New tab to the right').click()
  const middle = find(group).id
  assert.deepEqual(ids(group), [first, second, middle, last])
  assert.equal(find(group).pinned, false)
  assert.equal(commands.at(-1), 'focusAddress')
  group.navigate('https://example.test/middle')
  group.select(first)
  menu(group, middle)('New tab to the right').click()
  const extra = find(group).id
  assert.deepEqual(ids(group), [first, second, middle, extra, last])
  assert.equal(commands.at(-1), 'focusAddress')
  group.openSettings('profiles')
  const preferences = find(group).id
  assert.equal(menu(group, preferences)('Reload tab').enabled, false)
  assert.equal(menu(group, preferences)('Close tabs to the right').enabled, false)
  group.restore(group.snapshot(true))
  assert.equal(find(group, first).sleeping, true)
  menu(group, first)('Reload tab').click()
  assert.equal(find(group, first).sleeping, false)
  assert.equal(find(group).id, preferences)
  console.log(
    'PASS disabled actions, targeted reload in foreground, background and sleeping tabs, and insertion',
  )

  const stale = menu(group, last)
  menu(group, middle)('Close tabs to the right').click()
  assert.deepEqual(ids(group), [first, second, middle])
  assert.equal(find(group).id, middle)
  assert.deepEqual(
    closed.map((tab) => tab.id),
    [preferences, last],
  )
  const snapshot = group.snapshot()
  for (const label of ['Close tabs to the right', 'Close other tabs', 'New tab to the right', 'Reload tab'])
    stale(label).click()
  assert.deepEqual(group.snapshot(), snapshot, 'An obsolete menu must leave the current tabs alone')
  const reopen = menu(group, middle)('Reopen closed tab')
  assert.equal(reopen.enabled, true)
  reopen.click()
  assert.equal(find(group).url, 'https://example.test/end')
  menu(group, middle)('Reopen closed tab').click()
  assert.equal(find(group).section, 'profiles')
  assert.equal(menu(group, middle)('Reopen closed tab').enabled, false)
  reopen.click()
  assert.equal(commands.filter((command) => command === 'reopen').length, 2)
  assert.deepEqual(commands.slice(-2), ['reopen', 'reopen'])
  language = 'ru'
  group.select(second)
  const ru = menu(group, first)
  assert.equal(ru('Обновить вкладку').enabled, true)
  assert.equal(ru('Вернуть закрытую вкладку').enabled, false)
  assert.equal(ru('Закрыть вкладки справа').enabled, true)
  ru('Закрыть вкладки справа').click()
  assert.deepEqual(ids(group), [first, second])
  assert.equal(find(group).id, second, 'Preserve the selected pinned tab to the right')
  assert.equal(menu(group, first)('Закрыть вкладки справа').enabled, false)
  menu(group, first)('Новая вкладка справа').click()
  assert.equal(ids(group)[2], find(group).id)
  console.log('PASS pinned tabs, close right, reopen order and sections, stale menus and RU/EN labels')
} finally {
  group.destroy()
}
assert.equal(session.listenerCount('will-download'), 0)

const visits = []
const folder = makeWindow({ visit: (url) => visits.push(url) })
const bookmarks = [
  { url: 'https://example.test/first', title: 'First' },
  { url: 'http://example.test/second', title: 'Second' },
  { url: 'https://example.test/first', title: 'Again' },
]
try {
  folder.navigate(bookmarks[0].url)
  folder.pin(find(folder).id)
  const before = folder.snapshot()
  const rejected = ['file:///test', '', 'https://user@example.test/', 'vela://settings', 'invalid'].map(
    (url) => ({ url, title: 'Ignored' }),
  )
  assert.equal(folder.openGroup([]), 0)
  assert.equal(folder.openGroup(rejected), 0)
  assert.deepEqual(folder.snapshot(), before)
  const count = viewsCreated
  visits.length = 0
  assert.equal(folder.openGroup([...rejected, bookmarks[0], rejected[0], ...bookmarks.slice(1)]), 3)
  const snapshot = folder.snapshot()
  const added = snapshot.tabs.slice(1)
  assert.deepEqual(snapshot.tabs[0], before.tabs[0])
  assert.equal(snapshot.active, added[0].id)
  assert.equal(new Set(ids(folder)).size, 4, 'Every bookmark must get a fresh tab')
  assert.deepEqual(
    added.map((tab) => tab.url),
    bookmarks.map((row) => row.url),
  )
  assert.deepEqual(
    added.map((tab) => tab.sleeping),
    [false, true, true],
  )
  assert.deepEqual(
    added.slice(1).map((tab) => tab.title),
    ['Second', 'Again'],
  )
  assert.deepEqual(folder.snapshot(true).tabs, snapshot.tabs, 'Unvisited tabs survive session saving')
  assert.equal(viewsCreated - count, 1)
  assert.deepEqual(visits, [bookmarks[0].url])
  folder.select(added[1].id)
  assert.equal(viewsCreated - count, 2)
  assert.equal(find(folder, added[2].id).sleeping, true)
  assert.deepEqual(visits, [bookmarks[0].url, bookmarks[1].url])
  console.log('PASS bookmark folder URL validation, order, new ids, lazy views, visits and saved session')
} finally {
  folder.destroy()
}
assert.equal(folder.openGroup(bookmarks), 0)
assert.equal(session.listenerCount('will-download'), 0)

const prefs = { language: 'en', defaultZoom: 100, sleepMinutes: 5, maxLiveTabs: 3 }
const loaded = []
const batch = makeWindow({ settings: () => prefs, visit: (url) => loaded.push(url) })
const target = makeWindow({ settings: () => prefs })
try {
  const url = 'https://example.test/repeated'
  const count = viewsCreated
  batch.openSettings('tabs')
  batch.open('https://example.test/opener')
  const opener = find(batch)
  const content = batch.activeWeb()
  for (let i = 0; i < 100; i++) batch.open(url, false)
  const links = batch.snapshot().tabs.filter((tab) => tab.url === url)
  assert.equal(links.length, 100)
  assert.equal(new Set(links.map((tab) => tab.id)).size, 100)
  assert.ok(
    links.slice(0, 2).every((tab) => !tab.sleeping),
    'Shell tabs do not count against the limit',
  )
  assert.ok(
    links.slice(2).every((tab) => tab.sleeping),
    'Defer all remaining background links',
  )
  assert.equal(viewsCreated - count, 3)
  assert.deepEqual(loaded, [opener.url, url, url])
  assert.deepEqual(find(batch), opener)
  assert.equal(batch.activeWeb(), content)

  const result = copy(batch, links[2], () => batch.navigateFromSearch(url))
  assert.equal(result.sleeping, false, 'Search always loads a fresh foreground copy')
  assert.equal(viewsCreated - count, 4)
  batch.open(url, false)
  assert.equal(batch.snapshot().tabs.at(-1).sleeping, true, 'Still defer above the limit')
  batch.select(links[2].id)
  assert.equal(find(batch).id, links[2].id)
  assert.equal(find(batch).sleeping, false)
  assert.equal(loaded.length, 5)
  batch.select(links[2].id)
  assert.equal(viewsCreated - count, 5, 'Selecting a loaded copy reuses its view')

  const before = ids(batch)
  batch.restore(batch.snapshot(true))
  assert.deepEqual(ids(batch), before, 'Persist unvisited links, including every duplicate')
  assert.equal(find(batch).id, links[2].id)
  assert.equal(viewsCreated - count, 6, 'Only the selected page wakes on restore')
  assert.deepEqual(find(batch, links[3].id), links[3])
  target.navigate(url)
  const original = find(target)
  batch.transfer(links[3].id, target, 1)
  assert.equal(find(batch, links[3].id), undefined)
  assert.deepEqual(find(batch, links[4].id), links[4])
  assert.deepEqual(find(target, original.id), original)
  assert.equal(find(target).id, links[3].id)
  assert.equal(find(target).sleeping, false, 'Moving a deferred copy activates it in its new window')
  target.restore(target.snapshot(true))
  assert.deepEqual(ids(target), [original.id, links[3].id])
  assert.equal(find(target).id, links[3].id)
  assert.equal(find(target, original.id).sleeping, true)
  const restored = viewsCreated
  batch.open(url, false)
  assert.equal(viewsCreated - restored, 1, 'Restored sleeping pages do not count as live views')
  assert.equal(batch.snapshot().tabs.at(-1).sleeping, false)
  console.log('PASS 100 background links, live view limit, immediate search, selection, restore and transfer')

  for (const [minutes, limit] of [
    [0, 1],
    [5, 0],
  ]) {
    prefs.sleepMinutes = minutes
    prefs.maxLiveTabs = limit
    const start = viewsCreated
    batch.open(url, false)
    assert.equal(viewsCreated - start, 1, 'Disabling either automatic rule loads links immediately')
    assert.equal(batch.snapshot().tabs.at(-1).sleeping, false)
    assert.equal(find(batch).id, links[2].id)
  }
  console.log('PASS background loading with sleep disabled or unlimited live tabs')
} finally {
  batch.destroy()
  target.destroy()
}
assert.equal(session.listenerCount('will-download'), 0)
