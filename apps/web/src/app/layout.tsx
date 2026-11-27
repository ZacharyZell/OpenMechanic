import type { Metadata, Viewport } from 'next';
import React from 'react';
import { ThemeProvider } from '@/lib/theme';
import './globals.css';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#FFFFFF' },
    { media: '(prefers-color-scheme: dark)', color: '#090D12' },
  ],
};

export const metadata: Metadata = {
  title: {
    default: 'OpenMechanic',
    template: '%s · OpenMechanic',
  },
  description:
    'Open-source automotive shop management, offline bay DVI, parts procurement, and customer approval portal.',
  applicationName: 'OpenMechanic',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'OpenMechanic',
  },
  icons: {
    icon: [
      { url: '/icons/icon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [
      { url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  },
};

const THEME_INIT_SCRIPT = `(function(){try{var k='om-theme';var t=localStorage.getItem(k);if(t==='daylight'||t==='underlift'){document.documentElement.setAttribute('data-theme',t);}}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="daylight" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-safe-screen antialiased">
        <ThemeProvider defaultTheme="daylight">{children}</ThemeProvider>
      </body>
    </html>
  );
}
