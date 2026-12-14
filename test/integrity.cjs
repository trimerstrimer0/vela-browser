const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const fixture = fs.mkdtempSync(path.join(root, '.integrity-test-'))
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex')
try {
  const entry = path.join(fixture, 'check.cjs')
  require('esbuild').buildSync({
    entryPoints: [path.join(root, 'src/main/core-integrity.ts')],
    platform: 'node',
    bundle: true,
    outfile: entry,
  })
  const { verifiedCore } = require(entry)
  const dist = path.join(root, 'dist')
  const moduleFile = path.join(dist, 'vela.node')
  const hash = sha(fs.readFileSync(moduleFile))
  assert.ok(fs.readFileSync(path.join(dist, 'main.cjs'), 'utf8').includes(hash))
  assert.equal(verifiedCore(dist, hash), moduleFile)
  const packaged = path.join(fixture, 'app.asar', 'dist')
  const unpacked = path.join(fixture, 'app.asar.unpacked', 'dist', 'vela.node')
  fs.mkdirSync(path.dirname(unpacked), { recursive: true })
  const digest = sha('fixture')
  assert.throws(() => verifiedCore(packaged, digest), /целостность/)
  fs.writeFileSync(unpacked, 'fixture')
  assert.equal(verifiedCore(packaged, digest), unpacked)
  assert.throws(() => verifiedCore(packaged), /целостность/)
  fs.writeFileSync(unpacked, 'changed')
  assert.throws(() => verifiedCore(packaged, digest), /целостность/)
  console.log('PASS native module digest, packaged path, missing and changed files')
} finally {
  fs.rmSync(fixture, { recursive: true, force: true })
}
