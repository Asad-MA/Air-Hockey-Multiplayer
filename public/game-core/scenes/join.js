import Network from '../networking/network.js';
import {
    COLORS, ensureFxTextures, ensureCircleTexture, fontsReady, flyCoins, fxScale, reducedMotion, sfxCoin,
} from '../utils/fx.js';
import { coinBurstCount, formatCoins } from '../utils/fxMath.js';
import { getAudio } from '../audio/neonAudio.js';
import SettingsButton from '../components/settingsButton.js';

const FONT = 'Tomorrow, Roboto, sans-serif';
const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const delay = (scene, ms) => new Promise((r) => scene.time.delayedCall(ms, r));

const JOIN_ERROR_TEXT = {
    NOT_A_PARTICIPANT: 'This match is not yours.',
    GRACE_EXPIRED: 'You were away for too long and the match was awarded to your opponent.',
    ROOM_CLOSED: 'This match is already over.',
};

/** Rectangle with two cut corners (top-left, bottom-right): the "sci-fi panel" silhouette used everywhere. */
function chamfer(x, y, w, h, c) {
    return [
        { x: x + c, y }, { x: x + w, y }, { x: x + w, y: y + h - c },
        { x: x + w - c, y: y + h }, { x, y: y + h }, { x, y: y + c },
    ];
}

/**
 * Lobby of a match: both players appear on neon cards, the entry fee of each player flies into the
 * prize pool, then the game starts.
 *
 *   connecting -> waiting for opponent -> MATCH FOUND -> collecting entry fees -> prize pool -> GET READY
 */
class PlayerJoinScene extends Phaser.Scene {
    constructor() {
        super('PlayerJoinScene');
        this.roomID = document.getElementById('roomid').value;
        this.players = [];            // [me, opponent] - read by the Game and GameOver scenes
    }

    preload() {
        this.load.setBaseURL('./game-core/assets/');
        this.load.image('avatarPlaceholder', 'textures/avatar-1.png');
        this.load.image('avatarPlaceholder1', 'textures/avatar-1.png');
    }

    async create() {
        this.alive = true;
        this.events.once('shutdown', () => { this.alive = false; });

        this.players = [];
        this.stake = null;
        this.sequence = null;          // promise of the coin collection animation (started once)
        this.readyReceived = false;
        this.starting = false;
        this.fx = fxScale();
        this.cards = {};

        await fontsReady();
        if (!this.alive) return;
        ensureFxTextures(this);
        getAudio(this).setScene('lobby');            // dark, slow synthwave while we wait for an opponent
        this.soundToggle = new SettingsButton(this);
        this.events.once('shutdown', () => { if (this.soundToggle) this.soundToggle.destroy(); });
        ensureCircleTexture(this, 'avatar-circle', 'avatarPlaceholder');

        this.buildBackground();
        this.buildTitle();
        this.buildCard('me', { color: COLORS.cyan, tag: 'YOU' });
        this.buildCard('opp', { color: COLORS.magenta, tag: 'OPPONENT' });
        this.buildVs();
        this.buildPot();
        this.sparkle = this.add.particles(0, 0, 'fx-dot', {
            lifespan: 520, speed: { min: 60, max: 240 }, scale: { start: 0.22, end: 0 }, alpha: { start: 1, end: 0 },
            tint: [COLORS.gold, COLORS.goldLight, COLORS.white], blendMode: 'ADD', emitting: false,
        }).setDepth(60);
        this.relayout();

        this.setTitle('CONNECTING', { dots: true });
        this.cards.me.enter(-1);
        this.cards.opp.enter(1);

        try {
            const room = await this.joinGameRoom((attempt) => {
                if (attempt > 1) this.setSub(`Connecting to match... (attempt ${attempt})`);
            });
            console.log('Game Room: ', room);
            if (!this.alive) return;
            this.setSub('');
            this.setTitle('WAITING FOR OPPONENT', { dots: true });
            this.registerListeners();
            // Our handlers are in place: now the server may tell us who is here and where the match is.
            Network.hello();
        } catch (e) {
            console.log('ERROR:', e.message);
            this.showError(JOIN_ERROR_TEXT[e.message] || ('Could not join the match: ' + e.message));
        }
    }

    async joinGameRoom(onAttempt) {
        this.gameRoom = await Network.joinByID(this.roomID, onAttempt);
        return this.gameRoom;
    }

    /* ───────────────────────── layout ───────────────────────── */

    metrics() {
        const W = this.scale.width;
        const H = this.scale.height;
        const gap = clamp(W * 0.07, 26, 70);
        let cardW = clamp(W * 0.36, 118, 230);
        cardW = Math.min(cardW, (W - 24 - gap * 2) / 2, (H * 0.5) / 1.38);
        cardW = Math.max(96, cardW);
        const cardH = cardW * 1.38;
        const cy = H * 0.46;
        return {
            W, H, cardW, cardH, cy, gap,
            meX: W / 2 - gap - cardW / 2,
            oppX: W / 2 + gap + cardW / 2,
            potY: Math.min(H - 70, cy + cardH / 2 + Math.max(58, cardW * 0.42)),
        };
    }

    relayout() {
        if (!this.alive || !this.bg) return;
        const m = this.metrics();
        this.bg.setPosition(m.W / 2, m.H / 2);
        const cover = Math.max(m.W / this.bg.width, m.H / this.bg.height);
        this.bg.setScale(cover);
        this.shade.setPosition(0, 0).setSize(m.W, m.H);
        this.vignette.setPosition(m.W / 2, m.H / 2).setDisplaySize(m.W * 1.05, m.H * 1.05);
        this.scan.setSize(m.W, 3);
        this.drawBrackets(m);
        this.title.setPosition(m.W / 2, Math.max(46, m.H * 0.1));
        this.sub.setPosition(m.W / 2, this.title.y + 30);
        this.title.setFontSize(clamp(m.W * 0.05, 18, 30));
        this.cards.me.place(m.meX, m.cy, m.cardW, m.cardH);
        this.cards.opp.place(m.oppX, m.cy, m.cardW, m.cardH);
        this.vs.setPosition(m.W / 2, m.cy).setData('size', Math.min(m.cardW * 0.95, 190));
        if (!this.vs.getData('shown')) this.vs.setDisplaySize(0, 0); else this.vs.setDisplaySize(this.vs.getData('size'), this.vs.getData('size'));
        this.pot.place(m.W / 2, m.potY, m.cardW);
        this.restartAmbient(m);
    }

    resize() { this.relayout(); }

    /* ───────────────────────── static scenery ───────────────────────── */

    buildBackground() {
        const { width, height } = this.scale;
        this.bg = this.add.image(width / 2, height / 2, 'background').setDepth(-10);
        this.shade = this.add.rectangle(0, 0, width, height, COLORS.ink, 0.58).setOrigin(0).setDepth(-9);
        // a slow scan line sweeping the screen
        this.scan = this.add.rectangle(0, 0, width, 3, COLORS.cyan, 0.1).setOrigin(0).setDepth(-8).setBlendMode(Phaser.BlendModes.ADD);
        this.tweens.add({ targets: this.scan, y: height, duration: 5200, repeat: -1, ease: 'Linear' });
        this.vignette = this.add.image(width / 2, height / 2, 'fx-vignette').setDepth(90);
        this.brackets = this.add.graphics().setDepth(91);
    }

    /** Drifting neon dust. Re-created on resize because its spawn range depends on the width. */
    restartAmbient(m) {
        if (this.dust) this.dust.destroy();
        if (reducedMotion()) return;
        this.dust = this.add.particles(0, 0, 'fx-dot', {
            x: { min: 0, max: m.W }, y: m.H + 10,
            lifespan: 7000, speedY: { min: -70, max: -25 }, speedX: { min: -12, max: 12 },
            scale: { start: 0.12, end: 0.02 }, alpha: { start: 0, end: 0.7, ease: 'Sine.easeOut' },
            tint: [COLORS.cyan, COLORS.magenta, COLORS.violet], blendMode: 'ADD',
            frequency: 150 / this.fx, quantity: 1,
        }).setDepth(-7);
    }

    drawBrackets(m) {
        const g = this.brackets.clear();
        const pad = 14, len = Math.min(46, m.W * 0.09);
        g.lineStyle(2, COLORS.cyan, 0.8);
        const corner = (x, y, sx, sy) => { g.beginPath(); g.moveTo(x, y + sy * len); g.lineTo(x, y); g.lineTo(x + sx * len, y); g.strokePath(); };
        corner(pad, pad, 1, 1); corner(m.W - pad, pad, -1, 1); corner(pad, m.H - pad, 1, -1); corner(m.W - pad, m.H - pad, -1, -1);
    }

    /* ───────────────────────── title ───────────────────────── */

    buildTitle() {
        this.title = this.add.text(0, 0, '', {
            fontFamily: FONT, fontStyle: '800', fontSize: '26px', color: '#ffffff', letterSpacing: 4, align: 'center',
        }).setOrigin(0.5).setDepth(20).setShadow(0, 0, css(COLORS.magenta), 16, true, true);
        this.sub = this.add.text(0, 0, '', {
            fontFamily: FONT, fontStyle: '600', fontSize: '14px', color: '#c9b8ff', letterSpacing: 2, align: 'center',
        }).setOrigin(0.5).setDepth(20);
    }

    /** `pop` = punchy entrance, `dots` = animated "..." */
    setTitle(text, { pop = false, dots = false } = {}) {
        if (!this.alive) return;
        if (this.dotsTimer) { this.dotsTimer.remove(false); this.dotsTimer = null; }
        this.title.setText(text);
        if (dots) {
            let n = 0;
            this.dotsTimer = this.time.addEvent({
                delay: 420, loop: true,
                callback: () => { n = (n + 1) % 4; this.title.setText(text + '.'.repeat(n)); },
            });
        }
        if (pop) {
            this.tweens.killTweensOf(this.title);
            this.title.setScale(1.45).setAlpha(0);
            this.tweens.add({ targets: this.title, scale: 1, alpha: 1, duration: 320, ease: 'Back.easeOut' });
            if (!reducedMotion()) {
                // short neon flicker
                this.tweens.add({
                    targets: this.title, alpha: { from: 0.35, to: 1 }, duration: 70, yoyo: true, repeat: 3, delay: 320,
                    onComplete: () => this.title.setAlpha(1),    // yoyo ends on the "from" value: always finish fully lit
                });
            }
        }
    }

    setSub(text) { if (this.alive) this.sub.setText(text); }

    /* ───────────────────────── player cards ───────────────────────── */

    buildCard(key, { color, tag }) {
        const scene = this;
        const root = this.add.container(0, 0).setDepth(10).setAlpha(0);
        const glow = this.add.image(0, 0, 'fx-dot').setTint(color).setAlpha(0.28).setBlendMode(Phaser.BlendModes.ADD);
        const panel = this.add.graphics();
        const ring = this.add.graphics();
        const avatar = this.add.image(0, 0, 'avatar-circle').setVisible(false);
        const radarBase = this.add.graphics();
        const radar = this.add.graphics();
        const question = this.add.text(0, 0, '?', { fontFamily: FONT, fontStyle: '800', fontSize: '48px', color: css(color) }).setOrigin(0.5).setAlpha(0.8);
        const tagBg = this.add.graphics();
        const tagText = this.add.text(0, 0, tag, { fontFamily: FONT, fontStyle: '800', fontSize: '11px', color: '#0b0220', letterSpacing: 2 }).setOrigin(0.5);
        const name = this.add.text(0, 0, key === 'me' ? '' : 'SEARCHING', { fontFamily: FONT, fontStyle: '800', fontSize: '18px', color: '#ffffff', letterSpacing: 1, align: 'center' }).setOrigin(0.5);
        const feeIcon = this.add.sprite(0, 0, 'fx-coin', 0).setAlpha(0);
        const feeText = this.add.text(0, 0, '', { fontFamily: FONT, fontStyle: '800', fontSize: '18px', color: css(COLORS.gold) }).setOrigin(0, 0.5).setAlpha(0);
        const flash = this.add.rectangle(0, 0, 10, 10, 0xffffff, 0).setBlendMode(Phaser.BlendModes.ADD);
        root.add([glow, panel, ring, radarBase, radar, avatar, question, tagBg, tagText, name, feeIcon, feeText, flash]);

        const card = {
            key, root, color, w: 0, h: 0, filled: key === 'me' ? false : false, ringTween: null, radarTween: null,

            place(x, y, w, h) {
                card.w = w; card.h = h;
                root.setPosition(x, y);
                glow.setDisplaySize(w * 1.9, h * 1.6);
                panel.clear();
                const pts = chamfer(-w / 2, -h / 2, w, h, Math.max(12, w * 0.09));
                panel.fillStyle(0x140a33, 0.9); panel.fillPoints(pts, true);
                panel.fillStyle(color, 0.07); panel.fillRect(-w / 2 + 2, -h / 2 + 2, w - 4, h * 0.38);
                panel.lineStyle(2, color, 1); panel.strokePoints(pts, true);
                panel.lineStyle(1, 0xffffff, 0.12); panel.lineBetween(-w / 2 + 14, -h / 2 + h * 0.4, w / 2 - 14, -h / 2 + h * 0.4);

                const ay = -h * 0.1, ar = w * 0.27;
                avatar.setPosition(0, ay).setDisplaySize(ar * 2 - 10, ar * 2 - 10);
                question.setPosition(0, ay).setFontSize(Math.round(ar * 0.9));
                ring.clear().setPosition(0, ay);
                ring.lineStyle(3, color, 0.95);
                for (let i = 0; i < 12; i++) { ring.beginPath(); ring.arc(0, 0, ar + 4, i * 0.5236, i * 0.5236 + 0.34); ring.strokePath(); }
                ring.lineStyle(1, 0xffffff, 0.25); ring.strokeCircle(0, 0, ar - 2);
                radarBase.clear().setPosition(0, ay);
                radarBase.fillStyle(0x0b0220, 0.9); radarBase.fillCircle(0, 0, ar - 2);
                radarBase.lineStyle(1, color, 0.35); radarBase.strokeCircle(0, 0, ar * 0.6); radarBase.strokeCircle(0, 0, ar * 0.3);
                radar.clear().setPosition(0, ay);
                radar.fillStyle(color, 0.32); radar.slice(0, 0, ar - 3, -0.5, 0, false); radar.fillPath();
                radar.lineStyle(2, color, 0.9); radar.lineBetween(0, 0, ar - 3, 0);

                tagBg.clear();
                const tw = tagText.width + 26, th = 20;
                tagBg.fillStyle(color, 1); tagBg.fillPoints(chamfer(-tw / 2, -h / 2 - th / 2, tw, th, 6), true);
                tagText.setPosition(0, -h / 2);

                name.setPosition(0, h * 0.27);
                fit(name);
                feeIcon.setPosition(-w * 0.17, h * 0.4).setDisplaySize(w * 0.16, w * 0.16);
                feeText.setPosition(-w * 0.17 + w * 0.12, h * 0.4).setFontSize(Math.round(clamp(w * 0.1, 13, 20)));
                flash.setSize(w, h);
            },

            /** Slide in from the side. */
            enter(dir) {
                const x = root.x;
                root.setX(x + dir * 90);
                scene.tweens.add({ targets: root, x, alpha: 1, duration: 520, ease: 'Cubic.easeOut', delay: key === 'me' ? 0 : 120 });
                card.ringTween = scene.tweens.add({ targets: ring, angle: 360, duration: 9000, repeat: -1 });
                if (key === 'opp') {
                    card.radarTween = scene.tweens.add({ targets: radar, angle: 360, duration: 1800, repeat: -1 });
                    card.waitTween = scene.tweens.add({ targets: [name, question], alpha: { from: 0.45, to: 1 }, duration: 700, yoyo: true, repeat: -1 });
                } else {
                    avatar.setVisible(true); question.setVisible(false); radar.setVisible(false); radarBase.setVisible(false);
                }
            },

            /** The player is here: reveal avatar, type the name. */
            fill(playerName) {
                card.filled = true;
                if (card.radarTween) card.radarTween.stop();
                if (card.waitTween) card.waitTween.stop();
                name.setAlpha(1); question.setVisible(false); radar.setVisible(false); radarBase.setVisible(false);
                avatar.setVisible(true).setScale(0).setAlpha(1);
                scene.tweens.add({ targets: avatar, displayWidth: card.w * 0.54 - 10, displayHeight: card.w * 0.54 - 10, duration: 420, ease: 'Back.easeOut' });
                flash.setFillStyle(0xffffff, 0.8);
                scene.tweens.add({ targets: flash, fillAlpha: 0, duration: 420 });
                // type the name in
                const text = String(playerName || 'PLAYER').toUpperCase();
                name.setText('');
                let i = 0;
                scene.time.addEvent({ delay: 38, repeat: text.length - 1, callback: () => { name.setText(text.slice(0, ++i)); fit(name); } });
            },

            setName(playerName) { name.setText(String(playerName || 'PLAYER').toUpperCase()); fit(name); },

            pulse() {
                scene.tweens.add({ targets: root, scale: 1.05, duration: 160, yoyo: true, ease: 'Sine.easeOut' });
            },

            /** where the entry-fee coins start, in screen space */
            feePoint() { return { x: root.x - card.w * 0.17, y: root.y + card.h * 0.4 }; },

            showFee(text) {
                feeText.setText(text);
                scene.tweens.add({ targets: [feeIcon, feeText], alpha: 1, duration: 200 });
                feeIcon.play({ key: 'fx-coin-spin' });
                feeIcon.setScale(feeIcon.scale * 1.6);
                scene.tweens.add({ targets: feeIcon, scale: feeIcon.scale / 1.6, duration: 260, ease: 'Back.easeOut' });
                // "-200" floats up and away: the fee leaves the wallet
                const float = scene.add.text(root.x + card.w * 0.18, root.y + card.h * 0.4, text, {
                    fontFamily: FONT, fontStyle: '800', fontSize: `${Math.round(clamp(card.w * 0.14, 16, 26))}px`, color: css(COLORS.red),
                }).setOrigin(0.5).setDepth(40).setShadow(0, 0, css(COLORS.red), 10, true, true);
                scene.tweens.add({ targets: float, y: float.y + 34, alpha: 0, duration: 900, ease: 'Cubic.easeIn', onComplete: () => float.destroy() });   // falls toward the pot, away from the name
            },
        };
        // shrink long names so they never leave the card
        function fit(t) {
            const max = card.w * 0.84;
            let size = Math.round(clamp(card.w * 0.1, 13, 20));
            t.setFontSize(size);
            while (t.width > max && size > 9) t.setFontSize(--size);
        }
        this.cards[key] = card;
        return card;
    }

    /* ───────────────────────── VS + prize pool ───────────────────────── */

    buildVs() {
        this.vs = this.add.image(0, 0, 'vs').setDepth(12).setBlendMode(Phaser.BlendModes.ADD).setData('shown', false);
        this.vs.setDisplaySize(0, 0);
    }

    showVs() {
        const size = this.vs.getData('size') || 150;
        this.vs.setData('shown', true).setAlpha(1);
        this.tweens.add({
            targets: this.vs, displayWidth: size, displayHeight: size, duration: 520, ease: 'Back.easeOut',
            onComplete: () => {
                if (reducedMotion()) return;
                this.tweens.add({ targets: this.vs, alpha: { from: 1, to: 0.82 }, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
            },
        });
        const r = this.add.image(this.vs.x, this.vs.y, 'fx-ring').setDepth(11).setBlendMode(Phaser.BlendModes.ADD).setTint(COLORS.white).setScale(0.2).setAlpha(0.9);
        this.tweens.add({ targets: r, scale: 3.2, alpha: 0, duration: 700, ease: 'Cubic.easeOut', onComplete: () => r.destroy() });
    }

    buildPot() {
        const scene = this;
        const root = this.add.container(0, 0).setDepth(15).setAlpha(0).setScale(0.8);
        const halo = this.add.image(0, 0, 'fx-dot').setTint(COLORS.gold).setAlpha(0.35).setBlendMode(Phaser.BlendModes.ADD);
        const plate = this.add.graphics();
        const coin = this.add.sprite(0, 0, 'fx-coin', 0);
        const label = this.add.text(0, 0, 'PRIZE POOL', { fontFamily: FONT, fontStyle: '700', fontSize: '11px', color: '#c9b8ff', letterSpacing: 3 }).setOrigin(0.5);
        const value = this.add.text(0, 0, '0', { fontFamily: FONT, fontStyle: '800', fontSize: '28px', color: css(COLORS.gold) }).setOrigin(0.5).setShadow(0, 0, css(COLORS.gold), 12, true, true);
        root.add([halo, plate, coin, label, value]);
        this.pot = {
            root, value, coin, shown: false,
            place(x, y, cardW) {
                root.setPosition(x, y);
                const w = Math.max(170, cardW * 1.3), h = 58;
                halo.setDisplaySize(w * 1.7, h * 2.6);
                plate.clear();
                const pts = chamfer(-w / 2, -h / 2, w, h, 12);
                plate.fillStyle(0x140a33, 0.92); plate.fillPoints(pts, true);
                plate.lineStyle(2, COLORS.gold, 0.95); plate.strokePoints(pts, true);
                coin.setPosition(-w / 2 + 28, 0).setDisplaySize(36, 36);
                label.setPosition(14, -14);
                value.setPosition(14, 8);
            },
            /** screen position coins should land on */
            target() { return { x: root.x + coin.x * root.scale, y: root.y }; },
            set(v) { value.setText(formatCoins(v)); },
            show() {
                scene.pot.shown = true;
                coin.play({ key: 'fx-coin-spin' });
                scene.tweens.add({ targets: root, alpha: 1, scale: 1, duration: 380, ease: 'Back.easeOut' });
            },
            bump() {
                scene.tweens.add({ targets: root, scale: 1.07, duration: 70, yoyo: true });
                scene.tweens.add({ targets: value, scale: 1.2, duration: 70, yoyo: true });
            },
        };
    }

    /* ───────────────────────── sequence ───────────────────────── */

    /** both players are in: announce, then collect the entry fees. Runs once. */
    startSequence() {
        if (this.sequence) return this.sequence;
        this.sequence = (async () => {
            this.setSub('');
            this.setTitle('MATCH FOUND', { pop: true });
            this.showVs();
            this.cards.me.pulse(); this.cards.opp.pulse();
            getAudio(this).matchFound(); getAudio(this).setIntensity(0.62);
            await delay(this, reducedMotion() ? 500 : 1100);
            if (!this.alive) return;
            await this.collectEntryFees();
        })();
        return this.sequence;
    }

    async collectEntryFees() {
        const stake = this.stake;
        if (!stake || !(stake.entryFee > 0)) return;       // older server / free match: nothing to collect
        const { entryFee, reward } = stake;

        this.setTitle('COLLECTING ENTRY FEES', { pop: true });
        this.setSub(`ENTRY FEE ${formatCoins(entryFee)} EACH`);
        this.pot.set(0);
        this.pot.show();
        this.cards.me.showFee(formatCoins(-entryFee));
        this.cards.opp.showFee(formatCoins(-entryFee));
        await delay(this, 450);
        if (!this.alive) return;

        const count = Math.max(1, Math.round(coinBurstCount(entryFee) * (reducedMotion() ? 0.5 : 1)));
        const total = count * 2;
        let landed = 0;
        const to = this.pot.target();
        const land = (i, pos) => {
            landed++;
            this.pot.set(Math.round((reward * landed) / total));
            this.pot.bump();
            this.sparkle.explode(Math.max(2, Math.round(3 * this.fx)), pos.x, pos.y);
            sfxCoin(this, 1 + landed * 0.035);
        };
        const fly = (card, from) => flyCoins(this, { from, to, count, stagger: 95, duration: 760, size: Math.round(clamp(card.w * 0.2, 22, 38)), depth: 50, onLand: land });
        // the two players pay at the same time: the pool fills from both sides
        await Promise.all([fly(this.cards.me, this.cards.me.feePoint()), fly(this.cards.opp, this.cards.opp.feePoint())]);
        if (!this.alive) return;

        // pool is full: shockwave + the prize announcement
        this.pot.set(reward);
        const r = this.add.image(to.x, to.y, 'fx-ring').setDepth(55).setBlendMode(Phaser.BlendModes.ADD).setTint(COLORS.gold).setScale(0.2).setAlpha(1);
        this.tweens.add({ targets: r, scale: 2.4, alpha: 0, duration: 650, ease: 'Cubic.easeOut', onComplete: () => r.destroy() });
        this.sparkle.explode(Math.round(22 * this.fx), to.x, to.y);
        this.setTitle(`WINNER TAKES ${formatCoins(reward)}`, { pop: true });
        this.setSub('');
        await delay(this, reducedMotion() ? 600 : 1100);
    }

    async beginGame() {
        if (this.starting || !this.alive) return;
        this.starting = true;
        await (this.sequence || this.startSequence());
        if (!this.alive) return;
        this.setTitle('GET READY!', { pop: true });
        await delay(this, 650);
        if (!this.alive) return;
        this.cameras.main.fadeOut(220, 11, 2, 32);
        this.cameras.main.once('camerafadeoutcomplete', () => this.scene.start('Game'));
    }

    /* ───────────────────────── errors ───────────────────────── */

    showError(text, seconds = 4) {
        if (!this.alive) return;
        const m = this.metrics();
        this.setTitle('CONNECTION PROBLEM');
        this.title.setColor(css(COLORS.red));
        const box = this.add.container(m.W / 2, m.cy).setDepth(70);
        const w = Math.min(m.W - 40, 420), h = 150;
        const g = this.add.graphics();
        g.fillStyle(0x1a0a2a, 0.96); g.fillPoints(chamfer(-w / 2, -h / 2, w, h, 14), true);
        g.lineStyle(2, COLORS.red, 1); g.strokePoints(chamfer(-w / 2, -h / 2, w, h, 14), true);
        const msg = this.add.text(0, -20, text, { fontFamily: FONT, fontStyle: '600', fontSize: '16px', color: '#ffffff', align: 'center', wordWrap: { width: w - 40 } }).setOrigin(0.5);
        const back = this.add.text(0, 42, '', { fontFamily: FONT, fontStyle: '700', fontSize: '13px', color: '#c9b8ff', letterSpacing: 2 }).setOrigin(0.5);
        box.add([g, msg, back]);
        box.setAlpha(0);
        this.tweens.add({ targets: box, alpha: 1, duration: 250 });
        let left = seconds;
        back.setText(`RETURNING TO LOBBY IN ${left}`);
        this.time.addEvent({
            delay: 1000, repeat: seconds - 1,
            callback: () => { left--; if (left <= 0) window.location.href = '/'; else back.setText(`RETURNING TO LOBBY IN ${left}`); },
        });
    }

    /* ───────────────────────── network ───────────────────────── */

    /** `players[0]` is always me and `players[1]` the opponent (the Game scene relies on it). Repeats are ignored. */
    addPlayer(playerData, slot) {
        const card = this.cards[slot];
        if (!card || card.filled) return false;
        this.players[slot === 'me' ? 0 : 1] = { id: playerData.id, name: playerData.name, isHost: playerData.isHost };
        card.fill(playerData.name);
        return true;
    }

    registerListeners() {
        const live = (fn) => (...a) => { if (this.alive) fn(...a); };

        Network.addMessageListener('pong', () => { });
        Network.addMessageListener('Player_Data', () => { });

        Network.addMessageListener('pre_player_join', live((player) => {
            if (player.stake) this.stake = player.stake;
            this.addPlayer(player, 'me');
        }));

        Network.addMessageListener('player_join', live((player) => {
            if (player.stake) this.stake = player.stake;
            if (this.addPlayer(player, 'opp')) this.startSequence();
            Network.sendMessage('ready', { message: player.name + ' is Ready!' });
        }));

        Network.addMessageListener('ready', live(() => {
            this.readyReceived = true;
            this.beginGame();
        }));

        // Re-joined a match that is already running (page refresh / connection loss): rebuild the Game scene.
        Network.addMessageListener('rejoin', live((state) => {
            this.scene.start('Game', { rejoin: state });
        }));

        // The opponent never showed up: nothing was played, nothing was charged.
        Network.addMessageListener('match_cancelled', live((m) => {
            Network.markFinished();
            this.showError(m.message);
        }));

        Network.addMessageListener('__connection_lost', live(() => this.setSub('Connection lost. Reconnecting...')));
        Network.addMessageListener('__reconnecting', live(({ attempt }) => this.setSub(`Reconnecting... (attempt ${attempt})`)));
        Network.addMessageListener('__reconnected', live(() => this.setSub('')));
        Network.addMessageListener('__reconnect_failed', live(() => this.showError('Could not reconnect to the match.')));

        Network.addMessageListener('__playground_message_types', () => { });
    }
}

export default PlayerJoinScene;
