// API route that streams agent planning/execution events via NDJSON.
import Groq from "groq-sdk";
import { requireAuth } from "@/lib/auth";
import { handleAgent } from "@/lib/handlers";
import { createRateLimiter, enforceRateLimit, formatWait, limitFromEnv } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Each run can make several model calls, so this is the limit that protects the Groq quota.
const limiter = createRateLimiter(limitFromEnv(process.env.AGENT_RUNS_PER_HOUR, 10), 60 * 60 * 1000);

export async function POST(req: Request) {
  const denied = requireAuth(req);
  if (denied) return denied;

  const rate = enforceRateLimit(
    req,
    limiter,
    (d) => `You've used all ${d.limit} agent runs for this hour. Try again in ${formatWait(d.retryAfterMs)}. The Request Studio still works.`,
  );
  if (rate.denied) return rate.denied;

  return rate.annotate(
    await handleAgent(req, {
      apiKey: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL,
      createClient: (apiKey) => new Groq({ apiKey, maxRetries: 1, timeout: 45_000 }),
    }),
  );
}
