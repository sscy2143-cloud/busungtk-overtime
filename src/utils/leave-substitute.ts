// 대체휴가 우선 차감 규칙 (2026-12-17)
// - 연차·반차 신청은 대체휴가 잔여가 있으면 대체휴가에서 먼저 빼고, 모자란 만큼만 연차에서 뺀다.
// - 승인 시점에 나눈 결과를 leave_requests.substitute_days 에 기록한다.

type LeaveLike = { days: number; use_substitute: boolean; substitute_days?: number | null }

/** 신청 일수를 대체휴가 잔여로 먼저 채우고, 나머지를 연차로 나눈다. */
export function splitBySubstitute(days: number, substituteLeft: number) {
  const sub = Math.max(0, Math.min(Number(days), Number(substituteLeft)))
  return { substitute: sub, annual: Number(days) - sub }
}

/**
 * 화면 표시용 문구. 승인 전에는 아직 나누지 않았으므로 '대체휴가 우선'.
 * 승인 후에는 실제로 나뉜 대로 '대체휴가 1일 + 연차 1일' 또는 '대체휴가 차감'.
 */
export function substituteLabel(req: LeaveLike & { status: string }): string | null {
  if (!req.use_substitute) return null
  if (req.status !== 'approved' && req.status !== 'cancelled') return '대체휴가 우선'
  const p = deductedParts(req)
  if (p.substitute > 0 && p.annual > 0) return `대체휴가 ${p.substitute}일 + 연차 ${p.annual}일`
  return '대체휴가 차감'
}

/**
 * 이미 승인된 신청이 대체휴가/연차에서 각각 몇 일 빠졌는지.
 * substitute_days 칸이 생기기 전 기록(값 0 + use_substitute)은 예전 방식대로 전부 대체휴가로 본다.
 */
export function deductedParts(req: LeaveLike) {
  const days = Number(req.days)
  const recorded = Number(req.substitute_days ?? 0)
  const sub = recorded > 0 ? Math.min(recorded, days) : req.use_substitute ? days : 0
  return { substitute: sub, annual: days - sub }
}
