// 목록 화면(연차현황·연장근무 현황)이 같이 쓰는 필터 부품
import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight, SlidersHorizontal, X, RotateCcw } from 'lucide-react'
import { PERIOD_LABEL, PERIOD_OPTIONS, monthLabel, periodRange, shiftMonth, type PeriodFilter, type PeriodPreset } from '../../utils/list-period'

const SELECT_CLS = 'px-2 py-1.5 text-xs font-semibold text-dark-600 bg-dark-50 border-0 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-300'
const DATE_CLS = 'px-2 py-1 text-xs bg-white border border-dark-200 rounded-lg'

/**
 * 조회 기간: 선택 상자 + (월별이면) ‹ 2026년 12월 › + (직접 지정이면) 날짜 두 칸
 * maxMonth 를 주면 그 달보다 뒤로는 넘어가지 않는다.
 */
export function PeriodControl({ value, onChange, maxMonth }: {
  value: PeriodFilter
  onChange: (p: Partial<PeriodFilter>) => void
  maxMonth?: string
}) {
  const month = value.month ?? ''
  const atMax = !!maxMonth && month >= maxMonth
  return (
    <>
      <select
        value={value.period}
        onChange={(e) => {
          const period = e.target.value as PeriodPreset
          // 직접 지정으로 바꾸면 지금 보던 범위를 시작값으로 채워 준다
          if (period === 'custom') {
            const [from, to] = periodRange(value)
            onChange({ period, from, to })
          } else onChange({ period })
        }}
        aria-label="조회 기간"
        className={SELECT_CLS}
      >
        {PERIOD_OPTIONS.map((k) => <option key={k} value={k}>{PERIOD_LABEL[k]}</option>)}
      </select>
      {value.period === 'month' && month && (
        <div className="flex items-center gap-0.5" role="group" aria-label="월 이동">
          <button onClick={() => onChange({ month: shiftMonth(month, -1) })} aria-label="이전 달"
            className="p-1 rounded-lg text-dark-500 hover:bg-dark-100">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-xs font-semibold text-dark-800 min-w-[72px] text-center">{monthLabel(month)}</span>
          <button onClick={() => !atMax && onChange({ month: shiftMonth(month, 1) })} disabled={atMax} aria-label="다음 달"
            className="p-1 rounded-lg text-dark-500 hover:bg-dark-100 disabled:opacity-30 disabled:hover:bg-transparent">
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
      {value.period === 'custom' && (
        <div className="flex items-center gap-1">
          <input type="date" value={value.from} max={value.to || undefined}
            onChange={(e) => onChange({ from: e.target.value })} aria-label="시작일" className={DATE_CLS} />
          <span className="text-xs text-dark-400">~</span>
          <input type="date" value={value.to} min={value.from || undefined}
            onChange={(e) => onChange({ to: e.target.value })} aria-label="종료일" className={DATE_CLS} />
        </div>
      )}
    </>
  )
}

/** 정렬 선택 상자 */
export function SortSelect<K extends string>({ value, labels, onChange }: {
  value: K
  labels: Record<K, string>
  onChange: (k: K) => void
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as K)} aria-label="정렬" className={SELECT_CLS}>
      {(Object.keys(labels) as K[]).map((k) => <option key={k} value={k}>{labels[k]}</option>)}
    </select>
  )
}

/** 상세 필터 열고 닫는 버튼 (바꾼 조건 수 표시) */
export function AdvancedToggle({ open, count, onClick }: { open: boolean; count: number; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-expanded={open}
      className={`flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${open || count > 0 ? 'bg-dark-800 text-white' : 'text-dark-400 bg-dark-50 hover:bg-dark-100 hover:text-dark-600'}`}
    >
      <SlidersHorizontal className="w-3.5 h-3.5" />
      상세 필터{count > 0 && <span className="ml-0.5 px-1.5 rounded-full bg-white text-dark-800 text-[10px]">{count}</span>}
    </button>
  )
}

/** 상세 필터 한 줄: 왼쪽 이름표 + 오른쪽 조절 칸 (폰에서는 위아래로) */
export function FilterRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
      <span className="text-[11px] font-semibold text-dark-500 sm:w-20 shrink-0">
        {label}{hint && <span className="ml-1 font-normal text-dark-300 sm:hidden">({hint})</span>}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

/** 하나만 고르는 버튼 묶음 */
export function Segmented<K extends string>({ value, options, onChange }: {
  value: K
  options: { key: K; label: string }[]
  onChange: (k: K) => void
}) {
  return (
    <div className="inline-flex p-0.5 bg-white border border-dark-200 rounded-lg" role="radiogroup">
      {options.map((o) => (
        <button key={o.key} role="radio" aria-checked={value === o.key} onClick={() => onChange(o.key)}
          className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${value === o.key ? 'bg-dark-800 text-white' : 'text-dark-500 hover:text-dark-700'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** 여러 개 고르는 버튼 묶음 */
export function MultiChips<K extends string>({ value, options, onChange }: {
  value: K[]
  options: { key: K; label: string }[]
  onChange: (next: K[]) => void
}) {
  return (
    <div className="flex gap-1 flex-wrap">
      {options.map(({ key, label }) => {
        const on = value.includes(key)
        return (
          <button key={key} aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== key) : [...value, key])}
            className={`px-2.5 py-1 text-xs font-semibold rounded-lg border transition-colors ${on ? 'bg-primary-500 border-primary-500 text-white' : 'bg-white border-dark-200 text-dark-500 hover:border-primary-300'}`}
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}

export interface ActiveChip { key: string; label: string; clear: () => void }

/** 적용 중인 조건 칩 (칩마다 그 조건만 해제) + 초기화 */
export function ActiveChips({ chips, onReset }: { chips: ActiveChip[]; onReset: () => void }) {
  if (chips.length === 0) return null
  return (
    <div className="flex items-center gap-1 flex-wrap mt-2">
      {chips.map((c) => (
        <button key={c.key} onClick={c.clear}
          className="flex items-center gap-0.5 pl-2 pr-1 py-0.5 text-[11px] font-medium text-primary-700 bg-primary-50 rounded-full hover:bg-primary-100"
          aria-label={`${c.label} 조건 해제`}
        >
          {c.label}<X className="w-3 h-3" />
        </button>
      ))}
      <button onClick={onReset} className="flex items-center gap-0.5 px-1.5 py-0.5 text-[11px] text-dark-400 hover:text-dark-600">
        <RotateCcw className="w-3 h-3" />초기화
      </button>
    </div>
  )
}
