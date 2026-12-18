import { useState, useMemo, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ChevronLeft, AlertTriangle, CalendarDays } from 'lucide-react'
import type { LeaveType, RequestStatus } from '../types'
import { LEAVE_TYPE_LABEL, REQUEST_STATUS_LABEL } from '../types'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import { splitBySubstitute } from '../utils/leave-substitute'
import { overlappingLeaves, ACTIVE_STATUSES, type LeaveLikeReq } from '../utils/duplicate-request'

type ActiveLeave = LeaveLikeReq & { days: number }
const rangeOf = (r: { start_date: string; end_date: string }) =>
  r.start_date === r.end_date ? r.start_date : `${r.start_date} ~ ${r.end_date.slice(5)}`


const LEAVE_TYPES: LeaveType[] = ['annual', 'half_am', 'half_pm', 'special']

const HALF_DAY_TYPES: LeaveType[] = ['half_am', 'half_pm']

const OTHER_SUBTYPES: { label: string; days: number }[] = [
  { label: '본인/배우자의 조부모·외조부모·형제자매 사망', days: 2 },
  { label: '본인/배우자의 부모·배우자 사망', days: 3 },
  { label: '본인 결혼', days: 5 },
  { label: '건강검진', days: 0.5 },
  { label: '예비군/민방위 훈련', days: 1 },
  { label: '배우자 출산', days: 3 },
]

// 2026년 대한민국 공휴일 (대체공휴일 포함)
const HOLIDAYS_2026: Record<string, string> = {
  '2026-01-01': '신정',
  '2026-02-16': '설날 연휴', '2026-02-17': '설날', '2026-02-18': '설날 연휴',
  '2026-03-01': '삼일절', '2026-03-02': '대체공휴일(삼일절)',
  '2026-05-01': '근로자의 날',
  '2026-05-05': '어린이날',
  '2026-05-24': '부처님오신날', '2026-05-25': '대체공휴일(석가탄신일)',
  '2026-06-06': '현충일',
  '2026-08-15': '광복절', '2026-08-17': '대체공휴일(광복절)',
  '2026-09-24': '추석 연휴', '2026-09-25': '추석', '2026-09-26': '추석 연휴', '2026-09-28': '대체공휴일(추석)',
  '2026-10-03': '개천절', '2026-10-05': '대체공휴일(개천절)',
  '2026-10-09': '한글날',
  '2026-12-25': '성탄절',
}

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토']

interface DayDetail {
  date: string
  dayName: string
  excluded: boolean
  reason?: string // '주말' | 공휴일 이름
}

function getDateDetails(start: string, end: string): { count: number; details: DayDetail[] } {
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
    const holidayName = HOLIDAYS_2026[dateStr]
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


export function LeaveRequestPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { employee } = useAuth()
  const [remainingDays, setRemainingDays] = useState(0)
  const [substituteRemaining, setSubstituteRemaining] = useState(0)

  useEffect(() => {
    if (!employee?.id) return
    async function fetchBalance() {
      const currentYear = new Date().getFullYear()
      const { data } = await supabase
        .from('leave_balances')
        .select('remaining_days, substitute_total, substitute_used')
        .eq('employee_id', employee!.id)
        .eq('year', currentYear)
        .maybeSingle()
      // 승인 대기 중인 대체휴가 차감 신청은 아직 substitute_used 에 들어가지 않았으므로
      // 미리 빼고 남은 대체휴가를 계산한다. (대기 건이 여러 개일 때 중복 차감 방지)
      const { data: pendingSub } = await supabase
        .from('leave_requests')
        .select('days')
        .eq('employee_id', employee!.id)
        .eq('use_substitute', true)
        .in('status', ['pending', 'manager_approved'])
      const pendingSubDays = (pendingSub ?? []).reduce((s, r) => s + Number(r.days), 0)
      if (data) {
        setRemainingDays(data.remaining_days)
        setSubstituteRemaining(Math.max(0, (data.substitute_total ?? 0) - (data.substitute_used ?? 0) - pendingSubDays))
      }
    }
    fetchBalance()
  }, [employee?.id])

  // 같은 날짜로 또 신청하는지 보려고, 아직 살아 있는 내 신청(대기·1차 승인·승인)을 불러 둔다
  const [activeLeaves, setActiveLeaves] = useState<ActiveLeave[]>([])
  useEffect(() => {
    if (!employee?.id) return
    supabase
      .from('leave_requests')
      .select('id, type, start_date, end_date, days, status')
      .eq('employee_id', employee.id)
      .in('status', ACTIVE_STATUSES)
      .then(({ data }) => { if (data) setActiveLeaves(data as ActiveLeave[]) })
  }, [employee?.id])

  const [leaveType, setLeaveType] = useState<LeaveType>((searchParams.get('type') as LeaveType) || 'annual')
  const [otherSubType, setOtherSubType] = useState(OTHER_SUBTYPES[0].label)
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const isHalfDay = HALF_DAY_TYPES.includes(leaveType)
  const isOther = leaveType === 'special'
  const otherSubInfo = OTHER_SUBTYPES.find((s) => s.label === otherSubType) ?? OTHER_SUBTYPES[0]

  const { calculatedDays, dateDetails } = useMemo(() => {
    if (isHalfDay) return { calculatedDays: 0.5, dateDetails: [] as DayDetail[] }
    if (isOther) return { calculatedDays: otherSubInfo.days, dateDetails: [] as DayDetail[] }
    if (!startDate) return { calculatedDays: 0, dateDetails: [] as DayDetail[] }
    const end = endDate || startDate
    const { count, details } = getDateDetails(startDate, end)
    return { calculatedDays: count, dateDetails: details }
  }, [isHalfDay, isOther, otherSubInfo, startDate, endDate])

  // 대체휴가 우선 차감: 연차·반차는 대체휴가 잔여에서 먼저 빼고, 모자란 만큼만 연차에서 뺀다.
  // (실제 차감은 승인 시점의 잔여로 다시 나눈다 — 여기 값은 신청 화면 안내용 예상치)
  const substituteEligible = !isOther
  const planned = substituteEligible
    ? splitBySubstitute(calculatedDays, substituteRemaining)
    : { substitute: 0, annual: calculatedDays }
  const isOverLimit = !isOther && planned.annual > remainingDays
  const canSubmit = startDate && calculatedDays > 0 && !isOverLimit && (isOther || reason.trim().length > 0)

  // 날짜가 겹치는 기존 신청 (막지는 않고 경고만, 오전반차+오후반차는 겹침 아님)
  const duplicates = overlappingLeaves(activeLeaves, {
    type: leaveType,
    start_date: startDate,
    end_date: isHalfDay ? startDate : (endDate || startDate),
  })
  const duplicateNotice = duplicates.length > 0 && (
    <div role="alert" className="bg-warning-50 border border-warning-200 rounded-xl px-3 py-2 space-y-1">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-warning-700">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        같은 날짜에 이미 신청한 휴가가 있습니다
      </p>
      <ul className="pl-6 list-disc text-xs text-warning-700 space-y-0.5">
        {duplicates.map((d) => (
          <li key={d.id}>
            {rangeOf(d)} {LEAVE_TYPE_LABEL[d.type]} {d.days}일 · {REQUEST_STATUS_LABEL[d.status as RequestStatus] ?? d.status}
          </li>
        ))}
      </ul>
      <p className="text-[11px] text-warning-600">중복 신청은 반려될 수 있어요. 날짜를 다시 확인해 주세요.</p>
    </div>
  )

  function handleLeaveTypeChange(type: LeaveType) {
    setLeaveType(type)
    if (HALF_DAY_TYPES.includes(type)) {
      setEndDate('')
    }
  }

  function handleConfirm(e: React.FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setConfirmOpen(true)
  }

  async function handleSubmit() {
    if (!canSubmit) return
    setConfirmOpen(false)
    setSubmitting(true)

    const finalReason = isOther ? otherSubType + (reason.trim() ? ` / ${reason.trim()}` : '') : reason.trim()
    const finalEnd = isHalfDay ? startDate : (endDate || startDate)

    // 대체휴가 잔여가 조금이라도 있으면 '대체휴가 우선' 신청으로 표시한다.
    // 승인 때 그 시점 잔여만큼만 대체휴가에서 빼고 나머지는 연차에서 뺀다 (AdminLeavePage).
    const useSubstitute = planned.substitute > 0

    const { error } = await supabase.from('leave_requests').insert({
      employee_id: employee?.id ?? '',
      type: leaveType,
      start_date: startDate,
      end_date: finalEnd,
      days: calculatedDays,
      reason: finalReason,
      use_substitute: useSubstitute,
    })

    if (error) {
      void error
      setSubmitting(false)
      return
    }

    try {
      const { data: { session } } = await supabase.auth.getSession()
      await fetch('/api/notify-kakao', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({
          type: 'leave',
          employeeName: employee?.name ?? '직원',
          leaveType: isOther ? otherSubType : LEAVE_TYPE_LABEL[leaveType],
          startDate,
          endDate: finalEnd,
          days: calculatedDays,
          reason: finalReason,
        }),
      })
    } catch { /* 알림 실패해도 신청은 완료 */ }

    setSubmitting(false)
    navigate('/leave')
  }

  const inputClass = "w-full px-3 py-2.5 text-sm border border-dark-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-primary-400 text-dark-800 transition-colors"

  return (
    <div className="max-w-lg mx-auto space-y-5">
      {/* 헤더 */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => navigate(-1)}
          className="w-9 h-9 flex items-center justify-center rounded-xl bg-dark-50 hover:bg-dark-100 transition-colors"
        >
          <ChevronLeft className="w-5 h-5 text-dark-500" />
        </button>
        <div>
          <h1 className="text-xl font-bold text-dark-900">연차 신청</h1>
          <p className="text-xs text-dark-400">잔여 연차 {remainingDays}일</p>
        </div>
      </div>

      <form onSubmit={handleConfirm} className="space-y-4">
        {/* 유형 선택 */}
        <div data-tour="leave-type-select" className="bg-white rounded-2xl border border-dark-100 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-4">
          <label className="text-sm font-semibold text-dark-700 mb-3 flex items-center gap-1.5">
            <CalendarDays className="w-4 h-4 text-primary-500" />
            연차 유형
          </label>
          <select
            value={leaveType}
            onChange={(e) => handleLeaveTypeChange(e.target.value as LeaveType)}
            className={`${inputClass} mt-2`}
          >
            {LEAVE_TYPES.map((type) => (
              <option key={type} value={type}>
                {LEAVE_TYPE_LABEL[type]}{HALF_DAY_TYPES.includes(type) ? ' (0.5일)' : ''}
              </option>
            ))}
          </select>

          {/* 대체휴가 우선 사용 안내 */}
          {substituteEligible && substituteRemaining > 0 && (
            <div className="mt-3 flex items-start gap-2 bg-primary-50 border border-primary-100 rounded-xl px-3 py-2.5">
              <span className="text-primary-500 mt-0.5">ℹ</span>
              <p className="text-xs text-primary-700">
                {calculatedDays === 0 ? (
                  <>대체휴가 잔여 <span className="font-bold">{substituteRemaining}일</span>이 있어 연차보다 먼저 차감됩니다.</>
                ) : planned.annual === 0 ? (
                  <>이번 신청 <span className="font-bold">{calculatedDays}일</span>은 모두 대체휴가에서 차감됩니다. (대체휴가 잔여 {substituteRemaining}일)</>
                ) : (
                  <>이번 신청 {calculatedDays}일 중 <span className="font-bold">대체휴가 {planned.substitute}일</span>을 먼저 쓰고, 나머지 <span className="font-bold">연차 {planned.annual}일</span>이 차감됩니다.</>
                )}
              </p>
            </div>
          )}

          {/* 기타 세부 유형 */}
          {isOther && (
            <div className="mt-3">
              <label className="text-xs text-dark-400 mb-1 block">세부 유형</label>
              <select
                value={otherSubType}
                onChange={(e) => setOtherSubType(e.target.value)}
                className={inputClass}
              >
                {OTHER_SUBTYPES.map((s) => (
                  <option key={s.label} value={s.label}>
                    {s.label} ({s.days}일)
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* 날짜 선택 */}
        <div data-tour="leave-date-select" className="bg-white rounded-2xl border border-dark-100 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-4 space-y-3">
          <p className="text-sm font-semibold text-dark-700">날짜 선택</p>

          {(isHalfDay || isOther) ? (
            <div>
              <label className="text-xs text-dark-400 mb-1 block">시작일</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className={inputClass}
                required
              />
              {isHalfDay && <p className="text-xs text-dark-400 mt-1.5">반차는 0.5일 차감됩니다</p>}
              {isOther && <p className="text-xs text-dark-400 mt-1.5">일수는 {otherSubInfo.days}일 자동 적용됩니다</p>}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-dark-400 mb-1 block">시작일</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value)
                    if (endDate && e.target.value > endDate) setEndDate(e.target.value)
                  }}
                  className={inputClass}
                  required
                />
              </div>
              <div>
                <label className="text-xs text-dark-400 mb-1 block">종료일</label>
                <input
                  type="date"
                  value={endDate}
                  min={startDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          )}

          {/* 일수 계산 결과 */}
          {calculatedDays > 0 && (
            <div className="space-y-2">
              <div className={`flex items-center justify-between rounded-xl px-3 py-2 ${
                isOverLimit ? 'bg-primary-50 border border-primary-300' : 'bg-dark-50'
              }`}>
                <span className="text-xs text-dark-500">신청 일수 (주말·공휴일 제외)</span>
                <span className={`text-sm font-bold ${isOverLimit ? 'text-primary-600' : 'text-dark-800'}`}>
                  {calculatedDays}일
                </span>
              </div>

              {/* 날짜별 상세 내역 */}
              {dateDetails.length > 1 && (
                <div className="rounded-xl border border-dark-100 overflow-hidden">
                  <div className="grid grid-cols-[1fr_auto] gap-x-3 text-xs">
                    {dateDetails.map((d) => (
                      <div key={d.date} className={`contents ${d.excluded ? 'text-dark-300 line-through' : 'text-dark-700'}`}>
                        <span className="px-3 py-1.5 border-b border-dark-50">
                          {d.date}({d.dayName})
                        </span>
                        <span className="px-3 py-1.5 border-b border-dark-50 text-right">
                          {d.excluded
                            ? <span className="no-underline inline-block text-dark-400">{d.reason}</span>
                            : '근무일'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 잔여 초과 경고 */}
          {isOverLimit && (
            <div className="flex items-center gap-2 bg-primary-50 border border-primary-200 rounded-xl px-3 py-2">
              <AlertTriangle className="w-4 h-4 text-primary-500 shrink-0" />
              <p className="text-xs text-primary-700">
                {planned.substitute > 0
                  ? `대체휴가(${planned.substitute}일)를 쓰고도 잔여 연차(${remainingDays}일)를 초과합니다. 신청 일수를 줄여주세요.`
                  : `잔여 연차(${remainingDays}일)를 초과합니다. 신청 일수를 줄여주세요.`}
              </p>
            </div>
          )}

          {/* 같은 날짜 중복 신청 경고 */}
          {duplicateNotice}
        </div>

        {/* 사유 */}
        <div className="bg-white rounded-2xl border border-dark-100 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-4">
          <label className="text-sm font-semibold text-dark-700 mb-2 block">
            사유 {!isOther && <span className="text-primary-500">*</span>}
            {isOther && <span className="text-dark-300 text-xs font-normal ml-1">(선택)</span>}
          </label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="연차 사유를 입력하세요"
            rows={3}
            className={`${inputClass} resize-none`}
            required
          />
          <p className="text-xs text-dark-300 mt-1">{reason.length}자</p>
        </div>

        {/* 잔여 일수 요약 */}
        <div className="bg-dark-50 rounded-xl px-4 py-3 flex justify-between items-center">
          <span className="text-xs text-dark-500">신청 후 잔여 연차</span>
          <span className={`text-sm font-bold ${isOverLimit ? 'text-primary-600' : 'text-dark-800'}`}>
            {remainingDays - planned.annual}일
          </span>
        </div>

        {/* 제출 */}
        <button
          type="submit"
          disabled={!canSubmit || submitting}
          className="w-full py-3.5 text-sm font-bold text-white bg-primary-500 rounded-2xl hover:bg-primary-500 active:bg-primary-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          {submitting ? '신청 중...' : '연차 신청하기'}
        </button>
      </form>

      {/* 제출 확인 팝업 */}
      {confirmOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 px-4">
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-dark-100">
              <h3 className="text-base font-bold text-dark-900">연차 신청 확인</h3>
              <p className="text-xs text-dark-400 mt-0.5">아래 내용을 확인 후 신청해주세요</p>
            </div>
            <div className="px-5 py-4 space-y-3">
              {duplicateNotice}
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">연차 유형</span>
                <span className="text-sm font-semibold text-dark-800">
                  {isOther ? otherSubType : LEAVE_TYPE_LABEL[leaveType]}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">시작일</span>
                <span className="text-sm font-semibold text-dark-800">{startDate}</span>
              </div>
              {!isHalfDay && (endDate || startDate) && (
                <div className="flex justify-between">
                  <span className="text-xs text-dark-400">종료일</span>
                  <span className="text-sm font-semibold text-dark-800">{endDate || startDate}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">신청 일수</span>
                <span className="text-sm font-bold text-primary-600">{calculatedDays}일</span>
              </div>
              {planned.substitute > 0 && (
                <div className="flex justify-between">
                  <span className="text-xs text-dark-400">차감 예정</span>
                  <span className="text-sm font-semibold text-primary-700">
                    대체휴가 {planned.substitute}일{planned.annual > 0 ? ` + 연차 ${planned.annual}일` : ''}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">신청 후 잔여 연차</span>
                <span className="text-sm font-semibold text-dark-800">{remainingDays - planned.annual}일</span>
              </div>
              {reason.trim() && (
                <div className="flex justify-between">
                  <span className="text-xs text-dark-400">사유</span>
                  <span className="text-sm text-dark-600 text-right max-w-[60%]">{reason}</span>
                </div>
              )}
            </div>
            <div className="flex gap-2 px-5 py-4 border-t border-dark-100">
              <button
                onClick={() => setConfirmOpen(false)}
                className="flex-1 py-2.5 text-sm font-semibold text-dark-500 bg-dark-50 rounded-xl hover:bg-dark-100 transition-colors"
              >
                취소
              </button>
              <button
                onClick={handleSubmit}
                disabled={submitting}
                className="flex-1 py-2.5 text-sm font-bold text-white bg-primary-500 rounded-xl hover:bg-primary-600 disabled:opacity-50 transition-colors"
              >
                {submitting ? '신청 중...' : duplicates.length > 0 ? '그래도 신청' : '신청하기'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
