// Node.js only. Keep the signing key outside the source and distribution folders.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const pub = resolve(root, 'src/main/update-key.json')
function external(filename) {
  if (!filename) throw new Error('Укажите путь к закрытому ключу вне проекта.')
  const rel = relative(root, resolve(filename))
  if (!isAbsolute(rel) && !rel.startsWith('..' + sep))
    throw new Error('Храните закрытый ключ за пределами проекта.')
  return resolve(filename)
}

async function run() {
  const [setup, url, key, output = 'latest.json'] = process.argv.slice(2)
  if (setup === '--init') {
    const path = external(url)
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const pem = publicKey.export({ type: 'spki', format: 'pem' })
    if (await stat(pub).catch(() => null))
      throw new Error('Ключ для этого браузера уже создан. См. UPDATES.md.')
    await writeFile(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 })
    await writeFile(pub, JSON.stringify({ publicKey: pem }, null, 2) + '\n', { flag: 'wx' })
    console.log('Создана пара ключей Ed25519. Сохраните закрытый ключ в безопасном месте.')
    return
  }
  if (!setup || !url || !key)
    throw new Error('node tools/release.mjs <file.exe> <https-url> <private.pem> [latest.json]')
  const file = await stat(setup)
  if (!file.isFile() || !/\.exe$/i.test(setup) || file.size < 1 || file.size > 512 * 1024 * 1024)
    throw new Error('Выберите установщик .exe до 512 МиБ.')
  const location = new URL(url)
  if (
    !/^https:\/\//i.test(url) ||
    /[\s\\#?]/.test(url) ||
    location.protocol !== 'https:' ||
    location.username ||
    location.password ||
    !/\.exe$/i.test(location.pathname) ||
    location.href.length > 2048
  ) {
    throw new Error('Нужна прямая HTTPS-ссылка на файл .exe без логина и параметров.')
  }
  const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
  if (!/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(version))
    throw new Error('Версия в package.json должна иметь формат X.Y.Z.')
  const privateKey = createPrivateKey(await readFile(external(key)))
  const { publicKey } = JSON.parse(await readFile(pub, 'utf8'))
  if (
    privateKey.asymmetricKeyType !== 'ed25519' ||
    !createPublicKey(privateKey).equals(createPublicKey(publicKey))
  )
    throw new Error('Закрытый ключ не соответствует этой сборке.')
  const sha = createHash('sha256')
  for await (const chunk of createReadStream(setup)) sha.update(chunk)
  const data = Buffer.from(
    JSON.stringify({
      product: 'vela-win32-x64',
      version,
      url: location.href,
      size: file.size,
      sha256: sha.digest('hex'),
    }),
  )
  const manifest = {
    payload: data.toString('base64'),
    signature: sign(null, data, privateKey).toString('base64'),
  }
  if (!output.toLowerCase().endsWith('.json'))
    throw new Error('Файл манифеста должен иметь расширение .json.')
  await writeFile(output, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  console.log('Готов манифест Vela ' + version + ' • ' + output)
}
run().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
