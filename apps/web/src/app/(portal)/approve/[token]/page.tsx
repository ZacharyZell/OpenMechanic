import React from 'react';
import type { PortalApprovalDTO } from '@openmechanic/contracts';
import { CustomerPortalClient } from '@/components/portal/CustomerPortalClient';
import { VerifiedReviewCard } from '@/components/drivers/VerifiedReviewCard';

async function loadPortalSsr(token: string): Promise<{
  data: PortalApprovalDTO | null;
  error: { status: number; message: string } | null;
}> {
  const apiInternalUrl =
    process.env.API_INTERNAL_URL || 'http://127.0.0.1:4100';
  try {
    const res = await fetch(
      `${apiInternalUrl}/v1/portal/${encodeURIComponent(token)}`,
      {
        cache: 'no-store',
        signal: AbortSignal.timeout(2500),
      },
    );
    if (res.ok) {
      const data = (await res.json()) as PortalApprovalDTO;
      return { data, error: null };
    }
    if (res.status === 404 || res.status === 410) {
      const errBody = (await res.json().catch(() => null)) as {
        message?: string;
      } | null;
      return {
        data: null,
        error: {
          status: res.status,
          message:
            errBody?.message || 'This approval link has expired or been revoked.',
        },
      };
    }
    return { data: null, error: null };
  } catch {
    // Fall back to client fetch if API isn't reachable from SSR context
    return { data: null, error: null };
  }
}

export default async function CustomerApprovalPortalPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const ssr = await loadPortalSsr(token);

  return (
    <>
      <CustomerPortalClient
        token={token}
        initialData={ssr.data}
        initialError={ssr.error}
      />
      <VerifiedReviewCard token={token} />
    </>
  );
}
