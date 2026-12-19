import { describe, expect, it } from "vitest";

import { SECURITY_HEADERS, STATIC_IMAGE_CACHE_CONTROL } from "@/lib/security-headers";

// 安全头的事实来源是 lib/security-headers：nitro routeRules 在 vite.config.ts
// 里引用这两个常量下发（原 next.config headers() 的等价物）。
describe("security headers", () => {
  it("applies browser hardening headers to every route", () => {
    expect(SECURITY_HEADERS).toEqual({
      "Content-Security-Policy": [
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https:",
        "media-src 'self'",
        "font-src 'self' data:",
        "connect-src 'self'",
      ].join("; "),
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), browsing-topics=()",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    });
  });

  it("caches unhashed static images for a week with background revalidation", () => {
    expect(STATIC_IMAGE_CACHE_CONTROL).toBe("public, max-age=604800, stale-while-revalidate=86400");
  });
});
