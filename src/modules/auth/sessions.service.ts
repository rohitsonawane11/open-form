import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';

import { Session } from './entities/session.entity';
import { TokenHelper } from '../../common';
import { AppConfigService } from '../../config/app-config.service';
import { User } from '../users/entities/user.entity';

/**
 * The only place that knows how a refresh token becomes a database row.
 *
 * Everything else — login, refresh, logout — goes through these three methods,
 * so the hashing rule ("store the hash, never the token") is stated once.
 */
@Injectable()
export class SessionsService {
  constructor(
    @InjectRepository(Session)
    private readonly sessionRepository: Repository<Session>,
    private readonly config: AppConfigService,
  ) {}

  /** Opens a session and returns the RAW token, for the cookie. */
  async issue(user: User, userAgent?: string): Promise<string> {
    const { token, hash } = TokenHelper.generate();
    const expiresAt = new Date(
      Date.now() + this.config.getRefreshTtlDays() * 24 * 60 * 60 * 1000,
    );

    await this.sessionRepository.save(
      this.sessionRepository.create({
        userId: user.id,
        refreshTokenHash: hash,
        expiresAt,
        revokedAt: null,
        // Truncated rather than rejected: a header this long is junk, but it
        // is not the user's fault and must not fail their login.
        userAgent: userAgent?.slice(0, 255) ?? null,
      }),
    );

    return token;
  }

  /**
   * Null for every failure — unknown, revoked, expired. The caller cannot tell
   * them apart, which means neither can someone guessing.
   */
  async findActive(rawToken: string): Promise<Session | null> {
    const session = await this.sessionRepository
      .createQueryBuilder('session')
      // refreshTokenHash is `select: false`, so it has to be asked for.
      .addSelect('session.refreshTokenHash')
      .where('session.refresh_token_hash = :hash', {
        hash: TokenHelper.hashToken(rawToken),
      })
      .getOne();

    return session !== null && session.isActive ? session : null;
  }

  /**
   * PRD §4: changing or resetting a password ends every session.
   *
   * Takes a `manager` so it joins the caller's transaction — the new password
   * and the dead sessions must land together, or a rollback would leave the
   * account logged out with its old password still working.
   *
   * Note this also ends the caller's OWN session: with no session id in the
   * access token there is no way to tell which row is theirs, and logging
   * everyone out is the safe direction to err in.
   */
  async revokeAllForUser(
    userId: string,
    manager?: EntityManager,
  ): Promise<void> {
    const repo = manager
      ? manager.getRepository(Session)
      : this.sessionRepository;

    await repo.update(
      { userId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  /** Silent when nothing matches: logging out twice is not an error. */
  async revoke(rawToken: string): Promise<void> {
    await this.sessionRepository.update(
      {
        refreshTokenHash: TokenHelper.hashToken(rawToken),
        revokedAt: IsNull(),
      },
      { revokedAt: new Date() },
    );
  }
}
