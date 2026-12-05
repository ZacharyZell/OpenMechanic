import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import type { AuthMethod, PermissionCode, RoleCode } from '@openmechanic/contracts';
import type { ApiConfig } from './config.js';

export const SESSION_COOKIE_NAME = 'om_session';
const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

export interface AuthSession {
  userId: string;
  organizationId: string;
  shopId: string;
  roleCode: RoleCode;
  email: string;
  fullName: string;
  tokenVersion?: number;
  authMethod?: AuthMethod;
  mustChangePassword?: boolean;
  effectivePermissions?: PermissionCode[];
  permissionOverrides?: Record<string, boolean>;
  exp: number;
}

const resolvedRequestSessions = new WeakMap<FastifyRequest, AuthSession>();

export function setResolvedRequestSession(
  request: FastifyRequest,
  session: AuthSession,
): void {
  resolvedRequestSessions.set(request, session);
}

export function getResolvedRequestSession(
  request: FastifyRequest,
): AuthSession | undefined {
  return resolvedRequestSessions.get(request);
}

const TEMP_PASSWORD_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const TEMP_PASSWORD_LOWER = 'abcdefghjkmnpqrstuvwxyz';
const TEMP_PASSWORD_DIGITS = '23456789';
const TEMP_PASSWORD_ALL = `${TEMP_PASSWORD_UPPER}${TEMP_PASSWORD_LOWER}${TEMP_PASSWORD_DIGITS}!@#$`;

export function generateReadableTempPassword(length = 14): string {
  const bytes = randomBytes(Math.max(12, length));
  const chars: string[] = [
    TEMP_PASSWORD_UPPER[bytes[0]! % TEMP_PASSWORD_UPPER.length]!,
    TEMP_PASSWORD_LOWER[bytes[1]! % TEMP_PASSWORD_LOWER.length]!,
    TEMP_PASSWORD_DIGITS[bytes[2]! % TEMP_PASSWORD_DIGITS.length]!,
    '!@#$'[bytes[3]! % 4]!,
  ];
  for (let i = 4; i < bytes.length; i += 1) {
    chars.push(TEMP_PASSWORD_ALL[bytes[i]! % TEMP_PASSWORD_ALL.length]!);
  }
  // Fisher-Yates shuffle using additional CSPRNG bytes
  const shuffleBytes = randomBytes(chars.length);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = shuffleBytes[i]! % (i + 1);
    const tmp = chars[i]!;
    chars[i] = chars[j]!;
    chars[j] = tmp;
  }
  return chars.join('');
}

export function hashInviteToken(rawToken: string): Buffer {
  return createHash('sha256').update(rawToken, 'utf8').digest();
}

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function hashPasswordScrypt(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `$scrypt$${salt}$${derived}`;
}

export function verifyPassword(
  password: string,
  storedHash: string,
  config: ApiConfig,
): boolean {
  if (!password) return false;

  if (storedHash.startsWith('$scrypt$')) {
    const [, , salt, expectedHex] = storedHash.split('$');
    if (!salt || !expectedHex) return false;
    const derived = scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  }

  // Seeded demo accounts in packages/db/src/seed.ts use deterministic placeholder argon2id markers
  if (
    config.allowDemoPasswordAuth &&
    storedHash.startsWith('$argon2id$v=19$m=65536,t=3,p=4$dummyhash')
  ) {
    return password === config.demoPassword;
  }

  return false;
}

export function signSessionToken(
  payload: Omit<AuthSession, 'exp'>,
  secret: string,
): string {
  const session: AuthSession = {
    userId: payload.userId,
    organizationId: payload.organizationId,
    shopId: payload.shopId,
    roleCode: payload.roleCode,
    email: payload.email,
    fullName: payload.fullName,
    tokenVersion: payload.tokenVersion ?? 1,
    authMethod: payload.authMethod ?? 'PASSWORD',
    mustChangePassword: payload.mustChangePassword ?? false,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
  };
  const encoded = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(
  token: string | undefined,
  secret: string,
): AuthSession | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac('sha256', secret).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as AuthSession;
    if (!parsed.userId || !parsed.shopId || !parsed.exp) return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function firstHeaderValue(raw: string | string[] | undefined): string | undefined {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== 'string') return undefined;
  const part = first.split(',')[0]?.trim().toLowerCase();
  return part || undefined;
}

export function isRequestHttps(
  request: FastifyRequest | undefined,
  config: ApiConfig,
): boolean {
  if (!request) {
    return config.appOrigin.startsWith('https://');
  }

  const xfProto = firstHeaderValue(request.headers['x-forwarded-proto']);
  if (xfProto === 'https') return true;
  if (xfProto === 'http') return false;

  const rawCfVisitor = request.headers['cf-visitor'];
  const cfVisitorStr = Array.isArray(rawCfVisitor) ? rawCfVisitor[0] : rawCfVisitor;
  if (typeof cfVisitorStr === 'string' && cfVisitorStr.trim()) {
    try {
      const parsed = JSON.parse(cfVisitorStr) as { scheme?: unknown };
      if (typeof parsed.scheme === 'string') {
        const scheme = parsed.scheme.trim().toLowerCase();
        if (scheme === 'https') return true;
        if (scheme === 'http') return false;
      }
    } catch {
      // Ignore malformed cf-visitor JSON and continue checking protocol/origin
    }
  }

  if (request.protocol?.toLowerCase() === 'https') {
    return true;
  }

  const origin = firstHeaderValue(request.headers.origin);
  if (origin?.startsWith('https://')) return true;
  if (origin?.startsWith('http://')) return false;

  const referer = firstHeaderValue(request.headers.referer);
  if (referer?.startsWith('https://')) return true;
  if (referer?.startsWith('http://')) return false;

  return false;
}

export function setSessionCookie(
  reply: FastifyReply,
  session: Omit<AuthSession, 'exp'>,
  config: ApiConfig,
  request?: FastifyRequest,
): string {
  const token = signSessionToken(session, config.sessionSecret);
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isRequestHttps(request, config),
    path: '/',
    maxAge: SESSION_TTL_SEC,
  });
  return token;
}

export function clearSessionCookie(
  reply: FastifyReply,
  config?: ApiConfig,
  request?: FastifyRequest,
): void {
  const secure = config ? isRequestHttps(request, config) : false;
  reply.clearCookie(SESSION_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure,
  });
}

export function extractSession(
  request: FastifyRequest,
  config: ApiConfig,
): AuthSession | null {
  const cookieToken = request.cookies?.[SESSION_COOKIE_NAME];
  if (cookieToken) {
    const session = verifySessionToken(cookieToken, config.sessionSecret);
    if (session) return session;
  }

  const authHeader = request.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    return verifySessionToken(bearer, config.sessionSecret);
  }

  return null;
}

export function requireAuth(
  request: FastifyRequest,
  config: ApiConfig,
): AuthSession {
  const hydrated = getResolvedRequestSession(request);
  if (hydrated) return hydrated;
  const session = extractSession(request, config);
  if (!session) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Authentication required');
  }
  return session;
}

export function requireRoles(
  session: AuthSession,
  allowed: readonly RoleCode[],
): void {
  if (!allowed.includes(session.roleCode)) {
    throw new ApiError(
      403,
      'FORBIDDEN',
      `Role ${session.roleCode} is not permitted for this action`,
    );
  }
}

export async function appendAuditLog(
  client: PoolClient,
  input: {
    shopId: string;
    actorUserId: string | null;
    actorRole: string | null;
    entityType: string;
    entityId: string;
    action: string;
    before?: unknown;
    after?: unknown;
    ipAddress?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (
       shop_id, actor_user_id, actor_role, entity_type, entity_id,
       action, before_jsonb, after_jsonb, ip_address
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)`,
    [
      input.shopId,
      input.actorUserId,
      input.actorRole,
      input.entityType,
      input.entityId,
      input.action,
      input.before !== undefined ? JSON.stringify(input.before) : null,
      input.after !== undefined ? JSON.stringify(input.after) : null,
      input.ipAddress ?? null,
    ],
  );
}
