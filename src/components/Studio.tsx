"use client";

// Top-level studio layout combining workbench and agent panel.

import { useState } from "react";
import { formatBytes, formatMs, prettyBody, toCurl } from "@/lib/format";
import { isJsonText, methodHasBody, requestFromDraft, type Draft, type StudioResult } from "@/lib/session";
import { METHODS, type HttpMethod } from "@/lib/types";
import { CodeView, CopyButton, Icon, StatusPill } from "./ui";

type RequestTab = "headers" | "body";
type ResponseTab = "body" | "headers" | "checks";

export default function Studio({
  draft,
  result,
  sending,
  onChange,
  onSend,
  onCancel,
}: {
  draft: Draft;
  result: StudioResult | null;
  sending: boolean;
  onChange: (draft: Draft) => void;
  onSend: () => void;
  onCancel: () => void;
}) {
  const [requestTab, setRequestTab] = useState<RequestTab>("headers");
  const [responseTab, setResponseTab] = useState<ResponseTab>("body");

  const hasBody = methodHasBody(draft.method);
  const bodyText = draft.body.trim();
  const bodyIsJson = bodyText ? isJsonText(bodyText) : false;
  const filledHeaders = draft.headers.filter((h) => h.key.trim()).length;
  const response = result?.response;
  const checks = result?.assertions ?? [];
  const passedChecks = checks.filter((c) => c.pass).length;
  const activeResponseTab: ResponseTab = responseTab === "checks" && checks.length === 0 ? "body" : responseTab;

  const setHeader = (id: string, patch: { key?: string; value?: string }) =>
    onChange({ ...draft, headers: draft.headers.map((h) => (h.id === id ? { ...h, ...patch } : h)) });

  return (
    <section aria-label="Request Studio" className="glass flex h-full min-h-0 flex-col rounded-2xl">
      <header className="flex items-center justify-between px-4 pt-3.5">
        <h2 className="label flex items-center gap-1.5">
          <Icon name="wrench" className="h-3.5 w-3.5" /> Request Studio
        </h2>
        <CopyButton label="Copy as cURL" getText={() => toCurl(requestFromDraft(draft))} />
      </header>

      <form
        className="flex gap-2 px-4 pt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!sending) onSend();
        }}
      >
        <select
          aria-label="HTTP method"
          value={draft.method}
          className="field !w-auto shrink-0 font-mono font-semibold"
          onChange={(event) => onChange({ ...draft, method: event.target.value as HttpMethod })}
        >
          {METHODS.map((method) => (
            <option key={method} value={method}>
              {method}
            </option>
          ))}
        </select>
        <input
          aria-label="Request URL"
          value={draft.url}
          spellCheck={false}
          autoComplete="off"
          placeholder="https://api.example.com/resource"
          className="field font-mono"
          onChange={(event) => onChange({ ...draft, url: event.target.value })}
        />
        {sending ? (
          <button type="button" className="btn btn-danger" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <button type="submit" className="btn btn-primary" disabled={!draft.url.trim()}>
            Send
          </button>
        )}
      </form>

      <div role="tablist" aria-label="Request" className="mx-4 mt-2 flex border-b border-line">
        <button
          type="button"
          role="tab"
          aria-selected={requestTab === "headers"}
          className="tab"
          onClick={() => setRequestTab("headers")}
        >
          Headers{filledHeaders ? <span className="ml-1 text-ion">{filledHeaders}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={requestTab === "body"}
          className="tab"
          onClick={() => setRequestTab("body")}
        >
          Body{hasBody && bodyText ? <span className="ml-1 text-ion">●</span> : null}
        </button>
      </div>

      <div className="max-h-[34%] shrink-0 overflow-y-auto px-4 py-3">
        {requestTab === "headers" ? (
          <div className="space-y-1.5">
            {draft.headers.map((header) => (
              <div key={header.id} className="flex gap-1.5">
                <input
                  aria-label="Header name"
                  value={header.key}
                  placeholder="Header"
                  spellCheck={false}
                  className="field !w-2/5 font-mono !text-xs"
                  onChange={(event) => setHeader(header.id, { key: event.target.value })}
                />
                <input
                  aria-label="Header value"
                  value={header.value}
                  placeholder="Value"
                  spellCheck={false}
                  className="field font-mono !text-xs"
                  onChange={(event) => setHeader(header.id, { value: event.target.value })}
                />
                <button
                  type="button"
                  aria-label={`Remove header ${header.key || "row"}`}
                  className="btn btn-ghost !px-2"
                  onClick={() => onChange({ ...draft, headers: draft.headers.filter((h) => h.id !== header.id) })}
                >
                  <Icon name="cross" className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn btn-ghost !px-1 text-xs"
              onClick={() =>
                onChange({ ...draft, headers: [...draft.headers, { id: crypto.randomUUID(), key: "", value: "" }] })
              }
            >
              <Icon name="plus" className="h-3.5 w-3.5" /> Add header
            </button>
          </div>
        ) : (
          <div>
            <textarea
              aria-label="Request body"
              value={draft.body}
              rows={6}
              spellCheck={false}
              disabled={!hasBody}
              placeholder={hasBody ? '{\n  "key": "value"\n}' : `${draft.method} requests are sent without a body`}
              className="field resize-y font-mono !text-xs leading-relaxed disabled:opacity-50"
              onChange={(event) => onChange({ ...draft, body: event.target.value })}
            />
            {hasBody && bodyText ? (
              <div className="mt-1.5 flex items-center justify-between text-[11px]">
                <span className={bodyIsJson ? "text-pass" : "text-warn"}>
                  {bodyIsJson ? "Valid JSON — sent as application/json" : "Not valid JSON — sent as plain text"}
                </span>
                {bodyIsJson ? (
                  <button
                    type="button"
                    className="btn btn-ghost !px-1.5 !py-1 text-[11px]"
                    onClick={() => onChange({ ...draft, body: JSON.stringify(JSON.parse(draft.body), null, 2) })}
                  >
                    Format
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col border-t border-line px-4 pt-3 pb-4">
        <div className="flex items-center gap-2">
          <h3 className="label">Response</h3>
          {sending ? (
            <span className="flex items-center gap-1.5 text-xs text-ion">
              <span className="spinner" /> sending…
            </span>
          ) : response ? (
            <>
              <StatusPill status={response.status} statusText={response.statusText} />
              <span className="font-mono text-[11px] text-dim">
                {formatMs(response.timeMs)} · {formatBytes(response.size)}
                {response.truncated ? " (truncated)" : ""}
              </span>
            </>
          ) : null}
        </div>

        {result?.error && !sending ? (
          <p role="alert" className="animate-rise mt-3 rounded-xl border border-fail/30 bg-fail/10 px-3 py-2.5 text-sm text-fail">
            {result.error.message}
          </p>
        ) : null}

        {response && !sending ? (
          <>
            {response.redirects.length ? (
              <p className="mt-2 truncate text-[11px] text-dim" title={response.finalUrl}>
                Followed {response.redirects.length} redirect{response.redirects.length > 1 ? "s" : ""} →{" "}
                <span className="font-mono">{response.finalUrl}</span>
              </p>
            ) : null}
            <div role="tablist" aria-label="Response" className="mt-1 flex items-center border-b border-line">
              <button
                type="button"
                role="tab"
                aria-selected={activeResponseTab === "body"}
                className="tab"
                onClick={() => setResponseTab("body")}
              >
                Body
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeResponseTab === "headers"}
                className="tab"
                onClick={() => setResponseTab("headers")}
              >
                Headers <span className="ml-1 text-dim">{Object.keys(response.headers).length}</span>
              </button>
              {checks.length ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeResponseTab === "checks"}
                  className="tab"
                  onClick={() => setResponseTab("checks")}
                >
                  Checks{" "}
                  <span className={`ml-1 ${passedChecks === checks.length ? "text-pass" : "text-fail"}`}>
                    {passedChecks}/{checks.length}
                  </span>
                </button>
              ) : null}
              <span className="ml-auto">
                <CopyButton getText={() => prettyBody(response.body)} />
              </span>
            </div>

            <div className="animate-fade mt-2 min-h-0 flex-1 overflow-y-auto">
              {activeResponseTab === "body" ? (
                <CodeView text={prettyBody(response.body)} className="min-h-full" />
              ) : activeResponseTab === "headers" ? (
                <dl className="space-y-1 font-mono text-xs">
                  {Object.entries(response.headers).map(([key, value]) => (
                    <div key={key} className="flex gap-2 border-b border-line/60 py-1">
                      <dt className="w-2/5 shrink-0 break-words text-ion">{key}</dt>
                      <dd className="min-w-0 break-words text-fg/90">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <ul className="space-y-1.5">
                  {checks.map((check, i) => (
                    <li key={i} className="card flex items-start gap-2 px-3 py-2 text-xs">
                      <span className={check.pass ? "text-pass" : "text-fail"}>
                        <Icon name={check.pass ? "check" : "cross"} className="h-3.5 w-3.5" />
                      </span>
                      <span className="min-w-0 break-words">
                        {check.label}
                        {check.detail ? <span className="text-fail"> — {check.detail}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : null}

        {!result && !sending ? (
          <div className="grid flex-1 place-items-center text-center text-xs text-dim">
            <p className="max-w-[16rem]">
              Send a request, or open one from the agent or your history to inspect and tweak it here.
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
