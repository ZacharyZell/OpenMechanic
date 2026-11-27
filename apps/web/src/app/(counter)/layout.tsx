import React from 'react';
import type { Metadata } from 'next';
import { CounterShell } from '@/components/counter/CounterShell';

export const metadata: Metadata = {
  title: 'Service Counter',
};

export default function CounterLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <CounterShell>{children}</CounterShell>;
}
