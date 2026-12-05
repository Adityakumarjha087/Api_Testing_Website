"use client";

// Step card component displaying a single agent execution step.

import { useState } from "react";
import { formatBytes, formatMs, prettyBody } from "@/lib/format";
import { stepPassed, type Step } from "@/lib/types";
import { CodeView, Icon, MethodBadge, StatusPill } from "./ui";

export default function StepCard({ step, index, onOpen }: { step: Step; index: number; onOpen: (step: Step) => void }) {
  const [expanded, setExpanded] = useState(false);
  const running = step.state === "running";
  const passed = !running && stepPassed(step);
  const failedChecks = step.assertions.filter((a) => !a.pass).length;

  return (
    <article className={`card animate-rise p-3 ${running ? "card-live" : ""}`}>
      <header className="flex items-center gap-2">
        <span
          className={`grid h-5 w-5 shrink-0 place-items-center rounded-full ${
            running ? "" : passed ? "bg-pass/15 text-pass" : "bg-fail/15 text-fail"
          }`}
        >
          {running ? (
            <span className="spinner" />
          ) : (
            <Icon name={passed ? "check" : "cross"} className="h-3 w-3" />
          )}
        </span>
        <span className="font-mono text-[10px] text-dim">{String(index + 1).padStart(2, "0")}</span>
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium" title={step.name}>
          {step.name}
        </h3>
        {step.response ? (
          <>
            <span className="hidden font-mono text-[11px] text-dim sm:inline">
              {formatMs(step.response.timeMs)} · {formatBytes(step.response.size)}
            </span>
            <StatusPill status={step.response.status} />
          </>
        ) : running ? (
          <span className="text-[11px] text-ion">sending…</span>
        ) : null}
      </header>

      <div className="mt-2 flex items-center gap-2">
        <MethodBadge method={step.request.method} />
        <span className="min-w-0 truncate font-mono text-xs text-dim" title={step.request.url}>
          {step.request.url}
        </span>
      </div>

      {step.error ? (
        <p className="mt-2 rounded-lg border border-fail/25 bg-fail/10 px-2.5 py-1.5 text-xs text-fail">
          {step.error.message}
        </p>
      ) : null}

      {step.assertions.length > 0 ? (
        <ul className="mt-2.5 space-y-1">
          {step.assertions.map((assertion, i) => (
            <li key={i} className="flex items-start gap-2 text-xs">
              <span className={`mt-px ${assertion.pass ? "text-pass" : "text-fail"}`}>
                <Icon name={assertion.pass ? "check" : "cross"} className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 break-words">
                <span className={assertion.pass ? "text-fg/90" : "text-fg"}>{assertion.label}</span>
                {assertion.detail ? <span className="text-fail"> — {assertion.detail}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {!running ? (
        <footer className="mt-2.5 flex items-center gap-1 border-t border-line pt-2">
          {step.assertions.length > 0 ? (
            <span className={`mr-auto text-[11px] font-medium ${failedChecks ? "text-fail" : "text-pass"}`}>
              {step.assertions.length - failedChecks}/{step.assertions.length} checks passed
            </span>
          ) : (
            <span className="mr-auto text-[11px] text-dim">no checks</span>
          )}
          {step.response ? (
            <button
              type="button"
              className="btn btn-ghost !px-2 !py-1.5 text-xs"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              Response
              <Icon name="chevron" className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`} />
            </button>
          ) : null}
          <button type="button" className="btn btn-ghost !px-2 !py-1.5 text-xs" onClick={() => onOpen(step)}>
            <Icon name="open" className="h-3 w-3" />
            Open in Studio
          </button>
        </footer>
      ) : null}

      {expanded && step.response ? (
        <CodeView text={prettyBody(step.response.body)} className="animate-fade mt-2 max-h-64" />
      ) : null}
    </article>
  );
}
