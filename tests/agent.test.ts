// Tests for agent planning/execution behavior.
import { describe, expect, it, vi } from "vitest";
import { runAgent, summarizeForModel, type ChatClient } from "@/lib/agent";
import { RequestError } from "@/lib/errors";
import type { AgentEvent } from "@/lib/types";
import { makeResponse } from "./helpers";

type Reply = { content?: string | null; tool_calls?: unknown[] } | Error;

function fakeClient(...replies: Reply[]) {
  // Snapshot each call: the agent keeps mutating the same messages array.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const calls: any[] = [];
  const client: ChatClient = {
    chat: {
      completions: {
        create: async (params) => {
          calls.push(structuredClone(params));
          const next = replies.shift();
          if (!next) throw new Error("fakeClient: no reply queued");
          if (next instanceof Error) throw next;
          return { choices: [{ message: { role: "assistant", ...next } }] };
        },
      },
    },
  };
  return { client, calls };
}

function toolCall(args: unknown, id = "call_1", name = "http_request") {
  return { id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } };
}

function setup() {
  const events: AgentEvent[] = [];
  let n = 0;
  return { events, emit: (e: AgentEvent) => events.push(e), newId: () => `step-${++n}` };
}

const user = [{ role: "user" as const, content: "test the api" }];

describe("runAgent", () => {
  it("answers directly when the model calls no tool", async () => {
    const { client, calls } = fakeClient({ content: "  Hello!  " });
    const { events, emit } = setup();
    await runAgent({ client, messages: user, emit });

    expect(events).toEqual([
      { type: "message", text: "Hello!" },
      { type: "done", steps: 0 },
    ]);
    expect(calls[0].messages[0].role).toBe("system");
    expect(calls[0].messages[1]).toEqual(user[0]);
    expect(calls[0].tool_choice).toBe("auto");
  });

  it("executes a tool call, evaluates assertions and feeds the result back", async () => {
    const { client, calls } = fakeClient(
      {
        content: null,
        tool_calls: [
          toolCall({
            name: "Fetch item",
            method: "get",
            url: "https://api.test/items/1",
            expect: { status: 200, json: [{ path: "id", op: "equals", value: 2 }] },
          }),
        ],
      },
      { content: "One check failed." },
    );
    const execute = vi.fn(async () => makeResponse());
    const { events, emit, newId } = setup();
    await runAgent({ client, messages: user, emit, execute, newId });

    expect(execute).toHaveBeenCalledWith(
      { method: "GET", url: "https://api.test/items/1", headers: {} },
      expect.anything(),
    );
    expect(events.map((e) => e.type)).toEqual(["step_start", "step_result", "message", "done"]);
    expect(events[0]).toMatchObject({ id: "step-1", name: "Fetch item" });
    expect(events[1]).toMatchObject({
      id: "step-1",
      assertions: [
        { label: "status is 200", pass: true },
        { label: "id equals 2", pass: false, detail: "got 1" },
      ],
    });
    expect(events[3]).toEqual({ type: "done", steps: 1 });

    // Second model call sees the assistant tool call and the tool result.
    const second = calls[1].messages;
    expect(second.at(-2)).toMatchObject({ role: "assistant" });
    expect(second.at(-1)).toMatchObject({ role: "tool", tool_call_id: "call_1" });
    expect(JSON.parse(second.at(-1).content)).toMatchObject({ status: 200, assertions: expect.any(Array) });
  });

  it("names unnamed steps after the request", async () => {
    const { client } = fakeClient(
      { tool_calls: [toolCall({ method: "DELETE", url: "https://api.test/x" })] },
      { content: "done" },
    );
    const { events, emit } = setup();
    await runAgent({ client, messages: user, emit, execute: async () => makeResponse() });
    expect(events[0]).toMatchObject({ name: "DELETE https://api.test/x" });
  });

  it("runs several tool calls from one model turn in order", async () => {
    const { client } = fakeClient(
      {
        tool_calls: [
          toolCall({ method: "GET", url: "https://api.test/a" }, "c1"),
          toolCall({ method: "GET", url: "https://api.test/b" }, "c2"),
        ],
      },
      { content: "both ok" },
    );
    const seen: string[] = [];
    const { events, emit } = setup();
    await runAgent({
      client,
      messages: user,
      emit,
      execute: async (req) => {
        seen.push(req.url);
        return makeResponse();
      },
    });
    expect(seen).toEqual(["https://api.test/a", "https://api.test/b"]);
    expect(events.at(-1)).toEqual({ type: "done", steps: 2 });
  });

  it("reports request failures as step errors and lets the model continue", async () => {
    const { client, calls } = fakeClient(
      { tool_calls: [toolCall({ method: "GET", url: "http://10.0.0.1/" })] },
      { content: "That address is blocked." },
    );
    const { events, emit } = setup();
    await runAgent({
      client,
      messages: user,
      emit,
      execute: async () => {
        throw new RequestError("BLOCKED", "blocked");
      },
    });
    expect(events[1]).toMatchObject({ type: "step_result", error: { code: "BLOCKED", message: "blocked" } });
    expect(JSON.parse(calls[1].messages.at(-1).content)).toEqual({ error: "blocked", code: "BLOCKED" });
    expect(events.at(-2)).toEqual({ type: "message", text: "That address is blocked." });
  });

  it("tells the model about malformed or invalid arguments without emitting a step", async () => {
    const { client, calls } = fakeClient(
      { tool_calls: [toolCall("{not json", "c1")] },
      { tool_calls: [toolCall({ method: "TELEPORT", url: "https://api.test" }, "c2")] },
      { tool_calls: [toolCall({ method: "GET", url: "https://api.test" }, "c3", "rm_rf")] },
      { content: "gave up" },
    );
    const execute = vi.fn();
    const { events, emit } = setup();
    await runAgent({ client, messages: user, emit, execute });

    expect(execute).not.toHaveBeenCalled();
    expect(events.map((e) => e.type)).toEqual(["message", "done"]);
    expect(calls[1].messages.at(-1).content).toMatch(/not valid JSON/);
    expect(calls[2].messages.at(-1).content).toMatch(/Invalid arguments/);
    expect(calls[3].messages.at(-1).content).toMatch(/Unknown tool/);
  });

  it("accepts null headers/expect from the model", async () => {
    const { client } = fakeClient(
      { tool_calls: [toolCall({ method: "GET", url: "https://api.test", headers: null, expect: null, name: null })] },
      { content: "ok" },
    );
    const execute = vi.fn(async () => makeResponse());
    const { events, emit } = setup();
    await runAgent({ client, messages: user, emit, execute });
    expect(execute).toHaveBeenCalledOnce();
    expect(events[1]).toMatchObject({ assertions: [] });
  });

  it("retries when Groq reports a malformed tool call", async () => {
    const failure = Object.assign(new Error("400 Failed to call a function"), {
      status: 400,
      error: { error: { code: "tool_use_failed" } },
    });
    const { client, calls } = fakeClient(failure, { content: "recovered" });
    const { events, emit } = setup();
    await runAgent({ client, messages: user, emit });
    expect(calls).toHaveLength(2);
    expect(events[0]).toEqual({ type: "message", text: "recovered" });
  });

  it("gives up after repeated malformed tool calls", async () => {
    const failure = () => Object.assign(new Error("tool_use_failed"), { status: 400 });
    const { client } = fakeClient(failure(), failure(), failure());
    const { emit } = setup();
    await expect(runAgent({ client, messages: user, emit })).rejects.toThrow(/tool_use_failed/);
  });

  it("propagates other model errors", async () => {
    const { client } = fakeClient(Object.assign(new Error("rate limited"), { status: 429 }));
    const { emit } = setup();
    await expect(runAgent({ client, messages: user, emit })).rejects.toMatchObject({ status: 429 });
  });

  it("forces a final answer on the last round", async () => {
    const call = () => ({ tool_calls: [toolCall({ method: "GET", url: "https://api.test" })] });
    const { client, calls } = fakeClient(call(), call(), { content: "summary" });
    const { events, emit } = setup();
    await runAgent({ client, messages: user, emit, execute: async () => makeResponse(), maxRounds: 3 });
    expect(calls.map((c) => c.tool_choice)).toEqual(["auto", "auto", "none"]);
    expect(events.at(-1)).toEqual({ type: "done", steps: 2 });
  });

  it("enforces the step limit", async () => {
    const { client, calls } = fakeClient(
      {
        tool_calls: [
          toolCall({ method: "GET", url: "https://api.test/1" }, "c1"),
          toolCall({ method: "GET", url: "https://api.test/2" }, "c2"),
        ],
      },
      { content: "limit hit" },
    );
    const execute = vi.fn(async () => makeResponse());
    const { emit } = setup();
    await runAgent({ client, messages: user, emit, execute, maxSteps: 1 });
    expect(execute).toHaveBeenCalledOnce();
    expect(calls[1].messages.at(-1).content).toMatch(/Step limit/);
    expect(calls[1].tool_choice).toBe("none");
  });

  it("always terminates even if the model never stops calling tools", async () => {
    const replies = Array.from({ length: 5 }, () => ({
      tool_calls: [toolCall({ method: "GET", url: "https://api.test" })],
    }));
    const { client } = fakeClient(...replies);
    const { events, emit } = setup();
    await runAgent({ client, messages: user, emit, execute: async () => makeResponse(), maxRounds: 3 });
    expect(events.at(-2)).toMatchObject({ type: "message" });
    expect(events.at(-1)).toMatchObject({ type: "done" });
  });

  it("stops immediately when already aborted", async () => {
    const { client, calls } = fakeClient({ content: "never" });
    const { emit } = setup();
    await expect(
      runAgent({ client, messages: user, emit, signal: AbortSignal.abort() }),
    ).rejects.toBeDefined();
    expect(calls).toHaveLength(0);
  });

  it("falls back to a generic message for empty model output", async () => {
    const { client } = fakeClient({ content: "" });
    const { events, emit } = setup();
    await runAgent({ client, messages: user, emit });
    expect(events[0]).toMatchObject({ type: "message", text: expect.stringMatching(/rephras/i) });
  });
});

describe("summarizeForModel", () => {
  it("cuts long bodies and keeps the essentials", () => {
    const summary = summarizeForModel(makeResponse({ body: "x".repeat(10_000), isJson: false }), []);
    expect(summary.body.length).toBeLessThan(3600);
    expect(summary.body).toMatch(/cut, 10000 chars total/);
    expect(summary.assertions).toBeUndefined();
    expect(summary.status).toBe(200);
  });
});
