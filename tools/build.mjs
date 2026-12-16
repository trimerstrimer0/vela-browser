import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { build } from 'esbuild'
import { copyFileSync as cp, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs'
mkdirSync('dist', { recursive: true })
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Для сборки Vela нужна Windows x64.')
const cargoFlags = ['--locked', '--manifest-path', 'native/Cargo.toml']
execFileSync('cargo', ['build', '--release', ...cargoFlags], { stdio: 'inherit' })
const metadata = JSON.parse(
  execFileSync('cargo', ['metadata', '--format-version', '1', ...cargoFlags], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  }),
)
cp(join(metadata.target_directory, 'release', 'vela_core.dll'), 'dist/vela.node')
const nativeDigest = createHash('sha256').update(readFileSync('dist/vela.node')).digest('hex')
const common = { bundle: true, minify: true, legalComments: 'eof', logLevel: 'info' }
await Promise.all([
  build({
    ...common,
    entryPoints: { main: 'src/main/index.ts', preload: 'src/preload.ts' },
    outdir: 'dist',
    outExtension: { '.js': '.cjs' },
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    define: { __VELA_NATIVE_SHA256__: JSON.stringify(nativeDigest) },
    target: 'node24',
  }),
  build({
    ...common,
    entryPoints: ['src/ui/app.tsx'],
    outfile: 'dist/app.js',
    platform: 'browser',
    target: 'chrome140',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    external: ['*.woff2', '*.jpg'],
  }),
])
cp('src/index.html', 'dist/index.html')
for (const f of ['vela.svg', 'vela.ico', 'alpine.jpg', 'dusk.jpg']) cp('assets/' + f, 'dist/' + f)
cp('node_modules/@mozilla/readability/Readability.js', 'dist/Readability.js')
for (const script of ['latin', 'cyrillic'])
  cp(
    'node_modules/@fontsource-variable/inter/files/inter-' + script + '-wght-normal.woff2',
    'dist/inter-' + script + '.woff2',
  )
let notices = 'Vela — third-party notices\n'
for (const name of [
  'react',
  'react-dom',
  'scheduler',
  '@fontsource-variable/inter',
  'lucide-react',
  'simple-icons',
  '@mozilla/readability',
  'structured-headers',
]) {
  const path = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENSE-MIT.txt', 'LICENSE-MPL-2.0']
    .map((f) => 'node_modules/' + name + '/' + f)
    .find(existsSync)
  if (path) notices += '\n\n' + name + '\n' + readFileSync(path, 'utf8')
}
for (const crate of metadata.packages) {
  if (!crate.source) continue
  const dir = join(crate.manifest_path, '..')
  notices +=
    '\n\n' +
    crate.name +
    ' ' +
    crate.version +
    ' • ' +
    (crate.license || '') +
    '\n' +
    (crate.repository || '') +
    '\n'
  for (const name of [
    'LICENSE-MIT',
    'LICENSE-MIT.txt',
    'LICENSE',
    'LICENSE.md',
    'LICENSE.txt',
    'COPYING',
    'LICENSE-APACHE',
    'LICENSE-APACHE.txt',
    'LICENSE-MPL-2.0',
    'NOTICE',
  ]) {
    const f = join(dir, name)
    if (existsSync(f) && statSync(f).isFile()) notices += readFileSync(f, 'utf8') + '\n'
  }
}
writeFileSync('dist/NOTICE.txt', notices)
