import { safeStorage } from 'electron'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto'
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface Entry {
  id: string
  site: string
  login: string
  password: string
}
interface Unlocked {
  key: Buffer
  salt: Buffer
  items: Entry[]
  disk: Buffer
}
const maxBytes = 8 * 1024 * 1024
const fail = (error: string) => ({ error })
function derive(master: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(master, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    )
  })
}
function origin(input: unknown) {
  if (typeof input !== 'string' || input.length > 2048 || /[\s\\]/.test(input.trim())) return
  try {
    const text = input.trim()
    const url = new URL(text.includes('://') ? text : 'https://' + text)
    if (url.protocol === 'https:' && url.hostname && !url.username && !url.password && !text.includes('@'))
      return url.origin
  } catch {
    /* Invalid URLs are reported without echoing user input. */
  }
}

/** One local file per normal profile. Only one foreground window may hold the unlock lease. */
export class Vault {
  private readonly file: string
  private readonly aad: Buffer
  private owner?: number
  private unlocked?: Unlocked
  private timer?: NodeJS.Timeout
  private busy = false
  private epoch = 0
  constructor(
    dir: string,
    profile: string,
    private readonly onLock: (id: number) => void,
  ) {
    this.file = join(dir, 'accounts.vault')
    this.aad = Buffer.from('Vela vault v1/' + profile)
  }
  owns(id: number) {
    return this.owner === id
  }
  lock(id?: number) {
    if (this.owner === undefined || (id !== undefined && !this.owns(id))) return
    const previous = this.owner
    ++this.epoch
    clearTimeout(this.timer)
    this.unlocked?.key.fill(0)
    this.unlocked = undefined
    this.owner = undefined
    this.onLock(previous)
  }
  private touch() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.lock(), 120000)
    this.timer.unref()
  }
  private status(id: number) {
    const current = this.owns(id) ? this.unlocked : undefined
    return {
      exists: existsSync(this.file),
      items: current?.items.map(({ id, site, login }) => ({ id, site, login })),
    }
  }
  private read() {
    if (statSync(this.file).size > maxBytes) throw new Error('size')
    return readFileSync(this.file)
  }
  private async persist(key: Buffer, salt: Buffer, items: Entry[], epoch: number, previous?: Buffer) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(this.aad)
    const clear = Buffer.from(JSON.stringify(items))
    let data: Buffer
    try {
      data = Buffer.concat([cipher.update(clear), cipher.final()])
    } finally {
      clear.fill(0)
    }
    if (data.length > 4 * 1024 * 1024) throw new Error('size')
    const sealed = await safeStorage.encryptStringAsync(
      JSON.stringify({
        version: 1,
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64'),
      }),
    )
    if (epoch !== this.epoch || sealed.length > maxBytes) throw new Error('cancelled')
    if (previous ? !previous.equals(this.read()) : existsSync(this.file)) throw new Error('changed')
    const tmp = this.file + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(tmp, sealed, { flag: 'wx', mode: 0o600, flush: true })
      renameSync(tmp, this.file)
    } finally {
      try {
        unlinkSync(tmp)
      } catch {
        /* Already renamed or unavailable. Only ciphertext was written. */
      }
    }
    return sealed
  }
  private async authenticate(id: number, master: string, create: boolean) {
    if (typeof master !== 'string' || master.length > 512 || master.trim().length < 12) return fail('length')
    if (existsSync(this.file) === create) return fail('changed')
    this.lock()
    this.owner = id
    const epoch = ++this.epoch
    let key: Buffer | undefined
    try {
      if (process.platform !== 'win32' || !(await safeStorage.isAsyncEncryptionAvailable()))
        return fail('windows')
      let disk: Buffer, salt: Buffer, items: Entry[]
      if (create) {
        salt = randomBytes(16)
        key = await derive(master, salt)
        items = []
        if (epoch !== this.epoch) return fail('locked')
        disk = await this.persist(key, salt, items, epoch)
      } else {
        disk = this.read()
        const { result } = await safeStorage.decryptStringAsync(disk)
        const record = JSON.parse(result)
        if (record.version !== 1) return fail('format')
        salt = Buffer.from(record.salt, 'base64')
        const iv = Buffer.from(record.iv, 'base64'),
          tag = Buffer.from(record.tag, 'base64')
        if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) return fail('format')
        key = await derive(master, salt)
        if (epoch !== this.epoch) return fail('locked')
        const cipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
        cipher.setAAD(this.aad)
        cipher.setAuthTag(tag)
        const clear = cipher.update(record.data, 'base64')
        try {
          cipher.final()
          items = JSON.parse(clear.toString('utf8'))
          if (!Array.isArray(items)) return fail('format')
        } catch {
          return fail('master')
        } finally {
          clear.fill(0)
        }
      }
      if (epoch !== this.epoch) return fail('locked')
      this.unlocked = { key, salt, items, disk }
      key = undefined
      this.touch()
      return this.status(id)
    } finally {
      key?.fill(0)
      if (!this.unlocked && this.epoch === epoch) this.owner = undefined
    }
  }
  async request(id: number, input: unknown) {
    if (!input || typeof input !== 'object') return fail('invalid')
    const { op, master, id: entryId, site, login, password } = input as Record<string, unknown>
    if (op === 'lock') this.lock(id)
    if (op === 'status' || op === 'lock') return this.status(id)
    if (op === 'touch') {
      if (this.owns(id) && this.unlocked) this.touch()
      return
    }
    if (this.busy) return fail('busy')
    this.busy = true
    const start = this.epoch
    try {
      if ((op === 'create' || op === 'unlock') && typeof master === 'string')
        return await this.authenticate(id, master, op === 'create')
      const current = this.unlocked
      if (!current || !this.owns(id)) return fail('locked')
      this.touch()
      const entry = current.items.find((item) => item.id === entryId)
      if (op === 'reveal') return entry ? { password: entry.password } : fail('invalid')
      let next: Entry[]
      if (op === 'remove' && entry) next = current.items.filter((item) => item !== entry)
      else if (op === 'save') {
        const url = origin(site)
        if (!url) return fail('site')
        if (
          typeof login !== 'string' ||
          !login.trim() ||
          login.length > 512 ||
          typeof password !== 'string' ||
          password.length > 4096 ||
          (!password && !entry) ||
          (entryId !== undefined && !entry)
        )
          return fail('invalid')
        if (current.items.some((item) => item !== entry && item.site === url && item.login === login.trim()))
          return fail('duplicate')
        const updated = {
          id: entry?.id ?? randomUUID(),
          site: url,
          login: login.trim(),
          password: password || entry!.password,
        }
        next = entry
          ? current.items.map((item) => (item === entry ? updated : item))
          : [updated, ...current.items]
      } else return fail('invalid')
      const disk = await this.persist(current.key, current.salt, next, this.epoch, current.disk)
      if (this.unlocked !== current) return fail('locked')
      current.items = next
      current.disk = disk
      return this.status(id)
    } catch {
      if (this.epoch !== start && op !== 'create' && op !== 'unlock') return fail('locked')
      return fail(op === 'unlock' ? 'format' : 'write')
    } finally {
      this.busy = false
    }
  }
}
