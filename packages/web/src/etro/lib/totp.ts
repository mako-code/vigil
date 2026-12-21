/**
 * Time-based one-time codes (RFC 6238), as an authenticator app makes them: HMAC-SHA-1 over the 30-second window's
 * count, cut to six digits. Runs in the browser on SubtleCrypto. Part of totp-setup.
 */

/** The bytes of a base32 secret, as an authenticator app reads one. Spaces and padding are ignored. */
export function base32(secret: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/[\s=]+/g, "").toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v >= 0) bits += v.toString(2).padStart(5, "0");
  }
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

/** The code for `secret` in the window that holds `at`, as an authenticator app shows it. */
export async function totp(secret: string, at: number = Date.now(), { step = 30_000, digits = 6 }: { step?: number; digits?: number } = {}): Promise<string> {
  const counter = Math.floor(at / step);
  const msg = new ArrayBuffer(8);
  const view = new DataView(msg);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const key = await crypto.subtle.importKey("raw", base32(secret) as BufferSource, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = h[h.length - 1]! & 0xf;
  const n = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 10 ** digits).padStart(digits, "0");
}

/** Whether `code` is the code for the window that holds `at` or one either side, as servers allow for clock drift. */
export async function totpMatches(secret: string, code: string, at: number = Date.now(), step = 30_000): Promise<boolean> {
  const near = await Promise.all([at - step, at, at + step].map((t) => totp(secret, t, { step })));
  return near.includes(code);
}

/** The link an authenticator app reads from the QR code. */
export function otpauthUri({ issuer, account, secret, period = 30 }: { issuer: string; account: string; secret: string; period?: number }): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&period=${period}`;
}
