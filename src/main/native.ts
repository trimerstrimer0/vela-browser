import { verifiedCore } from './core-integrity'
import type { Suggestion, BrowserProfile, ImportResult } from '../shared'

declare const __VELA_NATIVE_SHA256__: string
const expected = typeof __VELA_NATIVE_SHA256__ === 'undefined' ? undefined : __VELA_NATIVE_SHA256__
const core = require(verifiedCore(__dirname, expected))
export function isLocalDrive(drive: string): boolean {
  return core.isLocalDrive(drive)
}
export class NativeStore {
  private readonly db
  constructor(dir: string, privateMode: boolean) {
    this.db = new core.Database(dir, privateMode)
  }
  call(name: string, arg?: unknown) {
    return JSON.parse(
      this.db.call(
        name,
        JSON.stringify(arg ?? null, (_, value) => (typeof value === 'string' ? value.toWellFormed() : value)),
      ),
    )
  }
  close() {
    this.db.close()
  }
}
export function sleepPlan(
  pages: { id: string; lastActive: number }[],
  now: number,
  minutes: number,
  limit: number,
  manual: boolean,
): { candidates: string[]; minimum: number; expired: number } {
  return JSON.parse(core.sleepPlan(JSON.stringify(pages), now, minutes, limit ?? 0, manual))
}
export async function importBrowser(
  dir: string,
  profile: string,
  bookmarks: boolean,
  history: boolean,
): Promise<ImportResult> {
  return JSON.parse(await core.importBrowser(dir, profile, bookmarks, history))
}
export async function browserProfiles(): Promise<BrowserProfile[]> {
  return JSON.parse(await core.browserProfiles())
}
export async function suggestions(dir: string, input: string, popular: boolean): Promise<Suggestion[]> {
  return JSON.parse(await core.suggestions(dir, input, popular))
}
export const resolveAddress: (
  input: string,
  template: string,
  shortcuts: string,
  https: boolean,
  searchOnly: boolean,
) => string = core.resolveAddress
export const blockRequest: (url: string, ads: boolean, trackers: boolean) => boolean = core.blockRequest
export const site: (url: string) => string = core.site
