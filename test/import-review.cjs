const assert = require('node:assert/strict')
const { transformSync } = require('esbuild')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const code = transformSync(readFileSync(join(__dirname, '../src/main/import-review.ts'), 'utf8'), {
  loader: 'ts',
  format: 'cjs',
}).code
const mod = { exports: {} }
require('node:vm').compileFunction(code, ['module', 'require'])(mod, require)
const { ImportReview } = mod.exports
const a = new ImportReview(),
  b = new ImportReview()
const profile = {
  id: 'test',
  browser: 'Google Chrome',
  name: 'Default\u202E',
  bookmarks: true,
  history: false,
  blockThirdParty: false,
}
const prepare = () => a.prepare(profile, true, false, 'Личный', 't')
assert.throws(() => a.prepare(profile, true, true, 'Личный', 't'))
assert.throws(() => a.prepare(profile, false, false, 'Личный', 't'))
const revoked = prepare()
assert.equal(revoked.name, 'Default')
assert.equal(revoked.blockThirdParty, false)
assert.equal('profile' in revoked, false)
const fresh = prepare()
assert.equal(b.take(fresh.ticket, 't'), undefined)
assert.equal(a.take(revoked.ticket, 't'), undefined)
a.cancel(revoked.ticket)
const job = a.take(fresh.ticket, 't')
assert.equal(job.profile, 'test')
assert.equal(job.history, false)
assert.equal(a.take(fresh.ticket, 't'), undefined)
const cancelled = prepare()
a.cancel(cancelled.ticket)
assert.equal(a.take(cancelled.ticket, 't'), undefined)
assert.equal(a.take(prepare().ticket, 'another-tab'), undefined)
const now = Date.now,
  stale = prepare()
try {
  Date.now = () => now() + 300001
  assert.equal(a.take(stale.ticket, 't'), undefined)
} finally {
  Date.now = now
}
console.log('OK import review: one-time, expires, cancels, tab/window binding and available data')
