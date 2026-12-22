// ABOUTME: React context for BYOK settings — API key (session-only) and model preference.
// ABOUTME: Keeps BYOK API keys out of persistent localStorage while retaining non-secret model selection.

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
const API_KEY_STORAGE_KEY = "elefant_api_key";

// Separate from the stored credentials: acknowledgement contains only a SHA-256 fingerprint.
const GOOGLE_ACK_PREFIX = "elefant_google_notice_ack_";
const memoryGoogleAcks = new Set<string>();
let memoryApiKey: string | null = null;
let memoryModel: string | null = null;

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

function normalizeModel(model?: string): string {
  // A model dropped from the picker (#71) would 404 on every review.
  return model && isListedModel(model) ? model : DEFAULT_MODEL;
}

function scrubLegacyLocalStorageApiKey(): string | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<Settings> & Record<string, unknown>;
    const model = typeof parsed.model === "string" ? parsed.model : undefined;
    if ("apiKey" in parsed) {
      // Purge any legacy BYOK secret left in persistent localStorage while preserving model preference.
      localStorage.setItem(STORAGE_KEY, JSON.stringify(model ? { model } : {}));
    }
    return model;
  } catch {
    return undefined;
  }
}

function loadSessionApiKey(): string {
  if (memoryApiKey !== null) return memoryApiKey;
  try {
    return sessionStorage.getItem(API_KEY_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function loadSettings(): Settings {
  const storedModel = scrubLegacyLocalStorageApiKey();
  const model = normalizeModel(memoryModel ?? storedModel);
  const apiKey = loadSessionApiKey();
  return { apiKey, model };
}

export function saveSettings(settings: Settings): void {
  try {
    // Only non-secret model preference belongs in localStorage; writing it also scrubs legacy apiKey.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ model: settings.model }));
    memoryModel = null;
  } catch {
    // Keep model preference in memory for this session when storage is blocked.
    memoryModel = settings.model;
  }

  try {
    if (settings.apiKey) {
      sessionStorage.setItem(API_KEY_STORAGE_KEY, settings.apiKey);
    } else {
      sessionStorage.removeItem(API_KEY_STORAGE_KEY);
    }
    memoryApiKey = null;
  } catch {
    // Keep API key in memory for this session when storage is blocked.
    memoryApiKey = settings.apiKey;
  }
}

export function clearApiKey(): void {
  memoryApiKey = null;
  try {
    sessionStorage.removeItem(API_KEY_STORAGE_KEY);
  } catch {
    // A host may block storage; clearing in-memory credentials must still succeed.
  }
  scrubLegacyLocalStorageApiKey();
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used within SettingsProvider");
  return ctx;
}
