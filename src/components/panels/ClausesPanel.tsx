// ABOUTME: Clauses panel — search and browse clause databases, insert into Word; exports the plan-gated drafting Teams reuses.
// ABOUTME: Signed in, the clause library and Elefant drafting; signed out, drafting with the user's Gemini key.

import { BreathMark } from "@/components/BreathMark";
import { useState, useCallback } from "react";
import { useAuth } from "@/store/auth";
import { useSettings } from "@/store/settings";
import { useUpsell } from "@/store/upsell";
import { UpgradePrompt } from "@/components/UpgradePrompt";
import { DraftClause } from "@/components/DraftClause";
import { planIncludes } from "@/lib/plan-features";
import { draftClause, listClauseDatabases, listClauses, suggestClause, type Clause, type ClauseDatabase } from "@/api/clauses";
import { getSelectedText, insertText, isOfficeReady } from "@/lib/office";
import { useRefreshOnActive } from "@/hooks/useRefreshOnActive";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useSendNotice } from "@/components/SendNotice";
import { useGoogleNotice } from "@/components/GoogleNotice";

export function ClausesPanel({ active = true }: { active?: boolean }) {
  const { tier, token, user } = useAuth();

  if (tier !== "paid" || !token) {
    return <FreeClauses />;
  }

  // Each part shows only if the account's plan includes it; Lite drafts but has no clause library (#98).
  return (
    <div className="space-y-3">
      <ClauseDrafting />
      {planIncludes(user, "clauseLibrary")
        ? <ClausesContent token={token} active={active} />
        : <UpgradePrompt feature="Clause search" />}
    </div>
  );
}


/** Elefant drafting when the signed-in plan includes it; signed out, the user's own Gemini key, as free review does. */
export function ClauseDrafting({ copy }: { copy?: boolean }) {
  const { tier, token, user } = useAuth();

  if (tier === "paid" && token) {
    return planIncludes(user, "draft")
      ? <DraftClause copy={copy} sendsTo="elefant" draft={(prompt, context) => draftClause(prompt, context, token)} />
      : <UpgradePrompt feature="Drafting" />;
  }
  return <OwnKeyDrafting copy={copy} />;
}

function OwnKeyDrafting({ copy }: { copy?: boolean }) {
  const { settings } = useSettings();
  const { confirmGoogleSend, googleNotice } = useGoogleNotice();

  async function draftWithOwnKey(prompt: string, context: string) {
    const { runDraft } = await import("@/lib/agent");
    return runDraft(settings.apiKey, settings.model, prompt, context);
  }

  return (
    <>
      {googleNotice}
      <DraftClause
        copy={copy}
        sendsTo="google"
        beforeSend={(scope) => confirmGoogleSend(settings.apiKey, scope)}
        draft={draftWithOwnKey}
        unavailable={settings.apiKey ? undefined : "Add your Gemini API key in Settings to draft."}
      />
    </>
  );
}

/** Signed out: drafting with the user's own key; the clause library needs Elefant. */
function FreeClauses() {
  const { token } = useAuth();
  const upsell = useUpsell();

  return (
    <div className="space-y-3">
      <ClauseDrafting />
      {upsell && !token && (
        <p className="text-xs text-muted-foreground">Signed in, Elefant drafts with its own models. Paid plans add your clause library.</p>
      )}
      <UpgradePrompt feature="Clause search" />
    </div>
  );
}

function ClausesContent({
  token,
  active,
}: {
  token: string;
  active: boolean;
}) {
  const [databases, setDatabases] = useState<ClauseDatabase[]>([]);
  const announce = useSendNotice();
  const [activeDb, setActiveDb] = useState<string | null>(null);
  const [clauses, setClauses] = useState<Clause[]>([]);
  const [suggestions, setSuggestions] = useState<Clause[] | null>(null);
  const [search, setSearch] = useState("");
  const [loadingDatabases, setLoadingDatabases] = useState(false);
  const [loadingClauses, setLoadingClauses] = useState(false);
  const beginDatabases = useLatestRequest();
  const beginClauses = useLatestRequest();
  const [databasesError, setDatabasesError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const refreshDatabases = useCallback(async () => {
    const isLatest = beginDatabases();
    setLoadingDatabases(true);
    setDatabasesError(null);

    try {
      const dbs = await listClauseDatabases(token);
      if (!isLatest()) return;
      setDatabases(dbs);
      setActiveDb((current) =>
        dbs.some((db) => db.id === current) ? current : (dbs[0]?.id ?? null),
      );
    } catch (err) {
      if (isLatest()) setDatabasesError(err instanceof Error ? err.message : "Failed to load databases");
    } finally {
      if (isLatest()) setLoadingDatabases(false);
    }
  }, [token, beginDatabases]);

  const refreshClauses = useCallback(async () => {
    if (!activeDb) return;

    const isLatest = beginClauses();
    setLoadingClauses(true);
    setError(null);

    try {
      const result = await listClauses(activeDb, token);
      if (isLatest()) {
        setClauses(result);
        setSuggestions(null);
      }
    } catch (err) {
      if (isLatest()) setError(err instanceof Error ? err.message : "Failed to load clauses");
    } finally {
      if (isLatest()) setLoadingClauses(false);
    }
  }, [activeDb, token, beginClauses]);
  const refreshAll = useCallback(async () => {
    await Promise.all([refreshDatabases(), refreshClauses()]);
  }, [refreshDatabases, refreshClauses]);
  useRefreshOnActive(active, refreshDatabases, [token]);
  useRefreshOnActive(active && Boolean(activeDb), refreshClauses, [activeDb, token]);
  const loading = loadingDatabases || loadingClauses;

  const activeDbName = databases.find((db) => db.id === activeDb)?.name ?? null;
  const visibleClauses = suggestions ?? clauses;

  const filtered = search
    ? visibleClauses.filter(
        (c) =>
          c.name.toLowerCase().includes(search.toLowerCase()) ||
          c.content.toLowerCase().includes(search.toLowerCase()),
      )
    : visibleClauses;

  function handleClearSuggestions() {
    setSuggestions(null);
    setExpanded(null);
    setError(null);
  }

  async function handleInsert(text: string) {
    if (!isOfficeReady()) return;
    try {
      await insertText(text);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to insert");
    }
  }

  async function handleSuggest() {
    if (!activeDb) return;
    if (!isOfficeReady()) {
      setError("Suggesting clauses needs Microsoft Word: open Elefant from the Word ribbon.");
      return;
    }
    const isLatest = beginClauses();
    setLoadingClauses(true);
    setError(null);
    try {
      const selected = await getSelectedText();
      if (!isLatest()) return;
      if (!selected.trim()) {
        setError("Select some text in your document to suggest clauses.");
        return;
      }
      if (selected.length > 10_000) {
        setError("Select no more than 10,000 characters to suggest clauses.");
        return;
      }
      if (!(await announce("elefant"))) return;
      if (!isLatest()) return;
      const suggested = await suggestClause(activeDb, selected, token);
      if (!isLatest()) return;
      setSuggestions(suggested);
      setSearch("");
      setExpanded(null);
    } catch (err) {
      if (isLatest()) setError(err instanceof Error ? err.message : "Failed to suggest clauses");
    } finally {
      if (isLatest()) setLoadingClauses(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void refreshAll()}
          disabled={loading}
          aria-label="Refresh clauses"
          className="rounded px-2 py-1 text-xs font-medium text-foreground hover:bg-accent/10 disabled:opacity-50"
        >
          {loading ? <><BreathMark pending size="sm" />Refreshing...</> : "Refresh"}
        </button>
      </div>

      {/* Database selector (if multiple) */}
      {databases.length > 1 && (
        <select
          value={activeDb ?? ""}
          onChange={(e) => {
            setSuggestions(null);
            setActiveDb(e.target.value);
          }}
          className="w-full rounded border border-input px-2 py-1.5 text-xs focus:border-ring focus:outline-none"
        >
          {databases.map((db) => (
            <option key={db.id} value={db.id}>
              {db.name ?? db.id} ({db.clauseCount ?? 0})
            </option>
          ))}
        </select>
      )}

      <button
        type="button"
        onClick={() => void handleSuggest()}
        disabled={loading || !activeDb}
        className="rounded bg-primary dark:bg-primary-foreground px-2 py-1 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
      >
        Suggest from selection
      </button>

      {suggestions !== null && (
        <div role="status" className="flex items-center justify-between gap-2 rounded border border-border bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground">
          <span>
            Showing {suggestions.length} suggestion{suggestions.length === 1 ? "" : "s"} for selected text
            {activeDbName ? ` in ${activeDbName}` : ""}.
          </span>
          <button
            type="button"
            onClick={handleClearSuggestions}
            className="shrink-0 font-medium text-link hover:underline"
          >
            Clear
          </button>
        </div>
      )}

      {/* Search */}
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search clauses..."
        aria-label="Search clauses"
        className="w-full rounded border border-input px-2 py-1.5 text-xs focus:border-ring focus:outline-none"
      />

      {loading && <p className="text-xs text-muted-foreground"><BreathMark pending size="sm" />Loading clauses...</p>}
      {databasesError && <p className="text-xs text-destructive">{databasesError}</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}

      {/* Results */}
      <div className="space-y-2">
        {filtered.map((clause) => (
          <div key={clause.id} className="rounded border border-border p-2">
            <button
              onClick={() => setExpanded(expanded === clause.id ? null : clause.id)}
              className="flex w-full items-center justify-between text-left"
            >
              <span className="text-xs font-medium text-foreground">{clause.name}</span>
              <span className="text-[10px] text-muted-foreground">{expanded === clause.id ? "−" : "+"}</span>
            </button>
            {clause.category && (
              <span className="mt-0.5 inline-block rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {clause.category}
              </span>
            )}
            {expanded === clause.id && (
              <div className="mt-2 space-y-1.5">
                <p className="whitespace-pre-wrap text-xs text-muted-foreground">{clause.content}</p>
                <button
                  onClick={() => handleInsert(clause.content)}
                  className="rounded bg-accent/10 px-2 py-1 text-[10px] font-medium text-foreground hover:bg-accent/15"
                >
                  Insert into document
                </button>
              </div>
            )}
          </div>
        ))}
        {!loading && filtered.length === 0 && (
          <p className="py-4 text-center text-xs text-muted-foreground">
            {search
              ? "No matching clauses."
              : suggestions !== null
                ? "No suggested clauses for this selection."
                : "No clauses in this database."}
          </p>
        )}
      </div>
    </div>
  );
}
