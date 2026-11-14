import { createHash, randomBytes } from 'node:crypto';

/**
 * Random, URL-safe tokens for email links, and their storage hashes.
 *
 * SHA-256 rather than Argon2 — deliberately, and the opposite choice from
 * PasswordHelper. A password is low-entropy and must be expensive to guess; a
 * token here is 256 bits of randomness, so there is nothing to brute-force,
 * and verification is an indexed lookup that has to be fast.
 */
export class TokenHelper {
  /** The token to email, paired with the hash to store. */
  static generate(): { token: string; hash: string } {
    // base64url so the token survives a query string untouched.
    const token = randomBytes(32).toString('base64url');

    return { token, hash: TokenHelper.hashToken(token) };
  }

  /** 64 hex characters — the width of AuthToken.tokenHash. */
  static hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
