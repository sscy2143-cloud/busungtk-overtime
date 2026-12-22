// 직원 연장근무 현황 목록의 필터·정렬 (화면과 분리해 테스트할 수 있게 순수 함수로 둔다)
import type { OvertimeType } from '../types'
import { periodRange, inRange, ym, type PeriodFilter } from './list-period'

export type OtBasis = 'work' | 'request'
export type CompFilter = 'all' | 'pay' | 'substitute'
export type OtStatusFilter = 'all' | 'pending' | 'approved' | 'rejected' | 'cancel_requested' | 'cancelled'
export type OtSortKey = 'workDesc' | 'workAsc' | 'requestDesc' | 'requestAsc' | 'hoursDesc'

export interface OvertimeListFilter extends PeriodFilter {
  basis: OtBasis
  types: OvertimeType[] // 비어 있으면 전체
  categories: string[]  // 야간근로 유형, 비어 있으면 전체
  comp: CompFilter      // 수당 / 대체휴무
  adjustedOnly: boolean // 관리자가 근무시간을 고친 건만
  keyword: string
  sort: OtSortKey
}

export const DEFAULT_OT_FILTER: OvertimeListFilter = {
  period: 'month',
  month: ym(new Date()),
  from: '',
  to: '',
  basis: 'work',
  types: [],
  categories: [],
  comp: 'all',
  adjustedOnly: false,
  keyword: '',
  sort: 'workDesc',
}

/** 신청 화면(RequestPage)의 야간근로 유형 선택지와 같은 순서 */
export const WORK_CATEGORIES = ['점검/유지보수', '긴급출동', '납품/설치', 'AS건', '시공건', '설계건', '기타']

export const OT_SORT_LABEL: Record<OtSortKey, string> = {
  workDesc: '근무일 최신순',
  workAsc: '근무일 오래된순',
  requestDesc: '신청일 최신순',
  requestAsc: '신청일 오래된순',
  hoursDesc: '시간 많은순',
}

export const COMP_LABEL: Record<CompFilter, string> = {
  all: '전체',
  pay: '수당',
  substitute: '대체휴무',
}

/** 시작~끝 시간(HH:MM) → 시간 수. 끝이 더 이르면 자정을 넘긴 것으로 본다 */
export function calcHours(start: string, end: string): number {
  const [sh, sm] = start.split(':').map(Number)
  const [eh, em] = end.split(':').map(Number)
  let mins = (eh * 60 + em) - (sh * 60 + sm)
  if (mins < 0) mins += 24 * 60
  return mins / 60
}

type Row = {
  id: string
  type: OvertimeType
  status: string
  date: string
  created_at: string
  planned_start: string
  planned_end: string
  reason?: string | null
  site_name?: string | null
  work_details?: string | null
  work_category?: string | null
  adjusted_by?: string | null
}

/** 화면에 보여줄 야간근로 유형: 정해진 순서대로, 목록에 없는 옛 값은 뒤에 붙인다 */
export function categoriesIn(rows: { work_category?: string | null }[]): string[] {
  const present = new Set(rows.map((r) => r.work_category).filter((c): c is string => !!c))
  const known = WORK_CATEGORIES.filter((c) => present.has(c))
  const extra = [...present].filter((c) => !WORK_CATEGORIES.includes(c)).sort()
  return [...known, ...extra]
}

/**
 * 상태 탭을 뺀 나머지 조건 (상태 탭 숫자도 이 결과로 센다)
 * substituteIds: 대체휴무로 처리된 연장근무 신청 id (substitute_history.related_request_id)
 */
export function applyOtFilter<T extends Row>(
  rows: T[],
  f: OvertimeListFilter,
  substituteIds: Set<string>,
  today = new Date(),
): T[] {
  const range = periodRange(f, today)
  const kw = f.keyword.trim().toLowerCase()
  return rows.filter((r) => {
    const d = f.basis === 'work' ? r.date : r.created_at.slice(0, 10)
    if (!inRange(d, range)) return false
    if (f.types.length > 0 && !f.types.includes(r.type)) return false
    if (f.categories.length > 0 && !f.categories.includes(r.work_category ?? '')) return false
    if (f.comp === 'substitute' && !substituteIds.has(r.id)) return false
    if (f.comp === 'pay' && substituteIds.has(r.id)) return false
    if (f.adjustedOnly && !r.adjusted_by) return false
    if (kw) {
      const hay = [r.site_name, r.reason, r.work_details, r.work_category].filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
}

export function matchOtStatus(r: { status: string }, s: OtStatusFilter): boolean {
  if (s === 'all') return true
  if (s === 'pending') return r.status === 'pending' || r.status === 'manager_approved'
  return r.status === s
}

export function sortOtRows<T extends Row>(rows: T[], sort: OtSortKey): T[] {
  const tie = (a: T, b: T) => b.created_at.localeCompare(a.created_at)
  return [...rows].sort((a, b) => {
    switch (sort) {
      case 'workAsc': return a.date.localeCompare(b.date) || a.planned_start.localeCompare(b.planned_start)
      case 'requestDesc': return b.created_at.localeCompare(a.created_at)
      case 'requestAsc': return a.created_at.localeCompare(b.created_at)
      case 'hoursDesc':
        return calcHours(b.planned_start, b.planned_end) - calcHours(a.planned_start, a.planned_end) || b.date.localeCompare(a.date)
      default: return b.date.localeCompare(a.date) || b.planned_start.localeCompare(a.planned_start) || tie(a, b)
    }
  })
}

/** 기본값과 다른 조건 수 (정렬은 세지 않음) */
export function otActiveCount(f: OvertimeListFilter, today = new Date()): number {
  let n = 0
  if (f.period !== 'month' || (f.month ?? ym(today)) !== ym(today)) n++
  if (f.basis !== 'work') n++
  if (f.types.length > 0) n++
  if (f.categories.length > 0) n++
  if (f.comp !== 'all') n++
  if (f.adjustedOnly) n++
  if (f.keyword.trim()) n++
  return n
}
