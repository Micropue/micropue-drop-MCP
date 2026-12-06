import { inputError } from './errors.js'

export interface ResolveExpiresAtOptions {
  /** Absolute ISO-8601 date-time; null means clear the expiration. */
  expiresAt?: string | null
  /** Relative expiration as whole days from now. */
  expiresInDays?: number
  /** Clock override for tests. */
  now?: Date
}

const MAX_RELATIVE_DAYS = 3650

/**
 * Resolves expiry tool inputs into a normalized ISO-8601 UTC string:
 * - `expiresAt` with a date-time value → validated and normalized to UTC
 * - `expiresAt` explicitly null → null (clear the expiration)
 * - `expiresInDays` → now plus N days
 * - neither provided → undefined (leave unchanged / query only)
 */
export function resolveExpiresAt(
  options: ResolveExpiresAtOptions
): string | null | undefined {
  const provided =
    Number(options.expiresAt !== undefined) +
    Number(options.expiresInDays !== undefined)
  if (provided > 1) throw inputError('expiresAt 和 expiresInDays 只能提供一个。')

  if (options.expiresAt === null) return null

  const now = options.now ?? new Date()

  if (options.expiresAt !== undefined) {
    const raw = options.expiresAt.trim()
    if (!raw) throw inputError('expiresAt 不能为空。')
    const parsed = Date.parse(raw)
    if (Number.isNaN(parsed)) {
      throw inputError(
        'expiresAt 不是有效的日期时间。',
        '请使用 ISO-8601 格式，例如 2027-01-31T23:59:59.000Z。'
      )
    }
    const value = new Date(parsed)
    if (value.getTime() <= now.getTime()) {
      throw inputError('有效期必须晚于当前时间，否则项目会被立即删除。')
    }
    return value.toISOString()
  }

  if (options.expiresInDays !== undefined) {
    if (!Number.isInteger(options.expiresInDays) || options.expiresInDays < 1) {
      throw inputError('expiresInDays 必须是大于 0 的整数。')
    }
    if (options.expiresInDays > MAX_RELATIVE_DAYS) {
      throw inputError(`expiresInDays 不能超过 ${MAX_RELATIVE_DAYS} 天。`)
    }
    return new Date(now.getTime() + options.expiresInDays * 86_400_000).toISOString()
  }

  return undefined
}
