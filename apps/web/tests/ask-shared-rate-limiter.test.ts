import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkAskRateLimit, normalizeClientIp } from "@/lib/ask-limiter.server";

describe("shared Ask rate limiter", () => {
  beforeEach(() => {
    vi.stubEnv("ASK_SESSION_SECRET", "0123456789abcdef0123456789abcdef");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hashes the IP before calling the Supabase atomic limiter with tightened defaults", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [{ allowed: true, retry_after_seconds: 0 }],
      error: null,
    });
    const result = await Effect.runPromise(checkAskRateLimit("203.0.113.1", 1_000_000, { rpc } as never));

    expect(result).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(rpc).toHaveBeenCalledWith("check_ask_rate_limit", {
      p_daily_maximum_requests: 60,
      p_daily_window_seconds: 86_400,
      p_global_maximum_requests: 500,
      p_global_window_seconds: 3_600,
      p_ip_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
      p_maximum_requests: 15,
      p_now: new Date(1_000_000).toISOString(),
      p_window_seconds: 600,
    });
    expect(rpc.mock.calls[0]?.[1]?.p_ip_hash).not.toContain("203.0.113.1");
  });

  it("canonicalizes IPv4-mapped IPv6 and masks IPv6 addresses to /64 before hashing", async () => {
    expect(normalizeClientIp("::ffff:203.0.113.1")).toBe("203.0.113.1");
    expect(normalizeClientIp("::ffff:cb00:7101")).toBe("203.0.113.1");
    expect(normalizeClientIp("2001:db8:1:2::1")).toBe("2001:0db8:0001:0002::/64");
    expect(normalizeClientIp("[2001:0db8:0001:0002:abcd:ef01:2345:6789]")).toBe("2001:0db8:0001:0002::/64");
    expect(normalizeClientIp("fe80::1%en0")).toBe("fe80:0000:0000:0000::/64");

    const rpc = vi.fn().mockResolvedValue({
      data: [{ allowed: true, retry_after_seconds: 0 }],
      error: null,
    });
    await Effect.runPromise(checkAskRateLimit("203.0.113.1", 1_000_000, { rpc } as never));
    await Effect.runPromise(checkAskRateLimit("::ffff:203.0.113.1", 1_000_000, { rpc } as never));
    await Effect.runPromise(checkAskRateLimit("2001:db8:1:2::1", 1_000_000, { rpc } as never));
    await Effect.runPromise(checkAskRateLimit("2001:0db8:0001:0002:9999::ffff", 1_000_000, { rpc } as never));
    await Effect.runPromise(checkAskRateLimit("2001:db8:1:3::1", 1_000_000, { rpc } as never));

    expect(rpc.mock.calls[0]?.[1]?.p_ip_hash).toBe(rpc.mock.calls[1]?.[1]?.p_ip_hash);
    expect(rpc.mock.calls[2]?.[1]?.p_ip_hash).toBe(rpc.mock.calls[3]?.[1]?.p_ip_hash);
    expect(rpc.mock.calls[2]?.[1]?.p_ip_hash).not.toBe(rpc.mock.calls[4]?.[1]?.p_ip_hash);
  });

  it("supports env-configurable global and per-IP budget overrides", async () => {
    vi.stubEnv("ASK_RATE_LIMIT_MAX_REQUESTS", "10");
    vi.stubEnv("ASK_RATE_LIMIT_DAILY_MAX_REQUESTS", "40");
    vi.stubEnv("ASK_RATE_LIMIT_GLOBAL_MAX_REQUESTS", "250");
    vi.stubEnv("ASK_RATE_LIMIT_GLOBAL_WINDOW_SECONDS", "1800");
    const rpc = vi.fn().mockResolvedValue({
      data: [{ allowed: false, retry_after_seconds: 321 }],
      error: null,
    });

    await expect(Effect.runPromise(checkAskRateLimit("203.0.113.1", 1_000_000, { rpc } as never))).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 321,
    });
    expect(rpc).toHaveBeenCalledWith("check_ask_rate_limit", expect.objectContaining({
      p_daily_maximum_requests: 40,
      p_global_maximum_requests: 250,
      p_global_window_seconds: 1_800,
      p_maximum_requests: 10,
    }));
  });
});
