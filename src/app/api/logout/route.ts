// Logout API route that clears the active session cookie.
import { handleLogout } from "@/lib/auth";

export const dynamic = "force-dynamic";

export function POST() {
  return handleLogout(process.env.NODE_ENV === "production");
}
