// Tests for auth token signing and verification.
import { describe, expect, it } from "vitest";
import {
  clientIp,
  createFailureLimiter,
  createToken,
  gatePassword,
  handleLogin,
  handleLogout,
  isAuthorized,
  passwordMatches,
  readCookie,
  requireAuth,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  verifyToken,
} from "@/lib/auth";

const PASSWORD = "correct horse battery";
const NOW = 1_800_000_000_000;
const env = (value?: string) => ({ NODE_ENV: "test", APP_PASSWORD: value }) as NodeJS.ProcessEnv;

function request(cookie?: string, ip?: string) {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  if (ip) headers.set("x-forwarded-for", ip);
  return new Request("http://app.test/api/x", { headers });
}

function login(body: unknown, ip = "1.2.3.4") {
  return new Request("http://app.test/api/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("gatePassword", () => {
  it("is off when unset or blank, on otherwise", () => {
    expect(gatePassword(env())).toBeNull();
    expect(gatePassword(env("   "))).toBeNull();
    expect(gatePassword(env("  secret  "))).toBe("secret");
  });
});

describe("session tokens", () => {
  it("round-trips", () => {
    expect(verifyToken(createToken(PASSWORD, NOW), PASSWORD, NOW)).toBe(true);
  });
  it("expires after the TTL", () => {
    const token = createToken(PASSWORD, NOW);
    expect(verifyToken(token, PASSWORD, NOW + (SESSION_TTL_SECONDS - 1) * 1000)).toBe(true);
    expect(verifyToken(token, PASSWORD, NOW + SESSION_TTL_SECONDS * 1000)).toBe(false);
  });
  it("is invalidated by a password change", () => {
    expect(verifyToken(createToken(PASSWORD, NOW), "new password", NOW)).toBe(false);
  });
  it("rejects a forged later expiry", () => {
    const [expires, signature] = createToken(PASSWORD, NOW).split(".");
    expect(verifyToken(`${Number(expires) + 999999}.${signature}`, PASSWORD, NOW)).toBe(false);
  });
  it.each([null, undefined, "", "abc", "123", "123.zz", "1.2.3", `9999999999.${"0".repeat(64)}`, `x.${"a".repeat(64)}`])(
    "rejects malformed token %j",
    (token) => {
      expect(verifyToken(token, PASSWORD, NOW)).toBe(false);
    },
  );
  it("never contains the password", () => {
    expect(createToken(PASSWORD, NOW)).not.toContain(PASSWORD);
  });
});

describe("passwordMatches / readCookie / clientIp", () => {
  it("compares exactly", () => {
    expect(passwordMatches(PASSWORD, PASSWORD)).toBe(true);
    expect(passwordMatches(PASSWORD + " ", PASSWORD)).toBe(false);
    expect(passwordMatches("", PASSWORD)).toBe(false);
    expect(passwordMatches(PASSWORD.toUpperCase(), PASSWORD)).toBe(false);
  });
  it("finds a cookie among several", () => {
    expect(readCookie("a=1; orbit_session=tok.en; b=2", SESSION_COOKIE)).toBe("tok.en");
    expect(readCookie("xorbit_session=nope", SESSION_COOKIE)).toBeNull();
    expect(readCookie(null, SESSION_COOKIE)).toBeNull();
    expect(readCookie("", SESSION_COOKIE)).toBeNull();
  });
  it("takes the first forwarded address", () => {
    expect(clientIp(request(undefined, "9.9.9.9, 10.0.0.1"))).toBe("9.9.9.9");
    expect(clientIp(request())).toBe("unknown");
  });
});

describe("isAuthorized / requireAuth", () => {
  it("lets everyone in when no password is configured", () => {
    expect(isAuthorized(request(), env())).toBe(true);
    expect(requireAuth(request(), env())).toBeNull();
  });
  it("requires a valid session cookie when a password is set", async () => {
    const token = createToken(PASSWORD, NOW);
    expect(isAuthorized(request(`${SESSION_COOKIE}=${token}`), env(PASSWORD), NOW)).toBe(true);
    expect(isAuthorized(request(), env(PASSWORD), NOW)).toBe(false);
    expect(isAuthorized(request(`${SESSION_COOKIE}=garbage`), env(PASSWORD), NOW)).toBe(false);

    const denied = requireAuth(request(), env(PASSWORD));
    expect(denied?.status).toBe(401);
    expect((await denied!.json()).error.code).toBe("UNAUTHORIZED");
  });
});

describe("failure limiter", () => {
  it("blocks after max failures and recovers after the window", () => {
    const limiter = createFailureLimiter(3, 1000);
    for (let i = 0; i < 3; i++) {
      expect(limiter.isBlocked("ip", i)).toBe(false);
      limiter.fail("ip", i);
    }
    expect(limiter.isBlocked("ip", 10)).toBe(true);
    expect(limiter.isBlocked("other", 10)).toBe(false);
    expect(limiter.isBlocked("ip", 1500)).toBe(false);
  });
  it("can be reset", () => {
    const limiter = createFailureLimiter(1, 1000);
    limiter.fail("ip", 0);
    expect(limiter.isBlocked("ip", 1)).toBe(true);
    limiter.reset("ip");
    expect(limiter.isBlocked("ip", 1)).toBe(false);
  });
});

describe("POST /api/login", () => {
  const deps = () => ({ password: PASSWORD, limiter: createFailureLimiter(3, 60_000), secure: true, now: NOW });

  it("sets a secure, http-only session cookie for the right password", async () => {
    const res = await handleLogin(login({ password: PASSWORD }), deps());
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const token = readCookie(cookie.split(";")[0], SESSION_COOKIE);
    expect(verifyToken(token, PASSWORD, NOW)).toBe(true);
    expect(JSON.stringify(await res.json())).not.toContain(PASSWORD);
  });

  it("omits Secure outside production so local http works", async () => {
    const res = await handleLogin(login({ password: PASSWORD }), { ...deps(), secure: false });
    expect(res.headers.get("set-cookie")).not.toMatch(/Secure/);
  });

  it("rejects a wrong password without setting a cookie", async () => {
    const res = await handleLogin(login({ password: "nope" }), deps());
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect((await res.json()).error.code).toBe("WRONG_PASSWORD");
  });

  it.each([["{bad"], [{}], [{ password: "" }], [{ password: 123 }], [{ password: "x".repeat(501) }]])(
    "rejects bad input %j",
    async (body) => {
      const res = await handleLogin(login(body), deps());
      expect(res.status).toBe(400);
      expect(res.headers.get("set-cookie")).toBeNull();
    },
  );

  it("locks out a client after repeated wrong attempts, even with the right password", async () => {
    const shared = deps();
    for (let i = 0; i < 3; i++) {
      expect((await handleLogin(login({ password: "guess" }), shared)).status).toBe(401);
    }
    const blocked = await handleLogin(login({ password: PASSWORD }), shared);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("set-cookie")).toBeNull();
    // A different client is unaffected.
    expect((await handleLogin(login({ password: PASSWORD }, "5.6.7.8"), shared)).status).toBe(200);
  });

  it("succeeds trivially when the gate is disabled", async () => {
    const res = await handleLogin(login({}), { ...deps(), password: null });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("POST /api/logout", () => {
  it("clears the cookie", () => {
    const cookie = handleLogout(true).headers.get("set-cookie")!;
    expect(cookie).toMatch(new RegExp(`^${SESSION_COOKIE}=;`));
    expect(cookie).toMatch(/Max-Age=0/);
  });
});
