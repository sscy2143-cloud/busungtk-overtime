-- [읽기 전용] overtime_cancel.sql 실행 전 운영 DB 확인. 구조와 건수만 읽고, 직원 이름·신청 내용은 읽지 않는다.
select '1 상태값 제약' as 항목, c.conrelid::regclass::text as 대상, c.conname as 이름, pg_get_constraintdef(c.oid) as 내용
from pg_constraint c
where c.conrelid in ('public.overtime_requests'::regclass, 'public.approval_history'::regclass)
  and c.contype in ('c', 'f')
union all
select '2 칸', c.table_name, c.column_name,
       c.data_type || ' / null 허용 ' || c.is_nullable || ' / 기본값 ' || coalesce(c.column_default, '없음')
from information_schema.columns c
where c.table_schema = 'public'
  and (c.table_name = 'approval_history'
       or (c.table_name = 'overtime_requests'
           and c.column_name in ('id', 'employee_id', 'status', 'approved_at', 'manager_approved_at', 'rejection_reason')))
union all
select '3 권한 규칙', p.tablename, p.policyname,
       p.cmd || ' / ' || p.roles::text || ' / using ' || coalesce(p.qual, '없음') || ' / check ' || coalesce(p.with_check, '없음')
from pg_policies p
where p.schemaname = 'public' and p.tablename in ('overtime_requests', 'approval_history')
union all
select '4 자동 실행', t.tgrelid::regclass::text, t.tgname, pg_get_triggerdef(t.oid)
from pg_trigger t
where t.tgrelid in ('public.overtime_requests'::regclass, 'public.approval_history'::regclass) and not t.tgisinternal
union all
select '5 같은 이름 함수', 'public', p.proname, pg_get_function_identity_arguments(p.oid)
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname in ('request_overtime_cancel', 'confirm_overtime_cancel')
union all
select '6 신청 건수', 'overtime_requests', o.status, count(*)::text
from public.overtime_requests o
group by o.status
union all
select '7 직접 취소 가능 건수', 'overtime_requests', 'pending·미승인', count(*)::text
from public.overtime_requests o
where o.status = 'pending' and o.approved_at is null and o.manager_approved_at is null
union all
select '8 활성 인사담당·대표 수', 'employees', e.role, count(*)::text
from public.employees e
where e.is_active and e.role in ('manager', 'admin')
group by e.role
order by 1, 2, 3;
