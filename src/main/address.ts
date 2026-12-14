import { engines, type Settings } from '../shared'
import { resolveAddress } from './native'

export function resolveInput(raw: string, prefs: Settings, searchOnly = false): string {
  const engine = Object.hasOwn(engines, prefs.engine) ? engines[prefs.engine] : engines.Google
  return resolveAddress(raw, engine, prefs.shortcuts, prefs.alwaysHttps, searchOnly)
}
