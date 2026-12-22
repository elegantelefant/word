// ABOUTME: Draft one clause (Word) or one email reply (Outlook): insert it at the cursor, or show it to copy where there is no document (Teams).
// ABOUTME: The caller supplies the drafter: Elefant's API when signed in, the user's own Gemini key otherwise.

import { BreathMark } from "@/components/BreathMark";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useHost } from "@/store/host";
import { useSendNotice, type Destination } from "@/components/SendNotice";
import { ApiError } from "@/api/client";
import { isPlanLimit } from "@/lib/plan-features";
import { PRICING_URL, useUpsell } from "@/store/upsell";
import { AiDisclaimer } from "@/components/AiDisclaimer";
import { PopOutLink } from "@/components/PopOutLink";

const DRAFT_INSERTED_NOTICE = "Inserted at the cursor. Undo with Ctrl+Z (Cmd+Z on Mac).";
const COPIED_NOTICE = "Copied.";
const COPY_FAILED = "Couldn't copy. Select the draft and copy it yourself.";

// What is being drafted, in the box's own words.
const WORDING = {
  clause: { placeholder: "Describe the clause to draft...", label: "Draft a clause", action: "Draft clause" },
  reply: { placeholder: "What should the reply say?", label: "Draft a reply", action: "Draft reply" },
};

interface DraftClauseProps {
  draft: (prompt: string, context: string) => Promise<string>;
  kind?: keyof typeof WORDING;
  // Optional acknowledgement before any destination notice or send; false cancels quietly.
  beforeSend?: (scope: string) => Promise<boolean>;
  // Where the drafter sends the text, for the send notice.
  sendsTo: Destination;
  // Why drafting cannot run yet (for example, no Gemini key); disables the button.
  unavailable?: ReactNode;
  // No document to insert into (Teams): draft from the description alone and show the result to copy.
  copy?: boolean;
}

export function DraftClause({ draft, beforeSend, kind = "clause", sendsTo, unavailable, copy = false }: DraftClauseProps) {
  const host = useHost();
  const outlook = host.noun === "message";
  const insertedNotice = outlook
    ? "Inserted at the cursor in Outlook. Undo with Ctrl+Z (Cmd+Z on Mac)."
    : DRAFT_INSERTED_NOTICE;
  const announce = useSendNotice();
  const wording = WORDING[kind];
  const [prompt, setPrompt] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);
  const [drafted, setDrafted] = useState<string | null>(null);
  const upsell = useUpsell();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function handleDraft() {
    const description = prompt.trim();
    if (!description) return;
    if (!copy && !host.ready()) {
      setError(outlook
        ? "Drafting needs Outlook: open Elefant from an email in Outlook."
        : "Drafting needs Microsoft Word: open Elefant from the Word ribbon.");
      return;
    }
    setDrafting(true);
    setError(null);
    setPlanLimit(false);
    setNotice(null);
    setDrafted(null);
    try {
      if (copy) {
        const scope = kind === "reply" ? "draft reply prompt" : "draft clause prompt";
        if (beforeSend && !(await beforeSend(scope))) return;
        if (!(await announce(sendsTo))) return;
        setDrafted(await draft(description, ""));
        return;
      }
      const selected = await host.selection();
      if (!active.current) return;
      const scope = outlook
        ? "draft reply prompt and email thread"
        : selected.trim()
          ? "draft clause prompt and selected text"
          : "draft clause prompt";
      if (beforeSend && !(await beforeSend(scope))) return;
      if (!active.current) return;
      if (!(await announce(sendsTo))) return;
      if (!active.current) return;
      const text = await draft(description, selected.trim() ? selected : "");
      // ItemChanged unmounts this draft: never insert the old reply into the new item.
      if (!active.current) return;
      try {
        await host.insert(text);
      } catch (err) {
        if (!outlook) throw err;
        if (!active.current) return;
        setDrafted(text);
        try {
          await navigator.clipboard.writeText(text);
          setNotice("Couldn't insert into Outlook. Copied the reply. Paste it into your message.");
        } catch {
          setError("Couldn't insert into Outlook. Select the draft and copy it yourself.");
        }
        return;
      }
      const control = document.activeElement;
      if (control instanceof HTMLElement && control.matches("input, textarea, select, button")) {
        control.blur();
      }
      setNotice(insertedNotice);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to draft ${kind === "reply" ? "reply" : "clause"}`);
      // Out of allowance or credits, or not in the plan: the one place a plans link is useful (#98).
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      setDrafting(false);
    }
  }

  async function handleCopy(text: string) {
    setError(null);
    setNotice(null);
    try {
      await navigator.clipboard.writeText(text);
      setNotice(COPIED_NOTICE);
    } catch {
      setError(COPY_FAILED);
    }
  }

  return (
    <div className="space-y-1.5">
      <textarea
        value={prompt}
        onChange={(e) => {
          setPrompt(e.target.value);
          setDrafted(null);
          setNotice(null);
        }}
        placeholder={wording.placeholder}
        aria-label={wording.label}
        rows={3}
        className="w-full rounded border border-input px-2 py-1.5 text-xs focus:border-ring focus:outline-none"
      />
      <button
        type="button"
        onClick={() => void handleDraft()}
        disabled={!!unavailable || drafting || !prompt.trim()}
        className="rounded bg-primary dark:bg-primary-foreground px-2 py-1 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
      >
        {drafting ? <><BreathMark pending size="sm" />Drafting...</> : wording.action}
      </button>
      {unavailable && <p className="text-xs text-muted-foreground">{unavailable}</p>}
      {drafted && (
        <div className="space-y-1.5 rounded border border-border p-2">
          <p className="whitespace-pre-wrap text-xs text-foreground">{drafted}</p>
          <button
            type="button"
            onClick={() => void handleCopy(drafted)}
            className="rounded bg-accent/10 px-2 py-1 text-[10px] font-medium text-foreground hover:bg-accent/15"
          >
            Copy
          </button>
        </div>
      )}
      {notice && <p className="text-xs text-success">{notice}</p>}
      {(drafted || notice === insertedNotice) && <AiDisclaimer subject={kind === "reply" ? "This reply" : "This draft"} />}
      {error && (
        <p className="text-xs text-destructive">
          {error}
          {upsell && planLimit && (
            <>
              {" "}
              <PopOutLink href={PRICING_URL}>See plans</PopOutLink>
            </>
          )}
        </p>
      )}
    </div>
  );
}
