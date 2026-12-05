// Core request handlers shared by API route modules.
import { DEFAULT_MODEL, runAgent, type ChatClient } from "./agent";
import { evaluateExpectations } from "./assertions";
import { RequestError } from "./errors";
import { executeRequest, type ExecuteOptions } from "./http";
import { agentBodySchema, formatZodError, proxyBodySchema } from "./schema";
import type { AgentEvent, ApiRequest, ApiResponse } from "./types";

type Execute = (req: ApiRequest, opts?: ExecuteOptions) => Promise<ApiResponse>;

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

async function readJson(req: Request): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await req.json() };
  } catch {
    return { ok: false };
  }
}

const STATUS_FOR_CODE: Record<string, number> = {
  INVALID_URL: 400,
  INVALID_HEADER: 400,
  BLOCKED: 403,
  TIMEOUT: 504,
  ABORTED: 499,
  NETWORK: 502,
  TOO_MANY_REDIRECTS: 502,
};

/** POST /api/proxy – run one request (and optional assertions) for the manual studio. */
export async function handleProxy(req: Request, deps: { execute?: Execute } = {}): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ ok: false, error: { code: "BAD_REQUEST", message: "Body must be JSON." } }, 400);

  const parsed = proxyBodySchema.safeParse(body.data);
  if (!parsed.success) {
    return json({ ok: false, error: { code: "BAD_REQUEST", message: formatZodError(parsed.error) } }, 400);
  }
  const { expect, ...request } = parsed.data;

  try {
    const response = await (deps.execute ?? executeRequest)(request, { signal: req.signal });
    return json({ ok: true, response, assertions: evaluateExpectations(expect, response) });
  } catch (err) {
    if (err instanceof RequestError) {
      return json({ ok: false, error: { code: err.code, message: err.message } }, STATUS_FOR_CODE[err.code] ?? 502);
    }
    console.error("proxy failed:", err);
    return json({ ok: false, error: { code: "INTERNAL", message: "Unexpected server error." } }, 500);
  }
}

/** Turns SDK / model failures into something a user can act on. */
export function describeAgentError(err: unknown, model: string): { code: string; message: string } {
  if (err instanceof RequestError) return { code: err.code, message: err.message };
  const e = err as { status?: number; name?: string; message?: string };
  if (e?.name === "AbortError" || e?.name === "APIUserAbortError") {
    return { code: "ABORTED", message: "Run cancelled." };
  }
  switch (e?.status) {
    case 401:
      return { code: "AUTH", message: "Groq rejected the API key. Check GROQ_API_KEY in .env.local." };
    case 403:
      return { code: "AUTH", message: `Your Groq key has no access to model "${model}".` };
    case 404:
      return {
        code: "MODEL",
        message: `Groq does not know the model "${model}". Set GROQ_MODEL in .env.local to a current model.`,
      };
    case 413:
      return { code: "TOO_LARGE", message: "The conversation is too long for the model. Start a new session." };
    case 429:
      return { code: "RATE_LIMIT", message: "Groq rate limit reached. Wait a moment and try again." };
  }
  if (typeof e?.status === "number" && e.status >= 500) {
    return { code: "UPSTREAM", message: "Groq is having trouble right now. Try again shortly." };
  }
  if (e?.name === "APIConnectionError" || e?.name === "APIConnectionTimeoutError") {
    return { code: "UPSTREAM", message: "Could not reach Groq. Check your internet connection." };
  }
  return { code: "AGENT", message: e?.message ? `Agent failed: ${e.message}` : "Agent failed unexpectedly." };
}

export interface AgentDeps {
  apiKey?: string;
  model?: string;
  createClient: (apiKey: string) => ChatClient;
  execute?: Execute;
}

/** POST /api/agent – streams AgentEvents as newline-delimited JSON. */
export async function handleAgent(req: Request, deps: AgentDeps): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: { code: "BAD_REQUEST", message: "Body must be JSON." } }, 400);

  const parsed = agentBodySchema.safeParse(body.data);
  if (!parsed.success) {
    return json({ error: { code: "BAD_REQUEST", message: formatZodError(parsed.error) } }, 400);
  }
  const messages = parsed.data.messages;
  if (messages[messages.length - 1].role !== "user") {
    return json({ error: { code: "BAD_REQUEST", message: "The last message must come from the user." } }, 400);
  }

  const apiKey = deps.apiKey?.trim();
  if (!apiKey) {
    return json(
      {
        error: {
          code: "NO_KEY",
          message: "GROQ_API_KEY is not set. Add it to .env.local and restart the dev server.",
        },
      },
      503,
    );
  }

  const model = deps.model?.trim() || DEFAULT_MODEL;
  const client = deps.createClient(apiKey);
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (event: AgentEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          open = false; // client went away
        }
      };
      try {
        await runAgent({ client, model, messages, emit, signal: req.signal, execute: deps.execute });
      } catch (err) {
        const described = describeAgentError(err, model);
        if (described.code !== "ABORTED") console.error("agent failed:", err);
        emit({ type: "error", ...described });
      } finally {
        open = false;
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
