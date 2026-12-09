console.log("Welcome To the Game!");
import config from "./config.js";

const game = new Phaser.Game(config);

/**
 * One place that reacts to the screen changing shape (window resize, rotation, mobile browser bars sliding in/out,
 * split-screen...). Phaser's scale manager (RESIZE mode) measures the #game-screen element and emits RESIZE;
 * every running scene is then asked to re-fit itself. A scene that is not running lays itself out from the current
 * size when it starts, so it never needs to be told.
 */
const relayoutScenes = () => {
    game.scene.getScenes(true).forEach((scene) => {
        if (typeof scene.resize !== 'function') return;
        try {
            scene.resize();
        } catch (error) {
            console.warn(`Could not re-fit scene "${scene.sys.settings.key}":`, error);
        }
    });
};

game.scale.on(Phaser.Scale.Events.RESIZE, relayoutScenes);

// Phaser already listens for window "resize" / "orientationchange". These cover what it does not:
// the visual viewport changes when mobile browser toolbars appear/disappear or a keyboard opens.
const refresh = () => game.scale.refresh();
if (window.visualViewport) window.visualViewport.addEventListener('resize', refresh);
if (screen.orientation && screen.orientation.addEventListener) {   // missing on older iOS Safari
    screen.orientation.addEventListener('change', () => setTimeout(refresh, 120));
}
window.addEventListener('pageshow', refresh);   // coming back from the bfcache / a sleeping tab
