-- 公开问答限流与会话存储加固：
-- 1. 放宽 ip_hash 长度约束，在同一张表中原子维护每 IP 短窗、每 IP 日配额与全站全局预算；
-- 2. 默认收紧为每 IP 15 次/10 分钟、60 次/天，全站 500 次/小时，且被单 IP 限流拦截的请求不消耗全局配额；
-- 3. 收紧 ask-sessions 私有桶单文件上限至 128 KiB。

alter table public.ask_rate_limits
  drop constraint if exists ask_rate_limits_ip_hash_check;

alter table public.ask_rate_limits
  add constraint ask_rate_limits_ip_hash_check
  check (length(ip_hash) between 1 and 80);

drop function if exists public.check_ask_rate_limit(text, timestamptz, integer, integer);

create or replace function public.check_ask_rate_limit(
  p_ip_hash text,
  p_now timestamptz default now(),
  p_maximum_requests integer default 15,
  p_window_seconds integer default 600,
  p_daily_maximum_requests integer default 60,
  p_daily_window_seconds integer default 86400,
  p_global_maximum_requests integer default 500,
  p_global_window_seconds integer default 3600
)
returns table (allowed boolean, retry_after_seconds integer)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
  v_window timestamptz;
begin
  if p_ip_hash is null
    or p_ip_hash !~ '^[0-9a-f]{64}$'
    or p_maximum_requests <= 0
    or p_window_seconds <= 0
    or p_daily_maximum_requests <= 0
    or p_daily_window_seconds <= 0
    or p_global_maximum_requests <= 0
    or p_global_window_seconds <= 0
  then
    raise exception 'invalid rate limit arguments';
  end if;

  -- 1. 每 IP 短窗限流
  insert into public.ask_rate_limits (ip_hash, window_started_at, request_count)
  values (p_ip_hash, p_now, 1)
  on conflict (ip_hash) do update
  set
    request_count = case
      when public.ask_rate_limits.window_started_at <= p_now - make_interval(secs => p_window_seconds) then 1
      when public.ask_rate_limits.request_count <= p_maximum_requests then public.ask_rate_limits.request_count + 1
      else public.ask_rate_limits.request_count
    end,
    window_started_at = case
      when public.ask_rate_limits.window_started_at <= p_now - make_interval(secs => p_window_seconds) then p_now
      else public.ask_rate_limits.window_started_at
    end
  returning request_count, window_started_at
  into v_count, v_window;

  if v_count > p_maximum_requests then
    allowed := false;
    retry_after_seconds := greatest(
      1,
      ceil(extract(epoch from v_window + make_interval(secs => p_window_seconds) - p_now))::integer
    );
    return next;
    return;
  end if;

  -- 2. 每 IP 日配额
  insert into public.ask_rate_limits (ip_hash, window_started_at, request_count)
  values ('day:' || p_ip_hash, p_now, 1)
  on conflict (ip_hash) do update
  set
    request_count = case
      when public.ask_rate_limits.window_started_at <= p_now - make_interval(secs => p_daily_window_seconds) then 1
      when public.ask_rate_limits.request_count <= p_daily_maximum_requests then public.ask_rate_limits.request_count + 1
      else public.ask_rate_limits.request_count
    end,
    window_started_at = case
      when public.ask_rate_limits.window_started_at <= p_now - make_interval(secs => p_daily_window_seconds) then p_now
      else public.ask_rate_limits.window_started_at
    end
  returning request_count, window_started_at
  into v_count, v_window;

  if v_count > p_daily_maximum_requests then
    allowed := false;
    retry_after_seconds := greatest(
      1,
      ceil(extract(epoch from v_window + make_interval(secs => p_daily_window_seconds) - p_now))::integer
    );
    return next;
    return;
  end if;

  -- 3. 全站全局预算上限
  insert into public.ask_rate_limits (ip_hash, window_started_at, request_count)
  values ('global:ask', p_now, 1)
  on conflict (ip_hash) do update
  set
    request_count = case
      when public.ask_rate_limits.window_started_at <= p_now - make_interval(secs => p_global_window_seconds) then 1
      when public.ask_rate_limits.request_count <= p_global_maximum_requests then public.ask_rate_limits.request_count + 1
      else public.ask_rate_limits.request_count
    end,
    window_started_at = case
      when public.ask_rate_limits.window_started_at <= p_now - make_interval(secs => p_global_window_seconds) then p_now
      else public.ask_rate_limits.window_started_at
    end
  returning request_count, window_started_at
  into v_count, v_window;

  if v_count > p_global_maximum_requests then
    allowed := false;
    retry_after_seconds := greatest(
      1,
      ceil(extract(epoch from v_window + make_interval(secs => p_global_window_seconds) - p_now))::integer
    );
    return next;
    return;
  end if;

  allowed := true;
  retry_after_seconds := 0;
  return next;
end;
$$;

revoke all on function public.check_ask_rate_limit(text, timestamptz, integer, integer, integer, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.check_ask_rate_limit(text, timestamptz, integer, integer, integer, integer, integer, integer)
  to service_role;

select cron.schedule(
  'ask-rate-limit-cleanup',
  '43 * * * *',
  $$delete from public.ask_rate_limits
    where (ip_hash like 'day:%' and window_started_at < now() - interval '1 day')
       or (ip_hash not like 'day:%' and window_started_at < now() - interval '2 hours')$$
);

update storage.buckets
set file_size_limit = 131072
where id = 'ask-sessions';

notify pgrst, 'reload schema';
