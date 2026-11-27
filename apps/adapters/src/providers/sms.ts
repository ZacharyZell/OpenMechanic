import {
  ByoTwilioConfigSchema,
  buildApprovalCopyPayload,
  formatSmsApprovalBody,
  type ByoTwilioConfig,
  type ShopCreds,
  type SmsApprovalDispatchResult,
  type SmsApprovalMessageInput,
  type SmsApprovalNotifier,
} from '@openmechanic/contracts';

export class SmsAdapterError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'SmsAdapterError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class SmsUriFallbackNotifier implements SmsApprovalNotifier {
  readonly id = 'sms-uri-fallback' as const;
  readonly mode = 'SMS_URI' as const;

  async sendApprovalLink(
    input: SmsApprovalMessageInput,
  ): Promise<SmsApprovalDispatchResult> {
    const built = buildApprovalCopyPayload(input);
    return {
      mode: 'SMS_URI',
      deliveredByProvider: false,
      smsUri: built.smsUri,
      copyMessageText: built.copyMessageText,
    };
  }
}

export interface TwilioRestRequest {
  endpointUrl: string;
  headers: Record<string, string>;
  formParams: Record<string, string>;
}

export function buildTwilioSmsRequest(
  input: SmsApprovalMessageInput,
  config: ByoTwilioConfig,
): TwilioRestRequest {
  const validated = ByoTwilioConfigSchema.parse(config);
  const body = formatSmsApprovalBody(input);
  const to = input.toPhoneE164.trim();

  if (!/^\+[1-9]\d{1,14}$/.test(to)) {
    throw new SmsAdapterError(
      'INVALID_E164_PHONE',
      `Destination phone "${to}" must be valid E.164 format`,
      400,
    );
  }

  const basicAuth = Buffer.from(
    `${validated.accountSid}:${validated.authToken}`,
    'utf8',
  ).toString('base64');

  const formParams: Record<string, string> = {
    To: to,
    Body: body,
  };
  if (validated.messagingServiceSid) {
    formParams.MessagingServiceSid = validated.messagingServiceSid;
  } else {
    formParams.From = validated.fromPhoneE164;
  }

  return {
    endpointUrl: `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(validated.accountSid)}/Messages.json`,
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    formParams,
  };
}

export class ByoTwilioSmsNotifier implements SmsApprovalNotifier {
  readonly id = 'byo-twilio' as const;
  readonly mode = 'BYO_TWILIO' as const;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly fallback = new SmsUriFallbackNotifier();

  constructor(options: { fetchFn?: typeof fetch; timeoutMs?: number } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 6000;
  }

  async sendApprovalLink(
    input: SmsApprovalMessageInput,
    shopCreds?: ShopCreds,
    options?: { fallbackOnMissingCreds?: boolean },
  ): Promise<SmsApprovalDispatchResult> {
    const secrets = shopCreds?.plaintextSecrets;
    if (!secrets?.accountSid || !secrets?.authToken || !secrets?.fromPhoneE164) {
      if (options?.fallbackOnMissingCreds) {
        return this.fallback.sendApprovalLink(input);
      }
      throw new SmsAdapterError(
        'TWILIO_CREDENTIALS_REQUIRED',
        'BYO Twilio requires accountSid, authToken, and fromPhoneE164',
        428,
      );
    }

    const req = buildTwilioSmsRequest(input, {
      accountSid: secrets.accountSid,
      authToken: secrets.authToken,
      fromPhoneE164: secrets.fromPhoneE164,
      messagingServiceSid: secrets.messagingServiceSid,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchFn(req.endpointUrl, {
        method: 'POST',
        headers: req.headers,
        body: new URLSearchParams(req.formParams).toString(),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new SmsAdapterError(
          'TWILIO_API_ERROR',
          `Twilio Messages API returned HTTP ${res.status}`,
          502,
        );
      }

      const json = (await res.json()) as { sid?: string };
      const copyPayload = buildApprovalCopyPayload(input);
      return {
        mode: 'BYO_TWILIO',
        deliveredByProvider: true,
        providerMessageSid: json.sid,
        smsUri: copyPayload.smsUri,
        copyMessageText: copyPayload.copyMessageText,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
