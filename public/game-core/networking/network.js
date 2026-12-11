const Client = Colyseus.Client;

import { INetworkService } from './INetworkService.js';
import LatencyChecker from './LatencyChecker.js';
import { netSim } from './netSim.js';
import MessageHandler from './MessageHandler.js';
import { config } from '../../js/config.js';
import { withRetry } from '../../js/modules/retry.js';

// Must be longer than the server's reconnect grace period (10s): the server may need a few seconds
// to notice the old socket is dead, and we keep trying until the grace period is surely over.
const REJOIN_BUDGET_MS = 12000;
const JOIN_BUDGET_MS = 8000;

/**
 * Local (client-generated) events, delivered through the same listener API as server messages:
 *   __connection_lost   { }                 socket dropped unexpectedly
 *   __reconnecting      { attempt }         trying to get back into the room
 *   __reconnected       { }                 back in; the server will now send `rejoin` / state
 *   __reconnect_failed  { error }           gave up (fatal error or budget exhausted)
 */
class ColyseusNetwork extends INetworkService {
    constructor(serverUrl, token) {
        super();
        this.client = new Client(serverUrl);
        this.client.auth.token = token;
        this.room = null;
        this.roomId = null;
        this.connected = false;
        this.finished = false;          // match is over: a closing socket is expected, do not reconnect
        this.reconnecting = false;
        this.latencyChecker = new LatencyChecker();
        this.messageHandler = new MessageHandler();
    }

    async connect(roomName = 'LOBBY') {
        try {
            this.room = await this.client.joinOrCreate(roomName, { name: 'LOBBY ROOM' });
            console.log(`🎮 Joined room: ${this.room.roomId}`);
            this.setupListeners();
        } catch (error) {
            console.error('❌ Failed to join room:', error);
            throw error;
        }
    }

    /**
     * Joins a game room by id, retrying transient failures with backoff.
     * Fatal errors (not your match, grace period over, room closed) are thrown immediately.
     * @param {string} id
     * @param {(attempt:number)=>void} [onAttempt]
     */
    async joinByID(id, onAttempt) {
        this.roomId = id;
        this.finished = false;
        this.room = await withRetry(
            () => this.client.joinById(id, {}),
            { timeoutMs: JOIN_BUDGET_MS, onAttempt },
        );
        console.log(`🎮 Joined room: ${this.room.roomId}`);
        this.setupListeners();
        return this.room;
    }

    setupListeners() {
        const room = this.room;
        this.connected = true;
        room.onMessage('*', (type, data) => {
            // Developer mode may delay / drop what arrives (netSim.js). Normal play: straight through.
            netSim.in(type, () => { if (room === this.room) this.messageHandler.handle(type, data); });
        });
        room.onLeave((code) => {
            if (room !== this.room) return;            // a stale room object, ignore
            this.connected = false;
            if (this.finished || code === 4001) return; // match over, or replaced by a newer tab of ours
            console.warn(`⚠️ Lost connection to room (code ${code})`);
            this.messageHandler.handle('__connection_lost', { code });
            this.rejoin();
        });
    }

    /** The server expects a `hello` once our handlers are registered; it then tells us where the match is. */
    hello() {
        this.sendMessage('hello', {});
    }

    /** Called when a scene is done with the match (game over / cancelled): no more reconnecting. */
    markFinished() {
        this.finished = true;
    }

    async rejoin() {
        if (this.reconnecting || this.finished || !this.roomId) return;
        this.reconnecting = true;
        try {
            this.room = await withRetry(
                () => this.client.joinById(this.roomId, {}),
                {
                    timeoutMs: REJOIN_BUDGET_MS,
                    
                    onAttempt: (attempt) => this.messageHandler.handle('__reconnecting', { attempt }),
                    token: { get cancelled() { return network.finished; } },
                },
            );
            this.setupListeners();
            this.messageHandler.handle('__reconnected', {});
            this.hello();
        } catch (error) {
            console.error('❌ Could not rejoin the match:', error);
            this.messageHandler.handle('__reconnect_failed', { error: String(error?.message ?? error) });
        } finally {
            this.reconnecting = false;
        }
    }

    sendMessage(type, data) {
        if (!this.room || !this.connected) return;
        const room = this.room;
        // Developer mode may delay / drop what we send (netSim.js). Normal play: sent immediately.
        netSim.out(type, () => {
            if (room !== this.room || !this.connected) return;   // the connection changed while the message was "in flight"
            try {
                room.send(type, data);
            } catch (e) {
                // the socket closed between our check and the send: the leave handler takes over
                console.warn(`Could not send "${type}":`, e.message);
            }
        });
    }

    addMessageListener(type, callback) {
        this.messageHandler.register(type, callback);
    }

    checkLatency() {
        this.sendMessage('ping', Date.now());
    }
}

const network = new ColyseusNetwork(`${config.wsProtocol}://${config.gameServerUrl}:${config.gameServerPort}`, sessionStorage.getItem("token"));
export default network;
