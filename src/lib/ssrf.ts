// SSRF protection utilities for validating outbound target URLs.
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { RequestError } from "./errors";

/**
 * public    – routable internet address
 * private   – loopback / RFC1918 / CGNAT / unique-local: fine for local dev,
 *             blocked when the app is deployed
 * forbidden – link-local (cloud metadata lives here), unspecified, multicast:
 *             never a legitimate API target
 */
export type AddressClass = "public" | "private" | "forbidden";

export type LookupFn = (hostname: string) => Promise<string[]>;

function classifyV4(ip: string): AddressClass {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return "forbidden";
  const [a, b] = p;
  if (a === 0) return "forbidden";
  if (a === 169 && b === 254) return "forbidden";
  if (a >= 224) return "forbidden";
  if (a === 10 || a === 127) return "private";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "private";
  return "public";
}

function classifyV6(raw: string): AddressClass {
  const ip = raw.toLowerCase().split("%")[0];
  if (ip === "::") return "forbidden";
  if (ip === "::1") return "private";

  // IPv4-mapped, dotted (::ffff:127.0.0.1) or hex (::ffff:7f00:1) form.
  const dotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return classifyV4(dotted[1]);
  const hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return classifyV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }

  const first = parseInt(ip.split(":")[0] || "0", 16);
  if ((first & 0xffc0) === 0xfe80) return "forbidden"; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return "forbidden"; // ff00::/8 multicast
  if ((first & 0xfe00) === 0xfc00) return "private"; // fc00::/7 unique-local
  return "public";
}

export function classifyAddress(ip: string): AddressClass {
  const bare = ip.replace(/^\[|\]$/g, "");
  const version = isIP(bare.split("%")[0]);
  if (version === 4) return classifyV4(bare);
  if (version === 6) return classifyV6(bare);
  return "forbidden";
}

const defaultLookup: LookupFn = async (hostname) => {
  const records = await dnsLookup(hostname, { all: true });
  return records.map((r) => r.address);
};

/** Private targets are allowed in development, blocked in production unless opted in. */
export function allowPrivateDefault(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.ALLOW_PRIVATE_NETWORK?.trim().toLowerCase();
  if (flag === "true" || flag === "1") return true;
  if (flag === "false" || flag === "0") return false;
  return env.NODE_ENV !== "production";
}

export interface GuardOptions {
  allowPrivate: boolean;
  lookup?: LookupFn;
}

/** Throws a RequestError when `url` must not be fetched by the server. */
export async function assertUrlAllowed(url: URL, opts: GuardOptions): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new RequestError("INVALID_URL", "Only http:// and https:// URLs are supported.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host) throw new RequestError("INVALID_URL", "The URL has no host.");

  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else if (host === "localhost" || host.endsWith(".localhost")) {
    addresses = ["127.0.0.1"];
  } else {
    try {
      addresses = await (opts.lookup ?? defaultLookup)(host);
    } catch {
      throw new RequestError("NETWORK", `Could not resolve host "${host}".`);
    }
    if (addresses.length === 0) {
      throw new RequestError("NETWORK", `Could not resolve host "${host}".`);
    }
  }

  const classes = addresses.map(classifyAddress);
  if (classes.includes("forbidden")) {
    throw new RequestError("BLOCKED", `Requests to ${host} are blocked (reserved address range).`);
  }
  if (classes.includes("private") && !opts.allowPrivate) {
    throw new RequestError(
      "BLOCKED",
      `Requests to private network address ${host} are blocked on this deployment. Set ALLOW_PRIVATE_NETWORK=true to allow them.`,
    );
  }
}
