import type { Response } from 'express';

import { AppConfigService } from '../../config/app-config.service';

/**
 * The refresh cookie's shape, defined once.
 *
 * `httpOnly` is the whole point: JavaScript cannot read this value, so an XSS
 * bug cannot steal the long-lived credential the way it could steal a token
 * kept in localStorage.
 */
export const REFRESH_COOKIE_NAME = 'refresh_token';

/** Scoped to the auth routes, so it is not attached to every API call. */
const REFRESH_COOKIE_PATH = '/api/v1/auth';

const baseOptions = (config: AppConfigService) => ({
  ...config.getCookieOptions(),
  httpOnly: true,
  path: REFRESH_COOKIE_PATH,
});

export const setRefreshCookie = (
  res: Response,
  token: string,
  config: AppConfigService,
): void => {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    ...baseOptions(config),
    maxAge: config.getRefreshTtlDays() * 24 * 60 * 60 * 1000,
  });
};

/**
 * The attributes have to match the ones it was set with, or the browser keeps
 * the original cookie and "log out" silently does nothing.
 */
export const clearRefreshCookie = (
  res: Response,
  config: AppConfigService,
): void => {
  res.clearCookie(REFRESH_COOKIE_NAME, baseOptions(config));
};
