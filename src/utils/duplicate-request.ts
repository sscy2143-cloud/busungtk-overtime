// 같은 날짜로 또 신청하려 할 때 경고하기 위한 검사 (막지는 않고 알려만 준다)
import type { LeaveType } from '../types'

/** 반려·취소가 아닌, 아직 살아 있는 신청 (대기·1차 승인·승인) */
export const ACTIVE_STATUSES = ['pending', 'manager_approved', 'approved']
const isActive = (status: string) => ACTIVE_STATUSES.includes(status)

const HALF = ['half_am', 'half_pm']

export type LeaveLikeReq = { id: string; type: LeaveType; start_date: string; end_date: string; status: string }

/**
 * 새 휴가 신청과 날짜가 겹치는 기존 신청.
 * 오전반차와 오후반차는 같은 날이어도 겹치지 않는 것으로 본다.
 */
export function overlappingLeaves<T extends LeaveLikeReq>(
  existing: T[],
  next: { type: LeaveType; start_date: string; end_date: string },
): T[] {
  if (!next.start_date) return []
  const end = next.end_date || next.start_date
  return existing.filter((r) => {
    if (!isActive(r.status)) return false
    if (r.start_date > end || r.end_date < next.start_date) return false
    const bothHalf = HALF.includes(r.type) && HALF.includes(next.type)
    if (bothHalf && r.type !== next.type) return false
    return true
  })
}

export type OvertimeLikeReq = { id: string; date: string; planned_start: string; planned_end: string; status: string }

const toMin = (t: string) => {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + m
}

/** 시작~끝을 분 단위 구간으로 (끝이 시작보다 이르면 자정을 넘긴 것) */
function span(start: string, end: string): [number, number] {
  const s = toMin(start)
  let e = toMin(end)
  if (e <= s) e += 24 * 60
  return [s, e]
}

/**
 * 같은 근무일에 이미 낸 연장근무 신청. timeOverlap 은 시간이 겹치는지
 * (새 신청 시간을 아직 안 골랐으면 false).
 */
export function sameDayOvertime<T extends OvertimeLikeReq>(
  existing: T[],
  date: string,
  start?: string,
  end?: string,
): { req: T; timeOverlap: boolean }[] {
  if (!date) return []
  const mine = start && end ? span(start, end) : null
  return existing
    .filter((r) => isActive(r.status) && r.date === date)
    .map((r) => {
      if (!mine) return { req: r, timeOverlap: false }
      const [s, e] = span(r.planned_start, r.planned_end)
      return { req: r, timeOverlap: s < mine[1] && mine[0] < e }
    })
}
