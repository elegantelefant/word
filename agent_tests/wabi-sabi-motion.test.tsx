// ABOUTME: Pins breath tokens, local night cadence and the reduced-motion still frame.
// ABOUTME: Exercises the real wait marks and panel copy, replacing only Office and HTTP boundaries.

import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { breathDuration } from "@/lib/breath";
import { BreathMark } from "@/components/BreathMark";
import { DraftClause } from "@/components/DraftClause";
import { CitationsPanel } from "@/components/panels/CitationsPanel";
import { ClausesPanel } from "@/components/panels/ClausesPanel";
import { FullAnalysisPanel } from "@/components/panels/FullAnalysisPanel";
import { HistoryPanel } from "@/components/panels/HistoryPanel";
import { MailPanel } from "@/components/panels/MailPanel";
import { MammothPanel } from "@/components/panels/MammothPanel";
import { PastedReviewPanel } from "@/components/panels/PastedReviewPanel";
import { ReviewPanel } from "@/components/panels/ReviewPanel";
import { AuthContext, AUTH_INITIAL } from "@/store/auth";
import { SettingsContext } from "@/store/settings";
import { UIContext } from "@/store/ui";

vi.mock("@/lib/office", () => ({
  isOfficeReady: () => true,
  getSelectedText: async () => "The Supplier shall deliver the Goods.",
  getDocumentBody: async () => "The Supplier shall deliver the Goods.",
  insertText: vi.fn(),
}));

vi.mock("@/lib/mailbox", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/mailbox")>(),
  isMailboxReady: () => true,
  isComposing: () => false,
  onItemChanged: () => () => {},
}));

const source = (file: string) => readFileSync(resolve(__dirname, "../src", file), "utf-8");
const tokens = source("tokens.css");
const css = source("index.css");

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("breath motion", () => {
  it("defines the shared ease and daytime duration on root without a system colour scheme", () => {
    const root = tokens.match(/:root\s*\{([^}]+)\}/)![1];
    expect(root).toContain("--ease-breath: cubic-bezier(0.37, 0, 0.63, 1);");
    expect(root).toContain("--duration-breath: 4000ms;");
    expect(tokens).not.toContain("prefers-color-scheme");
  });

  it("breathes gently with the shared duration and easing, and slows at night via CSS attribute", () => {
    expect(css).toMatch(/@keyframes breath\s*\{\s*0%, 100%\s*\{\s*opacity: 0\.55;\s*transform: scale\(0\.92\);\s*\}\s*50%\s*\{\s*opacity: 1;\s*transform: scale\(1\);\s*\}/);
    expect(css).toMatch(/\.animate-breath\s*\{\s*animation: breath var\(--duration-breath\) var\(--ease-breath\) infinite;/);
    expect(css).toMatch(/\[data-cadence="night"\]\s*\{\s*--duration-breath: 5000ms;\s*\}/);
  });

  it("keeps a visible still frame when reduced motion is requested", () => {
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion: reduce\)\s*\{\s*\.animate-breath\s*\{\s*animation: none;\s*opacity: 0\.75;\s*transform: none;/);
    expect(css.indexOf("@media (prefers-reduced-motion: reduce)")).toBeGreaterThan(css.indexOf("animation: breath"));
  });

  it.each([
    [0, 0, 5000], [3, 59, 5000], [4, 0, 4000], [12, 0, 4000],
    [21, 59, 4000], [22, 0, 5000], [23, 59, 5000],
  ])("uses the local cadence at %i:%i", (hour, minute, duration) => {
    expect(breathDuration(new Date(2026, 11, 11, hour, minute))).toBe(duration);
  });

  it("renders a decorative token-coloured mark without inline styles and animates only while pending", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 11, 12));
    const { container, rerender } = render(<BreathMark pending size="sm" />);
    const mark = container.querySelector('[data-test="breath-mark"]')!;
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toBeEmptyDOMElement();
    expect(mark).toHaveClass("animate-breath", "bg-accent", "h-1.5", "w-1.5");
    expect(mark).not.toHaveAttribute("data-cadence");
    expect(mark).not.toHaveAttribute("style");
    expect(mark).not.toHaveAttribute("role");

    vi.setSystemTime(new Date(2026, 11, 11, 22));
    rerender(<BreathMark pending size="sm" />);
    expect(mark).toHaveAttribute("data-cadence", "night");
    expect(mark).not.toHaveAttribute("style");
    rerender(<BreathMark />);
    expect(mark).not.toHaveClass("animate-breath");
    expect(mark).toHaveClass("h-2", "w-2");
  });

  it("ships no spin, pulse or bounce animation in src", () => {
    const src = resolve(__dirname, "../src");
    const offenders = readdirSync(src, { recursive: true, encoding: "utf-8" })
      .filter((file) => /\.(?:tsx?|jsx?|css|html)$/.test(file))
      .filter((file) => /animate-(?:spin|pulse|bounce)\b/.test(readFileSync(resolve(src, file), "utf-8")));
    expect(offenders).toEqual([]);
  });
});

function renderPanel(panel: ReactNode) {
  return render(
    <SettingsContext value={{ settings: { apiKey: "", model: "gemini-4-hydrogen" }, updateSettings: () => {} }}>
      <AuthContext value={{ ...AUTH_INITIAL, tier: "paid", token: "test-token", login: async () => {}, logout: () => {} }}>
        <UIContext value={{ openSettings: () => {} }}>{panel}</UIContext>
      </AuthContext>
    </SettingsContext>,
  );
}

function expectWaitMark(label: string) {
  const line = screen.getByText(label);
  expect(line).toHaveTextContent(label);
  expect(line.textContent).not.toContain("\u2014");
  expect(line.querySelector('[data-test="breath-mark"]')).toHaveClass("animate-breath", "h-1.5", "w-1.5");
}

describe("panel busy labels", () => {
  it.each([
    { name: "Word review", Panel: ReviewPanel, action: "Review Document", busy: "Reviewing..." },
    { name: "pasted review", Panel: PastedReviewPanel, action: "Review Text", busy: "Reviewing...", field: "Paste the text to review" },
    { name: "citation check", Panel: CitationsPanel, action: "Check citations", busy: "Checking..." },
    { name: "full analysis", Panel: FullAnalysisPanel, action: "Run Full Analysis", busy: "Analyzing..." },
    { name: "Outlook summary", Panel: MailPanel, action: "Summarise this thread", busy: "Summarising..." },
  ])("pairs the $name busy copy with a small breath mark", ({ Panel, action, busy, field }) => {
    const { container } = renderPanel(<Panel />);
    expect(container.querySelector('[data-test="breath-mark"]')).toBeNull();
    if (field) fireEvent.change(screen.getByLabelText(field), { target: { value: "The Supplier shall deliver the Goods." } });
    fireEvent.click(screen.getByRole("button", { name: action }));
    expectWaitMark(busy);
    expect(screen.getByRole("button", { name: busy })).toBeDisabled();
  });

  it.each([
    { name: "clauses", Panel: ClausesPanel, busy: "Loading clauses..." },
    { name: "history", Panel: HistoryPanel, busy: "Loading history..." },
    { name: "requests", Panel: MammothPanel, busy: "Loading requests..." },
  ])("pairs both $name loading and refresh copy with marks", ({ Panel, busy }) => {
    renderPanel(<Panel />);
    expectWaitMark("Refreshing...");
    expectWaitMark(busy);
  });

  it.each(["clause", "reply"] as const)("pairs drafting a %s with a mark, clearing it on success and failure", async (kind) => {
    let finish!: (text: string) => void;
    const draft = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const { container } = renderPanel(<DraftClause kind={kind} sendsTo="elefant" copy draft={draft} />);
    fireEvent.change(screen.getByLabelText(`Draft a ${kind}`), { target: { value: "Payment terms" } });
    fireEvent.click(screen.getByRole("button", { name: `Draft ${kind}` }));
    expectWaitMark("Drafting...");
    await waitFor(() => expect(draft).toHaveBeenCalledOnce());
    await act(async () => finish("Drafted text."));
    expect(screen.getByRole("button", { name: `Draft ${kind}` })).toBeEnabled();
    expect(container.querySelector('[data-test="breath-mark"]')).toBeNull();

    draft.mockRejectedValueOnce(new Error("Draft failed."));
    fireEvent.click(screen.getByRole("button", { name: `Draft ${kind}` }));
    expectWaitMark("Drafting...");
    await screen.findByText("Draft failed.");
    expect(container.querySelector('[data-test="breath-mark"]')).toBeNull();
  });

  it("pairs opening a history result with a mark", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ jobs: [
      { id: "j1", type: "review", status: "completed", createdAt: "2026-12-11T12:00:00Z" },
    ] })));
    renderPanel(<HistoryPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    expectWaitMark("Opening...");
  });

  it("pairs creating a request with a mark", () => {
    renderPanel(<MammothPanel />);
    fireEvent.click(screen.getByRole("button", { name: "+ New" }));
    fireEvent.change(screen.getByLabelText("Request title"), { target: { value: "Review NDA" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Request" }));
    expectWaitMark("Creating...");
  });

  it.each([
    { name: "history", Panel: HistoryPanel, key: "jobs", busy: ["queued", "running"], done: ["completed", "failed"], busyLabels: ["queued", "running"], doneLabels: ["completed", "failed"] },
    { name: "requests", Panel: MammothPanel, key: "requests", busy: ["pending", "in_progress"], done: ["completed", "failed"], busyLabels: ["Pending", "In progress"], doneLabels: ["Completed", "Failed"] },
  ])("pairs only waiting $name statuses with marks", async ({ Panel, key, busy, done, busyLabels, doneLabels }) => {
    const statuses = [...busy, ...done];
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ [key]: statuses.map((status, index) => ({
      id: String(index), type: "review", requestType: "review", title: `Request ${index}`, status, createdAt: "2026-12-11T12:00:00Z",
    })) })));
    renderPanel(<Panel />);
    await screen.findByText(busyLabels[0]!);
    for (const label of busyLabels) expectWaitMark(label);
    for (const label of doneLabels) {
      expect(screen.getByText(label).querySelector('[data-test="breath-mark"]')).toBeNull();
    }
  });
});
