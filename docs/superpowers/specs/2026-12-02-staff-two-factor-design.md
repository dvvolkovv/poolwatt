# Two-factor sign-in for staff — ТЗ §47

Status: design, 2026-12-02. Related: ТЗ §47 "Приглашение сотрудника по email
или телефону; вход с двухфакторной аутентификацией", US-47.

## What is missing

§47 asks for two things about a staff member: a role with a scope (done —
`StaffRole`, `Employee`, `can()`), and **a second factor at sign-in**. The
second one does not exist anywhere in the codebase: `grep -i totp` finds
nothing. A network's engineer, accountant or support agent signs in with a
username and a password, and that password alone opens work orders, the
warehouse and the network's documents.

WebAuthn is already in the project (`src/lib/webauthn/`), but only as a
payment signature inside the phone app (§25 "подтверждение платежей по SCA").
It is not a sign-in factor and it is bound to one device.

## Decision

**TOTP (RFC 6238), computed by us.** Six digits, 30-second step, SHA-1 —
what every authenticator app (Google Authenticator, Aegis, 1Password, Bitwarden)
speaks. No provider, no SMS bill, works with no network on the phone.

Rejected:

- **SMS codes** — a provider and a per-message cost, and the owner has no
  contract. Also the weakest factor of the three (SIM swap).
- **Email codes** — the password reset already goes by email; a second factor
  that lands in the same mailbox as the first is not a second factor.
- **Passkey only** — strongest, but bound to the device it was created on.
  A network owner who changes phones must not lose their cabinet. Offered as
  an *additional* factor later; TOTP first because it is portable.

**Recovery codes.** Ten single-use codes, shown once at enrolment, stored as
hashes (the same `hashPassword` the account password uses). Without them a lost
phone locks a network out of its own work orders, and the only way back is a
database edit by hand — which is how 2FA gets switched off for good in real
deployments.

## Who must have it

A person with an `Employee` row — a staff member of any charging network, in
any role, built-in or custom. That is exactly §47's subject.

Everybody else may turn it on and is not forced to: a driver with a wallet is
not staff, and locking drivers out of their own balance over a requirement the
TZ does not make for them would be our invention, not the TZ's.

The platform operator (`User.role = ADMIN`) is **offered** it, not forced.
Forcing it would mean that a botched enrolment locks the only account that can
moderate listings out of production. The owner can ask for it later; it is one
line (`requiresTwoFactor`).

## Model

```prisma
model UserTwoFactor {
  userId       String   @id
  user         User     @relation(...)
  // Sealed with crypto-box, like an equipment signing secret: the server has
  // to hold the shared secret itself to recompute a code.
  secretSealed String
  confirmedAt  DateTime?
  // The step of the last accepted code: a code is good for 30 seconds, and
  // within those seconds it must not work twice (replay over a stolen form).
  lastStep     BigInt?
  createdAt    DateTime @default(now())
  recoveryCodes TwoFactorRecoveryCode[]
}

model TwoFactorRecoveryCode {
  id        String   @id @default(cuid())
  userId    String
  codeHash  String
  usedAt    DateTime?
}
```

Enrolment is two steps, which is why `confirmedAt` is nullable: the secret is
created when the QR is shown, and only a correct code from the app confirms
that the app actually has it. An unconfirmed row is not a factor and does not
guard anything.

## Sign-in flow

1. The login form posts username + password, as today.
2. `Credentials.authorize()` verifies the password first. If the account has a
   **confirmed** second factor and the form carried no `code`, it refuses with
   a reason the form understands (`2fa_required`) instead of a flat null.
3. The form then shows one field — six digits — and resubmits all three.
   `authorize()` accepts a valid TOTP (±1 step of clock drift) or an unused
   recovery code, and records the step so the same code cannot be replayed.
4. A staff member **without** a confirmed factor signs in normally but cannot
   reach any staff page: the staff guard sends them to the enrolment screen.
   This is deliberate — a network owner invites an engineer by email, and the
   engineer must be able to get in once to set the factor up.

Taler ID sign-in is untouched: the second factor there belongs to Taler ID.
A staff member who signs in through Taler ID still meets the staff guard, and
the guard asks for enrolment of a TOTP factor for staff pages.

## Screens

- `/{locale}/me/settings/two-factor` — state, the QR code and the secret in
  text (for a device that cannot scan), the confirm field, the recovery codes
  (once), and turning it off (password + a current code).
- The login form gains its second step.
- A staff member who must enrol sees the reason on that page in their own
  language, not a bare redirect.

## Tests

- `totp.test.ts` — RFC 6238 vectors, the ±1 step window, a refused replay,
  a refused code of the wrong length.
- `two-factor-service.test.ts` — enrol → confirm → verify → disable; the
  secret is never stored in the clear; a recovery code works exactly once;
  an unconfirmed factor guards nothing.
- `staff-two-factor.test.ts` — an employee without a factor is required to
  enrol; a driver is not; `requiresTwoFactor` for a custom role too.
- `login-two-factor.test.ts` — `authorize()` refuses without a code, accepts
  with one, refuses a stale code.
- e2e `two-factor.spec.ts` — enrol in settings with a code computed by the
  test, sign out, sign in with the second step, and the recovery code path.
