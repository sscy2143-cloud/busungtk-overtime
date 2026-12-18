// 경비 제출 화면(직원)의 처리 단계·요약·목록 조회·입력 도우미
import type { Expense, ExpenseCategory, PaymentMethod } from '../types'
import { EXPENSE_CATEGORY_LABEL, PAYMENT_METHOD_LABEL } from '../types'
import { PERIOD_LABEL, inRange, monthLabel, periodRange, rangeText, ym, ymd, type PeriodFilter } from './list-period'

// ── 처리 단계 ─────────────────────────────────────────────

/** 직원 입장에서 본 경비 처리 단계 */
export type ExpenseStage =
  | 'review'          // 검토 중 (대기·1차 승인, 승인 취소로 되돌아온 것 포함)
  | 'toPay'           // 승인됐고 아직 지급 전
  | 'toConfirm'       // 지급됐고 직원 수령 확인 전 → 직원이 할 일
  | 'done'            // 수령 확인까지 끝
  | 'cancelRequested' // 직원이 취소를 요청해 담당자 확인 중
  | 'rejected'
  | 'cancelled'

export const STAGE_LABEL: Record<ExpenseStage, string> = {
  review: '검토 중',
  toPay: '지급 대기',
  toConfirm: '수령 확인 필요',
  done: '완료',
  cancelRequested: '취소 요청 중',
  rejected: '반려',
  cancelled: '취소',
}

type StageLike = Pick<Expense, 'status' | 'paid_at' | 'employee_confirmed_at' | 'cancel_requested_at'>

export function expenseStage(e: StageLike): ExpenseStage {
  if (e.status === 'rejected') return 'rejected'
  if (e.status === 'cancelled') return 'cancelled'
  if (e.cancel_requested_at) return 'cancelRequested'
  if (e.status !== 'approved') return 'review'
  if (!e.paid_at) return 'toPay'
  return e.employee_confirmed_at ? 'done' : 'toConfirm'
}

/** 실제로 받은(받을) 금액: 지급액이 따로 있으면 그것, 없으면 청구액 */
export const paidAmountOf = (e: Pick<Expense, 'amount' | 'paid_amount'>) => Number(e.paid_amount ?? e.amount)

// ── 요약 (위쪽 칸) ─────────────────────────────────────────

export interface ExpenseSummary {
  review: { count: number; amount: number }
  toPay: { count: number; amount: number }
  toConfirm: { count: number; amount: number } // amount = 지급된 금액
  receivedThisYear: number                      // 올해 지급받은 금액(지급일 기준)
}

export function summarizeExpenses(rows: Expense[], today = new Date()): ExpenseSummary {
  const s: ExpenseSummary = {
    review: { count: 0, amount: 0 },
    toPay: { count: 0, amount: 0 },
    toConfirm: { count: 0, amount: 0 },
    receivedThisYear: 0,
  }
  for (const e of rows) {
    const stage = expenseStage(e)
    if (stage === 'review') { s.review.count++; s.review.amount += Number(e.amount) }
    if (stage === 'toPay') { s.toPay.count++; s.toPay.amount += Number(e.amount) }
    if (stage === 'toConfirm') { s.toConfirm.count++; s.toConfirm.amount += paidAmountOf(e) }
    if ((stage === 'toConfirm' || stage === 'done') && e.paid_at
      && new Date(e.paid_at).getFullYear() === today.getFullYear()) {
      s.receivedThisYear += paidAmountOf(e)
    }
  }
  return s
}

// ── 목록 탭 ───────────────────────────────────────────────

export type ExpenseTab = 'all' | 'review' | 'toPay' | 'toConfirm' | 'done' | 'closed'

export const EXPENSE_TABS: { key: ExpenseTab; label: string }[] = [
  { key: 'all', label: '전체' },
  { key: 'review', label: '검토 중' },
  { key: 'toPay', label: '지급 대기' },
  { key: 'toConfirm', label: '수령 확인' },
  { key: 'done', label: '완료' },
  { key: 'closed', label: '반려·취소' },
]

export function matchTab(e: StageLike, tab: ExpenseTab): boolean {
  if (tab === 'all') return true
  const st = expenseStage(e)
  if (tab === 'closed') return st === 'rejected' || st === 'cancelled' || st === 'cancelRequested'
  return st === tab
}

// ── 목록 조회 조건 ─────────────────────────────────────────

export type ExpenseSort = 'dateDesc' | 'dateAsc' | 'amountDesc' | 'createdDesc'

export const EXPENSE_SORT_LABEL: Record<ExpenseSort, string> = {
  dateDesc: '지출일 최신순',
  dateAsc: '지출일 오래된순',
  amountDesc: '금액 큰 순',
  createdDesc: '제출일 최신순',
}

export interface ExpenseListFilter extends PeriodFilter {
  categories: ExpenseCategory[]
  methods: PaymentMethod[]
  keyword: string
  sort: ExpenseSort
}

export function defaultExpenseFilter(today = new Date()): ExpenseListFilter {
  return { period: 'thisYear', month: ym(today), from: '', to: '', categories: [], methods: [], keyword: '', sort: 'dateDesc' }
}

/** 상세 필터에서 바꾼 조건 수 (기간·정렬은 늘 보이므로 세지 않음) */
export function expenseActiveCount(f: ExpenseListFilter): number {
  return (f.categories.length > 0 ? 1 : 0) + (f.methods.length > 0 ? 1 : 0) + (f.keyword.trim() ? 1 : 0)
}

/** 검색어가 금액처럼 생겼으면("48,000원") 숫자만 */
const amountKeyword = (k: string) => (/^[\d,\s]+원?$/.test(k) ? k.replace(/[^\d]/g, '') : '')

/** 기간(지출일)·분류·결제방법·검색어로 거른다. 탭은 따로(matchTab) */
export function applyExpenseFilter<T extends Expense>(rows: T[], f: ExpenseListFilter, today = new Date()): T[] {
  const range = periodRange(f, today)
  const kw = f.keyword.trim().toLowerCase()
  const kwAmount = amountKeyword(f.keyword.trim())
  return rows.filter((e) => {
    if (!inRange(e.date, range)) return false
    if (f.categories.length > 0 && !f.categories.includes(e.category)) return false
    if (f.methods.length > 0 && !(e.payment_method && f.methods.includes(e.payment_method))) return false
    if (kw) {
      if (kwAmount && (String(e.amount) === kwAmount || String(e.paid_amount ?? '') === kwAmount)) return true
      const hay = [
        e.description, e.rejection_reason, e.cancel_reason, e.payment_note,
        EXPENSE_CATEGORY_LABEL[e.category], e.payment_method ? PAYMENT_METHOD_LABEL[e.payment_method] : '',
      ].filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
}

export function sortExpenses<T extends Expense>(rows: T[], sort: ExpenseSort): T[] {
  const byCreatedDesc = (a: T, b: T) => b.created_at.localeCompare(a.created_at)
  const list = [...rows]
  switch (sort) {
    case 'dateAsc': return list.sort((a, b) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at))
    case 'amountDesc': return list.sort((a, b) => Number(b.amount) - Number(a.amount) || b.date.localeCompare(a.date))
    case 'createdDesc': return list.sort(byCreatedDesc)
    default: return list.sort((a, b) => b.date.localeCompare(a.date) || byCreatedDesc(a, b))
  }
}

/** 요약 줄에 쓰는 기간 이름 */
export function periodText(f: PeriodFilter, today = new Date()): string {
  switch (f.period) {
    case 'month': return monthLabel(f.month || ym(today))
    case 'thisYear': return `${today.getFullYear()}년`
    case 'lastYear': return `${today.getFullYear() - 1}년`
    case 'custom': return rangeText(periodRange(f, today))
    default: return PERIOD_LABEL[f.period]
  }
}

// ── 입력 도우미 ───────────────────────────────────────────

const ACTIVE_STATUSES = ['pending', 'manager_approved', 'approved']

/**
 * 같은 날짜·같은 금액으로 이미 낸 경비 (막지는 않고 경고만).
 * 반려·취소된 것, 취소를 요청한 것은 빼고 본다.
 */
export function sameExpenses<T extends Pick<Expense, 'date' | 'amount' | 'status' | 'cancel_requested_at'>>(
  existing: T[], date: string, amount: number,
): T[] {
  if (!date || !(amount > 0)) return []
  return existing.filter((e) => ACTIVE_STATUSES.includes(e.status) && !e.cancel_requested_at
    && e.date === date && Number(e.amount) === amount)
}

/** 금액 입력: 숫자만 남겨 "12,500" 모양으로 (최대 10자리) */
export function formatAmountInput(raw: string): { value: number; text: string } {
  const digits = raw.replace(/[^\d]/g, '').replace(/^0+(?=\d)/, '').slice(0, 10)
  if (!digits || Number(digits) === 0) return { value: 0, text: digits ? '0' : '' }
  const value = Number(digits)
  return { value, text: value.toLocaleString('ko-KR') }
}

/** 48000 → "4만 8,000원" (자릿수를 잘못 눌렀는지 읽어서 확인하기 쉽게) */
export function koreanWon(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return ''
  const eok = Math.floor(n / 1e8)
  const man = Math.floor((n % 1e8) / 1e4)
  const rest = n % 1e4
  const parts: string[] = []
  if (eok) parts.push(`${eok.toLocaleString('ko-KR')}억`)
  if (man) parts.push(`${man.toLocaleString('ko-KR')}만`)
  if (rest) parts.push(rest.toLocaleString('ko-KR'))
  return `${parts.join(' ')}원`
}

/**
 * 저장된 내용 앞의 "[분류: 주차비] [결제: 상품권]" 를 떼어 낸다.
 * (기타 분류·기타 결제방법은 내용 앞에 붙여 저장해 왔음)
 */
export function parseDescription(desc: string | null | undefined): { category: string; payment: string; text: string } {
  let rest = desc ?? ''
  let category = ''
  let payment = ''
  for (;;) {
    const m = rest.match(/^\s*\[(분류|결제):\s*([^\]]*)\]\s*/)
    if (!m) break
    if (m[1] === '분류') category = m[2].trim()
    else payment = m[2].trim()
    rest = rest.slice(m[0].length)
  }
  return { category, payment, text: rest.trim() }
}

export const isPdfPath = (p: string | null | undefined) => /\.pdf$/i.test(p ?? '')

export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024
const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']

/** 고른 영수증 파일이 올릴 수 있는 것인지 (안 되면 이유) */
export function receiptFileError(file: { size: number; type: string; name: string }): string | null {
  if (file.size > MAX_RECEIPT_BYTES) return '10MB보다 큰 파일은 올릴 수 없어요.'
  const isHeic = /\.(heic|heif)$/i.test(file.name)
  if (!RECEIPT_TYPES.includes(file.type) && !isHeic) return '사진(JPG·PNG·HEIC) 또는 PDF만 올릴 수 있어요.'
  return null
}

/** 제출하려면 아직 채워야 하는 칸 이름 */
export function missingFields(v: {
  hasReceipt: boolean; date: string; amount: number; description: string
  category: ExpenseCategory; otherCategoryNote: string; paymentMethod: PaymentMethod; otherPaymentNote: string
}): string[] {
  const out: string[] = []
  if (!v.hasReceipt) out.push('영수증')
  if (!v.date) out.push('지출 날짜')
  if (!(v.amount > 0)) out.push('금액')
  if (v.category === 'other' && !v.otherCategoryNote.trim()) out.push('기타 분류')
  if (v.paymentMethod === 'other' && !v.otherPaymentNote.trim()) out.push('기타 결제방법')
  if (!v.description.trim()) out.push('지출 내용')
  return out
}

// ── 날짜 표시 ─────────────────────────────────────────────

const WEEKDAY = '일월화수목금토'

/** 오늘(이 기기 시간 기준) YYYY-MM-DD — toISOString 은 한국 0~9시에 어제가 됨 */
export const localToday = (now = new Date()) => ymd(now)
export const localYesterday = (now = new Date()) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))

/** "2026-12-17" → "12/17 (목)" */
export function dayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00`)
  if (Number.isNaN(d.getTime())) return date
  return `${d.getMonth() + 1}/${d.getDate()} (${WEEKDAY[d.getDay()]})`
}

/** 시각 문자열 → "12/10" (이 기기 시간 기준) */
export function shortDateOf(ts: string | null | undefined): string {
  if (!ts) return ''
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()}`
}
