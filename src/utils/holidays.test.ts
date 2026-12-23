import { describe, expect, it } from 'vitest'
import { HOLIDAYS } from './holidays'
import { calculateEstimatedPay, calculateOvertimeBreakdown, getHolidayName, isHolidayDate } from './overtime-calc'
import { calcBusinessDays, getDateDetails } from './leave-days'
import { countBusinessDays } from '../components/payslip/payslip-constants'

describe('2027년 공휴일', () => {
  it('2027-01-01(금) 신정 근무는 휴일근로로 계산한다', () => {
    const b = calculateOvertimeBreakdown('2027-01-01', '09:00', '18:00')
    expect(b).toMatchObject({ isHoliday: true, primaryType: 'holiday', holidayMinutes: 480, holidayOvertimeMinutes: 60, extendedMinutes: 0 })
    // 시급 10,000원: 8시간 × 1.5배 + 1시간 × 2배
    expect(calculateEstimatedPay(b, 10_000)).toBe(140_000)
    expect(getHolidayName('2027-01-01')).toBe('신정')
  })

  it('2026-12-31 ~ 2027-01-04 연차는 2일이다 (신청 화면·수정 창 모두)', () => {
    const { count, details } = getDateDetails('2026-12-31', '2027-01-04')
    expect(count).toBe(2)
    expect(details.map((d) => `${d.date}(${d.dayName}) ${d.reason ?? '근무일'}`)).toEqual([
      '12-31(목) 근무일', '01-01(금) 신정', '01-02(토) 주말', '01-03(일) 주말', '01-04(월) 근무일',
    ])
    expect(calcBusinessDays('2026-12-31', '2027-01-04')).toBe(2)
  })

  it('명세서 근무일수에서 공휴일·대체공휴일이 빠진다', () => {
    expect(countBusinessDays('2027-01-01', '2027-01-31')).toBe(20) // 평일 21일 − 신정
    expect(countBusinessDays('2027-02-01', '2027-02-28')).toBe(18) // 평일 20일 − 설 연휴 2/8, 대체 2/9
  })
})

// 「관공서의 공휴일에 관한 규정」 제2조·제3조를 옮겨 계산한 결과와 손으로 적은 표를 견준다.
// 계산으로 나오지 않는 날(음력 명절·선거일)만 월력요항에서 옮겨 적는다. 새해를 표에 넣을 때 여기에도 한 줄 추가한다.
describe('공휴일 표가 규정대로 계산한 날짜와 같다', () => {
  const YEARS = [
    { year: 2026, seollal: '02-17', buddha: '05-24', chuseok: '09-25', elections: ['06-03'], total: 22 },
    { year: 2027, seollal: '02-07', buddha: '05-13', chuseok: '09-15', elections: [], total: 24 },
  ]
  const shift = (d: string, n: number) => {
    const t = new Date(`${d}T00:00:00Z`)
    t.setUTCDate(t.getUTCDate() + n)
    return t.toISOString().slice(0, 10)
  }
  const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay()

  function byRule({ year, seollal, buddha, chuseok, elections }: (typeof YEARS)[number]): string[] {
    const on = (md: string) => `${year}-${md}`
    const satOrSun = ['03-01', '05-01', '05-05', buddha, '07-17', '08-15', '10-03', '10-09', '12-25'].map(on) // 토·일요일과 겹치면 대체
    const sunOnly = [seollal, chuseok].flatMap((d) => [-1, 0, 1].map((n) => shift(on(d), n))) // 일요일과 겹칠 때만 대체
    const noSubstitute = ['01-01', '06-06', ...elections].map(on)
    const all = [...satOrSun, ...sunOnly, ...noSubstitute]
    const days = new Set(all)
    for (const d of [...new Set([...satOrSun, ...sunOnly])].sort()) {
      const overlapsOther = all.filter((x) => x === d).length > 1
      if (dow(d) !== 0 && !(dow(d) === 6 && satOrSun.includes(d)) && !overlapsOther) continue
      let next = shift(d, 1)
      while (days.has(next) || dow(next) === 0 || dow(next) === 6) next = shift(next, 1)
      days.add(next)
    }
    return [...days].sort()
  }

  it.each(YEARS)('$year년', (y) => {
    const inTable = Object.keys(HOLIDAYS).filter((d) => d.startsWith(`${y.year}-`))
    expect(inTable).toEqual(byRule(y))
    expect(inTable).toHaveLength(y.total)
  })
})

// 2026년 날짜를 바로잡기로 하면 이 묶음의 기대값을 HOLIDAYS 기준으로 바꾼다.
describe('2026년은 확인 전까지 예전 계산 그대로', () => {
  it('야근·급여: 5/1·6/3·7/17·9/24·9/25는 평일, 10/6은 휴일로 남아 있다', () => {
    expect(['2026-05-01', '2026-06-03', '2026-07-17', '2026-09-24', '2026-09-25'].map(isHolidayDate)).toEqual(Array(5).fill(false))
    expect(isHolidayDate('2026-10-06')).toBe(true)
  })

  it('휴가: 6/3·7/17은 근무일, 9/28은 휴일로 남아 있다', () => {
    const excluded = (d: string) => getDateDetails(d, d).details[0].excluded
    expect(['2026-06-03', '2026-07-17', '2026-09-28'].map(excluded)).toEqual([false, false, true])
  })
})
