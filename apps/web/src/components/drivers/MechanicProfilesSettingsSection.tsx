'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  MessageSquare,
  Save,
  Star,
  Wrench,
} from 'lucide-react';
import type { AseCertificationCode } from '@openmechanic/contracts';
import {
  ASE_CERT_CODES,
  ASE_CERT_LABELS,
} from '@/components/drivers/driver-constants';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  StarRatingBadge,
} from '@/components/ui';
import {
  ApiError,
  settingsApi,
  type ShopMechanicProfileRow,
  type ShopReviewsResponse,
} from '@/lib/api-client';

interface MechanicDraft {
  display_name: string;
  title: string;
  bio: string;
  years_experience: string;
  ase_certifications: AseCertificationCode[];
  specialtiesCsv: string;
  avatar_color: string;
  is_public: boolean;
  accepting_requests: boolean;
}

function buildDraft(row: ShopMechanicProfileRow): MechanicDraft {
  const p = row.profile;
  return {
    display_name: p?.display_name ?? row.full_name,
    title: p?.title ?? 'Certified Automotive Technician',
    bio: p?.bio ?? '',
    years_experience: String(p?.years_experience ?? 5),
    ase_certifications: p?.ase_certifications ?? [],
    specialtiesCsv: (p?.specialties ?? []).join(', '),
    avatar_color: p?.avatar_color ?? '#1D4ED8',
    is_public: p?.is_public ?? false,
    accepting_requests: p?.accepting_requests ?? true,
  };
}

export function MechanicProfilesSettingsSection() {
  const [mechanics, setMechanics] = useState<ShopMechanicProfileRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, MechanicDraft>>({});
  const [reviewsData, setReviewsData] = useState<ShopReviewsResponse | null>(
    null,
  );
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [mechRes, revRes] = await Promise.all([
        settingsApi.listMechanics(),
        settingsApi.listReviews(),
      ]);
      setMechanics(mechRes.mechanics);
      const nextDrafts: Record<string, MechanicDraft> = {};
      for (const m of mechRes.mechanics) {
        nextDrafts[m.user_id] = buildDraft(m);
      }
      setDrafts(nextDrafts);
      setReviewsData(revRes);
      const nextReplies: Record<string, string> = {};
      for (const r of revRes.reviews) {
        nextReplies[r.id] = r.shop_response_text ?? '';
      }
      setReplyDrafts(nextReplies);
    } catch {
      // Settings page already handles session/auth errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function updateDraft(
    userId: string,
    updater: (prev: MechanicDraft) => MechanicDraft,
  ) {
    setDrafts((prev) => {
      const cur = prev[userId];
      if (!cur) return prev;
      return { ...prev, [userId]: updater(cur) };
    });
  }

  function toggleCert(userId: string, cert: AseCertificationCode) {
    updateDraft(userId, (cur) => {
      const has = cur.ase_certifications.includes(cert);
      return {
        ...cur,
        ase_certifications: has
          ? cur.ase_certifications.filter((c) => c !== cert)
          : [...cur.ase_certifications, cert],
      };
    });
  }

  async function handleSaveMechanic(userId: string) {
    const draft = drafts[userId];
    if (!draft) return;
    setBusyId(userId);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const specialties = draft.specialtiesCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 10);
      const yearsExp = Math.max(
        0,
        Math.min(80, Number.parseInt(draft.years_experience, 10) || 0),
      );
      const res = await settingsApi.upsertMechanic(userId, {
        display_name: draft.display_name.trim() || 'Technician',
        title: draft.title.trim() || 'Certified Automotive Technician',
        bio: draft.bio.trim() || null,
        years_experience: yearsExp,
        ase_certifications: draft.ase_certifications,
        specialties,
        avatar_color: /^#[0-9A-Fa-f]{6}$/.test(draft.avatar_color)
          ? draft.avatar_color
          : '#1D4ED8',
        is_public: draft.is_public,
        accepting_requests: draft.accepting_requests,
      });
      setMechanics((prev) =>
        prev.map((m) => (m.user_id === userId ? res.mechanic : m)),
      );
      setSuccessMsg(
        `Saved public profile for ${res.mechanic.profile?.display_name ?? res.mechanic.full_name}.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to save mechanic profile.',
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveReviewModeration(
    reviewId: string,
    isPublished?: boolean,
  ) {
    setBusyId(reviewId);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const reply = (replyDrafts[reviewId] ?? '').trim();
      await settingsApi.moderateReview(reviewId, {
        shop_response_text: reply || null,
        ...(isPublished !== undefined ? { is_published: isPublished } : {}),
      });
      await loadData();
      setSuccessMsg('Updated verified customer review moderation.');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to update review.',
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div
      data-testid="settings-mechanic-profiles"
      className="flex flex-col gap-4 mt-4"
    >
      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
        >
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <Badge variant="pass" size="md">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{successMsg}</span>
        </Badge>
      )}

      {/* Public Driver App Mechanic Profiles */}
      <Card density="compact" padding="md" className="flex flex-col gap-3">
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <Wrench
                className="h-4 w-4 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <span>Public Mechanic Profiles (`/drivers/[slug]`)</span>
            </CardTitle>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Opt-in technician cards shown to drivers on your public
              storefront. Never exposes email, phone, or pay rates.
            </p>
          </div>
          <Badge variant="outline" size="sm">
            {mechanics.filter((m) => m.profile?.is_public).length} Published
          </Badge>
        </CardHeader>

        {loading ? (
          <p className="text-xs text-[var(--text-muted)] py-3">
            Loading shop technicians...
          </p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {mechanics.map((m) => {
              const draft = drafts[m.user_id];
              if (!draft) return null;
              return (
                <div
                  key={m.user_id}
                  data-testid={`settings-mechanic-card-${m.user_id}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-[var(--text-primary)]">
                        {m.full_name}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        Role: {m.role_code}
                      </div>
                    </div>
                    <StarRatingBadge
                      rating={m.rating_summary.avg_overall}
                      reviewCount={m.rating_summary.review_count}
                      size="sm"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <Input
                      label="Public Display Name"
                      value={draft.display_name}
                      onChange={(e) =>
                        updateDraft(m.user_id, (d) => ({
                          ...d,
                          display_name: e.target.value,
                        }))
                      }
                      data-testid={`mechanic-display-name-${m.user_id}`}
                    />
                    <Input
                      label="Public Title"
                      value={draft.title}
                      onChange={(e) =>
                        updateDraft(m.user_id, (d) => ({
                          ...d,
                          title: e.target.value,
                        }))
                      }
                    />
                    <Input
                      label="Years Exp"
                      type="number"
                      min={0}
                      max={80}
                      value={draft.years_experience}
                      onChange={(e) =>
                        updateDraft(m.user_id, (d) => ({
                          ...d,
                          years_experience: e.target.value,
                        }))
                      }
                    />
                  </div>

                  <Input
                    label="Specialties (comma-separated)"
                    value={draft.specialtiesCsv}
                    onChange={(e) =>
                      updateDraft(m.user_id, (d) => ({
                        ...d,
                        specialtiesCsv: e.target.value,
                      }))
                    }
                    placeholder="Brakes & Suspension, Hybrid / Electrical"
                  />

                  <Input
                    label="Short Driver Bio (max 400 chars)"
                    maxLength={400}
                    value={draft.bio}
                    onChange={(e) =>
                      updateDraft(m.user_id, (d) => ({
                        ...d,
                        bio: e.target.value,
                      }))
                    }
                  />

                  <div className="flex flex-col gap-1">
                    <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                      ASE Certifications
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {ASE_CERT_CODES.map((code) => {
                        const active = draft.ase_certifications.includes(code);
                        return (
                          <button
                            key={code}
                            type="button"
                            title={ASE_CERT_LABELS[code]}
                            aria-pressed={active}
                            onClick={() => toggleCert(m.user_id, code)}
                            className={[
                              'min-h-[28px] px-2 rounded border text-[11px] font-bold mono-code cursor-pointer',
                              active
                                ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]',
                            ].join(' ')}
                          >
                            {code.replace('MASTER_A1_A8', 'MASTER')}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)] text-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.is_public}
                          onChange={(e) =>
                            updateDraft(m.user_id, (d) => ({
                              ...d,
                              is_public: e.target.checked,
                            }))
                          }
                          data-testid={`mechanic-is-public-${m.user_id}`}
                        />
                        <span>Published on /drivers</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.accepting_requests}
                          onChange={(e) =>
                            updateDraft(m.user_id, (d) => ({
                              ...d,
                              accepting_requests: e.target.checked,
                            }))
                          }
                        />
                        <span>Accepting Slot Requests</span>
                      </label>
                    </div>

                    <Button
                      type="button"
                      variant="primary"
                      size="compact"
                      loading={busyId === m.user_id}
                      onClick={() => void handleSaveMechanic(m.user_id)}
                      leftIcon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid={`save-mechanic-profile-${m.user_id}`}
                    >
                      Save Public Profile
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* RO-Verified Customer Reviews Moderation */}
      {reviewsData && (
        <Card
          density="compact"
          padding="md"
          data-testid="settings-customer-reviews"
          className="flex flex-col gap-3"
        >
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2">
                <Star
                  className="h-4 w-4 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <span>
                  Verified Customer Reviews ({reviewsData.reviews.length})
                </span>
              </CardTitle>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Respond publicly to verified RO reviews or toggle visibility
                (delete disabled for audit integrity).
              </p>
            </div>
            <StarRatingBadge
              rating={reviewsData.breakdown.overall_avg}
              reviewCount={reviewsData.breakdown.total_reviews}
              size="sm"
            />
          </CardHeader>

          {reviewsData.reviews.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              No verified customer reviews yet.
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {reviewsData.reviews.map((rev) => (
                <div
                  key={rev.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <StarRatingBadge rating={rev.overall_rating} size="sm" />
                      <span className="font-bold">
                        {rev.reviewer_display_name}
                      </span>
                      <span className="text-[var(--text-secondary)]">
                        {rev.vehicle_summary}
                      </span>
                      {rev.ro_number && (
                        <Badge variant="outline" mono size="sm">
                          RO #{rev.ro_number}
                        </Badge>
                      )}
                    </div>
                    <Badge
                      variant={rev.is_published ? 'pass' : 'neutral'}
                      size="sm"
                    >
                      {rev.is_published ? 'Published' : 'Hidden'}
                    </Badge>
                  </div>

                  {rev.comment && (
                    <p className="text-[var(--text-primary)]">{rev.comment}</p>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
                    <div className="flex-1">
                      <Input
                        label="Shop Public Response"
                        value={replyDrafts[rev.id] ?? ''}
                        onChange={(e) =>
                          setReplyDrafts((prev) => ({
                            ...prev,
                            [rev.id]: e.target.value,
                          }))
                        }
                        placeholder="Thank the driver or share follow-up context..."
                      />
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        type="button"
                        variant="secondary"
                        size="compact"
                        loading={busyId === rev.id}
                        onClick={() =>
                          void handleSaveReviewModeration(
                            rev.id,
                            !rev.is_published,
                          )
                        }
                        leftIcon={
                          rev.is_published ? (
                            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          )
                        }
                      >
                        {rev.is_published ? 'Hide' : 'Publish'}
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="compact"
                        loading={busyId === rev.id}
                        onClick={() => void handleSaveReviewModeration(rev.id)}
                        leftIcon={
                          <MessageSquare
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                        }
                      >
                        Save Reply
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
