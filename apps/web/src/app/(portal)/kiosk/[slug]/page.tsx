'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import { KioskCheckinClient } from '@/components/portal/KioskCheckinClient';

export default function PublicKioskPage() {
  const params = useParams<{ slug: string }>();
  const slug = typeof params?.slug === 'string' ? params.slug : '';

  return <KioskCheckinClient slug={slug} />;
}
