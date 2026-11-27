import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';

const GCM_ALGORITHM = 'aes-256-gcm' as const;
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const AES_256_KEY_BYTES = 32;

export const EncryptedSecretEnvelopeSchema = z
  .object({
    version: z.literal(1),
    algorithm: z.literal(GCM_ALGORITHM),
    encryption_key_id: z.string().min(1),
    aad: z.string().min(3),
    iv_b64: z.string().min(1),
    auth_tag_b64: z.string().min(1),
    ciphertext_b64: z.string(),
  })
  .strict();

export type EncryptedSecretEnvelope = z.infer<typeof EncryptedSecretEnvelopeSchema>;

export interface SecretKeyring {
  activeKeyId: string;
  keys: Record<string, Buffer | Uint8Array | string>;
}

export class TenantSecretCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantSecretCryptoError';
  }
}

/**
 * Builds mandatory GCM Additional Authenticated Data binding ciphertext
 * to a specific tenant shop and target entity (e.g. `shop_id:vendor_id` or `shop_id:shop`).
 */
export function buildTenantSecretAad(shopId: string, entityId: string): string {
  const s = shopId.trim();
  const e = entityId.trim();
  if (!s || !e || s.includes(':') || e.includes(':')) {
    throw new TenantSecretCryptoError(
      'Invalid shopId or entityId for tenant secret AAD binding',
    );
  }
  return `${s}:${e}`;
}

/**
 * Decodes a 32-byte AES-256 key from Buffer, Uint8Array, 64-char hex, or base64.
 */
export function decodeAes256Key(raw: Buffer | Uint8Array | string): Buffer {
  let buf: Buffer;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      buf = Buffer.from(trimmed, 'hex');
    } else {
      buf = Buffer.from(trimmed, 'base64');
    }
  } else {
    buf = Buffer.from(raw);
  }

  if (buf.length !== AES_256_KEY_BYTES) {
    throw new TenantSecretCryptoError(
      `AES-256-GCM key must be exactly ${AES_256_KEY_BYTES} bytes, got ${buf.length}`,
    );
  }
  return buf;
}

/**
 * Parses ENCRYPTION_KEYRING_JSON (or single ENCRYPTION_MASTER_KEY) from environment variables.
 * Supports `{ "activeKeyId": "k2", "keys": { "k1": "...", "k2": "..." } }`
 * or flat `{ "1": "...", "2": "..." }` (highest sorted key becomes activeKeyId).
 */
export function parseEncryptionKeyringFromEnv(
  env: Record<string, string | undefined>,
): SecretKeyring {
  const keyringJson = env.ENCRYPTION_KEYRING_JSON?.trim();
  if (keyringJson) {
    const parsed = JSON.parse(keyringJson) as Record<string, unknown>;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof parsed.activeKeyId === 'string' &&
      typeof parsed.keys === 'object' &&
      parsed.keys !== null
    ) {
      const keys = parsed.keys as Record<string, string>;
      if (!keys[parsed.activeKeyId]) {
        throw new TenantSecretCryptoError(
          `activeKeyId "${parsed.activeKeyId}" missing in ENCRYPTION_KEYRING_JSON.keys`,
        );
      }
      return { activeKeyId: parsed.activeKeyId, keys };
    }

    const flatKeys: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v !== 'string') {
        throw new TenantSecretCryptoError(
          `Invalid key value for key_id "${k}" in ENCRYPTION_KEYRING_JSON`,
        );
      }
      flatKeys[k] = v;
    }
    const keyIds = Object.keys(flatKeys).sort();
    const latestKeyId = keyIds.at(-1);
    if (!latestKeyId) {
      throw new TenantSecretCryptoError('ENCRYPTION_KEYRING_JSON contains no keys');
    }
    return { activeKeyId: latestKeyId, keys: flatKeys };
  }

  const masterKey = env.ENCRYPTION_MASTER_KEY?.trim();
  if (masterKey) {
    const keyId = env.ENCRYPTION_KEY_ID?.trim() || 'v1';
    return { activeKeyId: keyId, keys: { [keyId]: masterKey } };
  }

  throw new TenantSecretCryptoError(
    'Missing ENCRYPTION_KEYRING_JSON or ENCRYPTION_MASTER_KEY',
  );
}

export interface EncryptTenantSecretOptions {
  shopId: string;
  entityId: string;
  keyring: SecretKeyring;
  keyId?: string;
}

/**
 * Encrypts a tenant secret string (typically serialized JSON credentials) using AES-256-GCM
 * with a fresh 96-bit random IV, mandatory tenant AAD (`shop_id:entity_id`), and key versioning.
 */
export function encryptTenantSecret(
  plaintext: string,
  options: EncryptTenantSecretOptions,
): EncryptedSecretEnvelope {
  const keyId = options.keyId ?? options.keyring.activeKeyId;
  const rawKey = options.keyring.keys[keyId];
  if (!rawKey) {
    throw new TenantSecretCryptoError(`Unknown encryption_key_id "${keyId}"`);
  }

  const key = decodeAes256Key(rawKey);
  const aad = buildTenantSecretAad(options.shopId, options.entityId);
  const iv = randomBytes(GCM_IV_BYTES);

  const cipher = createCipheriv(GCM_ALGORITHM, key, iv, {
    authTagLength: GCM_TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(aad, 'utf8'));

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    version: 1,
    algorithm: GCM_ALGORITHM,
    encryption_key_id: keyId,
    aad,
    iv_b64: iv.toString('base64'),
    auth_tag_b64: authTag.toString('base64'),
    ciphertext_b64: encrypted.toString('base64'),
  };
}

export interface DecryptTenantSecretOptions {
  shopId: string;
  entityId: string;
  keyring: SecretKeyring;
}

/**
 * Decrypts a tenant secret envelope, enforcing both explicit AAD equality and
 * AES-256-GCM authentication tag verification against `shop_id:entity_id`.
 */
export function decryptTenantSecret(
  envelopeInput: EncryptedSecretEnvelope,
  options: DecryptTenantSecretOptions,
): string {
  const parsed = EncryptedSecretEnvelopeSchema.safeParse(envelopeInput);
  if (!parsed.success) {
    throw new TenantSecretCryptoError(
      `Invalid encrypted secret envelope: ${parsed.error.message}`,
    );
  }
  const envelope = parsed.data;
  const expectedAad = buildTenantSecretAad(options.shopId, options.entityId);

  if (envelope.aad !== expectedAad) {
    throw new TenantSecretCryptoError(
      'Tenant AAD mismatch: ciphertext belongs to a different shop or entity',
    );
  }

  const rawKey = options.keyring.keys[envelope.encryption_key_id];
  if (!rawKey) {
    throw new TenantSecretCryptoError(
      `Missing decryption key for encryption_key_id "${envelope.encryption_key_id}"`,
    );
  }

  const key = decodeAes256Key(rawKey);
  const iv = Buffer.from(envelope.iv_b64, 'base64');
  const authTag = Buffer.from(envelope.auth_tag_b64, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext_b64, 'base64');

  if (iv.length !== GCM_IV_BYTES) {
    throw new TenantSecretCryptoError('Invalid GCM IV length');
  }
  if (authTag.length !== GCM_TAG_BYTES) {
    throw new TenantSecretCryptoError('Invalid GCM auth tag length');
  }

  try {
    const decipher = createDecipheriv(GCM_ALGORITHM, key, iv, {
      authTagLength: GCM_TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(expectedAad, 'utf8'));
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch (err) {
    throw new TenantSecretCryptoError(
      `Failed to authenticate/decrypt tenant secret: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }
}

/**
 * Re-encrypts an existing envelope under the keyring's active key ID without exposing
 * secrets outside the rotation helper.
 */
export function rotateTenantSecret(
  envelope: EncryptedSecretEnvelope,
  options: DecryptTenantSecretOptions & { targetKeyId?: string },
): EncryptedSecretEnvelope {
  const plaintext = decryptTenantSecret(envelope, options);
  return encryptTenantSecret(plaintext, {
    shopId: options.shopId,
    entityId: options.entityId,
    keyring: options.keyring,
    keyId: options.targetKeyId ?? options.keyring.activeKeyId,
  });
}
