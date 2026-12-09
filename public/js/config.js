/**
 * Where the browser finds the backend services.
 *
 * Everything is derived from the address the page was opened with, so the same build works on
 * http://localhost:3001 and on http://192.168.x.x:3001 for another player on the same network: no editing needed.
 * Ports can be overridden per page with `window.AIR_HOCKEY_CONFIG = { gameServerPort: 2567, ... }` before this loads.
 */
const override = (typeof window !== 'undefined' && window.AIR_HOCKEY_CONFIG) || {};
const host = window.location.hostname || 'localhost';
const secure = window.location.protocol === 'https:';

export const config = {
    baseUrl: host,
    webOrigin: window.location.origin,                       // the web server that served this page
    wsProtocol: secure ? 'wss' : 'ws',
    gameServerUrl: host,
    gameServerPort: 2567,                                    // Colyseus game server
    notificationPort: 3005,                                  // notifications + online-status WebSocket
    ...override,
};

/** ws(s)://<host>:<port><path> for a service on this machine. */
export const wsUrl = (port, path = '') => `${config.wsProtocol}://${config.baseUrl}:${port}${path}`;
