/**
 * Client adapter: Phaser 3 Arcade Physics (https://docs.phaser.io/phaser/concepts/physics/arcade).
 * Same interface as the server's src/game/arcadeEngine.js, see airHockeyPhysics.js.
 *
 * The prediction world is a PRIVATE Arcade world (not the scene's own): it is stepped by hand, several times
 * per frame while the client replays inputs after a server snapshot, and nothing in it is ever drawn.
 * Phaser Arcade bodies need a GameObject, so every body sits on an invisible Zone.
 */
export function createArcadeEngine(scene, { width, height }) {
  const A = Phaser.Physics.Arcade;
  const world = new A.World(scene, {
    gravity: { x: 0, y: 0 },
    x: 0, y: 0, width, height,
    fixedStep: false,        // we drive the fixed time step ourselves: exactly one Arcade step per engine.step()
    useTree: true,
    isPaused: false,
  });
  const zones = [];

  const make = (x, y, w, h, kind) => {
    const zone = scene.add.zone(x + w / 2, y + h / 2, w, h);
    world.enable(zone, kind);
    zones.push(zone);
    return zone.body;
  };

  return {
    world,
    /** Dynamic circle body centred on (x, y). */
    circle(x, y, r) {
      const body = make(x - r, y - r, r * 2, r * 2, A.DYNAMIC_BODY);
      body.setCircle(r);
      return body;
    },
    /** Static box with its top-left corner at (x, y). */
    box(x, y, w, h) {
      return make(x, y, w, h, A.STATIC_BODY);
    },
    collide(a, b, callback) {
      return world.addCollider(a.gameObject, b.gameObject, callback);
    },
    /** Teleport a circle body so its CENTRE is at (cx, cy), keeping its velocity. */
    place(body, cx, cy) {
      const vx = body.velocity.x; const vy = body.velocity.y;
      body.gameObject.setPosition(cx, cy);          // Zone origin is its centre
      body.reset(cx, cy);
      body.setVelocity(vx, vy);
    },
    /** One Arcade step of `dt` seconds. */
    step(dt) {
      world.update(0, dt * 1000);
      world.postUpdate();
    },
    destroy() {
      zones.forEach((z) => z.destroy());
      zones.length = 0;
      world.destroy();
    },
  };
}
