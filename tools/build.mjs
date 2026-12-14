import { build } from 'esbuild'
import { copyFileSync as cp, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
mkdirSync('dist', { recursive: true })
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
  'tldts',
  'tldts-core',
  '@mozilla/readability',
  'htmlparser2',
  'domhandler',
  'domutils',
  'domelementtype',
  'dom-serializer',
  'entities',
]) {
  const path = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENSE-MIT.txt', 'LICENSE-MPL-2.0']
    .map((f) => 'node_modules/' + name + '/' + f)
    .find(existsSync)
  if (path) notices += '\n\n' + name + '\n' + readFileSync(path, 'utf8')
}
writeFileSync('dist/NOTICE.txt', notices)
