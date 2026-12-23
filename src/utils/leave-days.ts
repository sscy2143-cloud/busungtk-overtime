// 휴가 일수 세기 (주말·공휴일 제외). 휴가 신청 화면과 신청 수정 창이 함께 쓴다.
import { LEAVE_HOLIDAYS } from './holidays'

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토']

export interface DayDetail {
  date: string
  dayName: string
  excluded: boolean
  reason?: string // '주말' | 공휴일 이름
}

export function getDateDetails(start: string, end: string): { count: number; details: DayDetail[] } {
  if (!start || !end) return { count: 0, details: [] }
  const s = new Date(start)
  const e = new Date(end)
  if (s > e) return { count: 0, details: [] }
  let count = 0
  const details: DayDetail[] = []
  const cur = new Date(s)
  while (cur <= e) {
    const day = cur.getDay()
    const dateStr = cur.toISOString().slice(0, 10)
    const isWeekend = day === 0 || day === 6
    const holidayName = LEAVE_HOLIDAYS[dateStr]
    const excluded = isWeekend || !!holidayName
    if (!excluded) count++
    details.push({
      date: dateStr.slice(5), // MM-DD
      dayName: DAY_NAMES[day],
      excluded,
      reason: isWeekend ? '주말' : holidayName,
    })
    cur.setDate(cur.getDate() + 1)
  }
  return { count, details }
}

/** 신청 수정 창에서 저장하는 일수. 근무일이 하나도 없어도 최소 1일로 센다(기존 규칙 그대로) */
export function calcBusinessDays(start: string, end: string): number {
  const { count, details } = getDateDetails(start, end)
  return details.length > 0 ? Math.max(count, 1) : 0
}
