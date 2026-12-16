import type { Visit } from '../shared'

export function selectVisits(previous: ReadonlySet<number>, ids: number[], checked: boolean) {
  const next = new Set(previous)
  for (const id of ids) {
    if (checked) next.add(id)
    else next.delete(id)
  }
  return next
}

export function visitRange(list: Visit[], anchor: number | undefined, end: number) {
  const a = list.findIndex((v) => v.id === anchor)
  const b = list.findIndex((v) => v.id === end)
  if (b < 0) return []
  if (a < 0) return [end]
  return list.slice(Math.min(a, b), Math.max(a, b) + 1).map((v) => v.id)
}
