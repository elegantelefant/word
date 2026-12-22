// ABOUTME: Local history storage for free-tier review results.
// ABOUTME: Stores review summaries in localStorage with a capped list.

const HISTORY_KEY = "elefant_history";
const MAX_LOCAL_ITEMS = 50;

export interface LocalHistoryItem {
  id: string;
  type: string;
  summary: string;
  timestamp: string;
}

let memoryHistory: LocalHistoryItem[] | null = null;

export function addToLocalHistory(item: Omit<LocalHistoryItem, "id" | "timestamp">): void {
  const history = getLocalHistory();
  history.unshift({
    ...item,
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  });
  if (history.length > MAX_LOCAL_ITEMS) history.length = MAX_LOCAL_ITEMS;
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    memoryHistory = null;
  } catch {
    // Keep history in memory for this session when storage is blocked.
    memoryHistory = history;
  }
}

export function getLocalHistory(): LocalHistoryItem[] {
  if (memoryHistory !== null) {
    return memoryHistory.map((item) => ({ ...item }));
  }
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as LocalHistoryItem[]) : [];
  } catch {
    return [];
  }
}

export function clearLocalHistory(): void {
  memoryHistory = null;
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {
    // A host may block storage; clearing in-memory history must still succeed.
  }
}
