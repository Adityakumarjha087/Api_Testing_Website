// Zod schemas for validating agent and request payloads.
import { z } from "zod";
import { JSON_OPS, METHODS } from "./types";

const headerValue = z.union([z.string(), z.number(), z.boolean()]).transform(String);

export const requestSchema = z.object({
  method: z
    .string()
    .transform((m) => m.trim().toUpperCase())
    .pipe(z.enum(METHODS)),
  url: z.string().trim().min(1, "url is required").max(4096),
  // Models sometimes send `null` for "no headers".
  headers: z
    .record(z.string(), headerValue)
    .nullish()
    .transform((h) => h ?? {}),
  body: z.unknown().optional(),
});

const jsonCheckSchema = z.object({
  path: z.string().max(300),
  op: z.enum(JSON_OPS),
  value: z.unknown().optional(),
});

export const expectSchema = z.object({
  status: z.number().int().min(100).max(599).nullish(),
  statusIn: z.array(z.number().int().min(100).max(599)).max(20).nullish(),
  maxTimeMs: z.number().positive().nullish(),
  bodyContains: z.array(z.string().max(500)).max(20).nullish(),
  json: z.array(jsonCheckSchema).max(30).nullish(),
});

/** Arguments of the `http_request` tool the model calls. */
export const toolArgsSchema = requestSchema.extend({
  name: z.string().max(120).nullish(),
  expect: expectSchema.nullish(),
});

/** Body of POST /api/proxy. */
export const proxyBodySchema = requestSchema.extend({
  expect: expectSchema.nullish(),
});

/** Body of POST /api/agent. */
export const agentBodySchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(12000),
      }),
    )
    .min(1)
    .max(60),
});

export function formatZodError(error: z.ZodError): string {
  return error.issues
    .slice(0, 4)
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
}
