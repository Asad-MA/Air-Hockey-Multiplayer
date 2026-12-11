/**
 * Developer mode switch. Pure logic (no DOM), shared by the game scene, the dev panel and the Settings page.
 *
 *   - Off for everybody by default.
 *   - Turned on by opening any page of the site with `?dev=1` (and off again with `?dev=0`); it is remembered in
 *     localStorage on THIS browser only, so it never affects other players.
 *   - A deployment can hard-disable it with `window.AIR_HOCKEY_CONFIG = { devMode: false }` (the flag is then ignored),
 *     or force it on with `devMode: true`.
 */
const KEY = 'airhockey.dev';

const safe = (fn, fallback) => { try { return fn(); } catch (e) { return fallback; } };

export function readDevFlag({
  storage = safe(() => window.localStorage, null),
  search = safe(() => window.location.search, ''),
  override = safe(() => window.AIR_HOCKEY_CONFIG && window.AIR_HOCKEY_CONFIG.devMode, undefined),
} = {}) {
  if (override === false) return false;                     // hard-off for production deployments
  const q = new URLSearchParams(search || '').get('dev');
  if (storage) {
    if (q === '1' || q === 'true') safe(() => storage.setItem(KEY, '1'));
    else if (q === '0' || q === 'false') safe(() => storage.removeItem(KEY));
  }
  if (override === true) return q !== '0' && q !== 'false';
  return !!storage && safe(() => storage.getItem(KEY), null) === '1';
}

export const isDevMode = () => readDevFlag();

/** Whether a deployment has switched developer mode off for good (the Settings page then hides the switch). */
export const devModeLocked = () => safe(() => window.AIR_HOCKEY_CONFIG && window.AIR_HOCKEY_CONFIG.devMode === false, false);

export function setDevMode(on, storage = safe(() => window.localStorage, null)) {
  if (!storage) return false;
  safe(() => (on ? storage.setItem(KEY, '1') : storage.removeItem(KEY)));
  return on;
}
