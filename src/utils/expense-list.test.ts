import { describe, it, expect } from 'vitest'
import type { Expense } from '../types'
import {
  expenseStage, summarizeExpenses, matchTab, applyExpenseFilter, sortExpenses, defaultExpenseFilter,
  expenseActiveCount, sameExpenses, formatAmountInput, koreanWon, parseDescription, receiptFileError,
  missingFields, dayLabel, localToday, localYesterday, periodText,
} from './expense-list'

const TODAY = new Date(2026, 11, 18, 10, 0) // 2026-12-18 10:00 (이 기기 시간)

function ex(id: string, p: Partial<Expense> = {}): Expense {
  return {
    id, employee_id: 'e1', date: '2026-12-01', category: 'meal', amount: 10000, description: '내용',
    payment_method: 'card', status: 'pending', approved_by: null, approved_at: null, rejection_reason: null,
    paid_at: null, paid_amount: null, payout_method: null, payment_bank: null, payment_account: null,
    payment_note: null, paid_by: null, employee_confirmed_at: null, confirmed_device: null,
    cancel_requested_at: null, cancel_reason: null, admin_note: null, created_at: '2026-12-01T09:00:00Z',
    ...p,
  }
}

// 미리보기 가짜 데이터와 같은 모양
const ROWS: Expense[] = [
  ex('a', { date: '2026-12-17', amount: 48000, description: '현장 점심 식대', created_at: '2026-12-17T03:00:00Z' }),
  ex('b', { date: '2026-12-15', category: 'transport', payment_method: 'cash', amount: 12500, rejection_reason: '영수증 금액이 잘 안 보여요' }),
  ex('c', { date: '2026-12-10', category: 'supplies', amount: 86000, status: 'approved', approved_at: '2026-12-12T01:00:00Z' }),
  ex('d', { date: '2026-12-02', amount: 62000, status: 'approved', paid_at: '2026-12-10T01:00:00Z', paid_amount: 60000, payment_note: '한도 초과분 제외' }),
  ex('e', { date: '2026-11-21', category: 'transport', payment_method: 'transfer', amount: 34000, status: 'approved', paid_at: '2026-11-25T01:00:00Z', paid_amount: 34000, employee_confirmed_at: '2026-11-26T01:00:00Z' }),
  ex('f', { date: '2026-11-14', category: 'other', payment_method: 'cash', amount: 8000, description: '[분류: 주차비] 분당 매장 주차', status: 'rejected', rejection_reason: '법인카드로 결제해 주세요' }),
  ex('g', { date: '2026-10-30', category: 'supplies', amount: 150000, status: 'approved', paid_at: '2026-11-05T01:00:00Z', paid_amount: 150000, employee_confirmed_at: '2026-11-05T05:00:00Z', cancel_requested_at: '2026-11-07T01:00:00Z', cancel_reason: '두 번 청구' }),
  ex('h', { date: '2026-09-05', amount: 25000, status: 'cancelled' }),
  ex('i', { date: '2025-12-20', category: 'transport', payment_method: undefined, amount: 9800, status: 'approved', paid_at: '2025-12-26T01:00:00Z', paid_amount: 9800, employee_confirmed_at: '2025-12-27T01:00:00Z' }),
]

describe('expenseStage', () => {
  it('상태·지급·수령확인·취소요청에 따라 단계를 정한다', () => {
    expect(ROWS.map((r) => expenseStage(r))).toEqual(
      ['review', 'review', 'toPay', 'toConfirm', 'done', 'rejected', 'cancelRequested', 'cancelled', 'done'])
  })
  it('1차 승인은 검토 중, 반려는 취소 요청보다 먼저', () => {
    expect(expenseStage(ex('x', { status: 'manager_approved' }))).toBe('review')
    expect(expenseStage(ex('x', { status: 'rejected', cancel_requested_at: '2026-12-01T00:00:00Z' }))).toBe('rejected')
  })
})

describe('summarizeExpenses', () => {
  it('검토 중·지급 대기·수령 확인 건수와 금액, 올해 받은 돈', () => {
    const s = summarizeExpenses(ROWS, TODAY)
    expect(s.review).toEqual({ count: 2, amount: 60500 })
    expect(s.toPay).toEqual({ count: 1, amount: 86000 })
    expect(s.toConfirm).toEqual({ count: 1, amount: 60000 }) // 청구 62,000 이 아니라 실제 지급 60,000
    expect(s.receivedThisYear).toBe(94000) // 60,000 + 34,000 (취소 요청 중·작년 건 제외)
  })
})

describe('matchTab', () => {
  it('반려·취소 탭에는 취소 요청 중인 것도 들어간다', () => {
    expect(ROWS.filter((r) => matchTab(r, 'closed')).map((r) => r.id)).toEqual(['f', 'g', 'h'])
    expect(ROWS.filter((r) => matchTab(r, 'done')).map((r) => r.id)).toEqual(['e', 'i'])
    expect(ROWS.filter((r) => matchTab(r, 'all'))).toHaveLength(ROWS.length)
  })
})

describe('applyExpenseFilter', () => {
  const base = defaultExpenseFilter(TODAY)
  it('기본은 올해 (작년 건 제외)', () => {
    expect(applyExpenseFilter(ROWS, base, TODAY).map((r) => r.id)).not.toContain('i')
    expect(applyExpenseFilter(ROWS, base, TODAY)).toHaveLength(8)
  })
  it('월별', () => {
    expect(applyExpenseFilter(ROWS, { ...base, period: 'month', month: '2026-11' }, TODAY).map((r) => r.id)).toEqual(['e', 'f'])
  })
  it('분류·결제방법 (결제방법 없는 옛 기록은 결제방법을 고르면 빠짐)', () => {
    expect(applyExpenseFilter(ROWS, { ...base, period: 'all', categories: ['transport'] }, TODAY).map((r) => r.id)).toEqual(['b', 'e', 'i'])
    expect(applyExpenseFilter(ROWS, { ...base, period: 'all', categories: ['transport'], methods: ['cash', 'transfer'] }, TODAY).map((r) => r.id)).toEqual(['b', 'e'])
  })
  it('검색: 내용·반려 사유·금액(쉼표·원 붙여도)', () => {
    const find = (keyword: string) => applyExpenseFilter(ROWS, { ...base, period: 'all', keyword }, TODAY).map((r) => r.id)
    expect(find('법인카드')).toEqual(['f'])
    expect(find('48,000원')).toEqual(['a'])
    expect(find('60000')).toEqual(['d']) // 실제 지급액으로도 찾음
    expect(find('주차')).toEqual(['f'])
  })
  it('상세 필터 수', () => {
    expect(expenseActiveCount(base)).toBe(0)
    expect(expenseActiveCount({ ...base, categories: ['meal'], keyword: ' 식대 ' })).toBe(2)
  })
})

describe('sortExpenses', () => {
  it('지출일 최신순(같은 날이면 제출 최신), 금액 큰 순, 오래된순', () => {
    const rows = [ex('1', { date: '2026-12-01', created_at: '2026-12-01T01:00:00Z' }), ex('2', { date: '2026-12-01', created_at: '2026-12-02T01:00:00Z', amount: 5000 }), ex('3', { date: '2026-12-05', amount: 90000 })]
    expect(sortExpenses(rows, 'dateDesc').map((r) => r.id)).toEqual(['3', '2', '1'])
    expect(sortExpenses(rows, 'dateAsc').map((r) => r.id)).toEqual(['1', '2', '3'])
    expect(sortExpenses(rows, 'amountDesc').map((r) => r.id)).toEqual(['3', '1', '2'])
  })
})

describe('sameExpenses', () => {
  it('같은 날짜·금액의 살아 있는 경비만 (반려·취소·취소 요청 제외)', () => {
    expect(sameExpenses(ROWS, '2026-12-17', 48000).map((r) => r.id)).toEqual(['a'])
    expect(sameExpenses(ROWS, '2026-12-17', 48500)).toEqual([])
    expect(sameExpenses(ROWS, '2026-11-14', 8000)).toEqual([])       // 반려
    expect(sameExpenses(ROWS, '2026-10-30', 150000)).toEqual([])     // 취소 요청 중
    expect(sameExpenses(ROWS, '2026-12-17', 0)).toEqual([])
  })
})

describe('금액 입력', () => {
  it('숫자만 남기고 쉼표', () => {
    expect(formatAmountInput('48000')).toEqual({ value: 48000, text: '48,000' })
    expect(formatAmountInput('4,8a000원')).toEqual({ value: 48000, text: '48,000' })
    expect(formatAmountInput('0012')).toEqual({ value: 12, text: '12' })
    expect(formatAmountInput('')).toEqual({ value: 0, text: '' })
    expect(formatAmountInput('000')).toEqual({ value: 0, text: '0' })
    expect(formatAmountInput('123456789012').value).toBe(1234567890)
  })
  it('한글로 읽기', () => {
    expect(koreanWon(48000)).toBe('4만 8,000원')
    expect(koreanWon(150000)).toBe('15만원')
    expect(koreanWon(8000)).toBe('8,000원')
    expect(koreanWon(1234567)).toBe('123만 4,567원')
    expect(koreanWon(100000000)).toBe('1억원')
    expect(koreanWon(123456789)).toBe('1억 2,345만 6,789원')
    expect(koreanWon(0)).toBe('')
  })
})

describe('parseDescription', () => {
  it('앞에 붙인 [분류]·[결제] 를 떼어 낸다', () => {
    expect(parseDescription('[분류: 주차비] 분당 매장 주차')).toEqual({ category: '주차비', payment: '', text: '분당 매장 주차' })
    expect(parseDescription('[분류: 숙박비] [결제: 상품권] 출장 숙박')).toEqual({ category: '숙박비', payment: '상품권', text: '출장 숙박' })
    expect(parseDescription('그냥 내용 [분류: x]')).toEqual({ category: '', payment: '', text: '그냥 내용 [분류: x]' })
    expect(parseDescription(null)).toEqual({ category: '', payment: '', text: '' })
  })
})

describe('영수증 파일 검사', () => {
  it('10MB 초과·지원 안 하는 형식은 이유를 알려 준다', () => {
    expect(receiptFileError({ size: 11 * 1024 * 1024, type: 'image/jpeg', name: 'a.jpg' })).toContain('10MB')
    expect(receiptFileError({ size: 1000, type: 'image/gif', name: 'a.gif' })).toContain('PDF')
    expect(receiptFileError({ size: 1000, type: '', name: 'IMG_0001.HEIC' })).toBeNull()
    expect(receiptFileError({ size: 1000, type: 'application/pdf', name: 'r.pdf' })).toBeNull()
  })
})

describe('missingFields', () => {
  const v = { hasReceipt: false, date: '2026-12-18', amount: 0, description: '', category: 'meal' as const, otherCategoryNote: '', paymentMethod: 'card' as const, otherPaymentNote: '' }
  it('남은 칸 이름', () => {
    expect(missingFields(v)).toEqual(['영수증', '금액', '지출 내용'])
    expect(missingFields({ ...v, hasReceipt: true, amount: 5000, description: '택시', category: 'other' })).toEqual(['기타 분류'])
    expect(missingFields({ ...v, hasReceipt: true, amount: 5000, description: '택시' })).toEqual([])
  })
})

describe('날짜', () => {
  it('오늘·어제는 이 기기 시간 기준 (한국 새벽에도 어제가 되지 않음)', () => {
    const dawn = new Date(2026, 0, 1, 3, 0)
    expect(localToday(dawn)).toBe('2026-01-01')
    expect(localYesterday(dawn)).toBe('2025-12-31')
  })
  it('표시', () => {
    expect(dayLabel('2026-12-17')).toBe('12/17 (목)')
    expect(periodText({ period: 'month', month: '2026-11', from: '', to: '' }, TODAY)).toBe('2026년 11월')
    expect(periodText({ period: 'thisYear', from: '', to: '' }, TODAY)).toBe('2026년')
    expect(periodText({ period: 'all', from: '', to: '' }, TODAY)).toBe('전체 기간')
  })
})
