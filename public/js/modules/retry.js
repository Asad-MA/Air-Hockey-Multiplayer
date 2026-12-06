/**
 * Retry helper shared by the lobby (matchmaking) and the game (room join / reconnect).
 * Plain ES module, no browser globals -> unit-testable with `node --test`.
 */

/** Server-side join errors that will never succeed on retry (see QUEUE_ERROR / JOIN_ERROR on the server). */
export const FATAL_ERRORS = new Set([
  "NOT_A_PARTICIPANT",   // not one of the two players of this room
  "GRACE_EXPIRED",       // away for more than 10s: seat forfeited
  "ROOM_CLOSED",         // match finished / cancelled
  "USER_NOT_FOUND",
  "INSUFFICIENT_COINS",
]);

const MATCHMAKE_INVALID_ROOM_ID = 4212;

export function isFatalError(err) {
  const msg = String(err?.message ?? err ?? "");
  if (FATAL_ERRORS.has(msg)) return true;
  if (err?.code === MATCHMAKE_INVALID_ROOM_ID || /room ".*" not found/i.test(msg)) return true; // room is gone
  if (/jwt|token|unauthori[sz]ed|forbidden/i.test(msg)) return true;                            // auth problems do not heal by retrying
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `fn(attempt)` until it succeeds, a fatal error is thrown, or `timeoutMs` has passed.
 * Exponential backoff with jitter: ~250ms, 500ms, 1s, 2s, 2s ...
 *
 * @param {(attempt:number)=>Promise<T>} fn
 * @param {object} [o]
 * @param {number} [o.timeoutMs=12000]  overall budget (> server grace period, which is 10s)
 * @param {number} [o.baseMs=250]
 * @param {number} [o.maxMs=2000]
 * @param {(err:Error)=>boolean} [o.isFatal]
 * @param {(attempt:number, lastError?:Error)=>void} [o.onAttempt]
 * @param {{cancelled:boolean}} [o.token]  set `token.cancelled = true` to stop retrying
 * @param {()=>number} [o.random]          injectable for tests
 * @returns {Promise<T>}
 */
export async function withRetry(fn, o = {}) {
  const { timeoutMs = 12000, baseMs = 250, maxMs = 2000, isFatal = isFatalError, onAttempt, token, random = Math.random } = o;
  const startedAt = Date.now();
  let attempt = 0;
  let lastError;
  for (;;) {
    attempt++;
    onAttempt?.(attempt, lastError);
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (isFatal(err) || token?.cancelled) throw err;
      const delay = Math.min(maxMs, baseMs * 2 ** (attempt - 1)) * (0.75 + random() * 0.5);
      if (Date.now() - startedAt + delay >= timeoutMs) throw err;
      await sleep(delay);
      if (token?.cancelled) throw err;
    }
  }
}
