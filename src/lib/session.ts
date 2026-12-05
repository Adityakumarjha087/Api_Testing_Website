// Session cookie parsing/serialization helpers.
import { summarizeSteps } from "./format";
import type { ApiRequest, ApiResponse, AssertionResult, ChatMessage, HttpMethod, Step, StepError } from "./types";
import { METHODS } from "./types";

export type Turn =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; text: string; steps: Step[]; pending: boolean; error?: string };

const MAX_MESSAGES = 24;
const MAX_CHARS = 6000;

/** Converts the visible conversation into the compact history sent to the model. */
export function buildMessages(turns: Turn[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const turn of turns) {
    let content = turn.text.trim();
    if (turn.role === "assistant" && turn.steps.length) {
      content = `${content}\n\n[Requests already run: ${summarizeSteps(turn.steps)}]`.trim();
    }
    if (!content) continue;
    messages.push({ role: turn.role, content: content.slice(0, MAX_CHARS) });
  }
  return messages.slice(-MAX_MESSAGES);
}

export interface HeaderRow {
  id: string;
  key: string;
  value: string;
}

export interface Draft {
  method: HttpMethod;
  url: string;
  headers: HeaderRow[];
  body: string;
}

export interface StudioResult {
  response?: ApiResponse;
  error?: StepError;
  assertions: AssertionResult[];
}

export const EMPTY_DRAFT: Draft = { method: "GET", url: "", headers: [], body: "" };

export function draftFromRequest(request: ApiRequest, newId: () => string): Draft {
  const method = (METHODS as readonly string[]).includes(request.method) ? request.method : "GET";
  const body =
    request.body === undefined || request.body === null
      ? ""
      : typeof request.body === "string"
        ? request.body
        : JSON.stringify(request.body, null, 2);
  return {
    method,
    url: request.url,
    headers: Object.entries(request.headers ?? {}).map(([key, value]) => ({ id: newId(), key, value: String(value) })),
    body,
  };
}

export function requestFromDraft(draft: Draft): ApiRequest {
  const headers: Record<string, string> = {};
  for (const row of draft.headers) {
    const key = row.key.trim();
    if (key) headers[key] = row.value;
  }
  const request: ApiRequest = { method: draft.method, url: draft.url.trim(), headers };
  if (methodHasBody(draft.method) && draft.body.trim()) request.body = draft.body;
  return request;
}

export function methodHasBody(method: HttpMethod): boolean {
  return method !== "GET" && method !== "HEAD";
}

export function isJsonText(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
