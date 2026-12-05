// Agent loop that plans, executes, and summarizes API test runs.
import { evaluateExpectations } from "./assertions";
import { RequestError } from "./errors";
import { executeRequest, type ExecuteOptions } from "./http";
import { formatZodError, toolArgsSchema } from "./schema";
import type { AgentEvent, ApiRequest, ApiResponse, AssertionResult, ChatMessage } from "./types";

export const DEFAULT_MODEL = "openai/gpt-oss-120b";
const MAX_BODY_FOR_MODEL = 3500;

/** The slice of the Groq SDK the agent needs – lets tests pass a fake. */
export interface ChatClient {
  chat: {
    completions: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      create(params: any, options?: { signal?: AbortSignal }): Promise<any>;
    };
  };
}

interface ToolCall {
  id: string;
  function: { name: string; arguments: string };
}

export const SYSTEM_PROMPT = `You are Orbit, an API testing agent. You test HTTP APIs by calling the http_request tool, which really sends the request and returns the real response.

Rules:
- When the user asks you to test, check, call or explore an API, call http_request right away. Never invent or guess a response.
- Give every request a short "name" describing what it verifies.
- Add "expect" assertions whenever the user states or clearly implies an expectation (status code, a field, a value, a speed limit). The app evaluates them and returns pass/fail to you. Use realistic expectations; do not assert things you cannot know.
- JSON paths look like "id", "data.items[0].name" or "[0].title". Use ".length" for array sizes.
- For multi-step flows (create, then read, then delete), run the steps in order and reuse values from earlier responses.
- Pass JSON bodies as objects, not as escaped strings.
- If a request fails, read the error, fix the request if it was your mistake, and retry once. Otherwise report it.
- When finished, reply with a short plain-text summary: what was tested, what passed, what failed and why. No markdown tables. Do not paste whole response bodies.
- If the user is only chatting or asking a question, answer briefly without calling tools.`;

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "http_request",
      description:
        "Send a real HTTP request and get the real response (status, headers, body, timing) plus pass/fail results for any expectations.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Short label for this test step." },
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] },
          url: { type: "string", description: "Absolute http(s) URL." },
          headers: { type: "object", description: "Request headers.", additionalProperties: { type: "string" } },
          body: { description: "Request body: a JSON object/array, or a raw string." },
          expect: {
            type: "object",
            description: "Assertions to evaluate against the response.",
            properties: {
              status: { type: "integer", description: "Exact expected status code." },
              statusIn: { type: "array", items: { type: "integer" }, description: "Any of these status codes." },
              maxTimeMs: { type: "number", description: "Maximum response time in milliseconds." },
              bodyContains: { type: "array", items: { type: "string" } },
              json: {
                type: "array",
                description: "Checks on the JSON body.",
                items: {
                  type: "object",
                  properties: {
                    path: { type: "string" },
                    op: {
                      type: "string",
                      enum: ["exists", "absent", "equals", "contains", "type", "gt", "gte", "lt", "lte", "matches"],
                    },
                    value: { description: "Comparison value (not needed for exists/absent)." },
                  },
                  required: ["path", "op"],
                },
              },
            },
          },
        },
        required: ["method", "url"],
      },
    },
  },
];

/** What the model sees after a request – compact, with long bodies cut. */
export function summarizeForModel(response: ApiResponse, assertions: AssertionResult[]) {
  const text = typeof response.body === "string" ? response.body : JSON.stringify(response.body) ?? "";
  const cut = text.length > MAX_BODY_FOR_MODEL;
  return {
    status: response.status,
    statusText: response.statusText,
    timeMs: response.timeMs,
    contentType: response.headers["content-type"] ?? null,
    location: response.headers["location"] ?? undefined,
    redirects: response.redirects.length ? response.redirects : undefined,
    body: cut ? `${text.slice(0, MAX_BODY_FOR_MODEL)}… [cut, ${text.length} chars total]` : text,
    assertions: assertions.length ? assertions : undefined,
  };
}

function isToolUseFailure(err: unknown): boolean {
  const e = err as { message?: string; error?: unknown; code?: string };
  const haystack = `${e?.code ?? ""} ${e?.message ?? ""} ${JSON.stringify(e?.error ?? "")}`;
  return /tool_use_failed|failed to call a function/i.test(haystack);
}

export interface RunAgentOptions {
  client: ChatClient;
  model?: string;
  messages: ChatMessage[];
  emit: (event: AgentEvent) => void;
  signal?: AbortSignal;
  execute?: (req: ApiRequest, opts?: ExecuteOptions) => Promise<ApiResponse>;
  maxRounds?: number;
  maxSteps?: number;
  newId?: () => string;
}

/**
 * Drives the model ↔ tool loop: the model asks for requests, we send them for
 * real, evaluate the assertions ourselves and hand the facts back.
 * Emits events as it goes. Throws on model/API failures (caller reports them).
 */
export async function runAgent(opts: RunAgentOptions): Promise<void> {
  const {
    client,
    model = DEFAULT_MODEL,
    emit,
    signal,
    execute = executeRequest,
    maxRounds = 8,
    maxSteps = 12,
    newId = () => crypto.randomUUID(),
  } = opts;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const convo: any[] = [{ role: "system", content: SYSTEM_PROMPT }, ...opts.messages];
  let steps = 0;
  let toolFailures = 0;

  for (let round = 0; round < maxRounds; round++) {
    signal?.throwIfAborted();
    const lastChance = round === maxRounds - 1 || steps >= maxSteps;

    let completion;
    try {
      completion = await client.chat.completions.create(
        {
          model,
          messages: convo,
          tools: TOOLS,
          tool_choice: lastChance ? "none" : "auto",
          temperature: 0.2,
          max_completion_tokens: 2048,
        },
        { signal },
      );
    } catch (err) {
      // The model occasionally emits a malformed tool call; one retry usually fixes it.
      if (isToolUseFailure(err) && toolFailures < 2) {
        toolFailures++;
        round--;
        continue;
      }
      throw err;
    }

    const message = completion?.choices?.[0]?.message;
    if (!message) throw new Error("The model returned an empty response.");
    const calls: ToolCall[] = Array.isArray(message.tool_calls) ? message.tool_calls : [];

    if (calls.length === 0) {
      const text = typeof message.content === "string" ? message.content.trim() : "";
      emit({
        type: "message",
        text: text || (steps ? "Finished running the requests above." : "I didn't get a usable answer from the model. Try rephrasing."),
      });
      emit({ type: "done", steps });
      return;
    }

    convo.push({ role: "assistant", content: message.content ?? null, tool_calls: calls });

    for (const call of calls) {
      const reply = (content: unknown) =>
        convo.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(content) });

      if (call.function?.name !== "http_request") {
        reply({ error: `Unknown tool "${call.function?.name}". Only http_request exists.` });
        continue;
      }
      if (steps >= maxSteps) {
        reply({ error: `Step limit of ${maxSteps} reached. Summarise what you have.` });
        continue;
      }

      let raw: unknown;
      try {
        raw = JSON.parse(call.function.arguments || "{}");
      } catch {
        reply({ error: "Arguments were not valid JSON. Call the tool again with valid JSON." });
        continue;
      }
      const parsed = toolArgsSchema.safeParse(raw);
      if (!parsed.success) {
        reply({ error: `Invalid arguments: ${formatZodError(parsed.error)}` });
        continue;
      }

      const { name, expect, ...request } = parsed.data;
      const id = newId();
      steps++;
      emit({
        type: "step_start",
        id,
        name: name?.trim() || `${request.method} ${request.url}`,
        request,
      });

      try {
        const response = await execute(request, { signal });
        const assertions = evaluateExpectations(expect, response);
        emit({ type: "step_result", id, response, assertions });
        reply(summarizeForModel(response, assertions));
      } catch (err) {
        if (!(err instanceof RequestError)) throw err;
        emit({ type: "step_result", id, error: { code: err.code, message: err.message }, assertions: [] });
        if (err.code === "ABORTED") throw err;
        reply({ error: err.message, code: err.code });
      }
    }
  }

  emit({ type: "message", text: `Stopped after ${steps} request${steps === 1 ? "" : "s"} without a final summary.` });
  emit({ type: "done", steps });
}
