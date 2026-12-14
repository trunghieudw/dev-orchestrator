import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ensureJiraDcTimestamp,
  formatJiraDcTimestamp,
  formatSecondsToDuration,
  parseDurationToSeconds,
  parseJiraStarted,
  parseTimestampInTimezoneOffset,
  roundUpToQuarterSeconds,
} from './jira-time'

describe('parseDurationToSeconds', () => {
  it('parses Jira durations and plain minutes', () => {
    assert.equal(parseDurationToSeconds('30m'), 1800)
    assert.equal(parseDurationToSeconds('1h 30m'), 5400)
    assert.equal(parseDurationToSeconds('2.5h'), 9000)
    assert.equal(parseDurationToSeconds('1d 2h'), 8 * 3600 + 2 * 3600)
    assert.equal(parseDurationToSeconds('45'), 45 * 60)
  })

  it('rejects invalid or non-positive input', () => {
    assert.throws(() => parseDurationToSeconds(''), /không hợp lệ/)
    assert.throws(() => parseDurationToSeconds('abc'), /không hợp lệ/)
    assert.throws(() => parseDurationToSeconds('1x'), /không hợp lệ/)
    assert.throws(() => parseDurationToSeconds('-5'), /không hợp lệ/)
    assert.throws(() => parseDurationToSeconds('0'), /lớn hơn 0/)
    assert.throws(() => parseDurationToSeconds('0m'), /lớn hơn 0/)
  })
})

describe('formatSecondsToDuration', () => {
  it('formats 5400 seconds as 1h 30m', () => {
    assert.equal(formatSecondsToDuration(5400), '1h 30m')
  })

  it('formats a working day plus hours', () => {
    assert.equal(formatSecondsToDuration(8 * 3600 + 2 * 3600), '1d 2h')
  })
})

describe('roundUpToQuarterSeconds', () => {
  it('rounds up to the next 15 minutes with a 15 minute minimum', () => {
    assert.equal(roundUpToQuarterSeconds(0), 15 * 60)
    assert.equal(roundUpToQuarterSeconds(1), 15 * 60)
    assert.equal(roundUpToQuarterSeconds(15 * 60), 15 * 60)
    assert.equal(roundUpToQuarterSeconds(15 * 60 + 1), 30 * 60)
  })
})

describe('formatJiraDcTimestamp', () => {
  it('uses a local offset without a colon and never Z', () => {
    const date = new Date(2026, 11, 2, 8, 30, 0, 0)
    const formatted = formatJiraDcTimestamp(date)
    assert.match(formatted, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{4}$/)
    assert.equal(formatted.includes('Z'), false)
    assert.doesNotMatch(formatted, /[+-]\d{2}:\d{2}/)
    const offset = formatted.slice(-5)
    assert.match(offset, /^[+-]\d{4}$/)
    assert.equal(offset.includes(':'), false)
    assert.equal((formatted.match(/:/g) ?? []).length, 2)
    assert.equal(formatted.slice(0, 23), '2026-12-02T08:30:00.000')

    const offsetMinutes = -date.getTimezoneOffset()
    const sign = offsetMinutes >= 0 ? '+' : '-'
    const abs = Math.abs(offsetMinutes)
    const expected = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}${String(abs % 60).padStart(2, '0')}`
    assert.equal(formatted.endsWith(expected), true)
  })
})

describe('parseTimestampInTimezoneOffset', () => {
  it('normalizes date-only, naive timestamps, +0700, and Z consistently to UTC epoch ms', () => {
    const startDateOnly = parseTimestampInTimezoneOffset('2026-12-08')
    const startNaive = parseTimestampInTimezoneOffset('2026-12-08T00:00:00')
    const startExplicit = parseTimestampInTimezoneOffset('2026-12-08T00:00:00.000+0700')
    const startUtc = parseTimestampInTimezoneOffset('2026-12-07T17:00:00.000Z')

    assert.ok(startDateOnly != null)
    assert.equal(startDateOnly, startNaive)
    assert.equal(startDateOnly, startExplicit)
    assert.equal(startDateOnly, startUtc)
    assert.equal(parseTimestampInTimezoneOffset('2026-02-30'), null)
    assert.equal(parseTimestampInTimezoneOffset(''), null)
  })

  it('respects non-default timezone offset and distinguishes +0800 vs +0700', () => {
    const plus7 = parseTimestampInTimezoneOffset('2026-12-08T08:00:00.000+0700', 7 * 60)
    const plus8 = parseTimestampInTimezoneOffset('2026-12-08T08:00:00.000+0800', 7 * 60)
    assert.ok(plus7 != null && plus8 != null)
    assert.equal(plus7 - plus8, 3600 * 1000)

    const customNaive = parseTimestampInTimezoneOffset('2026-12-08T08:00:00', 8 * 60)
    assert.equal(customNaive, plus8)
  })
})

describe('ensureJiraDcTimestamp (DO-026 round-trip)', () => {
  it('normalizes naive datetime-local and preserves exact instant & local offset on round-trip', () => {
    const fromNaive = ensureJiraDcTimestamp('2026-12-14T08:30')
    assert.match(fromNaive, /^2026-12-14T08:30:00\.000[+-]\d{4}$/)
    assert.equal(fromNaive.includes('Z'), false)

    // Round-trip through ensureJiraDcTimestamp again keeps exact formatted output and instant
    const roundTripped = ensureJiraDcTimestamp(fromNaive)
    assert.equal(roundTripped, fromNaive)
    assert.equal(parseJiraStarted(roundTripped)?.getTime(), parseJiraStarted(fromNaive)?.getTime())

    // Preserves instant when given explicit +0700 or fractional seconds
    const explicitDc = '2026-12-14T14:45:12.345+0700'
    const normalizedExplicit = ensureJiraDcTimestamp(explicitDc)
    assert.match(normalizedExplicit, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{4}$/)
    assert.equal(parseJiraStarted(normalizedExplicit)?.getTime(), parseJiraStarted(explicitDc)?.getTime())

    assert.throws(() => ensureJiraDcTimestamp('2026-02-30T09:00'), /started không hợp lệ/)
    assert.throws(() => ensureJiraDcTimestamp('invalid-date'), /started không hợp lệ/)
  })
})
