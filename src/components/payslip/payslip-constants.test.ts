import { describe, it, expect } from 'vitest'
import { leaveDaysWithin, monthRange } from './payslip-constants'

const inMonth = (period: string, start_date: string, end_date: string, days: number) => {
  const { start, end } = monthRange(period)
  return leaveDaysWithin([{ start_date, end_date, days }], start, end)
}

describe('명세서에 들어갈 휴가 일수', () => {
  it('그 달 안에서 끝난 휴가는 신청한 일수 그대로 (반차, 하루로만 기록된 예전 경조휴가 포함)', () => {
    expect(inMonth('2026-11', '2026-11-10', '2026-11-12', 3)).toBe(3)
    expect(inMonth('2026-11', '2026-11-10', '2026-11-10', 0.5)).toBe(0.5)
    expect(inMonth('2026-11', '2026-11-10', '2026-11-10', 5)).toBe(5)
  })

  it('달을 걸친 휴가는 날짜대로 나눔: 11/27(금)·30(월) 2일, 12/1~3 3일', () => {
    expect(inMonth('2026-11', '2026-11-27', '2026-12-03', 5)).toBe(2)
    expect(inMonth('2026-12', '2026-11-27', '2026-12-03', 5)).toBe(3)
  })

  it('석 달에 걸쳐도 나눈 값의 합은 신청한 일수', () => {
    const parts = ['2026-10', '2026-11', '2026-12'].map((p) => inMonth(p, '2026-10-28', '2026-12-02', 26))
    expect(parts).toEqual([3, 21, 2])
  })

  it('공휴일 표가 서로 달라도 나눈 값의 합이 신청한 일수를 넘지 않음 (근로자의 날)', () => {
    expect(inMonth('2026-04', '2026-04-30', '2026-05-04', 2)).toBe(1)
    expect(inMonth('2026-05', '2026-04-30', '2026-05-04', 2)).toBe(1)
  })

  it('여러 건은 더함', () => {
    const { start, end } = monthRange('2026-12')
    expect(leaveDaysWithin([
      { start_date: '2026-11-27', end_date: '2026-12-03', days: 5 },
      { start_date: '2026-12-10', end_date: '2026-12-10', days: 0.5 },
    ], start, end)).toBe(3.5)
  })
})
