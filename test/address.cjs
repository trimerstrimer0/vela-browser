const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(root, '.address-test-'))
try {
  const entry = path.join(dir, 'address.cjs')
  require('esbuild').buildSync({
    stdin: {
      contents: "export * from './src/main/address';export * from './src/shared'",
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    outfile: entry,
  })
  const { resolveInput: go, defaults: p, engines } = require(entry)
  assert.equal(go('  example.com  ', p), 'https://example.com/')
  assert.equal(go('localhost:4950/test', p), 'http://localhost:4950/test')
  assert.equal(go('пример.рф', p), new URL('https://пример.рф').href)
  assert.equal(go('http://example.com/a', { ...p, alwaysHttps: true }), 'https://example.com/a')
  assert.equal(go('http://127.0.0.1:9480/', { ...p, alwaysHttps: true }), 'http://127.0.0.1:9480/')
  for (const [engine, tmpl] of Object.entries(engines))
    assert.equal(
      go('привет & мир', { ...p, engine }),
      tmpl.replace('%s', encodeURIComponent('привет & мир')),
    )
  assert.equal(go('GH a&b', p), 'https://github.com/search?q=a%26b')
  for (const engine of Object.keys(engines))
    assert.equal(
      go(' YA   рыба & 100% ', { ...p, engine, shortcuts: '' }),
      engines.Яндекс.replace('%s', encodeURIComponent('рыба & 100%')),
    )
  assert.equal(
    go('ya x', { ...p, shortcuts: 'YA https://example.org/find?q=%s' }),
    'https://example.org/find?q=x',
  )
  assert.equal(go('ya', p), engines.Google.replace('%s', 'ya'))
  assert.equal(go('ya cats', p, true), engines.Google.replace('%s', 'ya%20cats'))
  assert.equal(
    go('x abc', { ...p, shortcuts: 'x https://example.org/?q=%s' }),
    'https://example.org/?q=abc',
  )
  assert.equal(go('example.com', p, true), engines.Google.replace('%s', 'example.com'))
  assert.equal(go('', p), '')
  assert.equal(go('\ufeff\u00a0\t \r\n', p), '')
  const secured = { ...p, alwaysHttps: true }
  for (const [input, expected] of [
    ['localhost', 'http://localhost/'],
    ['LOCALHOST:8080?x=y', 'http://localhost:8080/?x=y'],
    ['127.0.0.42:81/view', 'http://127.0.0.42:81/view'],
    ['[::1]:9080/a#b', 'http://[::1]:9080/a#b'],
    ['http://[::1]:4000', 'http://[::1]:4000/'],
    ['http://localhost.example.org:8080/', 'https://localhost.example.org:8080/'],
    ['http://example.org:443/a', 'https://example.org/a'],
    ['example.com:9443?a=1#two', 'https://example.com:9443/?a=1#two'],
    ['[2001:db8::1]:3000/', 'https://[2001:db8::1]:3000/'],
    ['Пример.рф/два слова?а=ё#мир', new URL('https://Пример.рф/два слова?а=ё#мир').href],
    ['HTTP://Example.com/a/../b', 'https://example.com/b'],
  ])
    assert.equal(go(input, secured), expected, input)
  for (const invalid of [
    'file:///C:/readme.txt',
    'DATA:text/plain,a',
    'javascript:alert(1)',
    'about:blank',
    'blob:https://example.com/a',
    'chrome://flags',
    'ftp://example.org',
    'vbscript:x',
  ])
    assert.throws(() => go(invalid, p), /только адреса HTTP и HTTPS/)
  for (const invalid of [
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'https://:pass@example.com',
    'http://',
    'https://bad address/',
    'example.org:65536',
    'localhost:99999',
  ])
    assert.throws(() => go(invalid, p), /Проверьте адрес сайта/)
  console.log('PASS address bar: URLs, IDN, five search engines, shortcuts, HTTPS and local addresses')
  const query = "Ёж 🦔 +&/#?% 1.5 !'()*-._~"
  const search = (q) => engines.Google.replace('%s', encodeURIComponent(q))
  assert.equal(go(query, p), search(query))
  assert.equal(go('gh cats', p, true), search('gh cats'))
  assert.equal(go('http://example.com', p, true), search('http://example.com'))
  assert.equal(go('unknown engine', { ...p, engine: 'not-available' }), search('unknown engine'))
  assert.equal(go('search ' + 'я'.repeat(33000), p), search('search ' + 'я'.repeat(32761)))
  const shortcuts =
    'Я\thttps://example.org/?q=%s\r\nЯ https://second.example/%s\nu http://example.org/%s\nbad https://example.org/'
  assert.equal(
    go('я    ' + query, { ...p, shortcuts }),
    new URL('https://example.org/?q=' + encodeURIComponent(query)).href,
  )
  assert.equal(go('u test', { ...p, shortcuts }), search('u test'))
  assert.equal(go('bad test', { ...p, shortcuts }), search('bad test'))
  assert.equal(go('gh\ttest', p), search('gh\ttest'))
  assert.throws(() => go('x test', { ...p, shortcuts: 'x https://user:pass@example.org/%s' }))
  console.log('PASS search encoding, Unicode shortcuts, length limit, scheme and credential rejection')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
