import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { canCancelOvertime, isCancelLocked, overtimeBadgeLabel } from './overtime-cancel'

const AT = '2026-12-22T09:00:00Z'

describe('직접 취소 가능 여부', () => {
  const row = { status: 'pending' as const, approved_at: null, manager_approved_at: null }
  it('아무도 승인하지 않은 대기 건만 취소할 수 있다', () => {
    expect(canCancelOvertime(row)).toBe(true)
    expect(isCancelLocked(row)).toBe(false)
  })
  it('한 명이라도 승인하면 잠긴다 (승인 취소로 대기에 돌아온 건 포함)', () => {
    for (const r of [
      { ...row, manager_approved_at: AT },
      { ...row, status: 'manager_approved' as const, approved_at: AT },
      { ...row, status: 'manager_approved' as const, manager_approved_at: AT },
    ]) {
      expect(canCancelOvertime(r)).toBe(false)
      expect(isCancelLocked(r)).toBe(true)
    }
  })
  it('취소 완료 문구는 연장근무에만 쓴다', () => {
    expect(overtimeBadgeLabel('cancelled')).toBe('취소 완료')
    expect(overtimeBadgeLabel('pending')).toBeUndefined()
  })
  it('승인·반려·취소된 건은 버튼도 잠금 안내도 없다', () => {
    for (const status of ['approved', 'rejected', 'cancel_requested', 'cancelled'] as const) {
      expect(canCancelOvertime({ ...row, status })).toBe(false)
      expect(isCancelLocked({ ...row, status })).toBe(false)
    }
  })
})

// 로컬 PGlite(합성 데이터). 운영 DB 와 무관하다.
describe('연장근무 취소 DB 함수', () => {
  const ME = '00000000-0000-0000-0000-000000000001'
  const OTHER = '00000000-0000-0000-0000-000000000002'
  const GONE = '00000000-0000-0000-0000-000000000003'
  const HR = '00000000-0000-0000-0000-000000000004'
  const CEO = '00000000-0000-0000-0000-000000000005'
  const REQ = '10000000-0000-0000-0000-000000000001'
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated;
      create table employees (id uuid primary key, is_active boolean not null, role text not null default 'employee');
      create table overtime_requests (
        id uuid primary key, employee_id uuid not null, date date not null, status text not null
          constraint overtime_requests_status_check check (status in ('pending','manager_approved','approved','rejected','cancelled')),
        approved_at timestamptz, manager_approved_at timestamptz, rejection_reason text);
      create table approval_history (
        id uuid primary key default gen_random_uuid(), request_id uuid not null, request_type text,
        from_status text, to_status text, changed_by uuid references employees(id), reason text);
      alter table overtime_requests enable row level security;
      alter table approval_history enable row level security;
      grant select, update on overtime_requests to authenticated;
      -- 초기 스키마(20260225200000)와 같은 본인 정책
      create policy s on overtime_requests for select using (employee_id = auth.uid());
      create policy u on overtime_requests for update using (employee_id = auth.uid() and status = 'pending');
      insert into employees (id, is_active, role) values ('${ME}', true, 'employee'), ('${OTHER}', true, 'employee'),
        ('${GONE}', false, 'manager'), ('${HR}', true, 'manager'), ('${CEO}', true, 'admin');
    `)
    await db.exec(readFileSync(resolve(process.cwd(), 'docs/연장근무취소/overtime_cancel.sql'), 'utf8'))
  })
  afterAll(async () => { await db?.close() })

  async function seed(over: { owner?: string; status?: string; ceo?: boolean; hr?: boolean } = {}) {
    await db.exec(`truncate overtime_requests; truncate approval_history;
      insert into overtime_requests values ('${REQ}', '${over.owner ?? ME}', '2026-12-21', '${over.status ?? 'pending'}',
        ${over.ceo ? `'${AT}'` : 'null'}, ${over.hr ? `'${AT}'` : 'null'}, null)`)
  }
  beforeEach(() => seed())

  async function run(uid: string, sql: string, role = 'authenticated') {
    await db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false); set role ${role}`)
    try { await db.exec(sql); return 'OK' } catch (e) { return (e as Error).message } finally { await db.exec('reset role') }
  }
  const cancel = (uid = ME, reason = '날짜 오입력', role?: string) =>
    run(uid, `select public.request_overtime_cancel('${REQ}', '${reason}')`, role)
  const confirm = (uid: string, role?: string) => run(uid, `select public.confirm_overtime_cancel('${REQ}')`, role)
  const request = async () => (await db.query<Record<string, unknown>>(
    'select status, rejection_reason, date::text as date from overtime_requests')).rows[0]
  const history = async () => (await db.query<Record<string, unknown>>(
    'select from_status, to_status, changed_by, reason from approval_history')).rows

  it('함수 없이 직접 저장하면 현재 정책이 거부한다 (함수가 필요한 이유)', async () => {
    expect(await run(ME, `update overtime_requests set status = 'cancelled' where id = '${REQ}'`)).toContain('row-level security')
  })
  it('취소요청하면 행은 남고 상태·사유·이력이 기록된다', async () => {
    expect(await cancel(ME, '  날짜 오입력  ')).toBe('OK')
    expect(await request()).toEqual({ status: 'cancel_requested', rejection_reason: '날짜 오입력', date: '2026-12-21' })
    expect(await history()).toEqual([
      { from_status: 'pending', to_status: 'cancel_requested', changed_by: ME, reason: '직원 취소요청: 날짜 오입력' },
    ])
  })
  it('두 번 요청되지 않는다', async () => {
    await cancel()
    expect(await cancel()).toContain('취소를 요청할 수 없는')
    expect(await history()).toHaveLength(1)
  })
  it('인사담당자가 확인하면 취소 완료되고 사유와 이력이 남는다', async () => {
    await cancel()
    expect(await confirm(HR)).toBe('OK')
    expect(await request()).toEqual({ status: 'cancelled', rejection_reason: '날짜 오입력', date: '2026-12-21' })
    expect((await history())[1]).toEqual({ from_status: 'cancel_requested', to_status: 'cancelled', changed_by: HR, reason: '인사담당자 확인' })
    expect(await confirm(HR)).toContain('취소요청 상태인')
  })
  it('직원·대표·퇴사한 인사담당·비로그인은 확인할 수 없다', async () => {
    await cancel()
    for (const uid of [ME, CEO, GONE]) expect(await confirm(uid)).toContain('인사담당자만')
    expect(await confirm(HR, 'anon')).toContain('permission denied')
    expect((await request()).status).toBe('cancel_requested')
  })
  it('취소요청이 아닌 건은 확인할 수 없다', async () => {
    expect(await confirm(HR)).toContain('취소요청 상태인')
    expect((await request()).status).toBe('pending')
  })
  it('사유가 비면 거부한다', async () => {
    expect(await cancel(ME, '   ')).toContain('취소 사유')
    expect((await request()).status).toBe('pending')
  })
  it('남의 신청·퇴사자·비로그인은 거부한다', async () => {
    expect(await cancel(OTHER)).toContain('취소를 요청할 수 없는')
    expect(await cancel(ME, '사유', 'anon')).toContain('permission denied')
    await seed({ owner: GONE })
    expect(await cancel(GONE)).toContain('취소를 요청할 수 없는')
    expect((await request()).status).toBe('pending')
  })
  it('한 명이라도 승인했거나 처리가 끝난 건은 거부한다', async () => {
    for (const s of [
      { ceo: true, status: 'manager_approved' }, { hr: true, status: 'manager_approved' }, { hr: true },
      { status: 'approved' }, { status: 'rejected' }, { status: 'cancelled' }, { status: 'cancel_requested' },
    ]) {
      await seed(s)
      expect(await cancel()).toContain('취소를 요청할 수 없는')
      expect(await history()).toHaveLength(0)
    }
  })
})
