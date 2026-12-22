// ABOUTME: Clauses API — list databases, list/search clauses, suggest, draft.
// ABOUTME: All endpoints require Elefant auth (paid tier only).

import { apiFetch } from "./client";
import { pollForResult } from "@/lib/polling";
import type { ClauseSuggestRequest, ClauseSuggestResponse, ClauseSuggestion } from "@/api/generated/client";

export type { ClauseSuggestRequest, ClauseSuggestResponse, ClauseSuggestion };

export interface ClauseDatabase {
  id: string;
  name?: string;
  clauseCount?: number;
}

export interface Clause {
  id: string;
  name: string;
  content: string;
  category?: string | null;
  tags?: string[];
  createdAt?: string | null;
}

interface ClauseDatabaseListResponse {
  databases: ClauseDatabase[];
}

interface ClauseListResponse {
  clauses: Clause[];
}

export async function listClauseDatabases(token: string): Promise<ClauseDatabase[]> {
  const res = await apiFetch<ClauseDatabaseListResponse>("/clause-databases", token);
  return res.databases;
}

export async function listClauses(databaseId: string, token: string): Promise<Clause[]> {
  const res = await apiFetch<ClauseListResponse>(`/clause-databases/${databaseId}/clauses`, token);
  return res.clauses;
}

export async function suggestClause(
  databaseId: string,
  context: string,
  token: string,
): Promise<Clause[]> {
  const res = await apiFetch<ClauseSuggestResponse>(
    `/clause-databases/${databaseId}/suggest`,
    token,
    { method: "POST", body: { context } satisfies ClauseSuggestRequest },
  );
  return (res.suggestions ?? []).map((clause) => ({
    id: clause.clauseId,
    name: clause.name,
    content: clause.content,
  }));
}

export interface DraftClauseOptions {
  /** Skip persisting the draft in /dashboard/drafter (used for Outlook email replies). */
  ephemeral?: boolean;
  signal?: AbortSignal;
}

export async function draftClause(
  prompt: string,
  context: string,
  token: string,
  options?: DraftClauseOptions,
): Promise<string> {
  const body: Record<string, unknown> = { prompt, supplementContext: context };
  if (options?.ephemeral) body.ephemeral = true;
  const job = await apiFetch<{ jobId: string }>("/draft", token, {
    method: "POST",
    body,
    signal: options?.signal,
  });
  const result = options?.signal
    ? await pollForResult(job.jobId, token, undefined, undefined, options.signal)
    : await pollForResult(job.jobId, token);
  const draft = result.result?.draft;
  if (typeof draft !== "string" || !draft) throw new Error("The draft came back empty.");
  return draft;
}
