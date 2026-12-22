-- ============================================================
-- 연장근무 신청 취소: 직원 취소요청 → 인사담당자 확인 → 취소 완료
-- 표·칸 추가 없음, 기존 데이터 변경 없음. 상태값 1개와 함수 2개를 더한다.
--   cancel_requested : 직원이 취소를 요청하고 인사담당자 확인을 기다리는 상태
--   cancelled        : 취소 완료 (기존 값)
-- 사유는 rejection_reason 과 approval_history 에 남긴다. 날짜·시간 등 다른 값은 바꾸지 않는다.
-- 코드 배포보다 먼저 실행한다.
-- 되돌리기: cancel_requested 건을 먼저 처리한 뒤 함수 2개를 drop 하고 제약을 이전 목록으로 되돌린다.
-- ============================================================
begin;

-- 0) 사전 점검: 맞지 않으면 여기서 멈추고 아무것도 바뀌지 않는다
do $$
declare
  v_bad text;
begin
  select string_agg(c.conrelid::regclass::text || '.' || c.conname, ', ') into v_bad
  from pg_constraint c
  where c.contype = 'c'
    and pg_get_constraintdef(c.oid) like '%''cancelled''%'
    and pg_get_constraintdef(c.oid) not like '%''cancel_requested''%'
    and (c.conrelid = 'public.approval_history'::regclass
         or (c.conrelid = 'public.overtime_requests'::regclass and c.conname <> 'overtime_requests_status_check'));
  if v_bad is null then
    select string_agg(c.conrelid::regclass::text || '.' || c.conname, ', ') into v_bad
    from pg_constraint c
    where c.contype = 'c' and c.conrelid = 'public.approval_history'::regclass
      and pg_get_constraintdef(c.oid) ~ '(from_status|to_status)'
      and pg_get_constraintdef(c.oid) not like '%''cancel_requested''%';
  end if;
  if v_bad is not null then
    raise exception '중단: 취소요청 상태를 막는 규칙이 있습니다 (%)', v_bad;
  end if;
end;
$$;

alter table public.overtime_requests drop constraint if exists overtime_requests_status_check;
alter table public.overtime_requests add constraint overtime_requests_status_check
  check (status in ('pending', 'manager_approved', 'approved', 'rejected', 'cancel_requested', 'cancelled'));

-- 1) 직원: 본인 신청이고 아직 아무도 승인하지 않은 대기 건만 취소요청
create or replace function public.request_overtime_cancel(p_request_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_reason = '' then
    raise exception '취소 사유를 입력해야 합니다';
  end if;

  update public.overtime_requests
     set status = 'cancel_requested',
         rejection_reason = v_reason
   where id = p_request_id
     and employee_id = auth.uid()
     and status = 'pending'
     and approved_at is null
     and manager_approved_at is null
     and exists (select 1 from public.employees e where e.id = auth.uid() and e.is_active);

  if not found then
    raise exception '취소를 요청할 수 없는 신청입니다. 이미 처리되었는지 확인해 주세요';
  end if;

  insert into public.approval_history (request_id, request_type, from_status, to_status, changed_by, reason)
  values (p_request_id, 'overtime', 'pending', 'cancel_requested', auth.uid(), '직원 취소요청: ' || v_reason);
end;
$$;

-- 2) 인사담당자(role = manager): 취소요청 건을 확인해 취소 완료
create or replace function public.confirm_overtime_cancel(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1 from public.employees e
    where e.id = auth.uid() and e.is_active and e.role = 'manager'
  ) then
    raise exception '취소 확인은 인사담당자만 할 수 있습니다';
  end if;

  update public.overtime_requests
     set status = 'cancelled'
   where id = p_request_id
     and status = 'cancel_requested';

  if not found then
    raise exception '취소요청 상태인 신청이 아닙니다';
  end if;

  insert into public.approval_history (request_id, request_type, from_status, to_status, changed_by, reason)
  values (p_request_id, 'overtime', 'cancel_requested', 'cancelled', auth.uid(), '인사담당자 확인');
end;
$$;

revoke all on function public.request_overtime_cancel(uuid, text) from public, anon;
revoke all on function public.confirm_overtime_cancel(uuid) from public, anon;
grant execute on function public.request_overtime_cancel(uuid, text) to authenticated;
grant execute on function public.confirm_overtime_cancel(uuid) to authenticated;

commit;

-- 결과 확인: 함수 2줄과 상태값 규칙 1줄이 나오면 정상
select '함수' as 구분, p.proname::text as 이름, '추가됨' as 내용
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in ('request_overtime_cancel', 'confirm_overtime_cancel')
union all
select '상태값', c.conname::text, pg_get_constraintdef(c.oid)
from pg_constraint c
where c.conrelid = 'public.overtime_requests'::regclass and c.conname = 'overtime_requests_status_check'
order by 1, 2;
