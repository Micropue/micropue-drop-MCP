import { describe, expect, it } from 'vitest'
import { resolveExpiresAt } from '../src/expiry.js'

const NOW = new Date('2026-12-06T12:00:00.000Z')

describe('resolveExpiresAt', () => {
  it('normalizes a valid ISO date-time to UTC', () => {
    expect(resolveExpiresAt({
      expiresAt: '2027-01-31T23:59:59+08:00',
      now: NOW
    })).toBe('2027-01-31T15:59:59.000Z')
  })

  it('accepts an explicit null as clear', () => {
    expect(resolveExpiresAt({ expiresAt: null, now: NOW })).toBeNull()
  })

  it('computes a relative expiry from whole days', () => {
    expect(resolveExpiresAt({ expiresInDays: 30, now: NOW }))
      .toBe('2027-01-05T12:00:00.000Z')
  })

  it('returns undefined when nothing is provided', () => {
    expect(resolveExpiresAt({})).toBeUndefined()
  })

  it('rejects expiresAt and expiresInDays together', () => {
    expect(() => resolveExpiresAt({
      expiresAt: '2027-01-01T00:00:00.000Z',
      expiresInDays: 3,
      now: NOW
    })).toThrow(/只能提供一个/)
  })

  it('rejects null combined with expiresInDays', () => {
    expect(() => resolveExpiresAt({
      expiresAt: null,
      expiresInDays: 3,
      now: NOW
    })).toThrow(/只能提供一个/)
  })

  it('rejects dates in the past', () => {
    expect(() => resolveExpiresAt({
      expiresAt: '2026-01-01T00:00:00.000Z',
      now: NOW
    })).toThrow(/晚于当前时间/)
  })

  it('rejects invalid date strings', () => {
    expect(() => resolveExpiresAt({
      expiresAt: 'not-a-date',
      now: NOW
    })).toThrow(/不是有效的日期时间/)
  })

  it('rejects empty date strings', () => {
    expect(() => resolveExpiresAt({ expiresAt: '   ', now: NOW }))
      .toThrow(/不能为空/)
  })

  it('rejects invalid day counts', () => {
    expect(() => resolveExpiresAt({ expiresInDays: 0, now: NOW }))
      .toThrow(/大于 0/)
    expect(() => resolveExpiresAt({ expiresInDays: 1.5, now: NOW }))
      .toThrow(/大于 0/)
    expect(() => resolveExpiresAt({ expiresInDays: 3651, now: NOW }))
      .toThrow(/不能超过/)
  })
})
