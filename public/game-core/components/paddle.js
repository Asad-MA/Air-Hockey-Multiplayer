/**
 * Visual paddle. The local paddle is dragged by the player (client-side
 * prediction, so it feels instant); the opponent paddle is driven by server
 * snapshots. The server owns the real paddle used for collisions.
 */
class Paddle extends Phaser.GameObjects.Image {
    constructor(scene, x, y, texture, { radius = 36, interactive = false } = {}) {
        super(scene, x, y, texture);
        scene.add.existing(this);
        this.setRadius(radius);
        this.setDepth(1);

        if (interactive) {
            this.setInteractive({ draggable: true });
            scene.input.setDraggable(this);
        }
    }

    /** radius in virtual (server) units */
    setRadius(radius) {
        this.virtualRadius = radius;
        const sf = this.scene.gameFrame.scaleFactor;
        this.setDisplaySize(radius * 2 * sf, radius * 2 * sf);
        return this;
    }
}

export default Paddle;
