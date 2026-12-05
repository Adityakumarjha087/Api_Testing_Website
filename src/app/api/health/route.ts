// Health check endpoint exposing service status and config flags.
import { DEFAULT_MODEL } from "@/lib/agent";
import { requireAuth } from "@/lib/auth";
import { allowPrivateDefault } from "@/lib/ssrf";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  const denied = requireAuth(req);
  if (denied) return denied;
  return Response.json(
    {
      groq: Boolean(process.env.GROQ_API_KEY?.trim()),
      model: process.env.GROQ_MODEL?.trim() || DEFAULT_MODEL,
      allowPrivate: allowPrivateDefault(),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
