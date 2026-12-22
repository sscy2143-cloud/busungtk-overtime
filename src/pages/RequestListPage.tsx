import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { Plus, ChevronLeft, ChevronRight, Calendar, X, Search } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import type { OvertimeRequest, OvertimeType } from '../types'
import { OVERTIME_TYPE_LABEL } from '../types'
import { StatusBadge } from '../components/common/StatusBadge'
import {
  applyOtFilter, matchOtStatus, sortOtRows, otActiveCount, categoriesIn, calcHours,
  DEFAULT_OT_FILTER, OT_SORT_LABEL, COMP_LABEL,
  type OvertimeListFilter, type OtStatusFilter, type CompFilter,
} from '../utils/overtime-list-filter'
import { canCancelOvertime, isCancelLocked, overtimeBadgeLabel } from '../utils/overtime-cancel'
import { PERIOD_LABEL, periodRange, rangeText, monthLabel, shiftMonth, ym } from '../utils/list-period'
import {
  PeriodControl, SortSelect, AdvancedToggle, FilterRow, Segmented, MultiChips, ActiveChips, type ActiveChip,
} from '../components/common/ListFilter'

const TODAY = new Date().toISOString().split('T')[0]
const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일']

function getWeekRange() {
  const now = new Date()
  const day = now.getDay()
  const monday = new Date(now)
  monday.setDate(now.getDate() - (day === 0 ? 6 : day - 1))
  const sunday = new Date(monday)
  sunday.setDate(monday.getDate() + 6)
  return { start: monday.toISOString().split('T')[0], end: sunday.toISOString().split('T')[0] }
}

function formatDate(d: string) {
  const dt = new Date(d)
  return `${dt.getMonth() + 1}/${dt.getDate()}(${['일','월','화','수','목','금','토'][dt.getDay()]})`
}

const TYPE_COLOR: Record<string, string> = {
  extended: 'bg-primary-100 text-primary-700',
  night: 'bg-dark-100 text-dark-700',
  holiday: 'bg-primary-100 text-primary-700',
}

const STATUS_TABS: { key: OtStatusFilter; label: string }[] = [
  { key: 'all', label: '전체' },
  { key: 'pending', label: '대기중' },
  { key: 'approved', label: '승인' },
  { key: 'rejected', label: '반려' },
  { key: 'cancel_requested', label: '취소요청' },
  { key: 'cancelled', label: '취소 완료' },
]

/** 관리자가 근무시간을 고친 건인지 (adjusted_by 는 타입에 없는 칼럼이라 따로 읽는다) */
const adjustedBy = (r: OvertimeRequest) => (r as OvertimeRequest & { adjusted_by?: string | null }).adjusted_by ?? null

export function RequestListPage() {
  const navigate = useNavigate()
  const { employee } = useAuth()
  const now = new Date()

  const [requests, setRequests] = useState<OvertimeRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [statusTab, setStatusTab] = useState<OtStatusFilter>('all')
  const [detailReq, setDetailReq] = useState<OvertimeRequest | null>(null)
  // 취소 사유 입력창. null 이면 닫힘
  const [cancelReason, setCancelReason] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [showCalendar, setShowCalendar] = useState(false)
  const [listFilter, setListFilter] = useState<OvertimeListFilter>(DEFAULT_OT_FILTER)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [calMonthOwn, setCalMonthOwn] = useState(ym(now))
  // 대체휴무로 처리된 연장근무 신청 id. 불러오지 못하면 null (보상 필터를 숨긴다)
  const [substituteIds, setSubstituteIds] = useState<Set<string> | null>(null)
  const patchFilter = (p: Partial<OvertimeListFilter>) => setListFilter((f) => ({ ...f, ...p }))

  useEffect(() => {
    if (!employee?.id) return
    supabase
      .from('overtime_requests')
      .select('*, approver:employees!overtime_requests_approved_by_fkey(name, role)')
      .eq('employee_id', employee!.id)
      .order('date', { ascending: false })
      .then(({ data }) => {
        if (data) setRequests(data as OvertimeRequest[])
        setLoading(false)
      })
    supabase
      .from('substitute_history')
      .select('related_request_id')
      .eq('employee_id', employee!.id)
      .then(({ data, error }) => {
        if (error || !data) return
        setSubstituteIds(new Set(
          (data as { related_request_id: string | null }[])
            .map((r) => r.related_request_id)
            .filter((id): id is string => !!id),
        ))
      })
  }, [employee?.id])

  function closeDetail() {
    if (cancelling) return
    setDetailReq(null)
    setCancelReason(null)
  }

  // 승인 전 신청의 취소요청 (인사담당자가 확인하면 취소 완료). 조건(본인·대기·미승인) 확인과 이력 저장은 DB 함수가 한 번에 한다
  async function handleCancel() {
    const reason = cancelReason?.trim()
    if (!detailReq || !reason || cancelling) return
    setCancelling(true)
    const { error } = await supabase.rpc('request_overtime_cancel', { p_request_id: detailReq.id, p_reason: reason })
    if (error) alert('취소를 요청하지 못했습니다: ' + error.message)
    // 실패했다면 그사이 승인됐을 수 있으므로, 성공·실패 모두 최신 상태를 다시 읽는다
    const { data } = await supabase
      .from('overtime_requests')
      .select('*, approver:employees!overtime_requests_approved_by_fkey(name, role)')
      .eq('id', detailReq.id)
      .maybeSingle()
    const latest = (data as OvertimeRequest | null)
      ?? (error ? detailReq : { ...detailReq, status: 'cancel_requested' as const, rejection_reason: reason })
    setRequests((prev) => prev.map((r) => (r.id === latest.id ? latest : r)))
    setDetailReq(latest)
    setCancelReason(null)
    setCancelling(false)
  }

  const weekRange = getWeekRange()
  const thisMonthPrefix = TODAY.slice(0, 7)

  const weeklyHours = requests
    .filter(r => r.status === 'approved' && r.date >= weekRange.start && r.date <= weekRange.end)
    .reduce((s, r) => s + calcHours(r.planned_start, r.planned_end), 0)

  const monthlyHours = requests
    .filter(r => r.status === 'approved' && r.date.startsWith(thisMonthPrefix))
    .reduce((s, r) => s + calcHours(r.planned_start, r.planned_end), 0)

  const pendingCount = requests.filter(r => r.status === 'pending' || r.status === 'manager_approved').length

  // 월별로 넘겨 볼 때 가장 늦은 달: 이번 달, 또는 그보다 뒤 날짜로 신청한 건이 있으면 그 달
  const maxMonth = requests.reduce((m, r) => (r.date.slice(0, 7) > m ? r.date.slice(0, 7) : m), ym(now))

  // 상세 필터를 먼저 적용하고, 상태 탭 숫자도 이 기준으로 센다
  const subIds = useMemo(() => substituteIds ?? new Set<string>(), [substituteIds])
  const baseList = useMemo(() => applyOtFilter(requests, listFilter, subIds), [requests, listFilter, subIds])
  const filtered = useMemo(
    () => sortOtRows(baseList.filter(r => matchOtStatus(r, statusTab)), listFilter.sort),
    [baseList, statusTab, listFilter.sort],
  )
  const approvedBase = baseList.filter(r => r.status === 'approved')
  const approvedHours = approvedBase.reduce((s, r) => s + calcHours(r.planned_start, r.planned_end), 0)
  const substituteHours = approvedBase.filter(r => subIds.has(r.id)).reduce((s, r) => s + calcHours(r.planned_start, r.planned_end), 0)
  const categories = categoriesIn(requests)
  const filterCount = otActiveCount(listFilter)
  const resetFilter = () => setListFilter({ ...DEFAULT_OT_FILTER, sort: listFilter.sort })

  // 적용 중인 조건을 칩으로 보여주고, 칩마다 그 조건만 풀 수 있게 한다
  const activeChips: ActiveChip[] = []
  if (listFilter.period !== 'month' || listFilter.month !== ym(now)) {
    const label = listFilter.period === 'custom' ? rangeText(periodRange(listFilter))
      : listFilter.period === 'month' && listFilter.month ? monthLabel(listFilter.month)
      : PERIOD_LABEL[listFilter.period]
    activeChips.push({ key: 'period', label, clear: () => patchFilter({ period: 'month', month: ym(now), from: '', to: '' }) })
  }
  if (listFilter.basis !== 'work') activeChips.push({ key: 'basis', label: '신청일 기준', clear: () => patchFilter({ basis: 'work' }) })
  listFilter.types.forEach((t) => activeChips.push({ key: `type-${t}`, label: OVERTIME_TYPE_LABEL[t], clear: () => patchFilter({ types: listFilter.types.filter((x) => x !== t) }) }))
  listFilter.categories.forEach((c) => activeChips.push({ key: `cat-${c}`, label: c, clear: () => patchFilter({ categories: listFilter.categories.filter((x) => x !== c) }) }))
  if (listFilter.comp !== 'all') activeChips.push({ key: 'comp', label: COMP_LABEL[listFilter.comp], clear: () => patchFilter({ comp: 'all' }) })
  if (listFilter.adjustedOnly) activeChips.push({ key: 'adj', label: '시간 변경된 건', clear: () => patchFilter({ adjustedOnly: false }) })
  if (listFilter.keyword.trim()) activeChips.push({ key: 'kw', label: `"${listFilter.keyword.trim()}"`, clear: () => patchFilter({ keyword: '' }) })

  // 캘린더: 월별로 보고 있으면 그 달을 따라가고, 아니면 캘린더만 따로 넘긴다
  const calMonth = listFilter.period === 'month' && listFilter.month ? listFilter.month : calMonthOwn
  const [calYear, calMon] = calMonth.split('-').map(Number)
  function moveCalendar(delta: number) {
    const next = shiftMonth(calMonth, delta)
    if (listFilter.period === 'month') patchFilter({ month: next })
    else setCalMonthOwn(next)
  }

  const dayHoursMap = useMemo(() => {
    const map = new Map<string, { hours: number; reqs: OvertimeRequest[] }>()
    requests
      .filter(r => r.status === 'approved' && r.date.startsWith(calMonth))
      .forEach(r => {
        const h = calcHours(r.planned_start, r.planned_end)
        const existing = map.get(r.date)
        if (existing) { existing.hours += h; existing.reqs.push(r) }
        else map.set(r.date, { hours: h, reqs: [r] })
      })
    return map
  }, [requests, calMonth])

  const calDays = useMemo(() => {
    const firstDay = new Date(calYear, calMon - 1, 1).getDay()
    const offset = firstDay === 0 ? 6 : firstDay - 1
    const lastDate = new Date(calYear, calMon, 0).getDate()
    const cells: (number | null)[] = Array(offset).fill(null)
    for (let d = 1; d <= lastDate; d++) cells.push(d)
    return cells
  }, [calYear, calMon])

  function dayKey(d: number) {
    return `${calMonth}-${String(d).padStart(2, '0')}`
  }

  if (loading) return <div className="flex items-center justify-center py-20"><p className="text-sm text-dark-400">불러오는 중...</p></div>

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      {/* 헤더 */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-xl font-bold text-dark-900">연장근무 현황</h1>
          <p className="text-sm text-dark-400 mt-0.5">
            {now.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}
          </p>
        </div>
        <button
          onClick={() => navigate('/request')}
          className="flex items-center gap-1.5 px-4 py-2 bg-primary-500 text-white text-sm font-semibold rounded-lg hover:bg-primary-600 transition-colors"
        >
          <Plus size={16} />
          연장근무 신청
        </button>
      </div>

      {/* 요약 띠 */}
      <div data-tour="work-summary" className="bg-white rounded-xl border border-dark-200 flex divide-x divide-dark-100 overflow-hidden">
        <div className="flex-1 px-5 py-3.5">
          <p className="text-xs text-dark-400 mb-0.5">금주 연장</p>
          <p className="text-lg font-bold text-primary-600">{weeklyHours.toFixed(1)}h</p>
        </div>
        <div className="flex-1 px-5 py-3.5">
          <p className="text-xs text-dark-400 mb-0.5">이번달 연장</p>
          <p className="text-lg font-bold text-primary-600">{monthlyHours.toFixed(1)}h</p>
        </div>
        <div className="flex-1 px-5 py-3.5">
          <p className="text-xs text-dark-400 mb-0.5">승인 대기</p>
          <p className="text-lg font-bold text-warning-600">{pendingCount}건</p>
        </div>
        <div className="flex-1 px-5 py-3.5">
          <p className="text-xs text-dark-400 mb-0.5">전체 신청</p>
          <p className="text-lg font-bold text-dark-700">{requests.length}건</p>
        </div>
      </div>

      {/* 조회 조건 */}
      <div className="bg-white rounded-xl border border-dark-200 px-4 py-3">
        <div className="flex items-center gap-2 flex-wrap">
          <PeriodControl value={listFilter} onChange={patchFilter} maxMonth={maxMonth} />
          <SortSelect value={listFilter.sort} labels={OT_SORT_LABEL} onChange={(sort) => patchFilter({ sort })} />
          <AdvancedToggle open={showAdvanced} count={filterCount} onClick={() => setShowAdvanced((v) => !v)} />
          <button
            onClick={() => setShowCalendar(v => !v)}
            className={`ml-auto flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${showCalendar ? 'bg-primary-100 text-primary-700' : 'text-dark-400 bg-dark-50 hover:bg-dark-100 hover:text-dark-600'}`}
          >
            <Calendar size={14} />
            캘린더
          </button>
        </div>

        {/* 상세 필터 패널 */}
        {showAdvanced && (
          <div className="mt-2 p-3 bg-dark-50 rounded-xl space-y-3">
            <FilterRow label="기준일">
              <Segmented
                value={listFilter.basis}
                options={[{ key: 'work', label: '근무일' }, { key: 'request', label: '신청일' }]}
                onChange={(basis) => patchFilter({ basis })}
              />
            </FilterRow>
            <FilterRow label="유형" hint="여러 개 선택">
              <MultiChips
                value={listFilter.types}
                options={(Object.keys(OVERTIME_TYPE_LABEL) as OvertimeType[]).map((t) => ({ key: t, label: OVERTIME_TYPE_LABEL[t] }))}
                onChange={(types) => patchFilter({ types })}
              />
            </FilterRow>
            {categories.length > 0 && (
              <FilterRow label="야간근로 유형" hint="여러 개 선택">
                <MultiChips
                  value={listFilter.categories}
                  options={categories.map((c) => ({ key: c, label: c }))}
                  onChange={(cats) => patchFilter({ categories: cats })}
                />
              </FilterRow>
            )}
            {substituteIds && (
              <FilterRow label="보상">
                <Segmented
                  value={listFilter.comp}
                  options={(Object.keys(COMP_LABEL) as CompFilter[]).map((k) => ({ key: k, label: COMP_LABEL[k] }))}
                  onChange={(comp) => patchFilter({ comp })}
                />
              </FilterRow>
            )}
            <FilterRow label="근무시간">
              <Segmented
                value={listFilter.adjustedOnly ? 'adjusted' : 'all'}
                options={[{ key: 'all', label: '전체' }, { key: 'adjusted', label: '변경된 건만' }]}
                onChange={(k) => patchFilter({ adjustedOnly: k === 'adjusted' })}
              />
            </FilterRow>
            <FilterRow label="검색">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-dark-300 absolute left-2 top-1/2 -translate-y-1/2" />
                <input type="search" value={listFilter.keyword} placeholder="현장명·작업내용·사유로 찾기"
                  onChange={(e) => patchFilter({ keyword: e.target.value })} aria-label="현장명·작업내용·사유 검색"
                  className="w-full sm:w-64 pl-7 pr-2 py-1 text-xs bg-white border border-dark-200 rounded-lg" />
              </div>
            </FilterRow>
          </div>
        )}

        {/* 적용 중인 조건 */}
        <ActiveChips chips={activeChips} onReset={resetFilter} />

        <p className="text-[11px] text-dark-400 mt-2">
          {rangeText(periodRange(listFilter))}
          {' · '}{baseList.length}건 · 승인 <span className="font-semibold text-dark-600">{approvedHours.toFixed(1)}h</span>
          {substituteHours > 0 && <> (대체휴무 {substituteHours.toFixed(1)}h 포함)</>}
        </p>
      </div>

      {/* 상태 탭 */}
      <div className="flex gap-2 flex-wrap">
        {STATUS_TABS.map(tab => {
          const count = baseList.filter(r => matchOtStatus(r, tab.key)).length
          return (
            <button
              key={tab.key}
              onClick={() => setStatusTab(tab.key)}
              className={`px-3 py-1.5 text-sm font-medium rounded-full border transition-colors ${
                statusTab === tab.key
                  ? 'bg-primary-500 text-white border-primary-600'
                  : 'bg-white text-dark-500 border-dark-200 hover:border-dark-300'
              }`}
            >
              {tab.label}
              <span className={`ml-1.5 text-xs ${statusTab === tab.key ? 'text-primary-200' : 'text-dark-400'}`}>{count}</span>
            </button>
          )
        })}
      </div>

      {/* 캘린더 */}
      {showCalendar && (
        <div className="bg-white rounded-xl border border-dark-200 p-4">
          <div className="flex items-center justify-between mb-2">
            <button onClick={() => moveCalendar(-1)} aria-label="캘린더 이전 달" className="p-1 rounded hover:bg-dark-100">
              <ChevronLeft size={16} className="text-dark-500" />
            </button>
            <span className="text-sm font-semibold text-dark-800">{monthLabel(calMonth)} · 승인 기준</span>
            <button onClick={() => moveCalendar(1)} aria-label="캘린더 다음 달" className="p-1 rounded hover:bg-dark-100">
              <ChevronRight size={16} className="text-dark-500" />
            </button>
          </div>
          <div className="grid grid-cols-7 mb-1">
            {WEEKDAYS.map(d => (
              <div key={d} className={`text-center text-xs font-medium py-1 ${d === '토' ? 'text-dark-400' : d === '일' ? 'text-primary-400' : 'text-dark-400'}`}>
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {calDays.map((d, i) => {
              if (!d) return <div key={`empty-${i}`} />
              const dk = dayKey(d)
              const info = dayHoursMap.get(dk)
              const isToday = dk === TODAY
              const colIndex = i % 7
              return (
                <div
                  key={dk}
                  className={`min-h-[48px] rounded-lg p-1 flex flex-col ${isToday ? 'bg-primary-50 border border-primary-200' : 'hover:bg-dark-50'}`}
                >
                  <span className={`text-xs mb-0.5 ${isToday ? 'font-bold text-primary-700' : colIndex === 5 ? 'text-dark-400' : colIndex === 6 ? 'text-primary-400' : 'text-dark-500'}`}>
                    {d}
                  </span>
                  {info && (
                    <span className="text-xs font-semibold text-primary-600 bg-primary-100 rounded px-1 py-0.5 text-center">
                      {info.hours.toFixed(1)}h
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* 테이블 */}
      {filtered.length === 0 ? (
        <div className="bg-white rounded-xl border border-dark-200 py-16 text-center">
          <p className="text-sm text-dark-400">조건에 맞는 내역이 없습니다</p>
          {filterCount > 0 && (
            <button onClick={resetFilter} className="mt-2 text-xs text-primary-600 hover:underline">필터 초기화</button>
          )}
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-dark-200 overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-dark-50 border-b border-dark-200">
                <th className="px-3 py-2.5 text-center text-xs font-semibold text-dark-400 w-10">번호</th>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-dark-500 whitespace-nowrap">날짜</th>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-dark-500">유형</th>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-dark-500 whitespace-nowrap">근무시간</th>
                <th className="px-3 py-2.5 text-center text-xs font-semibold text-dark-500 whitespace-nowrap">시간</th>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-dark-500 hidden sm:table-cell">현장</th>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-dark-500 hidden md:table-cell">사유</th>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-dark-500 hidden lg:table-cell">기타</th>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-dark-500">상태</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((req, idx) => (
                <tr
                  key={req.id}
                  onClick={() => setDetailReq(req)}
                  className={`border-b border-dark-100 last:border-0 cursor-pointer transition-colors ${idx % 2 === 1 ? 'bg-dark-50/50' : 'bg-white'} hover:bg-primary-50/40`}
                >
                  <td className="px-3 py-2.5 text-center text-xs font-bold text-dark-300">{idx + 1}</td>
                  <td className="px-3 py-2.5 text-xs text-dark-700 whitespace-nowrap">{formatDate(req.date)}</td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className={`text-xs font-medium px-1.5 py-0.5 rounded-md whitespace-nowrap ${TYPE_COLOR[req.type]}`}>
                        {OVERTIME_TYPE_LABEL[req.type]}
                      </span>
                      {subIds.has(req.id) && (
                        <span className="text-[10px] font-semibold text-primary-700 bg-primary-50 px-1.5 py-0.5 rounded whitespace-nowrap">대체휴무</span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-dark-600 whitespace-nowrap">
                    {req.planned_start} ~ {req.planned_end}
                    {adjustedBy(req) && <span className="ml-1 text-[10px] font-semibold text-warning-600">변경</span>}
                  </td>
                  <td className="px-3 py-2.5 text-center text-xs font-semibold text-dark-800">
                    {calcHours(req.planned_start, req.planned_end).toFixed(1)}h
                  </td>
                  <td className="px-3 py-2.5 text-xs text-dark-500 hidden sm:table-cell max-w-[100px] truncate">
                    {req.site_name ?? '-'}
                  </td>
                  <td className="px-3 py-2.5 text-xs text-dark-500 hidden md:table-cell max-w-[140px] truncate">
                    {req.reason ?? '-'}
                  </td>
                  <td className="px-3 py-2.5 text-xs text-dark-400 hidden lg:table-cell max-w-[140px] truncate">
                    {req.work_details ?? '-'}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <StatusBadge status={req.status} label={overtimeBadgeLabel(req.status)} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-dark-200 bg-dark-50">
                <td colSpan={4} className="px-3 py-2.5 text-xs font-semibold text-dark-500">
                  총 {filtered.length}건
                </td>
                <td className="px-3 py-2.5 text-center text-sm font-bold text-dark-800">
                  {filtered.filter(r => r.status === 'approved').reduce((s, r) => s + calcHours(r.planned_start, r.planned_end), 0).toFixed(1)}h
                </td>
                <td className="hidden sm:table-cell" />
                <td className="hidden md:table-cell" />
                <td className="hidden lg:table-cell" />
                <td className="px-3 py-2.5 text-xs text-dark-400 whitespace-nowrap">승인 기준</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}


      {/* 상세 팝업 */}
      {detailReq && (() => {
        const req = detailReq
        const hours = calcHours(req.planned_start, req.planned_end).toFixed(1)
        return (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center px-4">
            <div className="absolute inset-0 bg-black/40" onClick={closeDetail} />
            <div className="relative bg-white rounded-2xl w-full max-w-md shadow-xl max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between px-5 py-4 border-b border-dark-100">
                <h3 className="text-base font-bold text-dark-900">신청 상세</h3>
                <button onClick={closeDetail} aria-label="닫기"><X size={18} className="text-dark-400" /></button>
              </div>
              <div className="px-5 py-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-dark-400">상태</span>
                  <StatusBadge status={req.status} label={overtimeBadgeLabel(req.status)} />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-dark-400">날짜</span>
                  <span className="text-sm text-dark-800">{formatDate(req.date)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-dark-400">유형</span>
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${TYPE_COLOR[req.type]}`}>
                    {OVERTIME_TYPE_LABEL[req.type]}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-dark-400">야간근로 유형</span>
                  <span className="text-sm text-dark-800">{req.work_category ?? '-'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-dark-400">근무시간</span>
                  <span className="text-sm text-dark-800">{req.planned_start} ~ {req.planned_end} <span className="font-bold text-dark-900">({hours}h)</span></span>
                </div>
                {req.site_name && (
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-dark-400">현장명</span>
                    <span className="text-sm text-dark-800">{req.site_name}</span>
                  </div>
                )}
                {req.work_details && (
                  <div>
                    <p className="text-xs text-dark-400 mb-1">작업내용</p>
                    <p className="text-sm text-dark-700 bg-dark-50 rounded-xl px-3 py-2">{req.work_details}</p>
                  </div>
                )}
                {req.reason && (
                  <div>
                    <p className="text-xs text-dark-400 mb-1">사유</p>
                    <p className="text-sm text-dark-700 bg-dark-50 rounded-xl px-3 py-2">{req.reason}</p>
                  </div>
                )}
                {(req as any).adjusted_by && (
                  <div className="bg-primary-50 border border-primary-100 rounded-xl px-3 py-2.5">
                    <p className="text-xs font-semibold text-primary-700 mb-1">근무시간 확인 안내</p>
                    {(req as any).original_start && (
                      <p className="text-xs text-dark-500">변경 전: {(req as any).original_start} ~ {(req as any).original_end}</p>
                    )}
                    <p className="text-xs text-dark-500">변경 후: {req.planned_start} ~ {req.planned_end}</p>
                    <p className="text-xs text-dark-600 mt-1">{(req as any).adjustment_reason}</p>
                  </div>
                )}
                <div className="pt-2 border-t border-dark-100">
                  <p className="text-xs text-dark-400 mb-2">승인 현황</p>
                  <div className="grid grid-cols-2 gap-2">
                    <div className={`text-xs px-3 py-2 rounded-lg text-center font-medium ${(req as any).manager_approved_at ? 'bg-success-50 text-success-700' : 'bg-dark-50 text-dark-300'}`}>
                      인사담당자<br />{(req as any).manager_approved_at ? '✓ 승인' : '미승인'}
                    </div>
                    <div className={`text-xs px-3 py-2 rounded-lg text-center font-medium ${req.approved_at ? 'bg-success-50 text-success-700' : 'bg-dark-50 text-dark-300'}`}>
                      대표<br />{req.approved_at ? '✓ 승인' : '미승인'}
                    </div>
                  </div>
                </div>
                {req.status === 'rejected' && req.rejection_reason && (
                  <div className="bg-danger-50 border border-danger-200 rounded-xl px-3 py-2.5">
                    <p className="text-xs font-semibold text-danger-500 mb-1">반려 사유</p>
                    <p className="text-sm text-danger-700">{req.rejection_reason}</p>
                  </div>
                )}
                {req.status === 'pending' && req.rejection_reason && (
                  <div className="bg-warning-50 border border-warning-200 rounded-xl px-3 py-2.5">
                    <p className="text-xs font-semibold text-warning-600 mb-1">승인 취소 사유</p>
                    <p className="text-sm text-warning-700">{req.rejection_reason}</p>
                    <p className="text-xs text-dark-500 mt-1">관리자가 승인을 취소하여 다시 대기 상태로 변경했습니다.</p>
                  </div>
                )}
                {(req.status === 'cancel_requested' || req.status === 'cancelled') && req.rejection_reason && (
                  <div className="bg-dark-50 border border-dark-200 rounded-xl px-3 py-2.5">
                    <p className="text-xs font-semibold text-dark-500 mb-1">취소 사유</p>
                    <p className="text-sm text-dark-700 whitespace-pre-wrap">{req.rejection_reason}</p>
                    {req.status === 'cancel_requested' && (
                      <p className="text-xs text-dark-500 mt-1">인사담당자가 확인하면 취소가 완료됩니다.</p>
                    )}
                  </div>
                )}
                {isCancelLocked(req) && (
                  <p className="text-xs text-dark-500">승인이 시작된 신청은 취소를 요청할 수 없습니다. 잘못 올렸다면 관리자에게 반려를 요청해 주세요.</p>
                )}
                {canCancelOvertime(req) && cancelReason === null && (
                  <button
                    onClick={() => setCancelReason('')}
                    className="w-full py-2.5 text-sm font-medium text-danger-600 border border-danger-200 rounded-xl hover:bg-danger-50 transition-colors"
                  >
                    취소요청
                  </button>
                )}
                {canCancelOvertime(req) && cancelReason !== null && (
                  <div className="border border-danger-200 rounded-xl p-3 space-y-2">
                    <label htmlFor="ot-cancel-reason" className="block text-sm font-semibold text-dark-800">취소 사유 (필수)</label>
                    <textarea
                      id="ot-cancel-reason"
                      autoFocus
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      maxLength={200}
                      rows={2}
                      placeholder="예: 근무 날짜를 잘못 입력함"
                      className="w-full px-3 py-2 text-sm border border-dark-200 rounded-xl focus:outline-none focus:border-primary-500 resize-none"
                    />
                    <p className="text-xs text-dark-500">
                      인사담당자가 확인하면 취소가 완료되고, 사유는 기록으로 남습니다. 요청은 되돌릴 수 없으니, 내용을 고치려면 새로 제출해 주세요.
                      {req.group_id && ' 함께 올린 다른 직원의 신청은 취소되지 않습니다.'}
                    </p>
                    <div className="flex gap-2">
                      <button
                        onClick={() => setCancelReason(null)}
                        disabled={cancelling}
                        className="flex-1 py-2.5 text-sm font-medium text-dark-600 border border-dark-200 rounded-xl hover:bg-dark-50"
                      >
                        돌아가기
                      </button>
                      <button
                        onClick={handleCancel}
                        disabled={cancelling || !cancelReason.trim()}
                        className="flex-1 py-2.5 text-sm font-semibold text-white bg-danger-500 rounded-xl hover:bg-danger-600 disabled:opacity-40 transition-colors"
                      >
                        {cancelling ? '요청하는 중...' : '취소요청 보내기'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}
