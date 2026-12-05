"use client";

// History rail showing saved request runs and quick actions.

import { formatMs } from "@/lib/format";
import type { HistoryEntry } from "@/lib/history";
import { Icon, MethodBadge, StatusPill } from "./ui";

function pathOf(url: string): { host: string; path: string } {
  try {
    const parsed = new URL(url);
    return { host: parsed.host, path: `${parsed.pathname}${parsed.search}` };
  } catch {
    return { host: "", path: url };
  }
}

function timeAgo(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export default function HistoryRail({
  entries,
  now,
  onSelect,
  onRemove,
  onClear,
}: {
  entries: HistoryEntry[];
  now: number;
  onSelect: (entry: HistoryEntry) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}) {
  return (
    <aside aria-label="History" className="glass flex h-full min-h-0 flex-col rounded-2xl">
      <header className="flex items-center justify-between px-3.5 pt-3.5 pb-2">
        <h2 className="label flex items-center gap-1.5">
          <Icon name="clock" className="h-3.5 w-3.5" /> History
          {entries.length ? <span className="font-mono text-dim/70">{entries.length}</span> : null}
        </h2>
        {entries.length ? (
          <button type="button" className="btn btn-ghost !px-1.5 !py-1 text-[11px]" onClick={onClear}>
            Clear
          </button>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 pb-2">
        {entries.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-dim">
            Every request you or the agent sends shows up here. Click one to reopen it.
          </p>
        ) : (
          entries.map((entry) => {
            const { host, path } = pathOf(entry.request.url);
            return (
              <div key={entry.id} className="group card animate-fade relative">
                <button type="button" className="block w-full p-2.5 text-left" onClick={() => onSelect(entry)}>
                  <span className="flex items-center gap-1.5">
                    <MethodBadge method={entry.request.method} />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs" title={entry.request.url}>
                      {path || "/"}
                    </span>
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${entry.ok ? "bg-pass" : "bg-fail"}`}
                      title={entry.ok ? "passed" : "failed"}
                    />
                  </span>
                  <span className="mt-1.5 flex items-center gap-1.5 text-[11px] text-dim">
                    <span className="min-w-0 flex-1 truncate">{host}</span>
                    {entry.status ? <StatusPill status={entry.status} /> : <span className="text-fail">error</span>}
                  </span>
                  <span className="mt-1 flex items-center justify-between text-[10px] text-dim/80">
                    <span>
                      {entry.source === "agent" ? "agent" : "manual"} · {timeAgo(entry.at, now)}
                    </span>
                    {entry.timeMs != null ? <span className="font-mono">{formatMs(entry.timeMs)}</span> : null}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${entry.request.method} ${entry.request.url} from history`}
                  className="absolute top-1.5 right-1.5 hidden rounded-md bg-ink/90 p-1 text-dim group-focus-within:block group-hover:block hover:text-fail"
                  onClick={() => onRemove(entry.id)}
                >
                  <Icon name="trash" className="h-3 w-3" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
