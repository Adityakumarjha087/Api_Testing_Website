"use client";

// Agent panel UI for prompt input, live steps, and run controls.

import { useEffect, useRef, useState } from "react";
import type { Turn } from "@/lib/session";
import type { Step } from "@/lib/types";
import StepCard from "./StepCard";
import { Icon, RichText } from "./ui";

const SUGGESTIONS = [
  "Smoke test https://jsonplaceholder.typicode.com — list posts, fetch post 1, then create a new post and check it returns 201 with an id",
  "Check that https://api.github.com/users/octocat returns 200 in under 2 seconds, with login equal to octocat and public_repos greater than 0",
  'POST {"hello":"world"} to https://httpbin.org/post and verify the JSON is echoed back',
];

export interface Health {
  groq: boolean;
  model: string;
}

export default function AgentPanel({
  turns,
  busy,
  health,
  runsLeft,
  onSend,
  onStop,
  onOpenStep,
}: {
  turns: Turn[];
  busy: boolean;
  health: Health | null;
  runsLeft: number | null;
  onSend: (text: string) => void;
  onStop: () => void;
  onOpenStep: (step: Step) => void;
}) {
  const [input, setInput] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const empty = turns.length === 0;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns]);

  const resize = (element: HTMLTextAreaElement) => {
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  };

  const submit = () => {
    const text = input.trim();
    if (!text || busy) return;
    onSend(text);
    setInput("");
    if (inputRef.current) inputRef.current.style.height = "auto";
  };

  const pickSuggestion = (text: string) => {
    setInput(text);
    requestAnimationFrame(() => {
      if (!inputRef.current) return;
      inputRef.current.focus();
      resize(inputRef.current);
    });
  };

  return (
    <section
      aria-label="Agent"
      className={`flex h-full min-h-0 flex-col rounded-2xl transition-colors duration-500 ${
        empty ? "border border-transparent" : "glass"
      }`}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4" aria-live="polite">
        {empty ? (
          <div className="flex h-full flex-col justify-end pb-4">
            <div className="animate-rise">
              <p className="label !text-ion">AI API test lab</p>
              <h1 className="mt-2 text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">
                Describe the test.
                <br />
                <span className="bg-gradient-to-r from-ion to-volt bg-clip-text text-transparent">
                  Orbit runs it for real.
                </span>
              </h1>
              <p className="mt-3 max-w-md text-sm text-dim">
                Write what you want checked in plain language. The agent sends the actual HTTP requests, verifies the
                responses and reports what passed.
              </p>
            </div>
            <div className="mt-5 space-y-2">
              {SUGGESTIONS.map((suggestion, i) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => pickSuggestion(suggestion)}
                  style={{ animationDelay: `${120 + i * 70}ms` }}
                  className="card animate-rise flex w-full items-start gap-2.5 bg-panel p-3 text-left text-xs text-dim backdrop-blur-md hover:-translate-y-0.5 hover:text-fg"
                >
                  <Icon name="bolt" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-volt" />
                  <span>{suggestion}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-4 pb-2">
            {turns.map((turn) =>
              turn.role === "user" ? (
                <div key={turn.id} className="animate-rise flex justify-end">
                  <p className="max-w-[88%] rounded-2xl rounded-br-md border border-volt/30 bg-volt/15 px-3.5 py-2.5 text-sm whitespace-pre-wrap break-words">
                    {turn.text}
                  </p>
                </div>
              ) : (
                <div key={turn.id} className="space-y-2.5">
                  {turn.steps.map((step, i) => (
                    <StepCard key={step.id} step={step} index={i} onOpen={onOpenStep} />
                  ))}
                  {turn.pending && !turn.steps.some((s) => s.state === "running") ? (
                    <div className="animate-fade flex items-center gap-2 px-1 text-xs text-dim">
                      <span className="dots" aria-hidden>
                        <span />
                        <span />
                        <span />
                      </span>
                      {turn.steps.length ? "Reading the results…" : "Planning the test…"}
                    </div>
                  ) : null}
                  {turn.text ? (
                    <div className="animate-rise rounded-2xl rounded-tl-md border border-line bg-raised px-3.5 py-3">
                      <p className="label mb-1.5 flex items-center gap-1.5 !text-ion">
                        <Icon name="bolt" className="h-3 w-3" /> Orbit
                      </p>
                      <RichText text={turn.text} />
                    </div>
                  ) : null}
                  {turn.error ? (
                    <p
                      role="alert"
                      className="animate-rise rounded-xl border border-fail/30 bg-fail/10 px-3 py-2 text-sm text-fail"
                    >
                      {turn.error}
                    </p>
                  ) : null}
                </div>
              ),
            )}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <div className="p-3">
        {health && !health.groq ? (
          <p className="mb-2 rounded-xl border border-warn/30 bg-warn/10 px-3 py-2 text-xs text-warn">
            No Groq key found. Add <code className="font-mono">GROQ_API_KEY=…</code> to{" "}
            <code className="font-mono">.env.local</code> and restart the dev server. The Request Studio works without
            it.
          </p>
        ) : null}
        <form
          className="glass flex items-end gap-2 rounded-2xl p-2 focus-within:border-ion/50"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            aria-label="Describe an API test"
            placeholder="e.g. Check that GET https://api.example.com/health returns 200"
            className="max-h-40 min-h-9 flex-1 resize-none bg-transparent px-2 py-2 text-sm placeholder:text-dim/60 focus:outline-none"
            onChange={(event) => {
              setInput(event.target.value);
              resize(event.target);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          {busy ? (
            <button type="button" className="btn btn-danger" onClick={onStop}>
              <Icon name="stop" className="h-3.5 w-3.5" /> Stop
            </button>
          ) : (
            <button type="submit" className="btn btn-primary" disabled={!input.trim()}>
              Run <Icon name="send" className="h-3.5 w-3.5" />
            </button>
          )}
        </form>
        <p className="mt-1.5 px-1 text-[11px] text-dim">
          Enter to run · Shift+Enter for a new line{health?.groq ? ` · ${health.model}` : ""}
          {runsLeft !== null ? (
            <span className={runsLeft === 0 ? "text-warn" : ""}>
              {" "}
              · {runsLeft} run{runsLeft === 1 ? "" : "s"} left this hour
            </span>
          ) : null}
        </p>
      </div>
    </section>
  );
}
