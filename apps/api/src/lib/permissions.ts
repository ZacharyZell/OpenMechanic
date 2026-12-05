import {
  computeEffectivePermissions,
  PermissionCodeSchema,
  PermissionOverridesSchema,
  type PermissionCode,
  type PermissionOverrides,
  type RoleCode,
} from '@openmechanic/contracts';
import { ApiError, type AuthSession } from '../auth.js';

export { computeEffectivePermissions };

export function parsePermissionOverrides(raw: unknown): PermissionOverrides {
  const parsed = PermissionOverridesSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : {};
}

export function resolveSessionPermissions(session: AuthSession): PermissionCode[] {
  if (session.roleCode === 'OWNER') {
    return computeEffectivePermissions('OWNER');
  }
  if (Array.isArray(session.effectivePermissions)) {
    return session.effectivePermissions;
  }
  return computeEffectivePermissions(session.roleCode, session.permissionOverrides);
}

export function hasPermission(session: AuthSession, perm: PermissionCode): boolean {
  if (session.roleCode === 'OWNER') {
    return true;
  }
  const perms = resolveSessionPermissions(session);
  return perms.includes(perm);
}

export function requirePermission(session: AuthSession, perm: PermissionCode): void {
  if (!hasPermission(session, perm)) {
    throw new ApiError(
      403,
      'MISSING_PERMISSION',
      `Missing required permission: ${perm}`,
      { required_permission: perm },
    );
  }
}

export function requireAnyPermission(
  session: AuthSession,
  perms: readonly PermissionCode[],
): void {
  if (session.roleCode === 'OWNER') {
    return;
  }
  const held = resolveSessionPermissions(session);
  for (const p of perms) {
    if (held.includes(p)) {
      return;
    }
  }
  throw new ApiError(
    403,
    'MISSING_PERMISSION',
    `Missing one of required permissions: ${perms.join(', ')}`,
    { required_permissions: [...perms] },
  );
}

export function assertCanGrantOverrides(
  actorSession: AuthSession,
  requestedOverrides: PermissionOverrides,
): void {
  if (actorSession.roleCode === 'OWNER') {
    return;
  }
  const actorPerms = resolveSessionPermissions(actorSession);
  for (const key of Object.keys(requestedOverrides)) {
    const parsedKey = PermissionCodeSchema.safeParse(key);
    if (!parsedKey.success) continue;
    if (requestedOverrides[parsedKey.data] === true && !actorPerms.includes(parsedKey.data)) {
      throw new ApiError(
        403,
        'MISSING_PERMISSION',
        `Cannot grant permission ${parsedKey.data} that you do not hold`,
        { required_permission: parsedKey.data },
      );
    }
  }
}
