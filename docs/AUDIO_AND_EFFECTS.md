# Audio & visual effects

## Player settings (game + Settings page)
The same settings are editable in two places: the gear button in the lobby / match (tabs **EFFECTS** and **AUDIO**) and the **Game Settings** card on the existing **Settings** page (`views/pages/settings.ejs` includes `views/partials/game-settings.ejs`, driven by `public/js/game-settings.js`). Both use `public/game-core/utils/settings.js` (saved in `localStorage` key `airhockey.settings.v2`), so a change on the Settings page reaches an open match live (`storage` event) and the next match immediately. Nothing leaves the browser.

* **Preset**: OFF / NORMAL / HIGH / V.HIGH / ULTRA sets every effect at once; a mixed setup shows as CUSTOM.
* **Every effect has its own ON/OFF switch and level** (normal / high / very high / ultra):

| Effect | What it controls |
| --- | --- |
| Board particles | Floating motes + the ambient crackle on the table frame |
| Collision particles | Bouncing sparks (with physics), radial lightning, shockwave rings, paddle punch |
| Boundary sparks | Electricity on the walls when the puck or a paddle hits them |
| Paddle & puck sparks | Rim particles and sparks shed while moving fast |
| Trails | Ribbon trails behind the puck and both paddles |
| Glow & arcs | Halos and crawling electric arcs |
| Screen shake | Camera shake on hard hits and goals (never with "reduce motion") |

* Levels scale particle counts, arc counts and trail segments (`utils/fxQuality.js`: 0.75x / 1.3x / 2.1x / 3.2x, with hard caps). Phones and "reduce motion" users start on NORMAL, everyone else on HIGH. Old saved settings are migrated.
* The table effects are created in `GameScene.createFx()` and rebuilt on any change.

## Effects
* **Trails** (`components/trailLayer.js`): time-sampled positions, Catmull-Rom smoothed, tapered and fading ribbons; length follows speed. Puck = white-hot comet cooling to magenta; paddles = their colour cooling to violet.
* **Collision sparks** (`components/sparkSystem.js`): pooled sparks with lifetime (0.4-1.2 s), drag, restitution 0.55 on the table walls (they leave through the goal mouths) and 0.5 off the puck and both paddles.
* **Paddle vs boundary**: `GameScene.checkPaddleWalls()` throws wall electricity + sparks + a tick sound when a paddle is pressed into an outer wall while moving into it (the centre line is not a wall).

## Soundtrack (`audio/neonAudio.js`, `audio/musicTheory.js`)
Electric / heavy-metal rock: two hard-panned rhythm guitars (palm-muted chugs, open power chords, gallop riff), a sharp lead guitar (scoops, bends, vibrato, delay, harmonised when hot), rock kit with double kick and tom fills, bass guitar, and a synth arp as the "electric" layer.

* **Performance**: nothing is synthesised live while you play. `audio/voices.js` renders every drum, guitar chord / lead note, bass, arp, pad and collision sound once into an `OfflineAudioContext` (off the main thread, 22.05 kHz for the guitar material); `audio/sampleBank.js` holds the buffers (core ready in well under a second, lead / arp notes stream in right after). Playing a note is one `BufferSource` + one `Gain`. The scheduler looks 0.4 s ahead and is driven by a Worker timer. Measured (headless Chromium, hot match with constant collisions): audio nodes created per second 501 -> 131, scheduler cost 0.56 ms -> 0.07 ms per tick, worst tick 18 ms -> 0.7 ms.
* **Follows the match**: intensity from puck speed, score closeness and time left; layers enter in a fixed order; tempo 0.9x-1.18x; mood-specific chords and leads (winning / neutral / losing); collisions answered on the next 16th note.
* **Shredding**: when the match is hot the lead rips a 16-note, 32nd-note run in the second half of bars 2 and 4 (every bar when blazing), and a run follows a goal you score (`shredRun`, `shredWindow`).
* **Fades**: scenes cross-fade (0.3 s out, 1.4 s in); the last note of every 4-bar phrase has a long release with echoes that fade away; shred runs end on a ringing note; pad swells; the filter dips and reopens after a conceded goal.
* **Mix**: the score is a background layer. The player's music volume is trimmed (`MUSIC_TRIM`, default 40% x 0.5) and the score ducks under collision and goal sound effects (`duckForSfx`), so effects always sit on top. Measured in a hot match: music RMS ~0.06 against effect peaks ~0.8.
* **Goal sounds are sound effects, not music** (`voices.goalFor` / `goalAgainst`, pre-rendered): scoring = impact + stadium air-horn double blast + electric zap + crowd cheer; conceding = low buzzer + dropping "womp" + crowd groan. No notes or melody; the music only dips underneath (and the filter softly dips after a conceded goal).
* One-shots (countdown riser, win / lose stingers) use one small live guitar amp.

Tests: `npm test` (`musicTheory`, `fxQuality`, `settings`).
