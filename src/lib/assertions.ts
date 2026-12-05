// Assertion evaluation helpers for validating API responses.
import type { ApiResponse, AssertionResult, Expectation, JsonCheck } from "./types";

export interface PathResult {
  found: boolean;
  value: unknown;
}

/** Resolves paths like `data.items[0].id`, `$.user.name`, `[2].title`, `items.length`. */
export function getPath(root: unknown, path: string): PathResult {
  const cleaned = path.trim().replace(/^\$/, "");
  const tokens: string[] = [];
  const re = /\[\s*(?:"([^"]*)"|'([^']*)'|(-?\d+))\s*\]|([^.[\]]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned))) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? match[4]);
  }

  let current: unknown = root;
  for (const token of tokens) {
    if (Array.isArray(current)) {
      if (token === "length") {
        current = current.length;
        continue;
      }
      const index = Number(token);
      if (!Number.isInteger(index)) return { found: false, value: undefined };
      const resolved = index < 0 ? current.length + index : index;
      if (resolved < 0 || resolved >= current.length) return { found: false, value: undefined };
      current = current[resolved];
    } else if (typeof current === "string" && token === "length") {
      current = current.length;
    } else if (current !== null && typeof current === "object") {
      if (!Object.hasOwn(current, token)) return { found: false, value: undefined };
      current = (current as Record<string, unknown>)[token];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: current };
}

export function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeOf(a) !== typeOf(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return (
      ka.length === kb.length &&
      ka.every(
        (k) =>
          Object.hasOwn(b, k) &&
          deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
      )
    );
  }
  return false;
}

function show(value: unknown): string {
  if (value === undefined) return "undefined";
  const text = typeof value === "string" ? JSON.stringify(value) : JSON.stringify(value) ?? String(value);
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}

function checkJson(check: JsonCheck, body: unknown): AssertionResult {
  const path = check.path.trim() || "$";
  const { found, value } = getPath(body, check.path);
  const expected = check.value;
  const missing = (label: string): AssertionResult => ({ label, pass: false, detail: "path not found" });

  switch (check.op) {
    case "exists":
      return { label: `${path} exists`, pass: found, detail: found ? undefined : "path not found" };
    case "absent":
      return { label: `${path} is absent`, pass: !found, detail: found ? `got ${show(value)}` : undefined };
    case "equals": {
      const label = `${path} equals ${show(expected)}`;
      if (!found) return missing(label);
      const pass = deepEqual(value, expected);
      return { label, pass, detail: pass ? undefined : `got ${show(value)}` };
    }
    case "contains": {
      const label = `${path} contains ${show(expected)}`;
      if (!found) return missing(label);
      let pass = false;
      if (typeof value === "string") pass = value.includes(String(expected));
      else if (Array.isArray(value)) pass = value.some((v) => deepEqual(v, expected));
      else if (value && typeof value === "object") pass = Object.hasOwn(value, String(expected));
      return { label, pass, detail: pass ? undefined : `got ${show(value)}` };
    }
    case "type": {
      const label = `${path} is of type ${String(expected)}`;
      if (!found) return missing(label);
      const actual = typeOf(value);
      const wanted = String(expected).toLowerCase();
      const pass = actual === wanted || (wanted === "integer" && Number.isInteger(value));
      return { label, pass, detail: pass ? undefined : `got ${actual}` };
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const symbol = { gt: ">", gte: "≥", lt: "<", lte: "≤" }[check.op];
      const label = `${path} ${symbol} ${show(expected)}`;
      if (!found) return missing(label);
      if (typeof value !== "number" || typeof expected !== "number") {
        return { label, pass: false, detail: `cannot compare ${typeOf(value)} with ${typeOf(expected)}` };
      }
      const pass =
        check.op === "gt"
          ? value > expected
          : check.op === "gte"
            ? value >= expected
            : check.op === "lt"
              ? value < expected
              : value <= expected;
      return { label, pass, detail: pass ? undefined : `got ${value}` };
    }
    case "matches": {
      const label = `${path} matches /${String(expected)}/`;
      if (!found) return missing(label);
      let regex: RegExp;
      try {
        regex = new RegExp(String(expected));
      } catch {
        return { label, pass: false, detail: "invalid regular expression" };
      }
      const pass = regex.test(typeof value === "string" ? value : JSON.stringify(value));
      return { label, pass, detail: pass ? undefined : `got ${show(value)}` };
    }
  }
}

/** Runs every expectation against a response. Deterministic – no AI involved. */
export function evaluateExpectations(
  expect: Expectation | null | undefined,
  response: ApiResponse,
): AssertionResult[] {
  if (!expect) return [];
  const results: AssertionResult[] = [];

  if (expect.status != null) {
    const pass = response.status === expect.status;
    results.push({
      label: `status is ${expect.status}`,
      pass,
      detail: pass ? undefined : `got ${response.status}`,
    });
  }
  if (expect.statusIn?.length) {
    const pass = expect.statusIn.includes(response.status);
    results.push({
      label: `status is one of ${expect.statusIn.join(", ")}`,
      pass,
      detail: pass ? undefined : `got ${response.status}`,
    });
  }
  if (expect.maxTimeMs != null) {
    const pass = response.timeMs <= expect.maxTimeMs;
    results.push({
      label: `responds within ${expect.maxTimeMs} ms`,
      pass,
      detail: pass ? undefined : `took ${response.timeMs} ms`,
    });
  }
  if (expect.bodyContains?.length) {
    const text = typeof response.body === "string" ? response.body : JSON.stringify(response.body) ?? "";
    for (const needle of expect.bodyContains) {
      const pass = text.includes(needle);
      results.push({
        label: `body contains ${show(needle)}`,
        pass,
        detail: pass ? undefined : "not found in body",
      });
    }
  }
  if (expect.json?.length) {
    for (const check of expect.json) {
      if (!response.isJson) {
        results.push({
          label: `${check.path || "$"} ${check.op}`,
          pass: false,
          detail: "response body is not JSON",
        });
      } else {
        results.push(checkJson(check, response.body));
      }
    }
  }
  return results;
}
