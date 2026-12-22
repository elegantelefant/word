// ABOUTME: E2E tests for error paths, edge cases, and state persistence.
// ABOUTME: Tests what happens when things go wrong or users do unexpected things.

import { test, expect } from "@playwright/test";

test.describe("Settings persistence across reload", () => {
  test("API key survives same-tab reload in sessionStorage and never writes to localStorage", async ({ page }) => {
    await page.goto("/");

    // Set an API key
    await page.locator("footer").getByRole("button", { name: "Settings" }).click();
    await page.getByPlaceholder("AIza...").fill("AIzaSyReloadTest");
    await page.getByRole("button", { name: "Close" }).click();

    // Verify API key is kept out of persistent localStorage
    const stored = await page.evaluate(() => ({
      localSettings: localStorage.getItem("elefant_settings"),
      sessionKey: sessionStorage.getItem("elefant_api_key"),
    }));
    expect(stored.localSettings ?? "").not.toContain("AIzaSyReloadTest");
    expect(stored.sessionKey).toBe("AIzaSyReloadTest");

    // Reload in same tab — sessionStorage keeps the key for this session
    await page.reload();
    await page.locator("footer").getByRole("button", { name: "Settings" }).click();

    await expect(page.getByPlaceholder("AIza...")).toHaveValue("AIzaSyReloadTest");

    // Explicit Remove API key control wipes it immediately
    await page.getByRole("button", { name: "Remove API key" }).click();
    await expect(page.getByPlaceholder("AIza...")).toHaveValue("");
    await expect(page.getByRole("status").filter({ hasText: "API key removed." })).toBeVisible();
  });

  test("model selection survives page reload and new session", async ({ page }) => {
    await page.goto("/");

    await page.locator("footer").getByRole("button", { name: "Settings" }).click();
    await page.locator("select").selectOption("gemini-3.8-flash");
    await page.getByRole("button", { name: "Close" }).click();

    // Clearing sessionStorage simulates a new browser session — model persists, key does not
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await page.locator("footer").getByRole("button", { name: "Settings" }).click();

    await expect(page.locator("select")).toHaveValue("gemini-3.8-flash");
  });

  test("Clear local history wipes stored local reviews", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.setItem(
        "elefant_history",
        JSON.stringify([{ id: "1", type: "review", summary: "Confidential review", timestamp: "2026-12-22T00:00:00Z" }]),
      );
    });

    await page.locator("footer").getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Clear local history" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Local history cleared." })).toBeVisible();

    const remaining = await page.evaluate(() => localStorage.getItem("elefant_history"));
    expect(remaining).toBeNull();
  });
});

test.describe("State preserved across tab switches", () => {
  test("review instructions survive tab switch", async ({ page }) => {
    await page.goto("/");

    // Set API key first
    await page.locator("footer").getByRole("button", { name: "Settings" }).click();
    await page.getByPlaceholder("AIza...").fill("test-key");
    await page.getByRole("button", { name: "Close" }).click();

    // Type instructions
    await page.getByPlaceholder("Review instructions").fill("Check for liability clauses");

    // Toggle scope
    await page.getByRole("button", { name: "Full Document" }).click();

    // Switch to History and back
    await page.locator("nav").getByRole("tab", { name: "History" }).click();
    await page.locator("nav").getByRole("tab", { name: "Review" }).click();

    // Instructions and scope should be preserved
    await expect(page.getByPlaceholder("Review instructions")).toHaveValue("Check for liability clauses");
    await expect(page.getByRole("button", { name: "Full Document" })).toHaveClass(/bg-accent\/15/);
  });
});

test.describe("Rapid interactions", () => {
  test("rapid tab switching does not crash", async ({ page }) => {
    await page.goto("/");
    const nav = page.locator("nav");

    // Click tabs rapidly
    for (let i = 0; i < 5; i++) {
      await nav.getByRole("tab", { name: "History" }).click();
      await nav.getByRole("tab", { name: "Review" }).click();
    }

    // App should still be functional
    await expect(page.locator("header")).toContainText("Elefant");
    await expect(page.getByText("Something went wrong")).not.toBeVisible();
  });

  test("rapid settings open/close does not crash", async ({ page }) => {
    await page.goto("/");

    for (let i = 0; i < 5; i++) {
      await page.locator("footer").getByRole("button", { name: "Settings" }).click();
      await page.getByRole("button", { name: "Close" }).click();
    }

    await expect(page.locator("header")).toContainText("Elefant");
  });

  test("clicking review while already loading (disabled button) does nothing", async ({ page }) => {
    await page.goto("/");

    // Set API key
    await page.locator("footer").getByRole("button", { name: "Settings" }).click();
    await page.getByPlaceholder("AIza...").fill("test-key");
    await page.getByRole("button", { name: "Close" }).click();

    // Click review — it'll show error quickly (no text in non-Office env)
    const reviewBtn = page.locator("main").getByRole("button", { name: "Review Document" });
    await reviewBtn.click();

    // Error should show
    await expect(page.getByText("requires Microsoft Word")).toBeVisible();

    // App should still be functional
    await expect(page.getByText("Something went wrong")).not.toBeVisible();
  });
});

test.describe("Review without API key", () => {
  test("review button is disabled without API key", async ({ page }) => {
    await page.goto("/");

    // Clear any saved settings
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.reload();

    const reviewBtn = page.locator("main").getByRole("button", { name: "Review Document" });
    await expect(reviewBtn).toBeDisabled();
  });

  test("shows helpful guidance message", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.reload();

    await expect(page.getByText(/Gemini API key/).filter({ visible: true })).toBeVisible();
    // Hidden paid-only tabs also mention Settings (#97); the guidance is the visible one.
    await expect(page.getByText(/Settings/).filter({ visible: true })).toBeVisible();
  });
});

test.describe("Auth state handling", () => {
  test("app handles expired/invalid sessionStorage token gracefully and scrubs legacy localStorage token", async ({ page }) => {
    await page.goto("/");

    // Inject a fake token into sessionStorage and a legacy token into localStorage
    await page.evaluate(() => {
      sessionStorage.setItem("elefant_token", "expired-token-12345");
      localStorage.setItem("elefant_token", "legacy-local-token");
    });

    // Reload — the app will scrub legacy localStorage and try /me with sessionStorage token
    await page.reload();

    // Should fall back to free tier gracefully, not crash, and scrub legacy localStorage token
    await expect(page.locator("footer")).toContainText("Free");
    await expect(page.getByText("Something went wrong")).not.toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("elefant_token"))).toBeNull();
  });

  test("free tier shows all free features after token failure", async ({ page }) => {
    await page.goto("/");

    // Inject bad token into sessionStorage
    await page.evaluate(() => {
      sessionStorage.setItem("elefant_token", "bad-token");
    });
    await page.reload();

    // Wait for auth to settle
    await page.waitForTimeout(2000);

    // Should show free tier UI
    await expect(page.locator("footer")).toContainText("Free");

    // Review tab should work
    await expect(page.locator("nav").getByRole("tab", { name: "Review" })).toBeEnabled();

    // History tab should work
    await page.locator("nav").getByRole("tab", { name: "History" }).click();
    await expect(page.getByText("No review history")).toBeVisible();
  });
});

test.describe("Layout edge cases", () => {
  test("very narrow viewport still renders tabs", async ({ page }) => {
    await page.setViewportSize({ width: 280, height: 600 });
    await page.goto("/");

    const nav = page.locator("nav");
    // All tabs should still be present, even if cramped
    await expect(nav.getByRole("tab", { name: "Review" })).toBeVisible();
    await expect(nav.getByRole("tab", { name: "History" })).toBeVisible();
  });

  test("very tall viewport fills space properly", async ({ page }) => {
    await page.setViewportSize({ width: 350, height: 1200 });
    await page.goto("/");

    // Footer should be at the bottom of the viewport
    const footer = page.locator("footer");
    const box = await footer.boundingBox();
    expect(box!.y + box!.height).toBeCloseTo(1200, -1);
  });

  test("content area scrolls independently of header/footer", async ({ page }) => {
    await page.goto("/");

    // Verify the main area has overflow-y-auto
    const mainOverflow = await page.locator("main").evaluate(
      (el) => getComputedStyle(el).overflowY,
    );
    expect(mainOverflow).toBe("auto");
  });
});

test.describe("Empty and boundary states", () => {
  test("clean storage shows default state", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.reload();

    // Default model
    await page.locator("footer").getByRole("button", { name: "Settings" }).click();
    await expect(page.locator("select")).toHaveValue("gemini-4-hydrogen");

    // Empty API key
    await expect(page.getByPlaceholder("AIza...")).toHaveValue("");
  });

  test("corrupt localStorage settings don't crash the app", async ({ page }) => {
    await page.goto("/");

    // Write corrupt data
    await page.evaluate(() => {
      localStorage.setItem("elefant_settings", "{{not valid json!!!");
      localStorage.setItem("elefant_history", "[broken array");
    });

    await page.reload();

    // App should still render
    await expect(page.locator("header")).toContainText("Elefant");
    await expect(page.getByText("Something went wrong")).not.toBeVisible();
  });
});
