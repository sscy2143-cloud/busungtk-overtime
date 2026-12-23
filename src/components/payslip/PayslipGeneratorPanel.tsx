import { useState, useEffect, useRef } from 'react'
import { Plus, Trash2, Save, AlertTriangle, X, ChevronUp, ChevronDown } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { calculateOvertimeBreakdown } from '../../utils/overtime-calc'
import { monthRange, countBusinessDays, leaveDaysWithin, formatHours } from './payslip-constants'
import type { InsuranceRow } from '../../utils/insurance-csv'
import { applyIncomeTax, calcIncomeTax, compareIncomeTax, findStaleTaxBasis, isBonusLabel } from '../../utils/payroll-deductions'
import { PayslipView, Watermark, type PayslipLineItem } from './PayslipView'
import { DEFAULT_CALC_FORMULAS } from './payslip-constants'

export interface GeneratorEmployee {
  id: string
  name: string
  department: string
  hourly_wage: number
  hire_date: string | null
}

interface PayslipGeneratorPanelProps {
  employees: GeneratorEmployee[]
  period: string
  onSaved?: () => void
  /** 제공하면 직원 선택 드롭다운 대신 외부(예: 급여대장 목록)에서 선택을 제어 */
  empId?: string
  onEmpIdChange?: (id: string) => void
  /** 외부(급여대장 상단)에서 한 번 업로드한 4대보험 고지내역 — 직원명으로 매칭돼 공제항목에 자동입력 */
  healthInsuranceData?: Record<string, InsuranceRow>
  /** 어떤 4대보험 고지내역 CSV가 업로드됐는지 — 업로드 안 된 항목은 추정하지 않고 "자료 없음"으로 표시,
   *  고용보험은 업로드됐는데 그 직원이 명단에 없으면 비대상으로 간주해 0원 처리 */
  insuranceCsvStatus?: { nationalPension: boolean; health: boolean; employment: boolean }
  /** 저장 안 된 변경사항 여부가 바뀔 때마다 알려줌 — 외부에서 직원 전환 시 확인창 띄우는 용도 */
  onDirtyChange?: (dirty: boolean) => void
}

interface OvertimeRequestRow {
  id: string
  date: string
  planned_start: string
  planned_end: string
  site_name?: string | null
  reason?: string | null
  status?: string
  approved_at?: string | null
  manager_approved_at?: string | null
}

interface DrillPopupState {
  type: 'extended' | 'night' | 'holiday'
  records: Array<{
    r: OvertimeRequestRow
    bd: ReturnType<typeof calculateOvertimeBreakdown>
    minutes: number
  }>
  /** 집계에서 빠진 신청(최종 승인 전·대체휴무 전환) — 참고 표시만, 시간·수당에는 넣지 않음 */
  excluded: Array<{ r: OvertimeRequestRow; minutes: number; why: string }>
}

/** 이 항목(연장/야간/휴일)에 해당하는 인정 분 — 기존 집계식 그대로 */
function minutesForType(type: DrillPopupState['type'], bd: ReturnType<typeof calculateOvertimeBreakdown>) {
  return type === 'extended' ? bd.extendedMinutes :
    type === 'night' ? bd.nightMinutes :
    bd.holidayMinutes + bd.holidayOvertimeMinutes + bd.holidayNightMinutes + bd.holidayOvertimeNightMinutes
}

/** 최종 승인 전 신청의 상태 설명 (2단계 승인: 대표 + 인사담당자) */
function pendingReason(r: OvertimeRequestRow) {
  if (r.status === 'manager_approved') {
    if (r.approved_at && !r.manager_approved_at) return '인사담당자 승인 대기'
    if (r.manager_approved_at && !r.approved_at) return '대표 승인 대기'
    return '최종 승인 대기'
  }
  return '승인 대기'
}

const DOW_KO = ['일', '월', '화', '수', '목', '금', '토']
const DRILL_LABEL: Record<string, DrillPopupState['type']> = {
  '연장근로수당': 'extended',
  '야간근로수당': 'night',
  '휴일근로수당': 'holiday',
}
const DRILL_TYPE_LABEL: Record<DrillPopupState['type'], string> = {
  extended: '연장근로',
  night: '야간근로',
  holiday: '휴일근로',
}

interface GeneratedPayslipRow {
  id: string
  work_start: string | null
  work_end: string | null
  message: string | null
  file_path: string | null
  admin_note: string | null
  유형?: string
  지급내역?: Array<{ 항목: string; 금액: number; 시간?: number }>
  공제내역?: SavedDeductionLine[]
}

// 공제내역 JSON 한 줄. 예전에 저장된 근로소득세 줄에는 산출근거(상여 계산 근거)가 있을 수 있음 —
// 화면에서는 쓰지 않지만 지우지 않도록 다시 저장할 때 그대로 보존한다.
interface SavedDeductionLine { 항목: string; 금액: number; 산출근거?: unknown }

const DEFAULT_DEDUCTION_LABELS = ['근로소득세', '근로지방소득세', '국민연금', '건강보험', '장기요양보험', '고용보험']

function defaultPayDate(period: string) {
  const [y, m] = period.split('-').map(Number)
  const payY = m === 12 ? y + 1 : y
  const payM = m === 12 ? 1 : m + 1
  return `${payY}-${String(payM).padStart(2, '0')}-15`
}

function numOrNull(s: string): number | null {
  const n = Number(s)
  return s.trim() !== '' && !isNaN(n) ? n : null
}

// 시간 스테퍼로 조절 가능한 항목의 시간당 배율 (연장/휴일 150%, 야간 200% — 근로기준법 가산율 기준)
const HOURLY_RATE_MULTIPLIER: Record<string, number> = {
  '연장근로수당': 1.5,
  '야간근로수당': 2.0,
  '휴일근로수당': 1.5,
}

/** 시간 스테퍼(±0.5h)와 [승인 내역 시간으로 갱신]이 함께 쓰는 수당 계산: 시간 × 배율 × 시급, 원 단위 반올림 */
function stepperAmount(label: string, hours: number, hourlyWage: number | undefined) {
  return Math.round(hours * (HOURLY_RATE_MULTIPLIER[label] ?? 0) * (hourlyWage ?? 0))
}

function LineItemEditor({
  title, items, onChange, employeeName, onDrill, hourlyWage, originalHours, noDataLabels,
}: { title: string; items: PayslipLineItem[]; onChange: (items: PayslipLineItem[]) => void; employeeName?: string; onDrill?: (label: string) => void; hourlyWage?: number; originalHours?: Record<string, number>; noDataLabels?: Record<string, boolean> }) {
  const total = items.reduce((s, i) => s + (i.amount || 0), 0)

  function adjustHours(i: number, delta: number) {
    const item = items[i]
    const rate = HOURLY_RATE_MULTIPLIER[item.label]
    if (!rate) return
    const nextHours = Math.max(0, Math.round(((item.hours ?? 0) + delta) * 2) / 2)
    const nextAmount = stepperAmount(item.label, nextHours, hourlyWage)
    onChange(items.map((it, idx) => idx === i ? { ...it, hours: nextHours, amount: nextAmount } : it))
  }

  return (
    <div className="relative border border-dark-200 rounded-xl overflow-hidden">
      <Watermark text={employeeName ?? ''} size="small" />
      <div className="relative z-10">
        <div className="flex items-center justify-between px-4 py-2.5 bg-dark-50 border-b border-dark-100">
          <span className="text-sm font-semibold text-dark-700">{title}</span>
          <span className="text-sm font-bold text-dark-800">{total.toLocaleString('ko-KR')}</span>
        </div>
        <div className="divide-y divide-dark-50">
          {items.map((item, i) => {
            const hasRate = !!HOURLY_RATE_MULTIPLIER[item.label]
            const isModified = hasRate && Math.abs((item.hours ?? 0) - (originalHours?.[item.label] ?? 0)) > 0.001
            return (
            <div key={i} className="flex items-center gap-2 px-3 py-2">
              <input
                type="text"
                value={item.label}
                onChange={e => onChange(items.map((it, idx) => idx === i ? { ...it, label: e.target.value } : it))}
                placeholder="항목명"
                className="flex-1 min-w-0 basis-0 px-2 py-1.5 text-xs border border-dark-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-primary-400"
              />
              {hasRate ? (
                <div className="flex items-center gap-1 shrink-0">
                  <span
                    className={`w-10 text-right text-xs tabular-nums ${isModified ? 'text-amber-500' : 'text-dark-600'}`}
                    title={isModified ? `승인된 야근 신청 집계: ${(originalHours?.[item.label] ?? 0).toFixed(1)}h (저장·조정된 시간과 다름)` : undefined}
                  >{(item.hours ?? 0).toFixed(1)}h</span>
                  <div className="flex flex-col">
                    <button
                      type="button"
                      onClick={() => adjustHours(i, 0.5)}
                      className="p-0.5 text-dark-400 hover:text-primary-600 hover:bg-primary-50 rounded-t"
                    >
                      <ChevronUp size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => adjustHours(i, -0.5)}
                      className="p-0.5 text-dark-400 hover:text-primary-600 hover:bg-primary-50 rounded-b"
                    >
                      <ChevronDown size={11} />
                    </button>
                  </div>
                </div>
              ) : (
                <span className="w-[52px] shrink-0" />
              )}
              <input
                type="text"
                inputMode="numeric"
                value={item.amount != null ? item.amount.toLocaleString('ko-KR') : ''}
                onChange={e => {
                  const digits = e.target.value.replace(/[^0-9]/g, '')
                  onChange(items.map((it, idx) => idx === i ? { ...it, amount: digits ? Number(digits) : 0 } : it))
                }}
                placeholder="금액"
                className="flex-1 min-w-0 basis-0 px-2 py-1.5 text-xs border border-dark-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-primary-400 text-right"
              />
              {noDataLabels?.[item.label] && (
                <span className="px-1.5 py-0.5 text-[10px] font-medium text-dark-400 bg-dark-100 rounded whitespace-nowrap" title="고지내역 파일을 아직 업로드하지 않았어요">
                  자료 없음
                </span>
              )}
              {onDrill && DRILL_LABEL[item.label] && (
                <button
                  type="button"
                  onClick={() => onDrill(item.label)}
                  className="px-1.5 py-1 text-[10px] font-medium text-primary-600 hover:bg-primary-50 rounded whitespace-nowrap"
                >
                  상세
                </button>
              )}
              <button onClick={() => onChange(items.filter((_, idx) => idx !== i))} className="p-1 text-dark-300 hover:text-primary-500">
                <Trash2 size={13} />
              </button>
            </div>
            )
          })}
        </div>
        <button
          onClick={() => onChange([...items, { label: '', amount: 0 }])}
          className="flex items-center gap-1 w-full justify-center px-3 py-2 text-xs text-dark-400 hover:text-primary-600 hover:bg-primary-50 transition-colors border-t border-dark-50"
        >
          <Plus size={12} /> 항목 추가
        </button>
      </div>
    </div>
  )
}

const NO_INSURANCE_CSV_STATUS = { nationalPension: false, health: false, employment: false }

export function PayslipGeneratorPanel({ employees, period, onSaved, empId: controlledEmpId, onEmpIdChange, healthInsuranceData = {}, insuranceCsvStatus = NO_INSURANCE_CSV_STATUS, onDirtyChange }: PayslipGeneratorPanelProps) {
  const { employee: currentUser } = useAuth()
  const isControlled = controlledEmpId !== undefined
  const [internalEmpId, setInternalEmpId] = useState('')
  const empId = isControlled ? controlledEmpId : internalEmpId
  const setEmpId = onEmpIdChange ?? setInternalEmpId
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [migrationReady, setMigrationReady] = useState<boolean | null>(null)
  const [existingId, setExistingId] = useState<string | null>(null)
  const [existingFilePath, setExistingFilePath] = useState<string | null>(null)

  const [lineItemSplitPct, setLineItemSplitPct] = useState(50)
  const lineItemSplitRef = useRef<HTMLDivElement | null>(null)

  function handleLineItemDividerMouseDown(e: React.MouseEvent) {
    e.preventDefault()
    function onMove(ev: MouseEvent) {
      const el = lineItemSplitRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const pct = ((ev.clientX - rect.left) / rect.width) * 100
      setLineItemSplitPct(Math.min(80, Math.max(20, pct)))
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const [payDate, setPayDate] = useState(defaultPayDate(period))
  const [hireDate, setHireDate] = useState('')
  const [birthDate, setBirthDate] = useState('')
  const [department, setDepartment] = useState('')
  const [position, setPosition] = useState('')
  const [workStart, setWorkStart] = useState(monthRange(period).start)
  const [workEnd, setWorkEnd] = useState(monthRange(period).end)
  const [message, setMessage] = useState('')
  const [adminNote, setAdminNote] = useState('')
  const [payments, setPayments] = useState<PayslipLineItem[]>([{ label: '기본급', amount: 0 }])
  const [deductions, setDeductions] = useState<PayslipLineItem[]>(DEFAULT_DEDUCTION_LABELS.map(label => ({ label, amount: 0 })))
  const [autoOvertime, setAutoOvertime] = useState({ extendedMinutes: 0, nightMinutes: 0, holidayMinutes: 0 })
  // 저장된 명세서를 불러왔는지 — 저장 시간과 현재 승인 내역 집계를 비교해 차이를 안내하는 데 사용
  const [loadedFromSaved, setLoadedFromSaved] = useState(false)
  const [dependents, setDependents] = useState(1)
  // true = 공제항목의 소득세를 자동으로 바꾸지 않음 (저장된 명세서를 연 경우·세액을 직접 고친 경우)
  const [taxLocked, setTaxLocked] = useState(false)
  // 저장된 명세서를 연 시점(또는 마지막 저장 시점)의 지급합계·세액 — 그 뒤 지급항목이 바뀌었는지 판단하는 기준. 새 명세서는 null
  const [taxBaseline, setTaxBaseline] = useState<{ payTotal: number; incomeTax: number; localTax: number } | null>(null)
  // 저장된 명세서의 근로소득세 줄 (예전 산출근거를 다시 저장할 때 지우지 않고 보존하기 위함)
  const [savedTaxLine, setSavedTaxLine] = useState<SavedDeductionLine | null>(null)
  const [rawOvertimeRecords, setRawOvertimeRecords] = useState<OvertimeRequestRow[]>([])
  // 집계에서 빠진 신청 (최종 승인 전·대체휴무 전환) — 상세 팝업에 참고로만 표시
  const [excludedOvertime, setExcludedOvertime] = useState<Array<{ r: OvertimeRequestRow; why: string }>>([])
  // 야근 신청 조회 실패 — 실패를 "내역 없음(0시간)"으로 보이지 않게 따로 안내
  const [overtimeLoadError, setOvertimeLoadError] = useState<string | null>(null)
  const [drillPopup, setDrillPopup] = useState<DrillPopupState | null>(null)

  function openDrill(label: string) {
    const type = DRILL_LABEL[label]
    if (!type) return
    const records = rawOvertimeRecords
      .map(r => {
        const bd = calculateOvertimeBreakdown(r.date, r.planned_start, r.planned_end)
        return { r, bd, minutes: minutesForType(type, bd) }
      })
      .filter(({ minutes }) => minutes > 0)
      .sort((a, b) => a.r.date.localeCompare(b.r.date))
    const excluded = excludedOvertime
      .map(({ r, why }) => ({ r, why, minutes: minutesForType(type, calculateOvertimeBreakdown(r.date, r.planned_start, r.planned_end)) }))
      .filter(({ minutes }) => minutes > 0)
      .sort((a, b) => a.r.date.localeCompare(b.r.date))
    setDrillPopup({ type, records, excluded })
  }

  const healthInsuranceDataRef = useRef(healthInsuranceData)
  useEffect(() => { healthInsuranceDataRef.current = healthInsuranceData }, [healthInsuranceData])

  // 저장 안 된 변경사항 추적: load()가 값을 채우는 최초 1회는 무시하고,
  // 그 이후 사용자가 실제로 값을 바꿀 때만 변경사항 있음으로 표시
  const [isDirty, setIsDirty] = useState(false)
  const [changedFieldLabels, setChangedFieldLabels] = useState<string[]>([])
  const justLoadedRef = useRef(true)
  const baselineRef = useRef<{
    payments: PayslipLineItem[]
    deductions: PayslipLineItem[]
    workStart: string
    workEnd: string
    message: string
    adminNote: string
    totalWorkDaysText: string
    baseHoursText: string
    leaveHoursText: string
    etcHoursText: string
  } | null>(null)

  function applyHealthInsurance(items: PayslipLineItem[], match: InsuranceRow): PayslipLineItem[] {
    return items.map(d =>
      d.label === '건강보험' && match.health != null ? { ...d, amount: match.health } :
      d.label === '장기요양보험' && match.longTermCare != null ? { ...d, amount: match.longTermCare } :
      d.label === '국민연금' && match.nationalPension != null ? { ...d, amount: match.nationalPension } :
      d.label === '고용보험' && match.employment != null ? { ...d, amount: match.employment } :
      // 고용보험 파일은 대상자만 명단에 오르므로, 그 파일을 올렸는데 이름이 없으면 비대상자로 보고 0원 처리
      d.label === '고용보험' && insuranceCsvStatus.employment && match.employment == null ? { ...d, amount: 0 } :
      d
    )
  }

  useEffect(() => {
    if (!employee) return
    const match = healthInsuranceData[employee.name]
    if (!match) return
    setDeductions(prev => applyHealthInsurance(prev, match))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [empId, healthInsuranceData])

  // 지급항목이 바뀔 때마다 소득세만 지급총액 기준으로 자동 재계산
  // (근로소득세는 간이세액표상 그 달 월급여액 기준이라 지급총액 변경에 실시간 반영되는 게 맞음.
  //  반면 4대보험(국민연금/건강보험/장기요양보험/고용보험)은 이미 보수월액 기준으로 미리 고지되는
  //  금액이라 지급항목을 바꿀 때마다 재추정해서 덮어쓰면 안 됨 — 최초 생성 시 1회 추정값만 채우고,
  //  이후엔 직접 수정하거나 4대보험 고지내역 CSV 업로드로만 갱신되도록 둠)
  // 저장된 명세서를 열었거나 세액을 직접 고친 경우(taxLocked)에는 자동으로 덮어쓰지 않는다(직접 수정만 가능).
  // 상여·성과급이 있는 달은 지급합계로 세액이 정해지지 않으므로 자동 계산하지 않고 기존 값·직접 입력값을 그대로 둔다.
  const hasBonus = payments.some(p => (p.amount || 0) !== 0 && isBonusLabel(p.label))
  useEffect(() => {
    if (!empId || taxLocked || hasBonus) return
    setDeductions(prev => applyIncomeTax(prev, calcIncomeTax(payments, dependents)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payments, dependents, taxLocked, hasBonus])

  function handleDeductionsChange(next: PayslipLineItem[]) {
    const changedTax = ['근로소득세', '근로지방소득세'].some(label =>
      next.find(d => d.label === label)?.amount !== deductions.find(d => d.label === label)?.amount)
    if (changedTax) {
      setTaxLocked(true)
      // 담당자가 세액을 직접 정한 시점의 지급합계·세액이 새 기준(그 뒤 지급항목이 또 바뀌면 다시 안내)
      setTaxBaseline({
        payTotal: payments.reduce((s, p) => s + (p.amount || 0), 0),
        incomeTax: next.find(d => d.label === '근로소득세')?.amount || 0,
        localTax: next.find(d => d.label === '근로지방소득세')?.amount || 0,
      })
    }
    setDeductions(next)
  }

  // 예전에 저장된 근로소득세 줄의 산출근거는 다시 저장해도 지우지 않고 그대로 남긴다
  function taxLineMeta(d: PayslipLineItem): Partial<SavedDeductionLine> {
    if (d.label !== '근로소득세' || savedTaxLine?.산출근거 == null) return {}
    return { 산출근거: savedTaxLine.산출근거 }
  }

  // 근로시간 통계 (수동입력 — 근태 데이터 미연동 항목)
  const [totalWorkDaysText, setTotalWorkDaysText] = useState('')
  const [baseHoursText, setBaseHoursText] = useState('')
  const [leaveHoursText, setLeaveHoursText] = useState('')
  const [etcHoursText, setEtcHoursText] = useState('')

  useEffect(() => {
    if (justLoadedRef.current) {
      justLoadedRef.current = false
      baselineRef.current = { payments, deductions, workStart, workEnd, message, adminNote, totalWorkDaysText, baseHoursText, leaveHoursText, etcHoursText }
      setChangedFieldLabels([])
      return
    }
    const b = baselineRef.current
    if (!b) return
    const labels: string[] = []
    if (JSON.stringify(payments) !== JSON.stringify(b.payments)) labels.push('지급항목')
    if (JSON.stringify(deductions) !== JSON.stringify(b.deductions)) labels.push('공제항목')
    if (workStart !== b.workStart || workEnd !== b.workEnd) labels.push('근무기간')
    if (message !== b.message) labels.push('전달 문구')
    if (adminNote !== b.adminNote) labels.push('비고')
    if (
      totalWorkDaysText !== b.totalWorkDaysText || baseHoursText !== b.baseHoursText ||
      leaveHoursText !== b.leaveHoursText || etcHoursText !== b.etcHoursText
    ) labels.push('근로시간 통계')
    setChangedFieldLabels(labels)
    setIsDirty(labels.length > 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payments, deductions, workStart, workEnd, message, adminNote, totalWorkDaysText, baseHoursText, leaveHoursText, etcHoursText])

  useEffect(() => {
    if (!isDirty) return
    function onBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [isDirty])

  useEffect(() => { onDirtyChange?.(isDirty) }, [isDirty, onDirtyChange])

  const employee = employees.find(e => e.id === empId)

  useEffect(() => {
    supabase.from('payslips').select('유형').limit(1).then(({ error }) => setMigrationReady(!error))
  }, [])

  useEffect(() => {
    setDepartment(employee?.department ?? '')
    setHireDate(employee?.hire_date ?? '')
    setPosition('')
  }, [empId, employee])

  useEffect(() => {
    if (!empId || migrationReady === false) return
    let cancelled = false
    async function load() {
      setLoading(true)
      const { start, end } = monthRange(period)
      const [{ data: slip }, { data: reqs, error: reqsError }, { data: compLeave, error: compLeaveError }, payrollInfo, { data: leaves }, { data: notFinalReqs }] = await Promise.all([
        supabase.from('payslips').select('*').eq('employee_id', empId).eq('period', period).maybeSingle<GeneratedPayslipRow>(),
        supabase.from('overtime_requests').select('*').eq('employee_id', empId).eq('status', 'approved').gte('date', start).lte('date', end).returns<OvertimeRequestRow[]>(),
        supabase.from('substitute_history').select('related_request_id').not('related_request_id', 'is', null).returns<{ related_request_id: string | null }[]>(),
        supabase.from('employee_payroll_info').select('dependents_count, base_salary, birth_date').eq('employee_id', empId).maybeSingle<{ dependents_count: number; base_salary: number; birth_date: string | null }>(),
        supabase.from('leave_requests').select('start_date, end_date, days').eq('employee_id', empId).eq('status', 'approved').lte('start_date', end).gte('end_date', start).returns<{ start_date: string; end_date: string; days: number }[]>(),
        // 상세 팝업 참고용 — 아직 최종 승인 전인 신청(집계에는 넣지 않음)
        supabase.from('overtime_requests').select('*').eq('employee_id', empId).in('status', ['pending', 'manager_approved']).gte('date', start).lte('date', end).returns<OvertimeRequestRow[]>(),
      ])
      if (cancelled) return
      const loadError = reqsError ?? compLeaveError
      setOvertimeLoadError(loadError ? (loadError.message || '알 수 없는 오류') : null)
      justLoadedRef.current = true
      const empDependents = payrollInfo.data?.dependents_count ?? 1
      setDependents(empDependents)
      setBirthDate(payrollInfo.data?.birth_date ?? '')

      // 저장된 근로소득세 줄(산출근거 보존용)
      setSavedTaxLine((slip?.지급내역?.length ? (slip.공제내역 ?? []).find(d => d.항목 === '근로소득세') : undefined) ?? null)

      const compLeaveIds = new Set((compLeave ?? []).map(r => r.related_request_id))
      const filteredReqs = (reqs ?? []).filter(r => !compLeaveIds.has(r.id))
      setRawOvertimeRecords(filteredReqs)
      setExcludedOvertime([
        ...(reqs ?? []).filter(r => compLeaveIds.has(r.id)).map(r => ({ r, why: '대체휴무로 전환' })),
        ...(notFinalReqs ?? []).map(r => ({ r, why: pendingReason(r) })),
      ])
      let extendedMinutes = 0, nightMinutes = 0
      let holiday = 0, holidayOT = 0, holidayNight = 0, holidayOTNight = 0
      for (const r of filteredReqs) {
        const bd = calculateOvertimeBreakdown(r.date, r.planned_start, r.planned_end)
        extendedMinutes += bd.extendedMinutes
        nightMinutes += bd.nightMinutes
        holiday += bd.holidayMinutes
        holidayOT += bd.holidayOvertimeMinutes
        holidayNight += bd.holidayNightMinutes
        holidayOTNight += bd.holidayOvertimeNightMinutes
      }
      const holidayMinutes = holiday + holidayOT + holidayNight + holidayOTNight
      setAutoOvertime({ extendedMinutes, nightMinutes, holidayMinutes })

      setAdminNote(slip?.admin_note ?? '')

      // '미작성으로 되돌리기'는 유형만 비우고 지급/공제 내역은 남겨두므로,
      // 유형이 아니라 실제 저장된 지급내역이 있는지로 복원 여부를 판단함
      const hasSavedContent = !!(slip?.지급내역 && slip.지급내역.length > 0)
      setLoadedFromSaved(hasSavedContent)
      if (hasSavedContent && slip) {
        setExistingId(slip.id)
        setExistingFilePath(null)
        setWorkStart(slip.work_start ?? start)
        setWorkEnd(slip.work_end ?? end)
        setMessage(slip.message ?? '')
        const pays = slip.지급내역 ?? []
        const deds = slip.공제내역 ?? []
        // 시간 스테퍼 기능 이전에 저장된 명세서는 지급내역에 시간이 없으므로,
        // 그 경우엔 승인된 야근신청 기준 자동집계 시간으로 대신 채워줌
        const autoHoursByLabel: Record<string, number> = {
          '연장근로수당': extendedMinutes / 60,
          '야간근로수당': nightMinutes / 60,
          '휴일근로수당': holidayMinutes / 60,
        }
        const loadedPayments = pays.length
          ? pays.map(p => ({ label: p.항목, amount: p.금액, hours: p.시간 ?? autoHoursByLabel[p.항목] }))
          : [{ label: '기본급', amount: 0 }]
        setPayments(loadedPayments)
        const baseDeductions = deds.length ? deds.map(d => ({ label: d.항목, amount: d.금액 })) : DEFAULT_DEDUCTION_LABELS.map(label => ({ label, amount: 0 }))
        // 저장된 명세서는 소득세를 포함해 저장된 값을 그대로 보여준다(열기만 해서는 세액이 바뀌지 않음).
        // (이전에는 열 때마다 소득세를 다시 계산해 덮어써서, 직접 고친 세액이 사라졌음)
        // 세액을 바꾸려면 공제항목에서 직접 수정 → 저장.
        // 공제내역이 비어 있는 명세서만 계산값으로 채운다. 4대보험은 저장값 유지(CSV 매칭은 applyHealthInsurance).
        setTaxLocked(deds.length > 0)
        const savedAmount = (label: string) => deds.find(d => d.항목 === label)?.금액 ?? 0
        setTaxBaseline(deds.length > 0
          ? { payTotal: loadedPayments.reduce((s, p) => s + (p.amount || 0), 0), incomeTax: savedAmount('근로소득세'), localTax: savedAmount('근로지방소득세') }
          : null)
        const liveDeductions = deds.length ? baseDeductions : applyIncomeTax(baseDeductions, calcIncomeTax(loadedPayments, empDependents))
        const savedHealthMatch = employee ? healthInsuranceDataRef.current[employee.name] : undefined
        setDeductions(savedHealthMatch ? applyHealthInsurance(liveDeductions, savedHealthMatch) : liveDeductions)
      } else {
        setExistingId(slip?.id ?? null)
        setExistingFilePath(slip?.file_path ?? null)
        setWorkStart(start)
        setWorkEnd(end)
        setMessage('')
        const wage = employee?.hourly_wage ?? 0
        const holidayPay = (holiday / 60) * wage * 1.5 + (holidayOT / 60) * wage * 2.0 + (holidayNight / 60) * wage * 2.0 + (holidayOTNight / 60) * wage * 2.5
        const autoPayments: PayslipLineItem[] = [
          { label: '기본급', amount: payrollInfo.data?.base_salary ?? 0 },
          { label: '연장근로수당', amount: Math.round((extendedMinutes / 60) * wage * 1.5), hours: extendedMinutes / 60 },
          { label: '야간근로수당', amount: Math.round((nightMinutes / 60) * wage * 2.0), hours: nightMinutes / 60 },
          { label: '휴일근로수당', amount: Math.round(holidayPay), hours: holidayMinutes / 60 },
        ]
        setPayments(autoPayments)
        setTaxLocked(false)
        setTaxBaseline(null)
        // 소득세는 라이브 추정치를 기본값으로 채우되, 4대보험은 실제 고지내역(CSV) 없이는
        // 추정하지 않고 0으로 시작 — 아래 applyHealthInsurance에서 CSV 매칭 시에만 채워짐
        const defaultDeductions = applyIncomeTax(DEFAULT_DEDUCTION_LABELS.map(label => ({ label, amount: 0 })), calcIncomeTax(autoPayments, empDependents))
        const healthMatch = employee ? healthInsuranceDataRef.current[employee.name] : undefined
        setDeductions(healthMatch ? applyHealthInsurance(defaultDeductions, healthMatch) : defaultDeductions)
      }
      // 근태 데이터가 없어 정확한 출퇴근 기록은 없지만, 소정근로일(평일·공휴일 제외)에서
      // 승인된 휴가일수를 뺀 값으로 기본값을 채워줌 (필요시 직접 수정 가능)
      const businessDays = countBusinessDays(start, end)
      const leaveDays = leaveDaysWithin(leaves ?? [], start, end)
      const defaultWorkDays = Math.max(0, businessDays - leaveDays)
      const defaultBaseHours = defaultWorkDays * 8
      setTotalWorkDaysText(`${defaultWorkDays}일`)
      setBaseHoursText(formatHours(defaultBaseHours))
      setLeaveHoursText(leaveDays > 0 ? formatHours(leaveDays * 8) : '')
      setEtcHoursText('')
      setIsDirty(false)
      setLoading(false)
    }
    load()
    return () => { cancelled = true }
  }, [empId, period, migrationReady])

  const calcMethods = payments
    .filter(p => DEFAULT_CALC_FORMULAS[p.label])
    .map(p => ({ label: p.label, formula: DEFAULT_CALC_FORMULAS[p.label] }))

  // 저장된 명세서의 연장·야간·휴일 시간 vs 현재 승인된 야근 신청 집계(calculateOvertimeBreakdown, 기존 규정 그대로).
  // 명세서를 근무보다 먼저 만들어 0시간이 저장된 경우 등을 담당자가 알 수 있게 표시만 하고, 자동으로 바꾸지 않는다.
  const approvedHoursByLabel: Record<string, number> = {
    '연장근로수당': autoOvertime.extendedMinutes / 60,
    '야간근로수당': autoOvertime.nightMinutes / 60,
    '휴일근로수당': autoOvertime.holidayMinutes / 60,
  }
  const hoursMismatches = loadedFromSaved
    ? Object.entries(approvedHoursByLabel)
      .map(([label, approved]) => ({ label, approved, row: payments.find(p => p.label === label) }))
      .filter(({ approved, row }) => row ? Math.abs((row.hours ?? 0) - approved) > 0.001 : approved > 0)
      .map(({ label, approved, row }) => {
        const saved = row ? (row.hours ?? 0) : null
        const wage = employee?.hourly_wage
        return {
          label, approved, saved,
          amountBefore: row?.amount ?? 0,
          amountAfter: stepperAmount(label, approved, wage),
          // 지금 금액이 '지금 시간 × 배율 × 시급'과 다르면 담당자가 금액을 직접 조정한 것으로 본다
          manualAmount: row != null && (row.amount ?? 0) !== stepperAmount(label, saved ?? 0, wage),
        }
      })
    : []

  // [승인 내역 시간으로 갱신] — 담당자가 누를 때만 시간과 그 수당 금액을 함께 바꾼다(시간 스테퍼와 같은 계산).
  // 금액을 직접 조정해 둔 항목은 변경 전후 금액을 보여주고 덮어쓸지 확인받는다(취소하면 시간만 갱신, 금액 유지).
  function applyApprovedHours() {
    const manual = hoursMismatches.filter(m => m.saved != null && m.manualAmount && m.amountBefore !== m.amountAfter)
    const won = (n: number) => `${n.toLocaleString('ko-KR')}원`
    const overwriteManual = manual.length === 0 || window.confirm(
      '직접 조정된 수당 금액이 있습니다.\n\n' +
      manual.map(m => `${m.label}: ${won(m.amountBefore)} → ${won(m.amountAfter)}`).join('\n') +
      '\n\n[확인] 승인 시간 기준 금액으로 바꾸기\n[취소] 시간만 갱신하고 지금 금액 유지',
    )
    const byLabel = new Map(hoursMismatches.map(m => [m.label, m]))
    setPayments(prev => prev.map(p => {
      const m = byLabel.get(p.label)
      if (!m) return p
      const keepAmount = m.manualAmount && !overwriteManual
      return { ...p, hours: m.approved, amount: keepAmount ? p.amount : m.amountAfter }
    }))
  }

  // 세액 안내 — 자동으로 바뀌지 않게 보호 중인 세액(저장된 명세서·직접 고친 세액)에만 해당. 화면 표시일 뿐 값을 바꾸지 않는다.
  // · 일반 급여: 세액이 현재 지급합계 기준 계산값과 다르면 안내하고, 담당자가 확인하면 계산값으로 바꾼다.
  // · 상여·성과급 포함: 계산값과 다른 것이 정상일 수 있으므로 열기만 해서는 안내하지 않는다. 아래 두 경우에만 재검토를 안내한다(세액은 그대로).
  //   ① 명세서를 연(저장한) 뒤 지급합계가 바뀌었고 세액은 그때 그대로인 경우
  //   ② 지금 세액이 '시간 수당을 뺀 지급액' 기준 계산값과 정확히 같은 경우(수당이 더해지기 전 세액이 남은 것 — 이미 저장된 명세서도 판정 가능)
  const taxDiff = taxLocked ? compareIncomeTax(payments, deductions, dependents) : null
  const bonusDiff = taxDiff?.kind === 'bonus-reference' ? taxDiff : null
  const paymentsChangedSinceOpen = !!bonusDiff && !!taxBaseline
    && bonusDiff.totalPayment !== taxBaseline.payTotal
    && bonusDiff.current.incomeTax === taxBaseline.incomeTax && bonusDiff.current.localTax === taxBaseline.localTax
  const staleTaxBasis = bonusDiff ? findStaleTaxBasis(payments, deductions, dependents) : null
  const showTaxNotice = !!taxDiff && (taxDiff.kind === 'mismatch' || paymentsChangedSinceOpen || !!staleTaxBasis)
  //   ③ 새로 작성 중(세액을 아직 직접 정하지 않음)인데 상여·성과급이 있는 경우 — 자동 계산이 멈춰 세액이 상여 입력 전 값(또는 0원)으로 남아 있다
  const bonusTaxPending = !taxLocked && hasBonus
    && deductions.some(d => d.label === '근로소득세') && deductions.some(d => d.label === '근로지방소득세')
  const currentTax = {
    incomeTax: deductions.find(d => d.label === '근로소득세')?.amount || 0,
    localTax: deductions.find(d => d.label === '근로지방소득세')?.amount || 0,
  }
  // 저장 전 확인 — 이번 편집에서 세액 재검토가 필요해진 경우만(새 명세서의 상여 입력, 기준 시점 뒤 지급합계 변경) 묻는다.
  // 이미 그렇게 저장돼 있던 불일치(staleTaxBasis)는 화면 안내만 하고, 메모·4대보험 등 다른 수정의 저장을 막지 않는다.
  const bonusTaxUnreviewed = bonusTaxPending || paymentsChangedSinceOpen

  function applyCalculatedTax() {
    if (!taxDiff || taxDiff.kind !== 'mismatch') return
    const won = (n: number) => `${n.toLocaleString('ko-KR')}원`
    const ok = window.confirm(
      `지급합계 ${won(taxDiff.totalPayment)} 기준 계산값으로 세액을 바꿀까요?\n\n` +
      `근로소득세: ${won(taxDiff.current.incomeTax)} → ${won(taxDiff.calculated.incomeTax)}\n` +
      `근로지방소득세: ${won(taxDiff.current.localTax)} → ${won(taxDiff.calculated.localTax)}\n\n` +
      '화면에만 반영되며, [수정 저장]을 눌러야 저장됩니다.',
    )
    if (!ok) return
    // 근로소득세·지방소득세 두 줄만 바꾼다(4대보험·다른 공제항목은 그대로). 이후에도 자동으로는 바뀌지 않는다(taxLocked 유지).
    setDeductions(prev => applyIncomeTax(prev, calcIncomeTax(payments, dependents)))
  }

  const totalPaymentSummary = payments.reduce((s, p) => s + (p.amount || 0), 0)
  const totalDeductionSummary = deductions.reduce((s, d) => s + (d.amount || 0), 0)
  const netPaySummary = totalPaymentSummary - totalDeductionSummary

  // 근로시간 통계: 연장/야간/휴일은 지급항목의 시간 스테퍼 값을 그대로 따라가고,
  // 총 근로시간은 기본근로시간 + 연장 + 휴일로 자동 합산됨(시간 스테퍼 조정 시 실시간 반영)
  const liveExtendedHours = payments.find(p => p.label === '연장근로수당')?.hours ?? 0
  const liveNightHours = payments.find(p => p.label === '야간근로수당')?.hours ?? 0
  const liveHolidayHours = payments.find(p => p.label === '휴일근로수당')?.hours ?? 0
  const liveTotalHours = (Number(baseHoursText) || 0) + liveExtendedHours + liveHolidayHours

  async function handleSave() {
    if (!empId) return
    if (bonusTaxUnreviewed) {
      const won = (n: number) => `${n.toLocaleString('ko-KR')}원`
      const ok = window.confirm(
        '상여·성과급이 포함된 명세서입니다. 세액은 자동으로 계산되지 않았습니다.\n\n' +
        `근로소득세: ${won(currentTax.incomeTax)}\n근로지방소득세: ${won(currentTax.localTax)}\n\n` +
        '이 세액이 확인된 금액이면 [확인], 다시 확인하려면 [취소]를 누르세요.',
      )
      if (!ok) return
    }
    setSaving(true)
    if (existingFilePath) {
      await supabase.storage.from('payslips').remove([existingFilePath])
    }
    const 지급합계 = payments.reduce((s, p) => s + (p.amount || 0), 0)
    const 공제합계 = deductions.reduce((s, d) => s + (d.amount || 0), 0)
    const payload = {
      employee_id: empId,
      period,
      지급내역: payments.filter(p => p.label).map(p => ({ 항목: p.label, 금액: p.amount || 0, 시간: p.hours })),
      공제내역: deductions.filter(d => d.label).map(d => ({ 항목: d.label, 금액: d.amount || 0, ...taxLineMeta(d) })),
      지급합계,
      공제합계,
      실지급액: 지급합계 - 공제합계,
      유형: 'generated',
      file_path: null,
      file_name: null,
      work_start: workStart || null,
      work_end: workEnd || null,
      message: message.trim() || null,
      admin_note: adminNote.trim() || null,
      uploaded_by: currentUser?.id,
    }
    const { error } = existingId
      ? await supabase.from('payslips').update(payload).eq('id', existingId)
      : await supabase.from('payslips').insert(payload)

    setSaving(false)
    if (error) {
      alert('저장에 실패했습니다. 잠시 후 다시 시도해주세요.')
      return
    }
    setExistingFilePath(null)
    setIsDirty(false)
    setChangedFieldLabels([])
    // 저장한 값이 새 기준 — 저장 뒤에는 '지급항목이 바뀌었습니다' 안내를 다시 띄우지 않는다
    setTaxBaseline({ payTotal: 지급합계, ...currentTax })
    // 상여 포함 명세서는 저장한 세액을 담당자가 확인한 값으로 보고 보호한다(다시 열었을 때와 같은 상태)
    if (hasBonus) setTaxLocked(true)
    baselineRef.current = { payments, deductions, workStart, workEnd, message, adminNote, totalWorkDaysText, baseHoursText, leaveHoursText, etcHoursText }
    alert('저장되었습니다.')
    onSaved?.()
  }

  if (migrationReady === false) {
    return (
      <div className="flex items-start gap-2 bg-warning-50 border border-warning-200 rounded-xl px-4 py-3 text-xs text-warning-700">
        <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
        <span>DB 마이그레이션이 아직 실행되지 않았습니다. <code>supabase/migrations/20260811000000_payslip_generated_fields.sql</code>을 Supabase에서 먼저 실행해주세요.</span>
      </div>
    )
  }

  return (
    <div className="space-y-4 min-w-0 overflow-x-auto">
      {!isControlled && (
        <div className="bg-white rounded-xl border border-dark-200 p-4 flex flex-wrap items-center gap-3">
          <label className="text-sm font-medium text-dark-600">직원</label>
          <select
            value={empId}
            onChange={e => setEmpId(e.target.value)}
            className="px-3 py-2 text-sm border border-dark-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-400 bg-white"
          >
            <option value="">선택</option>
            {employees.map(e => <option key={e.id} value={e.id}>{e.name} ({e.department})</option>)}
          </select>
          {employee && !employee.hourly_wage && (
            <span className="text-xs text-warning-600">시급 미설정 — 수당 자동계산이 0원입니다. 직접 입력해주세요.</span>
          )}
        </div>
      )}
      {isControlled && employee && !employee.hourly_wage && (
        <div className="text-xs text-warning-600">시급 미설정 — 수당 자동계산이 0원입니다. 직접 입력해주세요.</div>
      )}

      {Object.keys(healthInsuranceData).length > 0 && employee && !healthInsuranceData[employee.name] && (
        <div className="text-xs text-warning-600">업로드된 4대보험 고지내역에서 이 직원은 매칭되지 않았어요 — 공제항목을 직접 확인해주세요.</div>
      )}

      {!empId ? (
        <div className="bg-white rounded-2xl border border-dark-100 py-16 text-center text-sm text-dark-400">직원을 선택해주세요</div>
      ) : loading ? (
        <div className="bg-white rounded-2xl border border-dark-100 py-16 text-center text-sm text-dark-400">불러오는 중...</div>
      ) : (
        <>
          {existingFilePath && (
            <div className="flex items-start gap-2 bg-warning-50 border border-warning-200 rounded-xl px-4 py-3 text-xs text-warning-700">
              <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
              <span>이 직원·기간에 이미 업로드된 파일 명세서가 있습니다. 저장하면 <b>파일이 삭제되고 생성형으로 대체</b>됩니다.</span>
            </div>
          )}

          <div className="bg-white rounded-xl border border-dark-200 px-4 py-3 flex items-center justify-between">
            <span className="text-sm font-semibold text-dark-700">실지급액</span>
            <span className="text-lg font-bold text-dark-900">{netPaySummary.toLocaleString('ko-KR')}원</span>
          </div>

          {hoursMismatches.length > 0 && (
            <div data-testid="hours-mismatch" className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              <div className="flex items-start gap-1.5 min-w-0">
                <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
                <div>
                  <p>저장된 근로시간이 현재 승인된 야근 신청 집계와 다릅니다. (명세서 저장 → 승인 내역)</p>
                  <p className="mt-0.5 font-medium">
                    {hoursMismatches.map(m => `${m.label.replace('수당', '')} ${m.saved == null ? '항목 없음' : `${m.saved.toFixed(1)}h`} → ${m.approved.toFixed(1)}h`).join(' · ')}
                  </p>
                  {hoursMismatches.some(m => m.saved != null) && (
                    <p className="mt-0.5" data-testid="hours-mismatch-amounts">
                      갱신 시 수당: {hoursMismatches.filter(m => m.saved != null).map(m => `${m.label} ${m.amountBefore.toLocaleString('ko-KR')}원 → ${m.amountAfter.toLocaleString('ko-KR')}원${m.manualAmount ? '(직접 조정된 금액)' : ''}`).join(' · ')}
                    </p>
                  )}
                  <p className="mt-0.5 text-amber-700">근거는 각 항목의 [상세]에서 확인하세요. 금액은 시간 증감 버튼과 같은 계산(시간 × 배율 × 시급)이며, 누르기 전에는 바뀌지 않고 저장해야 반영됩니다.</p>
                </div>
              </div>
              {hoursMismatches.some(m => m.saved != null) && (
                <button type="button" onClick={applyApprovedHours} className="shrink-0 px-2.5 py-1 font-medium text-white bg-amber-500 rounded-lg hover:bg-amber-600">
                  승인 내역 시간으로 갱신
                </button>
              )}
            </div>
          )}

          {taxDiff && showTaxNotice && (
            <div data-testid="tax-diff" data-kind={taxDiff.kind} data-reason={taxDiff.kind === 'mismatch' ? 'mismatch' : staleTaxBasis ? 'stale-basis' : 'payments-changed'}className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              <div className="flex items-start gap-1.5 min-w-0">
                <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
                {taxDiff.kind === 'mismatch' ? (
                  <div>
                    <p>공제항목의 세액이 현재 지급합계({taxDiff.totalPayment.toLocaleString('ko-KR')}원) 기준 계산값과 다릅니다. (지금 세액 → 계산값)</p>
                    <p className="mt-0.5 font-medium">
                      근로소득세 {taxDiff.current.incomeTax.toLocaleString('ko-KR')}원 → {taxDiff.calculated.incomeTax.toLocaleString('ko-KR')}원 · 근로지방소득세 {taxDiff.current.localTax.toLocaleString('ko-KR')}원 → {taxDiff.calculated.localTax.toLocaleString('ko-KR')}원
                    </p>
                    <p className="mt-0.5 text-amber-700">누르기 전에는 바뀌지 않고, 저장해야 반영됩니다. 직접 정한 세액이면 그대로 두세요.</p>
                  </div>
                ) : (
                  <div>
                    {staleTaxBasis ? (
                      <p>지금 세액({taxDiff.current.incomeTax.toLocaleString('ko-KR')}원 · {taxDiff.current.localTax.toLocaleString('ko-KR')}원)은 {staleTaxBasis.excluded.map(x => x.label).join('·')} {staleTaxBasis.excluded.reduce((s, x) => s + x.amount, 0).toLocaleString('ko-KR')}원을 뺀 {staleTaxBasis.basisPayment.toLocaleString('ko-KR')}원의 간이세액표 계산값과 일치합니다. 실제 산정 기준을 확인하세요.</p>
                    ) : (
                      <p>지급항목이 바뀌었습니다(지급합계 {taxBaseline?.payTotal.toLocaleString('ko-KR')}원 → {taxDiff.totalPayment.toLocaleString('ko-KR')}원). 세액({taxDiff.current.incomeTax.toLocaleString('ko-KR')}원 · {taxDiff.current.localTax.toLocaleString('ko-KR')}원)을 다시 검토해주세요.</p>
                    )}
                    <p className="mt-0.5 text-amber-700">상여·성과급 포함 명세서는 세액을 자동으로 바꾸지 않습니다. 바꾸려면 확인된 세액을 공제항목에 직접 입력하세요.</p>
                  </div>
                )}
              </div>
              {taxDiff.kind === 'mismatch' && (
                <button type="button" onClick={applyCalculatedTax} className="shrink-0 px-2.5 py-1 font-medium text-white bg-amber-500 rounded-lg hover:bg-amber-600">
                  계산값으로 세액 변경
                </button>
              )}
            </div>
          )}

          {bonusTaxPending && (
            <div data-testid="tax-diff" data-kind="bonus-reference" data-reason="bonus-unreviewed" className="flex items-start gap-1.5 px-3 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
              <div>
                <p>상여·성과급이 포함되어 세액을 자동으로 계산하지 않습니다. 지금 세액({currentTax.incomeTax.toLocaleString('ko-KR')}원 · {currentTax.localTax.toLocaleString('ko-KR')}원)은 상여 입력 전 지급액 기준일 수 있습니다.</p>
                <p className="mt-0.5 text-amber-700">확인된 세액을 공제항목에 직접 입력하세요.</p>
              </div>
            </div>
          )}

          <div ref={lineItemSplitRef} className="flex items-start w-full">
            <div style={{ width: `${lineItemSplitPct}%` }} className="min-w-0 pr-2">
              <LineItemEditor
                title="지급항목"
                items={payments}
                onChange={setPayments}
                employeeName={employee?.name}
                onDrill={openDrill}
                hourlyWage={employee?.hourly_wage}
                originalHours={{
                  '연장근로수당': autoOvertime.extendedMinutes / 60,
                  '야간근로수당': autoOvertime.nightMinutes / 60,
                  '휴일근로수당': autoOvertime.holidayMinutes / 60,
                }}
              />
            </div>
            <div
              onMouseDown={handleLineItemDividerMouseDown}
              className="w-1.5 self-stretch shrink-0 cursor-col-resize bg-dark-100 hover:bg-primary-300 active:bg-primary-400 rounded-full transition-colors"
              title="드래그해서 비율 조정"
            />
            <div style={{ width: `${100 - lineItemSplitPct}%` }} className="min-w-0 pl-2">
              <LineItemEditor
                title="공제항목"
                items={deductions}
                onChange={handleDeductionsChange}
                employeeName={employee?.name}
                noDataLabels={{
                  '국민연금': !insuranceCsvStatus.nationalPension,
                  '건강보험': !insuranceCsvStatus.health,
                  '장기요양보험': !insuranceCsvStatus.health,
                  '고용보험': !insuranceCsvStatus.employment,
                }}
              />
            </div>
          </div>

          <div className="bg-white rounded-xl border border-dark-200 p-4 grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-dark-500 block mb-1">급여지급일</label>
              <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)} className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
            </div>
            <div>
              <label className="text-xs text-dark-500 block mb-1">입사일자</label>
              <input type="date" value={hireDate} onChange={e => setHireDate(e.target.value)} className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
            </div>
            <div>
              <label className="text-xs text-dark-500 block mb-1">부서</label>
              <input type="text" value={department} onChange={e => setDepartment(e.target.value)} className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
            </div>
            <div>
              <label className="text-xs text-dark-500 block mb-1">직위</label>
              <input type="text" value={position} onChange={e => setPosition(e.target.value)} className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
            </div>
            <div>
              <label className="text-xs text-dark-500 block mb-1">근무기간 시작</label>
              <input type="date" value={workStart} onChange={e => setWorkStart(e.target.value)} className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
            </div>
            <div>
              <label className="text-xs text-dark-500 block mb-1">근무기간 종료</label>
              <input type="date" value={workEnd} onChange={e => setWorkEnd(e.target.value)} className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
            </div>
            <div className="col-span-2 sm:col-span-2">
              <label className="text-xs text-dark-500 block mb-1">전달 문구</label>
              <input type="text" value={message} onChange={e => setMessage(e.target.value)} placeholder="직원에게 전달할 문구" className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
            </div>
          </div>

          <div className="bg-white rounded-xl border border-dark-200 p-4">
            <p className="text-xs font-semibold text-dark-600 mb-3">
              근로시간 통계 <span className="font-normal text-dark-400">(연장·야간·휴일은 승인된 야근신청에서 자동계산 / 근무일수·근로시간은 소정근로일 기준 기본값 자동입력, 필요시 직접 수정)</span>
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-dark-500 block mb-1">총 근무일수</label>
                <input type="text" value={totalWorkDaysText} onChange={e => setTotalWorkDaysText(e.target.value)} placeholder="예: 22일" className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
              </div>
              <div>
                <label className="text-xs text-dark-500 block mb-1">총 근로시간(h)</label>
                <div className="px-2 py-1.5 text-xs bg-dark-50 border border-dark-100 rounded-lg text-dark-500">{formatHours(liveTotalHours)}h (자동)</div>
              </div>
              <div>
                <label className="text-xs text-dark-500 block mb-1">기본근로시간(h)</label>
                <input type="number" value={baseHoursText} onChange={e => setBaseHoursText(e.target.value)} className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
              </div>
              <div>
                <label className="text-xs text-dark-500 block mb-1">연장근로시간</label>
                <div className="px-2 py-1.5 text-xs bg-dark-50 border border-dark-100 rounded-lg text-dark-500">{liveExtendedHours.toFixed(1)}h (자동)</div>
              </div>
              <div>
                <label className="text-xs text-dark-500 block mb-1">야간근로시간</label>
                <div className="px-2 py-1.5 text-xs bg-dark-50 border border-dark-100 rounded-lg text-dark-500">{liveNightHours.toFixed(1)}h (자동)</div>
              </div>
              <div>
                <label className="text-xs text-dark-500 block mb-1">휴일근로시간</label>
                <div className="px-2 py-1.5 text-xs bg-dark-50 border border-dark-100 rounded-lg text-dark-500">{liveHolidayHours.toFixed(1)}h (자동)</div>
              </div>
              <div>
                <label className="text-xs text-dark-500 block mb-1">휴가(h)</label>
                <input type="number" value={leaveHoursText} onChange={e => setLeaveHoursText(e.target.value)} className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
              </div>
              <div>
                <label className="text-xs text-dark-500 block mb-1">기타(h)</label>
                <input type="number" value={etcHoursText} onChange={e => setEtcHoursText(e.target.value)} className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg" />
              </div>
            </div>
            <div className="mt-3">
              <label className="text-xs text-dark-500 block mb-1">비고 <span className="text-dark-300">(관리자만 확인 — 직원에게 안 보임)</span></label>
              <textarea
                value={adminNote}
                onChange={e => setAdminNote(e.target.value)}
                rows={2}
                placeholder="나만 볼 메모"
                className="w-full px-2 py-1.5 text-xs border border-dark-200 rounded-lg resize-none focus:outline-none focus:ring-1 focus:ring-amber-400 bg-primary-50/30"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-3">
            {isDirty && (
              <div className="text-right">
                <span className="flex items-center gap-1.5 text-xs font-medium text-amber-600">
                  <AlertTriangle size={13} />
                  저장하지 않은 변경사항이 있습니다
                </span>
                {changedFieldLabels.length > 0 && (
                  <p className="text-[11px] text-dark-400 mt-0.5">수정됨: {changedFieldLabels.join(', ')}</p>
                )}
              </div>
            )}
            <button
              onClick={handleSave}
              disabled={saving}
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-primary-500 rounded-lg hover:bg-primary-600 disabled:opacity-40 transition-colors"
            >
              <Save size={14} />
              {saving ? '저장 중...' : existingId ? '수정 저장' : '저장'}
            </button>
          </div>

          <div className="border-t border-dark-100 pt-4">
            <p className="text-xs text-dark-400 mb-2">미리보기</p>
            <PayslipView
              period={period}
              payDate={payDate}
              employeeName={employee?.name ?? ''}
              birthDate={birthDate}
              department={department}
              position={position}
              hireDate={hireDate}
              workStart={workStart}
              workEnd={workEnd}
              payments={payments.filter(p => p.label)}
              deductions={deductions.filter(d => d.label)}
              workStats={{
                totalWorkDays: totalWorkDaysText || null,
                totalMinutes: Math.round(liveTotalHours * 60),
                baseMinutes: numOrNull(baseHoursText) != null ? numOrNull(baseHoursText)! * 60 : null,
                extendedMinutes: Math.round(liveExtendedHours * 60),
                nightMinutes: Math.round(liveNightHours * 60),
                holidayMinutes: Math.round(liveHolidayHours * 60),
                leaveMinutes: numOrNull(leaveHoursText) != null ? numOrNull(leaveHoursText)! * 60 : null,
                etcMinutes: numOrNull(etcHoursText) != null ? numOrNull(etcHoursText)! * 60 : null,
              }}
              calcMethods={calcMethods}
              message={message}
            />
          </div>
        </>
      )}

      {drillPopup && (() => {
        const totalMinutes = drillPopup.records.reduce((s, { minutes }) => s + minutes, 0)
        const h = Math.floor(totalMinutes / 60), m = totalMinutes % 60
        const [py, pm] = period.split('-')
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setDrillPopup(null)}>
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between px-5 py-4 border-b border-dark-100">
                <div>
                  <p className="text-base font-bold text-dark-900">{employee?.name}</p>
                  <p className="text-xs text-dark-400 mt-0.5">{py}년 {parseInt(pm, 10)}월 {DRILL_TYPE_LABEL[drillPopup.type]} 상세</p>
                </div>
                <button onClick={() => setDrillPopup(null)} className="p-1.5 rounded-lg hover:bg-dark-100"><X size={18} className="text-dark-500" /></button>
              </div>
              <div className="overflow-y-auto flex-1 divide-y divide-dark-50">
                {overtimeLoadError && (
                  <p role="alert" data-testid="drill-load-error" className="px-5 py-3 text-xs text-red-600 bg-red-50">
                    야근 신청 내역을 불러오지 못했습니다({overtimeLoadError}). 시간이 0으로 보일 수 있으니 새로고침 후 다시 확인해 주세요.
                  </p>
                )}
                {drillPopup.records.length === 0 ? (
                  <p className="px-5 py-8 text-center text-sm text-dark-400">해당 기간 내역이 없습니다</p>
                ) : drillPopup.records.map(({ r, bd, minutes }) => {
                  const dow = DOW_KO[new Date(r.date + 'T00:00:00+09:00').getDay()]
                  const mh = Math.floor(minutes / 60), mm = minutes % 60
                  return (
                    <div key={r.id} className="px-5 py-3.5">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-sm font-semibold text-dark-800">{r.date.slice(5).replace('-', '/')} ({dow})</span>
                        <span className="text-sm font-bold text-primary-600">{mm === 0 ? `${mh}시간` : `${mh}시간 ${mm}분`}</span>
                      </div>
                      <div className="text-xs text-dark-500 mb-0.5">
                        {r.planned_start} ~ {r.planned_end}
                        {bd.isHoliday && <span className="ml-2 text-primary-500 font-medium">휴일</span>}
                      </div>
                      {(r.site_name || r.reason) && (
                        <p className="text-xs text-dark-400 truncate">{r.site_name ? `[${r.site_name}] ` : ''}{r.reason}</p>
                      )}
                    </div>
                  )
                })}
                {drillPopup.excluded.length > 0 && (
                  <div className="px-5 py-3 bg-dark-50/60" data-testid="drill-excluded">
                    <p className="text-xs font-semibold text-dark-500 mb-1.5">집계 제외 {drillPopup.excluded.length}건 — 최종 승인된 신청만 시간·수당에 들어갑니다</p>
                    {drillPopup.excluded.map(({ r, minutes, why }) => {
                      const dow = DOW_KO[new Date(r.date + 'T00:00:00+09:00').getDay()]
                      const mh = Math.floor(minutes / 60), mm = minutes % 60
                      return (
                        <div key={r.id} className="flex items-center justify-between py-1 text-xs text-dark-400">
                          <span>{r.date.slice(5).replace('-', '/')} ({dow}) {r.planned_start} ~ {r.planned_end}</span>
                          <span className="whitespace-nowrap">{mm === 0 ? `${mh}시간` : `${mh}시간 ${mm}분`} · {why}</span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
              <div className="px-5 py-3 border-t border-dark-100 flex items-center justify-between bg-dark-50 rounded-b-2xl">
                <span className="text-xs font-semibold text-dark-600">
                  총 {drillPopup.records.length}건
                  {(() => {
                    const label = Object.keys(DRILL_LABEL).find(k => DRILL_LABEL[k] === drillPopup.type)
                    const saved = payments.find(p => p.label === label)?.hours ?? 0
                    return Math.abs(saved * 60 - totalMinutes) > 0.1
                      ? <span data-testid="drill-saved-diff" className="ml-2 font-normal text-amber-600">명세서 시간 {saved.toFixed(1)}h와 다름</span>
                      : null
                  })()}
                </span>
                <span className="text-sm font-bold text-dark-800">{m === 0 ? `${h}시간` : `${h}시간 ${m}분`}</span>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}
