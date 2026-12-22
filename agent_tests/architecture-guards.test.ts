// ABOUTME: Mechanical architecture & security guards (Guard G5, #171) with 2026-12-22 Launch Audit amendments.
// ABOUTME: Locks manifest least-privilege, client.ts boundary, sourceUrl safety, HTML injection, credits, CRLF, and 401 loops.

import { createElement } from "react";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, renderHook, act, cleanup, screen, fireEvent } from "@testing-library/react";
import { MAIL_HOST } from "@/lib/mailbox";
import { apiFetch, clearToken, saveToken } from "@/api/client";
import { useAuthProvider } from "@/hooks/useAuth";
import { CitationsPanel } from "@/components/panels/CitationsPanel";
import { AuthContext, AUTH_INITIAL, type AuthContextValue } from "@/store/auth";
import { HostContext, type TextHost } from "@/store/host";
import { UpsellContext } from "@/store/upsell";
import type { MeResponse } from "@/types/api";
import { stubMailbox } from "./mailbox-stub";

const ROOT = process.cwd();
const SRC_DIR = resolve(ROOT, "src");

const ALL_MANIFESTS = [
  "manifest.xml",
  "manifest.prod.xml",
  "manifest.outlook.xml",
  "manifest.outlook.prod.xml",
] as const;

const WORD_MANIFESTS = ["manifest.xml", "manifest.prod.xml"] as const;
const OUTLOOK_MANIFESTS = ["manifest.outlook.xml", "manifest.outlook.prod.xml"] as const;
const PROD_MANIFESTS = ["manifest.prod.xml", "manifest.outlook.prod.xml"] as const;

const APPROVED_APP_DOMAINS = [
  "https://elefant.legal",
  "https://accounts.google.com",
  "https://login.microsoftonline.com",
  "https://login.live.com",
] as const;
const APPROVED_APP_DOMAIN_SET = new Set<string>(APPROVED_APP_DOMAINS);

const PERMITTED_HTML_SERIALIZATION_FILES = new Set([
  "src/lib/mailbox.ts",
  "src/lib/reply-html.ts",
]);

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results.sort();
}

function parseSource(filePath: string): ts.SourceFile {
  const text = readFileSync(filePath, "utf8");
  const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind);
}

function visitAst(node: ts.Node, visitor: (current: ts.Node) => void): void {
  visitor(node);
  ts.forEachChild(node, (child) => visitAst(child, visitor));
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.EqualsToken ||
    kind === ts.SyntaxKind.PlusEqualsToken ||
    kind === ts.SyntaxKind.MinusEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  clearToken();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("G5.1 Manifest least-privilege negative ratchet", () => {
  it.each(ALL_MANIFESTS)("%s forbids ReadWriteMailbox and FullTrust", (manifestFile) => {
    const xml = readFileSync(resolve(ROOT, manifestFile), "utf8");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    expect(doc.querySelector("parsererror")).toBeNull();
    expect(xml).not.toMatch(/ReadWriteMailbox|FullTrust/i);
  });

  it.each(WORD_MANIFESTS)("%s enforces exact ReadWriteDocument permission", (manifestFile) => {
    const xml = readFileSync(resolve(ROOT, manifestFile), "utf8");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    expect(doc.querySelector("parsererror")).toBeNull();
    const permissions = Array.from(doc.querySelectorAll("Permissions"), (el) => el.textContent?.trim());
    expect(permissions).toEqual(["ReadWriteDocument"]);
  });

  it.each(OUTLOOK_MANIFESTS)("%s enforces exact ReadWriteItem permission and Mailbox 1.4 requirement", (manifestFile) => {
    const xml = readFileSync(resolve(ROOT, manifestFile), "utf8");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    expect(doc.querySelector("parsererror")).toBeNull();
    const permissions = Array.from(doc.querySelectorAll("Permissions"), (el) => el.textContent?.trim());
    expect(permissions).toEqual(["ReadWriteItem"]);

    const baseSet = doc.documentElement.querySelector(":scope > Requirements > Sets > Set");
    expect(baseSet).not.toBeNull();
    expect(baseSet?.getAttribute("Name")).toBe("Mailbox");
    expect(baseSet?.getAttribute("MinVersion")).toBe("1.4");
  });

  it.each(ALL_MANIFESTS)("%s restricts <AppDomain> strictly to the approved allowlist", (manifestFile) => {
    const xml = readFileSync(resolve(ROOT, manifestFile), "utf8");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    expect(doc.querySelector("parsererror")).toBeNull();

    const domains = Array.from(doc.querySelectorAll("AppDomains > AppDomain"), (el) => el.textContent?.trim() ?? "");
    expect(domains.length).toBeGreaterThan(0);
    expect(new Set(domains).size).toBe(domains.length);

    const disallowed = domains.filter((domain) => !APPROVED_APP_DOMAIN_SET.has(domain));
    expect(disallowed).toEqual([]);

    if ((WORD_MANIFESTS as readonly string[]).includes(manifestFile)) {
      expect(domains).toEqual([...APPROVED_APP_DOMAINS]);
    } else {
      expect(domains).toEqual([
        "https://elefant.legal",
        "https://accounts.google.com",
        "https://login.microsoftonline.com",
      ]);
    }
  });

  it.each(PROD_MANIFESTS)("%s contains zero localhost references", (manifestFile) => {
    const xml = readFileSync(resolve(ROOT, manifestFile), "utf8");
    expect(xml).not.toMatch(/localhost|127\.0\.0\.1/i);
  });
});

describe("G5.2 Orval src/api/client.ts import-free boundary guard", () => {
  it("contains zero static imports, dynamic import() calls, re-exports, or require() calls", () => {
    const clientPath = resolve(ROOT, "src/api/client.ts");
    const source = parseSource(clientPath);
    const violations: string[] = [];

    visitAst(source, (node) => {
      if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) {
        violations.push(`import declaration: ${node.getText(source)}`);
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        violations.push(`re-export: ${node.getText(source)}`);
      }
      if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          violations.push(`dynamic import(): ${node.getText(source)}`);
        }
        if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
          violations.push(`require() call: ${node.getText(source)}`);
        }
      }
    });

    expect(violations).toEqual([]);
  });
});

describe("G5.3 CitationResultItem.sourceUrl contract drift & protocol safety", () => {
  it("pins CitationResultItem (citation, status, sourceUrl) in openapi.json, src/api/citations.ts, and check-contract-drift.mjs", () => {
    const spec = JSON.parse(readFileSync(resolve(ROOT, "openapi.json"), "utf8")) as {
      components?: { schemas?: Record<string, { properties?: Record<string, unknown> }> };
    };
    const props = Object.keys(spec.components?.schemas?.CitationResultItem?.properties ?? {});
    expect(props).toEqual(expect.arrayContaining(["citation", "status", "sourceUrl"]));

    const citationsSource = parseSource(resolve(ROOT, "src/api/citations.ts"));
    const citationFinding = citationsSource.statements.find(
      (stmt): stmt is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(stmt) && stmt.name.text === "CitationFinding",
    );
    expect(citationFinding).toBeDefined();
    const findingFields = citationFinding!.members
      .filter((member): member is ts.PropertySignature => ts.isPropertySignature(member))
      .map((member) => member.name.getText(citationsSource));
    expect(findingFields).toEqual(["citation", "status", "sourceUrl"]);

    const driftScript = readFileSync(resolve(ROOT, "scripts/check-contract-drift.mjs"), "utf8");
    expect(driftScript).toContain('schema: "CitationResultItem"');
    expect(driftScript).toContain('"sourceUrl"');
  });

  it("renders only http/https CitationResultItem.sourceUrl links and blocks javascript:/data:/vbscript:/file: URLs", async () => {
    const results = [
      { citation: "[2020] SGCA 1", status: "verified", sourceUrl: "https://elefant.legal/c/1" },
      { citation: "[2021] SGHC 2", status: "verified", sourceUrl: "http://example.com/case-2" },
      { citation: "[2022] SGCA 3", status: "verified", sourceUrl: "javascript:alert(1)" },
      { citation: "[2022] SGCA 4", status: "verified", sourceUrl: "JAVASCRIPT:alert(2)" },
      { citation: "[2023] SGCA 5", status: "verified", sourceUrl: "data:text/html,<script>alert(1)</script>" },
      { citation: "[2023] SGCA 6", status: "verified", sourceUrl: "vbscript:msgbox(1)" },
      { citation: "[2024] SGCA 7", status: "verified", sourceUrl: "file:///etc/passwd" },
    ];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ jobId: "cit-sec", pollUrl: "/jobs/cit-sec", status: "queued" })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "cit-sec", type: "citation_check", status: "completed", createdAt: "2026-12-22" })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "cit-sec", status: "completed", result: { jobType: "citation_check", total: results.length, results } })));

    const auth: AuthContextValue = {
      ...AUTH_INITIAL,
      token: "tok",
      tier: "paid",
      user: {
        user: { id: "u1", email: "a@b.com", name: "Alice" },
        org: null,
        entitlements: { plan: "pro", citationChecksMonthly: 60, citationChecksDaily: 12 },
      } as unknown as MeResponse,
      login: async () => {},
      logout: () => {},
    };

    const host: TextHost = {
      noun: "document",
      ready: () => true,
      selection: async () => "",
      body: async () => "See [2020] SGCA 1 and others.",
      insert: async () => {},
    };

    const { container } = render(
      createElement(
        UpsellContext,
        { value: true },
        createElement(
          AuthContext,
          { value: auth },
          createElement(HostContext, { value: host }, createElement(CitationsPanel)),
        ),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Check citations" }));
    await screen.findByText("[2020] SGCA 1");

    const sourceLinks = Array.from(container.querySelectorAll('a[aria-label^="Source for "]'));
    const hrefs = sourceLinks.map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://elefant.legal/c/1", "http://example.com/case-2"]);
    for (const anchor of container.querySelectorAll("a[href]")) {
      const href = anchor.getAttribute("href") ?? "";
      expect(href).toMatch(/^https?:\/\//i);
      expect(href).not.toMatch(/^\s*(javascript|data|vbscript|file):/i);
    }
  });
});

describe("G5.4 HTML injection guard (amended 2026-12-22) & MAIL_HOST CRLF safety", () => {
  it("bans dangerouslySetInnerHTML, document.write, direct .innerHTML assignments, and restricts read-only .innerHTML / CoercionType.Html to mailbox/reply-html", () => {
    const files = walkSourceFiles(SRC_DIR);
    const violations: string[] = [];

    for (const filePath of files) {
      const rel = relative(ROOT, filePath).replaceAll("\\", "/");
      const source = parseSource(filePath);
      const htmlSerializationAllowed = PERMITTED_HTML_SERIALIZATION_FILES.has(rel);

      visitAst(source, (node) => {
        // Ban dangerouslySetInnerHTML anywhere in src/
        if (ts.isJsxAttribute(node) && node.name.getText(source) === "dangerouslySetInnerHTML") {
          violations.push(`${rel}: dangerouslySetInnerHTML is forbidden`);
        }
        if (ts.isPropertyAssignment(node) && node.name.getText(source).replace(/^["']|["']$/g, "") === "dangerouslySetInnerHTML") {
          violations.push(`${rel}: dangerouslySetInnerHTML property is forbidden`);
        }

        // Ban document.write / document.writeln anywhere in src/
        if (
          ts.isPropertyAccessExpression(node) &&
          (node.name.text === "write" || node.name.text === "writeln") &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "document"
        ) {
          violations.push(`${rel}: document.${node.name.text} is forbidden`);
        }

        // Ban insertAdjacentHTML anywhere in src/
        if (ts.isPropertyAccessExpression(node) && node.name.text === "insertAdjacentHTML") {
          violations.push(`${rel}: insertAdjacentHTML is forbidden`);
        }

        // Ban outerHTML assignment anywhere in src/
        if (
          ts.isBinaryExpression(node) &&
          isAssignmentOperator(node.operatorToken.kind) &&
          ts.isPropertyAccessExpression(node.left) &&
          node.left.name.text === "outerHTML"
        ) {
          violations.push(`${rel}: outerHTML assignment is forbidden`);
        }

        // Ban direct .innerHTML = assignment everywhere; allow read-only .innerHTML ONLY in mailbox.ts / reply-html.ts
        if (ts.isPropertyAccessExpression(node) && node.name.text === "innerHTML") {
          const parent = node.parent;
          const isAssigned =
            ts.isBinaryExpression(parent) &&
            parent.left === node &&
            isAssignmentOperator(parent.operatorToken.kind);

          if (isAssigned) {
            violations.push(`${rel}: direct .innerHTML assignment is forbidden`);
          } else if (!htmlSerializationAllowed) {
            violations.push(`${rel}: .innerHTML access is only permitted in mailbox.ts / reply-html.ts`);
          }
        }

        // Permit CoercionType.Html ONLY in mailbox.ts / reply-html.ts
        if (
          ts.isPropertyAccessExpression(node) &&
          node.name.text === "Html" &&
          node.expression.getText(source).endsWith("CoercionType") &&
          !htmlSerializationAllowed
        ) {
          violations.push(`${rel}: CoercionType.Html is only permitted in mailbox.ts / reply-html.ts`);
        }
      });
    }

    expect(violations).toEqual([]);
  });

  it("round-trips CRLF message bodies and multi-line replies cleanly in plain-text Outlook compose mode", async () => {
    const crlfBody = "Dear Counsel,\r\n\r\nPlease see clause 4.2.\r\nRegards,\r\nAlice";
    const { inserted } = stubMailbox({ mode: "compose", body: crlfBody });
    Object.assign(Office.context.mailbox.item.body, {
      getTypeAsync: (done: (result: unknown) => void) => done({ status: "succeeded", value: Office.CoercionType.Text }),
    });

    await expect(MAIL_HOST.body()).resolves.toBe(crlfBody);

    const multiLineReply = "Line one.\r\nLine two.\r\n\r\nBest regards,\r\nCounsel";
    const insertSpy = vi.spyOn(Office.context.mailbox.item.body, "setSelectedDataAsync");
    await MAIL_HOST.insert(multiLineReply);

    expect(insertSpy).toHaveBeenCalledTimes(1);
    expect(insertSpy.mock.calls[0]?.[1]).toEqual({ coercionType: Office.CoercionType.Text });
    expect(inserted).toEqual([multiLineReply]);
  });

  it("normalizes CRLF replies to safe HTML without injection in HTML Outlook compose mode", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: "Thread line 1\r\nThread line 2" });
    Object.assign(Office.CoercionType, { Html: "html" });
    Object.assign(Office.context.mailbox.item.body, {
      getTypeAsync: (done: (result: unknown) => void) => done({ status: "succeeded", value: "html" }),
    });

    const payload = [
      "Thank you for your note.",
      "See [authority](https://elefant.legal/c/1) and [bad](javascript:alert(1)) and [data](data:text/html,boom).",
      "",
      '<script>alert("xss")</script><img src=x onerror=alert(1)>',
    ].join("\r\n");

    await MAIL_HOST.insert(payload);

    expect(inserted).toHaveLength(1);
    const rendered = document.createElement("div");
    rendered.innerHTML = inserted[0]!;

    expect(rendered.querySelector("script, img, iframe, svg, [onerror]")).toBeNull();
    expect(rendered.querySelectorAll("p")).toHaveLength(2);
    expect(rendered.querySelector("br")).not.toBeNull();
    expect(Array.from(rendered.querySelectorAll("a"), (a) => a.getAttribute("href"))).toEqual([
      "https://elefant.legal/c/1",
    ]);
    expect(rendered.textContent).toContain('<script>alert("xss")</script><img src=x onerror=alert(1)>');
  });
});

describe("G5.5 Zero exposed credit counts ratchet across src/", () => {
  const FORBIDDEN_CREDIT_IDENTIFIERS = new Set([
    "credits",
    "creditsCharged",
    "creditsRemaining",
    "credits_remaining",
    "creditBalance",
    "credit_balance",
    "creditCost",
    "credit_cost",
    "creditPack",
    "credit_pack",
    "monthlyGrant",
    "monthly_grant",
  ]);

  it("never reads credit balance/cost fields or exposes credit wording in non-generated src/", () => {
    const files = walkSourceFiles(SRC_DIR).filter(
      (filePath) => !relative(ROOT, filePath).replaceAll("\\", "/").startsWith("src/api/generated/"),
    );
    const violations: string[] = [];

    for (const filePath of files) {
      const rel = relative(ROOT, filePath).replaceAll("\\", "/");
      const source = parseSource(filePath);

      visitAst(source, (node) => {
        if (ts.isPropertyAccessExpression(node) && FORBIDDEN_CREDIT_IDENTIFIERS.has(node.name.text)) {
          violations.push(`${rel}: forbidden credit property access ".${node.name.text}"`);
        }

        if (
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)
        ) {
          const value = node.text;
          // Allow the single backend error-reason code used for plan-limit classification (never rendered to users).
          if (rel === "src/lib/plan-features.ts" && value === "credits_exhausted") return;
          if (/\bcredits?\b/i.test(value)) {
            violations.push(`${rel}: exposed credit string literal ${JSON.stringify(value)}`);
          }
        }

        if (ts.isJsxText(node) && /\bcredits?\b/i.test(node.text)) {
          violations.push(`${rel}: exposed credit JSX text ${JSON.stringify(node.text.trim())}`);
        }
      });
    }

    expect(violations).toEqual([]);
  });
});

describe("G5.6 401 no-logout-loop contract", () => {
  const PAID_ME = {
    user: { id: "u1", email: "a@b.com", name: "Alice" },
    org: { id: "o1", name: "LegalCo", slug: "legalco", accountType: "commercial" },
    entitlements: { source: "none", plan: "pro", expiresAt: null },
  };

  beforeEach(() => {
    localStorage.clear();
    clearToken();
  });

  it("transitions to needsReauth once across repeated/concurrent 401 action responses without looping /me or opening login dialog", async () => {
    saveToken("active-tok");
    let meCalls = 0;
    const displayDialogAsync = vi.fn();
    vi.stubGlobal("Office", {
      context: { ui: { displayDialogAsync } },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/me")) {
        meCalls += 1;
        return new Response(JSON.stringify(PAID_ME), { status: 200 });
      }
      return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
    });

    let result!: ReturnType<typeof renderHook<ReturnType<typeof useAuthProvider>, unknown>>["result"];
    await act(async () => {
      ({ result } = renderHook(() => useAuthProvider()));
    });
    expect(result.current.token).toBe("active-tok");
    expect(meCalls).toBe(1);

    // Fire repeated & concurrent 401s across action endpoints using the real apiFetch wrapper.
    await act(async () => {
      await Promise.allSettled([
        apiFetch("/jobs", "active-tok"),
        apiFetch("/clauses/databases", "active-tok"),
        apiFetch("/review", "active-tok", { method: "POST", body: { text: "clause" } }),
      ]);
    });

    // Wait a tick to ensure no follow-up /me or dialog loop triggers.
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(result.current.tier).toBe("free");
    expect(meCalls).toBe(1);
    expect(displayDialogAsync).not.toHaveBeenCalled();

    const banners = screen.getAllByRole("status").filter((el) =>
      el.textContent?.includes("Your Elefant session has expired."),
    );
    expect(banners).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Sign in again" })).toHaveLength(1);
  });

  it("handles a 401 on /me on mount once without looping /me or auto-opening login dialog", async () => {
    saveToken("expired-tok");
    let meCalls = 0;
    const displayDialogAsync = vi.fn();
    vi.stubGlobal("Office", {
      context: { ui: { displayDialogAsync } },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      meCalls += 1;
      return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
    });

    let result!: ReturnType<typeof renderHook<ReturnType<typeof useAuthProvider>, unknown>>["result"];
    await act(async () => {
      ({ result } = renderHook(() => useAuthProvider()));
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.token).toBeNull();
    expect(result.current.tier).toBe("free");
    expect(meCalls).toBe(1);
    expect(displayDialogAsync).not.toHaveBeenCalled();

    const banners = screen.getAllByRole("status").filter((el) =>
      el.textContent?.includes("Your Elefant session has expired."),
    );
    expect(banners).toHaveLength(1);
  });
});
