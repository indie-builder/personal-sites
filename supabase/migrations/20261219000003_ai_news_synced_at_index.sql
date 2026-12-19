create index if not exists ai_news_public_items_synced_at_idx
  on public.ai_news_public_items (synced_at desc);
