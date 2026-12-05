// Tests for HTTP request/response handling utilities.
import { describe, expect, it } from "vitest";
import { buildBody, buildHeaders, executeRequest, parseUrl } from "@/lib/http";
import type { ApiRequest } from "@/lib/types";
import { fakeFetch, publicLookup } from "./helpers";

const base: ApiRequest = { method: "GET", url: "https://api.test/items", headers: {} };
const opts = (impl: typeof fetch) => ({ fetchImpl: impl, lookup: publicLookup, allowPrivate: false });

describe("parseUrl", () => {
  it("adds a scheme when missing", () => {
    expect(parseUrl("api.test/x").href).toBe("https://api.test/x");
    expect(parseUrl("localhost:3000/x").href).toBe("http://localhost:3000/x");
    expect(parseUrl("  https://api.test  ").href).toBe("https://api.test/");
  });
  it("rejects empty, malformed and non-http URLs", () => {
    expect(() => parseUrl("  ")).toThrowError(/Enter a URL/);
    expect(() => parseUrl("http://")).toThrowError(/not a valid URL/);
    expect(() => parseUrl("ftp://host/file")).toThrowError(/Only http/);
  });
});

describe("buildHeaders / buildBody", () => {
  it("drops hop-by-hop and blank headers, keeps the rest", () => {
    const headers = buildHeaders({ Host: "evil", "Content-Length": "5", " ": "x", "X-Token": "abc" });
    expect([...headers.keys()]).toEqual(["x-token"]);
  });
  it("rejects malformed header names", () => {
    expect(() => buildHeaders({ "bad header": "x" })).toThrowError(/Invalid header/);
  });
  it("sends no body for GET/HEAD or empty bodies", () => {
    expect(buildBody("GET", { a: 1 }, new Headers())).toBeUndefined();
    expect(buildBody("HEAD", "x", new Headers())).toBeUndefined();
    expect(buildBody("POST", undefined, new Headers())).toBeUndefined();
    expect(buildBody("POST", "", new Headers())).toBeUndefined();
  });
  it("serialises objects as JSON with a default content type", () => {
    const headers = new Headers();
    expect(buildBody("POST", { a: 1 }, headers)).toBe('{"a":1}');
    expect(headers.get("content-type")).toBe("application/json");
  });
  it("passes strings through and detects JSON vs text", () => {
    const jsonHeaders = new Headers();
    expect(buildBody("PUT", '{"a":1}', jsonHeaders)).toBe('{"a":1}');
    expect(jsonHeaders.get("content-type")).toBe("application/json");
    const textHeaders = new Headers();
    expect(buildBody("PUT", "hello", textHeaders)).toBe("hello");
    expect(textHeaders.get("content-type")).toMatch(/^text\/plain/);
  });
  it("never overrides an explicit content type", () => {
    const headers = new Headers({ "content-type": "application/xml" });
    buildBody("POST", "<a/>", headers);
    expect(headers.get("content-type")).toBe("application/xml");
  });
});

describe("executeRequest", () => {
  it("returns parsed JSON with metadata", async () => {
    const { impl, calls } = fakeFetch(Response.json({ ok: true }, { status: 201, statusText: "Created" }));
    const res = await executeRequest({ ...base, method: "POST", body: { a: 1 } }, opts(impl));

    expect(res).toMatchObject({ status: 201, isJson: true, body: { ok: true }, truncated: false, redirects: [] });
    expect(res.finalUrl).toBe("https://api.test/items");
    expect(res.size).toBeGreaterThan(0);
    expect(res.timeMs).toBeGreaterThanOrEqual(0);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.body).toBe('{"a":1}');
    expect(calls[0].init.redirect).toBe("manual");
  });

  it("returns text bodies as strings", async () => {
    const { impl } = fakeFetch(new Response("plain text", { headers: { "content-type": "text/plain" } }));
    const res = await executeRequest(base, opts(impl));
    expect(res).toMatchObject({ isJson: false, body: "plain text" });
  });

  it("keeps invalid JSON as text instead of failing", async () => {
    const { impl } = fakeFetch(new Response("{oops", { headers: { "content-type": "application/json" } }));
    const res = await executeRequest(base, opts(impl));
    expect(res).toMatchObject({ isJson: false, body: "{oops" });
  });

  it("handles empty bodies (204)", async () => {
    const { impl } = fakeFetch(new Response(null, { status: 204 }));
    const res = await executeRequest({ ...base, method: "DELETE" }, opts(impl));
    expect(res).toMatchObject({ status: 204, body: "", size: 0, isJson: false });
  });

  it("summarises binary bodies instead of decoding them", async () => {
    const { impl } = fakeFetch(new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }));
    const res = await executeRequest(base, opts(impl));
    expect(res.body).toBe("[binary image/png · 3 bytes]");
  });

  it("truncates oversized bodies", async () => {
    const { impl } = fakeFetch(new Response("x".repeat(5000), { headers: { "content-type": "text/plain" } }));
    const res = await executeRequest(base, { ...opts(impl), maxBytes: 1000 });
    expect(res.truncated).toBe(true);
    expect(res.size).toBe(1000);
    expect((res.body as string).length).toBe(1000);
  });

  it("follows redirects and records them", async () => {
    const { impl, calls } = fakeFetch(
      new Response(null, { status: 302, headers: { location: "/v2/items" } }),
      Response.json([1]),
    );
    const res = await executeRequest(base, opts(impl));
    expect(res.status).toBe(200);
    expect(res.redirects).toEqual(["https://api.test/v2/items"]);
    expect(res.finalUrl).toBe("https://api.test/v2/items");
    expect(calls).toHaveLength(2);
  });

  it("turns a redirected POST into a GET and keeps 307 as-is", async () => {
    const first = fakeFetch(new Response(null, { status: 303, headers: { location: "/done" } }), new Response("ok"));
    await executeRequest({ ...base, method: "POST", body: { a: 1 } }, opts(first.impl));
    expect(first.calls[1].init.method).toBe("GET");
    expect(first.calls[1].init.body).toBeUndefined();

    const second = fakeFetch(new Response(null, { status: 307, headers: { location: "/again" } }), new Response("ok"));
    await executeRequest({ ...base, method: "POST", body: { a: 1 } }, opts(second.impl));
    expect(second.calls[1].init.method).toBe("POST");
    expect(second.calls[1].init.body).toBe('{"a":1}');
  });

  it("drops credentials when a redirect changes origin", async () => {
    const { impl, calls } = fakeFetch(
      new Response(null, { status: 302, headers: { location: "https://other.test/" } }),
      new Response("ok"),
    );
    await executeRequest({ ...base, headers: { Authorization: "Bearer secret", "X-Keep": "1" } }, opts(impl));
    const forwarded = calls[1].init.headers as Headers;
    expect(forwarded.has("authorization")).toBe(false);
    expect(forwarded.get("x-keep")).toBe("1");
  });

  it("refuses a redirect into a private address", async () => {
    const { impl, calls } = fakeFetch(
      new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8080/admin" } }),
    );
    await expect(executeRequest(base, opts(impl))).rejects.toMatchObject({ code: "BLOCKED" });
    expect(calls).toHaveLength(1);
  });

  it("stops redirect loops", async () => {
    const loop = () => new Response(null, { status: 302, headers: { location: "/loop" } });
    const { impl } = fakeFetch(loop, loop, loop, loop, loop, loop, loop);
    await expect(executeRequest(base, opts(impl))).rejects.toMatchObject({ code: "TOO_MANY_REDIRECTS" });
  });

  it("returns a 3xx without a Location header as a normal response", async () => {
    const { impl } = fakeFetch(new Response(null, { status: 304 }));
    await expect(executeRequest(base, opts(impl))).resolves.toMatchObject({ status: 304 });
  });

  it("blocks private targets before any network call", async () => {
    const { impl, calls } = fakeFetch();
    await expect(
      executeRequest({ ...base, url: "http://192.168.0.10/admin" }, opts(impl)),
    ).rejects.toMatchObject({ code: "BLOCKED" });
    expect(calls).toHaveLength(0);
  });

  it("maps connection failures to a readable NETWORK error", async () => {
    const error = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const { impl } = fakeFetch(error);
    await expect(executeRequest(base, opts(impl))).rejects.toMatchObject({
      code: "NETWORK",
      message: expect.stringContaining("Connection refused"),
    });
  });

  it("times out slow servers", async () => {
    const hanging = ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      })) as typeof fetch;
    await expect(executeRequest(base, { ...opts(hanging), timeoutMs: 30 })).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("reports user cancellation as ABORTED", async () => {
    const controller = new AbortController();
    const hanging = ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      })) as typeof fetch;
    const pending = executeRequest(base, { ...opts(hanging), signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("rejects invalid URLs", async () => {
    const { impl } = fakeFetch();
    await expect(executeRequest({ ...base, url: "" }, opts(impl))).rejects.toMatchObject({ code: "INVALID_URL" });
    await expect(executeRequest({ ...base, url: "ftp://x/y" }, opts(impl))).rejects.toMatchObject({
      code: "INVALID_URL",
    });
  });
});
