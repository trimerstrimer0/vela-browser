import { safeStorage } from 'electron'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface Entry {
  id: string
  site: string
  login: string
  password: string
}
interface Unlocked {
  key: Buffer
  items: Entry[]
  disk: Buffer
}
const maxBytes = 8 * 1024 * 1024
const fail = (error: string) => ({ error })
function deriveLegacy(master: string, salt: Buffer) {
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

function decoded(value: unknown, size?: number) {
  if (typeof value !== 'string') throw new Error('format')
  const bytes = Buffer.from(value, 'base64')
  if (!bytes.length || (size !== undefined && bytes.length !== size) || bytes.toString('base64') !== value)
    throw new Error('format')
  return bytes
}
function validEntries(items: unknown): items is Entry[] {
  if (!Array.isArray(items)) return false
  const ids = new Set<string>()
  for (const item of items) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !item.id ||
      ids.has(item.id) ||
      typeof item.site !== 'string' ||
      origin(item.site) !== item.site ||
      typeof item.login !== 'string' ||
      !item.login.trim() ||
      item.login.length > 512 ||
      typeof item.password !== 'string' ||
      !item.password ||
      item.password.length > 4096
    )
      return false
    ids.add(item.id)
  }
  return true
}

/** One local file per normal profile. Only one foreground window may hold the unlock lease. */
export class Vault {
  private readonly file: string
  private owner?: number
  private unlocked?: Unlocked
  private timer?: NodeJS.Timeout
  private busy = false
  private epoch = 0
  constructor(
    dir: string,
    private readonly profile: string,
    private readonly onLock: (id: number) => void,
  ) {
    this.file = join(dir, 'accounts.vault')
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
  private read(path = this.file) {
    const info = lstatSync(path)
    if (!info.isFile() || info.size > maxBytes) throw new Error('size')
    return readFileSync(path)
  }
  private binding(version: 1 | 2) {
    return Buffer.from('Vela vault v' + version + '/' + this.profile)
  }
  private async persist(key: Buffer, items: Entry[], epoch: number, previous?: Buffer) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(this.binding(2))
    const clear = Buffer.from(JSON.stringify(items))
    let data: Buffer
    try {
      data = Buffer.concat([cipher.update(clear), cipher.final()])
    } finally {
      clear.fill(0)
    }
    if (data.length > 4 * 1024 * 1024) throw new Error('size')
    // Windows protects the entire envelope, including the random profile key.
    // The GCM tag also binds the contents to this profile ID and format version.
    const envelope = JSON.stringify({
      version: 2,
      key: key.toString('base64'),
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    })
    const sealed = await safeStorage.encryptStringAsync(envelope)
    if (epoch !== this.epoch || !sealed.length || sealed.length > maxBytes) throw new Error('cancelled')
    const tmp = this.file + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(tmp, sealed, { flag: 'wx', mode: 0o600, flush: true })
      // Confirm the new file is readable before replacing any legacy vault.
      const check = await safeStorage.decryptStringAsync(this.read(tmp))
      if (check.result !== envelope || epoch !== this.epoch || !this.read(tmp).equals(sealed))
        throw new Error('verification')
      if (previous ? !previous.equals(this.read()) : lstatSync(this.file, { throwIfNoEntry: false }))
        throw new Error('changed')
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
  private async open(id: number, op: 'create' | 'unlock' | 'migrate', master: unknown) {
    if (existsSync(this.file) === (op === 'create')) return fail('changed')
    if (this.owns(id) && this.unlocked) return op === 'unlock' ? this.status(id) : fail('changed')
    this.lock()
    this.owner = id
    const epoch = ++this.epoch
    let key: Buffer | undefined
    let reason = 'windows'
    try {
      if (process.platform !== 'win32' || !(await safeStorage.isAsyncEncryptionAvailable()))
        return fail('windows')
      if (epoch !== this.epoch) return fail('locked')
      let disk: Buffer, items: Entry[]
      if (op === 'create') {
        reason = 'write'
        key = randomBytes(32)
        items = []
        disk = await this.persist(key, items, epoch)
      } else {
        reason = 'format'
        disk = this.read()
        const { result } = await safeStorage.decryptStringAsync(disk)
        if (epoch !== this.epoch) return fail('locked')
        const record = JSON.parse(result)
        if (record.version !== 1 && record.version !== 2) return fail('format')
        const iv = decoded(record.iv, 12),
          tag = decoded(record.tag, 16)
        const data = decoded(record.data)
        if (record.version === 1) {
          const salt = decoded(record.salt, 16)
          // An ordinary open can only ask for migration. It never rewrites v1.
          if (op !== 'migrate') return { exists: true, legacy: true }
          if (typeof master !== 'string' || master.length > 512 || master.trim().length < 12)
            return fail('length')
          key = await deriveLegacy(master, salt)
          if (epoch !== this.epoch) return fail('locked')
        } else {
          if (op === 'migrate') return fail('changed')
          key = decoded(record.key, 32)
        }
        const cipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
        cipher.setAAD(this.binding(record.version))
        cipher.setAuthTag(tag)
        const clear = cipher.update(data)
        try {
          reason = record.version === 1 ? 'master' : 'format'
          cipher.final()
          reason = 'format'
          items = JSON.parse(clear.toString('utf8'))
          if (!validEntries(items)) return fail('format')
        } finally {
          clear.fill(0)
        }
        if (record.version === 1) {
          key.fill(0)
          key = randomBytes(32)
          reason = 'write'
          disk = await this.persist(key, items, epoch, disk)
        } else if (!disk.equals(this.read())) return fail('changed')
      }
      if (epoch !== this.epoch) return fail('locked')
      this.unlocked = { key, items, disk }
      key = undefined
      this.touch()
      return this.status(id)
    } catch {
      return fail(epoch !== this.epoch ? 'locked' : reason)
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
      if (op === 'create' || op === 'unlock' || op === 'migrate') return await this.open(id, op, master)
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
      const disk = await this.persist(current.key, next, this.epoch, current.disk)
      if (this.unlocked !== current) return fail('locked')
      current.items = next
      current.disk = disk
      return this.status(id)
    } catch {
      return fail(this.epoch !== start ? 'locked' : 'write')
    } finally {
      this.busy = false
    }
  }
}
