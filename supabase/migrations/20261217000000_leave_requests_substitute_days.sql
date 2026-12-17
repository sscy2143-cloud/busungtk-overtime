-- 대체휴가 우선 차감 (2026-12-17)
-- 한 연차 신청에서 대체휴가로 뺀 일수를 기록한다.
-- 예: 2일 신청 + 대체휴가 잔여 1일 → substitute_days = 1 (나머지 1일은 연차에서 차감)
-- 취소·삭제 시 이 값만큼 대체휴가로, 나머지는 연차로 되돌린다.
--
-- 영향: 칸 하나 추가(기본값 0). 기존 칸·RLS·다른 프로젝트 조회는 바뀌지 않는다.
-- 되돌리기: alter table public.leave_requests drop column if exists substitute_days;

alter table public.leave_requests
  add column if not exists substitute_days numeric(4,1) not null default 0;

comment on column public.leave_requests.substitute_days is
  '승인 시 대체휴가에서 차감된 일수. 나머지(days - substitute_days)는 연차에서 차감.';
