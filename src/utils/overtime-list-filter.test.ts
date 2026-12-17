import { describe, it, expect } from 'vitest'
import {
  applyOtFilter, sortOtRows, matchOtStatus, otActiveCount, categoriesIn, calcHours,
  DEFAULT_OT_FILTER, type OvertimeListFilter,
} from './overtime-list-filter'
import { shiftMonth, monthLabel } from './list-period'

const TODAY = new Date(2026, 11, 17) // 2026-12-17
const row = (id: string, p: Record<string, unknown> = {}) => ({
  id, type: 'extended' as const, status: 'approved', date: '2026-12-05', created_at: '2026-12-04T09:00:00Z',
  planned_start: '18:00', planned_end: '20:00', reason: '', site_name: '', work_details: '', work_category: '점검/유지보수',
  adjusted_by: null as string | null, ...p,
})
const f = (p: Partial<OvertimeListFilter>): OvertimeListFilter => ({ ...DEFAULT_OT_FILTER, month: '2026-12', ...p })
const ids = (rs: { id: string }[]) => rs.map((r) => r.id)
const NONE = new Set<string>()

describe('월 이동·시간 계산', () => {
  it('월 넘김', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
    expect(monthLabel('2026-03')).toBe('2026년 3월')
  })
  it('자정을 넘기는 근무', () => {
    expect(calcHours('22:00', '02:30')).toBe(4.5)
    expect(calcHours('18:00', '20:00')).toBe(2)
  })
})

describe('기간', () => {
  const rs = [row('12월'), row('11월', { date: '2026-11-30', created_at: '2026-12-01T00:00:00Z' })]
  it('월별: 근무일 기준', () => {
    expect(ids(applyOtFilter(rs, f({}), NONE, TODAY))).toEqual(['12월'])
    expect(ids(applyOtFilter(rs, f({ month: '2026-11' }), NONE, TODAY))).toEqual(['11월'])
  })
  it('신청일 기준으로 바꾸면 11월 근무도 12월 신청이면 나옴', () => {
    expect(ids(applyOtFilter(rs, f({ basis: 'request' }), NONE, TODAY))).toEqual(['12월', '11월'])
  })
  it('전체 기간', () => {
    expect(applyOtFilter(rs, f({ period: 'all' }), NONE, TODAY)).toHaveLength(2)
  })
})

describe('유형·야간근로 유형·보상·변경·검색', () => {
  const rs = [
    row('연장'),
    row('휴일', { type: 'holiday', work_category: '긴급출동', site_name: '강남 매장' }),
    row('야간', { type: 'night', work_category: null, reason: '냉동고 수리', adjusted_by: 'boss' }),
  ]
  it('유형 여러 개', () => {
    expect(ids(applyOtFilter(rs, f({ types: ['holiday', 'night'] }), NONE, TODAY))).toEqual(['휴일', '야간'])
  })
  it('야간근로 유형', () => {
    expect(ids(applyOtFilter(rs, f({ categories: ['긴급출동'] }), NONE, TODAY))).toEqual(['휴일'])
  })
  it('수당 / 대체휴무', () => {
    const sub = new Set(['휴일'])
    expect(ids(applyOtFilter(rs, f({ comp: 'substitute' }), sub, TODAY))).toEqual(['휴일'])
    expect(ids(applyOtFilter(rs, f({ comp: 'pay' }), sub, TODAY))).toEqual(['연장', '야간'])
  })
  it('시간 변경된 건만', () => {
    expect(ids(applyOtFilter(rs, f({ adjustedOnly: true }), NONE, TODAY))).toEqual(['야간'])
  })
  it('현장명·사유를 함께 검색', () => {
    expect(ids(applyOtFilter(rs, f({ keyword: '강남' }), NONE, TODAY))).toEqual(['휴일'])
    expect(ids(applyOtFilter(rs, f({ keyword: '수리' }), NONE, TODAY))).toEqual(['야간'])
  })
  it('화면에 보일 야간근로 유형은 정해진 순서, 빈 값 제외', () => {
    expect(categoriesIn([...rs, row('x', { work_category: '옛유형' })])).toEqual(['점검/유지보수', '긴급출동', '옛유형'])
  })
})

describe('상태·정렬·조건 수', () => {
  it('대기에는 1차 승인도 포함', () => {
    expect(matchOtStatus({ status: 'manager_approved' }, 'pending')).toBe(true)
    expect(matchOtStatus({ status: 'cancelled' }, 'cancelled')).toBe(true)
  })
  it('정렬', () => {
    const rs = [
      row('a', { date: '2026-12-01', planned_end: '23:00', created_at: '2026-12-10T00:00:00Z' }),
      row('b', { date: '2026-12-09', planned_end: '19:00', created_at: '2026-12-01T00:00:00Z' }),
    ]
    expect(ids(sortOtRows(rs, 'workDesc'))).toEqual(['b', 'a'])
    expect(ids(sortOtRows(rs, 'requestDesc'))).toEqual(['a', 'b'])
    expect(ids(sortOtRows(rs, 'hoursDesc'))).toEqual(['a', 'b'])
  })
  it('이번 달 기본값이면 0, 다른 달로 넘기면 1', () => {
    expect(otActiveCount(f({}), TODAY)).toBe(0)
    expect(otActiveCount(f({ month: '2026-11' }), TODAY)).toBe(1)
    expect(otActiveCount(f({ types: ['night'], adjustedOnly: true, sort: 'hoursDesc' }), TODAY)).toBe(2)
  })
})
