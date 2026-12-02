# Plan — two-factor sign-in for staff (ТЗ §47)

Design: `docs/superpowers/specs/2026-12-02-staff-two-factor-design.md`.
TDD throughout: the test that names the requirement first, then the code.

## 1. TOTP itself

- [ ] `src/lib/auth/totp.test.ts` — RFC 6238 test vectors (SHA-1, 6 digits,
      30 s), the ±1 step window, a wrong-length code, a code from the wrong
      secret.
- [ ] `src/lib/auth/totp.ts` — `generateSecret()` (base32), `codeAt(secret,
      step)`, `verify(secret, code, now, lastStep)` returning the accepted
      step so the caller can refuse a replay, `otpauthUrl(secret, label)`.

## 2. The factor as state

- [ ] Prisma: `UserTwoFactor`, `TwoFactorRecoveryCode`; migration.
- [ ] `src/lib/auth/two-factor.test.ts` — enrol → confirm → verify → disable;
      the sealed secret is not readable from the row; a recovery code works
      once; an unconfirmed factor guards nothing.
- [ ] `src/lib/auth/two-factor.ts` — `beginEnrolment`, `confirmEnrolment`,
      `verifySecondFactor`, `disable`, `issueRecoveryCodes`. Secret sealed with
      `crypto-box`; every state change writes an `AuditLog` entry (§47 "все
      действия сотрудников пишутся в журнал аудита").

## 3. Who must have it

- [ ] `src/lib/staff/two-factor-required.test.ts` — an `Employee` of any role
      (built-in or custom) must; a driver must not; a confirmed factor
      satisfies it.
- [ ] `requiresTwoFactor(userId)` in `src/lib/staff/staff-service.ts`, and the
      staff guard uses it (the existing access helpers: `work-order-access`,
      `stock-access`, `ticket-access`, `chat-access` go through one place).

## 4. Sign-in

- [ ] `src/lib/auth/login-two-factor.test.ts` — password alone refused with
      `2fa_required` when a confirmed factor exists; accepted with a code;
      a stale/replayed code refused; a recovery code accepted once.
- [ ] `Credentials.authorize()` in `src/lib/auth.ts` takes an optional `code`.
- [ ] `src/components/login-form.tsx` — the second step (six digits), its own
      error line, and the hint about recovery codes.

## 5. The screen

- [ ] `/{locale}/me/settings/two-factor` — QR (the existing `qrcode`
      dependency), the secret in text, confirm, recovery codes once, turn off.
- [ ] A staff member who must enrol is sent here with the reason shown.
- [ ] Strings into all six complete dictionaries + uk and lt (§25).

## 6. Green on a live build

- [ ] `tests/e2e/two-factor.spec.ts` — enrol with a code computed in the test,
      sign out, sign in through the second step, then the recovery-code path.
- [ ] Whole unit suite + e2e against the throwaway database and the live
      build; `npm run build`; `pm2 restart poolwatt-web`.
- [ ] Tracker: O-2 done, with the evidence.
