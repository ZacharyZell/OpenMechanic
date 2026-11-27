'use client';

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { SparseInspectionItemPatch } from '@openmechanic/contracts';
import { ApiError, apiFetch, buildApiUrl, dviApi } from '@/lib/api-client';

export const MEDIA_OUTBOX_DB = 'openmechanic-offline';
export const MEDIA_OUTBOX_DB_VERSION = 1;
export const SYNC_TAG = 'om-media-outbox-sync';
export const MAX_IMAGE_DIM = 1920;
export const JPEG_QUALITY = 0.85;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_VIDEO_DURATION_SEC = 60;
export const PART_SIZE_BYTES = 5 * 1024 * 1024;

export type OutboxItemStatus =
  | 'QUEUED'
  | 'UPLOADING'
  | 'SYNCED'
  | 'FAILED'
  | 'CONFLICT_REVIEW';

export interface OutboxMediaRecord {
  clientMediaUuid: string;
  roId: string;
  inspectionId: string;
  inspectionItemId: string | null;
  itemLabel: string;
  mediaType: 'PHOTO' | 'VIDEO';
  mimeType: string;
  byteSize: number;
  durationSec: number | null;
  annotationJson: Record<string, unknown> | null;
  blob: Blob;
  status: OutboxItemStatus;
  progressPct: number;
  mediaId?: string;
  uploadId?: string;
  uploadedParts: Array<{ partNumber: number; eTag: string }>;
  retryCount: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OutboxDviPatchRecord {
  key: string;
  roId: string;
  inspectionId: string;
  itemId: string;
  patch: SparseInspectionItemPatch;
  status: 'QUEUED' | 'FAILED' | 'CONFLICT_REVIEW';
  lastError?: string;
  updatedAt: string;
}

export interface SyncedMediaSummary {
  clientMediaUuid: string;
  mediaId: string;
  roId: string;
  inspectionId: string;
  inspectionItemId: string | null;
  itemLabel: string;
  mediaType: 'PHOTO' | 'VIDEO';
  byteSize: number;
  url: string;
  syncedAt: string;
}

interface OfflineDbSchema extends DBSchema {
  media_outbox: {
    key: string;
    value: OutboxMediaRecord;
    indexes: { 'by-inspection': string; 'by-status': OutboxItemStatus };
  };
  dvi_patch_outbox: {
    key: string;
    value: OutboxDviPatchRecord;
    indexes: { 'by-inspection': string };
  };
}

let dbPromise: Promise<IDBPDatabase<OfflineDbSchema>> | null = null;

export function getOfflineDb(): Promise<IDBPDatabase<OfflineDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<OfflineDbSchema>(MEDIA_OUTBOX_DB, MEDIA_OUTBOX_DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('media_outbox')) {
          const mediaStore = db.createObjectStore('media_outbox', {
            keyPath: 'clientMediaUuid',
          });
          mediaStore.createIndex('by-inspection', 'inspectionId');
          mediaStore.createIndex('by-status', 'status');
        }
        if (!db.objectStoreNames.contains('dvi_patch_outbox')) {
          const patchStore = db.createObjectStore('dvi_patch_outbox', {
            keyPath: 'key',
          });
          patchStore.createIndex('by-inspection', 'inspectionId');
        }
      },
    });
  }
  return dbPromise;
}

export function generateClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') return 'bay-ssr';
  const KEY = 'om-bay-device-id';
  try {
    const existing = window.localStorage.getItem(KEY);
    if (existing) return existing;
    const next = `bay-${generateClientUuid().slice(0, 8)}`;
    window.localStorage.setItem(KEY, next);
    return next;
  } catch {
    return 'bay-device';
  }
}

async function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode image'));
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Resizes an image file/blob on <canvas> to <=1920px longest edge at JPEG 0.85 quality.
 */
export async function compressImageFile(
  file: Blob,
  maxDim = MAX_IMAGE_DIM,
  quality = JPEG_QUALITY,
): Promise<{ blob: Blob; width: number; height: number; mimeType: string }> {
  let width = 0;
  let height = 0;
  let source: CanvasImageSource;
  let bitmap: ImageBitmap | null = null;

  if (typeof createImageBitmap === 'function') {
    try {
      bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      source = bitmap;
    } catch {
      const img = await loadImageElement(file);
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      source = img;
    }
  } else {
    const img = await loadImageElement(file);
    width = img.naturalWidth || img.width;
    height = img.naturalHeight || img.height;
    source = img;
  }

  const longest = Math.max(width, height, 1);
  const scale = longest > maxDim ? maxDim / longest : 1;
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if (bitmap) bitmap.close();
    throw new Error('Canvas 2D context unavailable');
  }
  ctx.drawImage(source, 0, 0, targetW, targetH);
  if (bitmap) bitmap.close();

  const compressedBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Failed to encode JPEG blob'));
      },
      'image/jpeg',
      quality,
    );
  });

  return {
    blob: compressedBlob,
    width: targetW,
    height: targetH,
    mimeType: 'image/jpeg',
  };
}

/**
 * Enforces <=50MB and <=60s video bounds before queuing into IndexedDB.
 */
export async function validateVideoFile(
  file: File,
): Promise<{ ok: true; durationSec: number | null } | { ok: false; error: string }> {
  if (file.size > MAX_VIDEO_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: `Video is ${mb} MB (max 50 MB). Record a shorter clip under 60 seconds.`,
    };
  }

  if (typeof document === 'undefined') {
    return { ok: true, durationSec: null };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const durationSec = await new Promise<number | null>((resolve) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      const timer = window.setTimeout(() => resolve(null), 2000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        const dur = Number.isFinite(video.duration) ? Math.round(video.duration) : null;
        resolve(dur);
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
      video.src = objectUrl;
    });

    if (durationSec !== null && durationSec > MAX_VIDEO_DURATION_SEC) {
      return {
        ok: false,
        error: `Video is ${durationSec}s long (max 60s). Please trim to 60 seconds or less.`,
      };
    }

    return { ok: true, durationSec };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function enqueueMediaOutbox(input: {
  roId: string;
  inspectionId: string;
  inspectionItemId: string | null;
  itemLabel: string;
  mediaType: 'PHOTO' | 'VIDEO';
  mimeType: string;
  blob: Blob;
  durationSec?: number | null;
  annotationJson?: Record<string, unknown> | null;
}): Promise<OutboxMediaRecord> {
  const db = await getOfflineDb();
  const now = new Date().toISOString();
  const record: OutboxMediaRecord = {
    clientMediaUuid: generateClientUuid(),
    roId: input.roId,
    inspectionId: input.inspectionId,
    inspectionItemId: input.inspectionItemId,
    itemLabel: input.itemLabel,
    mediaType: input.mediaType,
    mimeType: input.mimeType,
    byteSize: input.blob.size,
    durationSec: input.durationSec ?? null,
    annotationJson: input.annotationJson ?? null,
    blob: input.blob,
    status: 'QUEUED',
    progressPct: 0,
    uploadedParts: [],
    retryCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  await db.put('media_outbox', record);
  await requestBackgroundSync();
  return record;
}

export async function listMediaOutbox(inspectionId?: string): Promise<OutboxMediaRecord[]> {
  const db = await getOfflineDb();
  const rows = inspectionId
    ? await db.getAllFromIndex('media_outbox', 'by-inspection', inspectionId)
    : await db.getAll('media_outbox');
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function retryMediaOutboxItem(clientMediaUuid: string): Promise<void> {
  const db = await getOfflineDb();
  const item = await db.get('media_outbox', clientMediaUuid);
  if (!item) return;
  item.status = 'QUEUED';
  item.lastError = undefined;
  item.updatedAt = new Date().toISOString();
  await db.put('media_outbox', item);
}

export async function removeMediaOutboxItem(clientMediaUuid: string): Promise<void> {
  const db = await getOfflineDb();
  await db.delete('media_outbox', clientMediaUuid);
}

export async function enqueueDviPatch(input: {
  roId: string;
  inspectionId: string;
  itemId: string;
  patch: SparseInspectionItemPatch;
}): Promise<OutboxDviPatchRecord> {
  const db = await getOfflineDb();
  const key = `${input.inspectionId}:${input.itemId}`;
  const existing = await db.get('dvi_patch_outbox', key);

  const mergedPatch: SparseInspectionItemPatch = {
    ...(existing?.patch ?? { field_updated_at: {} }),
    ...input.patch,
    field_updated_at: {
      ...(existing?.patch.field_updated_at ?? {}),
      ...input.patch.field_updated_at,
    },
  };

  const record: OutboxDviPatchRecord = {
    key,
    roId: input.roId,
    inspectionId: input.inspectionId,
    itemId: input.itemId,
    patch: mergedPatch,
    status: 'QUEUED',
    updatedAt: new Date().toISOString(),
  };

  await db.put('dvi_patch_outbox', record);
  await requestBackgroundSync();
  return record;
}

export async function listDviPatchOutbox(inspectionId?: string): Promise<OutboxDviPatchRecord[]> {
  const db = await getOfflineDb();
  if (inspectionId) {
    return db.getAllFromIndex('dvi_patch_outbox', 'by-inspection', inspectionId);
  }
  return db.getAll('dvi_patch_outbox');
}

interface NormalizedInitResponse {
  mediaId: string;
  uploadId: string;
  partUrls: Array<{ partNumber: number; uploadUrl: string }>;
  conflictReview?: boolean;
}

interface NormalizedStatusResponse {
  uploadStatus: 'PENDING' | 'UPLOADED' | 'FAILED';
  uploadedParts: Array<{ partNumber: number; eTag: string }>;
  partUrls: Array<{ partNumber: number; uploadUrl: string }>;
}

function normalizePartUrls(
  raw: Array<{ partNumber: number; url?: string; uploadUrl?: string }> | undefined,
): Array<{ partNumber: number; uploadUrl: string }> {
  return (raw ?? [])
    .map((p) => ({
      partNumber: p.partNumber,
      uploadUrl: p.uploadUrl ?? p.url ?? '',
    }))
    .filter((p) => p.uploadUrl.length > 0);
}

async function initMultipartUpload(
  rec: OutboxMediaRecord,
  partCount: number,
): Promise<NormalizedInitResponse> {
  const res = await apiFetch<Record<string, unknown>>('/v1/media/multipart/init', {
    method: 'POST',
    body: {
      inspection_id: rec.inspectionId,
      inspection_item_id: rec.inspectionItemId,
      client_media_uuid: rec.clientMediaUuid,
      media_type: rec.mediaType,
      mime_type: rec.mimeType,
      byte_size: rec.byteSize,
      duration_sec: rec.durationSec,
      part_count: partCount,
      annotation_jsonb: rec.annotationJson,
    },
  });

  const mediaObj = res.media as Record<string, unknown> | undefined;
  const mediaId =
    (typeof mediaObj?.id === 'string' && mediaObj.id) ||
    (typeof res.mediaId === 'string' && res.mediaId) ||
    '';
  const uploadId = typeof res.uploadId === 'string' ? res.uploadId : '';
  const partUrls = normalizePartUrls(
    (res.partUrls ?? res.parts) as
      | Array<{ partNumber: number; url?: string; uploadUrl?: string }>
      | undefined,
  );

  if (!mediaId || !uploadId) {
    throw new Error('Invalid multipart/init response from server');
  }

  return {
    mediaId,
    uploadId,
    partUrls,
    conflictReview: Boolean(res.conflictReview),
  };
}

async function fetchUploadStatus(mediaId: string): Promise<NormalizedStatusResponse> {
  const res = await apiFetch<Record<string, unknown>>(
    `/v1/media/${encodeURIComponent(mediaId)}/upload-status`,
  );

  const uploadedParts = Array.isArray(res.uploadedParts)
    ? (res.uploadedParts as Array<{ partNumber: number; eTag: string }>)
    : [];
  const partUrls = normalizePartUrls(
    (res.partUrls ?? res.missingParts) as
      | Array<{ partNumber: number; url?: string; uploadUrl?: string }>
      | undefined,
  );
  const uploadStatus =
    res.uploadStatus === 'UPLOADED' || res.uploadStatus === 'FAILED'
      ? res.uploadStatus
      : 'PENDING';

  return { uploadStatus, uploadedParts, partUrls };
}

async function uploadSinglePart(
  uploadUrl: string,
  chunk: Blob,
): Promise<{ eTag: string }> {
  const resolvedUrl = uploadUrl.startsWith('http')
    ? uploadUrl
    : buildApiUrl(uploadUrl.replace(/^\/api(?=\/)/, ''));

  const res = await fetch(resolvedUrl, {
    method: 'PUT',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/octet-stream',
    },
    body: chunk,
  });

  if (!res.ok) {
    throw new ApiError(
      res.status,
      'MEDIA_PART_UPLOAD_FAILED',
      `Part upload failed with HTTP ${res.status}`,
    );
  }

  let eTag = (res.headers.get('ETag') ?? res.headers.get('etag') ?? '').replace(/"/g, '');
  if (!eTag) {
    const json = (await res.json().catch(() => null)) as { eTag?: string } | null;
    if (json?.eTag) {
      eTag = json.eTag.replace(/"/g, '');
    }
  }
  if (!eTag) {
    eTag = `part-${Date.now()}`;
  }
  return { eTag };
}

function isNetworkOrRetryableError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err instanceof ApiError) {
    return err.status >= 500 || err.status === 429 || err.status === 408;
  }
  return err instanceof TypeError;
}

export interface FlushOutboxResult {
  syncedMedia: SyncedMediaSummary[];
  flushedPatches: number;
  conflicts: number;
  failed: number;
  remainingQueued: number;
}

let activeFlushPromise: Promise<FlushOutboxResult> | null = null;

export async function flushOfflineOutbox(
  onProgress?: () => void,
): Promise<FlushOutboxResult> {
  if (activeFlushPromise) {
    return activeFlushPromise;
  }

  activeFlushPromise = runFlushOfflineOutbox(onProgress).finally(() => {
    activeFlushPromise = null;
  });

  return activeFlushPromise;
}

async function runFlushOfflineOutbox(
  onProgress?: () => void,
): Promise<FlushOutboxResult> {
  const result: FlushOutboxResult = {
    syncedMedia: [],
    flushedPatches: 0,
    conflicts: 0,
    failed: 0,
    remainingQueued: 0,
  };

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const queued = await listMediaOutbox();
    result.remainingQueued = queued.filter((m) => m.status === 'QUEUED').length;
    return result;
  }

  const db = await getOfflineDb();

  // 1. Flush queued sparse DVI item patches first
  const patches = await db.getAll('dvi_patch_outbox');
  for (const rec of patches) {
    if (rec.status !== 'QUEUED') continue;
    try {
      await dviApi.patchItem(rec.inspectionId, rec.itemId, rec.patch);
      await db.delete('dvi_patch_outbox', rec.key);
      result.flushedPatches += 1;
      onProgress?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        rec.status = 'CONFLICT_REVIEW';
        rec.lastError = err.message;
        rec.updatedAt = new Date().toISOString();
        await db.put('dvi_patch_outbox', rec);
        result.conflicts += 1;
      } else if (!isNetworkOrRetryableError(err) && err instanceof ApiError) {
        rec.status = 'FAILED';
        rec.lastError = err.message;
        rec.updatedAt = new Date().toISOString();
        await db.put('dvi_patch_outbox', rec);
        result.failed += 1;
      }
      onProgress?.();
    }
  }

  // 2. Flush queued binary media items via server-assisted multipart upload
  const mediaQueue = await listMediaOutbox();
  for (const item of mediaQueue) {
    if (item.status !== 'QUEUED' && item.status !== 'UPLOADING') {
      if (item.status === 'CONFLICT_REVIEW') result.conflicts += 1;
      if (item.status === 'FAILED') result.failed += 1;
      continue;
    }

    try {
      const partCount = Math.max(1, Math.ceil(item.blob.size / PART_SIZE_BYTES));
      item.status = 'UPLOADING';
      item.updatedAt = new Date().toISOString();
      await db.put('media_outbox', item);
      onProgress?.();

      let mediaId = item.mediaId;
      let uploadId = item.uploadId;
      let partUrls: Array<{ partNumber: number; uploadUrl: string }> = [];
      let uploadedParts = [...item.uploadedParts];

      if (!mediaId || !uploadId) {
        const init = await initMultipartUpload(item, partCount);
        mediaId = init.mediaId;
        uploadId = init.uploadId;
        partUrls = init.partUrls;
        item.mediaId = mediaId;
        item.uploadId = uploadId;
        await db.put('media_outbox', item);
      } else {
        const status = await fetchUploadStatus(mediaId);
        if (status.uploadStatus === 'UPLOADED') {
          await db.delete('media_outbox', item.clientMediaUuid);
          result.syncedMedia.push({
            clientMediaUuid: item.clientMediaUuid,
            mediaId,
            roId: item.roId,
            inspectionId: item.inspectionId,
            inspectionItemId: item.inspectionItemId,
            itemLabel: item.itemLabel,
            mediaType: item.mediaType,
            byteSize: item.byteSize,
            url: `/v1/media/${mediaId}/blob`,
            syncedAt: new Date().toISOString(),
          });
          onProgress?.();
          continue;
        }
        uploadedParts = status.uploadedParts.map((p) => ({
          partNumber: p.partNumber,
          eTag: p.eTag.replace(/"/g, ''),
        }));
        partUrls = status.partUrls;
        item.uploadedParts = uploadedParts;
        await db.put('media_outbox', item);
      }

      const uploadedMap = new Map(uploadedParts.map((p) => [p.partNumber, p.eTag]));

      for (let partNumber = 1; partNumber <= partCount; partNumber += 1) {
        if (uploadedMap.has(partNumber)) continue;
        const target = partUrls.find((p) => p.partNumber === partNumber);
        if (!target) {
          throw new Error(`Missing presigned URL for part ${partNumber}`);
        }
        const start = (partNumber - 1) * PART_SIZE_BYTES;
        const end = Math.min(item.blob.size, start + PART_SIZE_BYTES);
        const chunk = item.blob.slice(start, end);
        const { eTag } = await uploadSinglePart(target.uploadUrl, chunk);
        uploadedMap.set(partNumber, eTag);

        item.uploadedParts = Array.from(uploadedMap.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([pn, tag]) => ({ partNumber: pn, eTag: tag }));
        item.progressPct = Math.min(95, Math.round((uploadedMap.size / partCount) * 95));
        item.updatedAt = new Date().toISOString();
        await db.put('media_outbox', item);
        onProgress?.();
      }

      const finalParts = Array.from(uploadedMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([partNumber, eTag]) => ({ partNumber, eTag }));

      await apiFetch(`/v1/media/${encodeURIComponent(mediaId)}/complete`, {
        method: 'POST',
        body: {
          parts: finalParts,
          annotation_jsonb: item.annotationJson ?? undefined,
        },
      });

      // Auto-purge binary Blob from IndexedDB once server confirms upload
      await db.delete('media_outbox', item.clientMediaUuid);
      result.syncedMedia.push({
        clientMediaUuid: item.clientMediaUuid,
        mediaId,
        roId: item.roId,
        inspectionId: item.inspectionId,
        inspectionItemId: item.inspectionItemId,
        itemLabel: item.itemLabel,
        mediaType: item.mediaType,
        byteSize: item.byteSize,
        url: `/v1/media/${mediaId}/blob`,
        syncedAt: new Date().toISOString(),
      });
      onProgress?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        item.status = 'CONFLICT_REVIEW';
        item.lastError = err.message;
        item.progressPct = 100;
        item.updatedAt = new Date().toISOString();
        await db.put('media_outbox', item);
        result.conflicts += 1;
      } else if (isNetworkOrRetryableError(err)) {
        item.status = 'QUEUED';
        item.retryCount += 1;
        item.lastError =
          err instanceof Error ? err.message : 'Waiting for shop Wi-Fi';
        item.updatedAt = new Date().toISOString();
        await db.put('media_outbox', item);
        result.remainingQueued += 1;
      } else {
        item.status = 'FAILED';
        item.retryCount += 1;
        item.lastError =
          err instanceof Error ? err.message : 'Upload failed (4xx)';
        item.updatedAt = new Date().toISOString();
        await db.put('media_outbox', item);
        result.failed += 1;
      }
      onProgress?.();
    }
  }

  return result;
}

export async function registerOutboxServiceWorker(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    // Non-fatal in restricted/dev contexts
  }
}

export async function requestBackgroundSync(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const syncMgr = (reg as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    }).sync;
    if (syncMgr && typeof syncMgr.register === 'function') {
      await syncMgr.register(SYNC_TAG);
    }
  } catch {
    // Expected on iOS Safari where Background Sync API is unsupported
  }
}
