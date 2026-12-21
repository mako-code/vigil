/**
 * A password's stored hash exactly as Core made it while hashing still ran on its own thread (`scryptSync`, N=2^15,
 * r=8, p=1, a 16-byte salt, 32 bytes out, `scrypt$<salt>$<hash>` in base64). Two uses: a unit test that makes an
 * account in one synchronous step (`createUser({ password_hash: storedHash(…) })`), and the proof that a hash made
 * before the move still verifies (password-hashing.test.ts).
 */
import { randomBytes, scryptSync } from 'node:crypto';

export function storedHash(pw: string, salt: Buffer = randomBytes(16)): string {
  const hash = scryptSync(pw, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
