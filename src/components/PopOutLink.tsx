// ABOUTME: A link that opens outside the Office/Teams host in a new window, marked with the pop-out icon.
// ABOUTME: Used only for non-core pages (sign-up, support, plans); the core flow stays inside the pane/tab.

import { createContext, useContext, type ReactNode } from "react";
import { useHost } from "@/store/host";
import { signInNeedsClick } from "@/api/auth";

export type HostName = "Word" | "Outlook" | "Teams";

// Explicit host override for TeamsApp and Teams-only panels when rendered without Teams SDK sign-in registration.
export const PopOutHostContext = createContext<HostName | null>(null);

function useHostName(): HostName {
  const explicit = useContext(PopOutHostContext);
  const host = useHost();
  if (explicit) return explicit;
  if (signInNeedsClick()) return "Teams";
  return host.noun === "message" ? "Outlook" : "Word";
}

export function PopOutLink({ href, children, hostName }: { href: string; children: ReactNode; hostName?: HostName }) {
  const detected = useHostName();
  const host = hostName ?? detected;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-link hover:underline">
      {children}
      <PopOutIcon label={`Opens outside ${host}`} />
    </a>
  );
}

// Decorative without a label, for links that already announce the new tab in words.
export function PopOutIcon({ label }: { label?: string }) {
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  return (
    <svg {...a11y} width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M7 1h4v4M11 1L5.5 6.5M9.5 7.5V11h-8.5V2.5H4.5" />
    </svg>
  );
}
