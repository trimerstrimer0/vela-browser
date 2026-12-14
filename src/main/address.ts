import { engines, type Settings } from '../shared'
import { resolveAddress } from './native'

export function resolveInput(raw: string, prefs: Settings, searchOnly = false): string {
  const engine = Object.hasOwn(engines, prefs.engine) ? engines[prefs.engine] : engines.Google
  // The native resolver uses the first matching shortcut, so personal aliases win.
  const shortcuts = prefs.shortcuts + '\nya ' + engines.Яндекс
  return resolveAddress(raw, engine, shortcuts, prefs.alwaysHttps, searchOnly)
}
