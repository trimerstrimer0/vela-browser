import { app, dialog, shell, type BrowserWindow } from 'electron'
import type { UpdateStatus } from '../shared'
import { createHash, randomUUID, verify } from 'node:crypto'
import { mkdir, stat, open, rename, rm, writeFile } from 'node:fs/promises'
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

const repo = 'trimerstrimer0/vela-browser'
const releases = 'https://github.com/' + repo + '/releases/'
const latest = 'https://api.github.com/repos/' + repo + '/releases/latest'

// A release asset can redirect once to GitHub's signed CDN URL. The caller
// constructs the first URL from a validated version, never from the renderer.
async function* download(url: URL, max: number, signal: AbortSignal, asset = false) {
  const request = (target: URL, followAsset: boolean) =>
    fetch(target, {
      signal,
      redirect: followAsset ? 'manual' : 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { 'User-Agent': 'Vela-Update-Check' },
    }).catch(() => {
      throw new Error('Сервер обновлений недоступен. Проверьте соединение.')
    })
  let response = await request(url, asset)
  if (asset && [301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel()
    const location = response.headers.get('location') || ''
    const target = new URL(location)
    if (
      target.origin !== 'https://release-assets.githubusercontent.com' ||
      target.username ||
      target.password ||
      target.hash
    )
      throw new Error('Неизвестный адрес загрузки GitHub.')
    response = await request(target, false)
  }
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

async function getRelease(manifest: URL, signal: AbortSignal, asset = false): Promise<Release> {
  const chunks: Uint8Array[] = []
  for await (const chunk of download(manifest, 16_384, signal, asset)) chunks.push(chunk)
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

type Result =
  | { phase: 'current' }
  | { phase: 'unsigned'; version: string }
  | { phase: 'available'; version: string; release: Release }

async function officialRelease(signal: AbortSignal): Promise<Result> {
  const chunks: Uint8Array[] = []
  for await (const bytes of download(new URL(latest), 256 * 1024, signal)) chunks.push(bytes)
  const meta = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (
    meta?.draft !== false ||
    meta.prerelease !== false ||
    typeof meta.tag_name !== 'string' ||
    !meta.tag_name.startsWith('v') ||
    meta.html_url !== releases + 'tag/' + meta.tag_name ||
    !Array.isArray(meta.assets)
  )
    throw new Error('Не удалось подтвердить выпуск GitHub.')
  const version = meta.tag_name.slice(1)
  if (versionNumber(version) <= versionNumber(app.getVersion()) || version === '1.3.0')
    return { phase: 'current' }
  const base = releases + 'download/v' + version + '/'
  const exe = 'Vela-Setup-' + version + '-x64.exe'
  const manifest = 'vela-update.json'
  const listed = (name: string) =>
    meta.assets.some(
      (file: any) =>
        file?.name === name && file.state === 'uploaded' && file.browser_download_url === base + name,
    )
  if (!listed(manifest) || !listed(exe)) return { phase: 'unsigned', version }
  const release = await getRelease(new URL(base + manifest), signal, true)
  if (release.version !== version || release.url !== base + exe)
    throw new Error('Манифест не соответствует выпуску GitHub.')
  return { phase: 'available', version, release }
}

// Retain only a validated version and status in UI state, never asset URLs or keys.
export async function checkOfficial(signal: AbortSignal): Promise<UpdateStatus> {
  const result = await officialRelease(signal)
  return result.phase === 'current' ? { phase: 'current' } : { phase: result.phase, version: result.version }
}

export async function cacheOfficial(
  directory: string,
  signal: AbortSignal,
  changed: (status: UpdateStatus) => void,
): Promise<UpdateStatus> {
  const result = await officialRelease(signal)
  if (result.phase !== 'available') return result
  const { release, version } = result
  await mkdir(directory, { recursive: true })
  signal.throwIfAborted()
  const file = join(directory, 'Vela-Setup-' + version + '-x64.exe')
  if (!(await validCached(file, release))) {
    changed({ phase: 'downloading', version })
    await saveVerified(undefined, release, file, signal, true)
  }
  signal.throwIfAborted()
  return { phase: 'ready', version }
}

async function validCached(file: string, release: Release) {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size !== release.size) return false
    const hash = createHash('sha256')
    const handle = await open(file, 'r')
    try {
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk)
    } finally {
      await handle.close()
    }
    return hash.digest('hex') === release.sha256
  } catch {
    return false
  }
}

export async function showCachedUpdate(directory: string, version: string): Promise<string> {
  const result = await officialRelease(AbortSignal.timeout(20_000))
  if (result.phase !== 'available' || result.version !== version)
    throw new Error('Проверьте обновления ещё раз.')
  const file = join(directory, 'Vela-Setup-' + version + '-x64.exe')
  if (!(await validCached(file, result.release)))
    throw new Error('Файл обновления изменён или удалён. Повторите загрузку.')
  shell.showItemInFolder(file)
  return 'Обновление проверено. Запустите выделенный установщик.'
}

async function saveVerified(
  win: BrowserWindow | undefined,
  release: Release,
  path: string,
  signal: AbortSignal,
  asset: boolean,
) {
  const url = secureURL(release.url)
  const tmp = join(dirname(path), '.vela-' + randomUUID() + '.part')
  const sha = createHash('sha256')
  const file = await open(tmp, 'wx', 0o600)
  let count = 0
  try {
    try {
      for await (const bytes of download(url, release.size, signal, asset)) {
        await file.writeFile(bytes)
        sha.update(bytes)
        count += bytes.byteLength
        if (win && !win.isDestroyed()) win.setProgressBar(count / release.size)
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
    if (win && !win.isDestroyed()) win.setProgressBar(-1)
    await rm(tmp, { force: true }).catch(() => {})
  }
}

/** Vela only saves a verified file after confirmation. Windows handles launch. */
export async function checkUpdate(
  win: BrowserWindow,
  url: string,
  expectedVersion?: string,
): Promise<string> {
  if (active.has(win)) throw new Error('Проверка уже выполняется.')
  const manifest = expectedVersion ? undefined : secureURL(url)
  active.add(win)
  const cancellation = new AbortController()
  const abort = () => cancellation.abort()
  win.once('closed', abort)
  try {
    const deadline = AbortSignal.any([cancellation.signal, AbortSignal.timeout(20000)])
    let release: Release
    if (manifest) release = await getRelease(manifest, deadline)
    else {
      const fresh = await officialRelease(deadline)
      if (fresh.phase !== 'available' || fresh.version !== expectedVersion)
        throw new Error('Выпуск изменился. Проверьте обновления ещё раз.')
      release = fresh.release
    }
    cancellation.signal.throwIfAborted()
    const installed = app.getVersion()
    if (release.version === '1.3.0' || versionNumber(release.version) <= versionNumber(installed))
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
    cancellation.signal.throwIfAborted()
    if (confirm.response !== 1) return 'Загрузка отменена.'
    const choice = await dialog.showSaveDialog(win, {
      title: 'Сохранить обновление Vela',
      defaultPath: join(app.getPath('downloads'), 'Vela-Setup-' + release.version + '-x64.exe'),
      filters: [{ name: 'Установщик Windows', extensions: ['exe'] }],
    })
    if (choice.canceled || !choice.filePath) return 'Загрузка отменена.'
    if (!/^[^:]+\.exe$/i.test(basename(choice.filePath))) throw new Error('Выберите имя с расширением .exe.')
    const signal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(900000)])
    signal.throwIfAborted()
    await saveVerified(win, release, choice.filePath, signal, !manifest)
    if (!win.isDestroyed()) shell.showItemInFolder(choice.filePath)
    return 'Vela ' + release.version + ' загружена и проверена. Запустите сохранённый установщик вручную.'
  } finally {
    active.delete(win)
    win.removeListener('closed', abort)
  }
}
