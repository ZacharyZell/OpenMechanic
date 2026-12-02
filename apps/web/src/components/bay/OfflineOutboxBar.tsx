'use client';

import React, { useEffect, useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  OctagonAlert,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { Badge, Button } from '@/components/ui';
import { useOfflineOutbox } from './OfflineOutboxContext';

export function OutboxHeaderButton() {
  const { queuedCount, failedCount, conflictCount, isSyncing, setDrawerOpen } =
    useOfflineOutbox();
  const totalAttention = queuedCount + failedCount + conflictCount;

  return (
    <Button
      variant={failedCount > 0 || conflictCount > 0 ? 'urgent' : totalAttention > 0 ? 'monitor' : 'secondary'}
      size="touch"
      className="min-h-[44px] px-2.5 sm:px-4"
      onClick={() => setDrawerOpen(true)}
      data-testid="outbox-trigger-btn"
      aria-label={`Open media outbox (${totalAttention} pending)`}
      leftIcon={<CloudUpload className="h-4 w-4" aria-hidden="true" />}
    >
      <span className="hidden sm:inline tabular-nums">
        {isSyncing
          ? `Syncing (${totalAttention})`
          : totalAttention > 0
            ? `Outbox (${totalAttention})`
            : 'Outbox'}
      </span>
      {totalAttention > 0 && (
        <span className="sm:hidden tabular-nums text-[13px] font-bold">
          {totalAttention}
        </span>
      )}
    </Button>
  );
}

function OutboxBlobThumb({ blob, mediaType, alt }: { blob: Blob; mediaType: 'PHOTO' | 'VIDEO'; alt: string }) {
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => {
    return () => URL.revokeObjectURL(url);
  }, [url]);

  if (mediaType === 'VIDEO') {
    return (
      <div className="h-14 w-14 rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface-alt)] flex items-center justify-center text-xs font-bold shrink-0">
        VIDEO
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={alt}
      className="h-14 w-14 rounded-lg border-2 border-[var(--border-strong)] object-cover shrink-0 bg-[var(--bg-surface-alt)]"
    />
  );
}

/**
 * Compact 36px Offline/Sync status strip + slide-over Outbox Drawer (data-testid="z5-offline-outbox").
 */
export function OfflineOutboxBar() {
  const {
    isOnline,
    isSyncing,
    drawerOpen,
    setDrawerOpen,
    mediaItems,
    patchItems,
    recentSynced,
    queuedCount,
    failedCount,
    conflictCount,
    uploadingPercent,
    flushNow,
    retryItem,
    discardItem,
    clearSyncedHistory,
  } = useOfflineOutbox();

  const statusVisual = (() => {
    if (conflictCount > 0) {
      return {
        bg: 'bg-[var(--urgent-bg)] text-[var(--urgent-fg)] border-[var(--urgent-solid)]',
        Icon: OctagonAlert,
        text: `Sync Conflict — ${conflictCount} item(s) saved in Needs Advisor Review`,
      };
    }
    if (failedCount > 0) {
      return {
        bg: 'bg-[var(--urgent-bg)] text-[var(--urgent-fg)] border-[var(--urgent-solid)]',
        Icon: OctagonAlert,
        text: `${failedCount} upload(s) failed — Open Outbox to retry`,
      };
    }
    if (!isOnline) {
      return {
        bg: 'bg-[var(--monitor-bg)] text-[var(--monitor-fg)] border-[var(--monitor-solid)]',
        Icon: WifiOff,
        text: `Offline Mode — Changes Saved Locally (${queuedCount} queued)`,
      };
    }
    if (isSyncing || uploadingPercent !== null || queuedCount > 0) {
      const pctLabel = uploadingPercent !== null ? ` (${uploadingPercent}%)` : '';
      return {
        bg: 'bg-[var(--bg-surface-alt)] text-[var(--accent-primary)] border-[var(--accent-primary)]',
        Icon: CloudUpload,
        text: `Reconnecting — Syncing ${queuedCount} queued item(s)${pctLabel}`,
      };
    }
    return {
      bg: 'bg-[var(--pass-bg)] text-[var(--pass-fg)] border-[var(--pass-solid)]',
      Icon: Wifi,
      text: 'Online & Synced · Bay Outbox Ready',
    };
  })();

  const StatusIcon = statusVisual.Icon;

  return (
    <>
      {/* Persistent 36px Offline / Sync Status Strip */}
      <div
        role="status"
        aria-live="polite"
        data-testid="offline-status-strip"
        className={[
          'w-full h-[36px] min-h-[36px] border-b-2 px-3 sm:px-5 flex items-center justify-between gap-2 text-xs sm:text-sm font-semibold overflow-hidden',
          statusVisual.bg,
        ].join(' ')}
      >
        <div className="flex items-center gap-2 min-w-0">
          <StatusIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{statusVisual.text}</span>
        </div>
        <span className="tabular-nums shrink-0 text-xs font-bold">
          {recentSynced.length > 0 && queuedCount === 0
            ? `${recentSynced.length} synced`
            : `${queuedCount} queued`}
        </span>
      </div>

      {/* Slide-over Outbox Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60"
          role="dialog"
          aria-modal="true"
          aria-label="Offline Media Outbox"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div
            data-testid="z5-offline-outbox"
            className="w-full max-w-md h-full bg-[var(--bg-canvas)] text-[var(--text-primary)] border-l-2 border-[var(--border-strong)] flex flex-col overflow-hidden safe-pt"
          >
            <div className="px-4 py-3 border-b-2 border-[var(--border-strong)] bg-[var(--bg-surface)] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-[var(--text-primary)] truncate">
                  Bay Media Outbox
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  IndexedDB Binary Queue · {isOnline ? 'Online' : 'Offline'}
                </p>
              </div>
              <Button
                variant="secondary"
                size="touch"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close outbox drawer"
                leftIcon={<X className="h-5 w-5" aria-hidden="true" />}
              >
                Close
              </Button>
            </div>

            <div className="px-4 py-3 border-b-2 border-[var(--border-strong)] bg-[var(--bg-surface-alt)] flex flex-wrap items-center gap-[14px]">
              <Button
                variant="primary"
                size="touch"
                disabled={!isOnline || isSyncing}
                loading={isSyncing}
                onClick={() => void flushNow()}
                leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
              >
                Retry / Sync Now
              </Button>
              {recentSynced.length > 0 && (
                <Button
                  variant="secondary"
                  size="touch"
                  onClick={clearSyncedHistory}
                >
                  Clear Synced
                </Button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-3">
              {mediaItems.length === 0 &&
                patchItems.length === 0 &&
                recentSynced.length === 0 && (
                  <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 text-center">
                    <CheckCircle2
                      className="h-8 w-8 mx-auto mb-2 text-[var(--pass-fg)]"
                      aria-hidden="true"
                    />
                    <p className="text-base font-bold text-[var(--text-primary)]">
                      All bay captures synced
                    </p>
                    <p className="text-sm text-[var(--text-secondary)] mt-1">
                      Photos and videos taken offline queue here automatically and flush when Wi-Fi returns.
                    </p>
                  </div>
                )}

              {patchItems.map((patch) => (
                <div
                  key={patch.key}
                  className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-bold truncate">DVI Field Update</div>
                    <div className="text-xs text-[var(--text-secondary)] truncate">
                      {patch.lastError || 'Queued sparse patch'}
                    </div>
                  </div>
                  <Badge
                    variant={
                      patch.status === 'QUEUED' ? 'monitor' : 'urgent'
                    }
                    solid
                  >
                    {patch.status === 'QUEUED' ? 'Queued Offline' : 'Conflict / Failed'}
                  </Badge>
                </div>
              ))}

              {mediaItems.map((item) => (
                <div
                  key={item.clientMediaUuid}
                  className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2.5"
                >
                  <div className="flex items-start gap-3">
                    <OutboxBlobThumb
                      blob={item.blob}
                      mediaType={item.mediaType}
                      alt={item.itemLabel}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-bold text-[var(--text-primary)] truncate">
                        {item.itemLabel}
                      </div>
                      <div className="text-xs text-[var(--text-secondary)] tabular-nums mt-0.5">
                        {item.mediaType} · {(item.byteSize / 1024).toFixed(0)} KB
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        {item.status === 'QUEUED' && (
                          <Badge variant="monitor" solid>
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Queued Offline</span>
                          </Badge>
                        )}
                        {item.status === 'UPLOADING' && (
                          <Badge variant="accent" solid>
                            <CloudUpload className="h-3.5 w-3.5" aria-hidden="true" />
                            <span className="tabular-nums">
                              Uploading {item.progressPct}%
                            </span>
                          </Badge>
                        )}
                        {item.status === 'FAILED' && (
                          <Badge variant="urgent" solid>
                            <OctagonAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Failed</span>
                          </Badge>
                        )}
                        {item.status === 'CONFLICT_REVIEW' && (
                          <Badge variant="urgent" solid>
                            <OctagonAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Needs Advisor Review</span>
                          </Badge>
                        )}
                      </div>
                    </div>
                  </div>

                  {item.status === 'UPLOADING' && (
                    <div className="w-full h-2.5 rounded-full bg-[var(--bg-surface-alt)] border border-[var(--border-strong)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--accent-solid)] transition-all"
                        style={{ width: `${item.progressPct}%` }}
                      />
                    </div>
                  )}

                  {item.lastError && (
                    <p className="text-xs font-medium text-[var(--urgent-fg)]">
                      {item.lastError}
                    </p>
                  )}

                  {(item.status === 'FAILED' || item.status === 'QUEUED') && (
                    <div className="flex items-center gap-[14px]">
                      <Button
                        variant="secondary"
                        size="touch"
                        onClick={() => void retryItem(item.clientMediaUuid)}
                        leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
                      >
                        Retry
                      </Button>
                      <Button
                        variant="ghost"
                        size="touch"
                        onClick={() => void discardItem(item.clientMediaUuid)}
                        leftIcon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
                      >
                        Discard
                      </Button>
                    </div>
                  )}
                </div>
              ))}

              {recentSynced.map((synced) => (
                <div
                  key={synced.clientMediaUuid}
                  className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[var(--text-primary)] truncate">
                      {synced.itemLabel}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                      {synced.mediaType} · {(synced.byteSize / 1024).toFixed(0)} KB
                    </div>
                  </div>
                  <Badge variant="pass" solid>
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Synced</span>
                  </Badge>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
