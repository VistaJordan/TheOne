// 0167 · password sign-in for a person without a Byblos Vista account
// (Elise, 2026-11-30). Pure pieces plus source pins; no database.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PASSWORD_MIN_LENGTH, passwordProblem } from '@theone/shared';
import { DUMMY_HASH, hashPassword, verifyPassword } from '../apps/api/src/lib/passwordHash';

const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('0167 — password rules', () => {
  it('asks for length and a mix', () => {
    expect(passwordProblem('short1!')).toMatch(String(PASSWORD_MIN_LENGTH));
    expect(passwordProblem('onlyletterslong')).toMatch(/number or symbol/);
    expect(passwordProblem(' padded12345')).toMatch(/space/);
    expect(passwordProblem('Longenough2026%%')).toBeNull();
  });
});

describe('0167 — hashing', () => {
  it('stores a salted scrypt hash, never the password', async () => {
    const a = await hashPassword('Longenough2026%%');
    const b = await hashPassword('Longenough2026%%');
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(a).not.toContain('Longenough');
    expect(a).not.toBe(b);
    expect(await verifyPassword('Longenough2026%%', a)).toBe(true);
    expect(await verifyPassword('longenough2026%%', a)).toBe(false);
  });

  it('an unreadable or missing hash never matches', async () => {
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await verifyPassword('x', 'plain-text')).toBe(false);
    expect(await verifyPassword('', DUMMY_HASH)).toBe(false);
  });
});

describe('0167 — wiring', () => {
  it('the password form is public, the change and the admin set are not', () => {
    const guard = src('apps/api/src/plugins/authGuard.ts');
    expect(guard).toContain("'/api/auth/password-login'");
    expect(guard).not.toContain("'/api/auth/password'");
  });

  it('only a super admin signed in as themselves sets a password', () => {
    const admin = src('apps/api/src/routes/admin.ts');
    expect(admin).toMatch(/\/admin\/users\/:id\/password[\s\S]{0,200}assertRealSuperAdmin\(req\.auth\)/);
    const svc = src('apps/api/src/services/passwordAccounts.ts');
    expect(svc).toMatch(/!auth\.user\.isSuperAdmin \|\| auth\.isImpersonating/);
  });

  it('never on a test account (a super admin may have one); the password is never logged', () => {
    const svc = src('apps/api/src/services/passwordAccounts.ts');
    expect(svc).not.toMatch(/is_super_admin/);
    expect(svc).toMatch(/isTestAccountEmail\(target\.email\)\) throw/);
    expect(svc).toMatch(/isTestAccountEmail\(one\.email\)\) return refuse/);
    expect(svc).not.toMatch(/JSON\.stringify\(\{[^}]*password[,:}]/);
  });

  it('migration adds only the hash columns', () => {
    const sql = src('packages/db/migrations/0167_password_sign_in.sql');
    expect(sql).toMatch(/password_hash\s+text/);
    expect(sql).not.toMatch(/INSERT/i);
  });
});

describe('0167 — the sign-in form, after Elise tried it', () => {
  it('offers Show password and stays after a refused try', () => {
    const page = src('apps/web/src/pages/SignInPage.tsx');
    expect(page).toContain('Show password');
    expect(page).toMatch(/type=\{showPassword \? 'text' : 'password'\}/);
    expect(page).toMatch(/setBusy\(null\);[\s\S]{0,300}void refresh\(\);/);
    expect(src('apps/web/src/components/PasswordDialogs.tsx')).toContain('Show passwords');
  });
});
