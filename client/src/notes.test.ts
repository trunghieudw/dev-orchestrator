import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { formatHoursMinutes } from './notes'

describe('formatHoursMinutes', () => {
  it('carries rounded 60 minutes into the next hour (3590s -> 1h 0m)', () => {
    assert.equal(formatHoursMinutes(3590), '1h 0m')
    assert.equal(formatHoursMinutes(7175), '2h 0m')
  })

  it('formats standard durations and guards negative values', () => {
    assert.equal(formatHoursMinutes(0), '0h 0m')
    assert.equal(formatHoursMinutes(-120), '0h 0m')
    assert.equal(formatHoursMinutes(1800), '0h 30m')
    assert.equal(formatHoursMinutes(3600), '1h 0m')
    assert.equal(formatHoursMinutes(5430), '1h 31m')
  })
})
