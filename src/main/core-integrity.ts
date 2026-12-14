import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

// The Rust library is outside the ASAR. The expected digest is compiled into main.cjs inside it.
export function verifiedCore(dir: string, expected?: string): string {
  const packaged = basename(dirname(dir)) === 'app.asar'
  const file = packaged
    ? join(dir, '..', '..', 'app.asar.unpacked', 'dist', 'vela.node')
    : join(dir, '..', 'dist', 'vela.node')
  // Only standalone test bundles omit the build-time constant.
  if (!packaged && expected === undefined) return file
  try {
    const stat = lstatSync(file)
    if (
      stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.size > 0 &&
      stat.size <= 64 * 1024 * 1024 &&
      createHash('sha256').update(readFileSync(file)).digest('hex') === expected
    )
      return file
  } catch {
    // A missing or inaccessible module is treated as unverified.
  }
  throw new Error(
    'Vela не может подтвердить целостность модуля Rust. Запуск остановлен. Проверьте источник сборки и отчёт антивируса.',
  )
}
