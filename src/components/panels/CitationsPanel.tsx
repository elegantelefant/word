// ABOUTME: Citations tab — checks the selection (or the whole document or message) through Elefant's citation-check job.
// ABOUTME: Labels each citation in plain words and can show it in the document; gated by the plan's citation limits.

import { BreathMark } from "@/components/BreathMark";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/store/auth";
import { PRICING_URL, useUpsell } from "@/store/upsell";
import { UpgradePrompt } from "@/components/UpgradePrompt";
import { ApiError } from "@/api/client";
import { checkCitations, type CitationFinding, type CitationStatus } from "@/api/citations";
import { useHost } from "@/store/host";
import { useSendNotice } from "@/components/SendNotice";
import { AiDisclaimer } from "@/components/AiDisclaimer";
import { isPlanLimit, planIncludes } from "@/lib/plan-features";

// Plain words matching the web app's labels; users never see "verified" or "certified" (owner's standing rule).
const STATUS_LABELS: Record<CitationStatus, string> = {
  verified: "Found",
  mismatch: "Name differs",
  hallucinated: "Not found in the corpus",
  uncertain: "Not checked",
};

const STATUS_STYLES: Record<CitationStatus, string> = {
  verified: "bg-success/10 text-success",
  mismatch: "bg-warning/10 text-foreground",
  hallucinated: "bg-destructive/10 text-destructive",
  uncertain: "bg-muted text-muted-foreground",
};

const NOT_IN_DOCUMENT = "Couldn't find this citation in the document.";
const NEEDS_ACCOUNT = "Citation checking needs an Elefant account. Sign in from Settings.";

export function CitationsPanel() {
  const { tier, token, user } = useAuth();

  // Signed out, the line asks for an account rather than pointing at plans (owner, 17 Nov).
  if (tier !== "paid" || !token) return <p className="py-6 text-center text-xs text-muted-foreground">{NEEDS_ACCOUNT}</p>;
  if (!planIncludes(user, "citationCheck")) return <UpgradePrompt feature="Citation checking" />;

  return <CitationsContent token={token} />;
}

function summarise(findings: CitationFinding[]): string {
  if (findings.length === 0) return "No citations found in the text.";
  const count = (status: CitationStatus) => findings.filter((f) => f.status === status).length;
  const counts = (Object.keys(STATUS_LABELS) as CitationStatus[]).map((s) => `${STATUS_LABELS[s]} ${count(s)}`).join(", ");
  return `Checked ${findings.length} citation${findings.length === 1 ? "" : "s"}: ${counts}.`;
}

const isWebAddress = (url: string | null): url is string => !!url && /^https?:\/\//i.test(url);

function CitationsContent({ token }: { token: string }) {
  const host = useHost();
  const { select } = host;
  const announce = useSendNotice();
  const upsell = useUpsell();
  const [checking, setChecking] = useState(false);
  const [cancellable, setCancellable] = useState(false);
  const [findings, setFindings] = useState<CitationFinding[] | null>(null);
  const [checkedScope, setCheckedScope] = useState<"selection" | "body" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  // The pane stays mounted when hidden, so only leaving the add-in stops a running check.
  useEffect(() => () => inFlight.current?.abort(), []);

  function handleCancel() {
    inFlight.current?.abort();
    inFlight.current = null;
    setCancellable(false);
    setChecking(false);
  }

  async function handleCheck() {
    if (!host.ready()) {
      setError(host.noun === "message"
        ? "Checking citations needs Outlook: open Elefant from an email in Outlook."
        : "Checking citations needs Microsoft Word: open Elefant from the Word ribbon.");
      return;
    }
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setChecking(true);
    setError(null);
    setPlanLimit(false);
    setFindings(null);
    setCheckedScope(null);
    setMissing(null);
    try {
      const selected = (await host.selection()).trim();
      const scope = selected ? "selection" : "body";
      const text = selected || (await host.body()).trim();
      if (controller.signal.aborted) return;
      if (!text) {
        setError(`This ${host.noun} doesn't have any text to check.`);
        return;
      }
      if (!(await announce("elefant"))) return;
      if (controller.signal.aborted) return;
      setCancellable(true);
      const found = await checkCitations(text, token, controller.signal);
      if (!controller.signal.aborted) {
        setCheckedScope(scope);
        setFindings(found);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Citation check failed");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setCancellable(false);
        setChecking(false);
      }
    }
  }

  async function handleShow(select: (text: string) => Promise<boolean>, citation: string) {
    try {
      setMissing((await select(citation)) ? null : citation);
    } catch {
      setMissing(citation);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">Checks the selected text, or the whole {host.noun} when nothing is selected.</p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => void handleCheck()}
          disabled={checking}
          className="flex-1 rounded-md bg-primary dark:bg-primary-foreground px-3 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
        >
          {checking ? <><BreathMark pending size="sm" />Checking...</> : "Check citations"}
        </button>
        {cancellable && (
          <button
            type="button"
            onClick={handleCancel}
            className="rounded-md border border-input px-3 py-2 text-xs text-foreground hover:bg-muted"
          >
            Cancel
          </button>
        )}
      </div>

      {error && (
        <p className="text-xs text-destructive">
          {error}
          {upsell && planLimit && (
            <>
              {" "}
              <a href={PRICING_URL} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
                See plans
              </a>
            </>
          )}
        </p>
      )}

      {findings && (
        <div className="space-y-2">
          {checkedScope && (
            <p className="text-[11px] text-muted-foreground">
              Scope: {checkedScope === "selection" ? "Selected text" : `Whole ${host.noun}`}
            </p>
          )}
          <p role="status" className="text-xs text-muted-foreground">{summarise(findings)}</p>
          <ul className="space-y-1.5">
            {findings.map((finding, i) => (
              <li key={`${finding.citation}-${i}`} className="rounded border border-border px-2 py-1.5 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium text-foreground">{finding.citation}</span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${STATUS_STYLES[finding.status]}`}>
                    {STATUS_LABELS[finding.status]}
                  </span>
                </div>
                <div className="mt-1 flex gap-3">
                  {select && (
                    <button
                      type="button"
                      onClick={() => void handleShow(select, finding.citation)}
                      aria-label={`Show ${finding.citation} in the document`}
                      className="text-link hover:underline"
                    >
                      Show in document
                    </button>
                  )}
                  {isWebAddress(finding.sourceUrl) && (
                    <a href={finding.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={`Source for ${finding.citation}`} className="text-link hover:underline">
                      Source
                    </a>
                  )}
                </div>
                {missing === finding.citation && <p className="mt-1 text-muted-foreground">{NOT_IN_DOCUMENT}</p>}
              </li>
            ))}
          </ul>
          <AiDisclaimer subject="This citation check" />
        </div>
      )}
    </div>
  );
}
