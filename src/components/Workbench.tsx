"use client";

// Manual API workbench for composing and sending HTTP requests.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  addHistory,
  clearHistory,
  getHistory,
  getServerHistory,
  removeHistory,
  subscribeHistory,
  type HistoryEntry,
} from "@/lib/history";
import { readNdjson } from "@/lib/ndjson";
import {
  buildMessages,
  draftFromRequest,
  EMPTY_DRAFT,
  requestFromDraft,
  type Draft,
  type StudioResult,
  type Turn,
} from "@/lib/session";
import { stepPassed, type AgentEvent, type ApiRequest, type Step } from "@/lib/types";
import AgentPanel, { type Health } from "./AgentPanel";
import HistoryRail from "./HistoryRail";
import Scene3D, { type SceneMode } from "./Scene3D";
import Studio from "./Studio";
import ThemeToggle from "./ThemeToggle";
import { Icon } from "./ui";

type View = "agent" | "studio" | "history";

const newId = () => crypto.randomUUID();

export default function Workbench({ locked = false }: { locked?: boolean }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [result, setResult] = useState<StudioResult | null>(null);
  const [sending, setSending] = useState(false);
  const [mode, setMode] = useState<SceneMode>("idle");
  const [view, setView] = useState<View>("agent");
  const [now, setNow] = useState(() => Date.now());
  const [runsLeft, setRunsLeft] = useState<number | null>(null);

  const history = useSyncExternalStore(subscribeHistory, getHistory, getServerHistory);
  const agentAbort = useRef<AbortController | null>(null);
  const studioAbort = useRef<AbortController | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Health | null) => {
        if (!cancelled && data) setHealth(data);
      })
      .catch(() => {});
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      cancelled = true;
      clearInterval(clock);
      agentAbort.current?.abort();
      studioAbort.current?.abort();
      if (settleTimer.current) clearTimeout(settleTimer.current);
    };
  }, []);

  /** Show the outcome colour briefly, then drift back to idle. */
  const settle = useCallback((outcome: SceneMode) => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    setMode(outcome);
    if (outcome === "pass" || outcome === "fail") {
      settleTimer.current = setTimeout(() => setMode("idle"), 4500);
    }
  }, []);

  const record = (source: HistoryEntry["source"], name: string, request: ApiRequest, outcome: StudioResult) => {
    addHistory({
      id: newId(),
      at: Date.now(),
      source,
      name,
      request,
      status: outcome.response?.status ?? null,
      timeMs: outcome.response?.timeMs ?? null,
      ok: stepPassed(outcome),
    });
    setNow(Date.now());
  };

  const runAgent = async (text: string) => {
    if (busy) return;
    const userTurn: Turn = { id: newId(), role: "user", text };
    const answerId = newId();
    const messages = buildMessages([...turns, userTurn]);
    setTurns((prev) => [...prev, userTurn, { id: answerId, role: "assistant", text: "", steps: [], pending: true }]);
    setBusy(true);
    settle("busy");

    const controller = new AbortController();
    agentAbort.current = controller;
    const steps = new Map<string, Step>();
    let failed = false;

    const patch = (update: (turn: Extract<Turn, { role: "assistant" }>) => Turn) =>
      setTurns((prev) => prev.map((turn) => (turn.id === answerId && turn.role === "assistant" ? update(turn) : turn)));

    try {
      const res = await fetch("/api/agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages }),
        signal: controller.signal,
      });
      const remaining = res.headers.get("x-ratelimit-remaining");
      if (remaining !== null && /^\d+$/.test(remaining)) setRunsLeft(Number(remaining));
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error?.message ?? `The server answered with ${res.status}.`);
      }

      for await (const event of readNdjson<AgentEvent>(res.body)) {
        if (event.type === "step_start") {
          const step: Step = { id: event.id, name: event.name, request: event.request, state: "running", assertions: [] };
          steps.set(step.id, step);
          patch((turn) => ({ ...turn, steps: [...turn.steps, step] }));
        } else if (event.type === "step_result") {
          const started = steps.get(event.id);
          if (!started) continue;
          const finished: Step = {
            ...started,
            state: "done",
            response: event.response,
            error: event.error,
            assertions: event.assertions,
          };
          steps.set(finished.id, finished);
          if (!stepPassed(finished)) failed = true;
          patch((turn) => ({ ...turn, steps: turn.steps.map((s) => (s.id === finished.id ? finished : s)) }));
          record("agent", finished.name, finished.request, finished);
        } else if (event.type === "message") {
          patch((turn) => ({ ...turn, text: event.text }));
        } else if (event.type === "error") {
          failed = true;
          patch((turn) => ({ ...turn, error: event.message }));
        }
      }
    } catch (error) {
      failed = true;
      const message = controller.signal.aborted
        ? "Run stopped."
        : error instanceof Error && error.message && !/failed to fetch|load failed|networkerror/i.test(error.message)
          ? error.message
          : "Lost the connection to the server. Is the dev server still running?";
      patch((turn) => ({ ...turn, error: message }));
    } finally {
      // Anything still marked running never got a result (stop / dropped stream).
      patch((turn) => ({
        ...turn,
        pending: false,
        steps: turn.steps.map((s) =>
          s.state === "running" ? { ...s, state: "done", error: { code: "ABORTED", message: "Cancelled before a response arrived." } } : s,
        ),
      }));
      if (agentAbort.current === controller) agentAbort.current = null;
      setBusy(false);
      settle(controller.signal.aborted ? "idle" : failed ? "fail" : steps.size ? "pass" : "idle");
    }
  };

  const sendManual = async () => {
    if (sending) return;
    const request = requestFromDraft(draft);
    if (!request.url) return;

    const controller = new AbortController();
    studioAbort.current = controller;
    setSending(true);
    settle("busy");
    let outcome: StudioResult;

    try {
      const res = await fetch("/api/proxy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => null);
      if (data?.ok && data.response) {
        outcome = { response: data.response, assertions: data.assertions ?? [] };
      } else {
        outcome = {
          error: data?.error ?? { code: "SERVER", message: `The server answered with ${res.status}.` },
          assertions: [],
        };
      }
    } catch {
      outcome = {
        error: controller.signal.aborted
          ? { code: "ABORTED", message: "Request cancelled." }
          : { code: "SERVER", message: "Lost the connection to the server. Is the dev server still running?" },
        assertions: [],
      };
    }

    if (studioAbort.current === controller) studioAbort.current = null;
    setResult(outcome);
    setSending(false);
    if (controller.signal.aborted) {
      settle("idle");
      return;
    }
    const status = outcome.response?.status;
    settle(status && status < 400 ? "pass" : "fail");
    record("manual", `${request.method} ${request.url}`, request, {
      ...outcome,
      // Manual sends have no checks, so judge them by status.
      assertions: status && status >= 400 ? [{ label: "status below 400", pass: false }] : [],
    });
  };

  const openInStudio = (request: ApiRequest, outcome: StudioResult | null) => {
    studioAbort.current?.abort();
    setDraft(draftFromRequest(request, newId));
    setResult(outcome);
    setView("studio");
  };

  const resetSession = () => {
    agentAbort.current?.abort();
    setTurns([]);
    settle("idle");
  };

  const lock = async () => {
    agentAbort.current?.abort();
    studioAbort.current?.abort();
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    window.location.reload();
  };

  const show = (target: View) => (view === target ? "flex" : "hidden");

  return (
    <div className="flex h-dvh flex-col">
      <Scene3D mode={mode} />

      <header className="flex shrink-0 items-center gap-3 px-4 pt-3 pb-2 sm:px-5">
        <div className="flex items-center gap-2.5">
          <span className="relative grid h-8 w-8 place-items-center rounded-xl border border-line bg-raised">
            <span className="absolute h-5 w-5 rounded-full border border-ion/70" />
            <span className="h-1.5 w-1.5 rounded-full bg-volt shadow-[0_0_10px_2px] shadow-volt" />
          </span>
          <div className="leading-none">
            <p className="text-base font-semibold tracking-tight">Orbit</p>
            <p className="mt-1 hidden text-[11px] text-dim sm:block">AI API test lab</p>
          </div>
        </div>

        <div className="ml-auto flex items-center gap-2">
          {health ? (
            <span
              className={`flex items-center gap-2 rounded-full border px-2.5 py-1 text-[11px] ${
                health.groq ? "border-pass/30 bg-pass/10 text-pass" : "border-warn/30 bg-warn/10 text-warn"
              }`}
            >
              <span className="live-dot" />
              <span className="max-w-40 truncate">{health.groq ? `Groq · ${health.model}` : "Groq key missing"}</span>
            </span>
          ) : null}
          {turns.length ? (
            <button type="button" className="btn text-xs" onClick={resetSession}>
              <Icon name="plus" className="h-3.5 w-3.5" /> New session
            </button>
          ) : null}
          {locked ? (
            <button type="button" className="btn text-xs" onClick={lock}>
              Lock
            </button>
          ) : null}
          <ThemeToggle />
        </div>
      </header>

      <main className="grid min-h-0 flex-1 gap-3 px-3 pb-3 sm:px-4 lg:grid-cols-[248px_minmax(0,1fr)_minmax(0,1fr)]">
        <div className={`${show("history")} min-h-0 flex-col lg:flex`}>
          <HistoryRail
            entries={history}
            now={now}
            onSelect={(entry) => openInStudio(entry.request, null)}
            onRemove={removeHistory}
            onClear={clearHistory}
          />
        </div>
        <div className={`${show("agent")} min-h-0 flex-col lg:flex`}>
          <AgentPanel
            turns={turns}
            busy={busy}
            health={health}
            runsLeft={runsLeft}
            onSend={runAgent}
            onStop={() => agentAbort.current?.abort()}
            onOpenStep={(step) =>
              openInStudio(step.request, { response: step.response, error: step.error, assertions: step.assertions })
            }
          />
        </div>
        <div className={`${show("studio")} min-h-0 flex-col lg:flex`}>
          <Studio
            draft={draft}
            result={result}
            sending={sending}
            onChange={setDraft}
            onSend={sendManual}
            onCancel={() => studioAbort.current?.abort()}
          />
        </div>
      </main>

      <nav aria-label="Panels" className="glass mx-3 mb-3 grid shrink-0 grid-cols-3 rounded-2xl p-1 lg:hidden">
        {(
          [
            ["agent", "Agent", "bolt"],
            ["studio", "Studio", "wrench"],
            ["history", "History", "clock"],
          ] as const
        ).map(([key, label, icon]) => (
          <button
            key={key}
            type="button"
            aria-current={view === key ? "page" : undefined}
            onClick={() => setView(key)}
            className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-medium transition-colors ${
              view === key ? "bg-fg/10 text-fg" : "text-dim"
            }`}
          >
            <Icon name={icon} className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
