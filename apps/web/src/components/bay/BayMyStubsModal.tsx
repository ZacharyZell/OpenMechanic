'use client';

import React from 'react';
import { Button, ModalSheet } from '@/components/ui';
import { SelfServiceStubsPanel } from '@/components/payroll/SelfServiceStubsPanel';

export interface BayMyStubsModalProps {
  open: boolean;
  onClose: () => void;
}

export function BayMyStubsModal({ open, onClose }: BayMyStubsModalProps) {
  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="My Pay Stubs"
      description="Self-service approved & locked pay summaries for your bay punches and flagged jobs."
      size="lg"
      testId="z63-bay-my-stubs-modal"
      footer={
        <div className="flex justify-end">
          <Button type="button" variant="secondary" size="touch" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <SelfServiceStubsPanel
        active={open}
        touchSized
        disclaimerTestId="bay-my-stubs-disclaimer"
      />
    </ModalSheet>
  );
}
