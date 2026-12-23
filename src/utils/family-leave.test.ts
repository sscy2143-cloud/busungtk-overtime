import { describe, it, expect } from 'vitest'
import { FAMILY_LEAVE_RULES, familyLeaveOf, familyLeaveEnd } from './family-leave'

const daysOf = (label: string) => FAMILY_LEAVE_RULES.find((r) => r.label === label)?.days

describe('경조휴가 기준 (2026-12-22 확정)', () => {
  it('일수', () => {
    expect(daysOf('본인 결혼')).toBe(5)
    expect(daysOf('자녀 결혼')).toBe(1)
    expect(daysOf('배우자 사망')).toBe(5)
    expect(daysOf('자녀 사망')).toBe(5)
    expect(daysOf('본인·배우자의 부모 사망')).toBe(5)
    expect(daysOf('본인의 조부모·외조부모 사망')).toBe(3)
    expect(daysOf('배우자의 조부모·외조부모 사망')).toBe(1)
    expect(daysOf('본인의 백숙부모 사망')).toBe(1)
    expect(daysOf('본인·배우자의 형제자매 사망')).toBe(3)
  })

  it('형제자매 결혼·부모 칠순은 0일, 배우자 출산은 목록에 없음', () => {
    expect(daysOf('본인·배우자의 형제자매 결혼')).toBe(0)
    expect(daysOf('본인·배우자의 부모 칠순')).toBe(0)
    expect(FAMILY_LEAVE_RULES.some((r) => r.label.includes('출산'))).toBe(false)
  })

  it('사유와 메모를 나누는 " / " 가 이름에 들어 있지 않고, 이름이 겹치지 않음', () => {
    const labels = FAMILY_LEAVE_RULES.map((r) => r.label)
    expect(labels.some((l) => l.includes(' / '))).toBe(false)
    expect(new Set(labels).size).toBe(labels.length)
  })
})

describe('신청 사유에서 기준 찾기', () => {
  it('메모가 있어도, 없어도 찾음', () => {
    expect(familyLeaveOf('본인 결혼')?.days).toBe(5)
    expect(familyLeaveOf('예비군/민방위 훈련 / 3년차 동원')?.days).toBe(1)
  })
  it('예전 목록에만 있던 이름이나 빈 값은 없음', () => {
    expect(familyLeaveOf('배우자 출산')).toBeUndefined()
    expect(familyLeaveOf('본인/배우자의 부모·배우자 사망 / 메모')).toBeUndefined()
    expect(familyLeaveOf(null)).toBeUndefined()
  })
})

describe('종료일 계산 (주말·공휴일 제외)', () => {
  const H = { '2026-12-25': '성탄절' }

  it('월요일부터 5일이면 그 주 금요일', () => {
    expect(familyLeaveEnd('2026-12-07', 5, H)).toBe('2026-12-11')
  })
  it('중간에 주말과 공휴일이 끼면 그만큼 뒤로', () => {
    // 12/23(수) 24(목) [25 성탄절·26·27 주말] 28(월) 29(화) 30(수)
    expect(familyLeaveEnd('2026-12-23', 5, H)).toBe('2026-12-30')
  })
  it('토요일부터 쓰면 월요일부터 셈', () => {
    expect(familyLeaveEnd('2026-12-05', 3, H)).toBe('2026-12-09')
    expect(familyLeaveEnd('2026-12-05', 1, H)).toBe('2026-12-07')
  })
  it('연말연시: 12/31부터 5일이면 신정과 주말을 건너뛰어 1/7 (전산 공휴일 표 사용)', () => {
    expect(familyLeaveEnd('2026-12-31', 5)).toBe('2027-01-07')
  })
  it('하루짜리는 그날, 반나절은 시작일 그대로, 날짜가 없으면 빈 값', () => {
    expect(familyLeaveEnd('2026-12-07', 1, H)).toBe('2026-12-07')
    expect(familyLeaveEnd('2026-12-05', 0.5, H)).toBe('2026-12-05')
    expect(familyLeaveEnd('', 5, H)).toBe('')
  })
})
