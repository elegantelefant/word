// ABOUTME: Multi-host Playwright guard (#176 / Guard G5 Scope 6) covering Word, Outlook, and Teams panes.
// ABOUTME: Asserts zero console/page errors, valid ARIA landmarks/tabs, light/dark parity, and zero horizontal overflow at 320px/360px.

import { test, expect, type Page } from "@playwright/test";

type HostKind = "word" | "outlook-read" | "outlook-compose" | "teams";
type ThemeMode = "light" | "dark";

const VIEWPORTS = [
  { label: "320px", width: 320, height: 700 },
  { label: "360px", width: 360, height: 700 },
] as const;

const THEMES: readonly ThemeMode[] = ["light", "dark"];

function buildOfficeStub(host: "Word" | "Outlook", mode: "read" | "compose" | null, theme: ThemeMode): string {
  const bodyBackgroundColor = theme === "dark" ? "#1E1E1E" : "#FFFFFF";
  const mailboxItem =
    mode === "read"
      ? `{
          subject: "NDA Review Request",
          body: {
            getAsync: (_type, done) => done({ status: "succeeded", value: "Please review clause 5." }),
            setSelectedDataAsync: (_text, _opts, done) => done({ status: "succeeded", value: undefined }),
          },
          displayReplyForm: () => {},
        }`
      : `{
          body: {
            getAsync: (_type, done) => done({ status: "succeeded", value: "Draft reply body." }),
            getTypeAsync: (done) => done({ status: "succeeded", value: "text" }),
            setSelectedDataAsync: (_text, _opts, done) => done({ status: "succeeded", value: undefined }),
          },
          getSelectedDataAsync: (_type, done) => done({ status: "succeeded", value: { data: "", sourceProperty: "body" } }),
        }`;

  const contextBody =
    host === "Outlook"
      ? `mailbox: {
          item: ${mailboxItem},
          addHandlerAsync: () => {},
          removeHandlerAsync: () => {},
        }`
      : `document: {
          addHandlerAsync: () => {},
          removeHandlerAsync: () => {},
        }`;

  return `
    window.Office = {
      HostType: { Word: "Word", Outlook: "Outlook" },
      CoercionType: { Text: "text", Html: "html" },
      AsyncResultStatus: { Succeeded: "succeeded", Failed: "failed" },
      EventType: { OfficeThemeChanged: "officeThemeChanged", ItemChanged: "olkItemChanged" },
      context: {
        officeTheme: { bodyBackgroundColor: "${bodyBackgroundColor}" },
        ${contextBody}
      },
      onReady: (cb) => {
        const info = { host: "${host}", platform: "OfficeOnline" };
        if (typeof cb === "function") cb(info);
        return Promise.resolve(info);
      },
    };
  `;
}

function attachErrorGuards(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  return { consoleErrors, pageErrors };
}

async function assertZeroHorizontalOverflow(page: Page, context: string) {
  const metrics = await page.evaluate(() => ({
    docScrollWidth: document.documentElement.scrollWidth,
    docClientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
    bodyClientWidth: document.body.clientWidth,
  }));

  expect(
    metrics.docScrollWidth,
    `${context}: documentElement horizontal overflow (${metrics.docScrollWidth} > ${metrics.docClientWidth})`,
  ).toBeLessThanOrEqual(metrics.docClientWidth);
  expect(
    metrics.bodyScrollWidth,
    `${context}: body horizontal overflow (${metrics.bodyScrollWidth} > ${metrics.bodyClientWidth})`,
  ).toBeLessThanOrEqual(metrics.bodyClientWidth);
}

async function bootHost(page: Page, host: HostKind, theme: ThemeMode, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: theme });

  if (host === "teams") {
    await page.goto("/teams.html");
    await expect(page.getByRole("main")).toBeVisible();
    await page.evaluate((dark) => {
      document.documentElement.classList.toggle("dark", dark);
    }, theme === "dark");
    return;
  }

  const officeHost = host === "word" ? "Word" : "Outlook";
  const outlookMode = host === "outlook-read" ? "read" : host === "outlook-compose" ? "compose" : null;
  const stub = buildOfficeStub(officeHost, outlookMode, theme);

  await page.route("https://appsforoffice.microsoft.com/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/javascript; charset=utf-8",
      body: stub,
    });
  });

  await page.goto("/");
  await expect(page.getByRole("main")).toBeVisible();
}

test.describe("Multi-host pane zero-error, landmark, theme & narrow-viewport guards (#176)", () => {
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`Word pane (${viewport.label}, ${theme}): 0 errors, landmarks, labelled tabs, Settings headings, 0 overflow`, async ({ page }) => {
        const { consoleErrors, pageErrors } = attachErrorGuards(page);
        await bootHost(page, "word", theme, viewport);

        // Theme applied via followOfficeTheme(Office)
        const hasDarkClass = await page.evaluate(() => document.documentElement.classList.contains("dark"));
        expect(hasDarkClass).toBe(theme === "dark");

        // Landmarks as ARIA roles
        await expect(page.getByRole("banner")).toBeVisible();
        await expect(page.getByRole("main")).toBeVisible();
        await expect(page.getByRole("contentinfo")).toBeVisible();

        // Tablist (<nav role="tablist">) and labelled tab controls
        const tablist = page.getByRole("tablist");
        await expect(tablist).toBeVisible();
        await expect(page.locator("nav[role='tablist']")).toBeVisible();

        for (const label of ["Review", "Clauses", "Mammoth", "Citations", "History"]) {
          const tab = tablist.getByRole("tab", { name: new RegExp(`^${label}`) });
          await expect(tab).toBeVisible();
        }
        await expect(tablist.getByRole("tab", { name: "Review" })).toHaveAttribute("aria-selected", "true");

        await assertZeroHorizontalOverflow(page, `Word ${viewport.label} ${theme} main`);

        // Open Settings overlay and verify valid headings + zero overflow
        await page.getByRole("contentinfo").getByRole("button", { name: "Settings" }).click();
        await expect(page.getByRole("heading", { name: "API Key (BYOK)" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Model" })).toBeVisible();
        await assertZeroHorizontalOverflow(page, `Word ${viewport.label} ${theme} settings`);
        await page.getByRole("button", { name: "Close" }).click();

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
      });

      test(`Outlook read pane (${viewport.label}, ${theme}): 0 errors, landmarks, thread action, 0 overflow`, async ({ page }) => {
        const { consoleErrors, pageErrors } = attachErrorGuards(page);
        await bootHost(page, "outlook-read", theme, viewport);

        const hasDarkClass = await page.evaluate(() => document.documentElement.classList.contains("dark"));
        expect(hasDarkClass).toBe(theme === "dark");

        await expect(page.getByRole("banner")).toBeVisible();
        await expect(page.getByRole("main")).toBeVisible();
        await expect(page.getByRole("contentinfo")).toBeVisible();
        await expect(page.getByRole("main").getByRole("button", { name: "Summarise this thread" })).toBeVisible();
        await expect(page.getByRole("tablist")).toHaveCount(0);

        await assertZeroHorizontalOverflow(page, `Outlook read ${viewport.label} ${theme}`);

        // Open Settings overlay and verify valid headings + zero overflow
        await page.getByRole("contentinfo").getByRole("button", { name: "Settings" }).click();
        await expect(page.getByRole("heading", { name: "API Key (BYOK)" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Model" })).toBeVisible();
        await assertZeroHorizontalOverflow(page, `Outlook read ${viewport.label} ${theme} settings`);
        await page.getByRole("button", { name: "Close" }).click();

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
      });

      test(`Outlook compose pane (${viewport.label}, ${theme}): 0 errors, landmarks, compose actions, 0 overflow`, async ({ page }) => {
        const { consoleErrors, pageErrors } = attachErrorGuards(page);
        await bootHost(page, "outlook-compose", theme, viewport);

        const hasDarkClass = await page.evaluate(() => document.documentElement.classList.contains("dark"));
        expect(hasDarkClass).toBe(theme === "dark");

        await expect(page.getByRole("banner")).toBeVisible();
        await expect(page.getByRole("main")).toBeVisible();
        await expect(page.getByRole("contentinfo")).toBeVisible();
        await expect(page.getByRole("main")).toContainText("Citation checking needs an Elefant account");
        await expect(page.getByRole("main").getByLabel("Draft a reply")).toBeVisible();

        await assertZeroHorizontalOverflow(page, `Outlook compose ${viewport.label} ${theme}`);

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
      });

      test(`Teams personal tab (${viewport.label}, ${theme}): 0 errors, landmarks, labelled controls, 0 overflow`, async ({ page }) => {
        const { consoleErrors, pageErrors } = attachErrorGuards(page);
        await bootHost(page, "teams", theme, viewport);

        const hasDarkClass = await page.evaluate(() => document.documentElement.classList.contains("dark"));
        expect(hasDarkClass).toBe(theme === "dark");

        await expect(page.getByRole("banner")).toBeVisible();
        await expect(page.getByRole("main")).toBeVisible();
        await expect(page.getByRole("contentinfo")).toBeVisible();

        await expect(page.getByRole("banner").getByRole("button", { name: "Settings & sign in" })).toBeVisible();
        await expect(page.getByRole("main").getByLabel("Paste the text to review")).toBeVisible();
        await expect(page.getByRole("main").getByLabel("Draft a clause")).toBeVisible();

        await assertZeroHorizontalOverflow(page, `Teams ${viewport.label} ${theme} main`);

        // Open Settings overlay and verify valid headings + zero overflow
        await page.getByRole("banner").getByRole("button", { name: "Settings & sign in" }).click();
        await expect(page.getByRole("heading", { name: "API Key (BYOK)" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Model" })).toBeVisible();
        await assertZeroHorizontalOverflow(page, `Teams ${viewport.label} ${theme} settings`);
        await page.getByRole("button", { name: "Close" }).click();

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
      });
    }
  }
});
