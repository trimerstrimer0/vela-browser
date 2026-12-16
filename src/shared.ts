export interface Suggestion {
  title: string
  url: string
  count: number
}
export interface ImportResult {
  bookmarks: number
  history: number
  historyWarning?: 'busy' | 'denied' | 'missing' | 'changed' | 'journal' | 'format' | 'read' | 'snapshot'
}
export interface BrowserProfile {
  id: string
  browser: string
  name: string
  bookmarks: boolean
  history: boolean
  blockThirdParty?: boolean
}
export interface Tab {
  internal?: 'settings'
  section?: string
  id: string
  url: string
  title: string
  icon?: string
  pinned: boolean
  loading?: boolean
  error?: string
  back?: boolean
  forward?: boolean
  zoom?: number
  audible?: boolean
  muted?: boolean
  sleeping?: boolean
}
export function tabAddress(tab: Tab) {
  return tab.internal === 'settings' ? 'vela://settings/' + (tab.section || 'appearance') : tab.url
}
export interface SavedWindow {
  tabs: Tab[]
  active: string
  split?: string
}
export interface Bookmark {
  id: number
  url: string
  title: string
  folder: string
  favorite: boolean
  sidebar: boolean
}
export interface Visit {
  id: number
  url: string
  title: string
  time: number
}
export interface Download {
  id: string
  name: string
  path: string
  state: string
  received: number
  total: number
  time: number
}
export interface Library {
  bookmarks: Bookmark[]
  folders: string[]
  notes: { id: number; text: string; time: number }[]
  history: Visit[]
  frequent: Visit[]
  closed: Tab[]
  downloads: Download[]
  permissions: { origin: string; permission: string; allow: boolean }[]
}
export const engines: Record<string, string> = {
  Google: 'https://www.google.com/search?q=%s',
  DuckDuckGo: 'https://duckduckgo.com/?q=%s',
  Bing: 'https://www.bing.com/search?q=%s',
  Яндекс: 'https://yandex.ru/search/?text=%s',
  Brave: 'https://search.brave.com/search?q=%s',
}
export const defaults = {
  theme: 'dark',
  reducedMotion: false,
  closeOnDoubleClick: false,
  showBookmarksBar: false,
  compatibilitySites: '',
  accent: '#7185ff',
  sidebar: true,
  railTools: true,
  railPins: true,
  engine: 'Google',
  shortcuts:
    'yt https://www.youtube.com/results?search_query=%s\ngh https://github.com/search?q=%s\nw https://ru.wikipedia.org/w/index.php?search=%s',
  wallpaper: 'alpine',
  showClock: true,
  showDate: true,
  showSearch: true,
  showFavorites: true,
  showYandex: true,
  showFrequent: true,
  showClosed: true,
  restore: true,
  sleepMinutes: 5,
  maxLiveTabs: 3,
  suggestions: 'popular' as 'popular' | 'recent' | 'off',
  defaultZoom: 100,
  language: 'ru',
  target: 'ru',
  blockAds: true,
  blockTrackers: true,
  blockCookies: true,
  askDownloadLocation: false,
  downloadNotifications: true,
  downloadDir: '',
  permissions: 'ask' as 'ask' | 'deny',
  clearOnExit: false,
  alwaysHttps: false,
  allowPasskeys: false,
  commandKey: 'K',
  aiEnabled: false,
  endpoint: '',
  model: '',
  updateUrl: '',
  autoCheckUpdates: true,
  autoDownloadUpdates: true,
}
export type Settings = typeof defaults
export interface Profile {
  id: string
  name: string
}
export type UpdateStatus = {
  phase: 'idle' | 'checking' | 'current' | 'available' | 'unsigned' | 'error' | 'downloading' | 'ready'
  checkedAt?: number
  version?: string
}
export type State = SavedWindow & {
  updates?: UpdateStatus
  library: Library
  settings: Settings
  privateMode: boolean
  profile: Profile
  profiles: Profile[]
  windowId: number
  maximized: boolean
  fullscreen: boolean
  extensions: { id: string; name: string; version: string }[]
  aiConfigured: boolean
  version: string
  wallpaper?: string
}
export interface Bridge {
  request: (name: string, arg?: unknown) => Promise<any>
  listen: (fn: (name: string, value: any) => void) => () => void
}
declare global {
  interface Window {
    vela: Bridge
  }
}
