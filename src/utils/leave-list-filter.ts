// 직원 연차현황 "신청 내역" 목록의 필터·정렬 (화면과 분리해 테스트할 수 있게 순수 함수로 둔다)
import type { LeaveType } from '../types'
import { deductedParts } from './leave-substitute'
import { periodRange, inRange, ym, type PeriodFilter } from './list-period'

export type DateBasis = 'leave' | 'request'
export type DeductFilter = 'all' | 'substitute' | 'annualOnly'
export type StatusFilter = 'all' | 'pending' | 'approved' | 'rejected' | 'cancelled'
export type SortKey = 'leaveDesc' | 'leaveAsc' | 'requestDesc' | 'requestAsc' | 'daysDesc'

export interface LeaveListFilter extends PeriodFilter {
  basis: DateBasis
  types: LeaveType[] // 비어 있으면 전체
  deduct: DeductFilter
  keyword: string
  sort: SortKey
}

export const DEFAULT_FILTER: LeaveListFilter = {
  period: 'thisYear',
  month: ym(new Date()),
  from: '',
  to: '',
  basis: 'leave',
  types: [],
  deduct: 'all',
  keyword: '',
  sort: 'leaveDesc',
}

export const SORT_LABEL: Record<SortKey, string> = {
  leaveDesc: '휴가일 최신순',
  leaveAsc: '휴가일 오래된순',
  requestDesc: '신청일 최신순',
  requestAsc: '신청일 오래된순',
  daysDesc: '일수 많은순',
}

export const DEDUCT_LABEL: Record<DeductFilter, string> = {
  all: '전체',
  substitute: '대체휴가 사용',
  annualOnly: '연차만',
}

type Row = {
  type: LeaveType
  status: string
  start_date: string
  end_date: string
  created_at: string
  days: number
  reason?: string | null
  use_substitute: boolean
  substitute_days?: number | null
}

/** 상태 탭을 뺀 나머지 조건 (상태 탭 숫자도 이 결과로 센다) */
export function applyFilter<T extends Row>(rows: T[], f: LeaveListFilter, today = new Date()): T[] {
  const [from, to] = periodRange(f, today)
  const kw = f.keyword.trim().toLowerCase()
  return rows.filter((r) => {
    if (from || to) {
      if (f.basis === 'leave') {
        // 휴가 기간이 조회 기간과 하루라도 겹치면 포함
        if (to && r.start_date > to) return false
        if (from && r.end_date < from) return false
      } else if (!inRange(r.created_at.slice(0, 10), [from, to])) {
        return false
      }
    }
    if (f.types.length > 0 && !f.types.includes(r.type)) return false
    if (f.deduct !== 'all') {
      const usesSub = r.status === 'approved' || r.status === 'cancelled'
        ? deductedParts(r).substitute > 0
        : r.use_substitute
      if (f.deduct === 'substitute' && !usesSub) return false
      if (f.deduct === 'annualOnly' && (usesSub || r.type === 'special')) return false
    }
    if (kw && !(r.reason ?? '').toLowerCase().includes(kw)) return false
    return true
  })
}

export function matchStatus(r: { status: string }, s: StatusFilter): boolean {
  if (s === 'all') return true
  if (s === 'pending') return r.status === 'pending' || r.status === 'manager_approved'
  return r.status === s
}

export function sortRows<T extends Row>(rows: T[], sort: SortKey): T[] {
  const tie = (a: T, b: T) => b.created_at.localeCompare(a.created_at)
  return [...rows].sort((a, b) => {
    switch (sort) {
      case 'leaveAsc': return a.start_date.localeCompare(b.start_date) || tie(a, b)
      case 'requestDesc': return b.created_at.localeCompare(a.created_at)
      case 'requestAsc': return a.created_at.localeCompare(b.created_at)
      case 'daysDesc': return Number(b.days) - Number(a.days) || b.start_date.localeCompare(a.start_date)
      default: return b.start_date.localeCompare(a.start_date) || tie(a, b)
    }
  })
}

/** 기본값과 다른 조건 수 (정렬은 세지 않음) */
export function activeCount(f: LeaveListFilter): number {
  let n = 0
  if (f.period !== DEFAULT_FILTER.period) n++
  if (f.basis !== DEFAULT_FILTER.basis) n++
  if (f.types.length > 0) n++
  if (f.deduct !== 'all') n++
  if (f.keyword.trim()) n++
  return n
}
