export type PlatformKind = 'mac' | 'windows' | 'ios' | 'android' | 'other';

/**
 * Detects the client operating system across macOS, Windows, iOS/iPadOS, Android, and Linux.
 * Safe to invoke during SSR (returns 'other' when navigator is unavailable).
 */
export function detectPlatform(
  userAgent?: string,
  platformHint?: string,
): PlatformKind {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const ua = (userAgent ?? nav?.userAgent ?? '').toLowerCase();
  const plat = (
    platformHint ??
    (nav as { userAgentData?: { platform?: string } } | undefined)
      ?.userAgentData?.platform ??
    nav?.platform ??
    ''
  ).toLowerCase();
  const maxTouchPoints = nav?.maxTouchPoints ?? 0;

  if (!ua && !plat) {
    return 'other';
  }

  // iOS / iPadOS (including iPadOS reporting "Macintosh" with touch points > 1)
  if (
    /iphone|ipad|ipod/.test(ua) ||
    plat.includes('iphone') ||
    plat.includes('ipad') ||
    (plat.includes('mac') && maxTouchPoints > 1)
  ) {
    return 'ios';
  }

  if (/android/.test(ua) || plat.includes('android')) {
    return 'android';
  }

  if (/mac os x|macintosh/.test(ua) || plat.includes('mac')) {
    return 'mac';
  }

  if (/windows|win32|win64/.test(ua) || plat.includes('win')) {
    return 'windows';
  }

  return 'other';
}

export function isMacPlatform(platform?: PlatformKind): boolean {
  const resolved = platform ?? detectPlatform();
  return resolved === 'mac';
}

/**
 * Formats an OS-aware keyboard shortcut label (e.g. `⌘K` on macOS vs `Ctrl+K` on Windows/Linux).
 */
export function getShortcutLabel(
  key: string,
  platform?: PlatformKind,
): string {
  const trimmed = key.trim();
  if (!trimmed) return '';

  // Function keys or bare navigation keys do not use Cmd/Ctrl prefix
  if (/^F\d{1,2}$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }

  const normalizedKey =
    trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
  const resolved = platform ?? detectPlatform();
  return resolved === 'mac' ? `⌘${normalizedKey}` : `Ctrl+${normalizedKey}`;
}

/**
 * Builds an OS-compatible `sms:` URI:
 * - iOS/iPadOS uses `sms:<number>&body=<encoded>`
 * - Android & others use `sms:<number>?body=<encoded>`
 */
export function buildCrossPlatformSmsUri(
  phone: string,
  body: string,
  platform?: PlatformKind,
): string {
  const sanitizedPhone = phone.trim().replace(/[^\d+]/g, '');
  const encodedBody = encodeURIComponent(body);
  const resolved = platform ?? detectPlatform();
  const separator = resolved === 'ios' ? '&' : '?';
  return `sms:${sanitizedPhone}${separator}body=${encodedBody}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', 'true');
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }

  return false;
}

export interface ShareApprovalLinkInput {
  title: string;
  text: string;
  url: string;
  phone?: string;
}

export interface ShareApprovalLinkResult {
  method: 'web-share' | 'sms' | 'clipboard' | 'none';
  ok: boolean;
  smsUri?: string;
  copiedText: string;
}

/**
 * Shares a customer approval link using the best available cross-platform channel:
 * 1. Web Share API (`navigator.share`) when available
 * 2. Native `sms:` URI on iOS/Android when `phone` is supplied
 * 3. Clipboard copy fallback (also returning `smsUri` when `phone` is provided)
 */
export async function shareApprovalLink(
  input: ShareApprovalLinkInput,
): Promise<ShareApprovalLinkResult> {
  const platform = detectPlatform();
  const fullText = input.text.includes(input.url)
    ? input.text
    : `${input.text} ${input.url}`.trim();
  const smsUri = input.phone
    ? buildCrossPlatformSmsUri(input.phone, fullText, platform)
    : undefined;

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function'
  ) {
    try {
      await navigator.share({
        title: input.title,
        text: input.text,
        url: input.url,
      });
      return {
        method: 'web-share',
        ok: true,
        smsUri,
        copiedText: fullText,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return {
          method: 'web-share',
          ok: false,
          smsUri,
          copiedText: fullText,
        };
      }
      // Otherwise fall through to SMS / Clipboard fallback
    }
  }

  if (smsUri && (platform === 'ios' || platform === 'android')) {
    try {
      window.location.assign(smsUri);
      await copyToClipboard(fullText);
      return {
        method: 'sms',
        ok: true,
        smsUri,
        copiedText: fullText,
      };
    } catch {
      // Fall through to clipboard
    }
  }

  const copied = await copyToClipboard(fullText);
  if (copied) {
    return {
      method: 'clipboard',
      ok: true,
      smsUri,
      copiedText: fullText,
    };
  }

  if (smsUri) {
    return {
      method: 'sms',
      ok: true,
      smsUri,
      copiedText: fullText,
    };
  }

  return {
    method: 'none',
    ok: false,
    smsUri,
    copiedText: fullText,
  };
}
