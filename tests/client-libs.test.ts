// Tests for client-side library helpers.
import { beforeEach, describe, expect, it } from "vitest";
import { formatBytes, formatMs, prettyBody, statusTone, summarizeSteps, toCurl, tokenizeJson } from "@/lib/format";
import {
  addHistory,
  clearHistory,
  getHistory,
  HISTORY_KEY,
  HISTORY_LIMIT,
  removeHistory,
  resetHistoryCache,
  subscribeHistory,
  type HistoryEntry,
} from "@/lib/history";
import { readNdjson } from "@/lib/ndjson";
import { stepPassed, type Step } from "@/lib/types";
import { makeResponse } from "./helpers";

function streamOf(...chunks: Array<string | Uint8Array>) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      controller.close();
    },
  });
}

async function collect<T>(stream: ReadableStream<Uint8Array>) {
  const out: T[] = [];
  for await (const value of readNdjson<T>(stream)) out.push(value);
  return out;
}

describe("readNdjson", () => {
  it("parses one value per line", async () => {
    expect(await collect(streamOf('{"a":1}\n{"a":2}\n'))).toEqual([{ a: 1 }, { a: 2 }]);
  });
  it("reassembles lines split across chunks", async () => {
    expect(await collect(streamOf('{"a"', ':1}\n{"b":', "2}\n"))).toEqual([{ a: 1 }, { b: 2 }]);
  });
  it("handles a final line without a newline and skips blank lines", async () => {
    expect(await collect(streamOf('{"a":1}\n\n  \n{"a":2}'))).toEqual([{ a: 1 }, { a: 2 }]);
  });
  it("keeps multi-byte characters split across chunks intact", async () => {
    const bytes = new TextEncoder().encode('{"t":"héllo ✓"}\n');
    expect(await collect(streamOf(bytes.slice(0, 9), bytes.slice(9)))).toEqual([{ t: "héllo ✓" }]);
  });
  it("yields nothing for an empty stream", async () => {
    expect(await collect(streamOf())).toEqual([]);
  });
});

describe("format", () => {
  it("formats sizes and durations", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.00 MB");
    expect(formatMs(87)).toBe("87 ms");
    expect(formatMs(1500)).toBe("1.50 s");
  });
  it("maps status codes to tones", () => {
    expect([null, 200, 204, 301, 404, 500].map(statusTone)).toEqual(["idle", "pass", "pass", "info", "warn", "fail"]);
  });
  it("pretty-prints bodies", () => {
    expect(prettyBody("raw")).toBe("raw");
    expect(prettyBody({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(prettyBody(undefined)).toBe("");
  });

  it("builds a cURL command", () => {
    expect(toCurl({ method: "GET", url: "https://api.test/x", headers: {} })).toBe("curl -X GET 'https://api.test/x'");
    const post = toCurl({
      method: "POST",
      url: "https://api.test/x",
      headers: { Authorization: "Bearer abc" },
      body: { note: "it's fine" },
    });
    expect(post).toContain("-H 'Authorization: Bearer abc'");
    expect(post).toContain("-H 'Content-Type: application/json'");
    expect(post).toContain(`-d '{"note":"it'\\''s fine"}'`);
  });
  it("omits the body for GET and does not duplicate content-type", () => {
    expect(toCurl({ method: "GET", url: "https://a.test", headers: {}, body: { a: 1 } })).not.toContain("-d");
    const curl = toCurl({ method: "PUT", url: "https://a.test", headers: { "content-type": "text/plain" }, body: "hi" });
    expect(curl.match(/content-type/gi)).toHaveLength(1);
  });

  it("tokenises JSON without losing characters", () => {
    const text = JSON.stringify({ name: "a \"quoted\" value", n: -1500.25, ok: true, none: null, list: [1, "x"] }, null, 2);
    const tokens = tokenizeJson(text);
    expect(tokens.map((t) => t.text).join("")).toBe(text);
    expect(tokens.filter((t) => t.kind === "key").map((t) => t.text)).toEqual(['"name"', '"n"', '"ok"', '"none"', '"list"']);
    expect(tokens.find((t) => t.kind === "number")?.text).toBe("-1500.25");
    expect(tokens.filter((t) => t.kind === "literal").map((t) => t.text)).toEqual(["true", "null"]);
    expect(tokens.filter((t) => t.kind === "string").map((t) => t.text)).toContain('"a \\"quoted\\" value"');
  });
  it("tokenises plain text as-is", () => {
    expect(tokenizeJson("<html>").map((t) => t.text).join("")).toBe("<html>");
    expect(tokenizeJson("")).toEqual([]);
  });
});

describe("steps", () => {
  const step = (over: Partial<Step>): Step => ({
    id: "1",
    name: "s",
    request: { method: "GET", url: "https://api.test/a", headers: {} },
    state: "done",
    assertions: [],
    ...over,
  });

  it("decides pass/fail", () => {
    expect(stepPassed(step({ response: makeResponse() }))).toBe(true);
    expect(stepPassed(step({ response: makeResponse(), assertions: [{ label: "x", pass: false }] }))).toBe(false);
    expect(stepPassed(step({ error: { code: "NETWORK", message: "down" } }))).toBe(false);
    expect(stepPassed(step({}))).toBe(false);
  });
  it("summarises steps for the model", () => {
    const text = summarizeSteps([
      step({ response: makeResponse(), assertions: [{ label: "a", pass: true }, { label: "b", pass: false }] }),
      step({ error: { code: "NETWORK", message: "down" } }),
    ]);
    expect(text).toBe("GET https://api.test/a → 200, 1/2 checks passed; GET https://api.test/a → error: down");
  });
});

describe("history store", () => {
  const entry = (id: string, at = 1): HistoryEntry => ({
    id,
    at,
    source: "manual",
    name: id,
    request: { method: "GET", url: `https://api.test/${id}`, headers: {} },
    status: 200,
    timeMs: 10,
    ok: true,
  });

  beforeEach(() => {
    const data = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
      key: () => null,
      length: 0,
    } as Storage;
    resetHistoryCache();
  });

  it("starts empty and returns a stable snapshot", () => {
    expect(getHistory()).toEqual([]);
    expect(getHistory()).toBe(getHistory());
  });
  it("adds newest first, persists and notifies", () => {
    let notified = 0;
    const unsubscribe = subscribeHistory(() => notified++);
    addHistory(entry("a"));
    addHistory(entry("b"));
    expect(getHistory().map((e) => e.id)).toEqual(["b", "a"]);
    expect(notified).toBe(2);
    unsubscribe();
    addHistory(entry("c"));
    expect(notified).toBe(2);

    resetHistoryCache();
    expect(getHistory().map((e) => e.id)).toEqual(["c", "b", "a"]);
  });
  it("replaces an entry with the same id instead of duplicating it", () => {
    addHistory(entry("a"));
    addHistory({ ...entry("a"), status: 500 });
    expect(getHistory()).toHaveLength(1);
    expect(getHistory()[0].status).toBe(500);
  });
  it("caps the list", () => {
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) addHistory(entry(`e${i}`));
    expect(getHistory()).toHaveLength(HISTORY_LIMIT);
    expect(getHistory()[0].id).toBe(`e${HISTORY_LIMIT + 4}`);
  });
  it("removes and clears", () => {
    addHistory(entry("a"));
    addHistory(entry("b"));
    removeHistory("a");
    expect(getHistory().map((e) => e.id)).toEqual(["b"]);
    clearHistory();
    expect(getHistory()).toEqual([]);
    expect(localStorage.getItem(HISTORY_KEY)).toBe("[]");
  });
  it("survives corrupted or foreign data in storage", () => {
    localStorage.setItem(HISTORY_KEY, "{not json");
    expect(getHistory()).toEqual([]);
    resetHistoryCache();
    localStorage.setItem(HISTORY_KEY, JSON.stringify([entry("ok"), { junk: true }, null, "x"]));
    expect(getHistory().map((e) => e.id)).toEqual(["ok"]);
    resetHistoryCache();
    localStorage.setItem(HISTORY_KEY, JSON.stringify({ not: "an array" }));
    expect(getHistory()).toEqual([]);
  });
  it("keeps working when storage throws", () => {
    localStorage.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    expect(() => addHistory(entry("a"))).not.toThrow();
    expect(getHistory().map((e) => e.id)).toEqual(["a"]);
  });
});
