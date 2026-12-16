const path = require('node:path'),
  assert = require('node:assert/strict')
module.exports = async ({ page, ready, click, count, output }) => {
  await page.evaluate(() => {
    const now = new Date()
    now.setHours(16, 24, 0, 0)
    const data = [
      ['GitHub · Проекты', 'github.com'],
      ['Документация TypeScript', 'www.typescriptlang.org'],
      ['Яндекс Карты', 'yandex.ru'],
      ['Главная · GitHub', 'github.com'],
      ['Новости технологий', 'news.example.org'],
      ['Карты · Избранное', 'yandex.ru'],
      ['Рецепт пирога', 'example.org'],
      ['Документация React', 'react.dev'],
    ]
    window.rows = data.map(([title, host], i) => ({
      id: 20 - i,
      url: 'https://' + host + '/' + i,
      title,
      time: +now - i * 1155000 - (i >= 4 ? 86400000 : 0),
    }))
    window.extra = (n, v) => {
      if (n === 'historyForHost') return rows.filter((row) => new URL(row.url).hostname === v)
      if (n === 'forgetMany') {
        const old = rows.length
        window.rows = rows.filter((row) => !v.includes(row.id))
        window.testHistory = rows
        patch({ library: { ...fixture.library, history: rows } })
        emit('historyChanged')
        return old - rows.length
      }
    }
    patch({ library: { ...fixture.library, history: rows } })
    emit('action', 'history')
  })
  await ready()
  const row = '.vl-visit-check input',
    marked = () => count(row + ':checked'),
    has = (s) => page.waitForSelector(s)
  const check = async (i, shift = false) =>
    page
      .locator(row)
      .nth(i)
      .click({ modifiers: shift ? ['Shift'] : [] })
  await has(row)
  assert.equal(await count(row), 8)
  await check(0)
  await check(2, true)
  assert.equal(await marked(), 3)
  await ready()
  await page.mouse.move(10, 10)
  await ready()
  await page.locator('.vela-library').screenshot({ path: path.join(output, 'Vela-History-1.3.3.png') })
  await check(1, true)
  assert.equal(await marked(), 1)
  await page.keyboard.press('Control+a')
  assert.equal(await marked(), 8)
  await page.keyboard.press('Delete')
  await has('.vl-confirm')
  assert.equal(await page.evaluate(() => calls.filter(([n]) => n === 'forgetMany').length), 0)
  await page.evaluate(() => emit('action', 'escape'))
  await ready()
  assert.equal(await count('.vl-confirm'), 0)
  assert.equal(await marked(), 8)
  await page.evaluate(() => emit('action', 'escape'))
  await ready()
  assert.equal(await marked(), 0)
  await click('.vl-day input')
  assert.equal(await marked(), 4)
  await click('.vl-dismiss')
  assert.equal(await marked(), 0)
  await check(0)
  await check(5)
  await click('.vl-remove-visits')
  await click('.vl-confirm .vl-delete')
  await ready()
  assert.equal(await count(row), 6)
  assert.deepEqual(await page.evaluate(() => calls.filter(([n]) => n === 'forgetMany')[0][1]), [20, 15])
  await page.evaluate(() => {
    window.testHistory = rows.filter((v) => v.title.includes('Документ'))
  })
  await page.fill('.vl-visits .vl-search input', 'Документ')
  await has(row)
  assert.equal(await count(row), 2)
  await click('.vl-select-visits input')
  assert.equal(await marked(), 2)
  await page.focus('.vl-visits .vl-search input')
  await page.keyboard.press('Control+a')
  assert.equal(await page.evaluate(() => document.activeElement.selectionEnd), 8)
  await page.fill('.vl-visits .vl-search input', '')
  await ready()
  assert.equal(await marked(), 0)
  assert.equal(await count(row), 6)
  await click('.vl-visits .vl-rowtools button')
  await has(row)
  assert.equal(await count(row), 1)
  assert.equal(await page.locator('.vl-host bdi').innerText(), 'www.typescriptlang.org')
  await click('.vl-host button')
  await ready()
  assert.equal(await count(row), 6)
  await page.setViewportSize({ width: 760, height: 510 })
  await page.evaluate(() => patch({ settings: { ...fixture.settings, theme: 'light', language: 'en' } }))
  await ready()
  await check(0)
  await check(5, true)
  assert.equal(await marked(), 6)
  assert(await page.locator('.vl-select-visits').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await click('.vl-remove-visits')
  await click('.vl-confirm .vl-delete')
  await ready()
  assert.equal(await count(row), 0)
  await page.fill('.omnibox input', 'example.test')
  await page.keyboard.press('Alt+Enter')
  assert(await page.evaluate(() => calls.some(([n, v]) => n === 'open' && v === 'example.test')))
  await page.evaluate(() => {
    patch({
      active: 'web',
      tabs: [{ id: 'web', url: 'https://example.org/', title: 'Example', zoom: 100 }],
      library: {
        ...fixture.library,
        folders: ['Research'],
        bookmarks: [{ url: 'https://example.org/', title: 'Example', id: 2, folder: 'Research' }],
      },
    })
    window.extra = (n) => (n === 'bookmarkTabs' ? 2 : n === 'openFolder' ? 1 : undefined)
  })
  await ready()
  await page.evaluate(() => emit('action', 'bookmarkTabs'))
  await has('.bookmark-tabs')
  assert(await page.locator('.bookmark-tabs .primary').isDisabled())
  await page.fill('.bookmark-tabs input', '  Projects  ')
  await page.keyboard.press('Enter')
  await ready()
  assert.equal(await count('.bookmark-tabs'), 0)
  assert(await page.evaluate(() => calls.some(([n, v]) => n === 'bookmarkTabs' && v === 'Projects')))
  await page.evaluate(() => emit('action', 'bookmarks'))
  await has('.vl-select select')
  await page.selectOption('.vl-select select', 'folder:Research')
  await click('.vl-open-folder')
  await click('.vl-confirm .vl-dismiss')
  await ready()
  assert.equal(await page.evaluate(() => calls.some(([n]) => n === 'openFolder')), false)
  await click('.vl-open-folder')
  await click('.vl-confirm .vl-primary')
  await ready()
  assert(await page.evaluate(() => calls.some(([n, v]) => n === 'openFolder' && v === 'Research')))
  assert.equal(await count('.vela-library'), 0)
  console.log('PASS save all tabs, cancel and confirm opening a folder')
  console.log(
    'PASS history checkboxes, ranges both directions, day, Ctrl+A, Delete, Escape, exact IDs, search, host, no overflow, light/English, Alt+Enter',
  )
}
