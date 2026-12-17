// 목록 화면(연차현황·연장근무 현황)이 함께 쓰는 "조회 기간" 계산

export type PeriodPreset =
  | 'month'        // 월별 (‹ 2026년 12월 › 로 넘겨 봄)
  | 'last3Months'
  | 'thisYear'
  | 'lastYear'
  | 'all'
  | 'custom'

/** 두 화면이 같은 순서로 보여주는 기간 선택지 */
export const PERIOD_OPTIONS: PeriodPreset[] = ['month', 'last3Months', 'thisYear', 'lastYear', 'all', 'custom']

export const PERIOD_LABEL: Record<PeriodPreset, string> = {
  month: '월별',
  last3Months: '최근 3개월',
  thisYear: '올해',
  lastYear: '작년',
  all: '전체 기간',
  custom: '직접 지정',
}

export interface PeriodFilter {
  period: PeriodPreset
  month?: string // period 가 'month' 일 때 YYYY-MM
  from: string   // period 가 'custom' 일 때 YYYY-MM-DD (빈 값이면 제한 없음)
  to: string
}

const pad = (n: number) => String(n).padStart(2, '0')
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const ym = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`

/** YYYY-MM 을 delta 개월 옮긴다 */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  return ym(new Date(y, m - 1 + delta, 1))
}

/** YYYY-MM → "2026년 12월" */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return `${y}년 ${m}월`
}

/** 기간 → [시작, 끝] (YYYY-MM-DD, 양 끝 포함). 빈 문자열은 제한 없음 */
export function periodRange(f: PeriodFilter, today = new Date()): [string, string] {
  const y = today.getFullYear()
  const m = today.getMonth()
  switch (f.period) {
    case 'month': {
      const [yy, mm] = (f.month || ym(today)).split('-').map(Number)
      return [ymd(new Date(yy, mm - 1, 1)), ymd(new Date(yy, mm, 0))]
    }
    case 'last3Months': return [ymd(new Date(y, m - 2, 1)), ymd(new Date(y, m + 1, 0))]
    case 'thisYear': return [`${y}-01-01`, `${y}-12-31`]
    case 'lastYear': return [`${y - 1}-01-01`, `${y - 1}-12-31`]
    case 'custom': return [f.from, f.to]
    default: return ['', '']
  }
}

/** 날짜 하나(YYYY-MM-DD)가 범위 안인가 */
export function inRange(date: string, [from, to]: [string, string]): boolean {
  if (from && date < from) return false
  if (to && date > to) return false
  return true
}

/** 요약 줄에 쓰는 범위 글자 */
export function rangeText([from, to]: [string, string]): string {
  return from || to ? `${from || '처음'} ~ ${to || '끝'}` : '전체 기간'
}
