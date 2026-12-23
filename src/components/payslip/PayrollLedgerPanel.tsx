import { useState, useEffect, useCallback, useRef } from 'react'
import { ChevronLeft, ChevronRight, Search, Upload, FileSpreadsheet, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { parseHealthInsuranceCsv, parseNationalPensionCsv, parseEmploymentInsuranceCsv, type InsuranceRow } from '../../utils/insurance-csv'
import { planInsuranceBulkApply, type BulkApplySlip } from '../../utils/insurance-bulk-apply'
import { PayslipGeneratorPanel, type GeneratorEmployee } from './PayslipGeneratorPanel'
import { calculateOvertimeBreakdown } from '../../utils/overtime-calc'
import { exportPayrollLedgerToExcel } from '../../utils/payroll-ledger-excel'
import { ledgerEmployees } from '../../utils/payroll-ledger-employees'
import { exportPayslipToExcel } from '../../utils/payslip-excel'
import { exportPayslipToPdf, exportPayslipToImage } from '../../utils/payslip-image'
import { DEFAULT_CALC_FORMULAS, monthRange, countBusinessDays, leaveDaysWithin } from './payslip-constants'

export interface LedgerEmployee extends GeneratorEmployee {
  employee_type: 'office' | 'field'
  is_active: boolean
}

interface LedgerRow {
  employee: LedgerEmployee
  status: 'generated' | 'file' | 'none'
  totalPayment: number
  totalDeduction: number
  netPay: number
}

interface PayslipSummaryRow {
  employee_id: string
  유형?: string
  지급합계?: number | null
  공제합계?: number | null
  실지급액?: number | null
  file_path: string | null
}

interface PayrollLedgerPanelProps {
  employees: LedgerEmployee[]
  onSaved?: () => void
}

interface EmployeePayrollInfo {
  base_salary: number
  annual_salary: number
  dependents_count: number
  salary_bank: string | null
  salary_account: string | null
}

function shiftPeriod(period: string, delta: number) {
  const [y, m] = period.split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function defaultPayDate(period: string) {
  const [y, m] = period.split('-').map(Number)
  const payY = m === 12 ? y + 1 : y
  const payM = m === 12 ? 1 : m + 1
  return `${payY}-${String(payM).padStart(2, '0')}-15`
}

function fmt(n: number) {
  return n.toLocaleString('ko-KR')
}

function statusLabel(s: LedgerRow['status']) {
  if (s === 'generated') return { text: '작성완료', cls: 'bg-primary-100 text-primary-700' }
  if (s === 'file') return { text: '파일등록', cls: 'bg-dark-100 text-dark-600' }
  return { text: '미작성', cls: 'bg-warning-50 text-warning-600' }
}

export function PayrollLedgerPanel({ employees, onSaved }: PayrollLedgerPanelProps) {
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7))
  const [summaries, setSummaries] = useState<Record<string, PayslipSummaryRow>>({})
  const [loading, setLoading] = useState(true)
  const [typeFilter, setTypeFilter] = useState('')
  const [deptFilter, setDeptFilter] = useState('')
  const [nameFilter, setNameFilter] = useState('')
  const [selectedEmpId, setSelectedEmpId] = useState('')
  const [generatorDirty, setGeneratorDirty] = useState(false)
  const [bulkSelectedIds, setBulkSelectedIds] = useState<Set<string>>(new Set())
  const [downloadingPayslips, setDownloadingPayslips] = useState(false)
  const [showFormatPicker, setShowFormatPicker] = useState(false)
  const [exportingExcel, setExportingExcel] = useState(false)

  function trySelectEmployee(id: string) {
    if (id === selectedEmpId) return
    if (generatorDirty && !confirm('저장하지 않은 변경사항이 있습니다. 저장하지 않고 다른 직원으로 이동할까요?')) return
    setSelectedEmpId(id)
  }
  const [infoPopupEmp, setInfoPopupEmp] = useState<LedgerEmployee | null>(null)
  const [showInsurancePopup, setShowInsurancePopup] = useState(false)
  const [insuranceSearch, setInsuranceSearch] = useState('')
  const [bulkApplying, setBulkApplying] = useState(false)
  const [bulkApplyResult, setBulkApplyResult] = useState<{
    updatedRows: Array<{ name: string; changes: Array<{ label: string; from: number; to: number }> }>
    unchangedNames: string[]
    unmatchedNames: string[]
    excluded: Array<{ name: string; reason: string }>
    unknownNoticeNames: string[]
  } | null>(null)
  const [infoPopupPayroll, setInfoPopupPayroll] = useState<EmployeePayrollInfo | null>(null)
  const [infoPopupLoading, setInfoPopupLoading] = useState(false)

  async function openInfoPopup(emp: LedgerEmployee) {
    setInfoPopupEmp(emp)
    setInfoPopupPayroll(null)
    setInfoPopupLoading(true)
    const { data } = await supabase
      .from('employee_payroll_info')
      .select('base_salary, annual_salary, dependents_count, salary_bank, salary_account')
      .eq('employee_id', emp.id)
      .maybeSingle<EmployeePayrollInfo>()
    setInfoPopupPayroll(data)
    setInfoPopupLoading(false)
  }

  function insuranceStorageKey(p: string, part: 'data' | 'names') {
    return `busungtk_insurance_${part}_${p}`
  }
  function loadInsuranceFromStorage<T>(p: string, part: 'data' | 'names'): T | null {
    try {
      const raw = localStorage.getItem(insuranceStorageKey(p, part))
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  }

  const [healthInsuranceData, setHealthInsuranceData] = useState<Record<string, InsuranceRow>>(
    () => loadInsuranceFromStorage(new Date().toISOString().slice(0, 7), 'data') ?? {}
  )
  const [insuranceCsvNames, setInsuranceCsvNames] = useState<{ health?: string; longTermCare?: string; nationalPension?: string; employment?: string }>(
    () => loadInsuranceFromStorage(new Date().toISOString().slice(0, 7), 'names') ?? {}
  )

  async function handleHealthCsvUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const parsed = await parseHealthInsuranceCsv(file)
    setHealthInsuranceData(prev => {
      const next = { ...prev }
      for (const [name, row] of Object.entries(parsed)) {
        next[name] = { ...next[name], health: row.health, longTermCare: row.longTermCare }
      }
      return next
    })
    setInsuranceCsvNames(prev => ({ ...prev, health: file.name, longTermCare: file.name }))
  }

  function makeAmountCsvHandler(field: 'nationalPension' | 'employment', parser: (file: File) => Promise<Record<string, number>>) {
    return async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0]
      e.target.value = ''
      if (!file) return
      const parsed = await parser(file)
      setHealthInsuranceData(prev => {
        const next = { ...prev }
        for (const [name, amount] of Object.entries(parsed)) {
          next[name] = { ...next[name], [field]: amount }
        }
        return next
      })
      setInsuranceCsvNames(prev => ({ ...prev, [field]: file.name }))
    }
  }
  const handleNationalPensionCsvUpload = makeAmountCsvHandler('nationalPension', parseNationalPensionCsv)
  const handleEmploymentCsvUpload = makeAmountCsvHandler('employment', parseEmploymentInsuranceCsv)

  const [leftWidthPct, setLeftWidthPct] = useState(40)
  const splitRef = useRef<HTMLDivElement | null>(null)

  function handleDividerMouseDown(e: React.MouseEvent) {
    e.preventDefault()
    function onMove(ev: MouseEvent) {
      const el = splitRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const pct = ((ev.clientX - rect.left) / rect.width) * 100
      setLeftWidthPct(Math.min(80, Math.max(20, pct)))
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // 월이 바뀌면 그 달에 이미 업로드해둔 게 있으면 복원, 없으면 빈 상태로
  useEffect(() => {
    setHealthInsuranceData(loadInsuranceFromStorage(period, 'data') ?? {})
    setInsuranceCsvNames(loadInsuranceFromStorage(period, 'names') ?? {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period])

  // 업로드 데이터를 기기에 계속 보관(앱을 껐다 켜도, 다른 화면 갔다 와도 다시 안 올려도 되게)
  useEffect(() => {
    try {
      localStorage.setItem(insuranceStorageKey(period, 'data'), JSON.stringify(healthInsuranceData))
      localStorage.setItem(insuranceStorageKey(period, 'names'), JSON.stringify(insuranceCsvNames))
    } catch {
      // localStorage 접근 불가(프라이빗 모드 등) 시 무시
    }
  }, [period, healthInsuranceData, insuranceCsvNames])

  // 예전 버전이 localStorage 에 남겨 둔 자료를 한 번 치운다.
  // 이 코드가 배포되기 전에 쓰던 PC 에는 지금도 남아 있다. 그냥 두면 계속 읽힌다.
  useEffect(() => {
    try {
      Object.keys(localStorage)
        .filter(k => k.startsWith('busungtk_insurance_'))
        .forEach(k => localStorage.removeItem(k))
    } catch {
      // 접근 불가면 애초에 남은 것도 없다
    }
  }, [])

  const loadSummaries = useCallback(async () => {
    setLoading(true)
    const { data: slips } = await supabase
      .from('payslips')
      .select('employee_id, 유형, 지급합계, 공제합계, 실지급액, file_path')
      .eq('period', period)
      .returns<PayslipSummaryRow[]>()
    const map: Record<string, PayslipSummaryRow> = {}
    for (const s of slips ?? []) map[s.employee_id] = s
    setSummaries(map)
    setLoading(false)
  }, [period])

  useEffect(() => { loadSummaries() }, [loadSummaries])

  function handleSaved() {
    loadSummaries()
    onSaved?.()
  }

  const rows: LedgerRow[] = ledgerEmployees(employees, summaries).map(emp => {
    const slip = summaries[emp.id]
    if (slip?.유형 === 'generated') {
      return { employee: emp, status: 'generated', totalPayment: slip.지급합계 ?? 0, totalDeduction: slip.공제합계 ?? 0, netPay: slip.실지급액 ?? 0 }
    }
    if (slip?.file_path) {
      return { employee: emp, status: 'file', totalPayment: 0, totalDeduction: 0, netPay: 0 }
    }
    return { employee: emp, status: 'none', totalPayment: 0, totalDeduction: 0, netPay: 0 }
  })

  const filtered = rows.filter(r =>
    (!typeFilter || r.employee.employee_type === typeFilter) &&
    (!deptFilter || r.employee.department.includes(deptFilter)) &&
    (!nameFilter || r.employee.name.includes(nameFilter))
  )

  const totalPayment = filtered.reduce((s, r) => s + r.totalPayment, 0)
  const totalDeduction = filtered.reduce((s, r) => s + r.totalDeduction, 0)
  const netPay = totalPayment - totalDeduction

  async function handleExportExcel() {
    if (filtered.length === 0) return
    setExportingExcel(true)
    try {
      const generatedIds = filtered.filter(r => r.status === 'generated').map(r => r.employee.id)
      interface DetailRow { employee_id: string; 지급내역?: Array<{ 항목: string; 금액: number }>; 공제내역?: Array<{ 항목: string; 금액: number }> }
      const detailMap = new Map<string, DetailRow>()
      if (generatedIds.length > 0) {
        const { data } = await supabase
          .from('payslips')
          .select('employee_id, 지급내역, 공제내역')
          .eq('period', period)
          .in('employee_id', generatedIds)
          .returns<DetailRow[]>()
        for (const row of data ?? []) detailMap.set(row.employee_id, row)
      }
      await exportPayrollLedgerToExcel({
        period,
        payDate: defaultPayDate(period),
        rows: filtered.map(r => {
          const detail = detailMap.get(r.employee.id)
          return {
            department: r.employee.department,
            name: r.employee.name,
            payments: (detail?.지급내역 ?? []).map(p => ({ label: p.항목, amount: p.금액 })),
            deductions: (detail?.공제내역 ?? []).map(d => ({ label: d.항목, amount: d.금액 })),
          }
        }),
      })
    } finally {
      setExportingExcel(false)
    }
  }

  async function handleBulkApplyInsurance() {
    if (Object.keys(healthInsuranceData).length === 0) return
    if (!confirm('업로드한 4대보험 고지액을 이번 달 급여명세서에 작성 상태와 관계없이 반영할까요?')) return
    setBulkApplying(true)
    try {
      // 작성완료 여부와 관계없이 이 귀속월의 명세서를 모두 읽는다(명세서가 없는 직원은 새로 만들지 않는다)
      const { data: slips, error: loadError } = await supabase
        .from('payslips')
        .select('id, employee_id, file_path, 지급합계, 지급내역, 공제내역')
        .eq('period', period)
        .returns<BulkApplySlip[]>()
      if (loadError) {
        alert('명세서를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.')
        return
      }
      const plan = planInsuranceBulkApply({
        slips: slips ?? [],
        employees,
        notice: healthInsuranceData,
        employmentUploaded: !!insuranceCsvNames.employment,
      })
      const updatedRows: Array<{ name: string; changes: Array<{ label: string; from: number; to: number }> }> = []
      const excluded = [...plan.excluded]
      for (const u of plan.updates) {
        // 4대보험 줄과 그에 따른 공제합계·실지급액만 저장한다(지급항목·소득세·근로시간·작성 상태는 건드리지 않음)
        const { error } = await supabase.from('payslips').update(u.patch).eq('id', u.slipId).eq('period', period)
        if (error) excluded.push({ name: u.name, reason: '저장 실패 — 다시 시도해주세요' })
        else updatedRows.push({ name: u.name, changes: u.changes })
      }
      setBulkApplyResult({
        updatedRows,
        unchangedNames: plan.unchangedNames,
        unmatchedNames: plan.unmatchedNames,
        excluded,
        unknownNoticeNames: plan.unknownNoticeNames,
      })
      loadSummaries()
    } finally {
      setBulkApplying(false)
    }
  }

  function toggleBulkSelect(id: string) {
    setBulkSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleBulkSelectAll() {
    setBulkSelectedIds(prev =>
      prev.size === filtered.length ? new Set() : new Set(filtered.map(r => r.employee.id))
    )
  }

  async function handleBulkDownloadPayslips(format: 'excel' | 'pdf' | 'image') {
    if (bulkSelectedIds.size === 0) return
    setShowFormatPicker(false)
    setDownloadingPayslips(true)
    try {
      interface SlipRow {
        employee_id: string
        work_start: string | null
        work_end: string | null
        message: string | null
        지급내역: Array<{ 항목: string; 금액: number; 시간?: number }> | null
        공제내역: Array<{ 항목: string; 금액: number }> | null
      }
      const ids = Array.from(bulkSelectedIds)
      const { start: monthStart, end: monthEnd } = monthRange(period)
      const [{ data: slips }, { data: payrollInfos }, { data: otReqs }, { data: compLeave }, { data: leaves }] = await Promise.all([
        supabase
          .from('payslips')
          .select('employee_id, work_start, work_end, message, 지급내역, 공제내역')
          .eq('period', period)
          .eq('유형', 'generated')
          .in('employee_id', ids)
          .returns<SlipRow[]>(),
        supabase
          .from('employee_payroll_info')
          .select('employee_id, birth_date')
          .in('employee_id', ids)
          .returns<{ employee_id: string; birth_date: string | null }[]>(),
        supabase
          .from('overtime_requests')
          .select('id, employee_id, date, planned_start, planned_end')
          .in('employee_id', ids)
          .eq('status', 'approved')
          .gte('date', monthStart)
          .lte('date', monthEnd)
          .returns<{ id: string; employee_id: string; date: string; planned_start: string; planned_end: string }[]>(),
        supabase
          .from('substitute_history')
          .select('related_request_id')
          .not('related_request_id', 'is', null)
          .returns<{ related_request_id: string | null }[]>(),
        supabase
          .from('leave_requests')
          .select('employee_id, start_date, end_date, days')
          .in('employee_id', ids)
          .eq('status', 'approved')
          .lte('start_date', monthEnd)
          .gte('end_date', monthStart)
          .returns<{ employee_id: string; start_date: string; end_date: string; days: number }[]>(),
      ])
      // 미리보기(PayslipGeneratorPanel)와 동일하게: 대체휴무로 처리된 야근은 제외하고 직원별로 집계
      const compLeaveIds = new Set((compLeave ?? []).map(r => r.related_request_id))
      const otByEmp = new Map<string, { extended: number; night: number; holiday: number }>()
      for (const r of otReqs ?? []) {
        if (compLeaveIds.has(r.id)) continue
        const bd = calculateOvertimeBreakdown(r.date, r.planned_start, r.planned_end)
        const acc = otByEmp.get(r.employee_id) ?? { extended: 0, night: 0, holiday: 0 }
        acc.extended += bd.extendedMinutes
        acc.night += bd.nightMinutes
        acc.holiday += bd.holidayMinutes + bd.holidayOvertimeMinutes + bd.holidayNightMinutes + bd.holidayOvertimeNightMinutes
        otByEmp.set(r.employee_id, acc)
      }
      const leaveDaysByEmp = new Map<string, number>()
      for (const l of leaves ?? []) {
        leaveDaysByEmp.set(l.employee_id, (leaveDaysByEmp.get(l.employee_id) ?? 0) + leaveDaysWithin([l], monthStart, monthEnd))
      }
      const businessDays = countBusinessDays(monthStart, monthEnd)
      const slipByEmpId = new Map((slips ?? []).map(s => [s.employee_id, s]))
      const birthDateByEmpId = new Map((payrollInfos ?? []).map(p => [p.employee_id, p.birth_date]))
      const empById = new Map(employees.map(e => [e.id, e]))
      const payDate = defaultPayDate(period)
      const exportFn = format === 'excel' ? exportPayslipToExcel : format === 'pdf' ? exportPayslipToPdf : exportPayslipToImage

      let downloaded = 0
      const skipped: string[] = []
      for (const id of ids) {
        const emp = empById.get(id)
        const slip = slipByEmpId.get(id)
        if (!emp || !slip) { if (emp) skipped.push(emp.name); continue }
        const ot = otByEmp.get(id) ?? { extended: 0, night: 0, holiday: 0 }
        // 시간 정보가 없는 예전 저장분은 승인된 야근신청 집계 시간으로 대신 채움 (미리보기와 동일)
        const autoHoursByLabel: Record<string, number> = {
          '연장근로수당': ot.extended / 60,
          '야간근로수당': ot.night / 60,
          '휴일근로수당': ot.holiday / 60,
        }
        const payments = (slip.지급내역 ?? []).map(p => ({ label: p.항목, amount: p.금액, hours: p.시간 ?? autoHoursByLabel[p.항목] }))
        const hoursOf = (label: string) => payments.find(p => p.label === label)?.hours ?? 0
        const leaveDays = leaveDaysByEmp.get(id) ?? 0
        const workDays = Math.max(0, businessDays - leaveDays)
        const baseHours = workDays * 8
        const workStats = {
          totalWorkDays: `${workDays}일`,
          totalMinutes: Math.round((baseHours + hoursOf('연장근로수당') + hoursOf('휴일근로수당')) * 60),
          baseMinutes: baseHours * 60,
          extendedMinutes: Math.round(hoursOf('연장근로수당') * 60),
          nightMinutes: Math.round(hoursOf('야간근로수당') * 60),
          holidayMinutes: Math.round(hoursOf('휴일근로수당') * 60),
          leaveMinutes: leaveDays > 0 ? leaveDays * 8 * 60 : null,
          etcMinutes: null,
        }
        const deductions = (slip.공제내역 ?? []).map(d => ({ label: d.항목, amount: d.금액 }))
        const calcMethods = payments
          .filter(p => DEFAULT_CALC_FORMULAS[p.label])
          .map(p => ({ label: p.label, formula: DEFAULT_CALC_FORMULAS[p.label] }))
        await exportFn({
          period,
          payDate,
          employeeName: emp.name,
          birthDate: birthDateByEmpId.get(id) ?? null,
          department: emp.department,
          hireDate: emp.hire_date,
          workStart: slip.work_start,
          workEnd: slip.work_end,
          payments,
          deductions,
          workStats,
          calcMethods,
          message: slip.message,
        })
        downloaded++
        // 브라우저가 다운로드를 여러 개 연속으로 막지 않도록 살짝 간격을 둠
        await new Promise(resolve => setTimeout(resolve, 300))
      }
      if (skipped.length > 0) {
        alert(`${downloaded}건 다운로드 완료 · 작성완료 상태가 아니어서 건너뜀: ${skipped.join(', ')}`)
      }
    } finally {
      setDownloadingPayslips(false)
    }
  }

  async function handleResetToDraft(employeeId: string, employeeName: string) {
    if (!confirm(`${employeeName}님의 상태를 미작성으로 되돌릴까요?\n입력해둔 지급·공제 항목 내용은 그대로 남아있고, 다시 열어서 저장하면 작성완료로 돌아갑니다.`)) return
    const { error } = await supabase.from('payslips').update({ 유형: null }).eq('employee_id', employeeId).eq('period', period)
    if (error) {
      alert('되돌리기에 실패했습니다. 잠시 후 다시 시도해주세요.')
      return
    }
    if (selectedEmpId === employeeId) setSelectedEmpId('')
    loadSummaries()
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-dark-200 p-4 flex flex-wrap items-center justify-center gap-3">
        <button onClick={() => setPeriod(p => shiftPeriod(p, -1))} className="p-1.5 rounded-lg hover:bg-dark-50 text-dark-500">
          <ChevronLeft size={16} />
        </button>
        <span className="text-sm font-semibold text-dark-800 w-20 text-center">{period}</span>
        <button onClick={() => setPeriod(p => shiftPeriod(p, 1))} className="p-1.5 rounded-lg hover:bg-dark-50 text-dark-500">
          <ChevronRight size={16} />
        </button>
        <span className="text-xs text-dark-400 ml-2">지급(예정)일 {defaultPayDate(period)}</span>
      </div>

      <div className="bg-white rounded-xl border border-dark-200 p-4">
        <button
          type="button"
          onClick={() => setShowInsurancePopup(true)}
          className="text-xs font-semibold text-dark-600 mb-2 hover:text-primary-600 hover:underline transition-colors text-left"
        >
          4대보험 고지내역 업로드 (직원명으로 매칭돼 전 직원 공제항목에 자동입력) — 클릭해서 인식 내역 확인
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <label className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg cursor-pointer transition-colors ${insuranceCsvNames.nationalPension ? 'text-amber-700 bg-amber-50 border border-amber-200 hover:bg-amber-100' : 'text-dark-600 border border-dark-200 hover:bg-dark-50'}`}>
            <Upload size={13} /> 국민연금
            <input type="file" accept=".csv" onChange={handleNationalPensionCsvUpload} className="hidden" />
          </label>
          <label className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg cursor-pointer transition-colors ${insuranceCsvNames.health ? 'text-amber-700 bg-amber-50 border border-amber-200 hover:bg-amber-100' : 'text-dark-600 border border-dark-200 hover:bg-dark-50'}`}>
            <Upload size={13} /> 건강보험·장기요양보험
            <input type="file" accept=".csv" onChange={handleHealthCsvUpload} className="hidden" />
          </label>
          <label className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg cursor-pointer transition-colors ${insuranceCsvNames.employment ? 'text-amber-700 bg-amber-50 border border-amber-200 hover:bg-amber-100' : 'text-dark-600 border border-dark-200 hover:bg-dark-50'}`}>
            <Upload size={13} /> 고용보험
            <input type="file" accept=".csv" onChange={handleEmploymentCsvUpload} className="hidden" />
          </label>
          {(insuranceCsvNames.health || insuranceCsvNames.nationalPension || insuranceCsvNames.employment) && (
            <span className="text-xs text-dark-400">
              {insuranceCsvNames.nationalPension && `국민연금: ${insuranceCsvNames.nationalPension}`}
              {insuranceCsvNames.nationalPension && (insuranceCsvNames.health || insuranceCsvNames.employment) && ' / '}
              {insuranceCsvNames.health && `건강보험·장기요양보험: ${insuranceCsvNames.health}`}
              {insuranceCsvNames.health && insuranceCsvNames.employment && ' / '}
              {insuranceCsvNames.employment && `고용보험: ${insuranceCsvNames.employment}`}
              {' '}({Object.keys(healthInsuranceData).length}명 인식)
            </span>
          )}
          {Object.keys(healthInsuranceData).length > 0 && (
            <button
              type="button"
              onClick={handleBulkApplyInsurance}
              disabled={bulkApplying}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-primary-700 bg-primary-50 border border-primary-200 rounded-lg hover:bg-primary-100 transition-colors disabled:opacity-50"
            >
              {bulkApplying ? '반영 중...' : '4대보험 고지액 일괄반영'}
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-dark-200 p-4 text-center">
          <p className="text-xs text-dark-400 mb-1">급여대상자</p>
          <p className="text-lg font-bold text-dark-900">{filtered.length}명</p>
        </div>
        <div className="bg-white rounded-xl border border-dark-200 p-4 text-center">
          <p className="text-xs text-dark-400 mb-1">세전 총 지급합계</p>
          <p className="text-lg font-bold text-dark-900">{fmt(totalPayment)}원</p>
        </div>
        <div className="bg-white rounded-xl border border-dark-200 p-4 text-center">
          <p className="text-xs text-dark-400 mb-1">공제합계</p>
          <p className="text-lg font-bold text-dark-900">{fmt(totalDeduction)}원</p>
        </div>
        <div className="bg-white rounded-xl border border-dark-200 p-4 text-center">
          <p className="text-xs text-dark-400 mb-1">공제 후 지급액</p>
          <p className="text-lg font-bold text-dark-900">{fmt(netPay)}원</p>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-dark-200 p-4 flex flex-wrap items-center gap-2">
        <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} className="px-3 py-2 text-sm border border-dark-200 rounded-lg bg-white">
          <option value="">직원구분 전체</option>
          <option value="office">사무직</option>
          <option value="field">현장직</option>
        </select>
        <input
          type="text"
          value={deptFilter}
          onChange={e => setDeptFilter(e.target.value)}
          placeholder="부서"
          className="px-3 py-2 text-sm border border-dark-200 rounded-lg w-28"
        />
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-300" />
          <input
            type="text"
            value={nameFilter}
            onChange={e => setNameFilter(e.target.value)}
            placeholder="사원명을 입력하세요"
            className="pl-7 pr-3 py-2 text-sm border border-dark-200 rounded-lg"
          />
        </div>
        <button
          type="button"
          onClick={handleExportExcel}
          disabled={exportingExcel || filtered.length === 0}
          className="ml-auto flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-dark-700 bg-white border border-dark-200 rounded-lg hover:bg-dark-50 transition-colors disabled:opacity-50"
        >
          <FileSpreadsheet size={14} />
          {exportingExcel ? '생성 중...' : '급여대장 엑셀 다운로드'}
        </button>
      </div>

      <div ref={splitRef} className="flex items-start w-full">
        <div style={{ width: `${leftWidthPct}%` }} className="min-w-0 pr-2">
          {loading ? (
            <div className="bg-white rounded-2xl border border-dark-100 py-16 text-center text-sm text-dark-400">불러오는 중...</div>
          ) : (
          <div className="bg-white rounded-2xl border border-dark-100 shadow-[0_1px_3px_rgba(0,0,0,0.04)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-dark-100 bg-dark-50">
                    <th className="px-4 py-3 w-8">
                      <input
                        type="checkbox"
                        checked={filtered.length > 0 && bulkSelectedIds.size === filtered.length}
                        onChange={toggleBulkSelectAll}
                        className="rounded border-dark-300"
                      />
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-dark-500 whitespace-nowrap">상태</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-dark-500 whitespace-nowrap">사원명</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-dark-400 whitespace-nowrap">부서</th>
                    <th className="px-4 py-3 text-center text-xs font-semibold text-dark-400 whitespace-nowrap">입사일</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-dark-500 whitespace-nowrap">지급합계</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-dark-500 whitespace-nowrap">공제합계</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-dark-500 whitespace-nowrap">공제 후 지급액</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-dark-50">
                  {filtered.map(r => {
                    const s = statusLabel(r.status)
                    const selected = r.employee.id === selectedEmpId
                    return (
                      <tr
                        key={r.employee.id}
                        onClick={() => trySelectEmployee(r.employee.id)}
                        className={`cursor-pointer transition-colors ${selected ? 'bg-primary-50' : 'hover:bg-dark-50'}`}
                      >
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            checked={bulkSelectedIds.has(r.employee.id)}
                            onChange={() => toggleBulkSelect(r.employee.id)}
                            onClick={e => e.stopPropagation()}
                            className="rounded border-dark-300"
                          />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1">
                            <span className={`px-2 py-1 rounded-md text-xs font-medium whitespace-nowrap ${s.cls}`}>{s.text}</span>
                            {r.status === 'generated' && (
                              <button
                                type="button"
                                onClick={e => { e.stopPropagation(); handleResetToDraft(r.employee.id, r.employee.name) }}
                                title="미작성으로 되돌리기"
                                className="p-0.5 text-dark-300 hover:text-warning-600 rounded"
                              >
                                <X size={12} />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={e => { e.stopPropagation(); openInfoPopup(r.employee) }}
                            className="font-medium text-primary-600 hover:underline"
                          >
                            {r.employee.name}
                          </button>
                          {!r.employee.is_active && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-dark-100 text-dark-500">퇴직</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-dark-400 whitespace-nowrap">{r.employee.department}</td>
                        <td className="px-4 py-3 text-center text-xs text-dark-500 whitespace-nowrap">{r.employee.hire_date ?? '-'}</td>
                        <td className="px-4 py-3 text-right text-dark-700 whitespace-nowrap">{fmt(r.totalPayment)}</td>
                        <td className="px-4 py-3 text-right text-dark-700 whitespace-nowrap">{fmt(r.totalDeduction)}</td>
                        <td className="px-4 py-3 text-right font-semibold text-dark-900 whitespace-nowrap">{fmt(r.netPay)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 relative">
            <span className="text-xs text-dark-400 whitespace-nowrap">{bulkSelectedIds.size}명 선택됨</span>
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowFormatPicker(v => !v)}
                disabled={bulkSelectedIds.size === 0 || downloadingPayslips}
                className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-dark-700 bg-white border border-dark-200 rounded-lg hover:bg-dark-50 transition-colors disabled:opacity-50"
              >
                <FileSpreadsheet size={14} />
                {downloadingPayslips ? '다운로드 중...' : '선택 급여명세서 일괄 다운로드'}
              </button>
              {showFormatPicker && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setShowFormatPicker(false)} />
                  <div className="absolute right-0 top-full mt-1 z-20 bg-white border border-dark-200 rounded-lg shadow-lg py-1 w-36">
                    <button type="button" onClick={() => handleBulkDownloadPayslips('excel')} className="w-full text-left px-3 py-2 text-sm text-dark-700 hover:bg-dark-50">엑셀 (.xlsx)</button>
                    <button type="button" onClick={() => handleBulkDownloadPayslips('pdf')} className="w-full text-left px-3 py-2 text-sm text-dark-700 hover:bg-dark-50">PDF</button>
                    <button type="button" onClick={() => handleBulkDownloadPayslips('image')} className="w-full text-left px-3 py-2 text-sm text-dark-700 hover:bg-dark-50">이미지 (.png)</button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        <div
          onMouseDown={handleDividerMouseDown}
          className="w-1.5 self-stretch shrink-0 cursor-col-resize bg-dark-100 hover:bg-primary-300 active:bg-primary-400 rounded-full transition-colors"
          title="드래그해서 비율 조정"
        />

        <div style={{ width: `${100 - leftWidthPct}%` }} className="payslip-sticky-panel min-w-0 pl-2 sticky top-4">
          {selectedEmpId ? (
            <PayslipGeneratorPanel
              key={period}
              employees={employees}
              period={period}
              empId={selectedEmpId}
              onEmpIdChange={setSelectedEmpId}
              onSaved={handleSaved}
              healthInsuranceData={healthInsuranceData}
              insuranceCsvStatus={{
                nationalPension: !!insuranceCsvNames.nationalPension,
                health: !!insuranceCsvNames.health,
                employment: !!insuranceCsvNames.employment,
              }}
              onDirtyChange={setGeneratorDirty}
            />
          ) : (
            <div className="bg-white rounded-2xl border border-dark-100 py-16 text-center text-sm text-dark-400">
              왼쪽 목록에서 직원을 선택하세요
            </div>
          )}
        </div>
      </div>

      {infoPopupEmp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setInfoPopupEmp(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-dark-100">
              <p className="text-base font-bold text-dark-900">사원 정보</p>
              <button onClick={() => setInfoPopupEmp(null)} className="p-1.5 rounded-lg hover:bg-dark-100"><X size={18} className="text-dark-500" /></button>
            </div>
            <div className="px-5 py-4 space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-dark-400">이름</span><span className="font-medium text-dark-800">{infoPopupEmp.name}</span></div>
              <div className="flex justify-between"><span className="text-dark-400">부서</span><span className="text-dark-700">{infoPopupEmp.department}</span></div>
              <div className="flex justify-between"><span className="text-dark-400">직원구분</span><span className="text-dark-700">{infoPopupEmp.employee_type === 'office' ? '사무직' : '현장직'}</span></div>
              <div className="flex justify-between"><span className="text-dark-400">입사일</span><span className="text-dark-700">{infoPopupEmp.hire_date ?? '-'}</span></div>
              <div className="flex justify-between"><span className="text-dark-400">시급</span><span className="text-dark-700">{fmt(infoPopupEmp.hourly_wage ?? 0)}원</span></div>
              <div className="border-t border-dark-100 my-2" />
              {infoPopupLoading ? (
                <p className="text-xs text-dark-400 text-center py-2">불러오는 중...</p>
              ) : infoPopupPayroll ? (
                <>
                  <div className="flex justify-between"><span className="text-dark-400">월급</span><span className="text-dark-700">{fmt(infoPopupPayroll.base_salary)}원</span></div>
                  <div className="flex justify-between"><span className="text-dark-400">연봉</span><span className="text-dark-700">{fmt(infoPopupPayroll.annual_salary)}원</span></div>
                  <div className="flex justify-between"><span className="text-dark-400">급여은행</span><span className="text-dark-700">{infoPopupPayroll.salary_bank || '-'}</span></div>
                  <div className="flex justify-between"><span className="text-dark-400">급여계좌</span><span className="text-dark-700">{infoPopupPayroll.salary_account || '-'}</span></div>
                </>
              ) : (
                <p className="text-xs text-dark-400 text-center py-2">등록된 급여정보가 없습니다</p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-dark-100">
              <button
                onClick={() => { trySelectEmployee(infoPopupEmp.id); setInfoPopupEmp(null) }}
                className="px-4 py-2 text-sm font-medium text-white bg-primary-500 rounded-lg hover:bg-primary-600"
              >
                급여명세서 보기
              </button>
            </div>
          </div>
        </div>
      )}

      {showInsurancePopup && (() => {
        const activeEmployees = employees.filter(e => e.is_active)
        const rows = activeEmployees
          .map(emp => {
            const ins = healthInsuranceData[emp.name]
            const nationalPension = ins?.nationalPension ?? 0
            const health = ins?.health ?? 0
            const longTermCare = ins?.longTermCare ?? 0
            const employment = ins?.employment ?? 0
            // 고용보험은 대상자만 고지파일 명단에 오르므로, 다른 보험은 매칭됐는데
            // 고용보험만 파일에 없는 경우는 "미매칭"이 아니라 "고용보험 비대상자"임
            const employmentNotApplicable = !!ins && ins.employment == null
            return {
              emp,
              matched: !!ins,
              nationalPension, health, longTermCare, employment, employmentNotApplicable,
              sum: nationalPension + health + longTermCare + employment,
            }
          })
          .filter(r => !insuranceSearch || r.emp.name.includes(insuranceSearch))
          .sort((a, b) => {
            if (a.matched !== b.matched) return a.matched ? 1 : -1
            return a.emp.name.localeCompare(b.emp.name, 'ko')
          })
        const unmatchedCount = rows.filter(r => !r.matched).length
        const sumOf = (key: 'nationalPension' | 'health' | 'longTermCare' | 'employment' | 'sum') => rows.reduce((s, r) => s + r[key], 0)

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setShowInsurancePopup(false)}>
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between px-5 py-4 border-b border-dark-100">
                <div>
                  <p className="text-base font-bold text-dark-900">4대보험 고지내역 확인</p>
                  <p className="text-xs text-dark-400 mt-0.5">{period} · 업로드한 CSV에서 인식된 금액을 사원명 기준으로 대조해보세요</p>
                </div>
                <button onClick={() => setShowInsurancePopup(false)} className="p-1.5 rounded-lg hover:bg-dark-100"><X size={18} className="text-dark-500" /></button>
              </div>

              <div className="px-5 py-3 border-b border-dark-100 flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-300" />
                  <input
                    type="text"
                    value={insuranceSearch}
                    onChange={e => setInsuranceSearch(e.target.value)}
                    placeholder="사원명 검색"
                    className="pl-7 pr-3 py-1.5 text-xs border border-dark-200 rounded-lg"
                  />
                </div>
                <span className="text-xs text-dark-500">
                  전체 {activeEmployees.length}명 중 <b className="text-dark-800">{activeEmployees.length - unmatchedCount}명 인식</b>
                  {unmatchedCount > 0 && <span className="text-warning-600 font-medium"> · {unmatchedCount}명 미매칭</span>}
                </span>
                {(insuranceCsvNames.health || insuranceCsvNames.nationalPension || insuranceCsvNames.employment) && (
                  <span className="text-xs text-dark-400 w-full">
                    {insuranceCsvNames.nationalPension && `국민연금: ${insuranceCsvNames.nationalPension}`}
                    {insuranceCsvNames.nationalPension && (insuranceCsvNames.health || insuranceCsvNames.employment) && ' · '}
                    {insuranceCsvNames.health && `건강보험·장기요양보험: ${insuranceCsvNames.health}`}
                    {insuranceCsvNames.health && insuranceCsvNames.employment && ' · '}
                    {insuranceCsvNames.employment && `고용보험: ${insuranceCsvNames.employment}`}
                  </span>
                )}
              </div>

              <div className="overflow-y-auto flex-1">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-white">
                    <tr className="border-b border-dark-100 bg-dark-50">
                      <th className="px-4 py-2.5 text-left text-xs font-semibold text-dark-500">사원명</th>
                      <th className="px-4 py-2.5 text-left text-xs font-semibold text-dark-400">부서</th>
                      <th className="px-4 py-2.5 text-right text-xs font-semibold text-dark-500">국민연금</th>
                      <th className="px-4 py-2.5 text-right text-xs font-semibold text-dark-500">건강보험</th>
                      <th className="px-4 py-2.5 text-right text-xs font-semibold text-dark-500">장기요양보험</th>
                      <th className="px-4 py-2.5 text-right text-xs font-semibold text-dark-500">고용보험</th>
                      <th className="px-4 py-2.5 text-right text-xs font-semibold text-dark-700">합계</th>
                      <th className="px-4 py-2.5 text-center text-xs font-semibold text-dark-400">상태</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dark-50">
                    {rows.length === 0 ? (
                      <tr><td colSpan={8} className="py-12 text-center text-sm text-dark-400">대상 직원이 없습니다</td></tr>
                    ) : rows.map(r => (
                      <tr key={r.emp.id} className={!r.matched ? 'bg-warning-50/60' : undefined}>
                        <td className="px-4 py-2.5 font-medium text-dark-800">{r.emp.name}</td>
                        <td className="px-4 py-2.5 text-xs text-dark-400">{r.emp.department}</td>
                        <td className="px-4 py-2.5 text-right text-dark-700">{fmt(r.nationalPension)}</td>
                        <td className="px-4 py-2.5 text-right text-dark-700">{fmt(r.health)}</td>
                        <td className="px-4 py-2.5 text-right text-dark-700">{fmt(r.longTermCare)}</td>
                        <td className="px-4 py-2.5 text-right text-dark-700">
                          {r.employmentNotApplicable ? <span className="text-dark-300">비대상</span> : fmt(r.employment)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-semibold text-dark-900">{fmt(r.sum)}</td>
                        <td className="px-4 py-2.5 text-center">
                          {r.matched ? (
                            <span className="px-2 py-0.5 rounded-md text-xs font-medium bg-primary-100 text-primary-700">매칭</span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-md text-xs font-medium bg-warning-100 text-warning-700">미매칭</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {rows.length > 0 && (
                    <tfoot>
                      <tr className="border-t border-dark-200 bg-dark-50 font-semibold">
                        <td className="px-4 py-2.5 text-dark-700" colSpan={2}>합계</td>
                        <td className="px-4 py-2.5 text-right text-dark-800">{fmt(sumOf('nationalPension'))}</td>
                        <td className="px-4 py-2.5 text-right text-dark-800">{fmt(sumOf('health'))}</td>
                        <td className="px-4 py-2.5 text-right text-dark-800">{fmt(sumOf('longTermCare'))}</td>
                        <td className="px-4 py-2.5 text-right text-dark-800">{fmt(sumOf('employment'))}</td>
                        <td className="px-4 py-2.5 text-right text-dark-900">{fmt(sumOf('sum'))}</td>
                        <td />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>

              {unmatchedCount > 0 && (
                <div className="px-5 py-3 border-t border-dark-100 bg-warning-50 text-xs text-warning-700">
                  미매칭 직원은 CSV 안의 이름 표기가 시스템 사원명과 다르거나(공백·오탈자 등), 해당 보험 파일에 이 달 내역이 없는 경우예요. 공제항목에서 직접 확인·수정해주세요.
                </div>
              )}
            </div>
          </div>
        )
      })()}

      {bulkApplyResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setBulkApplyResult(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-dark-100">
              <div>
                <p className="text-base font-bold text-dark-900">일괄 반영 결과</p>
                <p className="text-xs text-dark-400 mt-0.5">
                  적용 {bulkApplyResult.updatedRows.length}명
                  {bulkApplyResult.unchangedNames.length > 0 && ` · 변동 없음 ${bulkApplyResult.unchangedNames.length}명`}
                  {` · 미매칭 ${bulkApplyResult.unmatchedNames.length}명`}
                  {` · 제외 ${bulkApplyResult.excluded.length}명`}
                </p>
              </div>
              <button onClick={() => setBulkApplyResult(null)} className="p-1.5 rounded-lg hover:bg-dark-100"><X size={18} className="text-dark-500" /></button>
            </div>
            <div className="overflow-y-auto flex-1 px-5 py-4 space-y-3">
              {bulkApplyResult.updatedRows.length === 0 ? (
                <p className="text-sm text-dark-400 text-center py-4">갱신된 항목이 없습니다.</p>
              ) : bulkApplyResult.updatedRows.map((row, i) => (
                <div key={i} className="border border-dark-100 rounded-lg px-3 py-2.5">
                  <p className="text-sm font-semibold text-dark-800 mb-1.5">{row.name}</p>
                  <div className="space-y-1">
                    {row.changes.map((c, j) => (
                      <div key={j} className="flex items-center justify-between text-xs">
                        <span className="text-dark-500">{c.label}</span>
                        <span className="text-dark-700">
                          {fmt(c.from)} <span className="text-primary-500">→</span> <span className="font-semibold text-primary-600">{fmt(c.to)}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {bulkApplyResult.unchangedNames.length > 0 && (
                <div className="border-t border-dark-100 pt-3">
                  <p className="text-xs font-semibold text-dark-600 mb-1">이미 고지액과 같아 변동 없음</p>
                  <p className="text-xs text-dark-500">{bulkApplyResult.unchangedNames.join(', ')}</p>
                </div>
              )}
              {bulkApplyResult.unmatchedNames.length > 0 && (
                <div className="border-t border-dark-100 pt-3">
                  <p className="text-xs font-semibold text-warning-600 mb-1">고지서에 이름이 없어 기존 값 유지 (미매칭)</p>
                  <p className="text-xs text-dark-500">{bulkApplyResult.unmatchedNames.join(', ')}</p>
                </div>
              )}
              {bulkApplyResult.excluded.length > 0 && (
                <div className="border-t border-dark-100 pt-3">
                  <p className="text-xs font-semibold text-warning-600 mb-1">제외 사유</p>
                  <div className="space-y-0.5">
                    {bulkApplyResult.excluded.map((x, i) => (
                      <p key={i} className="text-xs text-dark-500"><span className="font-medium text-dark-700">{x.name}</span> — {x.reason}</p>
                    ))}
                  </div>
                </div>
              )}
              {bulkApplyResult.unknownNoticeNames.length > 0 && (
                <div className="border-t border-dark-100 pt-3">
                  <p className="text-xs font-semibold text-warning-600 mb-1">고지서에는 있지만 직원 명단에 없는 이름</p>
                  <p className="text-xs text-dark-500">{bulkApplyResult.unknownNoticeNames.join(', ')}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
