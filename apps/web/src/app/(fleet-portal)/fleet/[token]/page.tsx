import React from 'react';
import type { FleetPortalSnapshotDTO } from '@/lib/api-client';
import { FleetManagerPortalClient } from '@/components/portal/FleetManagerPortalClient';

async function loadFleetPortalSsr(token: string): Promise<{
  data: FleetPortalSnapshotDTO | null;
  error: { status: number; message: string } | null;
}> {
  const apiInternalUrl =
    process.env.API_INTERNAL_URL || 'http://127.0.0.1:4100';
  try {
    const res = await fetch(
      `${apiInternalUrl}/v1/public/fleet/${encodeURIComponent(token)}`,
      {
        cache: 'no-store',
        signal: AbortSignal.timeout(2500),
      },
    );
    if (res.ok) {
      const data = (await res.json()) as FleetPortalSnapshotDTO;
      return { data, error: null };
    }
    if (res.status === 404 || res.status === 410 || res.status === 403) {
      const errBody = (await res.json().catch(() => null)) as {
        message?: string;
      } | null;
      return {
        data: null,
        error: {
          status: res.status,
          message:
            errBody?.message ||
            'This Fleet Manager Portal link is invalid, expired, or has been revoked.',
        },
      };
    }
    return { data: null, error: null };
  } catch {
    return { data: null, error: null };
  }
}

export default async function FleetManagerPortalPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const ssr = await loadFleetPortalSsr(token);

  return (
    <FleetManagerPortalClient
      token={token}
      initialData={ssr.data}
      initialError={ssr.error}
    />
  );
}
