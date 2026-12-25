import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Spinner } from '@fluentui/react-components';
import {
  ArrowCounterclockwise16Regular,
  Checkmark16Regular,
  Delete16Regular,
  Dismiss16Regular,
  History16Regular,
  Save16Regular,
} from '@fluentui/react-icons';
import type { ProjectVersionRecord, ProjectVersionSource } from '../shared/types';

interface VersionHistoryPanelProps {
  projectId: number;
  versions: ProjectVersionRecord[];
  loading?: boolean;
  loadError?: string | null;
  isBuildRunning?: boolean;
  currentBlockCount: number;
  currentNetCount: number;
  currentPinCount: number;
  focusSaveSeq?: number;
  onRetryLoad?: () => void;
  onSaveVersion: (label: string, note: string) => Promise<void>;
  onRestoreVersion: (version: ProjectVersionRecord) => Promise<void>;
  onDeleteVersion: (version: ProjectVersionRecord) => Promise<void>;
  inModal?: boolean;
}

type FilterMode = 'all' | 'manual' | 'auto';

function formatSourceBadge(source: ProjectVersionSource): {
  label: string;
  className: string;
} {
  switch (source) {
    case 'auto_vivado':
      return {
        label: 'Auto · Vivado',
        className: 'bg-blue-50 text-blue-700 border-blue-200',
      };
    case 'auto_vitis':
      return {
        label: 'Auto · SDK',
        className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
      };
    case 'auto_restore':
      return {
        label: 'Auto · Backup',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    default:
      return {
        label: 'Manual',
        className: 'bg-[#F6EEB8] text-[#353004] border-[#CFB904]',
      };
  }
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleString();
}

export default function VersionHistoryPanel({
  projectId,
  versions,
  loading = false,
  loadError = null,
  isBuildRunning = false,
  currentBlockCount,
  currentNetCount,
  currentPinCount,
  focusSaveSeq = 0,
  onRetryLoad,
  onSaveVersion,
  onRestoreVersion,
  onDeleteVersion,
  inModal = false,
}: VersionHistoryPanelProps) {
  const [label, setLabel] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [confirmRestoreId, setConfirmRestoreId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [busyVersionId, setBusyVersionId] = useState<number | null>(null);

  const labelInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLabel('');
    setNote('');
    setErrorMsg(null);
    setSuccessMsg(null);
    setFilter('all');
    setConfirmRestoreId(null);
    setConfirmDeleteId(null);
    setBusyVersionId(null);
  }, [projectId]);

  useEffect(() => {
    if (focusSaveSeq > 0) {
      labelInputRef.current?.focus();
    }
  }, [focusSaveSeq]);

  const counts = useMemo(() => {
    let manual = 0;
    let auto = 0;
    for (const v of versions) {
      if (v.source === 'manual') manual += 1;
      else auto += 1;
    }
    return { all: versions.length, manual, auto };
  }, [versions]);

  const filteredVersions = useMemo(() => {
    if (filter === 'manual') return versions.filter((v) => v.source === 'manual');
    if (filter === 'auto') return versions.filter((v) => v.source !== 'manual');
    return versions;
  }, [filter, versions]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setErrorMsg('Enter a version label before saving.');
      labelInputRef.current?.focus();
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await onSaveVersion(trimmedLabel, note.trim());
      setLabel('');
      setNote('');
      setSuccessMsg(`Saved snapshot "${trimmedLabel}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save version.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRestore = async (v: ProjectVersionRecord) => {
    setBusyVersionId(v.id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await onRestoreVersion(v);
      setConfirmRestoreId(null);
      setSuccessMsg(`Restored "${v.label}" (previous state backed up automatically).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to restore version.');
    } finally {
      setBusyVersionId(null);
    }
  };

  const handleConfirmDelete = async (v: ProjectVersionRecord) => {
    setBusyVersionId(v.id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await onDeleteVersion(v);
      setConfirmDeleteId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete version.');
    } finally {
      setBusyVersionId(null);
    }
  };

  return (
    <div className={`${inModal ? 'p-5 gap-4' : 'p-3.5 gap-3.5'} flex flex-col text-[12px] text-slate-800`}>
      {/* Header summary */}
      {!inModal && (
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
              <History16Regular className="text-[#494107]" />
              <span>Version History &amp; Snapshots</span>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
              Save named checkpoints of your schematic and EBAZ4205 pinout. Snapshots are also captured automatically before Vivado and SDK builds.
            </p>
          </div>
          <span className="shrink-0 text-[10.5px] font-medium text-slate-600 bg-slate-100 border border-slate-200 rounded px-2 py-0.5 whitespace-nowrap">
            Current: {currentBlockCount}B · {currentNetCount}N · {currentPinCount}P
          </span>
        </div>
      )}

      {/* Save new version form */}
      <form
        onSubmit={(e) => void handleSave(e)}
        className="rounded-md border border-[#E3D46C] bg-[#FCFAEB] p-3 flex flex-col gap-2"
      >
        <div className="flex items-center justify-between">
          <span className="text-[11.5px] font-semibold text-[#353004]">
            Save Current Version
          </span>
          <span className="text-[10.5px] text-[#6B5F0D]">Shortcut: Ctrl+S</span>
        </div>

        <input
          ref={labelInputRef}
          type="text"
          value={label}
          maxLength={100}
          onChange={(e) => {
            setLabel(e.target.value);
            if (errorMsg) setErrorMsg(null);
          }}
          placeholder="e.g., v1.2 — Working ADC + DMA FFT layout"
          className="w-full px-2.5 py-1.5 rounded border border-[#D4C353] bg-white text-[12px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#CFB904]/40 focus:border-[#9E8D03]"
        />

        <textarea
          value={note}
          maxLength={500}
          rows={2}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional note (what changed, pinout updates, timing results)..."
          className="w-full px-2.5 py-1.5 rounded border border-[#D4C353] bg-white text-[11.5px] text-slate-800 placeholder:text-slate-400 resize-none focus:outline-none focus:ring-2 focus:ring-[#CFB904]/40 focus:border-[#9E8D03]"
        />

        <div className="flex items-center justify-end gap-2">
          <Button
            type="submit"
            size="small"
            appearance="primary"
            disabled={saving}
            icon={saving ? <Spinner size="extra-tiny" /> : <Save16Regular />}
            style={{
              backgroundColor: '#1F1B06',
              color: '#FAF5D4',
              borderColor: '#1F1B06',
            }}
          >
            {saving ? 'Saving...' : 'Save Version'}
          </Button>
        </div>
      </form>

      {errorMsg && (
        <div className="rounded border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11.5px] text-red-700 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-red-500 hover:text-red-800"
            aria-label="Dismiss error"
          >
            <Dismiss16Regular />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11.5px] text-emerald-800 flex items-center justify-between gap-2">
          <span>{successMsg}</span>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-emerald-600 hover:text-emerald-900"
            aria-label="Dismiss message"
          >
            <Dismiss16Regular />
          </button>
        </div>
      )}

      {/* Filter tabs */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-1.5">
        <div className="flex items-center gap-1">
          {([
            ['all', `All (${counts.all})`],
            ['manual', `Manual (${counts.manual})`],
            ['auto', `Auto (${counts.auto})`],
          ] as const).map(([key, text]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                filter === key
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {text}
            </button>
          ))}
        </div>
        {isBuildRunning && (
          <span className="text-[10.5px] text-amber-700 font-medium">
            Restore paused during build
          </span>
        )}
      </div>

      {/* Version list */}
      {loading ? (
        <div className="py-8 flex items-center justify-center">
          <Spinner size="small" label="Loading snapshots..." />
        </div>
      ) : loadError ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-5 text-center flex flex-col items-center gap-2">
          <div className="text-[12px] font-semibold text-red-800">
            Could not load version history
          </div>
          <p className="text-[11px] text-red-700 break-words">{loadError}</p>
          {onRetryLoad && (
            <Button size="small" appearance="outline" onClick={onRetryLoad}>
              Retry
            </Button>
          )}
        </div>
      ) : filteredVersions.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 px-4 py-7 text-center">
          <History16Regular className="mx-auto text-slate-400 mb-1.5 w-5 h-5" />
          <div className="text-[12px] font-medium text-slate-700">
            {versions.length === 0 ? 'No saved versions yet' : 'No snapshots match this filter'}
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            {versions.length === 0
              ? 'Save a manual checkpoint above, or start a Vivado / SDK build to capture an automatic snapshot.'
              : 'Switch the filter above to inspect other snapshots.'}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {filteredVersions.map((v) => {
            const badge = formatSourceBadge(v.source);
            const isRestoringConfirm = confirmRestoreId === v.id;
            const isDeletingConfirm = confirmDeleteId === v.id;
            const isBusy = busyVersionId === v.id;

            return (
              <div
                key={v.id}
                className="rounded-md border border-slate-200 bg-white p-2.5 flex flex-col gap-1.5 hover:border-slate-300 transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[12px] font-semibold text-slate-900 break-words">
                        {v.label}
                      </span>
                      <span
                        className={`text-[10px] font-medium px-1.5 py-0.5 rounded border whitespace-nowrap ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <div className="text-[10.5px] text-slate-500 mt-0.5 tabular-nums">
                      #{v.id} · {formatRelativeTime(v.createdAt)} · {v.blockCount} blocks · {v.netCount} nets · {v.pinCount} pins
                    </div>
                  </div>

                  {!isRestoringConfirm && !isDeletingConfirm && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={isBuildRunning || isBusy}
                        onClick={() => {
                          setConfirmDeleteId(null);
                          setConfirmRestoreId(v.id);
                        }}
                        title={
                          isBuildRunning
                            ? 'Wait for the active build to finish before restoring'
                            : 'Restore this snapshot (auto-backs up current state first)'
                        }
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition-colors ${
                          isBuildRunning
                            ? 'border-slate-200 text-slate-400 cursor-not-allowed'
                            : 'border-slate-300 text-slate-700 hover:bg-[#FAF5D4] hover:border-[#CFB904] hover:text-[#1F1B06]'
                        }`}
                      >
                        <ArrowCounterclockwise16Regular className="w-3.5 h-3.5" />
                        <span>Restore</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setConfirmRestoreId(null);
                          setConfirmDeleteId(v.id);
                        }}
                        title="Delete this snapshot"
                        className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                      >
                        <Delete16Regular className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {v.note && (
                  <p className="text-[11px] text-slate-600 leading-snug bg-slate-50 rounded px-2 py-1 border border-slate-100">
                    {v.note}
                  </p>
                )}

                {isRestoringConfirm && (
                  <div className="mt-1 rounded border border-[#E3D46C] bg-[#FAF5D4] px-2.5 py-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#353004]">
                      Restore this snapshot? Your current design will be saved as an auto-backup first.
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleConfirmRestore(v)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1F1B06] text-[#FAF5D4] text-[11px] font-medium hover:opacity-90"
                      >
                        {isBusy ? <Spinner size="extra-tiny" /> : <Checkmark16Regular className="w-3.5 h-3.5" />}
                        <span>Confirm</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmRestoreId(null)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 text-[11px] hover:bg-slate-50"
                      >
                        <span>Cancel</span>
                      </button>
                    </div>
                  </div>
                )}

                {isDeletingConfirm && (
                  <div className="mt-1 rounded border border-red-200 bg-red-50 px-2.5 py-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-red-700">
                      Permanently delete snapshot #{v.id}?
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleConfirmDelete(v)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-600 text-white text-[11px] font-medium hover:bg-red-700"
                      >
                        {isBusy ? <Spinner size="extra-tiny" /> : <Delete16Regular className="w-3.5 h-3.5" />}
                        <span>Delete</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmDeleteId(null)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 text-[11px] hover:bg-slate-50"
                      >
                        <span>Cancel</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
