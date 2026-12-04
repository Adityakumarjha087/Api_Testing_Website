import { createFailureLimiter, gatePassword, handleLogin } from "@/lib/auth";

export const dynamic = "force-dynamic";

const limiter = createFailureLimiter();

export function POST(req: Request) {
  return handleLogin(req, {
    password: gatePassword(),
    limiter,
    secure: process.env.NODE_ENV === "production",
  });
}
