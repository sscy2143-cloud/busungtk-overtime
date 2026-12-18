import { useState, useMemo, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AlertTriangle, Users, Calendar, Clock, Info, ChevronDown } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import { OVERTIME_TYPE_LABEL, REQUEST_STATUS_LABEL } from '../types'
import type { OvertimeType, RequestStatus } from '../types'
import { sameDayOvertime, ACTIVE_STATUSES, type OvertimeLikeReq } from '../utils/duplicate-request'
import { GroupMemberSelect } from '../components/overtime/GroupMemberSelect'
import { WeeklyGauge } from '../components/overtime/WeeklyGauge'
import { TripRequestHint } from './trip/TripRequestHint'
import { TripConnected } from './trip/TripConnected'
import { parseWorkKind, tripScreenOpen, type WorkKind } from './trip/trip-glue'
import { WorkKindPicker } from './trip/WorkKindPicker'
import { EmployeeTripScreen } from '../features/trip/screens'
import {
  calculateOvertimeBreakdown,
  isHolidayDate,
  getHolidayName,
  formatMinutes,
} from '../utils/overtime-calc'

/**
 * 연장근무 신청. 출장 코드 스위치가 켜져 있으면 맨 위에서 근무 장소(사무실·외부 현장·출장)를 고른다.
 *  - 사무실·외부 현장 → 기존 야근 양식 그대로 (저장·계산·승인 로직 변경 없음, 외부 현장은 출장수당 대상 아님)
 *  - 출장 → 출장수당 양식 (별도 저장·서버 계산·대표 검토, 급여 반영 OFF)
 * 스위치가 꺼져 있으면 예전 화면과 똑같다.
 */
export function RequestPage() {
  const [params, setParams] = useSearchParams()
  if (!tripScreenOpen('employeeForm')) return <OvertimeRequestForm />
  const kind = parseWorkKind(params.get('type'))
  const pick = (k: WorkKind) => setParams(k === 'office' ? {} : { type: k }, { replace: true })
  return (
    <div className="pb-24">
      <div className="max-w-lg mx-auto px-4 pt-6">
        <h1 className="text-xl font-bold text-dark-900 mb-4">연장근무 신청</h1>
        <WorkKindPicker value={kind} onChange={pick} />
      </div>
      {kind === 'trip'
        ? <TripConnected><EmployeeTripScreen startAt="list" /></TripConnected>
        : <OvertimeRequestForm key={kind} embedded />}
    </div>
  )
}

function OvertimeRequestForm({ embedded = false }: { embedded?: boolean }) {
  const { employee } = useAuth()
  const navigate = useNavigate()

  const [currentWeeklyHours, setCurrentWeeklyHours] = useState(0)

  useEffect(() => {
    if (!employee?.id) return
    async function fetchWeeklyHours() {
      const now = new Date()
      const day = now.getDay()
      const monday = new Date(now)
      monday.setDate(now.getDate() - (day === 0 ? 6 : day - 1))
      const sunday = new Date(monday)
      sunday.setDate(monday.getDate() + 6)
      const weekStart = monday.toISOString().split('T')[0]
      const weekEnd = sunday.toISOString().split('T')[0]

      const { data } = await supabase
        .from('overtime_requests')
        .select('planned_start, planned_end')
        .eq('employee_id', employee!.id)
        .eq('status', 'approved')
        .gte('date', weekStart)
        .lte('date', weekEnd)

      if (data) {
        let total = 0
        for (const row of data) {
          const [sh, sm] = row.planned_start.split(':').map(Number)
          const [eh, em] = row.planned_end.split(':').map(Number)
          let mins = (eh * 60 + em) - (sh * 60 + sm)
          if (mins < 0) mins += 24 * 60
          total += mins / 60
        }
        setCurrentWeeklyHours(total)
      }
    }
    fetchWeeklyHours()
  }, [employee?.id])

  // 같은 근무일로 또 제출하는지 보려고, 아직 살아 있는 내 신청(대기·1차 승인·승인)을 불러 둔다
  const [activeOts, setActiveOts] = useState<(OvertimeLikeReq & { type: OvertimeType })[]>([])
  useEffect(() => {
    if (!employee?.id) return
    supabase
      .from('overtime_requests')
      .select('id, date, planned_start, planned_end, status, type')
      .eq('employee_id', employee.id)
      .in('status', ACTIVE_STATUSES)
      .then(({ data }) => { if (data) setActiveOts(data as (OvertimeLikeReq & { type: OvertimeType })[]) })
  }, [employee?.id])

  const timeOptions = useMemo(() => {
    const opts: string[] = []
    for (let h = 0; h < 24; h++) {
      for (const m of [0, 30]) {
        opts.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`)
      }
    }
    return opts
  }, [])

  const today = new Date().toISOString().split('T')[0]
  const [date, setDate] = useState(today)
  const [startTime, setStartTime] = useState('')
  const [endTime, setEndTime] = useState('')
  const [reason, setReason] = useState('')
  const [siteName, setSiteName] = useState('')
  const [workDetails, setWorkDetails] = useState('')
  const [workCategory, setWorkCategory] = useState('')
  const [forceHoliday, setForceHoliday] = useState(false)
  const [groupOpen, setGroupOpen] = useState(false)
  const [groupIds, setGroupIds] = useState<string[]>([])
  const [allEmployees, setAllEmployees] = useState<{ id: string; name: string; department: string }[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [toast, setToast] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)

  useEffect(() => {
    async function fetchEmployees() {
      // D14: 직원 선택 목록은 이름 목록 뷰(employees_directory, 008a)에서 읽는다 — base 표의 시급·인증 정보는 일반 직원에게 열리지 않는다
      const { data } = await supabase
        .from('employees_directory')
        .select('id, name, department')
        .eq('is_active', true)
        .neq('id', employee?.id ?? '')
        .not('name', 'in', '("이름 테스트","김은숙")')
        .order('name')
      if (data) setAllEmployees(data)
    }
    if (employee?.id) fetchEmployees()
  }, [employee?.id])

  const autoHoliday = date ? isHolidayDate(date) : false
  const holidayName = date ? getHolidayName(date) : null
  const effectiveHoliday = autoHoliday || forceHoliday

  const breakdown = useMemo(() => {
    if (!date || !startTime || !endTime) return null
    return calculateOvertimeBreakdown(date, startTime, endTime, forceHoliday)
  }, [date, startTime, endTime, forceHoliday])

  const isOverWeekly = currentWeeklyHours >= 12

  // 같은 근무일에 이미 낸 신청 (막지는 않고 경고만, 시간이 겹치면 더 강하게)
  const sameDay = sameDayOvertime(activeOts, date, startTime, endTime)
  const timeOverlap = sameDay.some((x) => x.timeOverlap)
  const duplicateNotice = sameDay.length > 0 && (
    <div role="alert" className="mt-2 bg-warning-50 border border-warning-200 rounded-xl px-3 py-2 space-y-1">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-warning-700">
        <AlertTriangle size={15} className="shrink-0" />
        {timeOverlap ? '같은 날짜·시간에 이미 제출한 연장근무가 있습니다' : '같은 날짜에 이미 제출한 연장근무가 있습니다'}
      </p>
      <ul className="pl-6 list-disc text-xs text-warning-700 space-y-0.5">
        {sameDay.map(({ req, timeOverlap: overlap }) => (
          <li key={req.id}>
            {req.planned_start}~{req.planned_end} {OVERTIME_TYPE_LABEL[req.type]} · {REQUEST_STATUS_LABEL[req.status as RequestStatus] ?? req.status}
            {overlap && <span className="font-semibold"> · 시간 겹침</span>}
          </li>
        ))}
      </ul>
      <p className="text-[11px] text-warning-600">
        {timeOverlap ? '같은 근무를 두 번 제출하면 반려될 수 있어요.' : '다른 시간대 근무라면 그대로 제출해도 됩니다.'}
      </p>
    </div>
  )

  function showToast() {
    setToast(true)
    setTimeout(() => setToast(false), 2500)
  }

  function handleConfirm(e: React.FormEvent) {
    e.preventDefault()
    if (!date || !startTime || !endTime || !siteName.trim() || !workDetails.trim() || !workCategory || !breakdown) return
    setConfirmOpen(true)
  }

  async function handleSubmit() {
    if (!date || !startTime || !endTime || !siteName.trim() || !workDetails.trim() || !workCategory || !breakdown) return
    setConfirmOpen(false)
    setSubmitting(true)

    const groupId = groupIds.length > 0 ? crypto.randomUUID() : null

    const baseRecord = {
      type: breakdown.primaryType,
      date,
      planned_start: startTime,
      planned_end: endTime,
      reason: reason.trim(),
      site_name: siteName.trim() || null,
      work_details: workDetails.trim() || null,
      work_category: workCategory,
      is_retroactive: true,
      created_by: employee?.id ?? '',
      group_id: groupId,
    }

    const records = [
      { ...baseRecord, employee_id: employee?.id ?? '' },
      ...groupIds.map(id => ({ ...baseRecord, employee_id: id })),
    ]

    const { error } = await supabase.from('overtime_requests').insert(records)

    if (error) {
      void error
      setSubmitting(false)
      return
    }

    // 카카오 알림톡 발송 (실패해도 신청은 완료)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      await fetch('/api/notify-kakao', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({
          type: 'overtime',
          employeeName: employee?.name ?? '직원',
          date,
          startTime,
          endTime,
          reason: [workCategory, siteName.trim(), workDetails.trim(), reason.trim()]
            .filter(Boolean)
            .join(' · '),
        }),
      })
    } catch { /* 알림 실패해도 신청은 완료 */ }

    setSubmitting(false)
    showToast()
    setTimeout(() => navigate('/requests'), 800)
  }

  const inputClass = "w-full px-3 py-2.5 text-sm border border-dark-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-primary-400 transition-colors"
  const labelClass = "block text-sm font-semibold text-dark-700 mb-1.5"

  return (
    <div className={embedded ? 'max-w-lg mx-auto px-4 pb-24' : 'max-w-lg mx-auto px-4 py-6 pb-24'}>
      {!embedded && <h1 className="text-xl font-bold text-dark-900 mb-6">야근 제출</h1>}

      {/* 주간 게이지 */}
      <div data-tour="overtime-gauge" className="mb-6">
        <WeeklyGauge currentHours={currentWeeklyHours} />
      </div>

      {/* 주간 연장근무 한도 경고 (관리자만 표시) */}
      {isOverWeekly && (employee?.role === 'admin' || employee?.role === 'manager') && (
        <div className="flex items-start gap-2 bg-primary-50 border border-primary-200 rounded-xl px-4 py-3 mb-6 text-sm text-primary-700">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          <span>이번 주 연장근무가 <strong>12시간</strong>을 초과했습니다. 한도를 확인하세요.</span>
        </div>
      )}

      <form onSubmit={handleConfirm} className="space-y-5">
        {/* 날짜 */}
        <div>
          <label className={labelClass}>
            <span className="flex items-center gap-1.5">
              <Calendar size={15} className="text-primary-500" />
              근무 날짜
            </span>
          </label>
          <input
            type="date"
            value={date}
            max={today}
            onChange={(e) => {
              setDate(e.target.value)
              setForceHoliday(false)
            }}
            required
            className={inputClass}
          />

          {date && (autoHoliday || forceHoliday) && (
            <div className="flex items-center gap-1.5 mt-2 px-3 py-1.5 bg-primary-50 border border-primary-200 rounded-lg">
              <span className="text-xs font-medium text-primary-700">
                {holidayName ? `${holidayName} (휴일근로 적용)` : '휴일근로 적용'}
              </span>
            </div>
          )}

          {/* 출장수당 안내 — 코드 스위치 OFF 면 아무것도 그리지 않는다 */}
          <div className="mt-2"><TripRequestHint date={date} /></div>

          {date && !autoHoliday && (
            <label className="flex items-center gap-2 mt-2 cursor-pointer">
              <input
                type="checkbox"
                checked={forceHoliday}
                onChange={(e) => setForceHoliday(e.target.checked)}
                className="w-4 h-4 rounded border-dark-300 text-primary-500 focus:ring-primary-400"
              />
              <span className="text-xs text-dark-400">공휴일/임시공휴일로 지정</span>
            </label>
          )}

          {/* 같은 날짜 중복 제출 경고 */}
          {duplicateNotice}
        </div>

        {/* 야간근로 유형 */}
        <div>
          <label className={labelClass}>
            야간근로 유형 <span className="text-primary-500">*</span>
          </label>
          <div className="relative">
            <select
              value={workCategory}
              onChange={(e) => setWorkCategory(e.target.value)}
              required
              className={`${inputClass} appearance-none pr-8`}
            >
              <option value="">야간근로 유형을 선택하세요</option>
              <option value="점검/유지보수">점검/유지보수</option>
              <option value="긴급출동">긴급출동</option>
              <option value="납품/설치">납품/설치</option>
              <option value="AS건">AS건</option>
              <option value="시공건">시공건</option>
              <option value="설계건">설계건</option>
              <option value="기타">기타</option>
            </select>
            <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-dark-300 pointer-events-none" />
          </div>
        </div>

        {/* 시간 */}
        <div>
          <label className={labelClass}>
            <span className="flex items-center gap-1.5">
              <Clock size={15} className="text-primary-500" />
              근무 시간
            </span>
          </label>
          <p className="text-xs text-dark-400 mt-1 mb-3">휴게시간을 반영하여 정규 근무 이후 연장근무를 시작한 시각과 종료한 시각을 입력하세요.</p>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-dark-400 mb-1 block">시작</label>
              <select
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                required
                className={inputClass}
              >
                <option value="">선택</option>
                {timeOptions.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-dark-400 mb-1 block">종료</label>
              <select
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                required
                className={inputClass}
              >
                <option value="">선택</option>
                {timeOptions.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* 자동 분류 결과 */}
        {breakdown && breakdown.totalMinutes > 0 && (
          <div className="bg-dark-50 rounded-2xl border border-dark-100 p-4 space-y-3">
            <div className="flex items-center gap-1.5">
              <Info size={14} className="text-primary-500" />
              <span className="text-sm font-semibold text-dark-700">자동 분류 결과</span>
            </div>

            <div className="flex items-center gap-2 text-xs text-dark-500 mb-1">
              <span>총 {formatMinutes(breakdown.totalMinutes)}</span>
              <span className="text-dark-200">|</span>
              <span className={`font-medium px-2 py-0.5 rounded-full ${
                effectiveHoliday ? 'bg-primary-100 text-primary-700' : 'bg-dark-100 text-dark-700'
              }`}>
                {effectiveHoliday ? '휴일' : '평일'}
              </span>
              <span className="font-medium text-dark-600">
                {OVERTIME_TYPE_LABEL[breakdown.primaryType]}
              </span>
            </div>

            <div className="space-y-1.5">
              {breakdown.payItems.map((item, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between bg-white rounded-xl px-3 py-2 border border-dark-100"
                >
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${
                      item.multiplier >= 2.0 ? 'bg-dark-800' : 'bg-primary-500'
                    }`} />
                    <span className="text-sm text-dark-700">{item.label}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-medium text-dark-900">
                      {formatMinutes(item.minutes)}
                    </span>
                    <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${
                      item.multiplier >= 2.0 ? 'bg-dark-100 text-dark-800' : 'bg-primary-50 text-primary-700'
                    }`}>
                      x{item.multiplier}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 현장명 */}
        <div>
          <label className={labelClass}>
            현장명 <span className="text-primary-500">*</span>
          </label>
          <input
            type="text"
            value={siteName}
            onChange={(e) => setSiteName(e.target.value)}
            placeholder="현장명을 입력하세요 (예: 폴라리스 홀, R5)"
            required
            className={inputClass}
          />
        </div>

        {/* 작업내용 */}
        <div>
          <label className={labelClass}>
            내용 <span className="text-primary-500">*</span>
          </label>
          <input
            type="text"
            value={workDetails}
            onChange={(e) => setWorkDetails(e.target.value)}
            placeholder="내용을 입력하세요 (예: 워크인냉장고 콤프 교체)"
            required
            className={inputClass}
          />
        </div>

        {/* 기타 */}
        <div>
          <label className={labelClass}>기타</label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            placeholder="추가 메모가 있으면 입력하세요"
            className={`${inputClass} resize-none`}
          />
        </div>

        {/* 그룹 제출 */}
        <div>
          <button
            type="button"
            onClick={() => setGroupOpen((v) => !v)}
            className="flex items-center gap-2 text-sm font-semibold text-primary-500"
          >
            <Users size={16} />
            함께 근무한 직원 추가
            {groupIds.length > 0 && (
              <span className="ml-1 px-1.5 py-0.5 bg-primary-50 text-primary-600 text-xs rounded-full font-bold">
                {groupIds.length}명
              </span>
            )}
          </button>

          {groupOpen && (
            <div className="mt-3">
              <GroupMemberSelect
                selectedIds={groupIds}
                onSelect={setGroupIds}
                employees={allEmployees}
              />
            </div>
          )}
        </div>

        {/* 제출 버튼 */}
        <button
          type="submit"
          disabled={submitting || !breakdown || breakdown.totalMinutes <= 0 || !workCategory || !siteName.trim() || !workDetails.trim()}
          className="w-full py-3.5 bg-primary-500 text-white font-bold rounded-xl hover:bg-primary-500 disabled:opacity-50 transition-colors mt-2"
        >
          {submitting ? '제출 중...' : '제출하기'}
        </button>
      </form>

      {/* 제출 확인 팝업 */}
      {confirmOpen && breakdown && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 px-4">
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-dark-100">
              <h3 className="text-base font-bold text-dark-900">신청 내용 확인</h3>
              <p className="text-xs text-dark-400 mt-0.5">아래 내용을 확인 후 제출해주세요</p>
            </div>
            <div className="px-5 py-4 space-y-3">
              {duplicateNotice}
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">근무 날짜</span>
                <span className="text-sm font-semibold text-dark-800">{date}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">근무 유형</span>
                <span className="text-sm font-semibold text-dark-800">{OVERTIME_TYPE_LABEL[breakdown.primaryType]}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">야간근로 유형</span>
                <span className="text-sm font-semibold text-dark-800">{workCategory}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">근무 시간</span>
                <span className="text-sm font-semibold text-dark-800">{startTime} ~ {endTime} ({formatMinutes(breakdown.totalMinutes)})</span>
              </div>
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">현장명</span>
                <span className="text-sm font-semibold text-dark-800">{siteName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-xs text-dark-400">작업 내용</span>
                <span className="text-sm font-semibold text-dark-800 text-right max-w-[60%]">{workDetails}</span>
              </div>
              {reason.trim() && (
                <div className="flex justify-between">
                  <span className="text-xs text-dark-400">기타</span>
                  <span className="text-sm text-dark-600 text-right max-w-[60%]">{reason}</span>
                </div>
              )}
              {groupIds.length > 0 && (
                <div className="flex justify-between">
                  <span className="text-xs text-dark-400">함께 근무</span>
                  <span className="text-sm font-semibold text-primary-600">{groupIds.length}명</span>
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
                {submitting ? '제출 중...' : sameDay.length > 0 ? '그래도 제출' : '제출하기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 토스트 */}
      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-dark-900 text-white text-sm px-5 py-3 rounded-full shadow-lg z-50">
          제출이 완료되었습니다
        </div>
      )}
    </div>
  )
}
