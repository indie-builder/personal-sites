import { Effect } from "effect";
import { attempt, io } from "@site/effect";
import "@tanstack/react-start/server-only";

import { createHmac } from "node:crypto";
import { isIP } from "node:net";

import type { SupabaseClient } from "@supabase/supabase-js";
import { Schema } from "effect";

import { getAdminSupabaseClient, requiredEnv } from "@/lib/supabase.server";

const DEFAULT_MAX_REQUESTS = 15;
const DEFAULT_WINDOW_SECONDS = 600;
const DEFAULT_DAILY_MAX_REQUESTS = 60;
const DEFAULT_DAILY_WINDOW_SECONDS = 86_400;
const DEFAULT_GLOBAL_MAX_REQUESTS = 500;
const DEFAULT_GLOBAL_WINDOW_SECONDS = 3_600;

const rateLimitResultSchema = Schema.Struct({
  allowed: Schema.Boolean,
  retry_after_seconds: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
});
const decodeRateLimitResult = Schema.decodeUnknownEffect(rateLimitResultSchema);

function positiveIntEnv(name: string, fallback: number) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} 必须是正整数。`);
  }
  return value;
}

function expandIpv6Part(part: string): number[] | null {
  if (!part) return [];
  const groups: number[] = [];
  for (const segment of part.split(":")) {
    if (segment.includes(".")) {
      const octets = segment.split(".").map(Number);
      if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
        return null;
      }
      groups.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!);
    } else {
      const value = Number.parseInt(segment, 16);
      if (!Number.isInteger(value) || value < 0 || value > 0xffff) return null;
      groups.push(value);
    }
  }
  return groups;
}

function parseIpv6Groups(address: string): number[] | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const left = expandIpv6Part(halves[0] ?? "");
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = expandIpv6Part(halves[1] ?? "");
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/** 规范化客户端 IP：剥离区域号与方括号，还原 IPv4-mapped IPv6，并将 IPv6 归并到 /64 前缀。 */
export function normalizeClientIp(rawIp: string): string {
  const trimmed = rawIp.trim();
  if (!trimmed) return "local";
  const unbracketed = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  const candidate = unbracketed.split("%")[0]?.trim() ?? "";
  const family = isIP(candidate);
  if (family === 4) return candidate;
  if (family !== 6) return candidate || "local";

  const groups = parseIpv6Groups(candidate.toLowerCase());
  if (!groups) return candidate.toLowerCase();

  // ::ffff:a.b.c.d -> a.b.c.d，避免同一客户端经 IPv4 与 IPv4-mapped IPv6 双倍配额。
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    const hi = groups[6]!;
    const lo = groups[7]!;
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }

  return `${groups.slice(0, 4).map((group) => group.toString(16).padStart(4, "0")).join(":")}::/64`;
}

function getRateLimitClient() {
  return getAdminSupabaseClient("无法执行公开问答共享限流。");
}

export function checkAskRateLimit(ip: string, now = Date.now(), client?: SupabaseClient) {
  return Effect.gen(function* () {
    const sharedClient = client ?? (yield* attempt("ask.limiter.client", getRateLimitClient));
    const normalizedIp = normalizeClientIp(ip);
    const {
      dailyMaximumRequests,
      dailyWindowSeconds,
      globalMaximumRequests,
      globalWindowSeconds,
      ipHash,
      maximumRequests,
      windowSeconds,
    } = yield* attempt("ask.limiter.identity", () => ({
      dailyMaximumRequests: positiveIntEnv("ASK_RATE_LIMIT_DAILY_MAX_REQUESTS", DEFAULT_DAILY_MAX_REQUESTS),
      dailyWindowSeconds: positiveIntEnv("ASK_RATE_LIMIT_DAILY_WINDOW_SECONDS", DEFAULT_DAILY_WINDOW_SECONDS),
      globalMaximumRequests: positiveIntEnv("ASK_RATE_LIMIT_GLOBAL_MAX_REQUESTS", DEFAULT_GLOBAL_MAX_REQUESTS),
      globalWindowSeconds: positiveIntEnv("ASK_RATE_LIMIT_GLOBAL_WINDOW_SECONDS", DEFAULT_GLOBAL_WINDOW_SECONDS),
      ipHash: createHmac("sha256", requiredEnv("ASK_SESSION_SECRET", "无法执行公开问答共享限流。"))
        .update(normalizedIp)
        .digest("hex"),
      maximumRequests: positiveIntEnv("ASK_RATE_LIMIT_MAX_REQUESTS", DEFAULT_MAX_REQUESTS),
      windowSeconds: positiveIntEnv("ASK_RATE_LIMIT_WINDOW_SECONDS", DEFAULT_WINDOW_SECONDS),
    }));
    const { data, error } = yield* io("checkAskRateLimit", (signal) => {
      const request = sharedClient.rpc("check_ask_rate_limit", {
        p_daily_maximum_requests: dailyMaximumRequests,
        p_daily_window_seconds: dailyWindowSeconds,
        p_global_maximum_requests: globalMaximumRequests,
        p_global_window_seconds: globalWindowSeconds,
        p_ip_hash: ipHash,
        p_maximum_requests: maximumRequests,
        p_now: new Date(now).toISOString(),
        p_window_seconds: windowSeconds,
      });
      return typeof request?.abortSignal === "function" ? request.abortSignal(signal) : request;
    });
    if (error) return yield* Effect.fail(new Error(`执行公开问答共享限流失败：${error.message}`));
    const result = yield* decodeRateLimitResult(data?.[0]);
    return { allowed: result.allowed, retryAfterSeconds: result.retry_after_seconds };
  });
}
