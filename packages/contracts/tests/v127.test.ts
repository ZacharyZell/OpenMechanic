import { describe, expect, it } from 'vitest';
import {
  AcceptInviteBodySchema,
  BayPinSchema,
  ChangePasswordBodySchema,
  computeEffectivePermissions,
  CreateTeamMemberBodySchema,
  PermissionCodeSchema,
  PermissionCodeValues,
  PermissionOverridesSchema,
  PinLoginBodySchema,
  RoleCodeValues,
  ROLE_DEFAULT_PERMISSIONS,
  SetPinBodySchema,
} from '../src/index.js';

describe('V1.27 Team, Staff Login & Granular Permissions contracts', () => {
  it('preserves canonical RoleCode enum count without altering enums.ts', () => {
    expect(RoleCodeValues).toEqual([
      'OWNER',
      'MANAGER',
      'SERVICE_ADVISOR',
      'PARTS_MANAGER',
      'TECH',
      'BOOKKEEPER',
    ]);
    expect(PermissionCodeValues).toHaveLength(16);
    for (const code of PermissionCodeValues) {
      expect(PermissionCodeSchema.parse(code)).toBe(code);
    }
  });

  it('computes effective permissions accurately and protects OWNER from override lockout', () => {
    expect(computeEffectivePermissions('OWNER', { 'ro.discounts_apply': false })).toEqual([
      ...PermissionCodeValues,
    ]);
    expect(ROLE_DEFAULT_PERMISSIONS.TECH).toEqual([]);

    const advisorDefault = computeEffectivePermissions('SERVICE_ADVISOR', {});
    expect(advisorDefault).toContain('ro.discounts_apply');
    expect(advisorDefault).not.toContain('accounting.closeout_tax');

    const advisorRestricted = computeEffectivePermissions('SERVICE_ADVISOR', {
      'ro.discounts_apply': false,
      'accounting.closeout_tax': true,
    });
    expect(advisorRestricted).not.toContain('ro.discounts_apply');
    expect(advisorRestricted).toContain('accounting.closeout_tax');
  });

  it('rejects prototype pollution keys on PermissionOverridesSchema', () => {
    const protoPayload = JSON.parse('{"__proto__":true,"ro.discounts_apply":false}');
    expect(() => PermissionOverridesSchema.parse(protoPayload)).toThrow();
    expect(() =>
      PermissionOverridesSchema.parse({ constructor: true } as unknown as Record<string, boolean>),
    ).toThrow();
    expect(() => PermissionOverridesSchema.parse({ 'unknown.perm': true })).toThrow();
    expect(PermissionOverridesSchema.parse({ 'ro.discounts_apply': false })).toEqual({
      'ro.discounts_apply': false,
    });
  });

  it('validates 4-6 digit Bay PINs, password rotation, and invite payloads cleanly', () => {
    expect(BayPinSchema.parse('2468')).toBe('2468');
    expect(BayPinSchema.parse('123456')).toBe('123456');
    expect(() => BayPinSchema.parse('123')).toThrow();
    expect(() => BayPinSchema.parse('12ab')).toThrow();

    const createParsed = CreateTeamMemberBodySchema.parse({
      email: 'newtech@shopa.local',
      full_name: 'Sam Rivera',
      role_code: 'TECH',
      mode: 'INVITE',
      initial_pin: '2468',
    });
    expect(createParsed.mode).toBe('INVITE');

    expect(() => ChangePasswordBodySchema.parse({ new_password: 'Password123!' })).toThrow();
    expect(
      ChangePasswordBodySchema.parse({
        current_password: 'OldPassword1!',
        new_password: 'NewPassword2!',
      }).current_password,
    ).toBe('OldPassword1!');

    expect(SetPinBodySchema.parse({ pin: null }).pin).toBeNull();
    expect(
      PinLoginBodySchema.parse({ email: 'tech@shopa.local', pin: '2468' }).email,
    ).toBe('tech@shopa.local');
    expect(AcceptInviteBodySchema.parse({ password: 'ValidPass123!', pin: '1357' }).pin).toBe(
      '1357',
    );
  });
});
