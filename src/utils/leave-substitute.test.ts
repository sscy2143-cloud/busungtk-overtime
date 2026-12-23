import { describe, it, expect } from 'vitest'
import { splitBySubstitute, deductedParts, substituteLabel, pendingDeduction } from './leave-substitute'

describe('대체휴가 우선 차감', () => {
  it('대체휴가 잔여로 먼저 채우고 나머지는 연차', () => {
    expect(splitBySubstitute(2, 1)).toEqual({ substitute: 1, annual: 1 })
    expect(splitBySubstitute(0.5, 2.5)).toEqual({ substitute: 0.5, annual: 0 })
    expect(splitBySubstitute(1, -3.5)).toEqual({ substitute: 0, annual: 1 }) // 잔여가 마이너스여도 연차로
  })

  it('승인된 기록: 나눈 값이 있으면 그대로, 칸 생기기 전 기록은 전부 대체휴가', () => {
    expect(deductedParts({ days: 2, use_substitute: true, substitute_days: 0.5 })).toEqual({ substitute: 0.5, annual: 1.5 })
    expect(deductedParts({ days: 1, use_substitute: true, substitute_days: 0 })).toEqual({ substitute: 1, annual: 0 })
    expect(deductedParts({ days: 1, use_substitute: false })).toEqual({ substitute: 0, annual: 1 })
  })

  it('기타 휴가는 승인돼도 어디서도 안 빠짐 → 취소·삭제 때 되돌릴 것도 없음', () => {
    expect(deductedParts({ days: 5, use_substitute: false, type: 'special' })).toEqual({ substitute: 0, annual: 0 })
    expect(deductedParts({ days: 5, use_substitute: true, type: 'special' })).toEqual({ substitute: 0, annual: 0 })
    expect(substituteLabel({ days: 5, use_substitute: true, status: 'pending', type: 'special' })).toBeNull()
  })

  it('표시 문구', () => {
    expect(substituteLabel({ days: 1, use_substitute: true, status: 'pending' })).toBe('대체휴가 우선')
    expect(substituteLabel({ days: 2, use_substitute: true, substitute_days: 0.5, status: 'approved' })).toBe('대체휴가 0.5일 + 연차 1.5일')
    expect(substituteLabel({ days: 1, use_substitute: false, status: 'approved' })).toBeNull()
  })
})

describe('승인 대기분 미리 계산', () => {
  const p = (days: number, use_substitute: boolean, created_at: string, type = 'annual') => ({ days, use_substitute, created_at, type })

  it('먼저 신청한 것부터 대체휴가를 쓰고, 모자라면 연차', () => {
    // 대체휴가 1.5일 남음: 1일(대체) → 1일(대체 0.5 + 연차 0.5) → 반차(표시 없음, 연차 0.5)
    const r = pendingDeduction([
      p(1, true, '2026-12-10'),
      p(0.5, false, '2026-12-12'),
      p(1, true, '2026-12-11'),
    ], 1.5)
    expect(r).toEqual({ substitute: 1.5, annual: 1 })
  })

  it('기타 휴가는 연차도 대체휴가도 안 빠짐, 잔여가 마이너스면 전부 연차', () => {
    expect(pendingDeduction([p(5, true, '2026-12-01', 'special')], 3)).toEqual({ substitute: 0, annual: 0 })
    expect(pendingDeduction([p(5, false, '2026-12-01', 'special'), p(1, false, '2026-12-02')], 0)).toEqual({ substitute: 0, annual: 1 })
    expect(pendingDeduction([p(2, true, '2026-12-01')], -3.5)).toEqual({ substitute: 0, annual: 2 })
  })

  it('대기 건이 없으면 0', () => {
    expect(pendingDeduction([], 2)).toEqual({ substitute: 0, annual: 0 })
  })
})
