'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertOctagon,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  Select,
} from '@/components/ui';
import {
  ApiError,
  getEventsStreamUrl,
  inboxApi,
  type InboxThreadDetailResponse,
  type InboxThreadDto,
  type SmsDeliveryStatus,
} from '@/lib/api-client';

function statusBadgeVariant(
  status?: SmsDeliveryStatus,
): 'pass' | 'warn' | 'urgent' | 'neutral' {
  switch (status) {
    case 'DELIVERED':
    case 'SENT':
      return 'pass';
    case 'LOCAL':
      return 'warn';
    case 'FAILED':
      return 'urgent';
    default:
      return 'neutral';
  }
}

export default function CounterInboxPage() {
  const [threads, setThreads] = useState<InboxThreadDto[]>([]);
  const [totalUnread, setTotalUnread] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [threadDetail, setThreadDetail] =
    useState<InboxThreadDetailResponse | null>(null);

  const [composeBody, setComposeBody] = useState('');
  const [sendMode, setSendMode] = useState<'AUTO' | 'LIVE' | 'SANDBOX'>('AUTO');
  const [smsFallbackUri, setSmsFallbackUri] = useState<string | null>(null);
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const qs = new URLSearchParams(window.location.search);
    const cid = qs.get('customer_id');
    if (cid) setSelectedCustomerId(cid);
  }, []);

  const loadThreads = useCallback(async () => {
    setLoadingThreads(true);
    try {
      const res = await inboxApi.listThreads({
        q: searchQuery.trim() || undefined,
        unread_only: unreadOnly || undefined,
      });
      setThreads(res.threads);
      setTotalUnread(res.total_unread);
      setSelectedCustomerId((prev) => {
        if (prev && res.threads.some((t) => t.customer_id === prev)) {
          return prev;
        }
        return res.threads[0]?.customer_id ?? prev;
      });
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to load SMS inbox threads.',
      );
    } finally {
      setLoadingThreads(false);
    }
  }, [searchQuery, unreadOnly]);

  const loadSelectedThread = useCallback(
    async (customerId: string, markRead = true) => {
      if (!customerId) {
        setThreadDetail(null);
        return;
      }
      setLoadingMessages(true);
      try {
        const res = await inboxApi.getThread(customerId);
        setThreadDetail(res);
        if (markRead) {
          const readRes = await inboxApi.markThreadRead(customerId);
          if (readRes.updated_count > 0) {
            setThreads((prev) =>
              prev.map((t) =>
                t.customer_id === customerId ? { ...t, unread_count: 0 } : t,
              ),
            );
            setTotalUnread((prev) => Math.max(0, prev - readRes.updated_count));
          }
        }
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to open customer SMS conversation.',
        );
      } finally {
        setLoadingMessages(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  useEffect(() => {
    if (!selectedCustomerId) {
      setThreadDetail(null);
      return;
    }
    setSmsFallbackUri(null);
    setStatusNote(null);
    void loadSelectedThread(selectedCustomerId, true);
  }, [selectedCustomerId, loadSelectedThread]);

  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource(getEventsStreamUrl(), { withCredentials: true });
      const onRefresh = () => {
        void loadThreads();
        if (selectedCustomerId) {
          void loadSelectedThread(selectedCustomerId, true);
        }
      };
      es.addEventListener('comms.message_created', onRefresh);
      es.addEventListener('ro.updated', onRefresh);
      return () => {
        es?.removeEventListener('comms.message_created', onRefresh);
        es?.removeEventListener('ro.updated', onRefresh);
        es?.close();
      };
    } catch {
      return undefined;
    }
  }, [loadThreads, loadSelectedThread, selectedCustomerId]);

  const activeThreadSummary = useMemo(
    () => threads.find((t) => t.customer_id === selectedCustomerId) ?? null,
    [threads, selectedCustomerId],
  );

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCustomerId) return;
    if (!composeBody.trim()) {
      setErrorMsg('Enter an SMS message before sending.');
      return;
    }

    setSending(true);
    setErrorMsg(null);
    setStatusNote(null);
    setSmsFallbackUri(null);
    try {
      const res = await inboxApi.sendMessage(selectedCustomerId, {
        body: composeBody.trim(),
        ro_id: activeThreadSummary?.latest_ro_id ?? null,
        channel: 'SMS',
        mode: sendMode,
      });
      setComposeBody('');
      setSmsFallbackUri(res.smsShareUri ?? null);
      setStatusNote(
        sendMode === 'SANDBOX'
          ? 'Sent in SANDBOX preview mode (no live Twilio SMS charged).'
          : `SMS dispatched (${res.message.delivery_status}).`,
      );
      await Promise.all([
        loadThreads(),
        loadSelectedThread(selectedCustomerId, true),
      ]);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to send SMS reply.',
      );
    } finally {
      setSending(false);
    }
  }

  const isOptedOut = Boolean(threadDetail?.customer.sms_opt_out);

  return (
    <div
      data-testid="z56-sms-inbox"
      className="flex flex-col gap-4 min-w-0 overflow-x-clip"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <MessageSquare
              className="h-5 w-5 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span>Two-Way Customer SMS Inbox</span>
            {totalUnread > 0 && (
              <Badge variant="urgent" size="sm" mono>
                {totalUnread} unread
              </Badge>
            )}
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Unified SMS customer threads with live Twilio / SANDBOX status, TCPA{' '}
            <span className="mono-code">STOP</span> opt-out enforcement, and instant device{' '}
            <span className="mono-code">sms:</span> fallback.
          </p>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="compact"
          onClick={() => void loadThreads()}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Refresh Inbox
        </Button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-md border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-medium"
        >
          {errorMsg}
        </div>
      )}

      {statusNote && (
        <div
          role="status"
          className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-medium"
        >
          {statusNote}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
        {/* Left Thread List */}
        <Card
          density="compact"
          padding="sm"
          className="lg:col-span-4 flex flex-col gap-2.5 min-w-0"
        >
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <Input
                placeholder="Search customer, phone, RO #..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                data-testid="inbox-search-input"
              />
            </div>
            <Button
              type="button"
              variant={unreadOnly ? 'primary' : 'secondary'}
              size="compact"
              aria-pressed={unreadOnly}
              onClick={() => setUnreadOnly((prev) => !prev)}
              data-testid="inbox-unread-filter"
            >
              Unread Only
            </Button>
          </div>

          <div className="flex flex-col gap-1.5 max-h-[600px] overflow-y-auto">
            {loadingThreads && threads.length === 0 ? (
              <div className="h-32 rounded bg-[var(--bg-surface-alt)] animate-pulse" />
            ) : threads.length === 0 ? (
              <div className="rounded border border-dashed border-[var(--border-subtle)] p-4 text-center text-xs text-[var(--text-secondary)]">
                No SMS threads match your current filter.
              </div>
            ) : (
              threads.map((thread) => {
                const selected = thread.customer_id === selectedCustomerId;
                return (
                  <button
                    key={thread.customer_id}
                    type="button"
                    data-testid={`inbox-thread-item-${thread.customer_id}`}
                    onClick={() => setSelectedCustomerId(thread.customer_id)}
                    className={[
                      'w-full text-left rounded-md border p-2.5 transition-colors flex flex-col gap-1 cursor-pointer',
                      selected
                        ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)]',
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                        {thread.customer_name}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {thread.sms_opt_out && (
                          <Badge variant="urgent" size="sm" mono>
                            STOP
                          </Badge>
                        )}
                        {thread.unread_count > 0 && (
                          <Badge
                            variant="urgent"
                            size="sm"
                            mono
                            data-testid={`inbox-thread-unread-${thread.customer_id}`}
                          >
                            {thread.unread_count}
                          </Badge>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                      <span className="mono-code truncate">
                        {thread.phone_e164 ?? 'No phone'}
                      </span>
                      {thread.latest_ro_number && (
                        <span className="mono-code shrink-0">
                          RO #{thread.latest_ro_number}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] truncate">
                      {thread.last_message_body}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </Card>

        {/* Right Active Conversation */}
        <Card
          density="compact"
          padding="md"
          className="lg:col-span-8 flex flex-col gap-3 min-w-0"
        >
          {!threadDetail ? (
            <div className="p-8 text-center text-xs text-[var(--text-secondary)]">
              {loadingMessages
                ? 'Loading customer thread...'
                : 'Select a customer thread on the left to inspect or send messages.'}
            </div>
          ) : (
            <>
              <CardHeader className="flex-wrap gap-2 mb-0 pb-2 border-b border-[var(--border-subtle)]">
                <div className="min-w-0">
                  <CardTitle className="flex items-center gap-2 flex-wrap">
                    <span>{threadDetail.customer.customer_name}</span>
                    {threadDetail.customer.phone_e164 && (
                      <Badge variant="neutral" size="sm" mono>
                        {threadDetail.customer.phone_e164}
                      </Badge>
                    )}
                    {activeThreadSummary?.latest_ro_id &&
                      activeThreadSummary.latest_ro_number && (
                        <Link
                          href={`/counter/ro/${activeThreadSummary.latest_ro_id}`}
                          className="text-xs font-semibold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                        >
                          <span>RO #{activeThreadSummary.latest_ro_number}</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      )}
                  </CardTitle>
                </div>
                {isOptedOut && (
                  <Badge variant="urgent" size="sm" mono>
                    TCPA STOP OPT-OUT
                  </Badge>
                )}
              </CardHeader>

              {isOptedOut && (
                <div
                  data-testid="inbox-optout-banner"
                  role="alert"
                  className="rounded-md border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-xs flex items-start gap-2"
                >
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <div className="font-bold">
                      SMS Blocked — Customer Replied STOP (422 SMS_OPTED_OUT)
                    </div>
                    <p className="mt-0.5">
                      Outbound SMS replies are blocked until the customer texts{' '}
                      <span className="mono-code font-bold">START</span> or re-opts in.
                      Use phone or email contact for updates.
                    </p>
                  </div>
                </div>
              )}

              <div
                data-testid="inbox-message-list"
                className="flex flex-col gap-2 max-h-[420px] overflow-y-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3"
              >
                {threadDetail.messages.length === 0 ? (
                  <div className="text-xs text-[var(--text-muted)] text-center py-6">
                    No messages recorded in this thread yet.
                  </div>
                ) : (
                  threadDetail.messages.map((msg) => {
                    const inbound = msg.direction === 'INBOUND';
                    return (
                      <div
                        key={msg.id}
                        data-testid={`inbox-message-bubble-${msg.id}`}
                        className={[
                          'max-w-[85%] rounded-lg border px-3 py-2 text-xs flex flex-col gap-1',
                          inbound
                            ? 'self-start border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                            : 'self-end border-[var(--accent-primary)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)]',
                        ].join(' ')}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                          <span className="font-bold uppercase">
                            {inbound ? 'Customer (Inbound)' : 'Shop Counter (Outbound)'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Badge
                              variant={statusBadgeVariant(msg.delivery_status)}
                              size="sm"
                              mono
                            >
                              {msg.delivery_status ?? 'SENT'}
                            </Badge>
                            <span className="tabular-nums">
                              {new Date(msg.created_at).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                        </div>
                        <p className="whitespace-pre-wrap break-words text-xs">
                          {msg.body}
                        </p>
                      </div>
                    );
                  })
                )}
              </div>

              <form
                onSubmit={(e) => void handleSendMessage(e)}
                className="flex flex-col gap-2.5 pt-2 border-t border-[var(--border-subtle)]"
              >
                <textarea
                  rows={3}
                  value={composeBody}
                  onChange={(e) => setComposeBody(e.target.value)}
                  disabled={isOptedOut}
                  placeholder={
                    isOptedOut
                      ? 'Outbound SMS disabled (customer replied STOP)...'
                      : 'Write a clear SMS update for this customer...'
                  }
                  data-testid="inbox-compose-input"
                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] disabled:opacity-60"
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-44">
                      <Select
                        aria-label="SMS Send Mode"
                        value={sendMode}
                        onChange={(e) =>
                          setSendMode(
                            e.target.value as 'AUTO' | 'LIVE' | 'SANDBOX',
                          )
                        }
                        data-testid="inbox-send-mode-select"
                        options={[
                          { value: 'AUTO', label: 'AUTO (Twilio or Fallback)' },
                          { value: 'LIVE', label: 'LIVE (BYO Twilio)' },
                          { value: 'SANDBOX', label: 'SANDBOX (Preview)' },
                        ]}
                      />
                    </div>
                    {sendMode === 'SANDBOX' && (
                      <Badge variant="warn" size="sm" mono>
                        SANDBOX PREVIEW
                      </Badge>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {smsFallbackUri && (
                      <a
                        href={smsFallbackUri}
                        data-testid="inbox-sms-uri-fallback"
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-primary)] hover:underline"
                      >
                        <AlertOctagon className="h-3.5 w-3.5" aria-hidden="true" />
                        Open Native SMS Composer
                      </a>
                    )}
                    <Button
                      type="submit"
                      variant="primary"
                      size="compact"
                      loading={sending}
                      disabled={sending || isOptedOut}
                      leftIcon={<Send className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid="inbox-send-btn"
                    >
                      Send SMS
                    </Button>
                  </div>
                </div>
              </form>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
