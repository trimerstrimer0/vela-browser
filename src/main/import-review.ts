import { randomUUID } from 'node:crypto'
import type { BrowserProfile } from '../shared'

const display = (name: string) => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').slice(0, 80)

// One dialog per shell. Only the trusted main process chooses the source and data set.
export class ImportReview {
  private pending?: {
    ticket: string
    tab: string
    expires: number
    profile: string
    bookmarks: boolean
    history: boolean
    blockThirdParty?: boolean
  }

  prepare(source: BrowserProfile, bookmarks: boolean, history: boolean, destination: string, tab: string) {
    if ((!bookmarks && !history) || (bookmarks && !source.bookmarks) || (history && !source.history))
      throw new Error('Обновите список профилей и выберите доступные данные.')
    const ticket = randomUUID()
    const { blockThirdParty } = source
    this.pending = {
      ticket,
      tab,
      expires: Date.now() + 300000,
      profile: source.id,
      bookmarks,
      history,
      blockThirdParty,
    }
    return {
      ticket,
      browser: source.browser,
      name: display(source.name),
      destination: display(destination),
      bookmarks,
      history,
      blockThirdParty,
    }
  }

  cancel(ticket?: unknown) {
    if (ticket === undefined || this.pending?.ticket === ticket) this.pending = undefined
  }

  take(ticket: unknown, tab: string) {
    const pending = this.pending
    if (!pending || pending.ticket !== ticket) return
    this.pending = undefined
    if (pending.tab === tab && Date.now() < pending.expires) return pending
  }
}
