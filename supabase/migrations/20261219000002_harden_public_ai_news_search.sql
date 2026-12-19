-- 收紧每日动态公开检索 RPC 的输入/返回边界，并显式收敛表权限（anon/authenticated 仅可读业务必需列）。
create or replace function public.search_ai_news_public_items(p_query text, p_limit integer default 12)
returns table (
  id text,
  title text,
  summary text,
  reason text,
  category text,
  source_name text,
  published_at text,
  score integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with search_term as (
    select
      btrim(coalesce(p_query, '')) as trimmed,
      lower(btrim(coalesce(p_query, ''))) as needle
  ), candidates as (
    select
      item.id,
      item.content->>'title' as title,
      item.content->>'summary' as summary,
      item.content->>'reason' as reason,
      item.content->>'category' as category,
      item.content->>'sourceName' as source_name,
      item.content->>'publishedAt' as published_at,
      lower(coalesce(item.content->>'title', '')) as title_lc,
      lower(coalesce(item.content->>'summary', '')) as summary_lc,
      lower(
        coalesce(item.content->>'reason', '') || E'\n' ||
        coalesce(item.content->>'category', '') || E'\n' ||
        coalesce(item.content->>'sourceName', '')
      ) as supporting_lc,
      search_term.needle
    from public.ai_news_public_items as item
    cross join search_term
    where char_length(search_term.trimmed) between 2 and 100
      and strpos(item.search_text, search_term.needle) > 0
  ), ranked as (
    select
      id, title, summary, reason, category, source_name, published_at,
      8 * (length(title_lc) - length(replace(title_lc, needle, ''))) / nullif(length(needle), 0)
      + 2 * (length(summary_lc) - length(replace(summary_lc, needle, ''))) / nullif(length(needle), 0)
      + (length(supporting_lc) - length(replace(supporting_lc, needle, ''))) / nullif(length(needle), 0)
        as score
    from candidates
  )
  select id, title, summary, reason, category, source_name, published_at, score
  from ranked
  where score > 0
  order by score desc, published_at desc nulls last
  limit least(greatest(coalesce(p_limit, 12), 1), 24);
$$;

revoke all on function public.search_ai_news_public_items(text, integer) from public, anon, authenticated;
grant execute on function public.search_ai_news_public_items(text, integer) to anon, authenticated, service_role;

revoke all on table public.ai_news_items from public, anon, authenticated;
grant all on table public.ai_news_items to service_role;

revoke all on table public.ai_news_public_items from public, anon, authenticated;
grant select (id, content, selected, published_at, synced_at)
  on table public.ai_news_public_items
  to anon, authenticated;
grant all on table public.ai_news_public_items to service_role;

notify pgrst, 'reload schema';
