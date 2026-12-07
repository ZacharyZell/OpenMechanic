'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Compass,
  MapPin,
  Phone,
  Search,
  ShieldCheck,
  Sparkles,
  Stethoscope,
} from 'lucide-react';
import {
  SHOP_AMENITY_LABELS,
  SHOP_AMENITY_VALUES,
} from '@/components/drivers/driver-constants';
import {
  Badge,
  Button,
  Card,
  CardTitle,
  DriverAppShell,
  Input,
  StarRatingBadge,
} from '@/components/ui';
import {
  ApiError,
  driversApi,
  resolveApiAssetUrl,
  type PublicShopDirectoryItemDTO,
  type ShopAmenity,
} from '@/lib/api-client';
import { DriverOnboardingBanner } from '@/components/drivers/DriverOnboardingBanner';

const FEATURED_AMENITIES: readonly ShopAmenity[] = [
  'WIFI',
  'WAITER_LOUNGE',
  'SHUTTLE',
  'AFTER_HOURS_DROP',
  'LOANER_CARS',
  'EV_CHARGING',
];

export default function DriversDirectoryPage() {
  const [shops, setShops] = useState<PublicShopDirectoryItemDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [queryInput, setQueryInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [selectedAmenity, setSelectedAmenity] = useState<ShopAmenity | null>(
    null,
  );
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(
    null,
  );
  const [geoLoading, setGeoLoading] = useState(false);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await driversApi.listShops({
        q: appliedQuery.trim() || undefined,
        amenity: selectedAmenity ?? undefined,
        lat: coords?.lat,
        lng: coords?.lng,
        radius_miles: coords ? 50 : undefined,
        limit: 50,
      });
      setShops(res.shops);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load participating repair shops right now.',
      );
    } finally {
      setLoading(false);
    }
  }, [appliedQuery, selectedAmenity, coords]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAppliedQuery(queryInput);
  }

  function handleUseLocation() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setErrorMsg('Browser geolocation is unavailable on this device.');
      return;
    }
    setGeoLoading(true);
    setErrorMsg(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({
          lat: Number(pos.coords.latitude.toFixed(5)),
          lng: Number(pos.coords.longitude.toFixed(5)),
        });
        setGeoLoading(false);
      },
      () => {
        setErrorMsg(
          'Location permission was denied. You can still search by city, shop name, or state.',
        );
        setGeoLoading(false);
      },
      { enableHighAccuracy: false, timeout: 6000 },
    );
  }

  function clearFilters() {
    setQueryInput('');
    setAppliedQuery('');
    setSelectedAmenity(null);
    setCoords(null);
  }

  return (
    <DriverAppShell activeTab="directory">
      <div
        data-testid="z43-driver-directory"
        className="flex flex-col gap-5 min-w-0"
      >
        <DriverOnboardingBanner />
        {/* Hero Card + Virtual Diagnosis Entry */}
        <Card
          density="portal"
          padding="lg"
          className="border-2 border-[var(--accent-solid)] bg-[var(--bg-surface)] flex flex-col lg:flex-row lg:items-center justify-between gap-4"
        >
          <div className="flex flex-col gap-2 min-w-0 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--accent-primary)]">
              <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Zero Login · Direct Shop Connection</span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] leading-tight">
              Find Trusted Independent Shops &amp; Get Transparent Repair Ranges
            </h1>
            <p className="text-sm text-[var(--text-secondary)]">
              Compare verified customer ratings, shop certifications, and
              transparent Good / Better / Best ballpark pricing before booking an
              appointment.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col gap-2.5 shrink-0">
            <Link
              href="/drivers/diagnose"
              data-testid="directory-diagnose-cta"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent-solid)] text-white px-5 min-h-[48px] text-sm font-bold shadow-sm hover:opacity-95 whitespace-nowrap"
            >
              <Stethoscope className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Virtual Pre-Diagnosis &amp; Ballpark</span>
              <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
            </Link>
            <Link
              href="/drivers/onboarding"
              data-testid="driver-onboarding-launcher"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)] px-4 min-h-[44px] text-xs font-semibold hover:bg-[var(--bg-canvas)] whitespace-nowrap"
            >
              <Compass className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Quick Guide (4 Steps)</span>
            </Link>
          </div>
        </Card>

        {/* Search & Filter Controls */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <form
            onSubmit={handleSearchSubmit}
            className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end"
          >
            <div className="flex-1 min-w-0">
              <Input
                touchSize
                label="Search by shop name, city, or state"
                placeholder="e.g. Redwood City, Brake & Tire, CA"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                data-testid="driver-shop-search-input"
              />
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              <Button
                type="submit"
                variant="primary"
                size="touch"
                leftIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                data-testid="driver-shop-search-btn"
              >
                Search
              </Button>
              <Button
                type="button"
                variant={coords ? 'pass' : 'secondary'}
                size="touch"
                loading={geoLoading}
                onClick={handleUseLocation}
                leftIcon={<Compass className="h-4 w-4" aria-hidden="true" />}
                data-testid="driver-use-location-btn"
              >
                {coords ? 'Near Me Active' : 'Use My Location'}
              </Button>
            </div>
          </form>

          {/* Amenity Filter Chips */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[var(--text-muted)]">
              Amenities:
            </span>
            {FEATURED_AMENITIES.filter((a) =>
              SHOP_AMENITY_VALUES.includes(a),
            ).map((amenity) => {
              const active = selectedAmenity === amenity;
              return (
                <button
                  key={amenity}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    setSelectedAmenity((prev) =>
                      prev === amenity ? null : amenity,
                    )
                  }
                  data-testid={`driver-amenity-chip-${amenity}`}
                  className={[
                    'min-h-[44px] px-3 rounded-full border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    active
                      ? 'border-[var(--accent-solid)] bg-[var(--accent-solid)] text-white'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                  ].join(' ')}
                >
                  {SHOP_AMENITY_LABELS[amenity]}
                </button>
              );
            })}
            {(appliedQuery || selectedAmenity || coords) && (
              <button
                type="button"
                onClick={clearFilters}
                data-testid="driver-clear-filters-btn"
                className="min-h-[44px] px-3 text-xs font-bold text-[var(--accent-primary)] hover:underline cursor-pointer"
              >
                Clear All Filters
              </button>
            )}
          </div>
        </Card>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-4 py-3 text-sm font-semibold"
          >
            {errorMsg}
          </div>
        )}

        {/* Directory Results */}
        {loading ? (
          <Card density="portal" padding="lg">
            <p className="text-sm text-center text-[var(--text-muted)] py-6">
              Loading nearby independent repair shops...
            </p>
          </Card>
        ) : shops.length === 0 ? (
          <Card
            density="portal"
            padding="lg"
            className="flex flex-col items-center justify-center text-center gap-3 py-10"
            data-testid="driver-directory-empty"
          >
            <p className="text-base font-bold text-[var(--text-primary)]">
              No matching shops found
            </p>
            <p className="text-sm text-[var(--text-secondary)] max-w-md">
              Try clearing your search or amenity filter to see all shops
              offering online scheduling.
            </p>
            <Button
              type="button"
              variant="secondary"
              size="touch"
              onClick={clearFilters}
            >
              Show All Participating Shops
            </Button>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {shops.map((shop) => {
              const logoUrl = resolveApiAssetUrl(shop.logo_url);
              return (
                <Card
                  key={shop.shop_id}
                  density="portal"
                  padding="md"
                  data-testid={`driver-shop-card-${shop.public_slug}`}
                  className="flex flex-col justify-between gap-4 min-w-0"
                >
                  <div className="flex flex-col gap-3 min-w-0">
                    <div className="flex items-start gap-3 min-w-0">
                      {logoUrl && (
                        <img
                          src={logoUrl}
                          alt={`${shop.name} logo`}
                          className="h-12 w-12 rounded-xl object-contain bg-white border border-[var(--border-subtle)] shrink-0"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <CardTitle className="break-words text-base">
                          {shop.name}
                        </CardTitle>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <StarRatingBadge
                            rating={shop.avg_overall_rating}
                            reviewCount={shop.verified_review_count}
                            labelSuffix="verified visits"
                            size="sm"
                          />
                          {shop.distance_miles !== null && (
                            <Badge variant="outline" size="sm" mono>
                              {shop.distance_miles.toFixed(1)} mi
                            </Badge>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5 text-xs text-[var(--text-secondary)] min-w-0">
                      {shop.address && (
                        <div className="flex items-start gap-1.5 min-w-0">
                          <MapPin
                            className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--text-muted)]"
                            aria-hidden="true"
                          />
                          <span className="break-words">{shop.address}</span>
                        </div>
                      )}
                      {shop.phone && (
                        <div className="flex items-center gap-1.5">
                          <Phone
                            className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                            aria-hidden="true"
                          />
                          <a
                            href={`tel:${shop.phone}`}
                            className="mono-code text-[var(--text-primary)] hover:underline"
                          >
                            {shop.phone}
                          </a>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {shop.state_reg_number && (
                        <Badge variant="pass" size="sm" mono>
                          {shop.state_reg_label ?? 'Reg #'}{' '}
                          {shop.state_reg_number}
                        </Badge>
                      )}
                      {shop.shop_certifications.length > 0 && (
                        <Badge variant="accent" size="sm">
                          <ShieldCheck
                            className="h-3 w-3 mr-1 inline-block"
                            aria-hidden="true"
                          />
                          {shop.shop_certifications.length} ASE Cert
                          {shop.shop_certifications.length === 1 ? '' : 's'}
                        </Badge>
                      )}
                      <Badge variant="outline" size="sm">
                        {shop.bay_count} Bay{shop.bay_count === 1 ? '' : 's'}
                      </Badge>
                    </div>

                    {shop.amenities.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {shop.amenities.slice(0, 4).map((am) => (
                          <span
                            key={am}
                            className="rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                          >
                            {SHOP_AMENITY_LABELS[am] ?? am}
                          </span>
                        ))}
                      </div>
                    )}

                    {shop.warranty_terms_text && (
                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[11px] text-[var(--text-secondary)] flex items-start gap-1.5">
                        <ShieldCheck
                          className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--pass-fg)]"
                          aria-hidden="true"
                        />
                        <span className="line-clamp-2 break-words">
                          {shop.warranty_terms_text}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-[var(--border-subtle)]">
                    <Link
                      href={`/drivers/${encodeURIComponent(shop.public_slug)}`}
                      data-testid={`shop-profile-link-${shop.public_slug}`}
                      className="inline-flex items-center justify-center rounded-xl bg-[var(--accent-solid)] text-white px-3 min-h-[48px] text-xs sm:text-sm font-bold hover:opacity-95 text-center"
                    >
                      Shop Profile &amp; Book
                    </Link>
                    <Link
                      href={`/drivers/diagnose?shop=${encodeURIComponent(shop.public_slug)}`}
                      data-testid={`shop-estimate-link-${shop.public_slug}`}
                      className="inline-flex items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)] px-3 min-h-[48px] text-xs sm:text-sm font-semibold hover:bg-[var(--bg-canvas)] text-center"
                    >
                      Estimate Cost
                    </Link>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </DriverAppShell>
  );
}
