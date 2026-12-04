import { requireAuth } from "@/lib/auth";
import { handleProxy } from "@/lib/handlers";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function POST(req: Request) {
  return requireAuth(req) ?? handleProxy(req);
}
