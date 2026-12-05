// Local/server history storage and subscription utilities.
import type { ApiRequest } from "./types";

export interface HistoryEntry {
  id: string;
  at: number;
  source: "agent" | "manual";
  name: string;
  request: ApiRequest;
  status: number | null;
  timeMs: number | null;
  ok: boolean;
}

export const HISTORY_KEY = "orbit.history.v1";
export const HISTORY_LIMIT = 60;

const EMPTY: HistoryEntry[] = [];
let cache: HistoryEntry[] | null = null;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function isEntry(value: unknown): value is HistoryEntry {
  const v = value as HistoryEntry;
  return (
    !!v &&
    typeof v === "object" &&
    typeof v.id === "string" &&
    typeof v.at === "number" &&
    !!v.request &&
    typeof v.request.url === "string" &&
    typeof v.request.method === "string"
  );
}

function load(): HistoryEntry[] {
  const raw = storage()?.getItem(HISTORY_KEY);
  if (!raw) return EMPTY;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isEntry).slice(0, HISTORY_LIMIT) : EMPTY;
  } catch {
    return EMPTY; // corrupted storage must not break the app
  }
}

function commit(next: HistoryEntry[]) {
  cache = next;
  try {
    storage()?.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // quota exceeded / private mode – keep the in-memory copy
  }
  listeners.forEach((listener) => listener());
}

export function getHistory(): HistoryEntry[] {
  if (cache === null) cache = load();
  return cache;
}

export function getServerHistory(): HistoryEntry[] {
  return EMPTY;
}

export function subscribeHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function addHistory(entry: HistoryEntry) {
  commit([entry, ...getHistory().filter((e) => e.id !== entry.id)].slice(0, HISTORY_LIMIT));
}

export function removeHistory(id: string) {
  commit(getHistory().filter((e) => e.id !== id));
}

export function clearHistory() {
  commit([]);
}

/** Test helper: forget the in-memory copy so the next read hits storage. */
export function resetHistoryCache() {
  cache = null;
}
