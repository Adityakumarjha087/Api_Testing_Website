// Session signing and gate-password authentication utilities.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Optional shared-password gate. Set APP_PASSWORD to turn it on; leave it
 * unset (e.g. in local development) and the app is open.
 */
export const SESSION_COOKIE = "orbit_session";
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export function gatePassword(env: NodeJS.ProcessEnv = process.env): string | null {
  const password = env.APP_PASSWORD?.trim();
  return password ? password : null;
}

function sign(password: string, expires: number): string {
  return createHmac("sha256", password).update(`orbit-session-v1:${expires}`).digest("hex");
}

/** Session token: "<expiry>.<hmac>". Changing the password invalidates every session. */
export function createToken(password: string, now: number = Date.now()): string {
  const expires = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
  return `${expires}.${sign(password, expires)}`;
}

export function verifyToken(token: string | null | undefined, password: string, now: number = Date.now()): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [rawExpires, signature] = parts;
  if (!/^\d{1,12}$/.test(rawExpires) || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const expires = Number(rawExpires);
  if (expires * 1000 <= now) return false;
  return timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(sign(password, expires), "hex"));
}

/** Constant-time comparison (hashing first so lengths never leak). */
export function passwordMatches(input: string, password: string): boolean {
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(password).digest();
  return timingSafeEqual(a, b);
}

export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

export function isAuthorized(req: Request, env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): boolean {
  const password = gatePassword(env);
  if (!password) return true;
  return verifyToken(readCookie(req.headers.get("cookie"), SESSION_COOKIE), password, now);
}

/** Returns a 401 response when the request may not proceed, otherwise null. */
export function requireAuth(req: Request, env: NodeJS.ProcessEnv = process.env): Response | null {
  if (isAuthorized(req, env)) return null;
  return Response.json(
    {
      ok: false,
      error: {
        code: "UNAUTHORIZED",
        message: "Your session has expired. Reload the page and enter the password again.",
      },
    },
    { status: 401, headers: { "cache-control": "no-store" } },
  );
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure ? "; Secure" : ""}`;
}

export function clearedCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("x-real-ip")?.trim() || "unknown";
}

export interface FailureLimiter {
  isBlocked(key: string, now?: number): boolean;
  fail(key: string, now?: number): void;
  reset(key: string): void;
}

/**
 * Slows password guessing: after `max` failures inside `windowMs` a client is
 * locked out until the window passes. In-memory, so it is per server instance.
 */
export function createFailureLimiter(max = 5, windowMs = 60_000): FailureLimiter {
  const failures = new Map<string, number[]>();
  const recent = (key: string, now: number) => (failures.get(key) ?? []).filter((at) => now - at < windowMs);
  return {
    isBlocked(key, now = Date.now()) {
      const list = recent(key, now);
      if (list.length) failures.set(key, list);
      else failures.delete(key);
      return list.length >= max;
    },
    fail(key, now = Date.now()) {
      if (failures.size > 5000) failures.clear(); // bound memory under a flood
      failures.set(key, [...recent(key, now), now]);
    },
    reset(key) {
      failures.delete(key);
    },
  };
}

export interface LoginDeps {
  password: string | null;
  limiter: FailureLimiter;
  secure: boolean;
  now?: number;
}

/** POST /api/login – exchanges the shared password for a session cookie. */
export async function handleLogin(req: Request, deps: LoginDeps): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const fail = (status: number, code: string, message: string) =>
    Response.json({ ok: false, error: { code, message } }, { status, headers });

  if (!deps.password) return Response.json({ ok: true }, { headers });

  const ip = clientIp(req);
  if (deps.limiter.isBlocked(ip, deps.now)) {
    return fail(429, "RATE_LIMIT", "Too many wrong attempts. Wait a minute and try again.");
  }

  let supplied: unknown;
  try {
    supplied = ((await req.json()) as { password?: unknown })?.password;
  } catch {
    return fail(400, "BAD_REQUEST", "Body must be JSON.");
  }
  if (typeof supplied !== "string" || !supplied || supplied.length > 500) {
    return fail(400, "BAD_REQUEST", "Enter the password.");
  }

  if (!passwordMatches(supplied, deps.password)) {
    deps.limiter.fail(ip, deps.now);
    return fail(401, "WRONG_PASSWORD", "Wrong password.");
  }

  deps.limiter.reset(ip);
  return Response.json(
    { ok: true },
    { headers: { ...headers, "set-cookie": sessionCookie(createToken(deps.password, deps.now), deps.secure) } },
  );
}

export function handleLogout(secure: boolean): Response {
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store", "set-cookie": clearedCookie(secure) } });
}
