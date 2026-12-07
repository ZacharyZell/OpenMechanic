import { NextResponse } from 'next/server';

export function GET() {
  const manifest = {
    name: 'OpenMechanic Drivers — Estimates & Service Booking',
    short_name: 'Drivers',
    description:
      'Discover independent repair shops, run virtual pre-diagnoses with Good / Better / Best estimates, compare shop certifications, and book open service windows.',
    start_url: '/drivers',
    scope: '/drivers',
    display: 'standalone',
    background_color: '#F4F6F9',
    theme_color: '#1D4ED8',
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any maskable',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any maskable',
      },
      {
        src: '/icons/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
      },
    ],
    shortcuts: [
      {
        name: 'Find a Shop',
        short_name: 'Shops',
        url: '/drivers',
      },
      {
        name: 'Virtual Pre-Diagnosis',
        short_name: 'Estimate',
        url: '/drivers/diagnose',
      },
    ],
  };

  return NextResponse.json(manifest, {
    headers: {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
