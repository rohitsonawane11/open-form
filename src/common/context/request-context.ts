import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContext {
  requestId: string;
  userId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `callback` with a context every downstream call can read without threading it through. */
export const runWithRequestContext = <T>(
  context: RequestContext,
  callback: () => T,
): T => storage.run(context, callback);

/**
 * The current request's id, or undefined outside a request — a scheduled job
 * or a startup task has no request to correlate to.
 */
export const getRequestId = (): string | undefined =>
  storage.getStore()?.requestId;

/** Set once authentication resolves, so log lines after it name the actor. */
export const setContextUserId = (userId: string): void => {
  const store = storage.getStore();
  if (store) store.userId = userId;
};

export const getContextUserId = (): string | undefined =>
  storage.getStore()?.userId;
