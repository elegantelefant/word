// ABOUTME: Entry point — decides between the Word pane, the Outlook pane and the landing page.
// ABOUTME: Waits for Office.onReady inside Office with a bounded timeout fallback; shows install steps in a browser.

import { StrictMode, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "./App";
import { OutlookApp } from "./OutlookApp";
import { LandingPage } from "./components/LandingPage";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { chooseComponent } from "./lib/mount-decision";
import { followOfficeTheme } from "./lib/theme";
import "./index.css";

export const OFFICE_READY_TIMEOUT_MS = 8000;

function OfficeBootFallback({ offline = false }: { offline?: boolean }) {
  return (
    <div role="alert" className="flex min-h-full flex-col items-center justify-center gap-3 overflow-y-auto p-4 text-center">
      <h2 className="text-sm font-semibold text-foreground">
        {offline ? "Couldn't load Elefant offline" : "Couldn't connect to Office"}
      </h2>
      <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
        {offline
          ? "Elefant needs a connection to Office to start inside this pane. Check your internet connection and reload."
          : "Office took too long to respond. Close and reopen the Elefant pane, or try reloading."}
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="rounded-md bg-primary dark:bg-primary-foreground px-4 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90"
      >
        Reload
      </button>
    </div>
  );
}

function isOfficeFrame(): boolean {
  if (/[?&#]_host_Info=/i.test(window.location.href)) return true;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

let appRoot: Root | null = null;

const mount = (Component: ComponentType) => {
  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("Root element not found");
  if (!appRoot) appRoot = createRoot(rootEl);
  appRoot.render(
    <StrictMode>
      <ErrorBoundary>
        <Component />
      </ErrorBoundary>
    </StrictMode>,
  );
};

// Office.js is loaded from the CDN in index.html, so `typeof Office` is defined
// in a plain browser tab too — and onReady fires there with host null. The host
// is what actually distinguishes a task pane from someone opening the URL.
if (typeof Office !== "undefined") {
  let settled = false;
  const timeout = setTimeout(() => {
    if (!settled) mount(() => <OfficeBootFallback />);
  }, OFFICE_READY_TIMEOUT_MS);

  try {
    Office.onReady((info: { host: unknown; platform: unknown }) => {
      settled = true;
      clearTimeout(timeout);
      followOfficeTheme(Office);
      mount({ app: App, outlook: OutlookApp, landing: LandingPage }[chooseComponent(info.host, import.meta.env.DEV)]);
    });
  } catch {
    settled = true;
    clearTimeout(timeout);
    mount(() => <OfficeBootFallback />);
  }
} else if (import.meta.env.DEV) {
  // Without Office.js we cannot identify the host. Keep the local Word preview in dev.
  mount(App);
} else if (isOfficeFrame()) {
  // Inside an Office iframe without Office.js (e.g. offline/CDN blocked): show recovery, not browser install steps.
  mount(() => <OfficeBootFallback offline />);
} else {
  // Top-level browser tab in production: show the landing page so Outlook never gets Word-only UI.
  mount(LandingPage);
}
