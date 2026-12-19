/** 公开分页接口与 server functions 共用的最大偏移量上限。 */
export const AI_NEWS_MAX_OFFSET = 20_000;
export const CURATION_MAX_OFFSET = 10_000;

/** 400 / 404 等负向响应的短 CDN 缓存头，防止无效参数或随机 ID 反复打穿函数与数据源。 */
export const NEGATIVE_CACHE_CONTROL = "public, s-maxage=60";

/** 规范化查询参数的重定向响应缓存头。 */
export const REDIRECT_CACHE_CONTROL = "public, s-maxage=300";

/** 公开内容 ID / slug 的统一安全格式（匹配全部每日动态、策展条目与开源 slug）。 */
export const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;

export function isValidContentId(value: string) {
  return SAFE_ID_PATTERN.test(value);
}

/** 随部署冻结的公开页面与接口 CDN 缓存时长（1 年，新部署由 Vercel 自动失效）。 */
export const DEPLOY_FROZEN_CDN_SECONDS = 31_536_000;

/** 随部署冻结页面的浏览器短缓存时长（秒）。 */
export const DEPLOY_FROZEN_BROWSER_SECONDS = 60;

/**
 * 页面外壳的 ISR 等价缓存头：s-maxage 档位对应原 `export const revalidate`，
 * stale-while-revalidate 提供过期后的后台再生窗口（由 CDN 兑现）。
 */
export function pageCacheControl(seconds: number, browserSeconds = 0) {
  return browserSeconds > 0
    ? `public, max-age=${browserSeconds}, s-maxage=${seconds}, stale-while-revalidate=86400`
    : `public, s-maxage=${seconds}, stale-while-revalidate=86400`;
}

/**
 * 无查询参数（或仅允许白名单 query 参数）SSR 页面的服务端收口：带有未允许或非规范 query
 * 参数时直接返回带 CDN 缓存的 308 重定向到规范路径，避免 `?cb=...` 绕过边缘缓存触发 React SSR。
 */
export function redirectUnexpectedSearch(
  request: Request,
  allowedParams?: Readonly<Record<string, readonly string[]>>,
): Response | null {
  const url = URL.parse(request.url);
  if (!url || url.searchParams.size === 0) return null;
  const pathname = url.pathname.startsWith("/") && !url.pathname.startsWith("//") ? url.pathname : "/";
  if (!allowedParams) {
    return new Response(null, {
      headers: {
        "Cache-Control": REDIRECT_CACHE_CONTROL,
        Location: pathname,
      },
      status: 308,
    });
  }
  const canonical = new URLSearchParams();
  for (const [key, allowedValues] of Object.entries(allowedParams)) {
    const value = url.searchParams.get(key);
    if (value !== null && allowedValues.includes(value)) canonical.set(key, value);
  }
  const canonicalSearch = canonical.size > 0 ? `?${canonical.toString()}` : "";
  if (url.search === canonicalSearch) return null;
  return new Response(null, {
    headers: {
      "Cache-Control": REDIRECT_CACHE_CONTROL,
      Location: `${pathname}${canonicalSearch}`,
    },
    status: 308,
  });
}
