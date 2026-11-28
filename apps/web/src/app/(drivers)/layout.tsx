import type { Metadata } from 'next';
import React from 'react';

export const metadata: Metadata = {
  title: 'OpenMechanic Drivers — Estimates, Mechanics & Booking',
  description:
    'Discover trusted independent auto repair shops, get transparent Good / Better / Best ballpark estimates, and book directly with ASE-certified mechanics.',
  manifest: '/drivers/manifest.webmanifest',
};

export default function DriversGroupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
