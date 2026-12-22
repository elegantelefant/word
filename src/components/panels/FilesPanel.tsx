// ABOUTME: Elefant Files & Briefcases panel — pull/browse files, push current Word .docx, and inspect version diffs.
// ABOUTME: Branches Desktop createDocument(base64).open() vs Word Web download / confirmation-gated insertFileFromBase64.

import { useCallback, useMemo, useState } from "react";
import { BreathMark } from "@/components/BreathMark";
import { useSendNotice } from "@/components/SendNotice";
import { ApiError } from "@/api/client";
import {
  downloadFileAsBase64,
  getFileDiff,
  getFileDownloadUrl,
  listBriefcases,
  listFileVersions,
  listFiles,
  uploadDocxFile,
  type Briefcase,
  type ElefantFile,
  type FileDiffResponse,
} from "@/api/files";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useRefreshOnActive } from "@/hooks/useRefreshOnActive";
import {
  getCurrentDocumentName,
  getPullCapabilities,
  insertDocxIntoCurrentDocument,
  openDocxInNewDocument,
  readCurrentDocxBytes,
  triggerBrowserDownload,
} from "@/lib/office-file";
import { isPlanLimit } from "@/lib/plan-features";
import { useAuth } from "@/store/auth";
import { PRICING_URL, useUpsell } from "@/store/upsell";

const NEEDS_ACCOUNT = "Elefant Files needs an Elefant account. Sign in from Settings.";

export function FilesPanel({ active = true }: { active?: boolean }) {
  const { tier, token } = useAuth();

  if (tier !== "paid" || !token) {
    return <p className="py-6 text-center text-xs text-muted-foreground">{NEEDS_ACCOUNT}</p>;
  }

  return <FilesContent token={token} active={active} />;
}

interface VersionState {
  loading: boolean;
  versions: ElefantFile[];
  earlierId: string;
  laterId: string;
  comparing: boolean;
  diff: FileDiffResponse | null;
  error: string | null;
}

function FilesContent({ token, active }: { token: string; active: boolean }) {
  const announce = useSendNotice();
  const upsell = useUpsell();

  const [files, setFiles] = useState<ElefantFile[]>([]);
  const [briefcases, setBriefcases] = useState<Briefcase[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Push (save current document) form state
  const [filename, setFilename] = useState<string>(() => getCurrentDocumentName());
  const [briefcaseId, setBriefcaseId] = useState("");
  const [versionOf, setVersionOf] = useState("");
  const [saving, setSaving] = useState(false);

  // Pull state (opening/downloading/inserting)
  const [pullingId, setPullingId] = useState<string | null>(null);
  const [confirmInsertFile, setConfirmInsertFile] = useState<ElefantFile | null>(null);

  // Version history & diff disclosure per file
  const [expandedFileId, setExpandedFileId] = useState<string | null>(null);
  const [versionState, setVersionState] = useState<VersionState>({
    loading: false,
    versions: [],
    earlierId: "",
    laterId: "",
    comparing: false,
    diff: null,
    error: null,
  });

  const beginRefresh = useLatestRequest();
  const beginVersions = useLatestRequest();
  const beginDiff = useLatestRequest();

  const capabilities = getPullCapabilities();

  const refresh = useCallback(async () => {
    const isLatest = beginRefresh();
    setLoading(true);
    setError(null);
    setPlanLimit(false);

    try {
      const [fileList, briefcaseResult] = await Promise.all([
        listFiles(token),
        listBriefcases(token).catch(() => [] as Briefcase[]),
      ]);
      if (!isLatest()) return;
      setFiles(fileList);
      setBriefcases(briefcaseResult);
    } catch (err) {
      if (!isLatest()) return;
      setError(err instanceof Error ? err.message : "Failed to load Elefant Files.");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [token, beginRefresh]);

  useRefreshOnActive(active, refresh, [token]);

  const readyDocxFiles = useMemo(
    () => files.filter((f) => f.status === "ready" && isDocx(f.filename)),
    [files],
  );

  const visibleFiles = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return files;
    return files.filter((f) => f.filename.toLowerCase().includes(needle));
  }, [files, filter]);

  async function handleSaveToElefant() {
    setError(null);
    setPlanLimit(false);
    setStatusMessage(null);

    const trimmedName = filename.trim();
    if (!trimmedName) {
      setError("Enter a filename before saving.");
      return;
    }
    const normalizedName = isDocx(trimmedName) ? trimmedName : `${trimmedName}.docx`;

    if (!(await announce("elefant"))) return;

    setSaving(true);
    try {
      const bytes = await readCurrentDocxBytes();
      await uploadDocxFile(
        {
          filename: normalizedName,
          bytes,
          briefcaseId: briefcaseId || undefined,
          versionOf: versionOf || undefined,
        },
        token,
      );

      const targetBriefcase = briefcases.find((b) => b.id === briefcaseId);
      setStatusMessage(
        targetBriefcase
          ? `Saved ${normalizedName} to ${targetBriefcase.name}.`
          : `Saved ${normalizedName} to Elefant.`,
      );
      setFilename(normalizedName);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save document to Elefant.");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      setSaving(false);
    }
  }

  async function handleOpenInWord(file: ElefantFile) {
    setError(null);
    setPlanLimit(false);
    setStatusMessage(null);
    setPullingId(file.id);
    try {
      const { base64 } = await downloadFileAsBase64(file.id, token);
      await openDocxInNewDocument(base64);
      setStatusMessage(`Opened ${file.filename} in Word.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Couldn't open ${file.filename} in Word.`);
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      setPullingId(null);
    }
  }

  async function handleDownload(file: ElefantFile) {
    setError(null);
    setPlanLimit(false);
    setStatusMessage(null);
    setPullingId(file.id);
    try {
      const { downloadUrl } = await getFileDownloadUrl(file.id, token);
      triggerBrowserDownload(downloadUrl, file.filename);
      setStatusMessage(`Started download for ${file.filename}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Couldn't download ${file.filename}.`);
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      setPullingId(null);
    }
  }

  async function handleConfirmInsert(file: ElefantFile) {
    setError(null);
    setPlanLimit(false);
    setStatusMessage(null);
    setPullingId(file.id);
    try {
      const { base64 } = await downloadFileAsBase64(file.id, token);
      await insertDocxIntoCurrentDocument(base64);
      setConfirmInsertFile(null);
      setStatusMessage(`Inserted ${file.filename} into the current document.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Couldn't insert ${file.filename}.`);
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      setPullingId(null);
    }
  }

  async function handleToggleVersions(file: ElefantFile) {
    // Invalidate any in-flight diff from a previously expanded file.
    beginDiff();
    if (expandedFileId === file.id) {
      beginVersions();
      setExpandedFileId(null);
      return;
    }

    const isLatest = beginVersions();
    setExpandedFileId(file.id);
    setVersionState({
      loading: true,
      versions: [],
      earlierId: "",
      laterId: "",
      comparing: false,
      diff: null,
      error: null,
    });

    try {
      const versions = await listFileVersions(file.id, token);
      if (!isLatest()) return;
      const ready = versions.filter((v) => v.status === "ready");
      const laterId = ready[0]?.id ?? "";
      const earlierId = ready[1]?.id ?? "";
      setVersionState({
        loading: false,
        versions,
        earlierId,
        laterId,
        comparing: false,
        diff: null,
        error: null,
      });
    } catch (err) {
      if (!isLatest()) return;
      setVersionState((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : "Couldn't load version history.",
      }));
    }
  }

  async function handleCompareVersions() {
    const { laterId, earlierId } = versionState;
    if (!laterId || !earlierId || laterId === earlierId) {
      setVersionState((prev) => ({
        ...prev,
        error: "Choose two different ready versions to compare.",
      }));
      return;
    }

    const isLatest = beginDiff();
    setVersionState((prev) => ({ ...prev, comparing: true, error: null, diff: null }));
    try {
      const diff = await getFileDiff(laterId, earlierId, token);
      if (!isLatest()) return;
      setVersionState((prev) => ({ ...prev, comparing: false, diff }));
    } catch (err) {
      if (!isLatest()) return;
      setVersionState((prev) => ({
        ...prev,
        comparing: false,
        error: err instanceof Error ? err.message : "Couldn't compare versions.",
      }));
    }
  }

  return (
    <div className="space-y-3">
      <section className="space-y-2 rounded-md border border-border bg-card p-2.5">
        <h3 className="text-xs font-semibold text-foreground">Save current document</h3>

        <div className="space-y-1">
          <label htmlFor="elefant-file-name" className="block text-[11px] text-muted-foreground">
            Filename
          </label>
          <input
            id="elefant-file-name"
            aria-label="Document filename"
            type="text"
            value={filename}
            onChange={(e) => setFilename(e.target.value)}
            placeholder="Document.docx"
            className="w-full rounded border border-input bg-background px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="elefant-briefcase-select" className="block text-[11px] text-muted-foreground">
            Briefcase
          </label>
          <select
            id="elefant-briefcase-select"
            aria-label="Briefcase destination"
            value={briefcaseId}
            onChange={(e) => setBriefcaseId(e.target.value)}
            className="w-full rounded border border-input bg-background px-2 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value="">My Files (no briefcase)</option>
            {briefcases.map((briefcase) => (
              <option key={briefcase.id} value={briefcase.id}>
                {briefcase.name}
              </option>
            ))}
          </select>
        </div>

        {readyDocxFiles.length > 0 && (
          <div className="space-y-1">
            <label htmlFor="elefant-version-of" className="block text-[11px] text-muted-foreground">
              Save as new version of
            </label>
            <select
              id="elefant-version-of"
              aria-label="Version of file"
              value={versionOf}
              onChange={(e) => setVersionOf(e.target.value)}
              className="w-full rounded border border-input bg-background px-2 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            >
              <option value="">Auto (match by filename)</option>
              {readyDocxFiles.map((file) => (
                <option key={file.id} value={file.id}>
                  {file.filename} (v{file.version})
                </option>
              ))}
            </select>
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleSaveToElefant()}
          disabled={saving}
          className="w-full rounded-md bg-primary dark:bg-primary-foreground px-3 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
        >
          {saving ? <><BreathMark pending size="sm" />Saving...</> : "Save to Elefant"}
        </button>
      </section>

      {error && (
        <p role="alert" className="rounded border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
          {error}
          {upsell && planLimit && (
            <>
              {" "}
              <a href={PRICING_URL} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4">
                See plans
              </a>
            </>
          )}
        </p>
      )}

      {statusMessage && (
        <p role="status" className="rounded border border-border bg-muted/50 px-2.5 py-1.5 text-xs text-foreground">
          {statusMessage}
        </p>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-muted-foreground">Elefant Files</h4>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            aria-label="Refresh files"
            className="rounded px-2 py-1 text-xs font-medium text-foreground hover:bg-accent/10 disabled:opacity-50"
          >
            {loading ? <><BreathMark pending size="sm" />Refreshing...</> : "Refresh"}
          </button>
        </div>

        {files.length > 0 && (
          <input
            aria-label="Filter files"
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter files..."
            className="w-full rounded border border-input bg-background px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
        )}

        {loading && files.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <BreathMark pending size="sm" />Loading files...
          </p>
        ) : visibleFiles.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            {files.length === 0
              ? "No files in your Elefant account yet. Save this document to get started."
              : "No files match your filter."}
          </p>
        ) : (
          <ul className="space-y-2">
            {visibleFiles.map((file) => {
              const docx = isDocx(file.filename);
              const isPulling = pullingId === file.id;
              const isExpanded = expandedFileId === file.id;
              const isConfirmingInsert = confirmInsertFile?.id === file.id;

              return (
                <li key={file.id} className="space-y-1.5 rounded border border-border bg-card p-2">
                  <div className="flex items-start justify-between gap-2">
                    <span className="break-all text-xs font-medium text-foreground">{file.filename}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        v{file.version}
                      </span>
                      {file.status !== "ready" && <FileStatusBadge status={file.status} />}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 text-[10px] text-muted-foreground">
                    {typeof file.sizeBytes === "number" && <span>{formatBytes(file.sizeBytes)}</span>}
                    {file.updatedAt && <span>{formatDate(file.updatedAt)}</span>}
                  </div>

                  {file.status === "ready" && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {docx && capabilities.canCreateDocument && (
                        <button
                          type="button"
                          onClick={() => void handleOpenInWord(file)}
                          disabled={pullingId !== null}
                          aria-label={`Open ${file.filename} in Word`}
                          className="text-xs font-medium text-link hover:underline disabled:opacity-50"
                        >
                          {isPulling ? <><BreathMark pending size="sm" />Opening...</> : "Open in Word"}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleDownload(file)}
                        disabled={pullingId !== null}
                        aria-label={`Download ${file.filename}`}
                        className="text-xs text-link hover:underline disabled:opacity-50"
                      >
                        {isPulling && !capabilities.canCreateDocument
                          ? <><BreathMark pending size="sm" />Downloading...</>
                          : "Download"}
                      </button>

                      {docx && !capabilities.canCreateDocument && capabilities.canInsertIntoDocument && (
                        <button
                          type="button"
                          onClick={() => setConfirmInsertFile(isConfirmingInsert ? null : file)}
                          disabled={pullingId !== null}
                          aria-label={`Insert ${file.filename} into document`}
                          className="text-xs text-link hover:underline disabled:opacity-50"
                        >
                          Insert into document
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleToggleVersions(file)}
                        aria-expanded={isExpanded}
                        aria-label={`Versions for ${file.filename}`}
                        className="ml-auto text-xs text-muted-foreground hover:text-foreground"
                      >
                        {isExpanded ? "Hide versions" : "Versions"}
                      </button>
                    </div>
                  )}

                  {isConfirmingInsert && (
                    <div className="space-y-2 rounded border border-border bg-warning/10 p-2 text-xs text-foreground">
                      <p className="leading-relaxed">
                        {capabilities.warnsUnknownTrackedChanges
                          ? "Word for the web attributes inserted tracked changes to Unknown. Download the file instead to preserve tracked-change authors, or confirm to replace the current document body."
                          : "Inserting replaces the current document body with this file. Confirm to continue."}
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void handleConfirmInsert(file)}
                          disabled={pullingId !== null}
                          className="rounded bg-primary dark:bg-primary-foreground px-2.5 py-1 text-[11px] font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
                        >
                          {isPulling ? <><BreathMark pending size="sm" />Inserting...</> : "Confirm insert"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmInsertFile(null)}
                          disabled={pullingId !== null}
                          className="rounded border border-input px-2.5 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {isExpanded && (
                    <VersionHistorySection
                      state={versionState}
                      canCreateDocument={capabilities.canCreateDocument}
                      pullingId={pullingId}
                      onOpenInWord={(v) => void handleOpenInWord(v)}
                      onDownload={(v) => void handleDownload(v)}
                      onEarlierChange={(earlierId) =>
                        setVersionState((prev) => ({ ...prev, earlierId, diff: null, error: null }))
                      }
                      onLaterChange={(laterId) =>
                        setVersionState((prev) => ({ ...prev, laterId, diff: null, error: null }))
                      }
                      onCompare={() => void handleCompareVersions()}
                      onCloseDiff={() => setVersionState((prev) => ({ ...prev, diff: null }))}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

interface VersionHistorySectionProps {
  state: VersionState;
  canCreateDocument: boolean;
  pullingId: string | null;
  onOpenInWord: (file: ElefantFile) => void;
  onDownload: (file: ElefantFile) => void;
  onEarlierChange: (id: string) => void;
  onLaterChange: (id: string) => void;
  onCompare: () => void;
  onCloseDiff: () => void;
}

function VersionHistorySection({
  state,
  canCreateDocument,
  pullingId,
  onOpenInWord,
  onDownload,
  onEarlierChange,
  onLaterChange,
  onCompare,
  onCloseDiff,
}: VersionHistorySectionProps) {
  const readyVersions = state.versions.filter((v) => v.status === "ready");

  return (
    <div className="mt-1 space-y-2 border-t border-border pt-2">
      {state.loading ? (
        <p className="text-xs text-muted-foreground">
          <BreathMark pending size="sm" />Loading versions...
        </p>
      ) : (
        <>
          {state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}

          {state.versions.length > 0 && (
            <ul className="space-y-1">
              {state.versions.map((ver) => (
                <li
                  key={ver.id}
                  className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1 text-[11px]"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">v{ver.version}</span>
                    {ver.diverged && (
                      <span className="rounded bg-warning/10 px-1 py-0.5 text-[10px] text-foreground">
                        Diverged
                      </span>
                    )}
                    {ver.updatedAt && (
                      <span className="text-[10px] text-muted-foreground">
                        {formatDate(ver.updatedAt)}
                      </span>
                    )}
                  </div>
                  {ver.status === "ready" && (
                    <div className="flex shrink-0 items-center gap-2">
                      {isDocx(ver.filename) && canCreateDocument ? (
                        <button
                          type="button"
                          onClick={() => onOpenInWord(ver)}
                          disabled={pullingId !== null}
                          className="text-[11px] text-link hover:underline disabled:opacity-50"
                        >
                          Open
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onDownload(ver)}
                          disabled={pullingId !== null}
                          className="text-[11px] text-link hover:underline disabled:opacity-50"
                        >
                          Download
                        </button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {readyVersions.length >= 2 && (
            <div className="space-y-1.5 rounded border border-border bg-background p-2">
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  aria-label="Earlier version"
                  value={state.earlierId}
                  onChange={(e) => onEarlierChange(e.target.value)}
                  className="rounded border border-input bg-background px-1.5 py-1 text-[11px] text-foreground"
                >
                  {readyVersions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.version}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Later version"
                  value={state.laterId}
                  onChange={(e) => onLaterChange(e.target.value)}
                  className="rounded border border-input bg-background px-1.5 py-1 text-[11px] text-foreground"
                >
                  {readyVersions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.version}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={onCompare}
                disabled={state.comparing || !state.earlierId || !state.laterId}
                className="w-full rounded border border-input px-2 py-1 text-[11px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                {state.comparing ? <><BreathMark pending size="sm" />Comparing...</> : "Compare versions"}
              </button>
            </div>
          )}

          {state.diff && (
            <div className="space-y-2 rounded border border-border bg-background p-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-foreground">
                  Changes: v{state.diff.earlierVersion} to v{state.diff.laterVersion}
                </span>
                <button
                  type="button"
                  onClick={onCloseDiff}
                  className="text-[10px] text-muted-foreground hover:text-foreground"
                >
                  Close
                </button>
              </div>

              {state.diff.changes.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No text differences between v{state.diff.earlierVersion} and v{state.diff.laterVersion}.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {state.diff.changes.map((change, idx) => (
                    <li
                      key={`${change.anchorStart}-${change.anchorEnd}-${idx}`}
                      className="space-y-1 rounded border border-border p-1.5 text-xs"
                    >
                      {change.earlierPassage && (
                        <p className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive line-through">
                          {change.earlierPassage}
                        </p>
                      )}
                      {change.laterPassage && (
                        <p className="rounded bg-success/10 px-1.5 py-0.5 text-success">
                          {change.laterPassage}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function FileStatusBadge({ status }: { status: string }) {
  if (status === "pending") {
    return (
      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
        <BreathMark pending size="sm" />Pending
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
        Failed
      </span>
    );
  }
  return (
    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
      {status}
    </span>
  );
}

function isDocx(filename: string): boolean {
  return filename.toLowerCase().endsWith(".docx");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
