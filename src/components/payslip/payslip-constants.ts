import { isHolidayDate } from '../../utils/overtime-calc'

/** 지급항목명 → 근로기준법 시행령상 산출식 문구 (자동연동 항목 기본값) */
export const DEFAULT_CALC_FORMULAS: Record<string, string> = {
  '연장근로수당': '연장근로시간 수 x 시간당 통상임금 x 50%',
  '야간근로수당': '야간근로시간 수 x 시간당 통상임금 x 50%',
}

export function monthRange(period: string) {
  const [y, m] = period.split('-').map(Number)
  const lastDay = new Date(y, m, 0).getDate()
  return { start: `${period}-01`, end: `${period}-${String(lastDay).padStart(2, '0')}` }
}

/** 기간 내 소정근로일수 (평일이면서 공휴일이 아닌 날) */
export function countBusinessDays(startStr: string, endStr: string): number {
  const [sy, sm, sd] = startStr.split('-').map(Number)
  const [ey, em, ed] = endStr.split('-').map(Number)
  const cur = new Date(sy, sm - 1, sd)
  const end = new Date(ey, em - 1, ed)
  let count = 0
  while (cur <= end) {
    const dateStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`
    if (!isHolidayDate(dateStr)) count++
    cur.setDate(cur.getDate() + 1)
  }
  return count
}

/**
 * 이 기간(보통 한 달)에 들어가는 휴가 일수.
 * 달을 걸친 휴가는 날짜대로 나눠 세고, 나눈 값을 모두 더해도 신청한 일수를 넘지 않게 한다.
 */
export function leaveDaysWithin(leaves: { start_date: string; end_date: string; days: number }[], start: string, end: string): number {
  const dayBefore = new Date(`${start}T00:00:00Z`)
  dayBefore.setUTCDate(dayBefore.getUTCDate() - 1)
  const prevEnd = dayBefore.toISOString().slice(0, 10)
  return leaves.reduce((sum, l) => {
    const days = Number(l.days) || 0
    if (l.start_date >= start && l.end_date <= end) return sum + days
    const usedUntil = (last: string) => Math.min(countBusinessDays(l.start_date, last), days)
    return sum + usedUntil(l.end_date < end ? l.end_date : end) - usedUntil(prevEnd)
  }, 0)
}

export function formatHours(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}
