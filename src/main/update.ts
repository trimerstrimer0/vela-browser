import { app, dialog, type BrowserWindow } from 'electron'
import { createHash, randomUUID, verify } from 'node:crypto'
import { open, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

const { publicKey } = require('./update-key.json') as { publicKey: string }
const active = new WeakSet<BrowserWindow>()
type Release = { product: string; version: string; url: string; size: number; sha256: string }

function secureURL(input: string) {
  const invalid = new Error('Укажите прямой HTTPS-адрес без логина, параметров и фрагмента.')
  if (
    typeof input !== 'string' ||
    input.length > 2048 ||
    !/^https:\/\//i.test(input) ||
    /[\s\\#?]/.test(input)
  )
    throw invalid
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw invalid
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw invalid
  return url
}

function versionNumber(value: string) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(value)) {
    throw new Error('Некорректная версия Vela.')
  }
  const [major, minor, patch] = value.split('.').map(BigInt)
  return major * 1_000_000_000_000n + minor * 1_000_000n + patch
}

async function* download(url: URL, max: number, signal: AbortSignal) {
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
  }).catch(() => {
    throw new Error('Сервер обновлений недоступен. Проверьте прямой HTTPS-адрес и соединение.')
  })
  if (!response.body || response.status !== 200) {
    await response.body?.cancel()
    throw new Error('Сервер обновлений вернул HTTP ' + response.status + '.')
  }
  const reader = response.body.getReader()
  try {
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > max) throw new Error('Размер загружаемого файла превышает допустимый.')
      yield value
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function getRelease(manifest: URL, signal: AbortSignal): Promise<Release> {
  const chunks: Uint8Array[] = []
  for await (const chunk of download(manifest, 16_384, signal)) chunks.push(chunk)
  try {
    const { payload, signature } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (typeof payload !== 'string' || typeof signature !== 'string') throw new Error()
    const decoded = Buffer.from(payload, 'base64')
    const sig = Buffer.from(signature, 'base64')
    if (sig.length !== 64 || !verify(null, decoded, publicKey, sig)) throw new Error()
    const release: Release = JSON.parse(decoded.toString('utf8'))
    if (
      release.product !== 'vela-win32-x64' ||
      !Number.isSafeInteger(release.size) ||
      release.size < 1 ||
      release.size > 512 * 1024 * 1024 ||
      typeof release.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(release.sha256) ||
      !/\.exe$/i.test(secureURL(release.url).pathname)
    )
      throw new Error()
    versionNumber(release.version)
    return release
  } catch {
    throw new Error('Не удалось подтвердить подпись или формат манифеста обновления.')
  }
}

async function saveVerified(win: BrowserWindow, release: Release, path: string, signal: AbortSignal) {
  const url = secureURL(release.url)
  const tmp = join(dirname(path), '.vela-' + randomUUID() + '.part')
  const sha = createHash('sha256')
  const file = await open(tmp, 'wx', 0o600)
  let count = 0
  try {
    try {
      for await (const bytes of download(url, release.size, signal)) {
        await file.writeFile(bytes)
        sha.update(bytes)
        count += bytes.byteLength
        if (!win.isDestroyed()) win.setProgressBar(count / release.size)
      }
      if (count !== release.size || sha.digest('hex') !== release.sha256) {
        throw new Error('Размер или контрольная сумма не совпадают. Установщик не сохранён.')
      }
      await file.sync()
    } finally {
      await file.close()
    }
    if (process.platform === 'win32') {
      // Keep the Internet zone marker so Windows can apply its normal file checks.
      await writeFile(tmp + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=' + url.href + '\r\n')
    }
    signal.throwIfAborted()
    await rename(tmp, path)
  } finally {
    if (!win.isDestroyed()) win.setProgressBar(-1)
    await rm(tmp, { force: true }).catch(() => {})
  }
}

/** Called explicitly from Settings. The signed installer is never run by Vela. */
export async function checkUpdate(win: BrowserWindow, url: string): Promise<string> {
  if (active.has(win)) throw new Error('Проверка уже выполняется.')
  const manifest = secureURL(url)
  active.add(win)
  const cancellation = new AbortController()
  const abort = () => cancellation.abort()
  win.once('closed', abort)
  try {
    const release = await getRelease(
      manifest,
      AbortSignal.any([cancellation.signal, AbortSignal.timeout(20000)]),
    )
    const installed = app.getVersion()
    if (versionNumber(release.version) <= versionNumber(installed))
      return 'Новых версий в этом источнике нет.'
    const confirm = await dialog.showMessageBox(win, {
      title: 'Обновление Vela',
      type: 'info',
      message: 'Скачать Vela ' + release.version + '?',
      detail:
        'Установлена версия ' +
        installed +
        '. Подпись манифеста проверена.\n' +
        secureURL(release.url).hostname +
        ' • ' +
        (release.size / 1048576).toFixed(1) +
        ' МиБ\n\nПосле проверки файла запустите установщик вручную.',
      buttons: ['Отмена', 'Скачать'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (confirm.response !== 1) return 'Загрузка отменена.'
    const choice = await dialog.showSaveDialog(win, {
      title: 'Сохранить обновление Vela',
      defaultPath: join(app.getPath('downloads'), 'Vela-Setup-' + release.version + '.exe'),
      filters: [{ name: 'Установщик Windows', extensions: ['exe'] }],
    })
    if (choice.canceled || !choice.filePath) return 'Загрузка отменена.'
    if (!/^[^:]+\.exe$/i.test(basename(choice.filePath))) throw new Error('Выберите имя с расширением .exe.')
    const signal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(900000)])
    await saveVerified(win, release, choice.filePath, signal)
    return 'Vela ' + release.version + ' загружена и проверена. Запустите сохранённый установщик вручную.'
  } finally {
    active.delete(win)
    win.removeListener('closed', abort)
  }
}
