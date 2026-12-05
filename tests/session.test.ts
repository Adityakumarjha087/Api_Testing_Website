// Tests for session cookie utilities.
import { describe, expect, it } from "vitest";
import { buildMessages, draftFromRequest, isJsonText, requestFromDraft, type Turn } from "@/lib/session";
import { makeResponse } from "./helpers";

const ids = () => {
  let n = 0;
  return () => `h${++n}`;
};

describe("buildMessages", () => {
  it("maps turns to chat messages and appends a recap of executed steps", () => {
    const turns: Turn[] = [
      { id: "1", role: "user", text: " test it " },
      {
        id: "2",
        role: "assistant",
        text: "All good.",
        pending: false,
        steps: [
          {
            id: "s",
            name: "get",
            state: "done",
            request: { method: "GET", url: "https://api.test/a", headers: {} },
            response: makeResponse(),
            assertions: [{ label: "x", pass: true }],
          },
        ],
      },
      { id: "3", role: "user", text: "now delete it" },
    ];
    expect(buildMessages(turns)).toEqual([
      { role: "user", content: "test it" },
      {
        role: "assistant",
        content: "All good.\n\n[Requests already run: GET https://api.test/a → 200, 1/1 checks passed]",
      },
      { role: "user", content: "now delete it" },
    ]);
  });

  it("drops empty turns (failed or still-pending answers)", () => {
    const turns: Turn[] = [
      { id: "1", role: "user", text: "hi" },
      { id: "2", role: "assistant", text: "", steps: [], pending: false, error: "boom" },
      { id: "3", role: "user", text: "again" },
    ];
    expect(buildMessages(turns).map((m) => m.role)).toEqual(["user", "user"]);
  });

  it("keeps only the most recent messages and caps their length", () => {
    const turns: Turn[] = Array.from({ length: 40 }, (_, i) => ({ id: `${i}`, role: "user", text: `m${i}` }));
    turns.push({ id: "big", role: "user", text: "x".repeat(20_000) });
    const messages = buildMessages(turns);
    expect(messages).toHaveLength(24);
    expect(messages.at(-1)!.content).toHaveLength(6000);
    expect(messages[0].content).toBe("m17");
  });
});

describe("draft ↔ request", () => {
  it("turns a request into an editable draft", () => {
    const draft = draftFromRequest(
      { method: "POST", url: "https://api.test", headers: { A: "1", B: "2" }, body: { x: 1 } },
      ids(),
    );
    expect(draft).toEqual({
      method: "POST",
      url: "https://api.test",
      headers: [
        { id: "h1", key: "A", value: "1" },
        { id: "h2", key: "B", value: "2" },
      ],
      body: '{\n  "x": 1\n}',
    });
  });
  it("keeps string bodies verbatim and treats missing bodies as empty", () => {
    expect(draftFromRequest({ method: "PUT", url: "u", headers: {}, body: "raw" }, ids()).body).toBe("raw");
    expect(draftFromRequest({ method: "GET", url: "u", headers: {} }, ids()).body).toBe("");
    expect(draftFromRequest({ method: "GET", url: "u", headers: {}, body: null }, ids()).body).toBe("");
  });
  it("falls back to GET for unknown methods from old history", () => {
    // @ts-expect-error – simulating stale data from localStorage
    expect(draftFromRequest({ method: "BREW", url: "u", headers: {} }, ids()).method).toBe("GET");
  });

  it("builds a request, skipping blank header rows", () => {
    const request = requestFromDraft({
      method: "POST",
      url: "  https://api.test  ",
      headers: [
        { id: "1", key: " X-A ", value: "1" },
        { id: "2", key: "", value: "ignored" },
      ],
      body: '{"a":1}',
    });
    expect(request).toEqual({ method: "POST", url: "https://api.test", headers: { "X-A": "1" }, body: '{"a":1}' });
  });
  it("omits the body for GET/HEAD and for blank bodies", () => {
    const draft = { url: "u", headers: [], body: '{"a":1}' };
    expect(requestFromDraft({ ...draft, method: "GET" })).not.toHaveProperty("body");
    expect(requestFromDraft({ ...draft, method: "HEAD" })).not.toHaveProperty("body");
    expect(requestFromDraft({ ...draft, method: "POST", body: "   " })).not.toHaveProperty("body");
  });
  it("round-trips", () => {
    const original = { method: "PATCH" as const, url: "https://api.test/1", headers: { A: "b" }, body: "plain" };
    expect(requestFromDraft(draftFromRequest(original, ids()))).toEqual(original);
  });
  it("detects JSON text", () => {
    expect(isJsonText('{"a":1}')).toBe(true);
    expect(isJsonText("{a:1}")).toBe(false);
  });
});
