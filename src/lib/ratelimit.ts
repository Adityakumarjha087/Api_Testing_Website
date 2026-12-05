// In-memory sliding-window rate limiter for API routes.
import { clientIp } from "./auth";

export interface RateDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Milliseconds until the visitor gets a slot back (0 when allowed). */
  retryAfterMs: number;
}

export interface RateLimiter {
  readonly limit: number;
  take(key: string, now?: number): RateDecision;
}

/**
 * Sliding-window limiter: at most `limit` hits per `windowMs` for each key.
 * State lives in memory, so every server instance counts on its own.
 * A limit of 0 (or less) switches it off.
 */
export function createRateLimiter(limit: number, windowMs: number, maxKeys = 10_000): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    limit,
    take(key, now = Date.now()) {
      if (limit <= 0) return { allowed: true, limit: 0, remaining: Infinity, retryAfterMs: 0 };

      const recent = (hits.get(key) ?? []).filter((at) => now - at < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return { allowed: false, limit, remaining: 0, retryAfterMs: Math.max(1, recent[0] + windowMs - now) };
      }

      if (!hits.has(key) && hits.size >= maxKeys) {
        // Drop visitors whose window has fully passed; if still full, start over.
        for (const [k, list] of hits) {
          if (now - list[list.length - 1] >= windowMs) hits.delete(k);
        }
        if (hits.size >= maxKeys) hits.clear();
      }
      recent.push(now);
      hits.set(key, recent);
      return { allowed: true, limit, remaining: limit - recent.length, retryAfterMs: 0 };
    },
  };
}

/** Reads a limit from the environment. Unset → `fallback` in production, off elsewhere. */
export function limitFromEnv(value: string | undefined, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const raw = value?.trim();
  if (raw && /^\d+$/.test(raw)) return Number(raw);
  return env.NODE_ENV === "production" ? fallback : 0;
}

export function formatWait(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

export interface Enforcement {
  /** Set when the visitor is over the limit: return this response. */
  denied: Response | null;
  /** Adds the X-RateLimit-* headers to a successful response. */
  annotate(response: Response): Response;
}

/** Counts one hit for the visitor behind `req` and says whether they may proceed. */
export function enforceRateLimit(
  req: Request,
  limiter: RateLimiter,
  describe: (decision: RateDecision) => string,
  now?: number,
): Enforcement {
  const decision = limiter.take(clientIp(req), now);
  if (decision.limit <= 0) return { denied: null, annotate: (response) => response };

  const headers = {
    "x-ratelimit-limit": String(decision.limit),
    "x-ratelimit-remaining": String(decision.remaining),
  };
  if (decision.allowed) {
    return {
      denied: null,
      annotate(response) {
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
        return response;
      },
    };
  }
  return {
    denied: Response.json(
      { ok: false, error: { code: "RATE_LIMIT", message: describe(decision) } },
      {
        status: 429,
        headers: {
          ...headers,
          "retry-after": String(Math.ceil(decision.retryAfterMs / 1000)),
          "cache-control": "no-store",
        },
      },
    ),
    annotate: (response) => response,
  };
}
