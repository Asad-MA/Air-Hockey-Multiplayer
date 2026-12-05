/**
 * Visual puck. All physics is simulated on the server – the client only
 * renders interpolated snapshots, so this is a plain image (no Arcade body).
 */
class Puck extends Phaser.GameObjects.Image {
    constructor(scene, x, y, texture, radius = 18) {
        super(scene, x, y, texture);
        scene.add.existing(this);
        this.setRadius(radius);
        this.setDepth(1);
    }

    /** radius in virtual (server) units */
    setRadius(radius) {
        this.virtualRadius = radius;
        const sf = this.scene.gameFrame.scaleFactor;
        this.setDisplaySize(radius * 2 * sf, radius * 2 * sf);
        return this;
    }
}

export default Puck;
