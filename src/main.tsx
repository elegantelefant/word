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

const mount = (Component: typeof App | typeof OutlookApp | typeof LandingPage) => {
  const root = document.getElementById("root");
  if (!root) throw new Error("Root element not found");
  createRoot(root).render(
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
  Office.onReady((info: { host: unknown; platform: unknown }) => {
    followOfficeTheme(Office);
    mount({ app: App, outlook: OutlookApp, landing: LandingPage }[chooseComponent(info.host, import.meta.env.DEV)]);
  });
} else {
  // Without Office.js we cannot identify the host. Keep the local Word preview,
  // but use the landing page in production so Outlook never gets Word-only UI.
  mount(import.meta.env.DEV ? App : LandingPage);
}
