import type { UpdateStatus } from '../shared'

const interval = 6 * 60 * 60 * 1000

/** Owned by a regular profile. All its windows share one timer and one request. */
export class UpdateMonitor {
  status: UpdateStatus = { phase: 'idle' }
  private timer?: NodeJS.Timeout
  private enabled = false
  private disposed = false
  private pending?: { abort: AbortController; task: Promise<void> }

  constructor(
    private readonly query: (signal: AbortSignal) => Promise<UpdateStatus>,
    private readonly changed: () => void,
  ) {}

  progress(status: UpdateStatus) {
    if (this.disposed || !this.pending || this.pending.abort.signal.aborted) return
    this.status = status
    this.changed()
  }

  private schedule(ms: number) {
    clearTimeout(this.timer)
    if (this.enabled && !this.disposed) this.timer = setTimeout(() => void this.check(), ms).unref()
  }

  automatic(enabled: boolean) {
    if (this.disposed || this.enabled === enabled) return
    this.enabled = enabled
    if (enabled) this.schedule(15_000)
    else {
      clearTimeout(this.timer)
      if (this.pending) {
        this.pending.abort.abort()
        this.pending = undefined
        this.status = { phase: 'idle' }
        this.changed()
      }
    }
  }

  check(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.pending) return this.pending.task
    clearTimeout(this.timer)
    const abort = new AbortController()
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(900_000)])
    const task = Promise.resolve().then(async () => {
      if (abort.signal.aborted) return
      let result: UpdateStatus
      try {
        result = await this.query(signal)
        signal.throwIfAborted()
      } catch {
        result = { phase: 'error' }
      }
      if (abort.signal.aborted) return
      this.pending = undefined
      this.status = { ...result, checkedAt: Date.now() }
      this.schedule(interval)
      this.changed()
    })
    this.pending = { abort, task }
    this.status = { phase: 'checking' }
    this.changed()
    return task
  }

  dispose() {
    this.disposed = true
    clearTimeout(this.timer)
    this.pending?.abort.abort()
    this.pending = undefined
  }
}
