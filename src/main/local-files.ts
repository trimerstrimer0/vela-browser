import { BrowserWindow, dialog, session, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { win32 as path } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isLocalDrive } from './native'
import type { Download } from '../shared'
import { downloadTarget, previewTypes as types } from '../download-types'

const maxText = 8 * 1024 * 1024
const reserved = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i

// Recognize even forbidden device and network forms here so they never go to search.
export function isLocalInput(value: string): boolean {
  return /^["']?\s*(?:file:|[a-z]:|[\\/]{2}|\\)/i.test(value.trimStart())
}

function localPath(input: string) {
  let value = input.trim()
  if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1)
  if (/^file:/i.test(value)) {
    const url = value.replaceAll('\\', '/')
    if (!/^file:(?:\/\/\/|\/)?[a-z]:\//i.test(url) || /[?#\x00-\x1f]/.test(url)) return
    if (
      decodeURIComponent(url)
        .split('/')
        .some((part) => part === '.' || part === '..')
    )
      return
    value = fileURLToPath(url)
  }
  if (!/^[a-z]:[\\/]/i.test(value)) return
  const parts = value.slice(3).split(/[\\/]/)
  if (parts.some((part) => !part || /[<>:"|?*\x00-\x1f]|[. ]$|\.asar$/i.test(part) || reserved.test(part)))
    return
  return value.replaceAll('/', '\\')
}

// Inspect every component before descending into it. Keep this one handle for
// the entire preview, including range reads. No request supplies a disk path.
async function openRegular(name: string) {
  let current = name.slice(0, 3)
  for (const part of name.slice(3).split('\\')) {
    current = path.join(current, part)
    if ((await lstat(current)).isSymbolicLink()) throw Error()
  }
  if ((await realpath(name)).toLowerCase() !== name.toLowerCase()) throw Error()
  const before = await lstat(name, { bigint: true })
  if (!before.isFile()) throw Error()
  const file = await open(name, 'r')
  try {
    const info = await file.stat({ bigint: true })
    if (
      !info.isFile() ||
      info.dev !== before.dev ||
      info.ino !== before.ino ||
      info.size > Number.MAX_SAFE_INTEGER
    )
      throw Error()
    return { file, size: Number(info.size), info }
  } catch (e) {
    await file.close()
    throw e
  }
}

async function readBytes(file: FileHandle, size: number) {
  const bytes = Buffer.alloc(size)
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await file.read(bytes, offset, size - offset, offset)
    if (!bytesRead) throw Error()
    offset += bytesRead
  }
  return bytes
}

function decode(bytes: Buffer) {
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1251').decode(bytes)
  }
}

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'Referrer-Policy': 'no-referrer',
}

function assetResponse(file: FileHandle, size: number, mime: string, range: string | null) {
  let start = 0,
    end = size - 1
  const responseHeaders: Record<string, string> = {
    ...headers,
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Content-Disposition': 'inline',
  }
  if (mime === 'application/pdf')
    responseHeaders['Content-Security-Policy'] =
      "script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'"
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (match && match[1]) {
      start = Number(match[1])
      if (match[2]) end = Math.min(end, Number(match[2]))
    } else if (match && match[2]) start = Math.max(0, size - Number(match[2]))
    else start = size
    if (start > end)
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
    responseHeaders['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  }
  responseHeaders['Content-Length'] = String(end - start + 1)
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (start > end) return controller.close()
      const bytes = new Uint8Array(Math.min(128 * 1024, end - start + 1))
      const { bytesRead } = await file.read(bytes, 0, bytes.length, start)
      if (!bytesRead) throw Error('Unexpected end of preview')
      start += bytesRead
      controller.enqueue(bytes.subarray(0, bytesRead))
    },
  })
  return new Response(body, { status: range ? 206 : 200, headers: responseHeaders })
}

// The source arrives as escaped text. Parse only in an inert template and
// copy presentation elements, never user-provided markup, into the live page.
function staticHtml() {
  const template = document.createElement('template')
  template.innerHTML = document.querySelector('pre')!.textContent || ''
  const safe = new Set(
    'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strong style sub summary sup table tbody td tfoot th thead time tr u ul var wbr'.split(
      ' ',
    ),
  )
  const skip = new Set([
    'script',
    'noscript',
    'iframe',
    'object',
    'embed',
    'template',
    'title',
    'textarea',
    'xmp',
    'noembed',
    'noframes',
  ])
  const attrs = [
    'class',
    'style',
    'lang',
    'dir',
    'alt',
    'width',
    'height',
    'colspan',
    'rowspan',
    'open',
    'start',
  ]
  function copy(from: Node, to: Node) {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) to.appendChild(document.createTextNode(node.textContent || ''))
      else if (node instanceof HTMLElement && !skip.has(node.localName)) {
        const tag = node.localName
        const out = safe.has(tag) ? document.createElement(tag) : null
        if (out) {
          for (const attr of attrs) {
            const value = node.getAttribute(attr)
            if (value != null) out.setAttribute(attr, value)
          }
          if (tag === 'img') {
            const src = node.getAttribute('src') || ''
            if (/^data:image\/(png|gif|jpeg|webp|avif);base64,/i.test(src)) out.setAttribute('src', src)
          }
          to.appendChild(out)
        }
        copy(node, out || to)
      }
    }
  }
  const content = document.createDocumentFragment()
  copy(template.content, content)
  document.body.replaceChildren(content)
}

function wrapper(mime: string, source: string, en: boolean) {
  const html = mime === 'text/html'
  let body: string
  if (mime.startsWith('text/')) body = '<pre><span>' + escape(source) + '</span></pre>'
  else if (mime.startsWith('image/'))
    body =
      '<img src="/asset" alt="' +
      (en ? 'Unable to display the image' : 'Не удалось показать изображение') +
      '">'
  else {
    const tag = mime.startsWith('video/') ? 'video' : 'audio'
    body =
      '<' +
      tag +
      ' controls controlslist="nodownload noremoteplayback" preload="metadata" src="/asset"></' +
      tag +
      '>'
  }
  const css = html
    ? 'body{font:16px/1.5 system-ui;margin:24px;overflow-wrap:anywhere} img{max-width:100%}'
    : 'html{color-scheme:dark;background:#101113;color:#f2f3f5}body{margin:0;display:grid;min-height:100vh;place-items:center}img,video{max-width:100vw;max-height:100vh}audio{width:min(90vw,500px)}pre{margin:0;box-sizing:border-box;width:100%;align-self:start;padding:24px;white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.65 Consolas,monospace}'
  return '<!doctype html><meta charset="utf-8"><style>' + css + '</style><body>' + body + '</body>'
}

// External launches are restricted to known document/archive containers. The
// header is a quick format check, not a verdict about the contents of an archive.
async function matchesContainer(file: FileHandle, name: string, size: number) {
  const header = (await readBytes(file, Math.min(8, size))).toString('hex')
  switch (path.extname(name).toLowerCase()) {
    case '.7z':
      return header.startsWith('377abcaf271c')
    case '.rar':
      return header.startsWith('526172211a0700') || header === '526172211a070100'
    case '.zip':
      return header.startsWith('504b0304') || header.startsWith('504b0506')
    default:
      // Modern Office and OpenDocument files are ZIP packages.
      return header.startsWith('504b0304')
  }
}

// The main process resolves the id to a stored record before calling this API.
// Do not accept a path or an application choice from the renderer.
export async function openDownload(
  parent: BrowserWindow,
  row: Download | undefined,
  en = false,
): Promise<boolean> {
  if (parent.isDestroyed()) return false
  const t = (ru: string, eng: string) => (en ? eng : ru)
  const target = downloadTarget(row)
  if (!row || !target)
    throw Error(t('Эту загрузку нельзя открыть напрямую.', 'This download cannot be opened directly.'))
  if (target === 'preview') return openLocalFile(parent, row.path, en)

  let reason = t(
    'Файл недоступен. Проверьте его в папке загрузок.',
    'File unavailable. Check the download folder.',
  )
  try {
    const name = localPath(row.path)
    if (!name || process.platform !== 'win32' || !isLocalDrive(name.slice(0, 3))) throw Error()
    const { file, size, info } = await openRegular(name)
    try {
      if (size !== row.received || !(await matchesContainer(file, name, size))) {
        reason = t(
          'Файл изменился или не соответствует формату.',
          'The file has changed or its format does not match.',
        )
        throw Error()
      }
    } finally {
      await file.close()
    }
    if (parent.isDestroyed()) return false
    const { response } = await dialog.showMessageBox(parent, {
      type: 'question',
      title: 'Vela',
      message: t(
        'Открыть файл в приложении Windows по умолчанию?',
        'Open the file in the default Windows app?',
      ),
      detail:
        name +
        '\n\n' +
        t('Открывайте файлы только из надёжных источников.', 'Only open files from sources you trust.'),
      buttons: [t('Отмена', 'Cancel'), t('Открыть', 'Open')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (response !== 1 || parent.isDestroyed()) return false
    // Recheck the path and file identity after the user has answered the dialog.
    const current = await openRegular(name)
    try {
      if (
        info.dev !== current.info.dev ||
        info.ino !== current.info.ino ||
        info.size !== current.info.size ||
        info.ctimeNs !== current.info.ctimeNs ||
        info.mtimeNs !== current.info.mtimeNs
      )
        throw Error()
      if (parent.isDestroyed()) return false
      reason = t(
        'Не удалось открыть файл. Проверьте приложение по умолчанию в Windows.',
        'Could not open file. Check the default app in Windows.',
      )
      if (await shell.openPath(name)) throw Error()
      return true
    } finally {
      await current.file.close()
    }
  } catch {
    if (parent.isDestroyed()) return false
    throw Error(reason)
  }
}

export async function openLocalFile(parent: BrowserWindow, value?: string, en = false): Promise<boolean> {
  const t = (ru: string, eng: string) => (en ? eng : ru)
  let reason = t('Не удалось прочитать локальный файл.', 'Could not read the local file.')
  let view: BrowserWindow | undefined
  let handle: FileHandle | undefined
  if (parent.isDestroyed()) return false
  try {
    if (value === undefined) {
      const result = await dialog.showOpenDialog(parent, {
        title: t('Открыть локальный файл', 'Open local file'),
        properties: ['openFile', 'dontAddToRecent'],
        filters: [{ name: t('Поддерживаемые файлы', 'Supported files'), extensions: [...types.keys()] }],
      })
      if (result.canceled || !result.filePaths.length || parent.isDestroyed()) return false
      value = result.filePaths[0]
    }
    const name = localPath(value)
    if (!name || process.platform !== 'win32' || !isLocalDrive(name.slice(0, 3))) {
      reason = t(
        'Укажите обычный файл на локальном диске Windows.',
        'Choose a regular file on a local Windows drive.',
      )
      throw Error()
    }
    const mime = types.get(path.extname(name).slice(1).toLowerCase())
    if (!mime) {
      reason = t('Этот формат нельзя открыть в Vela.', 'Vela cannot preview this file type.')
      throw Error()
    }
    const { file, size } = await openRegular(name)
    handle = file
    const pdf = mime === 'application/pdf',
      text = mime.startsWith('text/'),
      html = mime === 'text/html'
    if (text && size > maxText) {
      reason = t(
        'Для просмотра текста и HTML выберите файл до 8 МБ.',
        'Choose a text or HTML file up to 8 MB.',
      )
      throw Error()
    }
    if (pdf && !(await readBytes(file, Math.min(size, 1024))).includes('%PDF-')) {
      reason = t('Не удалось распознать PDF.', 'Unrecognized PDF file.')
      throw Error()
    }
    const page = pdf ? '' : wrapper(mime, text ? decode(await readBytes(file, size)) : '', en)
    if (parent.isDestroyed()) return false
    const id = randomUUID(),
      origin = 'https://' + id + '.invalid',
      url = origin + (pdf ? '/document.pdf' : '/preview')
    const asset = pdf ? url : text ? '' : origin + '/asset'
    const ses = session.fromPartition('preview-' + id, { cache: false })
    ses.setPermissionRequestHandler((_wc, _permission, reply) => reply(false))
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    ses.setDisplayMediaRequestHandler((_request, reply) => reply(null))
    const denyDownload = (event: Electron.Event) => event.preventDefault()
    ses.on('will-download', denyDownload)
    const allowPdf = (target: string) =>
      pdf &&
      (target.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/') ||
        target.startsWith('chrome://resources/'))
    ses.webRequest.onBeforeRequest((request, done) =>
      done({ cancel: request.url !== url && request.url !== asset && !allowPdf(request.url) }),
    )
    const serve = (request: Request) => {
      if (request.method !== 'GET') return new Response(null, { status: 405 })
      if (request.url === asset) return assetResponse(file, size, mime, request.headers.get('range'))
      if (request.url !== url || pdf) return new Response(null, { status: 403 })
      const policy =
        "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
        (html ? 'sandbox; img-src data:' : "img-src 'self'; media-src 'self'")
      return new Response(page, {
        headers: {
          ...headers,
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': policy,
        },
      })
    }
    const title = path.basename(name) + ' — ' + t('Просмотр в Vela', 'Vela preview')
    const win = new BrowserWindow({
      title,
      parent,
      show: false,
      width: 1000,
      height: 720,
      minWidth: 360,
      minHeight: 240,
      backgroundColor: html ? '#ffffff' : '#101113',
      autoHideMenuBar: true,
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        javascript: pdf,
        plugins: pdf,
        webviewTag: false,
        navigateOnDragDrop: false,
        devTools: false,
        disableDialogs: true,
        spellcheck: false,
        allowRunningInsecureContent: false,
      },
    })
    view = win
    const destroy = () => {
      if (!win.isDestroyed()) win.destroy()
    }
    parent.once('closed', destroy)
    win.once('closed', () => {
      parent.removeListener('closed', destroy)
      ses.protocol.unhandle('https')
      ses.webRequest.onBeforeRequest(null)
      ses.removeListener('will-download', denyDownload)
      ses.setPermissionRequestHandler(null)
      ses.setPermissionCheckHandler(null)
      ses.setDevicePermissionHandler(null)
      ses.setDisplayMediaRequestHandler(null)
      void file.close().catch(() => {})
    })
    handle = undefined
    ses.protocol.handle('https', serve)
    win.setMenu(null)
    const wc = win.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (event) => event.preventDefault())
    wc.on('will-frame-navigate', (event) => {
      if (event.isMainFrame || !allowPdf(event.url)) event.preventDefault()
    })
    wc.on('will-redirect', (event) => event.preventDefault())
    wc.on('will-attach-webview', (event) => event.preventDefault())
    wc.on('page-title-updated', (event) => event.preventDefault())
    wc.once('render-process-gone', destroy)
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      if (input.key === 'Escape' || (input.control && input.code === 'KeyW')) {
        event.preventDefault()
        win.close()
      } else if (input.control && ['+', '=', '-', '0'].includes(input.key)) {
        event.preventDefault()
        wc.setZoomLevel(
          input.key === '0' ? 0 : Math.max(-4, Math.min(7, wc.getZoomLevel() + (input.key === '-' ? -1 : 1))),
        )
      }
    })
    await win.loadURL(url)
    if (html) await wc.executeJavaScriptInIsolatedWorld(810, [{ code: '(' + staticHtml.toString() + ')()' }])
    if (mime.startsWith('image/')) {
      reason = t('Не удалось показать изображение.', 'Could not display this image.')
      const valid = await wc.executeJavaScriptInIsolatedWorld(810, [
        { code: 'document.images[0]?.naturalWidth > 0' },
      ])
      if (!valid) throw Error()
    } else if (!text && !pdf) {
      reason = t(
        'Файл повреждён или его кодек не поддерживается.',
        'The file is damaged or its codec is unsupported.',
      )
      const failed = await wc.executeJavaScriptInIsolatedWorld(810, [
        { code: '!!document.querySelector("video,audio").error' },
      ])
      if (failed) throw Error()
    }
    if (win.isDestroyed()) return false
    win.show()
    return true
  } catch {
    if (view && !view.isDestroyed()) view.destroy()
    if (parent.isDestroyed()) return false
    throw Error(reason)
  } finally {
    if (handle) await handle.close().catch(() => {})
  }
}
