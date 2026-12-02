'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Package,
  Plus,
  Search,
  ShoppingCart,
  Truck,
} from 'lucide-react';
import type { BrandTier, DeliveryMethod } from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Input,
  SupplierScorecardPill,
} from '@/components/ui';
import {
  ApiError,
  formatCents,
  generateIdempotencyKey,
  marketplaceApi,
  type MarketplaceOrderResponse,
  type MarketplaceSearchOffer,
} from '@/lib/api-client';
import { formatCutoffTime12h } from '@/lib/display-labels';
import { useCounterShell } from './CounterShell';

export interface MarketplacePartsTabProps {
  roId?: string;
  selectedJobId?: string;
  year?: number | null;
  make?: string | null;
  model?: string | null;
  vin?: string | null;
  compact?: boolean;
  onAddOfferToJob?: (offer: MarketplaceSearchOffer) => Promise<void>;
  onOrderCreated?: (res: MarketplaceOrderResponse) => void;
}

export function MarketplacePartsTab({
  roId,
  selectedJobId,
  year,
  make,
  model,
  vin,
  compact = false,
  onAddOfferToJob,
  onOrderCreated,
}: MarketplacePartsTabProps) {
  const { uiMode } = useCounterShell();
  const [query, setQuery] = useState('');
  const [brandTier, setBrandTier] = useState<BrandTier | 'ALL'>('ALL');
  const [maxRadius, setMaxRadius] = useState('50');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [deliveryMethod, setDeliveryMethod] =
    useState<DeliveryMethod>('HOTSHOT_VAN');

  const [loading, setLoading] = useState(false);
  const [orderingId, setOrderingId] = useState<string | null>(null);
  const [offers, setOffers] = useState<MarketplaceSearchOffer[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [orderFeedback, setOrderFeedback] = useState<string | null>(null);

  const runSearch = useCallback(
    async (overrideQ?: string) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await marketplaceApi.search({
          q: (overrideQ ?? query).trim() || undefined,
          vin: vin || undefined,
          year: year ?? undefined,
          make: make || undefined,
          model: model || undefined,
          brand_tier: brandTier === 'ALL' ? undefined : brandTier,
          max_radius_miles: Number(maxRadius) || 50,
          in_stock_only: inStockOnly || undefined,
          limit: 30,
        });
        setOffers(res.items ?? []);
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Marketplace search unavailable.',
        );
      } finally {
        setLoading(false);
      }
    },
    [query, vin, year, make, model, brandTier, maxRadius, inStockOnly],
  );

  useEffect(() => {
    void runSearch('');
    // Initial populate for shop branches & stocked parts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleOrderOffer(offer: MarketplaceSearchOffer) {
    if (!offer.vendor_id) {
      setErrorMsg('Local shop stock cannot be ordered via vendor PO.');
      return;
    }
    setOrderingId(offer.id);
    setErrorMsg(null);
    setOrderFeedback(null);
    try {
      const res = await marketplaceApi.createOrder(
        {
          vendor_id: offer.vendor_id,
          supplier_branch_id: offer.supplier_branch_id ?? null,
          ro_id: roId ?? null,
          delivery_method: deliveryMethod,
          auto_submit: true,
          po_source: 'MARKETPLACE',
          lines: [
            {
              sku: offer.sku,
              brand: offer.brand ?? null,
              description: offer.description,
              qty_ordered: 1,
              unit_cost_cents: offer.unit_cost_cents,
              core_cost_cents: offer.core_cents,
            },
          ],
        },
        generateIdempotencyKey(),
      );
      const etaLabel = res.purchase_order.promised_eta_at
        ? ` · ETA ${new Date(
            res.purchase_order.promised_eta_at,
          ).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
        : '';
      setOrderFeedback(
        `Ordered PO #${res.purchase_order.po_number} (${offer.branch_name ?? offer.vendor_name ?? 'Vendor'}${etaLabel})`,
      );
      onOrderCreated?.(res);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to submit marketplace order.',
      );
    } finally {
      setOrderingId(null);
    }
  }

  return (
    <div
      data-testid="z35-parts-marketplace"
      className="flex flex-col gap-3 min-w-0"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
        className="flex flex-col gap-2"
      >
        <div className="flex flex-wrap gap-2">
          <div className="flex-1 min-w-[180px]">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search OEM #, interchange code (PF63, 13514783), SKU, or part..."
              leftAdornment={<Search className="h-4 w-4" aria-hidden="true" />}
              data-testid="marketplace-search-input"
            />
          </div>
          <Button
            type="submit"
            variant="primary"
            size="md"
            loading={loading}
            data-testid="marketplace-search-btn"
          >
            Compare Suppliers
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Filter brand tier"
            value={brandTier}
            onChange={(e) =>
              setBrandTier(e.target.value as BrandTier | 'ALL')
            }
            data-testid="marketplace-tier-filter"
            className="min-h-[34px] px-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-semibold"
          >
            <option value="ALL">All Quality Tiers</option>
            <option value="OEM">OEM</option>
            <option value="OE_EQUIVALENT">OE Equivalent</option>
            <option value="PREMIUM">Premium Aftermarket</option>
            <option value="ECONOMY">Economy</option>
          </select>

          <select
            aria-label="Max branch radius"
            value={maxRadius}
            onChange={(e) => setMaxRadius(e.target.value)}
            className="min-h-[34px] px-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-semibold"
          >
            <option value="10">Within 10 mi</option>
            <option value="25">Within 25 mi</option>
            <option value="50">Within 50 mi</option>
          </select>

          <select
            aria-label="Delivery method"
            value={deliveryMethod}
            onChange={(e) =>
              setDeliveryMethod(e.target.value as DeliveryMethod)
            }
            data-testid="marketplace-delivery-select"
            className="min-h-[34px] px-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-semibold"
          >
            <option value="HOTSHOT_VAN">Hotshot Van</option>
            <option value="COURIER">Express Courier</option>
            <option value="SCHEDULED_ROUTE">Scheduled Route</option>
            <option value="WILL_CALL">Counter Will-Call</option>
            <option value="CARRIER">Carrier</option>
          </select>

          <label className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-secondary)] cursor-pointer">
            <input
              type="checkbox"
              checked={inStockOnly}
              onChange={(e) => setInStockOnly(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>In Stock Only</span>
          </label>
        </div>
      </form>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {orderFeedback && (
        <Badge
          variant="pass"
          size="md"
          data-testid="marketplace-order-feedback"
        >
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>{orderFeedback}</span>
        </Badge>
      )}

      {loading && offers.length === 0 ? (
        <div className="py-6 text-center text-xs text-[var(--text-muted)]">
          Searching local supplier branches &amp; cross-reference interchanges...
        </div>
      ) : offers.length === 0 ? (
        <div className="py-6 text-center text-xs text-[var(--text-muted)]">
          No matching marketplace offers found. Try clearing filters or importing a vendor CSV.
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {offers.map((offer) => (
            <div
              key={`${offer.source}-${offer.id}-${offer.supplier_branch_id ?? 'stock'}`}
              data-testid={`marketplace-offer-${offer.id}`}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant={
                        offer.source === 'INVENTORY'
                          ? 'pass'
                          : offer.source === 'INTERCHANGE_MATCH'
                            ? 'accent'
                            : 'outline'
                      }
                      size="sm"
                    >
                      {offer.source === 'INVENTORY'
                        ? 'Shop Stock'
                        : offer.source === 'INTERCHANGE_MATCH'
                          ? 'Cross-Ref Match'
                          : 'Catalog'}
                    </Badge>
                    {offer.brand_tier && (
                      <Badge variant="neutral" size="sm">
                        {offer.brand_tier.replace(/_/g, ' ')}
                      </Badge>
                    )}
                    <span className="mono-code text-xs font-bold text-[var(--text-primary)]">
                      {offer.sku}
                    </span>
                    {offer.oem_part_number && (
                      <span className="mono-code text-xs text-[var(--text-muted)]">
                        OEM #{offer.oem_part_number}
                      </span>
                    )}
                  </div>

                  <div className="text-xs sm:text-sm font-bold text-[var(--text-primary)]">
                    {offer.description}
                  </div>

                  <div className="text-xs text-[var(--text-secondary)] flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span className="font-semibold text-[var(--text-primary)]">
                      {offer.vendor_name ?? 'Local Shop Stock'}
                      {offer.branch_name ? ` · ${offer.branch_name}` : ''}
                    </span>
                    {offer.brand && <span>Brand: {offer.brand}</span>}
                    {offer.cutoff_time_local && (
                      <span className="tabular-nums">
                        Order by {formatCutoffTime12h(offer.cutoff_time_local)}
                        {offer.cutoff_passed ? ' (Next Window)' : ''}
                      </span>
                    )}
                    {offer.in_stock_qty !== null && (
                      <span className="tabular-nums">
                        Qty: <strong>{offer.in_stock_qty}</strong>
                      </span>
                    )}
                  </div>
                </div>

                <div className="text-right tabular-nums shrink-0">
                  <div className="text-xs text-[var(--text-muted)]">
                    Cost {formatCents(offer.unit_cost_cents)}
                    {offer.core_cents > 0 &&
                      ` (+${formatCents(offer.core_cents)} core)`}
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)]">
                    Sell {formatCents(offer.sell_price_cents)}
                  </div>
                  {uiMode === 'pro' &&
                    offer.vendor_id &&
                    offer.marketplace_commission_bps > 0 && (
                      <div className="text-xs text-[var(--text-muted)]">
                        Partner fee: {formatCents(offer.estimated_marketplace_fee_cents)} (
                        {(offer.marketplace_commission_bps / 100).toFixed(1)}%)
                      </div>
                    )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                {offer.vendor_id ? (
                  <SupplierScorecardPill
                    onTimePct={offer.scorecard.on_time_pct}
                    fitmentAccuracyPct={offer.scorecard.fitment_accuracy_pct}
                    avgRating={offer.scorecard.avg_rating}
                    reviewCount={offer.scorecard.review_count}
                    hotshotEtaMinutes={offer.hotshot_eta_minutes}
                    distanceMiles={offer.distance_miles}
                    compact={compact}
                  />
                ) : (
                  <Badge variant="pass" size="sm">
                    <Package className="h-3 w-3" aria-hidden="true" />
                    <span>In Shop Bin · Immediate</span>
                  </Badge>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  {onAddOfferToJob && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="compact"
                      disabled={!selectedJobId}
                      onClick={() => void onAddOfferToJob(offer)}
                      leftIcon={<Plus className="h-3 w-3" aria-hidden="true" />}
                      data-testid={`marketplace-add-to-job-${offer.id}`}
                    >
                      Add to Job
                    </Button>
                  )}
                  {offer.vendor_id && (
                    <Button
                      type="button"
                      variant="primary"
                      size="compact"
                      loading={orderingId === offer.id}
                      onClick={() => void handleOrderOffer(offer)}
                      leftIcon={
                        deliveryMethod === 'HOTSHOT_VAN' ||
                        deliveryMethod === 'COURIER' ? (
                          <Truck className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <ShoppingCart className="h-3 w-3" aria-hidden="true" />
                        )
                      }
                      data-testid={`marketplace-order-${offer.id}`}
                    >
                      Order via Marketplace PO
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
