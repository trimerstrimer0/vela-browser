import type { Download } from './shared'

const textTypes = ['txt', 'log', 'md', 'csv', 'tsv', 'json', 'xml', 'css', 'yaml', 'yml', 'ini', 'toml']
export const previewTypes = new Map<string, string>([
  ...textTypes.map((ext): [string, string] => [ext, 'text/plain']),
  ['htm', 'text/html'],
  ['html', 'text/html'],
  ['pdf', 'application/pdf'],
  ['png', 'image/png'],
  ['jpeg', 'image/jpeg'],
  ['jpg', 'image/jpeg'],
  ['webp', 'image/webp'],
  ['gif', 'image/gif'],
  ['avif', 'image/avif'],
  ['bmp', 'image/bmp'],
  ['ico', 'image/x-icon'],
  ['mp3', 'audio/mpeg'],
  ['ogg', 'audio/ogg'],
  ['wav', 'audio/wav'],
  ['flac', 'audio/flac'],
  ['m4a', 'audio/mp4'],
  ['opus', 'audio/ogg'],
  ['webm', 'video/webm'],
  ['mp4', 'video/mp4'],
  ['ogv', 'video/ogg'],
])

const activeExtensions = new Set([
  ...'exe msi msix msixbundle msp mst msu com scr pif cpl appx appxbundle appinstaller application gadget'.split(
    ' ',
  ),
  ...'bat cmd ps1 ps1xml psd1 psm1 vb vbs vbe wsc wsf wsh js mjs jse hta shb shs sct py pyw pl rb sh bash command'.split(
    ' ',
  ),
  ...'lnk url reg jar jnlp dll ocx chm scf inf ins isp msc desktop dmg pkg iso img vhd vhdx rdp'.split(' '),
  ...'settingcontent-ms library-ms search-ms html htm xhtml mht mhtml svg svgz'.split(' '),
  ...'docm dotm xlsm xltm xlam xll xlm xla pptm ppsm potm ppam sldm'.split(' '),
])

export function hasActiveExtension(name: string) {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .split('.')
    .slice(1)
    .some((part) => activeExtensions.has(part.trim()))
}

// Keep this list separate from the preview formats. An unknown extension or a
// failed preview must never fall through to a Windows file association.
const externalTypes = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'zip', '7z', 'rar'])

export function downloadTarget(row: Download | undefined): 'preview' | 'external' | undefined {
  if (!row || row.state !== 'completed' || !row.path || !/^[a-z]:[\\/]/i.test(row.path)) return
  const name = row.path.split(/[\\/]/).at(-1)
  if (!name || name !== row.name || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(row.path)) return
  const dot = name.lastIndexOf('.')
  if (dot < 1 || hasActiveExtension(name.slice(0, dot))) return
  const extension = name.slice(dot + 1).toLowerCase()
  if (previewTypes.has(extension)) return 'preview'
  if (externalTypes.has(extension)) return 'external'
}
