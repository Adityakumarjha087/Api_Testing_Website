// Formatting helpers for durations, bytes, and display values.
import type { ApiRequest, Step } from "./types";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

export type Tone = "pass" | "info" | "warn" | "fail" | "idle";

export function statusTone(status: number | null | undefined): Tone {
  if (!status) return "idle";
  if (status < 300) return "pass";
  if (status < 400) return "info";
  if (status < 500) return "warn";
  return "fail";
}

export function prettyBody(body: unknown): string {
  if (typeof body === "string") return body;
  return JSON.stringify(body, null, 2) ?? "";
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function toCurl(req: ApiRequest): string {
  const parts = [`curl -X ${req.method} ${shellQuote(req.url)}`];
  const headers = { ...req.headers };
  const hasBody =
    req.method !== "GET" && req.method !== "HEAD" && req.body !== undefined && req.body !== null && req.body !== "";
  if (hasBody && typeof req.body !== "string" && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
    headers["Content-Type"] = "application/json";
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.trim()) parts.push(`-H ${shellQuote(`${key}: ${value}`)}`);
  }
  if (hasBody) {
    parts.push(`-d ${shellQuote(typeof req.body === "string" ? req.body : JSON.stringify(req.body))}`);
  }
  return parts.join(" \\\n  ");
}

export type JsonTokenKind = "key" | "string" | "number" | "literal" | "punct";
export interface JsonToken {
  text: string;
  kind: JsonTokenKind;
}

const JSON_TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;

/** Splits JSON-ish text into coloured tokens. Never drops characters. */
export function tokenizeJson(text: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  let last = 0;
  for (const match of text.matchAll(JSON_TOKEN)) {
    const index = match.index;
    if (index > last) tokens.push({ text: text.slice(last, index), kind: "punct" });
    if (match[1] !== undefined) {
      tokens.push({ text: match[1], kind: match[2] ? "key" : "string" });
      if (match[2]) tokens.push({ text: match[2], kind: "punct" });
    } else if (match[3] !== undefined) {
      tokens.push({ text: match[3], kind: "number" });
    } else {
      tokens.push({ text: match[4], kind: "literal" });
    }
    last = index + match[0].length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last), kind: "punct" });
  return tokens;
}

/** One-line recap of executed steps, appended to assistant turns as model context. */
export function summarizeSteps(steps: Step[]): string {
  return steps
    .map((s) => {
      const outcome = s.error ? `error: ${s.error.message}` : s.response ? `${s.response.status}` : "no result";
      const passed = s.assertions.filter((a) => a.pass).length;
      const checks = s.assertions.length ? `, ${passed}/${s.assertions.length} checks passed` : "";
      return `${s.request.method} ${s.request.url} → ${outcome}${checks}`;
    })
    .join("; ");
}
