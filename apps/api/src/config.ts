import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  parseEncryptionKeyringFromEnv,
  type SecretKeyring,
} from '@openmechanic/contracts';

export interface ApiConfig {
  port: number;
  host: string;
  nodeEnv: string;
  databaseUrl: string;
  portalDatabaseUrl: string;
  sessionSecret: string;
  appOrigin: string;
  corsOrigins: string[];
  mediaBackend: 'local' | 's3';
  mediaStorageDir: string;
  s3Endpoint: string | null;
  s3PublicEndpoint: string | null;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string | null;
  s3SecretAccessKey: string | null;
  valkeyUrl: string | null;
  keyring: SecretKeyring;
  allowDemoPasswordAuth: boolean;
  demoPassword: string;
  qboClientId: string | null;
  qboClientSecret: string | null;
  qboEnvironment: 'production' | 'sandbox';
  qboRedirectUri: string | null;
  geminiApiKey: string | null;
  geminiVisionModel: string;
}

const DEV_FALLBACK_SESSION_SECRET =
  'openmechanic_dev_session_secret_do_not_use_in_production_32b';
const DEV_FALLBACK_ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): ApiConfig {
  const nodeEnv = env['NODE_ENV'] ?? 'development';
  const isProd = nodeEnv === 'production';

  const databaseUrl =
    env['DATABASE_URL'] ??
    'postgresql://om_app:om_app_local_dev@127.0.0.1:5432/openmechanic';
  const portalDatabaseUrl =
    env['PORTAL_DATABASE_URL'] ??
    'postgresql://om_portal:om_portal_local_dev@127.0.0.1:5432/openmechanic';

  const sessionSecret = env['SESSION_SECRET']?.trim() || (isProd ? '' : DEV_FALLBACK_SESSION_SECRET);
  if (!sessionSecret || sessionSecret.length < 16) {
    throw new Error('SESSION_SECRET must be set (>= 16 chars) in production');
  }

  let keyring: SecretKeyring;
  if (env['ENCRYPTION_KEYRING_JSON']?.trim() || env['ENCRYPTION_MASTER_KEY']?.trim()) {
    keyring = parseEncryptionKeyringFromEnv(env);
  } else if (!isProd) {
    keyring = {
      activeKeyId: '1',
      keys: { '1': DEV_FALLBACK_ENCRYPTION_KEY },
    };
  } else {
    throw new Error('ENCRYPTION_MASTER_KEY or ENCRYPTION_KEYRING_JSON must be set in production');
  }

  const appOrigin = env['APP_ORIGIN'] ?? 'http://127.0.0.1:3100';
  const extraOrigins = (env['CORS_ORIGINS'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const corsOrigins = Array.from(
    new Set([
      appOrigin,
      'http://127.0.0.1:3100',
      'http://localhost:3100',
      'http://127.0.0.1:3000',
      'http://localhost:3000',
      ...extraOrigins,
    ]),
  );

  const s3Endpoint = env['S3_ENDPOINT']?.trim() || null;
  const requestedBackend = env['MEDIA_BACKEND']?.trim().toLowerCase();
  const mediaBackend: 'local' | 's3' =
    requestedBackend === 's3' || (requestedBackend !== 'local' && Boolean(s3Endpoint && env['S3_ACCESS_KEY_ID']))
      ? 's3'
      : 'local';

  const mediaStorageDir = resolve(
    env['MEDIA_STORAGE_DIR']?.trim() || `${tmpdir()}/openmechanic-media`,
  );

  const demoFlag = env['OPENMECHANIC_DEMO_ENABLED'] ?? env['ENABLE_DEMO_LOGIN'];

  return {
    port: Number.parseInt(env['PORT'] ?? '4100', 10),
    host: env['HOST'] ?? '0.0.0.0',
    nodeEnv,
    databaseUrl,
    portalDatabaseUrl,
    sessionSecret,
    appOrigin,
    corsOrigins,
    mediaBackend,
    mediaStorageDir,
    s3Endpoint,
    s3PublicEndpoint: env['S3_PUBLIC_ENDPOINT']?.trim() || s3Endpoint,
    s3Region: env['S3_REGION'] ?? 'garage',
    s3Bucket: env['S3_BUCKET'] ?? 'openmechanic-media',
    s3AccessKeyId: env['S3_ACCESS_KEY_ID']?.trim() || null,
    s3SecretAccessKey: env['S3_SECRET_ACCESS_KEY']?.trim() || null,
    valkeyUrl: env['VALKEY_URL']?.trim() || null,
    keyring,
    allowDemoPasswordAuth:
      demoFlag === 'true' || (demoFlag !== 'false' && !isProd),
    demoPassword: env['DEMO_PASSWORD'] ?? 'demo1234',
    qboClientId: env['QBO_CLIENT_ID']?.trim() || null,
    qboClientSecret: env['QBO_CLIENT_SECRET']?.trim() || null,
    qboEnvironment:
      env['QBO_ENVIRONMENT']?.trim().toLowerCase() === 'sandbox' ? 'sandbox' : 'production',
    qboRedirectUri: env['QBO_REDIRECT_URI']?.trim() || null,
    geminiApiKey: env['GEMINI_API_KEY']?.trim() || null,
    geminiVisionModel: env['GEMINI_VISION_MODEL']?.trim() || 'gemini-2.5-flash',
  };
}
