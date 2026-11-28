'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, ShieldCheck, Star } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardTitle,
  Input,
  StarRatingBadge,
} from '@/components/ui';
import {
  ApiError,
  portalApi,
  type PortalReviewEligibilityResponse,
  type PublicCustomerReviewDTO,
} from '@/lib/api-client';

const RATING_DIMENSIONS = [
  { key: 'overall_rating', label: 'Overall Visit' },
  { key: 'communication_rating', label: 'Communication' },
  { key: 'transparency_rating', label: 'Price Transparency' },
  { key: 'workmanship_rating', label: 'Workmanship' },
  { key: 'timeliness_rating', label: 'Timeliness' },
] as const;

type RatingKey = (typeof RATING_DIMENSIONS)[number]['key'];

export interface VerifiedReviewCardProps {
  token: string;
}

export function VerifiedReviewCard({ token }: VerifiedReviewCardProps) {
  const [eligibility, setEligibility] =
    useState<PortalReviewEligibilityResponse | null>(null);
  const [submittedReview, setSubmittedReview] =
    useState<PublicCustomerReviewDTO | null>(null);

  const [ratings, setRatings] = useState<Record<RatingKey, number>>({
    overall_rating: 5,
    communication_rating: 5,
    transparency_rating: 5,
    workmanship_rating: 5,
    timeliness_rating: 5,
  });
  const [serviceSummary, setServiceSummary] = useState('');
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    portalApi
      .getReviewEligibility(token)
      .then((res) => {
        if (cancelled) return;
        setEligibility(res);
        if (res.existing_review) {
          setSubmittedReview(res.existing_review);
        }
      })
      .catch(() => {
        // Keep portal clutter-free if token is not eligible or invalid
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (!eligibility) return null;
  const canShow =
    eligibility.eligible ||
    Boolean(eligibility.can_review) ||
    Boolean(submittedReview);
  if (!canShow) return null;

  async function handleSubmitReview(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await portalApi.submitReview(token, {
        overall_rating: ratings.overall_rating,
        communication_rating: ratings.communication_rating,
        transparency_rating: ratings.transparency_rating,
        workmanship_rating: ratings.workmanship_rating,
        timeliness_rating: ratings.timeliness_rating,
        service_summary: serviceSummary.trim() || null,
        comment: comment.trim() || null,
      });
      setSubmittedReview(res.review);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to submit verified review right now.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card
      density="portal"
      padding="md"
      data-testid="portal-verified-review-card"
      className="border-2 border-[var(--accent-solid)] flex flex-col gap-3.5 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-base">
              Verified Visit Review · RO #{eligibility.ro_number}
            </CardTitle>
            <Badge variant="pass" size="sm">
              <ShieldCheck className="h-3 w-3 mr-1 inline-block" aria-hidden="true" />
              Verified Customer
            </Badge>
          </div>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            {eligibility.vehicle_summary}
            {eligibility.tech_display_name
              ? ` · Serviced by ${eligibility.tech_display_name}`
              : ''}
          </p>
        </div>
      </div>

      {submittedReview ? (
        <div
          data-testid="portal-review-submitted"
          className="rounded-xl border border-[var(--pass-solid)] bg-[var(--pass-bg)] p-3.5 flex flex-col gap-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-[var(--pass-fg)]">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Thank you! Your RO-verified review is published.</span>
            </div>
            <StarRatingBadge
              rating={submittedReview.overall_rating}
              size="sm"
            />
          </div>
          <div className="text-xs text-[var(--text-primary)] flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
            <span>Comm: {submittedReview.communication_rating}/5</span>
            <span>Transparency: {submittedReview.transparency_rating}/5</span>
            <span>Workmanship: {submittedReview.workmanship_rating}/5</span>
            <span>Timeliness: {submittedReview.timeliness_rating}/5</span>
          </div>
          {submittedReview.comment && (
            <p className="text-xs sm:text-sm text-[var(--text-primary)]">
              &ldquo;{submittedReview.comment}&rdquo;
            </p>
          )}
        </div>
      ) : (
        <form
          onSubmit={(e) => void handleSubmitReview(e)}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-col gap-2">
            {RATING_DIMENSIONS.map((dim) => {
              const current = ratings[dim.key];
              return (
                <div
                  key={dim.key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  <span className="text-xs sm:text-sm font-semibold text-[var(--text-primary)]">
                    {dim.label}
                  </span>
                  <div
                    role="group"
                    aria-label={`${dim.label} rating`}
                    className="flex items-center gap-1"
                  >
                    {[1, 2, 3, 4, 5].map((star) => {
                      const active = star <= current;
                      return (
                        <button
                          key={star}
                          type="button"
                          onClick={() =>
                            setRatings((prev) => ({
                              ...prev,
                              [dim.key]: star,
                            }))
                          }
                          aria-label={`${dim.label} ${star} out of 5`}
                          aria-pressed={current === star}
                          data-testid={`review-star-${dim.key}-${star}`}
                          className="min-h-[44px] min-w-[40px] inline-flex items-center justify-center rounded-lg cursor-pointer hover:bg-[var(--bg-surface-alt)]"
                        >
                          <Star
                            className={[
                              'h-5 w-5',
                              active
                                ? 'fill-amber-400 text-amber-500'
                                : 'text-[var(--text-muted)]',
                            ].join(' ')}
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          <Input
            touchSize
            label="Service Summary (optional)"
            placeholder="e.g. Front Brake Pad & Rotor Service"
            value={serviceSummary}
            onChange={(e) => setServiceSummary(e.target.value)}
            data-testid="portal-review-service-summary"
          />

          <div className="flex flex-col gap-1">
            <label
              htmlFor="portal-review-comment"
              className="text-sm font-semibold text-[var(--text-primary)]"
            >
              Review Comment (optional)
            </label>
            <textarea
              id="portal-review-comment"
              rows={3}
              maxLength={1500}
              placeholder="How did the advisor and technician do?"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              data-testid="portal-review-comment"
              className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2.5 text-sm text-[var(--text-primary)]"
            />
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2.5 text-xs sm:text-sm font-semibold"
            >
              {errorMsg}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            size="touch-lg"
            loading={submitting}
            fullWidth
            data-testid="portal-review-submit-btn"
          >
            Submit Verified Review
          </Button>
        </form>
      )}
    </Card>
  );
}
