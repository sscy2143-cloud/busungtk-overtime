import type { OvertimeRequest } from '../types'

type Row = Pick<OvertimeRequest, 'status' | 'approved_at' | 'manager_approved_at'>

/** 직원이 취소를 요청할 수 있는 건: 대기 상태이고 아직 아무도 승인하지 않은 신청 */
export function canCancelOvertime(r: Row): boolean {
  return r.status === 'pending' && !r.approved_at && !r.manager_approved_at
}

/** 승인이 끝나지 않았지만 한 명이라도 승인해 취소를 요청할 수 없는 건 */
export function isCancelLocked(r: Row): boolean {
  return (r.status === 'pending' || r.status === 'manager_approved') && !canCancelOvertime(r)
}

/** 연장근무 화면의 상태 뱃지 문구. 휴가·경비의 '취소'와 달리 '취소 완료'로 보여준다 */
export function overtimeBadgeLabel(status: string): string | undefined {
  return status === 'cancelled' ? '취소 완료' : undefined
}
