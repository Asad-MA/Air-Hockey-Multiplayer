import Boot from "./scenes/boot.js";
import Game from "./scenes/game.js";
import Menu from "./scenes/menu.js";
import GameOver from "./scenes/gameOver.js";
import Pause from "./scenes/pause.js";
import PlayerJoinScene from "./scenes/join.js";

const config = {
    type: Phaser.AUTO,
    // The canvas always fills #game-screen (a fixed, full-viewport element: see game.ejs). The size below is only the
    // first-frame size; the scale manager takes over in RESIZE mode and every scene re-fits itself on resize.
    width: window.innerWidth,
    height: window.innerHeight,

    parent: 'game-screen',
    backgroundColor: '#000',
    physics: {
        default: 'arcade',
        arcade: {
            debug: false,
            fps: 60,
            gravity: { y: 0, x: 0 },
        }
    },
    scene: [Boot, PlayerJoinScene, Game, Menu, GameOver, Pause],
    // scene: [Game, Menu, GameOver, Pause],
    scale: {
        mode: Phaser.Scale.RESIZE,
        autoCenter: Phaser.Scale.NO_CENTER,   // the canvas is the whole viewport; scenes centre their own content
    },
    fps: {
        target: 60,
        smoothStep: true
    },
    input: {
        keyboard: true,
        mouse: true,
        touch: true
    },
    audio: {
        disableWebAudio: false
    },
    render: {
        antialias: true,
        pixelArt: false,
        roundPixels: true
    },

};


export default config;
