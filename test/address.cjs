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
    assert.equal(go('привет & мир', { ...p, engine }), tmpl.replace('%s', encodeURIComponent('привет & мир')))
  assert.equal(go('GH a&b', p), 'https://github.com/search?q=a%26b')
  assert.equal(go('x abc', { ...p, shortcuts: 'x https://example.org/?q=%s' }), 'https://example.org/?q=abc')
  assert.equal(go('example.com', p, true), engines.Google.replace('%s', 'example.com'))
  assert.equal(go('', p), '')
  assert.throws(() => go('file:///C:/readme.txt', p))
  console.log('PASS address bar: URLs, IDN, five search engines, shortcuts, HTTPS and local addresses')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
