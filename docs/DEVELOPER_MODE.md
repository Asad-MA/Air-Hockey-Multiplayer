# Developer mode: testing the game at different latencies

Developer mode adds a **Network lab** panel over a running match. It simulates bad connections on **your** browser only
(the server and other players are not affected), so a match on localhost (2 ms ping) can be played as if it were on 4G,
hotel Wi-Fi or another continent.

## Turning it on / off

1. Open any page of the site with `?dev=1`, for example `http://localhost:3001/settings?dev=1`.
   It is remembered in this browser (localStorage key `airhockey.dev`).
2. Turn it off with `?dev=0`, or with the **Turn off developer mode** button that appears on the Settings page while it is on.
3. A production deployment can lock it off for good with `window.AIR_HOCKEY_CONFIG = { devMode: false }`
   (the flag is then ignored and the Settings switch is hidden).

Normal players never see anything: while developer mode is off no panel is created and network traffic is not touched.

## The Network lab panel

Press `` ` `` (backtick) or the **hide** button to collapse it to a small `DEV` badge (on phones it starts collapsed).

| Control | What it does |
| --- | --- |
| Presets | `Off`, `LAN 10`, `Good 40`, `Average 80`, `Mobile 4G 120`, `Overseas 220`, `Bad Wi-Fi`, `Awful 450`, and the three the game is tuned for: `Regional best 200`, `Regional avg 400`, `Bad day 600` (numbers are extra round-trip ms) |
| Extra ping | Round trip added on top of the real one; half is applied in each direction |
| Jitter | Random spread of every message's delay. Delivery order is kept, like TCP: jitter shows up as bursts, not re-ordering |
| Packet loss | % of *unreliable* traffic (inputs, snapshots, pings) that never arrives. Control messages (`game_start`, `Goal`, `game_over`, pause / resume ...) are never dropped |
| Lag spike / every | The connection stalls for this long every N seconds, then delivers everything in one burst (Wi-Fi roam, cell hand-over) |
| Hitboxes | Draws the table, walls, goal mouths, the physics circles, the pointer target and where my paddle is drawn |
| Server ghosts | Draws the server's latest snapshot in red. The gap between a ghost and its sprite is the prediction error |

Your last conditions are restored after a page reload. Ping shown in the HUD includes the simulated delay.

### Live numbers

`Ping (RTT)` (ping message), `Ping (from acks)` (what the game itself measures from input acknowledgements and tunes by), `High-ping tuning` (0 % = the original smoothing, 100 % = fully tuned for 300 ms+), `Replay / snapshot` (ticks re-simulated per reconcile = CPU cost), `Snapshots / s`, `Snapshot gap (max)` (longest silence from the server in the last 2 s),
`Inputs in flight` (ticks the client is ahead of the server's acknowledgement), `Puck / Opponent / My paddle correction`
(how far the last snapshot moved the prediction, in table units; large and frequent = prediction is struggling),
`Pointer -> sprite` (should be ~0 unless the paddle is held at the puck's edge), `Frame rate`, `Tick rate`, `Physics version`.

## What to look for

* **0-40 ms:** paddle sticks to the pointer, corrections stay near 0.
* **80-150 ms:** your own paddle and your hits on the puck stay instant (prediction); the opponent paddle and puck
  corrections grow but should glide, not jump.
* **Packet loss / spikes:** after a spike the puck may be pulled to the server's state; it should glide there
  (visual correction offset) rather than teleport, unless the error is larger than a few hundred units.
* `Physics version` must be the same on both sides; a mismatch is logged in the console and prediction will drift.

## High-ping tuning (200-600 ms)

Above ~60 ms the game blends towards a tuning made for slow links (`physics/predictionCore.js`, fully applied at 300 ms+):
corrections of the puck / opponent glide at a plausible speed instead of teleporting, the opponent paddle is not guessed
far ahead, and a burst of snapshots after a stall is applied once per frame. Below 60 ms nothing changes.
Try it with the `Regional avg 400` preset and watch `High-ping tuning` and the correction numbers. The measurements behind
the numbers, and how to repeat them, are in the server repo: `test/netlab/README.md` (`npm run netlab`).
