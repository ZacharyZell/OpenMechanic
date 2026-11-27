import React from 'react';
import { DviBuilder } from '@/components/bay/DviBuilder';

export default async function BayDviPage({
  params,
}: {
  params: Promise<{ roId: string }>;
}) {
  const { roId } = await params;
  return <DviBuilder roId={roId} />;
}
