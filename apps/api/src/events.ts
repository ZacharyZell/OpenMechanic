import { EventEmitter } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';

export type DomainEventType =
  | 'ro.created'
  | 'ro.lane_changed'
  | 'ro.updated'
  | 'dvi.updated'
  | 'dvi.submitted'
  | 'dvi.media_synced'
  | 'dvi.obd_scanned'
  | 'po.submitted'
  | 'po.parts_received'
  | 'po.delivery_updated'
  | 'portal.customer_authorized'
  | 'tech.timer_changed'
  | 'tech.job_completed'
  | 'invoice.finalized'
  | 'invoice.payment_recorded'
  | 'invoice.voided'
  | 'comms.message_created'
  | 'appointment.updated'
  | 'schedule.request_created'
  | 'scheduler.updated'
  | 'campaign.updated'
  | 'data_hub.updated'
  | 'wholesaler.updated'
  | 'inventory.updated'
  | 'accounting.synced'
  | 'repair_info.updated'
  | 'fleet.policy_updated'
  | 'fleet.pm_updated'
  | 'fleet.po_authorized'
  | 'warranty.updated'
  | 'core.updated'
  | 'rma.updated'
  | 'sublet.updated'
  | 'kiosk.updated'
  | 'loaner.updated'
  | 'shuttle.updated'
  | 'enterprise.transfer_updated'
  | 'golive.updated'
  | 'inbox.updated'
  | 'closeout.updated'
  | 'payroll.updated';

export interface DomainEvent {
  id: string;
  shopId: string;
  type: DomainEventType;
  timestamp: string;
  payload: Record<string, unknown>;
}

/**
 * Lightweight shop-scoped event bus using in-process EventEmitter with optional
 * Valkey Pub/Sub fan-out across API replicas over RESP2 TCP.
 */
export class ShopEventBus {
  private readonly emitter = new EventEmitter();
  private readonly valkeyUrl: string | null;
  private pubSocket: Socket | null = null;
  private subSocket: Socket | null = null;
  private closed = false;

  constructor(valkeyUrl: string | null = null) {
    this.emitter.setMaxListeners(200);
    this.valkeyUrl = valkeyUrl;
    if (valkeyUrl) {
      this.connectValkey(valkeyUrl);
    }
  }

  private parseValkeyEndpoint(urlStr: string): { host: string; port: number } | null {
    try {
      const parsed = new URL(urlStr);
      return {
        host: parsed.hostname || '127.0.0.1',
        port: Number.parseInt(parsed.port || '6379', 10),
      };
    } catch {
      return null;
    }
  }

  private encodeRespCommand(args: string[]): string {
    let out = `*${args.length}\r\n`;
    for (const arg of args) {
      const byteLen = Buffer.byteLength(arg, 'utf8');
      out += `$${byteLen}\r\n${arg}\r\n`;
    }
    return out;
  }

  private connectValkey(urlStr: string): void {
    const endpoint = this.parseValkeyEndpoint(urlStr);
    if (!endpoint) return;

    try {
      this.pubSocket = createConnection(endpoint.port, endpoint.host);
      this.pubSocket.on('error', () => {
        // Fallback gracefully to in-process emitter
      });

      this.subSocket = createConnection(endpoint.port, endpoint.host, () => {
        this.subSocket?.write(this.encodeRespCommand(['PSUBSCRIBE', 'om:shop:*']));
      });

      let buffer = '';
      this.subSocket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        // Parse JSON payloads published on om:shop:<shopId>
        const lines = buffer.split('\r\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('{') && line.endsWith('}')) {
            try {
              const event = JSON.parse(line) as DomainEvent;
              if (event.shopId && event.type) {
                this.emitter.emit(`shop:${event.shopId}`, event);
              }
            } catch {
              // Ignore non-JSON RESP frames
            }
          }
        }
      });
      this.subSocket.on('error', () => {
        // Graceful fallback
      });
    } catch {
      // Graceful fallback
    }
  }

  publish(shopId: string, type: DomainEventType, payload: Record<string, unknown>): DomainEvent {
    const event: DomainEvent = {
      id: randomUUID(),
      shopId,
      type,
      timestamp: new Date().toISOString(),
      payload,
    };

    this.emitter.emit(`shop:${shopId}`, event);

    if (this.valkeyUrl && this.pubSocket && !this.pubSocket.destroyed && !this.closed) {
      try {
        this.pubSocket.write(
          this.encodeRespCommand(['PUBLISH', `om:shop:${shopId}`, JSON.stringify(event)]),
        );
      } catch {
        // Best-effort Valkey publish
      }
    }

    return event;
  }

  subscribe(shopId: string, listener: (event: DomainEvent) => void): () => void {
    const channel = `shop:${shopId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.pubSocket?.destroy();
    this.subSocket?.destroy();
    this.pubSocket = null;
    this.subSocket = null;
  }
}
