import { ParseUUIDPipe } from '@nestjs/common';

/**
 * PRD §10 uses UUID v4 throughout.
 *
 * A shared instance so every route validates identically, and so a malformed
 * id is a clean 400 at the boundary rather than Postgres raising
 * "invalid input syntax for type uuid" and surfacing as a 500.
 *
 * `version: '4'` specifically: a v1 UUID encodes its creation timestamp and
 * the generating host's MAC address.
 */
export const UuidParam = new ParseUUIDPipe({ version: '4' });
