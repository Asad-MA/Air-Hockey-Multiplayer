import {NotificationManager} from "../modules/notificationManager.js";
import messages from "../messages.js";
import { config } from "../config.js";
import { withRetry } from "../modules/retry.js";

// Readable text for the machine-readable errors the matchmaking queue throws.
const QUEUE_ERRORS = {
  INSUFFICIENT_COINS: "You do not have enough coins to join a match. Collect your daily reward or play more games to earn coins.",
  USER_NOT_FOUND: "We could not find your account. Please log in again.",
};

jQuery(document).ready(function($) {
  console.log("Lobby Room!!!");
const play = $("[data-play-online]");

const status = document.getElementById("status");
const serverUrl = `${config.wsProtocol}://${config.gameServerUrl}:${config.gameServerPort}`;
const client = new Colyseus.Client(serverUrl);
client.auth.token = sessionStorage.getItem("token");

console.log(messages.joiningOnline);

const notifier = new NotificationManager();

let ROOM;


/*Connecting to the lobby/PublicRoom */

// A reload / navigation aborts any join that is still in flight. That is not an error worth telling the player about.
let leavingPage = false;
window.addEventListener("pagehide", () => { leavingPage = true; });
window.addEventListener("beforeunload", () => { leavingPage = true; });

// Joins the shared lobby (needed for friend-challenge redirects). It is a background nicety, so a failure must
// never interrupt the player with a blocking alert: retry quietly, log the reason.
async function connectLobby() {
  if (!sessionStorage.getItem("token")) {
    // No login token in this tab yet (it is stored when the dashboard loads): nothing to join with.
    console.info("Lobby: no session token in this tab yet, skipping the lobby connection.");
    return;
  }
  try {
    const room = await withRetry(() => client.joinOrCreate("LOBBY", {}), { timeoutMs: 8000, token: { get cancelled() { return leavingPage; } } });
    console.log("Room Joined Successfully!", room);

    room.onMessage("challenge_room", async (data) => {
      window.location.href = "/play-live/" + data.roomId;
    });
    // `error` / `Player_Data` are informational; handling them avoids "onMessage not registered" warnings.
    room.onMessage("error", (message) => console.info("Lobby:", message));
    room.onMessage("Player_Data", () => {});
    room.onMessage("pong", () => {});

    room.onLeave((code) => {
      console.log("client left the lobby room, code", code);
    });
  } catch (e) {
    if (leavingPage) return;                              // aborted by the reload itself
    console.warn("Could not join the lobby room:", e && (e.message || e.code || e));
  }
}
connectLobby();


/*END*/ 


let searching = false;          // one search at a time: double clicks must not queue twice
let searchNotice = null;

play.on("click", async () => {
  if (searching) return;
  searching = true;
  searchNotice = notifier.push(
    'Matchmaking...',
    'Searching for opponent...',
    new Date(),
    { type: 'loading', duration: 0 }
  );

  try {
    // Transient failures (server restarting, flaky network) are retried; real rejections are not.
    const room = await withRetry(() => client.joinOrCreate("MATCH_MAKING_QUEUE", { name: "LOBBY ROOM" }), { timeoutMs: 8000 });
    console.log("Room Joined Successfully!", room);
    ROOM = room;
    HandleRoom(room);
    // Handlers are registered: now the server may talk to us (it sends nothing earlier on purpose).
    room.send("hello", {});
  } catch (e) {
    stopSearching();
    notifier.push(
      'Error',
      QUEUE_ERRORS[e.message] || e.message || "Unknown Error While Joining. Maybe you already in a room or server is down.",
      new Date(),
      { type: 'system', duration: 0 }
    );
  }
});

function stopSearching() {
  searching = false;
  if (searchNotice) { notifier.remove(searchNotice); searchNotice = null; }
}


function HandleRoom(room) {
  let matched = false;

  room.onMessage("match_found", async (roomId) => {
    matched = true;
    console.log("Match Found: ", roomId);
    stopSearching();
    notifier.push(
      messages.matchFound.title,
      messages.matchFound.description,
      new Date(),
      { type: 'success', duration: 0 }
    );

    room.leave();

    setTimeout(() => {
      // Redirect to game room
      window.location.href = "/play-live/" + roomId;
    }, 1000);
  });

  // SRS: display a message when no opponents are available
  room.onMessage("no_opponents", () => {
    stopSearching();
    notifier.push(
      'No opponents available',
      'Nobody was available to play right now. Please try again in a moment.',
      new Date(),
      { type: 'info', duration: 0 }
    );
  });

  // The same account searched from another tab: this search was replaced.
  room.onMessage("queue_replaced", () => {
    stopSearching();
    notifier.push('Matchmaking', 'You started a new search in another tab.', new Date(), { type: 'info', duration: 0 });
  });

  room.onMessage("queue_status", () => { /* position / waiting info is available here for a richer UI */ });
  room.onMessage("Player_Data", () => {});
  room.onMessage("pong", () => {});

  room.onMessage("error", (message) => {
    notifier.push('Error', message, new Date(), { type: 'error', duration: 0 });
  });

  room.onError((code, message) => {
    console.error("Matchmaking room error:", code, message);
  });

  room.onLeave((code) => {
    console.log("left the matchmaking room", code);
    if (!matched) stopSearching();      // dropped while searching: let the player search again (no uncaught throw)
  });
}


})