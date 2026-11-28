import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'OpenMechanic — Shop Management & Bay DVI',
    short_name: 'OpenMechanic',
    description:
      'Open-source automotive shop management, offline bay DVI, parts procurement, and customer approval portal.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    display_override: ['window-controls-overlay', 'standalone'],
    background_color: '#FFFFFF',
    theme_color: '#1D4ED8',
    orientation: 'any',
    categories: ['business', 'productivity'],
    shortcuts: [
      {
        name: 'Driver Companion — Find a Shop',
        short_name: 'Drivers',
        description:
          'Browse verified auto repair shops, virtual pre-diagnosis, and online booking',
        url: '/drivers',
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
        ],
      },
      {
        name: 'Virtual Pre-Diagnosis & Estimate',
        short_name: 'Estimate',
        description:
          'Check car symptoms and view Good/Better/Best ballpark repair ranges',
        url: '/drivers/diagnose',
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
        ],
      },
      {
        name: 'Counter Dispatch',
        short_name: 'Counter',
        description: 'Open advisor counter & dispatch board',
        url: '/counter',
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
        ],
      },
      {
        name: 'Bay Inspection PWA',
        short_name: 'Bay',
        description: 'Open technician bay queue & offline DVI',
        url: '/bay',
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
        ],
      },
    ],
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/icons/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
      },
    ],
  };
}
