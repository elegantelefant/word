// ABOUTME: Tests the Outlook pane: citations and a reply while writing, a thread summary while reading.
// ABOUTME: Only Office.context.mailbox, fetch (the HTTP boundary) and the BYOK agent calls are replaced.

import { webcrypto, createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import { DraftClause } from "@/components/DraftClause";
import { MailPanel } from "@/components/panels/MailPanel";
import { OutlookApp } from "@/OutlookApp";
import { AuthContext, AUTH_INITIAL, type AuthContextValue } from "@/store/auth";
import { SettingsContext, type Settings } from "@/store/settings";
import { HostContext } from "@/store/host";
import { MAIL_HOST, MAX_ATTACHMENT_BYTES } from "@/lib/mailbox";
import { runReply, runReview } from "@/lib/agent";
import type { MeResponse } from "@/types/api";
import { stubMailbox } from "./mailbox-stub";

vi.mock("@/lib/agent", () => ({
  runReply: vi.fn(async () => "Thank you, Thursday suits us."),
  runReview: vi.fn(async () => ({ summary: "Acme asks for signature by Friday.", issues: [] })),
}));

const THREAD = "From: Acme\nPlease sign the NDA by Friday. See [2020] SGCA 1.";

const PRO_ME = { user: { id: "u", email: "e", name: "n" }, org: null, entitlements: { plan: "pro" } } as unknown as MeResponse;
const meWith = (limits: Record<string, number>) =>
  ({ ...PRO_ME, entitlements: { plan: "lite", ...limits } }) as unknown as MeResponse;

function renderPanel({ signedIn = false, user = PRO_ME, apiKey = "" }: { signedIn?: boolean; user?: MeResponse; apiKey?: string } = {}) {
  const auth: AuthContextValue = signedIn
    ? { ...AUTH_INITIAL, token: "tok", tier: "paid", user, login: async () => {}, logout: () => {} }
    : { ...AUTH_INITIAL, login: async () => {}, logout: () => {} };
  const settings: Settings = { apiKey, model: "gemini-3.8-flash" };
  return render(
    <SettingsContext value={{ settings, updateSettings: () => {} }}>
      <AuthContext value={auth}>
        <HostContext value={MAIL_HOST}><MailPanel /></HostContext>
      </AuthContext>
    </SettingsContext>,
  );
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const jobFlow = (result: unknown) =>
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(json({ jobId: "j1", pollUrl: "/jobs/j1", status: "queued" }))
    .mockResolvedValueOnce(json({ id: "j1", type: "job", status: "completed", createdAt: "2026-11-18" }))
    .mockResolvedValueOnce(json({ id: "j1", status: "completed", result }));

const planRefusal = (status: number, reason: string, message: string) =>
  json({ error: true, statusCode: status, statusMessage: "backend_error", message: "backend_error", data: { error: true, message, detail: { reason } } }, status);

const sentBody = (call: number) => JSON.parse(String(vi.mocked(fetch).mock.calls[call]![1]!.body));

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  // These flows start with an acknowledged key; google-notice.test.tsx covers first use.
  vi.stubGlobal("crypto", webcrypto);
  localStorage.setItem(`elefant_google_notice_ack_${createHash("sha256").update("key").digest("hex")}`, "1");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Outlook pane while writing", () => {
  it.each([false, true])("preserves a reply after insertion fails (clipboard denied: %s)", async (denied) => {
    stubMailbox({ mode: "compose", body: THREAD });
    Office.context.mailbox.item.body.setSelectedDataAsync = vi.fn((_text, _options, done) => done({ status: "failed", error: { message: "Access denied" } }));
    const writeText = vi.fn(async () => { if (denied) throw new Error("Clipboard denied"); });
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    renderPanel({ apiKey: "key" });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "agree" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));
    expect(await screen.findByText("Thank you, Thursday suits us.")).toBeInTheDocument();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Thank you, Thursday suits us."));
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    expect(screen.queryByText(/^Inserted at the cursor/)).toBeNull();
    expect(screen.getByText(denied
      ? "Couldn't insert into Outlook. Select the draft and copy it yourself."
      : "Couldn't insert into Outlook. Copied the reply. Paste it into your message.")).toBeInTheDocument();
    if (denied) {
      writeText.mockResolvedValueOnce();
      fireEvent.click(screen.getByRole("button", { name: "Copy" }));
      expect(await screen.findByText("Copied.")).toBeInTheDocument();
    }
  });

  it("names Outlook after a reply is inserted", async () => {
    stubMailbox({ mode: "compose", body: THREAD });
    renderPanel({ apiKey: "key" });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "agree" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));
    expect(await screen.findByText("Inserted at the cursor in Outlook. Undo with Ctrl+Z (Cmd+Z on Mac).")).toBeInTheDocument();
  });

  it("asks for Outlook when drafting has no open item", async () => {
    render(<HostContext value={MAIL_HOST}><DraftClause kind="reply" sendsTo="elefant" draft={vi.fn()} /></HostContext>);
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "agree" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));
    expect(await screen.findByText("Drafting needs Outlook: open Elefant from an email in Outlook.")).toBeInTheDocument();
  });
  it("asks a signed-out user to sign in for citation checks, quietly", () => {
    stubMailbox({ mode: "compose", body: THREAD });
    renderPanel();
    expect(screen.getByText("Citation checking needs an Elefant account. Sign in from Settings.")).toBeInTheDocument();
  });

  it("offers a reply and no thread summary", () => {
    stubMailbox({ mode: "compose", body: THREAD });
    renderPanel({ apiKey: "key" });
    expect(screen.getByRole("button", { name: "Draft reply" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Summarise this thread" })).toBeNull();
  });

  it("asks for a Gemini key before drafting a reply signed out", () => {
    stubMailbox({ mode: "compose", body: THREAD });
    renderPanel();
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "accept" } });
    expect(screen.getByRole("button", { name: "Draft reply" })).toBeDisabled();
    expect(screen.getByText("Add your Gemini API key in Settings to draft.")).toBeInTheDocument();
  });

  it("drafts a reply from the thread with the user's own key and inserts it at the cursor", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: THREAD });
    renderPanel({ apiKey: "key" });

    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "accept the deadline" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));

    await screen.findByText("Inserted at the cursor in Outlook. Undo with Ctrl+Z (Cmd+Z on Mac).");
    expect(inserted).toEqual(["Thank you, Thursday suits us."]);
    expect(vi.mocked(runReply)).toHaveBeenCalledWith("key", "gemini-3.8-flash", "accept the deadline", THREAD);
  });

  it("drafts from the prompt alone when the selection is whitespace", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: THREAD });
    Office.context.mailbox.item.getSelectedDataAsync = vi.fn((_type, done) => {
      done({ status: "succeeded", value: { data: "  \n ", sourceProperty: "body" } });
    });
    const draft = vi.fn(async () => "Drafted clause");
    render(<HostContext value={MAIL_HOST}><DraftClause draft={draft} sendsTo="elefant" /></HostContext>);
    fireEvent.change(screen.getByLabelText("Draft a clause"), { target: { value: "Payment terms" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft clause" }));
    await screen.findByText("Inserted at the cursor in Outlook. Undo with Ctrl+Z (Cmd+Z on Mac).");
    expect(draft).toHaveBeenCalledWith("Payment terms", "");
    expect(inserted).toEqual(["Drafted clause"]);
  });

  it("drafts a reply when Outlook reports InvalidSelection", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: THREAD });
    Office.context.mailbox.item.getSelectedDataAsync = () => { throw Object.assign(new Error("Invalid selection"), { name: "InvalidSelection" }); };
    renderPanel({ apiKey: "key" });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "agree" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));
    await screen.findByText("Inserted at the cursor in Outlook. Undo with Ctrl+Z (Cmd+Z on Mac).");
    expect(inserted).toEqual(["Thank you, Thursday suits us."]);
  });

  it("checks the citations in the draft through Elefant, with no 'show in document' link", async () => {
    stubMailbox({ mode: "compose", body: THREAD });
    jobFlow({ jobType: "citation_check", total: 1, results: [{ citation: "[2020] SGCA 1", status: "verified" }] });
    renderPanel({ signedIn: true });

    fireEvent.click(screen.getByRole("button", { name: "Check citations" }));

    expect(await screen.findByText("Checked 1 citation: Found 1, Name differs 0, Not found in the corpus 0, Not checked 0.")).toBeInTheDocument();
    expect(screen.getByText("Scope: Whole message")).toBeInTheDocument();
    expect(sentBody(0)).toEqual({ text: THREAD });
    expect(screen.queryByRole("button", { name: /Show .* in the document/ })).toBeNull();
    const report = screen.getByRole("link", { name: /Report a problem/ });
    expect(within(report).getByRole("img", { name: "Opens outside Outlook" })).toBeInTheDocument();
  });

  it("drafts a reply through Elefant with the thread as context and inserts it", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: THREAD });
    jobFlow({ jobType: "draft", draft: "We will sign by Friday." });
    renderPanel({ signedIn: true });

    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "agree" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));

    await screen.findByText("Inserted at the cursor in Outlook. Undo with Ctrl+Z (Cmd+Z on Mac).");
    expect(inserted).toEqual(["We will sign by Friday."]);
    const body = sentBody(0);
    expect(body.supplementContext).toBe(THREAD);
    expect(body.prompt).toMatch(/reply to this email thread.*agree$/s);
  });

  it("tells a plan without drafting, quietly", () => {
    stubMailbox({ mode: "compose", body: THREAD });
    renderPanel({ signedIn: true, user: meWith({ draftRequestsMonthly: 0, draftRequestsDaily: 0 }) });
    expect(screen.getByText(/^Drafting isn't included in your plan\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Draft reply" })).toBeNull();
  });
});

describe("Outlook pane while reading", () => {
  it("offers a thread summary and nothing to insert", () => {
    stubMailbox({ mode: "read", body: THREAD });
    renderPanel({ apiKey: "key" });
    expect(screen.getByRole("button", { name: "Summarise this thread" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Draft reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check citations" })).toBeNull();
  });

  it.each([true, false])("blocks a whitespace-only body before sending (signed in: %s)", async (signedIn) => {
    stubMailbox({ mode: "read", body: "  \n " });
    Object.assign(Office.context.mailbox.item, { subject: "An empty email" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ message: "Unexpected request" }, 422));
    vi.mocked(runReview).mockClear();
    renderPanel({ signedIn, apiKey: "key" });
    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This message doesn't have any text to summarise.");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runReview).not.toHaveBeenCalled();
  });

  it.each(["reviewRequestsMonthly", "reviewRequestsDaily"])("shows UpgradePrompt for zero %s", (limit) => {
    stubMailbox({ mode: "read", body: THREAD });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ message: "Unexpected request" }, 422));
    renderPanel({ signedIn: true, user: meWith({ [limit]: 0 }) });
    expect(screen.getByText(/^Summarising isn't included in your plan\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Summarise this thread" })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("asks for a Gemini key before summarising signed out", () => {
    stubMailbox({ mode: "read", body: THREAD });
    renderPanel();
    expect(screen.getByRole("button", { name: "Summarise this thread" })).toBeDisabled();
    expect(screen.getByText("Add your Gemini API key in Settings to summarise.")).toBeInTheDocument();
  });

  it("summarises the thread with the user's own key", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    renderPanel({ apiKey: "key" });

    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));

    expect(await screen.findByText("Acme asks for signature by Friday.")).toBeInTheDocument();
    expect(screen.getByText(/This summary is generated by AI and can be wrong/)).toBeInTheDocument();
    const report = screen.getByRole("link", { name: /Report a problem/ });
    expect(within(report).getByRole("img", { name: "Opens outside Outlook" })).toBeInTheDocument();
    expect(vi.mocked(runReview).mock.calls[0]![2]).toBe(THREAD);
  });

  it("offers Cancel while a free summary runs, which stops it and shows no error (#111)", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    vi.mocked(runReview).mockImplementationOnce((_key, _model, _text, _instructions, signal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")))));
    renderPanel({ apiKey: "key" });

    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Summarise this thread" })).toBeEnabled());
    expect(screen.queryByText("Cancelled")).toBeNull();
  });

  it("says which model answered when the chosen one was busy (#115)", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    vi.mocked(runReview).mockResolvedValueOnce({ summary: "Acme asks for signature by Friday.", issues: [], answeredBy: "gemini-3.5-flash-lite" });
    renderPanel({ apiKey: "key" });

    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));

    expect(await screen.findByText(/was busy, so Gemini 3.5 Flash-Lite answered\.$/)).toBeInTheDocument();
  });

  it("summarises the thread through Elefant when signed in", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    jobFlow({ jobType: "review", summary: "Acme wants the NDA signed by Friday.", issues: [] });
    renderPanel({ signedIn: true });

    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));

    expect(await screen.findByText("Acme wants the NDA signed by Friday.")).toBeInTheDocument();
    expect(sentBody(0).text).toBe(THREAD);
    expect(sentBody(0).instructions).toMatch(/Summarise this email thread/);
  });

  it("adds a quiet See plans link when the review allowance is used up", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(planRefusal(429, "over_plan_quota", "You've used up this period's allowance."));
    renderPanel({ signedIn: true });

    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));

    const line = await screen.findByText(/^You've used up this period's allowance\./);
    expect(within(line).getByRole("link", { name: "See plans" })).toHaveAttribute("href", "https://elefant.legal/pricing");
    expect(within(line).getByRole("link", { name: "See plans" })).toHaveClass("underline");
  });

  it("says so when the summary comes back empty, rather than showing a blank", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    vi.mocked(runReview).mockResolvedValueOnce({ summary: "  ", issues: [] });
    renderPanel({ apiKey: "key" });

    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));

    expect(await screen.findByText("The summary came back empty.")).toBeInTheDocument();
  });

  it("shows Outlook's own error when the message cannot be read", async () => {
    stubMailbox({ mode: "read", body: THREAD, failWith: "The item is not available." });
    renderPanel({ apiKey: "key" });

    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The item is not available.");
  });
});

describe("Outlook ItemChanged", () => {
  function watchItemChanges() {
    const addHandlerAsync = vi.fn();
    const removeHandlerAsync = vi.fn();
    Object.assign(Office, { EventType: { ItemChanged: "olkItemChanged" } });
    Object.assign(Office.context.mailbox, { addHandlerAsync, removeHandlerAsync });
    return {
      change(mode: "read" | "compose", body: string) {
        const mailbox = Office.context.mailbox;
        const next = stubMailbox({ mode, body });
        mailbox.item = Office.context.mailbox.item;
        Office.context.mailbox = mailbox;
        act(() => addHandlerAsync.mock.calls[0][1]());
        return next;
      },
      addHandlerAsync, removeHandlerAsync,
    };
  }

  it("refreshes mode, clears old results, and unsubscribes", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    const events = watchItemChanges();
    const { unmount } = renderPanel({ apiKey: "key" });
    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));
    await screen.findByText("Acme asks for signature by Friday.");
    events.change("read", "Another message");
    expect(screen.queryByText("Acme asks for signature by Friday.")).toBeNull();
    events.change("compose", "New draft");
    expect(screen.getByRole("button", { name: "Draft reply" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Summarise this thread" })).toBeNull();
    expect(events.addHandlerAsync).toHaveBeenCalledOnce();
    unmount();
    expect(events.removeHandlerAsync).toHaveBeenCalledWith("olkItemChanged", { handler: events.addHandlerAsync.mock.calls[0][1] });
  });

  it("aborts a pending free summary on ItemChanged", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    const events = watchItemChanges();
    let signal: AbortSignal | undefined;
    vi.mocked(runReview).mockImplementationOnce((_key, _model, _text, _instructions, seenSignal) => {
      signal = seenSignal;
      return new Promise(() => {});
    });
    renderPanel({ apiKey: "key" });
    fireEvent.click(screen.getByRole("button", { name: "Summarise this thread" }));
    await waitFor(() => expect(signal).toBeDefined());
    events.change("read", "Another message");
    expect(signal!.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "Summarise this thread" })).toBeEnabled();
  });

  it("does not send an old citation check after ItemChanged during selection", async () => {
    stubMailbox({ mode: "compose", body: THREAD });
    const events = watchItemChanges();
    let finish!: (result: unknown) => void;
    Office.context.mailbox.item.getSelectedDataAsync = vi.fn((_type, done) => { finish = done; });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ message: "Unexpected request" }, 422));
    renderPanel({ signedIn: true });
    fireEvent.click(screen.getByRole("button", { name: "Check citations" }));
    events.change("compose", "Another draft");
    await act(async () => finish({ status: "succeeded", value: { data: "Old citation", sourceProperty: "body" } }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Check citations" })).toBeEnabled();
  });

  it("does not insert a pending reply into a newly opened draft", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: THREAD });
    const events = watchItemChanges();
    let finish!: (text: string) => void;
    vi.mocked(runReply).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderPanel({ apiKey: "key" });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "agree" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));
    await waitFor(() => expect(finish).toBeDefined());
    const next = events.change("compose", "New draft");
    await act(async () => finish("Old reply"));
    expect(inserted).toEqual([]);
    expect(next.inserted).toEqual([]);
    expect(screen.queryByText(/^Inserted at the cursor/)).toBeNull();
  });
});

describe("Outlook pane outside a message", () => {
  it("says to open it from an email", () => {
    renderPanel();
    expect(screen.getByText("Open Elefant from an email in Outlook.")).toBeInTheDocument();
  });
});

describe("OutlookApp", () => {
  it("shows the Elefant header without Word's tab bar, and Settings offers the Gemini key", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    render(<OutlookApp />);

    expect(screen.getByText("Elefant")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(screen.getByText("API Key (BYOK)")).toBeInTheDocument());
  });
});

describe("Outlook read-mode attachments (Review & Citations)", () => {
  function setupReadWithAttachments(attachments: Array<Record<string, unknown>>, contentById: Record<string, { content: string; format: string }> = {}) {
    stubMailbox({ mode: "read", body: THREAD });
    Object.assign(Office.context, {
      requirements: { isSetSupported: (set: string, version: string) => set === "Mailbox" && version === "1.8" },
    });
    Object.assign(Office.context.mailbox.item, {
      attachments,
      getAttachmentContentAsync: vi.fn((id: string, done: (res: unknown) => void) => {
        const entry = contentById[id];
        if (!entry) done({ status: "failed", error: { message: "Attachment not found" } });
        else done({ status: "succeeded", value: entry });
      }),
    });
  }

  it("hides isInline attachments and disables Review/Citations for attachments over 25 MB", () => {
    setupReadWithAttachments([
      { id: "a1", name: "Contract.docx", size: 4096, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", attachmentType: "file", isInline: false },
      { id: "a2", name: "signature.png", size: 512, contentType: "image/png", attachmentType: "file", isInline: true },
      { id: "a3", name: "Huge.pdf", size: MAX_ATTACHMENT_BYTES + 1, contentType: "application/pdf", attachmentType: "file", isInline: false },
    ]);

    renderPanel({ signedIn: true });
    expect(screen.getByText("Contract.docx")).toBeInTheDocument();
    expect(screen.queryByText("signature.png")).toBeNull();
    expect(screen.getByText("Huge.pdf")).toBeInTheDocument();
    expect(screen.getByText(/Over 25 MB limit/)).toBeInTheDocument();

    const hugeRow = screen.getByText("Huge.pdf").closest("li")!;
    expect(within(hugeRow).getByRole("button", { name: "Review" })).toBeDisabled();
    expect(within(hugeRow).getByRole("button", { name: "Check citations" })).toBeDisabled();
  });

  it("uploads an attachment to GCS without auth header and reviews it via POST /review with fileIds", async () => {
    setupReadWithAttachments(
      [{ id: "a1", name: "NDA.docx", size: 1200, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", attachmentType: "file", isInline: false }],
      { a1: { content: btoa("Confidentiality clause"), format: "base64" } },
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ fileId: "01JATT01", uploadUrl: "https://storage.googleapis.com/bucket/att1" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(json({ jobId: "j-rev", pollUrl: "/jobs/j-rev", status: "queued" }))
      .mockResolvedValueOnce(json({ id: "j-rev", type: "review", status: "completed", createdAt: "2026-12-22" }))
      .mockResolvedValueOnce(json({
        id: "j-rev",
        status: "completed",
        result: {
          jobType: "review",
          summary: "Indemnity clause is uncapped.",
          issues: [{ category: "risk", severity: "high", description: "Uncapped liability", recommendation: "Cap at fees" }],
        },
      }));

    renderPanel({ signedIn: true });
    const row = screen.getByText("NDA.docx").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Review" }));

    expect(await screen.findByText("Indemnity clause is uncapped.")).toBeInTheDocument();
    expect(screen.getByText("Uncapped liability")).toBeInTheDocument();

    // Direct GCS PUT must not carry Bearer token
    const [, gcsInit] = fetchSpy.mock.calls[1]!;
    expect((gcsInit?.headers as Record<string, string>).Authorization).toBeUndefined();

    // POST /review sends fileIds
    expect(String(fetchSpy.mock.calls[3]![0])).toMatch(/\/review$/);
    expect(sentBody(3)).toEqual({ fileIds: ["01JATT01"] });
  });

  it("checks attachment citations via GET /files/{id}/preview and handles 422 no_text_layer", async () => {
    setupReadWithAttachments(
      [
        { id: "a1", name: "Brief.pdf", size: 2000, contentType: "application/pdf", attachmentType: "file", isInline: false },
        { id: "a2", name: "Scan.pdf", size: 2000, contentType: "application/pdf", attachmentType: "file", isInline: false },
      ],
      {
        a1: { content: btoa("%PDF-brief"), format: "base64" },
        a2: { content: btoa("%PDF-scan"), format: "base64" },
      },
    );

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      // First attachment: presign -> GCS PUT -> confirm -> preview -> citations job -> poll -> result
      .mockResolvedValueOnce(json({ fileId: "01JPDF01", uploadUrl: "https://storage.googleapis.com/bucket/pdf1" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(json({ id: "01JPDF01", filename: "Brief.pdf", text: "See [2020] SGCA 1." }))
      .mockResolvedValueOnce(json({ jobId: "j-cit", pollUrl: "/jobs/j-cit", status: "queued" }))
      .mockResolvedValueOnce(json({ id: "j-cit", type: "citation_check", status: "completed", createdAt: "2026-12-22" }))
      .mockResolvedValueOnce(json({
        id: "j-cit",
        status: "completed",
        result: {
          jobType: "citation_check",
          total: 1,
          results: [{ citation: "[2020] SGCA 1", status: "verified", sourceUrl: "https://elefant.legal/c/1" }],
        },
      }))
      // Second attachment: presign -> GCS PUT -> confirm -> 422 no_text_layer
      .mockResolvedValueOnce(json({ fileId: "01JSCAN1", uploadUrl: "https://storage.googleapis.com/bucket/scan1" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(json({
        error: true,
        statusCode: 422,
        data: { message: "No text layer found", detail: { reason: "no_text_layer" } },
      }, 422));

    renderPanel({ signedIn: true });

    const briefRow = screen.getByText("Brief.pdf").closest("li")!;
    fireEvent.click(within(briefRow).getByRole("button", { name: "Check citations" }));
    expect(await screen.findByText("Checked 1 citation: Found 1, Name differs 0, Not found in the corpus 0, Not checked 0.")).toBeInTheDocument();
    expect(String(fetchSpy.mock.calls[3]![0])).toMatch(/\/files\/01JPDF01\/preview$/);
    expect(sentBody(4)).toEqual({ text: "See [2020] SGCA 1." });

    const scanRow = screen.getByText("Scan.pdf").closest("li")!;
    fireEvent.click(within(scanRow).getByRole("button", { name: "Check citations" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/no searchable text layer/i);
    // Must not call /citations/check after 422 no_text_layer
    expect(fetchSpy).toHaveBeenCalledTimes(11);
  });

  it("rejects Url cloud attachments without calling fetch()", async () => {
    setupReadWithAttachments(
      [{ id: "a-url", name: "Cloud.docx", size: 512, contentType: "", attachmentType: "cloud", isInline: false }],
      { "a-url": { content: "https://contoso.sharepoint.com/cloud.docx", format: "url" } },
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    renderPanel({ signedIn: true });
    const row = screen.getByText("Cloud.docx").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Review" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/cloud link/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("Outlook read-mode Save .eml to owned Briefcase", () => {
  it("shows shared-mailbox warning and saves CRLF-stripped .eml + attachments to an owned briefcase", async () => {
    stubMailbox({ mode: "read", body: "Please execute the agreement." });
    Object.assign(Office.context, {
      requirements: { isSetSupported: (set: string, version: string) => set === "Mailbox" && version === "1.8" },
    });
    Object.assign(Office.context.mailbox, { userProfile: { emailAddress: "lawyer@firm.test" } });
    Object.assign(Office.context.mailbox.item, {
      subject: "NDA\r\nBcc: evil@attacker.test",
      from: { displayName: "Client", emailAddress: "client@acme.test" },
      to: [{ emailAddress: "deals@firm.test" }],
      dateTimeCreated: new Date("2026-12-01T10:00:00Z"),
      getSharedPropertiesAsync: (done: (res: unknown) => void) =>
        done({ status: "succeeded", value: { owner: "deals@firm.test" } }),
      attachments: [
        { id: "a1", name: "Schedule.pdf", size: 500, contentType: "application/pdf", attachmentType: "file", isInline: false },
        { id: "a2", name: "pixel.gif", size: 100, contentType: "image/gif", attachmentType: "file", isInline: true },
        { id: "a3", name: "Link.docx", size: 300, contentType: "", attachmentType: "cloud", isInline: false },
      ],
      getAttachmentContentAsync: (id: string, done: (res: unknown) => void) => {
        if (id === "a1") done({ status: "succeeded", value: { content: btoa("%PDF-schedule"), format: "base64" } });
        else if (id === "a3") done({ status: "succeeded", value: { content: "https://onedrive.example/link.docx", format: "url" } });
      },
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ briefcases: [{ id: "bc-1", name: "Acme Matter", kind: "matter" }] }))
      // .eml upload
      .mockResolvedValueOnce(json({ fileId: "01JEML01", uploadUrl: "https://storage.googleapis.com/bucket/eml1" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }))
      // Schedule.pdf upload
      .mockResolvedValueOnce(json({ fileId: "01JATT02", uploadUrl: "https://storage.googleapis.com/bucket/att2" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }));

    renderPanel({ signedIn: true });
    // Lazily opens without fetching on mount
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Save to Briefcase" }));
    expect(await screen.findByText(/Shared mailbox \(deals@firm\.test\)/)).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "Acme Matter" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save email" }));
    expect(await screen.findByText(/Saved .*\.eml and 1 attachment to Acme Matter\./)).toBeInTheDocument();

    // Verify GET /briefcases (owned only)
    expect(String(fetchSpy.mock.calls[0]![0])).toMatch(/\/briefcases$/);
    // Verify .eml payload is CRLF-stripped RFC-5322
    const emlPutBody = fetchSpy.mock.calls[2]![1]!.body as Uint8Array;
    const emlText = new TextDecoder().decode(emlPutBody);
    const [headers] = emlText.split("\r\n\r\n");
    expect(headers!.split("\r\n").some((l) => /^Bcc:/i.test(l))).toBe(false);
    expect(sentBody(1).briefcaseId).toBe("bc-1");
    expect(sentBody(4).filename).toBe("Schedule.pdf");
    expect(sentBody(4).briefcaseId).toBe("bc-1");
    // Must never have fetched the cloud URL
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("onedrive.example"))).toBe(false);
  });
});

describe("Outlook read-mode ephemeral Draft Reply", () => {
  it("sends ephemeral: true to /draft and opens displayReplyForm with sanitized HTML", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    const displayReplyForm = vi.fn();
    Object.assign(Office.context.mailbox.item, { displayReplyForm });
    jobFlow({ jobType: "draft", draft: "Thanks **Acme**, we agree.\n\n<script>alert(1)</script>" });

    renderPanel({ signedIn: true });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "confirm agreement" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));

    expect(await screen.findByText("Opened in an Outlook reply window.")).toBeInTheDocument();
    expect(sentBody(0)).toMatchObject({
      ephemeral: true,
      supplementContext: THREAD,
    });
    expect(sentBody(0).prompt).toMatch(/confirm agreement$/);
    expect(displayReplyForm).toHaveBeenCalledOnce();
    const htmlBody = (displayReplyForm.mock.calls[0]![0] as { htmlBody: string }).htmlBody;
    expect(htmlBody).toContain("<strong>Acme</strong>");
    expect(htmlBody).not.toContain("<script>");
  });

  it("falls back to Copy when displayReplyForm fails or reply exceeds 30_000B", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    const displayReplyForm = vi.fn(() => { throw new Error("Reply form unavailable"); });
    Object.assign(Office.context.mailbox.item, { displayReplyForm });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    jobFlow({ jobType: "draft", draft: "Agreed, let us proceed." });

    renderPanel({ signedIn: true });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "proceed" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));

    expect(await screen.findByText("Agreed, let us proceed.")).toBeInTheDocument();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Agreed, let us proceed."));
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    expect(screen.getByText(/Copied the reply/)).toBeInTheDocument();
  });

  it("falls back to Copy without calling displayReplyForm when reply exceeds 30_000B", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    const displayReplyForm = vi.fn();
    Object.assign(Office.context.mailbox.item, { displayReplyForm });
    const writeText = vi.fn(async () => { throw new Error("Clipboard denied"); });
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const hugeDraft = "X".repeat(31_000);
    jobFlow({ jobType: "draft", draft: hugeDraft });

    renderPanel({ signedIn: true });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "write detailed memo" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/30 KB/);
    expect(displayReplyForm).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("clears read-mode ephemeral draft and skips displayReplyForm on ItemChanged", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    const addHandlerAsync = vi.fn();
    const removeHandlerAsync = vi.fn();
    const displayReplyForm = vi.fn();
    Object.assign(Office, { EventType: { ItemChanged: "olkItemChanged" } });
    Object.assign(Office.context.mailbox, { addHandlerAsync, removeHandlerAsync });
    Object.assign(Office.context.mailbox.item, { displayReplyForm });

    let resolveDraft!: (res: Response) => void;
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ jobId: "j-ep", pollUrl: "/jobs/j-ep", status: "queued" }))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { resolveDraft = resolve; }));

    renderPanel({ signedIn: true });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "accept" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));

    await waitFor(() => expect(resolveDraft).toBeDefined());

    // Switch email before the ephemeral draft finishes
    const nextDisplayReplyForm = vi.fn();
    const mailbox = Office.context.mailbox;
    stubMailbox({ mode: "read", body: "Completely different email." });
    Object.assign(Office.context.mailbox.item, { displayReplyForm: nextDisplayReplyForm });
    mailbox.item = Office.context.mailbox.item;
    Office.context.mailbox = mailbox;
    act(() => addHandlerAsync.mock.calls[0][1]());

    // Resolve the stale request
    await act(async () => {
      resolveDraft(json({ id: "j-ep", type: "draft", status: "completed", createdAt: "2026-12-22" }));
    });

    expect(displayReplyForm).not.toHaveBeenCalled();
    expect(nextDisplayReplyForm).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Draft a reply")).toHaveValue("");
  });
});
