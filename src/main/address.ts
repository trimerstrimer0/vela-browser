import { engines, type Settings } from '../shared'

export function resolveInput(raw: string, prefs: Settings, searchOnly = false) {
  let input = raw.trim().slice(0, 32768)
  if (!input) return ''
  const template = engines[prefs.engine] || engines.Google
  if (searchOnly) return template.replace('%s', encodeURIComponent(input))
  for (const line of prefs.shortcuts.split('\n')) {
    const [shortcut, pattern] = line.trim().split(/\s+/)
    if (
      shortcut &&
      /^https:\/\//i.test(pattern) &&
      pattern.includes('%s') &&
      input.toLowerCase().startsWith(shortcut.toLowerCase() + ' ')
    ) {
      input = pattern.replace('%s', encodeURIComponent(input.slice(shortcut.length + 1).trim()))
      break
    }
  }
  const local = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::\d+)?(?:[/?#]|$)/i
  const bare = /^(?:\[[\da-f:]+\]|[^\s.\/:@?#]+(?:\.[^\s.\/:@?#]+)+)(?::\d+)?(?:[\/?#]|$)/i
  const absolute = /^https?:\/\//i.test(input)
  if (!absolute && !local.test(input) && !bare.test(input)) {
    if (
      /^[a-z][a-z+.-]*:\/\//i.test(input) ||
      /^(javascript|data|file|chrome|blob|about|vbscript):/i.test(input)
    )
      throw new Error('Vela открывает только адреса HTTP и HTTPS.')
    return template.replace('%s', encodeURIComponent(input))
  }
  const url = URL.parse(absolute ? input : (local.test(input) ? 'http://' : 'https://') + input)
  if (!url || url.username || url.password || !/^https?:$/.test(url.protocol))
    throw new Error('Проверьте адрес сайта. Логин и пароль в адресе запрещены.')
  if (prefs.alwaysHttps && url.protocol === 'http:' && !local.test(url.host)) url.protocol = 'https:'
  return url.href
}
