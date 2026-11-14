/** The access-token payload, as it arrives on `request.user`. */
export interface AuthUser {
  sub: string;
  firstName: string;
  lastName: string;
  /** PRD §4: unverified users may sign in but not manage forms. */
  emailVerified: boolean;
}

/**
 * The refresh-token payload.
 *
 * Deliberately minimal: this token lives only in an HttpOnly cookie and is
 * exchanged for an access token, so it carries an identity and nothing a
 * caller could act on.
 */
export interface RefreshTokenPayload {
  sub: string;
}
