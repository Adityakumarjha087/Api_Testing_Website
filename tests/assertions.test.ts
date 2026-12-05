// Tests for assertion evaluation logic.
import { describe, expect, it } from "vitest";
import { deepEqual, evaluateExpectations, getPath, typeOf } from "@/lib/assertions";
import { makeResponse } from "./helpers";

describe("getPath", () => {
  const data = { a: { b: [{ c: 1 }, { c: 2 }] }, "odd key": true, n: null, s: "abc" };

  it("reads nested properties and indexes", () => {
    expect(getPath(data, "a.b[1].c")).toEqual({ found: true, value: 2 });
    expect(getPath(data, "$.a.b[0].c")).toEqual({ found: true, value: 1 });
    expect(getPath(data, "a.b.0.c")).toEqual({ found: true, value: 1 });
  });
  it("supports quoted keys, negative indexes and length", () => {
    expect(getPath(data, '["odd key"]')).toEqual({ found: true, value: true });
    expect(getPath(data, "a.b[-1].c")).toEqual({ found: true, value: 2 });
    expect(getPath(data, "a.b.length")).toEqual({ found: true, value: 2 });
    expect(getPath(data, "s.length")).toEqual({ found: true, value: 3 });
  });
  it("returns the root for an empty path", () => {
    expect(getPath([1, 2], "$")).toEqual({ found: true, value: [1, 2] });
    expect(getPath([1, 2], "")).toEqual({ found: true, value: [1, 2] });
    expect(getPath([{ id: 7 }], "[0].id")).toEqual({ found: true, value: 7 });
  });
  it("distinguishes a null value from a missing path", () => {
    expect(getPath(data, "n")).toEqual({ found: true, value: null });
    expect(getPath(data, "n.x").found).toBe(false);
    expect(getPath(data, "missing").found).toBe(false);
    expect(getPath(data, "a.b[5]").found).toBe(false);
    expect(getPath(data, "a.b.nope").found).toBe(false);
  });
  it("does not walk the prototype chain", () => {
    expect(getPath({}, "constructor").found).toBe(false);
    expect(getPath({}, "__proto__").found).toBe(false);
    expect(getPath({}, "toString").found).toBe(false);
  });
});

describe("deepEqual / typeOf", () => {
  it("compares structurally", () => {
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual(1, "1")).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
    expect(deepEqual([], {})).toBe(false);
  });
  it("names JSON types", () => {
    expect(typeOf(null)).toBe("null");
    expect(typeOf([])).toBe("array");
    expect(typeOf({})).toBe("object");
    expect(typeOf(1)).toBe("number");
  });
});

describe("evaluateExpectations", () => {
  it("returns nothing when there are no expectations", () => {
    expect(evaluateExpectations(undefined, makeResponse())).toEqual([]);
    expect(evaluateExpectations(null, makeResponse())).toEqual([]);
    expect(evaluateExpectations({}, makeResponse())).toEqual([]);
  });

  it("ignores null fields sent by the model", () => {
    expect(
      evaluateExpectations(
        { status: null, statusIn: null, maxTimeMs: null, bodyContains: null, json: null },
        makeResponse(),
      ),
    ).toEqual([]);
  });

  it("checks status", () => {
    const [ok] = evaluateExpectations({ status: 200 }, makeResponse());
    expect(ok).toEqual({ label: "status is 200", pass: true, detail: undefined });
    const [bad] = evaluateExpectations({ status: 201 }, makeResponse());
    expect(bad.pass).toBe(false);
    expect(bad.detail).toBe("got 200");
  });

  it("checks statusIn and response time", () => {
    const results = evaluateExpectations({ statusIn: [200, 204], maxTimeMs: 10 }, makeResponse({ timeMs: 42 }));
    expect(results.map((r) => r.pass)).toEqual([true, false]);
    expect(results[1].detail).toBe("took 42 ms");
  });

  it("checks bodyContains on text and JSON bodies", () => {
    const text = evaluateExpectations({ bodyContains: ["pong", "nope"] }, makeResponse({ body: "ping pong", isJson: false }));
    expect(text.map((r) => r.pass)).toEqual([true, false]);
    const json = evaluateExpectations({ bodyContains: ['"title":"hello"'] }, makeResponse());
    expect(json[0].pass).toBe(true);
  });

  it.each([
    [{ path: "id", op: "exists" }, true],
    [{ path: "nope", op: "exists" }, false],
    [{ path: "nope", op: "absent" }, true],
    [{ path: "id", op: "absent" }, false],
    [{ path: "id", op: "equals", value: 1 }, true],
    [{ path: "id", op: "equals", value: "1" }, false],
    [{ path: "user", op: "equals", value: { name: "Ada", age: 36 } }, true],
    [{ path: "title", op: "contains", value: "ell" }, true],
    [{ path: "tags", op: "contains", value: "b" }, true],
    [{ path: "tags", op: "contains", value: "z" }, false],
    [{ path: "user", op: "contains", value: "name" }, true],
    [{ path: "tags", op: "type", value: "array" }, true],
    [{ path: "id", op: "type", value: "integer" }, true],
    [{ path: "id", op: "type", value: "string" }, false],
    [{ path: "tags.length", op: "gt", value: 1 }, true],
    [{ path: "tags.length", op: "gte", value: 2 }, true],
    [{ path: "user.age", op: "lt", value: 36 }, false],
    [{ path: "user.age", op: "lte", value: 36 }, true],
    [{ path: "title", op: "gt", value: 1 }, false],
    [{ path: "title", op: "matches", value: "^hel+o$" }, true],
    [{ path: "title", op: "matches", value: "(" }, false],
    [{ path: "nope", op: "equals", value: 1 }, false],
  ] as const)("json check %j → %s", (check, expected) => {
    const [result] = evaluateExpectations({ json: [{ ...check }] }, makeResponse());
    expect(result.pass).toBe(expected);
    expect(result.label).toBeTruthy();
  });

  it("explains failures", () => {
    const [missing] = evaluateExpectations({ json: [{ path: "a.b", op: "equals", value: 1 }] }, makeResponse());
    expect(missing.detail).toBe("path not found");
    const [regex] = evaluateExpectations({ json: [{ path: "title", op: "matches", value: "(" }] }, makeResponse());
    expect(regex.detail).toBe("invalid regular expression");
  });

  it("fails JSON checks when the body is not JSON", () => {
    const [result] = evaluateExpectations(
      { json: [{ path: "id", op: "exists" }] },
      makeResponse({ body: "<html>", isJson: false }),
    );
    expect(result).toMatchObject({ pass: false, detail: "response body is not JSON" });
  });
});
