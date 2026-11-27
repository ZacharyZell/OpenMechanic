'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  enqueueDviPatch,
  enqueueMediaOutbox,
  flushOfflineOutbox,
  listDviPatchOutbox,
  listMediaOutbox,
  registerOutboxServiceWorker,
  removeMediaOutboxItem,
  retryMediaOutboxItem,
  type OutboxDviPatchRecord,
  type OutboxMediaRecord,
  type SyncedMediaSummary,
} from '@/lib/offline/outbox';
import type { SparseInspectionItemPatch } from '@openmechanic/contracts';

interface OfflineOutboxContextValue {
  isOnline: boolean;
  isSyncing: boolean;
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  mediaItems: OutboxMediaRecord[];
  patchItems: OutboxDviPatchRecord[];
  recentSynced: SyncedMediaSummary[];
  queuedCount: number;
  failedCount: number;
  conflictCount: number;
  uploadingPercent: number | null;
  refreshOutbox: () => Promise<void>;
  enqueueMedia: Parameters<typeof enqueueMediaOutbox>[0] extends infer I
    ? (input: I) => Promise<OutboxMediaRecord>
    : never;
  queuePatch: (input: {
    roId: string;
    inspectionId: string;
    itemId: string;
    patch: SparseInspectionItemPatch;
  }) => Promise<void>;
  flushNow: () => Promise<void>;
  retryItem: (clientMediaUuid: string) => Promise<void>;
  discardItem: (clientMediaUuid: string) => Promise<void>;
  clearSyncedHistory: () => void;
  onMediaSyncedSubscribe: (cb: (items: SyncedMediaSummary[]) => void) => () => void;
}

const OfflineOutboxContext = createContext<OfflineOutboxContextValue | null>(null);

export function OfflineOutboxProvider({ children }: { children: React.ReactNode }) {
  const [isOnline, setIsOnline] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mediaItems, setMediaItems] = useState<OutboxMediaRecord[]>([]);
  const [patchItems, setPatchItems] = useState<OutboxDviPatchRecord[]>([]);
  const [recentSynced, setRecentSynced] = useState<SyncedMediaSummary[]>([]);
  const [syncedListeners] = useState(
    () => new Set<(items: SyncedMediaSummary[]) => void>(),
  );

  const refreshOutbox = useCallback(async () => {
    try {
      const [media, patches] = await Promise.all([
        listMediaOutbox(),
        listDviPatchOutbox(),
      ]);
      setMediaItems(media);
      setPatchItems(patches);
    } catch {
      // IndexedDB unavailable in restricted mode
    }
  }, []);

  const flushNow = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setIsOnline(false);
      await refreshOutbox();
      return;
    }

    setIsSyncing(true);
    try {
      const res = await flushOfflineOutbox(() => {
        void refreshOutbox();
      });
      if (res.syncedMedia.length > 0) {
        setRecentSynced((prev) => [...res.syncedMedia, ...prev].slice(0, 20));
        for (const cb of syncedListeners) {
          cb(res.syncedMedia);
        }
      }
      await refreshOutbox();
    } finally {
      setIsSyncing(false);
    }
  }, [refreshOutbox, syncedListeners]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    setIsOnline(navigator.onLine);
    void registerOutboxServiceWorker();
    void refreshOutbox().then(() => {
      if (navigator.onLine) {
        void flushNow();
      }
    });

    const handleOnline = () => {
      setIsOnline(true);
      void flushNow();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleFocus = () => {
      setIsOnline(navigator.onLine);
      if (navigator.onLine) {
        void flushNow();
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        setIsOnline(navigator.onLine);
        if (navigator.onLine) {
          void flushNow();
        }
      }
    };
    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'FLUSH_OUTBOX') {
        void flushNow();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    navigator.serviceWorker?.addEventListener('message', handleSwMessage);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      navigator.serviceWorker?.removeEventListener('message', handleSwMessage);
    };
  }, [flushNow, refreshOutbox]);

  // Exponential backoff retry for queued items when online
  useEffect(() => {
    const hasQueued =
      mediaItems.some((m) => m.status === 'QUEUED') ||
      patchItems.some((p) => p.status === 'QUEUED');
    if (!isOnline || !hasQueued || isSyncing) return;

    const maxRetry = mediaItems.reduce((acc, m) => Math.max(acc, m.retryCount), 0);
    const delayMs = Math.min(30_000, 2000 * Math.pow(2, Math.min(maxRetry, 4)));
    const timer = window.setTimeout(() => {
      void flushNow();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [isOnline, isSyncing, mediaItems, patchItems, flushNow]);

  const enqueueMedia = useCallback(
    async (input: Parameters<typeof enqueueMediaOutbox>[0]) => {
      const record = await enqueueMediaOutbox(input);
      await refreshOutbox();
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        void flushNow();
      }
      return record;
    },
    [flushNow, refreshOutbox],
  );

  const queuePatch = useCallback(
    async (input: {
      roId: string;
      inspectionId: string;
      itemId: string;
      patch: SparseInspectionItemPatch;
    }) => {
      await enqueueDviPatch(input);
      await refreshOutbox();
    },
    [refreshOutbox],
  );

  const retryItem = useCallback(
    async (clientMediaUuid: string) => {
      await retryMediaOutboxItem(clientMediaUuid);
      await refreshOutbox();
      await flushNow();
    },
    [flushNow, refreshOutbox],
  );

  const discardItem = useCallback(
    async (clientMediaUuid: string) => {
      await removeMediaOutboxItem(clientMediaUuid);
      await refreshOutbox();
    },
    [refreshOutbox],
  );

  const clearSyncedHistory = useCallback(() => {
    setRecentSynced([]);
  }, []);

  const onMediaSyncedSubscribe = useCallback(
    (cb: (items: SyncedMediaSummary[]) => void) => {
      syncedListeners.add(cb);
      return () => {
        syncedListeners.delete(cb);
      };
    },
    [syncedListeners],
  );

  const queuedCount =
    mediaItems.filter((m) => m.status === 'QUEUED' || m.status === 'UPLOADING').length +
    patchItems.filter((p) => p.status === 'QUEUED').length;
  const failedCount =
    mediaItems.filter((m) => m.status === 'FAILED').length +
    patchItems.filter((p) => p.status === 'FAILED').length;
  const conflictCount =
    mediaItems.filter((m) => m.status === 'CONFLICT_REVIEW').length +
    patchItems.filter((p) => p.status === 'CONFLICT_REVIEW').length;

  const uploadingItems = mediaItems.filter((m) => m.status === 'UPLOADING');
  const uploadingPercent =
    uploadingItems.length > 0
      ? Math.round(
          uploadingItems.reduce((sum, item) => sum + item.progressPct, 0) /
            uploadingItems.length,
        )
      : null;

  const value = useMemo<OfflineOutboxContextValue>(
    () => ({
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
      refreshOutbox,
      enqueueMedia,
      queuePatch,
      flushNow,
      retryItem,
      discardItem,
      clearSyncedHistory,
      onMediaSyncedSubscribe,
    }),
    [
      isOnline,
      isSyncing,
      drawerOpen,
      mediaItems,
      patchItems,
      recentSynced,
      queuedCount,
      failedCount,
      conflictCount,
      uploadingPercent,
      refreshOutbox,
      enqueueMedia,
      queuePatch,
      flushNow,
      retryItem,
      discardItem,
      clearSyncedHistory,
      onMediaSyncedSubscribe,
    ],
  );

  return (
    <OfflineOutboxContext.Provider value={value}>
      {children}
    </OfflineOutboxContext.Provider>
  );
}

export function useOfflineOutbox(): OfflineOutboxContextValue {
  const ctx = useContext(OfflineOutboxContext);
  if (!ctx) {
    throw new Error('useOfflineOutbox must be used inside <OfflineOutboxProvider>');
  }
  return ctx;
}
