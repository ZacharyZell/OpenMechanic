import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import type { RoleCode } from '@openmechanic/contracts';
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
  exp: number;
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
    ...payload,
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

export function setSessionCookie(
  reply: FastifyReply,
  session: Omit<AuthSession, 'exp'>,
  config: ApiConfig,
): string {
  const token = signSessionToken(session, config.sessionSecret);
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.appOrigin.startsWith('https://'),
    path: '/',
    maxAge: SESSION_TTL_SEC,
  });
  return token;
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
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
