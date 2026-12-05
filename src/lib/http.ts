// Outbound HTTP request builder with timeout and response shaping.
import { RequestError } from "./errors";
import { allowPrivateDefault, assertUrlAllowed, type LookupFn } from "./ssrf";
import type { ApiRequest, ApiResponse, HttpMethod } from "./types";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
export const MAX_REDIRECTS = 5;

/** Hop-by-hop / computed headers the caller must not set. */
const STRIPPED_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "proxy-connection",
]);

const BINARY_TYPE = /^(image|audio|video|font)\/|octet-stream|pdf|zip|gzip|protobuf|wasm/i;

export interface ExecuteOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  allowPrivate?: boolean;
  lookup?: LookupFn;
  timeoutMs?: number;
  maxBytes?: number;
}

/** Accepts "example.com/x" and "localhost:3000/x" as well as full URLs. */
export function parseUrl(input: string): URL {
  let raw = input.trim();
  if (!raw) throw new RequestError("INVALID_URL", "Enter a URL first.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const local = /^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(raw);
    raw = `${local ? "http" : "https"}://${raw}`;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new RequestError("INVALID_URL", `"${input.trim()}" is not a valid URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new RequestError("INVALID_URL", "Only http:// and https:// URLs are supported.");
  }
  return url;
}

export function buildHeaders(input: Record<string, string>): Headers {
  const headers = new Headers();
  for (const [rawKey, value] of Object.entries(input)) {
    const key = rawKey.trim();
    if (!key || STRIPPED_HEADERS.has(key.toLowerCase())) continue;
    try {
      headers.set(key, String(value));
    } catch {
      throw new RequestError("INVALID_HEADER", `Invalid header "${key}".`);
    }
  }
  return headers;
}

/** Serialises the body and fills in a Content-Type when the caller gave none. */
export function buildBody(method: HttpMethod, body: unknown, headers: Headers): string | undefined {
  if (method === "GET" || method === "HEAD") return undefined;
  if (body === undefined || body === null || body === "") return undefined;

  if (typeof body === "string") {
    if (!headers.has("content-type")) {
      let json = false;
      try {
        JSON.parse(body);
        json = true;
      } catch {
        // not JSON – send as plain text
      }
      headers.set("content-type", json ? "application/json" : "text/plain;charset=UTF-8");
    }
    return body;
  }

  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return JSON.stringify(body);
}

async function readCapped(res: Response, maxBytes: number) {
  if (!res.body) return { bytes: new Uint8Array(0), truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      total = maxBytes;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}

function describeNetworkError(err: unknown, host: string): string {
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  switch (cause?.code) {
    case "ECONNREFUSED":
      return `Connection refused by ${host}. Is the server running?`;
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return `Could not resolve host "${host}".`;
    case "ECONNRESET":
    case "UND_ERR_SOCKET":
      return `Connection to ${host} was reset.`;
    case "CERT_HAS_EXPIRED":
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "ERR_TLS_CERT_ALTNAME_INVALID":
      return `TLS certificate problem for ${host} (${cause.code}).`;
    default:
      return `Could not reach ${host}${cause?.code ? ` (${cause.code})` : ""}.`;
  }
}

/**
 * Sends one HTTP request from the server on behalf of the user.
 * Never throws anything but RequestError.
 */
export async function executeRequest(req: ApiRequest, opts: ExecuteOptions = {}): Promise<ApiResponse> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const allowPrivate = opts.allowPrivate ?? allowPrivateDefault();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;

  let current = parseUrl(req.url);
  let method: HttpMethod = req.method;
  const headers = buildHeaders(req.headers ?? {});
  let body = buildBody(method, req.body, headers);

  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const redirects: string[] = [];
  const started = performance.now();

  try {
    let res: Response;
    for (;;) {
      // Re-checked on every hop so a redirect cannot reach a blocked address.
      await assertUrlAllowed(current, { allowPrivate, lookup: opts.lookup });
      res = await fetchImpl(current, { method, headers, body, redirect: "manual", signal });

      const location = res.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(res.status) || !location) break;

      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        break;
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") break;
      if (redirects.length >= MAX_REDIRECTS) {
        throw new RequestError("TOO_MANY_REDIRECTS", `Stopped after ${MAX_REDIRECTS} redirects.`);
      }

      await res.body?.cancel().catch(() => {});
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
        headers.delete("content-type");
      }
      if (next.origin !== current.origin) {
        headers.delete("authorization");
        headers.delete("cookie");
      }
      redirects.push(next.href);
      current = next;
    }

    const { bytes, truncated } = await readCapped(res, maxBytes);
    const timeMs = Math.round(performance.now() - started);
    const contentType = res.headers.get("content-type") ?? "";

    let parsed: unknown;
    let isJson = false;
    if (bytes.byteLength > 0 && BINARY_TYPE.test(contentType)) {
      parsed = `[binary ${contentType.split(";")[0]} · ${bytes.byteLength} bytes]`;
    } else {
      const text = new TextDecoder().decode(bytes);
      parsed = text;
      const trimmed = text.trimStart();
      const looksJson = /json/i.test(contentType) || trimmed.startsWith("{") || trimmed.startsWith("[");
      if (!truncated && looksJson && trimmed) {
        try {
          parsed = JSON.parse(text);
          isJson = true;
        } catch {
          // keep as text
        }
      }
    }

    return {
      status: res.status,
      statusText: res.statusText,
      timeMs,
      headers: Object.fromEntries(res.headers.entries()),
      body: parsed,
      isJson,
      size: bytes.byteLength,
      truncated,
      finalUrl: current.href,
      redirects,
    };
  } catch (err) {
    if (err instanceof RequestError) throw err;
    if (timeout.aborted) {
      throw new RequestError("TIMEOUT", `No response within ${Math.round(timeoutMs / 1000)}s.`);
    }
    if (opts.signal?.aborted) throw new RequestError("ABORTED", "Request cancelled.");
    throw new RequestError("NETWORK", describeNetworkError(err, current.host));
  }
}
