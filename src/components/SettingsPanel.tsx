// ABOUTME: Settings panel for BYOK key input, model selection, and account info.
// ABOUTME: Slides over the main content when the settings gear is clicked.

import { useState } from "react";
import { clearApiKey, useSettings } from "@/store/settings";
import { useAuth } from "@/store/auth";
import { GEMINI_MODELS } from "@/lib/models";
import { getSavedToken, signInNeedsClick } from "@/api/auth";
import { clearLocalHistory } from "@/lib/history";
import { useHost } from "@/store/host";
import { PolicyLinks } from "./PolicyLinks";
import { PopOutIcon } from "./PopOutLink";
import { useUpsell } from "@/store/upsell";

const MANAGE_PLAN_URL = "https://elefant.legal/billing";

function formatPlanLabel(plan: string): string {
  if (plan.toLowerCase() === "api") return "API";
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}

interface SettingsPanelProps {
  onClose: () => void;
}

export function SettingsPanel({ onClose }: SettingsPanelProps) {
  const host = useHost();
  const hostName = signInNeedsClick() ? "Teams" : host.noun === "message" ? "Outlook" : "Word";
  const content = hostName === "Teams" ? "pasted text and draft prompts" : `${host.noun} content`;
  const { settings, updateSettings } = useSettings();
  const { tier, user, error, login, logout } = useAuth();
  const [keyVisible, setKeyVisible] = useState(false);
  const [signInFailed, setSignInFailed] = useState(false);
  const [localDataStatus, setLocalDataStatus] = useState<string | null>(null);
  const upsell = useUpsell();

  const plan = typeof user?.entitlements?.plan === "string" && user.entitlements.plan
    ? formatPlanLabel(user.entitlements.plan)
    : null;

  const signIn = () => {
    setSignInFailed(false);
    login().catch(() => setSignInFailed(true));
  };

  const handleSignOut = () => {
    logout();
    if (settings.apiKey) updateSettings({ apiKey: "" });
  };

  const handleRemoveApiKey = () => {
    clearApiKey();
    updateSettings({ apiKey: "" });
    setKeyVisible(false);
    setLocalDataStatus("API key removed.");
  };

  const handleClearLocalHistory = () => {
    clearLocalHistory();
    setLocalDataStatus("Local history cleared.");
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
        <span className="text-sm font-semibold text-foreground">Settings</span>
        <button onClick={onClose} className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="Close">
          <XIcon />
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-3">
        {/* Account section */}
        {tier === "paid" && user && (
          <section className="rounded-lg border border-border bg-card p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h4 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Account</h4>
              {plan && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {plan}
                </span>
              )}
            </div>
            <p className="text-sm font-medium text-foreground">{user.user.name}</p>
            {user.user.email && <p className="text-xs text-muted-foreground">{user.user.email}</p>}
            {user.org && <p className="text-xs text-muted-foreground">{user.org.name}</p>}
            <div className="mt-2.5 flex items-center gap-3">
              <button type="button" onClick={handleSignOut} className="text-xs text-destructive transition-colors hover:text-foreground">
                Sign out
              </button>
              {upsell && (
                <a
                  href={MANAGE_PLAN_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-xs text-link underline underline-offset-4 hover:text-link/80"
                >
                  Manage plan<PopOutIcon label={`Opens outside ${hostName}`} />
                </a>
              )}
            </div>
          </section>
        )}

        {/* BYOK section — only for free tier */}
        {tier === "free" && (
          <section>
            <h4 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">API Key (BYOK)</h4>
            <div className="relative">
              <input
                type={keyVisible ? "text" : "password"}
                value={settings.apiKey}
                onChange={(e) => {
                  setLocalDataStatus(null);
                  updateSettings({ apiKey: e.target.value });
                }}
                placeholder="AIza..."
                aria-label="API Key (BYOK)"
                className="w-full rounded-md border border-border bg-card px-2.5 py-2 pr-12 text-xs transition-colors focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50"
              />
              <button
                type="button"
                onClick={() => setKeyVisible(!keyVisible)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label={keyVisible ? "Hide key" : "Show key"}
              >
                {keyVisible ? "Hide" : "Show"}
              </button>
            </div>
            <div className="mt-1.5 flex items-center justify-end">
              <button
                type="button"
                onClick={handleRemoveApiKey}
                disabled={!settings.apiKey}
                className="text-[11px] text-destructive transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              >
                Remove API key
              </button>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
              Get a free key from{" "}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener" className="inline-flex items-center gap-0.5 text-link underline underline-offset-4 hover:text-link/80">
                Google AI Studio<PopOutIcon label={`Opens outside ${hostName}`} />
              </a>
              . Stored in this browser. When you review or draft for free, your API key and {content} are sent to Google Gemini.
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              Outside the EEA, Switzerland and UK, Google uses prompts and responses sent with unpaid keys to improve its
              products, and human reviewers may read them (
              <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noopener" className="inline-flex items-center gap-0.5 text-link underline underline-offset-4 hover:text-link/80">
                Gemini API terms<PopOutIcon label={`Opens outside ${hostName}`} />
              </a>
              ). Use a paid-tier key for client work.
            </p>
          </section>
        )}

        {/* Model selection — only for free tier */}
        {tier === "free" && (
          <section>
            <h4 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Model</h4>
            <select
              value={settings.model}
              onChange={(e) => updateSettings({ model: e.target.value })}
              aria-label="Model"
              className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs transition-colors focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50"
            >
              {GEMINI_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </section>
        )}

        {/* Sign in for free users */}
        {tier === "free" && (
          <section className="border-t border-border pt-4">
            {error && (
              <p role="status" className="mb-2.5 text-xs text-destructive">
                {error}{" "}
                <button onClick={() => void login(getSavedToken() ?? undefined)} className="underline hover:text-destructive">
                  Try again
                </button>
              </p>
            )}
            {/* "Full features" is upsell, which the Teams Store bars on mobile; signing in itself is not. */}
            {upsell && <p className="mb-2.5 text-xs leading-relaxed text-muted-foreground">Have an Elefant account? Sign in for full features.</p>}
            <button
              onClick={signIn}
              className="w-full rounded-md bg-primary dark:bg-primary-foreground px-3 py-2.5 text-xs font-medium text-primary-foreground dark:text-primary shadow-sm transition-colors hover:bg-primary/90 dark:hover:bg-primary-foreground/90"
            >
              Sign in to Elefant
            </button>
            {signInFailed && <p role="alert" className="mt-2 text-xs text-destructive">Sign-in didn't finish. Try again.</p>}
          </section>
        )}

        {/* Local data controls */}
        <section className="border-t border-border pt-3">
          <h4 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Local Data</h4>
          <button
            type="button"
            onClick={handleClearLocalHistory}
            className="rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-foreground transition-colors hover:bg-muted"
          >
            Clear local history
          </button>
          {localDataStatus && (
            <p role="status" className="mt-1.5 text-[11px] text-muted-foreground">
              {localDataStatus}
            </p>
          )}
        </section>

        <p className="flex gap-3 border-t border-border pt-3 text-[11px]">
          <PolicyLinks />
        </p>
      </div>
    </div>
  );
}

function XIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M3 3l8 8M11 3l-8 8" />
    </svg>
  );
}
