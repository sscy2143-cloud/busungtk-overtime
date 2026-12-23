// 기타 휴가(경조사·건강검진·예비군) 기준 (2026-12-22 사용자 확정)
// - 일수는 주말·공휴일을 뺀 근무일로 센다.
// - 0일은 '휴가 없음'을 알려 주려고 목록에 보여만 주고, 고를 수는 없다.
// - 연차·대체휴가 어디서도 빠지지 않는다 (leave-substitute.ts).
import { LEAVE_HOLIDAYS } from './holidays'

export type FamilyLeaveRule = { group: string; label: string; days: number }

export const FAMILY_LEAVE_RULES: FamilyLeaveRule[] = [
  { group: '결혼', label: '본인 결혼', days: 5 },
  { group: '결혼', label: '자녀 결혼', days: 1 },
  { group: '결혼', label: '본인·배우자의 형제자매 결혼', days: 0 },
  { group: '칠순', label: '본인·배우자의 부모 칠순', days: 0 },
  { group: '사망', label: '배우자 사망', days: 5 },
  { group: '사망', label: '자녀 사망', days: 5 },
  { group: '사망', label: '본인·배우자의 부모 사망', days: 5 },
  { group: '사망', label: '본인의 조부모·외조부모 사망', days: 3 },
  { group: '사망', label: '배우자의 조부모·외조부모 사망', days: 1 },
  { group: '사망', label: '본인의 백숙부모 사망', days: 1 },
  { group: '사망', label: '본인·배우자의 형제자매 사망', days: 3 },
  { group: '그 외', label: '건강검진', days: 0.5 },
  { group: '그 외', label: '예비군/민방위 훈련', days: 1 },
]

export const FAMILY_LEAVE_GROUPS = [...new Set(FAMILY_LEAVE_RULES.map((r) => r.group))]

/** 신청 사유('본인 결혼 / 메모')에서 기준을 찾는다. 예전 목록에만 있던 이름이면 undefined */
export function familyLeaveOf(reason: string | null | undefined): FamilyLeaveRule | undefined {
  const label = (reason ?? '').split(' / ')[0].trim()
  return FAMILY_LEAVE_RULES.find((r) => r.label === label)
}

/** 시작일부터 근무일(주말·공휴일 제외)을 days 만큼 센 마지막 날. 하루가 안 되는 휴가는 시작일 그대로 */
export function familyLeaveEnd(start: string, days: number, holidays: Record<string, string> = LEAVE_HOLIDAYS): string {
  if (!start || days < 1) return start
  const cur = new Date(`${start}T00:00:00Z`)
  let left = Math.ceil(days)
  for (;;) {
    const date = cur.toISOString().slice(0, 10)
    const day = cur.getUTCDay()
    if (day !== 0 && day !== 6 && !holidays[date]) left--
    if (left === 0) return date
    cur.setUTCDate(cur.getUTCDate() + 1)
  }
}
