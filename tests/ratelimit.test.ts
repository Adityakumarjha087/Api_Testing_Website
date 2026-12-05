// Tests for rate limiter enforcement.
import { describe, expect, it } from "vitest";
import { createRateLimiter, enforceRateLimit, formatWait, limitFromEnv } from "@/lib/ratelimit";

const HOUR = 3_600_000;
const from = (ip: string) => new Request("http://app.test/api/agent", { method: "POST", headers: { "x-forwarded-for": ip } });

describe("createRateLimiter", () => {
  it("allows up to the limit, then blocks", () => {
    const limiter = createRateLimiter(3, HOUR);
    expect([0, 1, 2].map((t) => limiter.take("a", t).remaining)).toEqual([2, 1, 0]);
    const blocked = limiter.take("a", 3);
    expect(blocked).toMatchObject({ allowed: false, remaining: 0, limit: 3 });
    expect(blocked.retryAfterMs).toBe(HOUR - 3);
  });

  it("tracks each visitor separately", () => {
    const limiter = createRateLimiter(1, HOUR);
    expect(limiter.take("a", 0).allowed).toBe(true);
    expect(limiter.take("a", 1).allowed).toBe(false);
    expect(limiter.take("b", 1).allowed).toBe(true);
  });

  it("frees slots one at a time as the window slides", () => {
    const limiter = createRateLimiter(2, 1000);
    limiter.take("a", 0);
    limiter.take("a", 600);
    expect(limiter.take("a", 900).allowed).toBe(false);
    expect(limiter.take("a", 1000).allowed).toBe(true); // the hit at t=0 expired
    expect(limiter.take("a", 1100).allowed).toBe(false); // t=600 and t=1000 still count
    expect(limiter.take("a", 1600).allowed).toBe(true);
  });

  it("does not count blocked attempts against the visitor", () => {
    const limiter = createRateLimiter(1, 1000);
    limiter.take("a", 0);
    for (let t = 100; t < 1000; t += 100) expect(limiter.take("a", t).allowed).toBe(false);
    expect(limiter.take("a", 1000).allowed).toBe(true);
  });

  it("is switched off by a limit of 0", () => {
    const limiter = createRateLimiter(0, HOUR);
    for (let i = 0; i < 100; i++) expect(limiter.take("a", i).allowed).toBe(true);
  });

  it("keeps memory bounded under a flood of distinct visitors", () => {
    const limiter = createRateLimiter(1, 1000, 50);
    for (let i = 0; i < 500; i++) limiter.take(`ip-${i}`, i);
    // Still functional afterwards.
    expect(limiter.take("fresh", 10_000).allowed).toBe(true);
    expect(limiter.take("fresh", 10_001).allowed).toBe(false);
  });
});

describe("limitFromEnv", () => {
  const prod = { NODE_ENV: "production" } as NodeJS.ProcessEnv;
  const dev = { NODE_ENV: "development" } as NodeJS.ProcessEnv;
  it("uses the default in production and is off in development", () => {
    expect(limitFromEnv(undefined, 10, prod)).toBe(10);
    expect(limitFromEnv(undefined, 10, dev)).toBe(0);
  });
  it("honours an explicit value anywhere, including 0 to disable", () => {
    expect(limitFromEnv("25", 10, prod)).toBe(25);
    expect(limitFromEnv(" 5 ", 10, dev)).toBe(5);
    expect(limitFromEnv("0", 10, prod)).toBe(0);
  });
  it("ignores junk", () => {
    expect(limitFromEnv("lots", 10, prod)).toBe(10);
    expect(limitFromEnv("-3", 10, prod)).toBe(10);
    expect(limitFromEnv("", 10, prod)).toBe(10);
  });
});

describe("formatWait", () => {
  it("reads naturally", () => {
    expect(formatWait(400)).toBe("1 second");
    expect(formatWait(42_000)).toBe("42 seconds");
    expect(formatWait(61_000)).toBe("2 minutes");
    expect(formatWait(60_000)).toBe("1 minute");
    expect(formatWait(59 * 60_000)).toBe("59 minutes");
  });
});

describe("enforceRateLimit", () => {
  const describeIt = (d: { limit: number }) => `limit ${d.limit} reached`;

  it("adds remaining-count headers to allowed responses", () => {
    const limiter = createRateLimiter(2, HOUR);
    const rate = enforceRateLimit(from("1.1.1.1"), limiter, describeIt, 0);
    expect(rate.denied).toBeNull();
    const res = rate.annotate(new Response("ok"));
    expect(res.headers.get("x-ratelimit-limit")).toBe("2");
    expect(res.headers.get("x-ratelimit-remaining")).toBe("1");
  });

  it("returns 429 with Retry-After once the visitor is over the limit", async () => {
    const limiter = createRateLimiter(1, HOUR);
    enforceRateLimit(from("1.1.1.1"), limiter, describeIt, 0);
    const rate = enforceRateLimit(from("1.1.1.1"), limiter, describeIt, 60_000);
    expect(rate.denied?.status).toBe(429);
    expect(rate.denied?.headers.get("retry-after")).toBe("3540");
    expect(await rate.denied!.json()).toEqual({ ok: false, error: { code: "RATE_LIMIT", message: "limit 1 reached" } });
    // Other visitors are unaffected.
    expect(enforceRateLimit(from("2.2.2.2"), limiter, describeIt, 60_000).denied).toBeNull();
  });

  it("uses only the first forwarded address, so appending fake hops does not help", () => {
    const limiter = createRateLimiter(1, HOUR);
    enforceRateLimit(from("1.1.1.1"), limiter, describeIt, 0);
    expect(enforceRateLimit(from("1.1.1.1, 9.9.9.9"), limiter, describeIt, 1).denied?.status).toBe(429);
  });

  it("does nothing when the limiter is off", () => {
    const limiter = createRateLimiter(0, HOUR);
    const rate = enforceRateLimit(from("1.1.1.1"), limiter, describeIt, 0);
    expect(rate.denied).toBeNull();
    expect(rate.annotate(new Response("ok")).headers.get("x-ratelimit-limit")).toBeNull();
  });
});
