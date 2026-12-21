// ABOUTME: Entry point — decides between the Word pane, the Outlook pane and the landing page.
// ABOUTME: Waits for Office.onReady inside Office; shows install steps in a browser.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { OutlookApp } from "./OutlookApp";
import { LandingPage } from "./components/LandingPage";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { chooseComponent } from "./lib/mount-decision";
import { followOfficeTheme } from "./lib/theme";
import "./index.css";

type Pane = typeof App | typeof OutlookApp | typeof LandingPage;
let reactRoot: ReturnType<typeof createRoot> | undefined;
const mount = (Component: Pane) => {
  const root = document.getElementById("root");
  if (!root) throw new Error("Root element not found");
  reactRoot ??= createRoot(root);
  reactRoot.render(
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
// A stalled CDN must not leave a blank pane. A late host replaces the fallback
// through the same React root; an unchanged pane refreshes but keeps its state.
const OFFICE_READY_TIMEOUT_MS = 5000;
if (typeof Office !== "undefined") {
  let ready = false;
  const finish = (host: unknown) => {
    clearTimeout(timeout);
    mount({ app: App, outlook: OutlookApp, landing: LandingPage }[chooseComponent(host, import.meta.env.DEV)]);
  };
  const fallback = () => { if (!ready) finish(null); };
  const timeout = setTimeout(fallback, OFFICE_READY_TIMEOUT_MS);
  try {
    void Promise.resolve(Office.onReady((info: { host: unknown; platform: unknown }) => {
      if (ready) return;
      ready = true;
      followOfficeTheme(Office);
      finish(info.host);
    })).catch(fallback);
  } catch {
    fallback();
  }
} else {
  // Without Office.js we cannot identify the host. Keep the local Word preview,
  // but use the landing page in production so Outlook never gets Word-only UI.
  mount(import.meta.env.DEV ? App : LandingPage);
}
