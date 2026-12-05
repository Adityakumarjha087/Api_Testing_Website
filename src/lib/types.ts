// Shared TypeScript types for requests, responses, and agent events.
export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export type HttpMethod = (typeof METHODS)[number];

export interface ApiRequest {
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  /** A JSON value (sent as JSON) or a raw string (sent as-is). */
  body?: unknown;
}

export interface ApiResponse {
  status: number;
  statusText: string;
  timeMs: number;
  headers: Record<string, string>;
  /** Parsed JSON when `isJson`, otherwise the decoded text. */
  body: unknown;
  isJson: boolean;
  /** Bytes received (capped at the read limit when `truncated`). */
  size: number;
  truncated: boolean;
  finalUrl: string;
  redirects: string[];
}

export const JSON_OPS = [
  "exists",
  "absent",
  "equals",
  "contains",
  "type",
  "gt",
  "gte",
  "lt",
  "lte",
  "matches",
] as const;
export type JsonOp = (typeof JSON_OPS)[number];

export interface JsonCheck {
  path: string;
  op: JsonOp;
  value?: unknown;
}

export interface Expectation {
  status?: number | null;
  statusIn?: number[] | null;
  maxTimeMs?: number | null;
  bodyContains?: string[] | null;
  json?: JsonCheck[] | null;
}

export interface AssertionResult {
  label: string;
  pass: boolean;
  detail?: string;
}

export interface StepError {
  code: string;
  message: string;
}

export interface Step {
  id: string;
  name: string;
  request: ApiRequest;
  state: "running" | "done";
  response?: ApiResponse;
  error?: StepError;
  assertions: AssertionResult[];
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export type AgentEvent =
  | { type: "step_start"; id: string; name: string; request: ApiRequest }
  | {
      type: "step_result";
      id: string;
      response?: ApiResponse;
      error?: StepError;
      assertions: AssertionResult[];
    }
  | { type: "message"; text: string }
  | { type: "error"; code: string; message: string }
  | { type: "done"; steps: number };

/** A step passes when the request completed and every assertion held. */
export function stepPassed(step: Pick<Step, "error" | "assertions" | "response">): boolean {
  if (step.error || !step.response) return false;
  return step.assertions.every((a) => a.pass);
}
