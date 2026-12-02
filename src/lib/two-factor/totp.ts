// TOTP, RFC 6238 — the second factor ТЗ §47 asks of a staff member.
//
// Computed here rather than bought: six digits over a shared secret is thirty
// lines of HMAC, it costs nothing per sign-in, and it works on a phone with no
// network. SMS would need a provider and a bill; an email code would land in
// the same mailbox as the password reset, which makes it the first factor
// twice. See the design note next to this file's plan.

import { createHmac, randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Seconds one code lives for. 30 is what every authenticator app assumes. */
export const STEP_SECONDS = 30;
export const DIGITS = 6;
/** How far the phone's clock may drift from ours, in steps, either way. */
export const DRIFT_STEPS = 1;

export class InvalidBase32Error extends Error {}

/** The step number a moment falls into — the counter the code is built on. */
export function stepFor(nowMs: number): number {
  return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

export function generateSecret(bytes = 20): string {
  return encodeBase32(randomBytes(bytes));
}

function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/**
 * Base32 → bytes. Spaces and lower case are allowed on the way in: a person
 * typing a secret by hand from a screen groups it and misses the shift key,
 * and refusing that would only teach them to paste it into a text editor
 * first.
 */
export function decodeBase32(secret: string): Buffer {
  const clean = secret.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) throw new InvalidBase32Error(`not base32: ${char}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", decodeBase32(secret)).update(counter).digest();
  // RFC 4226 dynamic truncation: the low nibble of the last byte picks the
  // four bytes to read, so a code is not a fixed slice of the digest.
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * The step whose code this is, or null.
 *
 * `lastStep` is the step already spent by this secret: a code is good for its
 * thirty seconds, and inside them it must not work a second time. Returning
 * the step instead of a boolean is what lets the caller store it.
 */
export function verifyTotp(
  secret: string,
  code: string,
  { now = Date.now(), lastStep }: { now?: number; lastStep?: number | null } = {},
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = stepFor(now);
  for (let step = current - DRIFT_STEPS; step <= current + DRIFT_STEPS; step++) {
    if (step < 0) continue;
    if (lastStep != null && step <= lastStep) continue;
    let candidate: string;
    try {
      candidate = codeAt(secret, step);
    } catch {
      return null;
    }
    if (candidate === code) return step;
  }
  return null;
}

/** The otpauth:// URL an authenticator app reads out of a QR code. */
export function otpauthUrl({
  secret,
  account,
  issuer = "Poolwatt",
}: {
  secret: string;
  account: string;
  issuer?: string;
}): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
