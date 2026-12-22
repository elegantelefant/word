// ABOUTME: Tests the Outlook pane: citations and a reply while writing, a thread summary while reading.
// ABOUTME: Only Office.context.mailbox, fetch (the HTTP boundary) and the BYOK agent calls are replaced.

import { webcrypto, createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import { DraftClause } from "@/components/DraftClause";
import { MailPanel } from "@/components/panels/MailPanel";
import { OutlookApp } from "@/OutlookApp";
import { SendNoticeProvider } from "@/components/SendNotice";
import { AuthContext, AUTH_INITIAL, type AuthContextValue } from "@/store/auth";
import { SettingsContext, type Settings } from "@/store/settings";
import { HostContext } from "@/store/host";
import { MAIL_HOST, MAX_ATTACHMENT_BYTES } from "@/lib/mailbox";
import { MAX_REPLY_HTML_BYTES } from "@/lib/reply-html";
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
    expect(body.ephemeral).toBe(true);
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

describe("Outlook Phase-2 W3: Attachments Review/Citations, Save .eml & Ephemeral Draft Reply (#168)", () => {
  function attachSampleFiles(
    attachments: Array<Record<string, unknown>>,
    getContent?: (id: string, done: (r: unknown) => void) => void,
  ) {
    Object.assign(Office.context.mailbox.item, {
      attachments,
      ...(getContent ? { getAttachmentContentAsync: vi.fn(getContent) } : {}),
    });
  }

  function renderWithSendNotice({ signedIn = true, user = PRO_ME }: { signedIn?: boolean; user?: MeResponse } = {}) {
    const auth: AuthContextValue = signedIn
      ? { ...AUTH_INITIAL, token: "tok", tier: "paid", user, login: async () => {}, logout: () => {} }
      : { ...AUTH_INITIAL, login: async () => {}, logout: () => {} };
    const settings: Settings = { apiKey: "", model: "gemini-3.8-flash" };
    return render(
      <SettingsContext value={{ settings, updateSettings: () => {} }}>
        <AuthContext value={auth}>
          <HostContext value={MAIL_HOST}>
            <SendNoticeProvider>
              <MailPanel />
            </SendNoticeProvider>
          </HostContext>
        </AuthContext>
      </SettingsContext>,
    );
  }

  it("reviews a .docx attachment via upload + POST /review (fileIds) after SendNotice consent and shows AiDisclaimer", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    attachSampleFiles(
      [
        { id: "a1", name: "NDA.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 2048, isInline: false, attachmentType: "file" },
        { id: "sig", name: "logo.png", contentType: "image/png", size: 512, isInline: true, attachmentType: "file" },
        { id: "big", name: "Bundle.pdf", contentType: "application/pdf", size: MAX_ATTACHMENT_BYTES + 1, isInline: false, attachmentType: "file" },
        { id: "xls", name: "Budget.xlsx", contentType: "application/vnd.ms-excel", size: 1024, isInline: false, attachmentType: "file" },
      ],
      (_id, done) => done({ status: "succeeded", value: { format: "base64", content: btoa("PK\x03\x04docx") } }),
    );

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ fileId: "01JDOCX", uploadUrl: "https://storage.googleapis.com/b/docx" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(json({ jobId: "rev-att", pollUrl: "/jobs/rev-att", status: "queued" }))
      .mockResolvedValueOnce(json({ id: "rev-att", type: "review", status: "completed", createdAt: "2026-12-22" }))
      .mockResolvedValueOnce(
        json({
          id: "rev-att",
          status: "completed",
          result: {
            jobType: "review",
            summary: "Clause 7 creates unlimited liability.",
            issues: [{ category: "liability", severity: "high", description: "Uncapped indemnity." }],
          },
        }),
      );

    renderWithSendNotice({ signedIn: true });

    // Inline attachment is hidden; >25 MB and unsupported files are noted clearly.
    expect(screen.queryByText("logo.png")).toBeNull();
    expect(screen.getByText("NDA.docx")).toBeInTheDocument();
    expect(screen.getByText("Over 25 MB limit.")).toBeInTheDocument();
    expect(screen.getByText("Only .docx and .pdf attachments can be analysed.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Review NDA.docx" }));
    // Must wait for Elefant SendNotice consent before any network call.
    expect(await screen.findByRole("dialog", { name: "Where your text goes" })).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Clause 7 creates unlimited liability.")).toBeInTheDocument();
    expect(screen.getByText("Uncapped indemnity.")).toBeInTheDocument();
    expect(screen.getByText(/This review is generated by AI and can be wrong/)).toBeInTheDocument();

    // Verify GCS PUT did not leak Bearer token and POST /review used fileIds.
    const gcsHeaders = (fetchSpy.mock.calls[1]?.[1]?.headers ?? {}) as Record<string, string>;
    expect(gcsHeaders.Authorization).toBeUndefined();
    expect(JSON.parse(String(fetchSpy.mock.calls[3]?.[1]?.body))).toEqual({ fileIds: ["01JDOCX"] });
  });

  it("checks citations in a .pdf attachment via /files/{id}/preview -> /citations/check and handles 422 no_text_layer", async () => {
    localStorage.setItem("elefant_send_ack_elefant", "1");
    stubMailbox({ mode: "read", body: THREAD });
    attachSampleFiles(
      [
        { id: "pdf1", name: "Submissions.pdf", contentType: "application/pdf", size: 4096, isInline: false, attachmentType: "file" },
        { id: "scan1", name: "Scan.pdf", contentType: "application/pdf", size: 4096, isInline: false, attachmentType: "file" },
      ],
      (_id, done) => done({ status: "succeeded", value: { format: "base64", content: btoa("%PDF-1.7") } }),
    );

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      // 1) Submissions.pdf upload + preview + citation check
      .mockResolvedValueOnce(json({ fileId: "01JPDF1", uploadUrl: "https://storage.googleapis.com/b/pdf1" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(json({ id: "01JPDF1", filename: "Submissions.pdf", text: "See [2020] SGCA 1." }))
      .mockResolvedValueOnce(json({ jobId: "cit-att", pollUrl: "/jobs/cit-att", status: "queued" }))
      .mockResolvedValueOnce(json({ id: "cit-att", type: "citation_check", status: "completed", createdAt: "2026-12-22" }))
      .mockResolvedValueOnce(
        json({
          id: "cit-att",
          status: "completed",
          result: {
            jobType: "citation_check",
            total: 2,
            results: [
              { citation: "[2020] SGCA 1", status: "verified", sourceUrl: "https://elefant.legal/c/1" },
              { citation: "[2099] SGCA 99", status: "hallucinated", sourceUrl: "javascript:alert(1)" },
            ],
          },
        }),
      )
      // 2) Scan.pdf upload + 422 no_text_layer preview
      .mockResolvedValueOnce(json({ fileId: "01JSCAN", uploadUrl: "https://storage.googleapis.com/b/scan" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(
        json({ error: true, data: { message: "No text layer", detail: { reason: "no_text_layer" } } }, 422),
      );

    renderPanel({ signedIn: true });

    fireEvent.click(screen.getByRole("button", { name: "Check citations in Submissions.pdf" }));
    expect(await screen.findByText("[2020] SGCA 1")).toBeInTheDocument();
    expect(screen.getByText("Found")).toBeInTheDocument();
    expect(screen.getByText("Not found in the corpus")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Source for [2020] SGCA 1" })).toHaveAttribute(
      "href",
      "https://elefant.legal/c/1",
    );
    expect(screen.queryByRole("link", { name: "Source for [2099] SGCA 99" })).toBeNull();
    expect(screen.getByText(/This citation check is generated by AI and can be wrong/)).toBeInTheDocument();

    // Now test 422 no_text_layer on scanned PDF
    fireEvent.click(screen.getByRole("button", { name: "Check citations in Scan.pdf" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Scan\.pdf appears to be a scanned PDF with no selectable text layer/,
    );
    // Should stop at preview 422 and never call /citations/check for Scan.pdf
    expect(fetchSpy).toHaveBeenCalledTimes(11);
  });

  it("handles runtime AttachmentContentFormat.Url cloud links without calling fetch()", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    attachSampleFiles(
      [{ id: "c1", name: "CloudContract.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 2048, isInline: false, attachmentType: "file" }],
      (_id, done) => done({ status: "succeeded", value: { format: "url", content: "https://contoso.sharepoint.com/CloudContract.docx" } }),
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    renderPanel({ signedIn: true });
    fireEvent.click(screen.getByRole("button", { name: "Review CloudContract.docx" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/OneDrive\/SharePoint link/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("saves CRLF-safe .eml + selected attachments to an owned briefcase with shared-mailbox warning and SendNotice consent", async () => {
    stubMailbox({ mode: "read", body: "Please execute the attached NDA." });
    Object.assign(Office.context.mailbox.item, {
      subject: "NDA\r\nBcc: attacker@evil.com",
      from: { displayName: "Acme", emailAddress: "acme@example.com" },
      to: [{ emailAddress: "counsel@example.com" }],
      dateTimeCreated: new Date("2026-12-22T10:00:00Z"),
      getSharedPropertiesAsync: (done: (r: unknown) => void) =>
        done({ status: "succeeded", value: { owner: "shared-deals@firm.com" } }),
    });
    attachSampleFiles(
      [
        { id: "a1", name: "NDA.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 1024, isInline: false, attachmentType: "file" },
        { id: "a2", name: "Link.pdf", contentType: "application/pdf", size: 1024, isInline: false, attachmentType: "cloud" },
      ],
      (_id, done) => done({ status: "succeeded", value: { format: "base64", content: btoa("DOCX-DATA") } }),
    );

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      // 1) GET /briefcases when expanded
      .mockResolvedValueOnce(json({ briefcases: [{ id: "bc-owned", name: "Acme Acquisition" }] }))
      // 2) .eml presign -> GCS PUT -> confirm
      .mockResolvedValueOnce(json({ fileId: "01JEML", uploadUrl: "https://storage.googleapis.com/b/eml" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }))
      // 3) attachment presign -> GCS PUT -> confirm
      .mockResolvedValueOnce(json({ fileId: "01JATT", uploadUrl: "https://storage.googleapis.com/b/att" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(json({ ok: true }));

    renderWithSendNotice({ signedIn: true });
    // Must not fetch briefcases eagerly on mount.
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Save email to briefcase" }));
    expect(await screen.findByRole("combobox", { name: "Briefcase" })).toHaveValue("bc-owned");
    expect(screen.getByRole("note")).toHaveTextContent(/shared mailbox \(shared-deals@firm\.com\)/);

    // Cloud link checkbox is disabled; NDA.docx is checked by default.
    expect(screen.getByRole("checkbox", { name: /Link\.pdf/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /NDA\.docx/ })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Save to briefcase" }));
    expect(await screen.findByRole("dialog", { name: "Where your text goes" })).toBeInTheDocument();
    // Only GET /briefcases has run so far.
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText(/Saved .*\.eml and 1 attachment to Acme Acquisition\./)).toBeInTheDocument();

    // Verify .eml payload had CRLF stripped from headers and carried owned briefcaseId.
    const emlPresign = JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body));
    expect(emlPresign.contentType).toBe("message/rfc822");
    expect(emlPresign.briefcaseId).toBe("bc-owned");
    const emlPutBody = new TextDecoder().decode(fetchSpy.mock.calls[2]?.[1]?.body as Uint8Array);
    expect(emlPutBody.split("\r\n\r\n")[0]).not.toMatch(/\r\nBcc:/i);
    expect((fetchSpy.mock.calls[2]?.[1]?.headers as Record<string, string>).Authorization).toBeUndefined();
    const attPresign = JSON.parse(String(fetchSpy.mock.calls[4]?.[1]?.body));
    expect(attPresign).toMatchObject({ filename: "NDA.docx", briefcaseId: "bc-owned" });
  });

  it("drafts a Read-mode ephemeral reply (ephemeral: true) and opens displayReplyForm with sanitized HTML", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    const displayReplyForm = vi.fn();
    Object.assign(Office.context.mailbox.item, { displayReplyForm });
    jobFlow({ jobType: "draft", draft: "Agreed, **Thursday** works.\n<script>alert(1)</script>" });

    renderPanel({ signedIn: true });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "accept Thursday" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));

    expect(await screen.findByText("Opened reply draft in Outlook.")).toBeInTheDocument();
    expect(screen.getByText(/This reply is generated by AI and can be wrong/)).toBeInTheDocument();
    expect(sentBody(0)).toMatchObject({
      ephemeral: true,
      supplementContext: THREAD,
    });
    expect(displayReplyForm).toHaveBeenCalledTimes(1);
    const htmlBody = displayReplyForm.mock.calls[0]?.[0]?.htmlBody as string;
    expect(htmlBody).toContain("<strong>Thursday</strong>");
    expect(htmlBody).not.toContain("<script>");
  });

  it("falls back to Copy reply when Read-mode reply exceeds 30,000 UTF-8 bytes without calling displayReplyForm", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    const displayReplyForm = vi.fn();
    Object.assign(Office.context.mailbox.item, { displayReplyForm });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const longReply = "a".repeat(MAX_REPLY_HTML_BYTES + 100);
    jobFlow({ jobType: "draft", draft: longReply });

    renderPanel({ signedIn: true });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "write detailed memo" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));

    expect(await screen.findByText(/over Outlook's size limit.*Copied the reply/)).toBeInTheDocument();
    expect(displayReplyForm).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith(longReply);
    expect(screen.getByRole("button", { name: "Copy reply" })).toBeInTheDocument();
  });

  it("aborts in-flight Read-mode ephemeral reply on ItemChanged and never opens reply form for stale item", async () => {
    stubMailbox({ mode: "read", body: THREAD });
    const displayReplyForm = vi.fn();
    const addHandlerAsync = vi.fn();
    const removeHandlerAsync = vi.fn();
    Object.assign(Office, { EventType: { ItemChanged: "olkItemChanged" } });
    Object.assign(Office.context.mailbox, { addHandlerAsync, removeHandlerAsync });
    Object.assign(Office.context.mailbox.item, { displayReplyForm });

    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise(() => {});
    });

    renderPanel({ signedIn: true });
    fireEvent.change(screen.getByLabelText("Draft a reply"), { target: { value: "confirm Friday" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));

    await waitFor(() => expect(capturedSignal).toBeDefined());

    // Switch to another item while draft request is in flight.
    act(() => addHandlerAsync.mock.calls[0][1]());
    expect(capturedSignal!.aborted).toBe(true);
    expect(displayReplyForm).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Draft a reply")).toHaveValue("");
  });
});
