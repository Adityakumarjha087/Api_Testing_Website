// Tests for API handler behavior and error mapping.
import { describe, expect, it, vi } from "vitest";
import type { ChatClient } from "@/lib/agent";
import { RequestError } from "@/lib/errors";
import { describeAgentError, handleAgent, handleProxy } from "@/lib/handlers";
import { readNdjson } from "@/lib/ndjson";
import type { AgentEvent } from "@/lib/types";
import { makeResponse } from "./helpers";

function post(path: string, body: unknown) {
  return new Request(`http://app.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /api/proxy", () => {
  it("runs the request and returns the response with assertions", async () => {
    const execute = vi.fn(async () => makeResponse());
    const res = await handleProxy(
      post("/api/proxy", { method: "get", url: "https://api.test", expect: { status: 200 } }),
      { execute },
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.response.status).toBe(200);
    expect(data.assertions).toEqual([{ label: "status is 200", pass: true }]);
    expect(execute).toHaveBeenCalledWith({ method: "GET", url: "https://api.test", headers: {} }, expect.anything());
  });

  it("rejects non-JSON bodies", async () => {
    const res = await handleProxy(post("/api/proxy", "{nope"));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("BAD_REQUEST");
  });

  it.each([
    [{ url: "https://api.test" }, /method/],
    [{ method: "GET" }, /url/],
    [{ method: "GET", url: "" }, /url/],
    [{ method: "YEET", url: "https://api.test" }, /method/],
    [{ method: "GET", url: "https://api.test", headers: "nope" }, /headers/],
  ])("validates input %j", async (body, pattern) => {
    const execute = vi.fn();
    const res = await handleProxy(post("/api/proxy", body), { execute });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(pattern);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ["BLOCKED", 403],
    ["INVALID_URL", 400],
    ["TIMEOUT", 504],
    ["NETWORK", 502],
  ] as const)("maps %s to HTTP %i", async (code, status) => {
    const res = await handleProxy(post("/api/proxy", { method: "GET", url: "https://api.test" }), {
      execute: async () => {
        throw new RequestError(code, "nope");
      },
    });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ ok: false, error: { code, message: "nope" } });
  });

  it("hides unexpected errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handleProxy(post("/api/proxy", { method: "GET", url: "https://api.test" }), {
      execute: async () => {
        throw new Error("secret stack detail");
      },
    });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
    spy.mockRestore();
  });

  it("really blocks the metadata endpoint end to end", async () => {
    const res = await handleProxy(post("/api/proxy", { method: "GET", url: "http://169.254.169.254/latest" }));
    expect(res.status).toBe(403);
  });
});

describe("POST /api/agent", () => {
  const client = (...contents: string[]): ChatClient => ({
    chat: {
      completions: {
        create: async () => ({ choices: [{ message: { content: contents.shift() } }] }),
      },
    },
  });
  const messages = [{ role: "user", content: "hi" }];

  async function events(res: Response) {
    const out: AgentEvent[] = [];
    for await (const event of readNdjson<AgentEvent>(res.body!)) out.push(event);
    return out;
  }

  it("streams agent events as NDJSON", async () => {
    const res = await handleAgent(post("/api/agent", { messages }), {
      apiKey: "gsk_test",
      createClient: () => client("Hello there"),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/ndjson/);
    expect(await events(res)).toEqual([
      { type: "message", text: "Hello there" },
      { type: "done", steps: 0 },
    ]);
  });

  it("passes the key and model through", async () => {
    const models: string[] = [];
    const createClient = vi.fn(
      (): ChatClient => ({
        chat: {
          completions: {
            create: async (params: { model: string }) => {
              models.push(params.model);
              return { choices: [{ message: { content: "ok" } }] };
            },
          },
        },
      }),
    );
    const res = await handleAgent(post("/api/agent", { messages }), {
      apiKey: "  gsk_test  ",
      model: "custom/model",
      createClient,
    });
    await events(res);
    expect(createClient).toHaveBeenCalledWith("gsk_test");
    expect(models).toEqual(["custom/model"]);
  });

  it("returns 503 with a clear message when the key is missing", async () => {
    const createClient = vi.fn();
    for (const apiKey of [undefined, "", "   "]) {
      const res = await handleAgent(post("/api/agent", { messages }), { apiKey, createClient });
      expect(res.status).toBe(503);
      const data = await res.json();
      expect(data.error.code).toBe("NO_KEY");
      expect(data.error.message).toMatch(/GROQ_API_KEY/);
    }
    expect(createClient).not.toHaveBeenCalled();
  });

  it.each([
    ["{bad", /JSON/],
    [{}, /messages/],
    [{ messages: [] }, /messages/],
    [{ messages: [{ role: "system", content: "x" }] }, /role/],
    [{ messages: [{ role: "user", content: "   " }] }, /content/],
    [{ messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] }, /last message/],
  ])("rejects bad input %j", async (body, pattern) => {
    const res = await handleAgent(post("/api/agent", body), { apiKey: "k", createClient: () => client() });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(pattern);
  });

  it("reports model failures as an error event instead of breaking the stream", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: ChatClient = {
      chat: {
        completions: {
          create: async () => {
            throw Object.assign(new Error("Unauthorized"), { status: 401 });
          },
        },
      },
    };
    const res = await handleAgent(post("/api/agent", { messages }), { apiKey: "bad", createClient: () => failing });
    expect(res.status).toBe(200);
    const out = await events(res);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: "error", code: "AUTH" });
    spy.mockRestore();
  });
});

describe("describeAgentError", () => {
  it.each([
    [{ status: 401 }, "AUTH", /GROQ_API_KEY/],
    [{ status: 404 }, "MODEL", /GROQ_MODEL/],
    [{ status: 429 }, "RATE_LIMIT", /rate limit/i],
    [{ status: 413 }, "TOO_LARGE", /too long/],
    [{ status: 503 }, "UPSTREAM", /Groq/],
    [{ name: "APIConnectionError" }, "UPSTREAM", /reach Groq/],
    [{ name: "AbortError" }, "ABORTED", /cancelled/],
    [{ message: "weird" }, "AGENT", /weird/],
    [null, "AGENT", /unexpectedly/],
  ])("%j → %s", (err, code, pattern) => {
    const described = describeAgentError(err, "some/model");
    expect(described.code).toBe(code);
    expect(described.message).toMatch(pattern);
  });

  it("names the model when it is unknown", () => {
    expect(describeAgentError({ status: 404 }, "old/model").message).toContain("old/model");
  });
});
