// Proxy API route that validates and forwards user API requests safely.
import { requireAuth } from "@/lib/auth";
import { handleProxy } from "@/lib/handlers";
import { createRateLimiter, enforceRateLimit, formatWait, limitFromEnv } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const limiter = createRateLimiter(limitFromEnv(process.env.PROXY_REQUESTS_PER_MINUTE, 30), 60 * 1000);

export async function POST(req: Request) {
  const denied = requireAuth(req);
  if (denied) return denied;

  const rate = enforceRateLimit(
    req,
    limiter,
    (d) => `Too many requests: the limit is ${d.limit} per minute. Try again in ${formatWait(d.retryAfterMs)}.`,
  );
  if (rate.denied) return rate.denied;

  return rate.annotate(await handleProxy(req));
}
