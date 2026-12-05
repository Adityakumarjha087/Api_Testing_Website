// Shared test helpers and fixtures.
import type { ApiResponse } from "@/lib/types";

export function makeResponse(overrides: Partial<ApiResponse> = {}): ApiResponse {
  return {
    status: 200,
    statusText: "OK",
    timeMs: 42,
    headers: { "content-type": "application/json" },
    body: { id: 1, title: "hello", tags: ["a", "b"], user: { name: "Ada", age: 36 } },
    isJson: true,
    size: 64,
    truncated: false,
    finalUrl: "https://api.test/items/1",
    redirects: [],
    ...overrides,
  };
}

/** A fetch stand-in that answers from a queue and records every call. */
export function fakeFetch(...responses: Array<Response | Error | (() => Response | Promise<Response>)>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    const next = responses.shift();
    if (!next) throw new Error("fakeFetch: no response queued");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  }) as typeof fetch;
  return { impl, calls };
}

export const publicLookup = async () => ["93.184.216.34"];
