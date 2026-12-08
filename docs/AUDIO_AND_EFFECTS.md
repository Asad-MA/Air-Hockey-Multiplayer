# Audio & visual effects

## Player settings
The gear button (top-left of the lobby and the match) opens a panel with **visual effects** (OFF / NORMAL / HIGH / V.HIGH / ULTRA), **music** volume, **sound effects** volume and **mute** (also the `M` key). Settings apply live, persist in `localStorage` (`airhockey.settings.v1`) and live in `utils/settings.js`. Phones and "reduce motion" users default to NORMAL, everyone else to HIGH.

| Level | Particle scale | Notes |
| --- | --- | --- |
| OFF | none | No particles, no electricity, no screen shake (best performance) |
| NORMAL | 0.75x | Light sparks, no screen shake |
| HIGH | 1.3x | Full effects + screen shake |
| V.HIGH | 2.1x | Dense particles, more lightning |
| ULTRA | 3.2x | Maximum particles |

The mapping is in `utils/fxQuality.js`; the table effects are created by `GameScene.createFx()` and rebuilt when the level changes. The coin / lobby UI animations never drop below 0.3x because they carry information.

## Soundtrack (`audio/neonAudio.js`, `audio/musicTheory.js`)
No audio files are shipped; everything is synthesised with Web Audio. The score is an electric / heavy-metal rock mix: two distorted rhythm guitars (hard-panned, palm-muted chugs + open power chords), a sharp lead guitar (pitch scoops, bends, delayed vibrato, pick noise, delay + reverb), a rock kit with double kick, bass guitar and a synth arp for the "electric" layer.

It follows the match:

* **Intensity (0..1)** is computed from puck speed, how close the score is, and the time left (`computeIntensity`). Layers fade in in a fixed order: pad -> kick -> hats -> bass -> rhythm guitars -> snare -> synth arp -> lead -> "drive" (double kick, gallop riff, fills, harmonised lead).
* **Tempo** follows the heat: 0.9x the scene tempo when calm up to ~1.18x at full heat (`tempoFor`). Amp gain and the music filter open with the heat as well.
* **Mood**: the same A-minor key but a different chord loop and lead melody when you are winning (lifting), neutral (driving) or losing (chromatic tension), switched on bar lines.
* **Collisions are quantised to the beat**: a paddle hit answers on the next 16th note with an open power chord (+ tom / crash on hard hits), a wall hit with a palm-muted chug.
* **One-shots**: riser + guitar squeal on the countdown, goal stingers (rising squeal / tritone dive-bomb), crash + chord on the next bar after a goal, muffled filter on pause or reconnect, victory and defeat themes, tension pulse in the last 15 seconds.

Tests: `npm test` (`test/musicTheory.test.mjs`, `test/fxQuality.test.mjs`, `test/settings.test.mjs`).
