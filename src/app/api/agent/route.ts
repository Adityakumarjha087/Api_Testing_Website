import Groq from "groq-sdk";
import { requireAuth } from "@/lib/auth";
import { handleAgent } from "@/lib/handlers";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export function POST(req: Request) {
  const denied = requireAuth(req);
  if (denied) return denied;
  return handleAgent(req, {
    apiKey: process.env.GROQ_API_KEY,
    model: process.env.GROQ_MODEL,
    createClient: (apiKey) => new Groq({ apiKey, maxRetries: 1, timeout: 45_000 }),
  });
}
