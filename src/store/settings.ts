// ABOUTME: React context for BYOK settings — API key, model preference.
// ABOUTME: Persists to localStorage so free-tier users keep their config.

import { createContext, useContext } from "react";
import { DEFAULT_MODEL, isListedModel } from "@/lib/models";

export interface Settings {
  apiKey: string;
  model: string;
}

export interface SettingsContextValue {
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => void;
}

const STORAGE_KEY = "elefant_settings";

// Separate from the stored credentials: acknowledgement contains only a SHA-256 fingerprint.
const GOOGLE_ACK_PREFIX = "elefant_google_notice_ack_";
const memoryGoogleAcks = new Set<string>();
let memorySettings: Settings | null = null;

export async function googleKeyHash(apiKey: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(apiKey));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function hasGoogleAcknowledgement(hash: string): boolean {
  if (memoryGoogleAcks.has(hash)) return true;
  try {
    return localStorage.getItem(GOOGLE_ACK_PREFIX + hash) === "1";
  } catch {
    return false;
  }
}

export function acknowledgeGoogleKey(hash: string): void {
  try {
    localStorage.setItem(GOOGLE_ACK_PREFIX + hash, "1");
    memoryGoogleAcks.delete(hash);
  } catch {
    // Keep acknowledgement for this session when storage is blocked.
    memoryGoogleAcks.add(hash);
  }
}


export const SettingsContext = createContext<SettingsContextValue | null>(null);

function normalizeSettings(parsed: Partial<Settings>): Settings {
  return {
    apiKey: parsed.apiKey ?? "",
    // A model dropped from the picker (#71) would 404 on every review.
    model: parsed.model && isListedModel(parsed.model) ? parsed.model : DEFAULT_MODEL,
  };
}

export function loadSettings(): Settings {
  if (memorySettings !== null) {
    return normalizeSettings(memorySettings);
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return normalizeSettings(JSON.parse(raw) as Partial<Settings>);
    }
  } catch {
    // Ignore storage and parse errors
  }
  return { apiKey: "", model: DEFAULT_MODEL };
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    memorySettings = null;
  } catch {
    // Keep settings in memory for this session when storage is blocked.
    memorySettings = { ...settings };
  }
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used within SettingsProvider");
  return ctx;
}
