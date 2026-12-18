import { describe, it, expect } from 'vitest'
import { overlappingLeaves, sameDayOvertime, type LeaveLikeReq } from './duplicate-request'

const lv = (id: string, p: Partial<LeaveLikeReq>): LeaveLikeReq => ({
  id, type: 'annual', start_date: '2026-12-21', end_date: '2026-12-21', status: 'approved', ...p,
})
const ids = (rs: { id: string }[]) => rs.map((r) => r.id)

describe('휴가: 같은 날짜 신청', () => {
  const existing = [
    lv('연차', {}),
    lv('반려', { status: 'rejected' }),
    lv('취소', { status: 'cancelled' }),
    lv('오전', { type: 'half_am', start_date: '2026-12-24', end_date: '2026-12-24', status: 'pending' }),
    lv('연휴', { start_date: '2026-12-29', end_date: '2026-12-31', status: 'manager_approved' }),
  ]

  it('같은 날 연차 → 경고, 반려·취소된 건은 무시', () => {
    expect(ids(overlappingLeaves(existing, { type: 'annual', start_date: '2026-12-21', end_date: '' }))).toEqual(['연차'])
  })
  it('기간이 걸쳐도 경고', () => {
    expect(ids(overlappingLeaves(existing, { type: 'annual', start_date: '2026-12-28', end_date: '2026-12-29' }))).toEqual(['연휴'])
  })
  it('오전반차 + 오후반차는 같은 날이어도 괜찮음, 같은 반차면 경고', () => {
    expect(overlappingLeaves(existing, { type: 'half_pm', start_date: '2026-12-24', end_date: '2026-12-24' })).toHaveLength(0)
    expect(ids(overlappingLeaves(existing, { type: 'half_am', start_date: '2026-12-24', end_date: '2026-12-24' }))).toEqual(['오전'])
  })
  it('반차 위에 연차를 내면 경고', () => {
    expect(ids(overlappingLeaves(existing, { type: 'annual', start_date: '2026-12-24', end_date: '2026-12-24' }))).toEqual(['오전'])
  })
  it('날짜를 아직 안 골랐거나 겹치지 않으면 없음', () => {
    expect(overlappingLeaves(existing, { type: 'annual', start_date: '', end_date: '' })).toHaveLength(0)
    expect(overlappingLeaves(existing, { type: 'annual', start_date: '2026-12-22', end_date: '2026-12-23' })).toHaveLength(0)
  })
})

describe('연장근무: 같은 근무일 신청', () => {
  const ot = (id: string, date: string, s: string, e: string, status = 'approved') => ({ id, date, planned_start: s, planned_end: e, status })
  const existing = [
    ot('저녁', '2026-12-15', '18:00', '21:00'),
    ot('밤샘', '2026-12-11', '22:00', '02:00'),
    ot('반려', '2026-12-15', '22:00', '23:00', 'rejected'),
  ]

  it('같은 날짜면 알려주고, 시간이 겹치는지도 표시', () => {
    expect(sameDayOvertime(existing, '2026-12-15', '20:00', '22:00').map((x) => [x.req.id, x.timeOverlap])).toEqual([['저녁', true]])
    expect(sameDayOvertime(existing, '2026-12-15', '21:00', '23:00').map((x) => [x.req.id, x.timeOverlap])).toEqual([['저녁', false]])
  })
  it('자정을 넘기는 근무도 겹침 계산', () => {
    expect(sameDayOvertime(existing, '2026-12-11', '23:30', '01:00')[0].timeOverlap).toBe(true)
    expect(sameDayOvertime(existing, '2026-12-11', '18:00', '21:00')[0].timeOverlap).toBe(false)
  })
  it('시간을 아직 안 골랐으면 날짜만 보고 알려줌, 반려 건은 무시', () => {
    expect(sameDayOvertime(existing, '2026-12-15').map((x) => [x.req.id, x.timeOverlap])).toEqual([['저녁', false]])
    expect(sameDayOvertime(existing, '2026-12-16')).toHaveLength(0)
  })
})
