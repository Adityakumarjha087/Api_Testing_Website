"use client";

// Shared small UI primitives used across Orbit components.

import { useState } from "react";
import { statusTone, tokenizeJson, type Tone } from "@/lib/format";

const METHOD_COLOR: Record<string, string> = {
  GET: "text-ion bg-ion/10 border-ion/25",
  POST: "text-pass bg-pass/10 border-pass/25",
  PUT: "text-warn bg-warn/10 border-warn/25",
  PATCH: "text-volt bg-volt/10 border-volt/25",
  DELETE: "text-fail bg-fail/10 border-fail/25",
};

export function MethodBadge({ method }: { method: string }) {
  return (
    <span
      className={`shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide ${
        METHOD_COLOR[method] ?? "border-line bg-raised text-dim"
      }`}
    >
      {method}
    </span>
  );
}

const TONE_COLOR: Record<Tone, string> = {
  pass: "text-pass bg-pass/10 border-pass/30",
  info: "text-ion bg-ion/10 border-ion/30",
  warn: "text-warn bg-warn/10 border-warn/30",
  fail: "text-fail bg-fail/10 border-fail/30",
  idle: "text-dim bg-raised border-line",
};

export function StatusPill({ status, statusText }: { status: number | null | undefined; statusText?: string }) {
  return (
    <span
      className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${TONE_COLOR[statusTone(status)]}`}
    >
      {status ?? "—"}
      {statusText ? <span className="ml-1 font-normal opacity-80">{statusText}</span> : null}
    </span>
  );
}

const HIGHLIGHT_LIMIT = 150_000;

/** Syntax-coloured body viewer. Falls back to plain text for very large payloads. */
export function CodeView({ text, className = "" }: { text: string; className?: string }) {
  return (
    <pre
      className={`overflow-auto rounded-xl border border-line bg-black/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words ${className}`}
    >
      {text.length === 0 ? (
        <span className="text-dim">(empty body)</span>
      ) : text.length > HIGHLIGHT_LIMIT ? (
        text
      ) : (
        tokenizeJson(text).map((token, i) => (
          <span key={i} className={`tok-${token.kind}`}>
            {token.text}
          </span>
        ))
      )}
    </pre>
  );
}

export function CopyButton({ getText, label = "Copy" }: { getText: () => string; label?: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(getText());
      setState("done");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 1400);
  };
  return (
    <button type="button" className="btn btn-ghost !px-2 !py-1.5 text-xs" onClick={copy}>
      {state === "done" ? "Copied ✓" : state === "failed" ? "Copy failed" : label}
    </button>
  );
}

/** Renders model text with `code` and **bold** – nothing else, so no HTML injection. */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return (
    <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
      {parts.map((part, i) => {
        if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
          return (
            <code key={i} className="rounded bg-white/10 px-1 py-0.5 font-mono text-[0.85em] text-ion">
              {part.slice(1, -1)}
            </code>
          );
        }
        if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
          return (
            <strong key={i} className="font-semibold text-white">
              {part.slice(2, -2)}
            </strong>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </p>
  );
}

export function Icon({ name, className = "h-4 w-4" }: { name: keyof typeof ICONS; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

const ICONS = {
  send: "M5 12h14M13 6l6 6-6 6",
  stop: "M7 7h10v10H7z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  cross: "M6 6l12 12M18 6L6 18",
  plus: "M12 5v14M5 12h14",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  open: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5",
  chevron: "M6 9l6 6 6-6",
  bolt: "M13 2L4 14h7l-1 8 9-12h-7l1-8z",
  clock: "M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z",
  wrench: "M14.5 6.5a4 4 0 00-5.4 5.4L3 18l3 3 6.1-6.1a4 4 0 005.4-5.4L15 12l-3-3 2.5-2.5z",
} as const;
