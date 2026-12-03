import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { getPreviousWorkDay } from './workday'

describe('getPreviousWorkDay', () => {
  it('lùi từ Thứ 2 về Thứ 6 và bỏ qua cuối tuần', () => {
    // 2026-11-30 is Monday; 2026-11-27 is Friday
    assert.equal(getPreviousWorkDay('2026-11-30', [1, 2, 3, 4, 5], []), '2026-11-27')
    // 2026-12-02 is Wednesday; 2026-12-01 is Tuesday
    assert.equal(getPreviousWorkDay('2026-12-02', [1, 2, 3, 4, 5], []), '2026-12-01')
  })

  it('nhảy qua các ngày nghỉ trong skipDates', () => {
    // If Friday 2026-11-27 and Thursday 2026-11-26 are skipped, Monday steps back to Wednesday 2026-11-25
    assert.equal(
      getPreviousWorkDay('2026-11-30', [1, 2, 3, 4, 5], ['2026-11-27', '2026-11-26']),
      '2026-11-25',
    )
  })

  it('tôn trọng cấu hình workDays bao gồm Thứ 7', () => {
    // 2026-11-28 is Saturday
    assert.equal(getPreviousWorkDay('2026-11-30', [1, 2, 3, 4, 5, 6], []), '2026-11-28')
  })

  it('từ chối ngày không hợp lệ', () => {
    assert.throws(() => getPreviousWorkDay('2026-02-30', [1, 2, 3, 4, 5], []), /không hợp lệ/)
  })
})
