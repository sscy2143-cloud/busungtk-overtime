import { useState, useEffect, useRef, type ReactNode } from 'react'
import { Receipt, Plus, ChevronUp, Camera, ImagePlus, X, FileText, CheckCircle, AlertTriangle, Copy, Wallet, Check } from 'lucide-react'
import imageCompression from 'browser-image-compression'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import type { Expense, ExpenseCategory, PaymentMethod } from '../types'
import { EXPENSE_CATEGORY_LABEL, PAYMENT_METHOD_LABEL } from '../types'
import { PeriodControl, SortSelect, AdvancedToggle, FilterRow, MultiChips, ActiveChips, type ActiveChip } from '../components/common/ListFilter'
import { ym } from '../utils/list-period'
import {
  expenseStage, STAGE_LABEL, summarizeExpenses, EXPENSE_TABS, matchTab, applyExpenseFilter, sortExpenses,
  defaultExpenseFilter, expenseActiveCount, EXPENSE_SORT_LABEL, periodText, sameExpenses, formatAmountInput,
  koreanWon, parseDescription, isPdfPath, receiptFileError, missingFields, localToday, localYesterday,
  dayLabel, shortDateOf, paidAmountOf,
  type ExpenseStage, type ExpenseTab, type ExpenseListFilter,
} from '../utils/expense-list'

/** 사진이면 HEIC→JPG 변환·압축하고, 저장용 파일 이름을 만든다 (Supabase Storage 는 한글 이름 불가) */
async function processFile(file: File): Promise<{ file: File; fileName: string } | null> {
  let processed = file

  // HEIC → JPEG 변환
  if (file.type === 'image/heic' || file.type === 'image/heif' || /\.hei[cf]$/i.test(file.name)) {
    try {
      const heic2any = (await import('heic2any')).default
      const blob = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.85 }) as Blob
      processed = new File([blob], file.name.replace(/\.hei[cf]$/i, '.jpg'), { type: 'image/jpeg' })
    } catch {
      alert('HEIC 사진 변환에 실패했습니다. 다른 사진으로 다시 올려 주세요.')
      return null
    }
  }

  // 사진 압축 (PDF 제외)
  if (processed.type.startsWith('image/')) {
    try {
      processed = await imageCompression(processed, { maxSizeMB: 1, maxWidthOrHeight: 2048, useWebWorker: true })
    } catch {
      // 압축 실패 시 원본 사용
    }
  }

  // 파일명: YYYYMMDD_receipt_랜덤.확장자 (날짜는 이 기기 시간 기준)
  const dateStr = localToday().replace(/-/g, '')
  const ext = processed.name.split('.').pop() ?? 'jpg'
  const rand = Math.random().toString(36).slice(2, 8)
  return { file: processed, fileName: `${dateStr}_receipt_${rand}.${ext}` }
}

const CATEGORIES: ExpenseCategory[] = ['meal', 'transport', 'supplies', 'other']
const PAYMENT_METHODS: PaymentMethod[] = ['card', 'transfer', 'cash', 'other']

/** 처리 단계별 색 (테마에 있는 색만 사용) */
const STAGE_STYLE: Record<ExpenseStage, { dot: string; text: string; pill: string }> = {
  review: { dot: 'bg-warning-500', text: 'text-warning-600', pill: 'bg-warning-50 text-warning-600 border-warning-400' },
  toPay: { dot: 'bg-primary-400', text: 'text-primary-700', pill: 'bg-primary-50 text-primary-700 border-primary-200' },
  toConfirm: { dot: 'bg-primary-600', text: 'text-primary-700', pill: 'bg-primary-500 text-white border-primary-500' },
  done: { dot: 'bg-success-500', text: 'text-success-600', pill: 'bg-success-50 text-success-600 border-success-400' },
  cancelRequested: { dot: 'bg-warning-400', text: 'text-warning-600', pill: 'bg-white text-warning-600 border-warning-400' },
  rejected: { dot: 'bg-danger-500', text: 'text-danger-600', pill: 'bg-danger-50 text-danger-600 border-danger-200' },
  cancelled: { dot: 'bg-dark-300', text: 'text-dark-500', pill: 'bg-dark-100 text-dark-500 border-dark-200' },
}

const INPUT_CLS = 'w-full px-3 py-2.5 text-base sm:text-sm border border-dark-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-400'

function formatWon(n: number) {
  return new Intl.NumberFormat('ko-KR').format(n) + '원'
}

/** 분류 이름 (기타는 직접 적은 분류를 함께) */
function categoryText(e: Pick<Expense, 'category' | 'description'>) {
  const other = e.category === 'other' ? parseDescription(e.description).category : ''
  return other ? `기타·${other}` : EXPENSE_CATEGORY_LABEL[e.category]
}

function methodText(e: Pick<Expense, 'payment_method' | 'description'>) {
  if (!e.payment_method) return ''
  const other = e.payment_method === 'other' ? parseDescription(e.description).payment : ''
  return other ? `기타·${other}` : PAYMENT_METHOD_LABEL[e.payment_method]
}

/** 지급액이 청구액과 다를 때 "(청구보다 2,000원 적게)" */
function diffText(e: Expense) {
  if (e.paid_amount == null || Number(e.paid_amount) === Number(e.amount)) return ''
  const d = Number(e.paid_amount) - Number(e.amount)
  return ` (청구보다 ${formatWon(Math.abs(d))} ${d < 0 ? '적게' : '많이'})`
}

/** 목록 한 줄 아래에 붙는 짧은 설명 */
function stageNote(e: Expense): string {
  switch (expenseStage(e)) {
    case 'review': return e.rejection_reason ? `담당자: ${e.rejection_reason}` : `제출 ${shortDateOf(e.created_at)}`
    case 'toPay': return e.approved_at ? `${shortDateOf(e.approved_at)} 승인 · 지급 기다리는 중` : '지급 기다리는 중'
    case 'toConfirm': return `${shortDateOf(e.paid_at)} ${formatWon(paidAmountOf(e))} 지급${diffText(e)}`
    case 'done': return `${shortDateOf(e.paid_at)} ${formatWon(paidAmountOf(e))} 받음`
    case 'cancelRequested': return e.cancel_reason ? `사유: ${e.cancel_reason}` : '담당자 확인 중'
    case 'rejected': return e.rejection_reason ? `사유: ${e.rejection_reason}` : ''
    default: return ''
  }
}

export function ExpensePage() {
  const { employee } = useAuth()
  const [expenses, setExpenses] = useState<Expense[]>([])
  const [loaded, setLoaded] = useState(false)

  // 목록 조건
  const [tab, setTab] = useState<ExpenseTab>('all')
  const [filter, setFilter] = useState<ExpenseListFilter>(() => defaultExpenseFilter())
  const [advOpen, setAdvOpen] = useState(false)

  // 입력 칸
  const [formOpen, setFormOpen] = useState(false)
  const [date, setDate] = useState(() => localToday())
  const [category, setCategory] = useState<ExpenseCategory>('meal')
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('card')
  const [amountText, setAmountText] = useState('')
  const [description, setDescription] = useState('')
  const [otherCategoryNote, setOtherCategoryNote] = useState('')
  const [otherPaymentNote, setOtherPaymentNote] = useState('')
  const [receiptFile, setReceiptFile] = useState<File | null>(null)
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [copiedNote, setCopiedNote] = useState<{ title: string; reason?: string } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // 상세·알림
  const [toast, setToast] = useState<string | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [detailExp, setDetailExp] = useState<Expense | null>(null)
  const [receiptImageUrl, setReceiptImageUrl] = useState<string | null>(null)
  const [cancelModal, setCancelModal] = useState<{ open: boolean; id: string; reason: string }>({ open: false, id: '', reason: '' })

  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const listRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!employee?.id) return
    fetchExpenses()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee?.id])

  // 상세의 영수증: 저장 경로면 10분짜리 링크를 받아 온다
  useEffect(() => {
    if (!detailExp?.receipt_url) { setReceiptImageUrl(null); return }
    if (detailExp.receipt_url.startsWith('http')) {
      setReceiptImageUrl(detailExp.receipt_url)
    } else {
      setReceiptImageUrl(null)
      supabase.storage.from('receipts').createSignedUrl(detailExp.receipt_url, 600)
        .then(({ data }) => setReceiptImageUrl(data?.signedUrl ?? null))
    }
  }, [detailExp?.receipt_url])

  // 고른 단계 탭이 가로 스크롤 밖에 있으면 보이게
  const tabsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = tabsRef.current
    const el = box?.querySelector('[aria-selected="true"]')
    if (!box || !el) return
    // 화면 위아래는 건드리지 않고 탭 줄만 옆으로 민다
    const b = box.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    if (r.left < b.left) box.scrollLeft -= b.left - r.left + 16
    else if (r.right > b.right) box.scrollLeft += r.right - b.right + 16
  }, [tab])

  // 상세 창은 Esc 로 닫기
  useEffect(() => {
    if (!detailExp) return
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setDetailExp(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [detailExp])

  async function fetchExpenses() {
    const { data, error } = await supabase
      .from('expenses')
      .select('*')
      .eq('employee_id', employee!.id)
      .order('created_at', { ascending: false })
    if (!error && data) setExpenses(data as Expense[])
    setLoaded(true)
  }

  function showToast(message: string) {
    setToast(message)
    setTimeout(() => setToast(null), 2500)
  }

  function patchExpense(id: string, patch: Partial<Expense>) {
    setExpenses((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e)))
    setDetailExp((prev) => (prev?.id === id ? { ...prev, ...patch } : prev))
  }

  async function confirmReceipt(id: string) {
    const now = new Date().toISOString()
    const ua = navigator.userAgent
    const isMobile = /Mobile|Android|iPhone/i.test(ua)
    const browser = /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : /Firefox/.test(ua) ? 'Firefox' : /Edge/.test(ua) ? 'Edge' : 'Other'
    const os = /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : 'Other'
    const deviceInfo = `${os} / ${browser}${isMobile ? ' (모바일)' : ' (PC)'}`

    const { error } = await supabase.rpc('confirm_expense_receipt', { p_expense_id: id, p_device: deviceInfo })
    if (error) {
      alert('수령 확인에 실패했습니다: ' + error.message)
      return
    }
    patchExpense(id, { employee_confirmed_at: now, confirmed_device: deviceInfo })
    showToast('수령 확인했습니다')
  }

  /** 목록에서 바로 누른 수령 확인: 받은 금액을 한 번 보여 주고 확인 */
  function quickConfirm(e: Expense) {
    const msg = `${dayLabel(e.date)} ${categoryText(e)}\n지급 금액 ${formatWon(paidAmountOf(e))}${diffText(e)}\n\n받으셨으면 [확인]을 눌러 주세요.`
    if (confirm(msg)) confirmReceipt(e.id)
  }

  async function requestCancel() {
    const { id, reason } = cancelModal
    if (!reason.trim()) return
    const now = new Date().toISOString()
    const { error } = await supabase.rpc('request_expense_cancel', { p_expense_id: id, p_reason: reason.trim() })
    if (error) {
      alert('취소 요청에 실패했습니다: ' + error.message)
      return
    }
    patchExpense(id, { cancel_requested_at: now, cancel_reason: reason.trim() })
    setCancelModal({ open: false, id: '', reason: '' })
    showToast('취소 요청을 보냈습니다')
  }

  // ── 목록 계산 ──
  const summary = summarizeExpenses(expenses)
  const base = applyExpenseFilter(expenses, filter)
  const tabCounts = Object.fromEntries(EXPENSE_TABS.map((t) => [t.key, base.filter((e) => matchTab(e, t.key)).length])) as Record<ExpenseTab, number>
  const visible = sortExpenses(base.filter((e) => matchTab(e, tab)), filter.sort)
  const claimTotal = visible.reduce((s, e) => s + Number(e.amount), 0)
  const receivedTotal = visible.filter((e) => ['toConfirm', 'done'].includes(expenseStage(e))).reduce((s, e) => s + paidAmountOf(e), 0)

  function patchFilter(p: Partial<ExpenseListFilter>) {
    setFilter((f) => ({ ...f, ...p }))
  }

  function resetFilter() {
    setFilter(defaultExpenseFilter())
    setTab('all')
  }

  /** 요약 칸·알림을 누르면: 그 단계만 보이게 하고 (조건 때문에 숨은 게 있으면 조건을 푼 뒤) 목록으로 */
  function showStage(t: ExpenseTab) {
    setTab(t)
    const all = expenses.filter((e) => matchTab(e, t)).length
    const shown = applyExpenseFilter(expenses, filter).filter((e) => matchTab(e, t)).length
    if (shown < all) setFilter({ ...defaultExpenseFilter(), period: 'all', sort: filter.sort })
    setTimeout(() => listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

  const activeChips: ActiveChip[] = []
  if (filter.categories.length > 0) activeChips.push({ key: 'cat', label: `분류: ${filter.categories.map((c) => EXPENSE_CATEGORY_LABEL[c]).join('·')}`, clear: () => patchFilter({ categories: [] }) })
  if (filter.methods.length > 0) activeChips.push({ key: 'method', label: `결제: ${filter.methods.map((m) => PAYMENT_METHOD_LABEL[m]).join('·')}`, clear: () => patchFilter({ methods: [] }) })
  if (filter.keyword.trim()) activeChips.push({ key: 'kw', label: `"${filter.keyword.trim()}"`, clear: () => patchFilter({ keyword: '' }) })

  // ── 입력 계산 ──
  const amountValue = formatAmountInput(amountText).value
  const duplicates = sameExpenses(expenses, date, amountValue)
  const missing = missingFields({ hasReceipt: !!receiptFile, date, amount: amountValue, description, category, otherCategoryNote, paymentMethod, otherPaymentNote })
  const today = localToday()
  const yesterday = localYesterday()
  const dirty = !!(amountText || description.trim() || receiptFile || otherCategoryNote || otherPaymentNote)

  function resetForm() {
    setDate(localToday())
    setCategory('meal')
    setPaymentMethod('card')
    setAmountText('')
    setDescription('')
    setOtherCategoryNote('')
    setOtherPaymentNote('')
    setReceiptFile(null)
    setReceiptPreview(null)
    setFileError(null)
    setCopiedNote(null)
    if (cameraRef.current) cameraRef.current.value = ''
    if (galleryRef.current) galleryRef.current.value = ''
  }

  /** 입력 칸 열기. from 을 주면 그 경비 내용을 채워서 연다 (영수증은 새로 첨부) */
  function openForm(from?: Expense) {
    resetForm()
    if (from) {
      const parsed = parseDescription(from.description)
      const stage = expenseStage(from)
      const redo = stage === 'rejected' || stage === 'cancelled'
      setCategory(from.category)
      setOtherCategoryNote(from.category === 'other' ? parsed.category : '')
      setPaymentMethod(from.payment_method ?? 'card')
      setOtherPaymentNote(from.payment_method === 'other' ? parsed.payment : '')
      setAmountText(formatAmountInput(String(from.amount)).text)
      setDescription(parsed.text)
      setDate(redo ? from.date : localToday())
      setCopiedNote(redo
        ? { title: `${stage === 'rejected' ? '반려된' : '취소된'} 경비 내용을 불러왔어요. 고칠 곳을 고치고 영수증을 다시 첨부해 주세요.`, reason: stage === 'rejected' ? from.rejection_reason ?? undefined : undefined }
        : { title: '같은 내용을 불러왔어요. 날짜·금액을 확인하고 영수증을 첨부해 주세요.' })
    }
    setDetailExp(null)
    setFormOpen(true)
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

  function closeForm() {
    if (dirty && !confirm('작성 중인 내용을 지울까요?')) return
    resetForm()
    setFormOpen(false)
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // 같은 파일을 다시 골라도 바뀌도록
    if (!file) return
    const err = receiptFileError(file)
    if (err) { setFileError(err); return }
    setFileError(null)
    setReceiptFile(file)
    if (file.type.startsWith('image/') && !/\.hei[cf]$/i.test(file.name)) {
      const reader = new FileReader()
      reader.onloadend = () => setReceiptPreview(reader.result as string)
      reader.readAsDataURL(file)
    } else {
      setReceiptPreview(null)
    }
  }

  function removeFile() {
    setReceiptFile(null)
    setReceiptPreview(null)
    setFileError(null)
  }

  async function uploadReceipt(file: File): Promise<string | null> {
    const err = receiptFileError(file)
    if (err) { alert(err); return null }
    const result = await processFile(file)
    if (!result) return null
    const storagePath = `${employee?.id}/${Date.now()}_${result.fileName}`
    const { error } = await supabase.storage
      .from('receipts')
      .upload(storagePath, result.file, { cacheControl: '3600', upsert: false })
    if (error) {
      console.error('증빙자료 업로드 실패:', error.message)
      alert('영수증 업로드에 실패했습니다: ' + error.message)
      return null
    }
    return storagePath // 서명 URL 대신 저장 경로를 남긴다
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (missing.length > 0 || submitting || uploading || !receiptFile) return
    setSubmitting(true)

    setUploading(true)
    const receiptUrl = await uploadReceipt(receiptFile)
    setUploading(false)
    if (!receiptUrl) { setSubmitting(false); return }

    const categoryPrefix = category === 'other' && otherCategoryNote.trim() ? `[분류: ${otherCategoryNote.trim()}]` : ''
    const paymentPrefix = paymentMethod === 'other' && otherPaymentNote.trim() ? `[결제: ${otherPaymentNote.trim()}]` : ''
    const prefix = [categoryPrefix, paymentPrefix].filter(Boolean).join(' ')
    const finalDescription = prefix ? `${prefix} ${description.trim()}` : description.trim()

    const { data, error } = await supabase
      .from('expenses')
      .insert({
        employee_id: employee?.id ?? '',
        date,
        category,
        payment_method: paymentMethod,
        amount: amountValue,
        description: finalDescription,
        receipt_url: receiptUrl,
      })
      .select()
      .single()

    if (error) {
      console.error('경비 등록 실패:', error.message)
      alert('경비 등록에 실패했습니다: ' + error.message)
      setSubmitting(false)
      return
    }

    if (data) {
      const created = data as Expense
      setExpenses((prev) => [created, ...prev])
      setHighlightId(created.id)
      setTimeout(() => setHighlightId((h) => (h === created.id ? null : h)), 4000)
      // 지출일 순서상 아래쪽에 들어갈 수 있으니 방금 낸 줄로 이동
      setTimeout(() => document.querySelector(`[data-expense-id="${created.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120)
      // 방금 낸 경비가 지금 조건에서 안 보이면 조건을 풀어 준다
      setTab('all')
      if (applyExpenseFilter([created], filter).length === 0) {
        const def = defaultExpenseFilter()
        setFilter({ ...def, period: applyExpenseFilter([created], def).length ? def.period : 'all', sort: filter.sort })
      }
    }
    resetForm()
    setFormOpen(false)
    setSubmitting(false)
    showToast('경비가 제출되었습니다')
  }

  const choiceCls = (on: boolean) => `py-2 text-xs font-semibold rounded-xl border transition-colors ${
    on ? 'bg-primary-500 text-white border-primary-500' : 'bg-white text-dark-600 border-dark-200 hover:border-primary-300'}`
  const dayChipCls = (on: boolean) => `shrink-0 px-3 text-xs font-semibold rounded-xl border transition-colors ${
    on ? 'bg-dark-800 text-white border-dark-800' : 'bg-white text-dark-500 border-dark-200 hover:border-dark-300'}`

  return (
    <div className="max-w-4xl mx-auto space-y-4">
      {/* 머리 */}
      <div>
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-bold text-dark-900">경비 제출</h1>
          {!formOpen && (
            <button
              onClick={() => openForm()}
              className="shrink-0 flex items-center gap-1.5 px-4 py-2 bg-primary-500 text-white text-sm font-semibold rounded-lg hover:bg-primary-600 transition-colors"
            >
              <Plus size={16} />
              경비 신청
            </button>
          )}
        </div>
        <p className="text-sm text-dark-500 mt-0.5">업무 중 사비로 지출한 경비를 제출합니다</p>
      </div>

      {/* 입력 칸 */}
      {formOpen && (
        <form ref={formRef} onSubmit={handleSubmit} className="bg-white rounded-2xl border border-primary-200 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-4 sm:p-5 space-y-4 scroll-mt-20">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-dark-800">경비 입력</h2>
            <button type="button" onClick={closeForm} className="flex items-center gap-0.5 text-xs text-dark-400 hover:text-dark-600">
              접기 <ChevronUp size={16} />
            </button>
          </div>

          {copiedNote && (
            <div className="bg-primary-50 rounded-xl px-3 py-2.5 text-xs text-primary-700 space-y-1">
              <p className="flex items-start gap-1.5"><Copy className="w-3.5 h-3.5 mt-0.5 shrink-0" />{copiedNote.title}</p>
              {copiedNote.reason && <p className="pl-5 text-danger-600">반려 사유: {copiedNote.reason}</p>}
            </div>
          )}

          {/* 영수증 */}
          <Field label="영수증" required>
            {receiptFile ? (
              <div className="flex items-center gap-3 border border-dark-200 rounded-xl p-2.5">
                {receiptPreview ? (
                  <img src={receiptPreview} alt="첨부한 영수증" className="w-16 h-16 object-cover rounded-lg bg-dark-50 shrink-0" />
                ) : (
                  <div className="w-16 h-16 rounded-lg bg-dark-50 flex items-center justify-center shrink-0">
                    <FileText className="w-6 h-6 text-dark-400" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-dark-700 truncate">{receiptFile.name}</p>
                  <p className="text-[11px] text-dark-400">
                    {receiptFile.size < 1024 * 1024 ? `${Math.max(1, Math.round(receiptFile.size / 1024))}KB` : `${(receiptFile.size / 1024 / 1024).toFixed(1)}MB`}
                    {receiptFile.type.startsWith('image/') && ' · 올릴 때 자동으로 줄여요'}
                  </p>
                  <button type="button" onClick={() => galleryRef.current?.click()} className="mt-0.5 text-[11px] font-semibold text-primary-600 hover:text-primary-700">
                    다른 파일로 바꾸기
                  </button>
                </div>
                <button type="button" onClick={removeFile} aria-label="영수증 빼기" className="p-1 text-dark-400 hover:text-danger-500 shrink-0">
                  <X size={18} />
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => cameraRef.current?.click()}
                  className="sm:hidden flex flex-col items-center justify-center gap-1 py-4 border-2 border-dashed border-primary-300 bg-primary-50/40 rounded-xl text-xs font-semibold text-primary-700"
                >
                  <Camera className="w-5 h-5" />
                  카메라로 찍기
                </button>
                <button
                  type="button"
                  onClick={() => galleryRef.current?.click()}
                  className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 py-4 sm:py-3 border-2 border-dashed border-dark-200 rounded-xl text-xs font-semibold text-dark-600 hover:border-primary-300 hover:text-primary-600 transition-colors"
                >
                  <ImagePlus className="w-5 h-5 sm:w-4 sm:h-4" />
                  <span className="sm:hidden">앨범·파일에서 선택</span>
                  <span className="hidden sm:inline">영수증 사진·PDF 파일 선택</span>
                </button>
              </div>
            )}
            {fileError ? (
              <p className="mt-1.5 text-xs text-danger-600">{fileError}</p>
            ) : !receiptFile && (
              <p className="mt-1.5 text-[11px] text-dark-400">사진(JPG·PNG·HEIC) 또는 PDF, 10MB까지 · 사진은 올릴 때 자동으로 줄입니다</p>
            )}
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={handleFileSelect} className="hidden" />
            <input ref={galleryRef} type="file" accept="image/*,.pdf,.heic,.heif" onChange={handleFileSelect} className="hidden" />
          </Field>

          {/* 지출 날짜 */}
          <Field label="지출 날짜" required htmlFor="exp-date">
            <div className="flex gap-2">
              <input
                id="exp-date"
                type="date"
                value={date}
                max={today}
                onChange={(e) => setDate(e.target.value)}
                required
                className={`${INPUT_CLS} flex-1 min-w-0`}
              />
              <button type="button" onClick={() => setDate(today)} className={dayChipCls(date === today)}>오늘</button>
              <button type="button" onClick={() => setDate(yesterday)} className={dayChipCls(date === yesterday)}>어제</button>
            </div>
          </Field>

          {/* 금액 */}
          <Field label="금액" required htmlFor="exp-amount" hint={amountValue > 0 ? koreanWon(amountValue) : undefined}>
            <div className="relative">
              <input
                id="exp-amount"
                inputMode="numeric"
                autoComplete="off"
                value={amountText}
                onChange={(e) => setAmountText(formatAmountInput(e.target.value).text)}
                placeholder="영수증 합계 금액"
                className={`${INPUT_CLS} pr-8 text-right font-semibold tabular-nums placeholder:font-normal`}
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-dark-400">원</span>
            </div>
          </Field>

          {/* 분류 */}
          <Field label="분류" required>
            <div className="grid grid-cols-4 gap-2">
              {CATEGORIES.map((c) => (
                <button key={c} type="button" aria-pressed={category === c} className={choiceCls(category === c)}
                  onClick={() => { setCategory(c); if (c !== 'other') setOtherCategoryNote('') }}>
                  {EXPENSE_CATEGORY_LABEL[c]}
                </button>
              ))}
            </div>
            {category === 'other' && (
              <input
                type="text"
                value={otherCategoryNote}
                onChange={(e) => setOtherCategoryNote(e.target.value)}
                placeholder="어떤 경비인지 적어 주세요 (예: 숙박비, 주차비, 공구 구입)"
                aria-label="기타 분류"
                className={`${INPUT_CLS} mt-2`}
              />
            )}
          </Field>

          {/* 결제방법 */}
          <Field label="결제방법" required>
            <div className="grid grid-cols-4 gap-2">
              {PAYMENT_METHODS.map((m) => (
                <button key={m} type="button" aria-pressed={paymentMethod === m} className={choiceCls(paymentMethod === m)}
                  onClick={() => { setPaymentMethod(m); if (m !== 'other') setOtherPaymentNote('') }}>
                  {PAYMENT_METHOD_LABEL[m]}
                </button>
              ))}
            </div>
            {paymentMethod === 'other' && (
              <input
                type="text"
                value={otherPaymentNote}
                onChange={(e) => setOtherPaymentNote(e.target.value)}
                placeholder="어떻게 결제했는지 적어 주세요 (예: 개인카드, 상품권)"
                aria-label="기타 결제방법"
                className={`${INPUT_CLS} mt-2`}
              />
            )}
          </Field>

          {/* 지출 내용 */}
          <Field label="지출 내용" required htmlFor="exp-desc">
            <textarea
              id="exp-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="어디서 무엇에 썼는지 (예: 강남 매장 현장 점심 식대 4인분)"
              className={`${INPUT_CLS} resize-none`}
            />
          </Field>

          {/* 같은 날짜·금액 경고 */}
          {duplicates.length > 0 && (
            <div role="alert" className="bg-warning-50 border border-warning-400 rounded-xl px-3 py-2 space-y-1">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-warning-600">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                같은 날짜·같은 금액으로 낸 경비가 있습니다
              </p>
              <ul className="pl-6 list-disc text-xs text-dark-700 space-y-0.5">
                {duplicates.map((d) => (
                  <li key={d.id}>{dayLabel(d.date)} {categoryText(d)} {formatWon(Number(d.amount))} · {STAGE_LABEL[expenseStage(d)]}</li>
                ))}
              </ul>
              <p className="text-[11px] text-warning-600">같은 영수증을 두 번 내면 반려될 수 있어요. 다른 지출이라면 그대로 제출해도 됩니다.</p>
            </div>
          )}

          {missing.length > 0 && (
            <p className="text-xs text-dark-500 text-center">아직 입력하지 않은 항목: <span className="font-semibold text-dark-700">{missing.join(' · ')}</span></p>
          )}
          <button
            type="submit"
            disabled={missing.length > 0 || submitting || uploading}
            className="w-full py-3 bg-primary-500 text-white text-sm font-bold rounded-xl hover:bg-primary-600 disabled:opacity-40 transition-colors"
          >
            {uploading ? '영수증 올리는 중...' : submitting ? '제출 중...' : duplicates.length > 0 ? '그래도 제출' : '경비 제출'}
          </button>
        </form>
      )}

      {/* 받을 돈 확인 알림 */}
      {summary.toConfirm.count > 0 && (
        <button
          onClick={() => showStage('toConfirm')}
          className="w-full flex items-center gap-3 px-4 py-3 bg-primary-500 hover:bg-primary-600 text-white rounded-xl text-left transition-colors"
        >
          <Wallet className="w-5 h-5 shrink-0" />
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-bold">지급된 경비 {summary.toConfirm.count}건, 받으셨나요?</span>
            <span className="block text-xs text-white/85">받은 금액을 확인하고 [수령 확인]을 눌러 주세요</span>
          </span>
          <span className="shrink-0 text-xs font-semibold bg-white/20 px-2.5 py-1 rounded-lg">확인하기</span>
        </button>
      )}

      {/* 요약 */}
      <div data-tour="expense-summary" className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <SummaryTile label="검토 중" count={summary.review.count} amount={summary.review.amount} valueCls="text-warning-600" onClick={() => showStage('review')} />
        <SummaryTile label="지급 대기" count={summary.toPay.count} amount={summary.toPay.amount} valueCls="text-primary-600" onClick={() => showStage('toPay')} />
        <SummaryTile label="수령 확인 필요" count={summary.toConfirm.count} amount={summary.toConfirm.amount} valueCls="text-primary-700" onClick={() => showStage('toConfirm')} />
        <SummaryTile label={`${new Date().getFullYear()}년 받은 돈`} amount={summary.receivedThisYear} valueCls="text-success-600" />
      </div>

      {/* 내 경비 목록 */}
      <section ref={listRef} className="bg-white rounded-2xl border border-dark-200 overflow-hidden scroll-mt-20">
        <div className="px-4 pt-4 pb-3 border-b border-dark-100 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-sm font-bold text-dark-900">내 경비</h2>
            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              <PeriodControl value={filter} onChange={patchFilter} maxMonth={ym(new Date())} />
            </div>
          </div>

          <div ref={tabsRef} className="flex gap-1.5 overflow-x-auto -mx-4 px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="처리 단계">
            {EXPENSE_TABS.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`shrink-0 px-3 py-1.5 text-xs font-semibold rounded-full border transition-colors ${
                  tab === t.key ? 'bg-dark-800 text-white border-dark-800' : 'bg-white text-dark-500 border-dark-200 hover:border-dark-300'}`}
              >
                {t.label}
                <span className={`ml-1 tabular-nums ${tab === t.key ? 'text-white/70' : 'text-dark-300'}`}>{tabCounts[t.key]}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <SortSelect value={filter.sort} labels={EXPENSE_SORT_LABEL} onChange={(sort) => patchFilter({ sort })} />
            <AdvancedToggle open={advOpen} count={expenseActiveCount(filter)} onClick={() => setAdvOpen(!advOpen)} />
          </div>

          {advOpen && (
            <div className="bg-dark-50 rounded-xl p-3 space-y-2.5">
              <FilterRow label="분류">
                <MultiChips value={filter.categories} onChange={(categories) => patchFilter({ categories })}
                  options={CATEGORIES.map((c) => ({ key: c, label: EXPENSE_CATEGORY_LABEL[c] }))} />
              </FilterRow>
              <FilterRow label="결제방법">
                <MultiChips value={filter.methods} onChange={(methods) => patchFilter({ methods })}
                  options={PAYMENT_METHODS.map((m) => ({ key: m, label: PAYMENT_METHOD_LABEL[m] }))} />
              </FilterRow>
              <FilterRow label="검색" hint="내용·사유·금액">
                <input
                  type="search"
                  value={filter.keyword}
                  onChange={(e) => patchFilter({ keyword: e.target.value })}
                  placeholder="내용·사유·금액으로 찾기"
                  className="w-full sm:w-64 px-2.5 py-1.5 text-base sm:text-xs bg-white border border-dark-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-300"
                />
              </FilterRow>
            </div>
          )}
          <ActiveChips chips={activeChips} onReset={resetFilter} />
        </div>

        <p className="px-4 py-2 text-[11px] text-dark-500 bg-dark-50/60 border-b border-dark-100">
          {periodText(filter)} · {visible.length}건 · 청구 {formatWon(claimTotal)}
          {receivedTotal > 0 && <> · 받은 돈 {formatWon(receivedTotal)}</>}
        </p>

        {!loaded ? (
          <p className="px-4 py-10 text-center text-sm text-dark-400">불러오는 중...</p>
        ) : visible.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <Receipt className="w-10 h-10 text-dark-200 mx-auto mb-3" />
            {expenses.length === 0 ? (
              <>
                <p className="text-sm font-medium text-dark-500 mb-1">아직 낸 경비가 없어요</p>
                <p className="text-xs text-dark-400">업무 중 사비로 쓴 돈이 있으면 [경비 신청]으로 제출해 주세요</p>
              </>
            ) : (
              <>
                <p className="text-sm font-medium text-dark-500 mb-2">조건에 맞는 경비가 없어요</p>
                <button onClick={resetFilter} className="text-xs font-semibold text-primary-600 hover:text-primary-700">조건 초기화</button>
              </>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-dark-100">
            {visible.map((e) => (
              <ExpenseRow key={e.id} e={e} highlight={highlightId === e.id} onOpen={() => setDetailExp(e)} onConfirm={() => quickConfirm(e)} />
            ))}
          </ul>
        )}
      </section>

      {/* 경비 상세 */}
      {detailExp && (
        <ExpenseDetail
          e={detailExp}
          receiptUrl={receiptImageUrl}
          onClose={() => setDetailExp(null)}
          onConfirm={() => confirmReceipt(detailExp.id)}
          onCancelRequest={() => setCancelModal({ open: true, id: detailExp.id, reason: '' })}
          onCopy={() => openForm(detailExp)}
        />
      )}

      {/* 취소 요청 */}
      {cancelModal.open && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center px-4 pb-4 sm:pb-0">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setCancelModal({ open: false, id: '', reason: '' })} />
          <div className="relative bg-white rounded-2xl w-full max-w-sm p-5 shadow-xl">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-dark-900">취소 요청</h3>
              <button onClick={() => setCancelModal({ open: false, id: '', reason: '' })} aria-label="닫기"><X size={18} className="text-dark-400" /></button>
            </div>
            <p className="text-xs text-dark-500 mb-3">취소 사유를 적어 주세요. 담당자가 확인한 뒤 취소됩니다.</p>
            <textarea
              className="w-full border border-dark-200 rounded-xl px-3 py-2.5 text-base sm:text-sm text-dark-800 resize-none focus:outline-none focus:ring-2 focus:ring-primary-400"
              rows={3}
              placeholder="예: 같은 영수증으로 두 번 냈어요"
              value={cancelModal.reason}
              onChange={(e) => setCancelModal((p) => ({ ...p, reason: e.target.value }))}
              autoFocus
            />
            <div className="flex gap-2 mt-4">
              <button onClick={() => setCancelModal({ open: false, id: '', reason: '' })} className="flex-1 py-2.5 text-sm font-medium text-dark-600 border border-dark-200 rounded-xl hover:bg-dark-50">닫기</button>
              <button onClick={requestCancel} disabled={!cancelModal.reason.trim()} className="flex-1 py-2.5 text-sm font-semibold text-white bg-primary-500 rounded-xl hover:bg-primary-600 disabled:opacity-40 transition-colors">요청 보내기</button>
            </div>
          </div>
        </div>
      )}

      {/* 알림 */}
      {toast && (
        <div role="status" className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-dark-900 text-white text-sm px-5 py-3 rounded-full shadow-lg z-[70] whitespace-nowrap">
          {toast}
        </div>
      )}
    </div>
  )
}

/** 입력 칸 한 묶음: 이름표(+필수 표시, 오른쪽 작은 안내) + 내용 */
function Field({ label, required, hint, htmlFor, children }: { label: string; required?: boolean; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 mb-1.5">
        <label htmlFor={htmlFor} className="text-xs font-semibold text-dark-700">
          {label}{required && <span className="text-primary-500 ml-0.5">*</span>}
        </label>
        {hint && <span className="text-[11px] font-semibold text-dark-500 text-right">{hint}</span>}
      </div>
      {children}
    </div>
  )
}

/** 위쪽 요약 칸. 누르면 그 단계만 목록에 보여 준다 */
function SummaryTile({ label, count, amount, valueCls, onClick }: { label: string; count?: number; amount: number; valueCls: string; onClick?: () => void }) {
  const empty = count === 0 || (count === undefined && amount === 0)
  const body = (
    <>
      <p className="text-[11px] font-semibold text-dark-400 flex items-center gap-1">
        {label}
        {count !== undefined && count > 0 && <span className="px-1.5 rounded-full bg-dark-100 text-dark-600 text-[10px] tabular-nums">{count}건</span>}
      </p>
      <p className={`text-base sm:text-lg font-bold mt-0.5 tabular-nums ${empty ? 'text-dark-300' : valueCls}`}>{formatWon(amount)}</p>
    </>
  )
  const cls = 'text-left bg-white rounded-xl border border-dark-200 px-3.5 py-3 min-w-0'
  if (!onClick) return <div className={cls}>{body}</div>
  return (
    <button type="button" onClick={onClick} disabled={count === 0} aria-label={`${label} ${count}건 ${formatWon(amount)} 보기`}
      className={`${cls} enabled:hover:border-primary-300 transition-colors disabled:cursor-default`}>
      {body}
    </button>
  )
}

/** 목록 한 줄 (폰·PC 같은 모양) */
function ExpenseRow({ e, highlight, onOpen, onConfirm }: { e: Expense; highlight: boolean; onOpen: () => void; onConfirm: () => void }) {
  const stage = expenseStage(e)
  const st = STAGE_STYLE[stage]
  const note = stageNote(e)
  const text = parseDescription(e.description).text || e.description
  const method = methodText(e)
  const closed = stage === 'rejected' || stage === 'cancelled'
  return (
    <li data-expense-id={e.id} className="scroll-mt-24">
      <div
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onOpen() } }}
        className={`px-4 py-3 cursor-pointer transition-colors hover:bg-primary-50/40 focus:outline-none focus-visible:bg-primary-50/60 ${highlight ? 'bg-primary-50 ring-2 ring-inset ring-primary-300' : ''}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] text-dark-400 flex items-center gap-1 flex-wrap">
              <span className="font-semibold text-dark-600">{dayLabel(e.date)}</span>
              <span aria-hidden>·</span><span>{categoryText(e)}</span>
              {method && <><span aria-hidden>·</span><span>{method}</span></>}
            </p>
            <p className={`text-sm mt-0.5 line-clamp-2 break-words ${closed ? 'text-dark-400' : 'text-dark-800'}`}>{text}</p>
          </div>
          <p className={`text-sm font-bold whitespace-nowrap tabular-nums ${closed ? 'text-dark-300 line-through' : 'text-dark-900'}`}>{formatWon(Number(e.amount))}</p>
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <p className={`text-xs flex items-center gap-1.5 min-w-0 ${st.text}`}>
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${st.dot}`} aria-hidden />
            <span className="font-semibold shrink-0">{STAGE_LABEL[stage]}</span>
            {note && <span className="text-dark-500 truncate">· {note}</span>}
          </p>
          {stage === 'toConfirm' && (
            <button
              onClick={(ev) => { ev.stopPropagation(); onConfirm() }}
              className="shrink-0 flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-dark-900 rounded-lg hover:bg-dark-800 transition-colors"
            >
              <CheckCircle size={14} />수령 확인
            </button>
          )}
        </div>
      </div>
    </li>
  )
}

/** 처리 순서: 제출 → 승인 → 지급 → 수령 확인 (반려·취소는 두 칸) */
function StageSteps({ e }: { e: Expense }) {
  const stage = expenseStage(e)
  type Step = { label: string; date: string; state: 'done' | 'current' | 'todo' | 'stop' }
  let steps: Step[]
  if (stage === 'rejected' || stage === 'cancelled') {
    steps = [
      { label: '제출', date: shortDateOf(e.created_at), state: 'done' },
      { label: stage === 'rejected' ? '반려' : '취소', date: '', state: 'stop' },
    ]
  } else {
    // 취소 요청 중이면 요청 전 단계로 본다
    const base = stage === 'cancelRequested' ? expenseStage({ ...e, cancel_requested_at: null }) : stage
    const reached = { review: 1, toPay: 2, toConfirm: 3, done: 4 }[base as 'review' | 'toPay' | 'toConfirm' | 'done'] ?? 1
    const raw = [
      { label: '제출', date: shortDateOf(e.created_at) },
      { label: '승인', date: shortDateOf(e.approved_at) },
      { label: '지급', date: shortDateOf(e.paid_at) },
      { label: '수령 확인', date: shortDateOf(e.employee_confirmed_at) },
    ]
    steps = raw.map((s, i) => ({ ...s, state: i < reached ? 'done' : i === reached ? 'current' : 'todo' }))
  }
  return (
    <ol className="grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }} aria-label="처리 단계">
      {steps.map((s, i) => (
        <li key={s.label} className="relative flex flex-col items-center text-center">
          {i > 0 && (
            <span aria-hidden className={`absolute top-3 -left-1/2 w-full h-0.5 ${s.state === 'todo' ? 'bg-dark-200' : s.state === 'stop' ? 'bg-danger-200' : 'bg-success-400'}`} />
          )}
          <span className={`relative z-10 w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold ${
            s.state === 'done' ? 'bg-success-500 text-white'
              : s.state === 'current' ? 'bg-white text-primary-600 ring-2 ring-primary-500'
                : s.state === 'stop' ? 'bg-danger-500 text-white'
                  : 'bg-dark-100 text-dark-400'}`}>
            {s.state === 'done' ? <Check size={14} /> : s.state === 'stop' ? <X size={14} /> : i + 1}
          </span>
          <span className={`mt-1 text-[11px] font-semibold ${s.state === 'todo' ? 'text-dark-400' : 'text-dark-700'}`}>{s.label}</span>
          <span className="text-[10px] text-dark-400 h-3.5 tabular-nums">{s.date}</span>
        </li>
      ))}
    </ol>
  )
}

/** 경비 상세: 폰은 아래에서 올라오는 창(위아래 한 줄), PC 는 가운데 창 */
function ExpenseDetail({ e, receiptUrl, onClose, onConfirm, onCancelRequest, onCopy }: {
  e: Expense
  receiptUrl: string | null
  onClose: () => void
  onConfirm: () => void
  onCancelRequest: () => void
  onCopy: () => void
}) {
  const stage = expenseStage(e)
  const text = parseDescription(e.description).text || e.description
  const method = methodText(e)
  const paid = e.paid_at ? paidAmountOf(e) : null
  const diff = e.paid_at && e.paid_amount != null ? Number(e.paid_amount) - Number(e.amount) : 0
  const canCancel = stage === 'review' || stage === 'toPay' || stage === 'toConfirm' || stage === 'done'
  const redo = stage === 'rejected' || stage === 'cancelled'

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:px-4" role="dialog" aria-modal="true" aria-label="경비 상세">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[92vh] flex flex-col">
        {/* 머리 */}
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-dark-100">
          <div className="min-w-0">
            <p className="text-xs text-dark-500">{dayLabel(e.date)} · {categoryText(e)}{method && ` · ${method}`}</p>
            <p className="text-xl font-bold text-dark-900 mt-0.5 tabular-nums">{formatWon(Number(e.amount))}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className={`px-2 py-0.5 text-xs font-semibold rounded-full border ${STAGE_STYLE[stage].pill}`}>{STAGE_LABEL[stage]}</span>
            <button onClick={onClose} aria-label="닫기" className="p-1 -mr-1"><X size={20} className="text-dark-400" /></button>
          </div>
        </div>

        {/* 본문 */}
        <div className="overflow-y-auto px-5 py-4 space-y-4">
          <StageSteps e={e} />

          {stage === 'review' && e.rejection_reason && (
            <Notice tone="warning" title="담당자가 승인을 취소하고 다시 검토 중이에요">{e.rejection_reason}</Notice>
          )}
          {stage === 'rejected' && (
            <Notice tone="danger" title="반려 사유">{e.rejection_reason || '사유가 적혀 있지 않아요'}<br /><span className="text-dark-500">아래 [고쳐서 다시 내기]로 내용을 고쳐 다시 낼 수 있어요.</span></Notice>
          )}
          {stage === 'cancelRequested' && (
            <Notice tone="warning" title="취소 요청 중 · 담당자가 확인하면 취소돼요">{e.cancel_reason}</Notice>
          )}
          {stage === 'cancelled' && <Notice tone="neutral" title="취소된 경비예요" />}
          {stage === 'toConfirm' && (
            <Notice tone="primary" title="지급됐어요. 받은 금액을 확인하고 [수령 확인]을 눌러 주세요" />
          )}

          {/* 지급 정보 */}
          {paid != null && (
            <dl className="bg-dark-50 rounded-xl px-3.5 py-3 space-y-1.5 text-sm">
              <Row label="지급일">{shortDateOf(e.paid_at)}</Row>
              <Row label="지급 금액"><span className="font-bold text-dark-900 tabular-nums">{formatWon(paid)}</span></Row>
              {diff !== 0 && (
                <Row label="청구와 차이"><span className={`font-semibold tabular-nums ${diff < 0 ? 'text-danger-600' : 'text-dark-700'}`}>{diff < 0 ? '−' : '+'}{formatWon(Math.abs(diff))}</span></Row>
              )}
              {(e.payment_bank || e.payment_account) && <Row label="받은 계좌">{[e.payment_bank, e.payment_account].filter(Boolean).join(' ')}</Row>}
              {e.payment_note && <Row label="메모">{e.payment_note}</Row>}
              {e.employee_confirmed_at && <Row label="수령 확인">{shortDateOf(e.employee_confirmed_at)}</Row>}
            </dl>
          )}

          {/* 내용 */}
          <div>
            <p className="text-xs font-semibold text-dark-500 mb-1">지출 내용</p>
            <p className="text-sm text-dark-800 bg-dark-50 rounded-xl px-3 py-2 whitespace-pre-wrap break-words">{text}</p>
          </div>

          {/* 영수증 */}
          <div>
            <p className="text-xs font-semibold text-dark-500 mb-1">영수증</p>
            {!e.receipt_url ? (
              <p className="text-xs text-dark-400">첨부된 영수증이 없어요</p>
            ) : isPdfPath(e.receipt_url) ? (
              <a href={receiptUrl ?? undefined} target="_blank" rel="noopener noreferrer"
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border ${receiptUrl ? 'text-primary-700 border-primary-200 hover:bg-primary-50' : 'text-dark-400 border-dark-200 pointer-events-none'}`}>
                <FileText size={14} />{receiptUrl ? 'PDF 영수증 열기' : '불러오는 중...'}
              </a>
            ) : receiptUrl ? (
              <button type="button" onClick={() => window.open(receiptUrl, '_blank')} className="block w-full" aria-label="영수증 크게 보기">
                <img src={receiptUrl} alt="영수증" className="w-full max-h-72 object-contain rounded-xl border border-dark-200 bg-dark-50" />
              </button>
            ) : (
              <p className="text-xs text-dark-400">불러오는 중...</p>
            )}
          </div>

          <p className="text-[11px] text-dark-400">제출 {new Date(e.created_at).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' })}</p>
        </div>

        {/* 아래 버튼 */}
        <div className="px-5 py-3 border-t border-dark-100 space-y-2">
          {stage === 'toConfirm' && (
            <button onClick={onConfirm} className="w-full flex items-center justify-center gap-1.5 py-3 text-sm font-bold text-white bg-dark-900 rounded-xl hover:bg-dark-800 transition-colors">
              <CheckCircle size={16} />{formatWon(paid ?? 0)} 받았어요 (수령 확인)
            </button>
          )}
          {redo ? (
            <button onClick={onCopy} className="w-full flex items-center justify-center gap-1.5 py-3 text-sm font-bold text-white bg-primary-500 rounded-xl hover:bg-primary-600 transition-colors">
              <Copy size={16} />고쳐서 다시 내기
            </button>
          ) : (
            <div className="flex gap-2">
              {canCancel && (
                <button onClick={onCancelRequest} className="flex-1 flex items-center justify-center gap-1 py-2.5 text-xs font-semibold text-dark-600 border border-dark-200 rounded-xl hover:bg-dark-50 transition-colors">
                  <AlertTriangle size={14} />취소 요청
                </button>
              )}
              <button onClick={onCopy} className="flex-1 flex items-center justify-center gap-1 py-2.5 text-xs font-semibold text-dark-600 border border-dark-200 rounded-xl hover:bg-dark-50 transition-colors">
                <Copy size={14} />같은 내용으로 새로 쓰기
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function Notice({ tone, title, children }: { tone: 'warning' | 'danger' | 'primary' | 'neutral'; title: string; children?: ReactNode }) {
  const cls = {
    warning: 'bg-warning-50 border-warning-400 text-warning-600',
    danger: 'bg-danger-50 border-danger-200 text-danger-600',
    primary: 'bg-primary-50 border-primary-200 text-primary-700',
    neutral: 'bg-dark-50 border-dark-200 text-dark-600',
  }[tone]
  return (
    <div className={`border rounded-xl px-3 py-2.5 ${cls}`}>
      <p className="text-xs font-semibold">{title}</p>
      {children && <p className="text-sm text-dark-700 mt-1 break-words">{children}</p>}
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="text-xs text-dark-500 shrink-0 pt-0.5">{label}</dt>
      <dd className="text-dark-800 text-right break-all">{children}</dd>
    </div>
  )
}
