import ArcadePhysicsManager from "../physics/arcadePhysicsManager.js";
import { TABLE } from "../physics/airHockeyPhysics.js";

/**
 * The table, drawn in table units (the units the server simulates in). The frame always sits at (0, 0) and is
 * never rescaled: the Game scene's camera zoom maps it onto the screen, so every texture, wall, goal and
 * line keeps the same proportions on every device (see utils/viewport.js).
 */
class GameWorld {
    constructor(scene) {
        this.scene = scene;
        this.physicsManager = new ArcadePhysicsManager(scene);
        this.bounds = { x: 0, y: 0, width: 0, height: 0 };

        // Virtual world size == the server's table
        this.virtualWidth = TABLE.W;
        this.virtualHeight = TABLE.H;

        // Everything is in table units: 1 world unit = 1 table unit
        this.scaleFactor = 1;
        this.frameX = 0;
        this.frameY = 0;
        this.frameWidth = this.virtualWidth;
        this.frameHeight = this.virtualHeight;

        // Create background and frame parts
        this.bg = this.scene.add.image(this.frameX, this.frameY, 'gamebg')
            .setDisplaySize(this.frameWidth, this.frameHeight)
            .setOrigin(0);

        this.createFrameParts();
    }

    /** Table-space centre. */
    get centerX() { return this.frameX + this.frameWidth / 2; }
    get centerY() { return this.frameY + this.frameHeight / 2; }

    createFrameParts() {
        this.bounds.x = this.frameX;
        this.bounds.y = this.frameY;
        this.bounds.width = this.frameWidth;
        this.bounds.height = this.frameHeight;
        this.frameParts = [];
        this.goals = [];

        const topLeft = this.createFrameSprite(this.frameX, this.frameY, 'bottom-left');   // art is cyan-bottom / magenta-top once flipped:
        topLeft.setFlipY(true).setDisplaySize(this.frameWidth / 2, this.frameHeight / 2).setOrigin(0, 0);

        const bottomLeft = this.createFrameSprite(this.frameX, (this.frameHeight / 2) + this.frameY, 'top-left');
        bottomLeft.setFlipY(true).setDisplaySize(this.frameWidth / 2, this.frameHeight / 2).setOrigin(0, 0);

        const topRight = this.createFrameSprite(this.frameX + this.frameWidth, this.frameY, 'bottom-right');
        topRight.setFlipY(true).setDisplaySize(this.frameWidth / 2, this.frameHeight / 2).setOrigin(1, 0);

        const bottomRight = this.createFrameSprite(this.frameX + this.frameWidth / 2, (this.frameHeight / 2) + this.frameY, 'top-right');
        bottomRight.setFlipY(true).setDisplaySize(this.frameWidth / 2, this.frameHeight / 2).setOrigin(-0, 0);

        // this.scene.add.rectangle(10, 400 , 20, 20)
        const topLeftWall = this.scene.add.rectangle(this.frameX, this.frameY, 20, this.frameHeight / 2).setOrigin(0, 0);
        this.physicsManager.addGameObject(topLeftWall).body.setImmovable(true);
        const bottomLeftWall = this.scene.add.rectangle(this.frameX, this.frameY + this.frameHeight / 2, 20, this.frameHeight / 2).setOrigin(0, 0);
        this.physicsManager.addGameObject(bottomLeftWall).body.setImmovable(true);
        const topRightWall = this.scene.add.rectangle(this.frameX + this.frameWidth - 20, this.frameY, 20, this.frameHeight / 2).setOrigin(0, 0);
        this.physicsManager.addGameObject(topRightWall).body.setImmovable(true);
        const bottomRightWall = this.scene.add.rectangle(this.frameX + this.frameWidth - 20, this.frameY + this.frameHeight / 2, 20, this.frameHeight / 2).setOrigin(0, 0);
        this.physicsManager.addGameObject(bottomRightWall).body.setImmovable(true);

        const upLeftWall = this.scene.add.rectangle(this.frameX, this.frameY + 10, this.frameWidth / 3, 20).setOrigin(0, 0);
        this.physicsManager.addGameObject(upLeftWall).body.setImmovable(true);
        const upRightWall = this.scene.add.rectangle(this.frameX + this.frameWidth - this.frameWidth / 3, this.frameY + 10, this.frameWidth / 3, 20).setOrigin(0, 0);
        this.physicsManager.addGameObject(upRightWall).body.setImmovable(true);
        const downLeftWall = this.scene.add.rectangle(this.frameX, this.frameY + this.frameHeight - ((3.7 / 100) * this.frameHeight), this.frameWidth / 3, 20).setOrigin(0, 0);
        this.physicsManager.addGameObject(downLeftWall).body.setImmovable(true);
        const downRightWall = this.scene.add.rectangle(this.frameX + this.frameWidth - this.frameWidth / 3, this.frameY + this.frameHeight - ((3.7 / 100) * this.frameHeight), this.frameWidth / 3, 20).setOrigin(0, 0);
        this.physicsManager.addGameObject(downRightWall).body.setImmovable(true);

        this.frameParts.push(topLeftWall, bottomLeftWall, topRightWall, bottomRightWall, upLeftWall, upRightWall, downLeftWall, downRightWall);

        // Create goals
        const goalTop = this.createFrameSprite(this.frameX + this.frameWidth / 2, this.frameY + 20, 'goal-bottom');   // opponent's goal: magenta
        goalTop.setDisplaySize(this.frameWidth / 2.7, 50)//.setOrigin(0.5, 0);
        const goalBottom = this.createFrameSprite(this.frameX + this.frameWidth / 2, this.frameY + this.frameHeight - 20, 'goal-top');   // my goal: cyan
        goalBottom.setDisplaySize(this.frameWidth / 2.7, 50)//.setOrigin(0.5, 0);

        this.physicsManager.addGameObject(goalTop).body.setImmovable(true).setSize(this.frameWidth + 50, 50);
        this.physicsManager.addGameObject(goalBottom).body.setImmovable(true).setSize(this.frameWidth + 50, 50);

        // goalTop.setSize(this.frameWidth + 50 , 50);
        // goalBottom.setSize(this.frameWidth + 50 , 50);

        this.goals.push(goalTop, goalBottom);

        //Adding Static  images
        const centerCircle = this.scene.add.graphics({
            x: this.frameX + this.frameWidth / 2,
            y: this.frameY + this.frameHeight / 2,
            lineStyle: {
                width: 1,
                color: 0x493b72,
                alpha: 1
            },
        });

        const topHalf = this.scene.add.graphics({
            x: this.frameX + this.frameWidth / 2,
            y: this.frameY,
            lineStyle: {
                width: 1.5,
                color: 0xff3df0,
                alpha: 1
            },
        })

        const bottomHalf = this.scene.add.graphics({
            x: this.frameX + this.frameWidth / 2,
            y: this.frameY + this.frameHeight,
            lineStyle: {
                width: 1.5,
                color: 0x2fd9ff,
                alpha: 1
            },
        })

        centerCircle.strokeCircleShape({ x: 0, y: 0, radius: this.frameWidth / 6 });
        topHalf.beginPath();
        topHalf.arc(0, 30, this.frameWidth / 6, Phaser.Math.DegToRad(0), Phaser.Math.DegToRad(180));
        topHalf.strokePath();

        bottomHalf.beginPath();
        bottomHalf.arc(0, -30, this.frameWidth / 6, Phaser.Math.DegToRad(180), Phaser.Math.DegToRad(360));
        bottomHalf.strokePath();

        const centerLine = this.scene.add.image(this.frameX + 20, this.frameY + this.frameHeight / 2, 'center-line').setDisplaySize(this.frameWidth - 40, 1).setOrigin(0, 0.5);

    }



    createFrameSprite(x, y, texture) {
        const part = this.scene.add.sprite(x, y, texture);

        this.scene.anims.create({
            key: texture + 'Hit',
            frames: this.scene.anims.generateFrameNumbers(texture, { start: 0, end: 0 }),
            frameRate: 20,
            repeat: 1
        });

        part.on('animationcomplete', (anim) => {
            if (anim.key === texture + 'Hit') {
                part.setFrame(0);
            }
        });

        return part;
    }

    // Kept for API compatibility: elements are authored in table units, so nothing needs rescaling.
    initializeGameElements(paddle, puck) {
        this.paddle = paddle;
        this.puck = puck;
    }
}

export default GameWorld;
