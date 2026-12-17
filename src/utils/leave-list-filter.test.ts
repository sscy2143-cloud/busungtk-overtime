import { describe, it, expect } from 'vitest'
import { applyFilter, sortRows, matchStatus, activeCount, DEFAULT_FILTER, type LeaveListFilter } from './leave-list-filter'
import { periodRange } from './list-period'

const TODAY = new Date(2026, 11, 17) // 2026-12-17
const row = (id: string, p: Partial<Parameters<typeof applyFilter>[0][number]> = {}) => ({
  id, type: 'annual' as const, status: 'approved', start_date: '2026-12-01', end_date: '2026-12-01',
  created_at: '2026-11-20T09:00:00Z', days: 1, reason: '', use_substitute: false, substitute_days: 0, ...p,
})
const f = (p: Partial<LeaveListFilter>): LeaveListFilter => ({ ...DEFAULT_FILTER, ...p })
const ids = (rs: { id: string }[]) => rs.map((r) => r.id)

describe('기간', () => {
  it('프리셋 범위', () => {
    expect(periodRange(f({ period: 'month', month: '2026-12' }), TODAY)).toEqual(['2026-12-01', '2026-12-31'])
    expect(periodRange(f({ period: 'month', month: '2026-02' }), TODAY)).toEqual(['2026-02-01', '2026-02-28'])
    expect(periodRange(f({ period: 'last3Months' }), TODAY)).toEqual(['2026-10-01', '2026-12-31'])
    expect(periodRange(f({ period: 'lastYear' }), TODAY)).toEqual(['2025-01-01', '2025-12-31'])
    expect(periodRange(f({ period: 'all' }), TODAY)).toEqual(['', ''])
  })

  it('휴가 기준: 기간에 걸쳐 있으면 포함', () => {
    const rs = [row('걸침', { start_date: '2026-10-30', end_date: '2026-11-02' }), row('밖', { start_date: '2026-10-01', end_date: '2026-10-02' })]
    expect(ids(applyFilter(rs, f({ period: 'month', month: '2026-11' }), TODAY))).toEqual(['걸침'])
  })

  it('신청일 기준', () => {
    const rs = [row('a', { start_date: '2027-01-05', end_date: '2027-01-05', created_at: '2026-12-10T00:00:00Z' })]
    expect(applyFilter(rs, f({ period: 'month', month: '2026-12' }), TODAY)).toHaveLength(0)
    expect(applyFilter(rs, f({ period: 'month', month: '2026-12', basis: 'request' }), TODAY)).toHaveLength(1)
  })

  it('직접 지정: 한쪽만 비워도 동작', () => {
    const rs = [row('a', { start_date: '2026-03-01', end_date: '2026-03-01' }), row('b', { start_date: '2026-09-01', end_date: '2026-09-01' })]
    expect(ids(applyFilter(rs, f({ period: 'custom', from: '2026-06-01', to: '' }), TODAY))).toEqual(['b'])
  })
})

describe('종류·차감·검색', () => {
  const rs = [
    row('연차', { type: 'annual' }),
    row('오전', { type: 'half_am', days: 0.5 }),
    row('기타', { type: 'special' }),
    row('대체승인', { use_substitute: true, substitute_days: 0.5, days: 2, reason: '가족 여행' }),
    row('대체대기', { status: 'pending', use_substitute: true }),
  ]
  it('종류 여러 개', () => {
    expect(ids(applyFilter(rs, f({ types: ['half_am', 'special'] }), TODAY))).toEqual(['오전', '기타'])
  })
  it('대체휴가 사용 / 연차만 (기타는 연차만에서 빠짐)', () => {
    expect(ids(applyFilter(rs, f({ deduct: 'substitute' }), TODAY))).toEqual(['대체승인', '대체대기'])
    expect(ids(applyFilter(rs, f({ deduct: 'annualOnly' }), TODAY))).toEqual(['연차', '오전'])
  })
  it('사유 검색', () => {
    expect(ids(applyFilter(rs, f({ keyword: ' 여행 ' }), TODAY))).toEqual(['대체승인'])
  })
})

describe('상태·정렬·조건 수', () => {
  it('대기에는 1차 승인도 포함', () => {
    expect(matchStatus({ status: 'manager_approved' }, 'pending')).toBe(true)
    expect(matchStatus({ status: 'approved' }, 'pending')).toBe(false)
  })
  it('정렬', () => {
    const rs = [row('a', { start_date: '2026-01-01', days: 2, created_at: '2026-12-01T00:00:00Z' }), row('b', { start_date: '2026-05-01', days: 0.5, created_at: '2026-01-01T00:00:00Z' })]
    expect(ids(sortRows(rs, 'leaveDesc'))).toEqual(['b', 'a'])
    expect(ids(sortRows(rs, 'requestDesc'))).toEqual(['a', 'b'])
    expect(ids(sortRows(rs, 'daysDesc'))).toEqual(['a', 'b'])
  })
  it('기본값이면 0, 바꾼 조건만 셈', () => {
    expect(activeCount(DEFAULT_FILTER)).toBe(0)
    expect(activeCount(f({ types: ['annual'], keyword: 'x', sort: 'daysDesc' }))).toBe(2)
  })
})
