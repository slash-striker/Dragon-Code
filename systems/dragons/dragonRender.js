/*
 * DRAGON HATCHERY — procedural art.
 *
 * Everything is drawn with canvas primitives rather than emoji glyphs, because
 * colour-emoji rendering is unreliable across hosts (a missing emoji font
 * turns a dragon into a tofu box). Each card is animated frame by frame during
 * the hatch sequence.
 *
 * Entry points:
 *   • renderEggFrame()    — one frame of the crack-open animation (16 frames)
 *   • renderEggCard()     — compact egg card for the incubator panel
 *   • renderDragonCard()  — the final, permanent dragon card
 *
 * All return a discord.js AttachmentBuilder, or null when @napi-rs/canvas is
 * unavailable — callers must fall back to plain text.
 */
const { AttachmentBuilder } = require('discord.js');

let createCanvas = null;
let canvasLoadAttempted = false;

function ensureCanvas() {
    if (!canvasLoadAttempted) {
        canvasLoadAttempted = true;
        try {
            ({ createCanvas } = require('@napi-rs/canvas'));
        } catch (error) {
            createCanvas = null;
        }
    }
    return typeof createCanvas === 'function';
}

const WIDTH = 900;
const HEIGHT = 460;

// The only two dragon types: Light side and Dark side.
const SIDE_PALETTE = {
    good: { core: '#8be9ff', edge: '#1d7bff', aura: '#00d4ff', accent: '#c9f7ff', label: 'LIGHT SIDE' },
    evil: { core: '#ff9aa8', edge: '#c81d4a', aura: '#ff2d6f', accent: '#ffd6de', label: 'DARK SIDE' }
};

function paletteFor(side) {
    return SIDE_PALETTE[side === 'evil' ? 'evil' : 'good'];
}

function hexToRgba(hex, alpha) {
    const clean = String(hex || '#ffffff').replace('#', '');
    const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
    const num = parseInt(full, 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

function rarityHex(color) {
    return `#${Number(color || 0x8fa1b3).toString(16).padStart(6, '0')}`;
}

/* Deterministic pseudo-random so every frame looks alive but reproducible. */
function seeded(seed) {
    let value = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return value - Math.floor(value);
}

// ==================================================
// BACKDROP + EFFECTS
// ==================================================
function drawBackdrop(ctx, { aura, glow = 1, shake = 0, tint = null }) {
    ctx.fillStyle = '#05060d';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    const gradient = ctx.createRadialGradient(
        WIDTH / 2 + shake, HEIGHT / 2, 20,
        WIDTH / 2, HEIGHT / 2, WIDTH * 0.74
    );
    gradient.addColorStop(0, hexToRgba(tint || aura, 0.38 * Math.min(2.4, glow)));
    gradient.addColorStop(0.45, hexToRgba(aura, 0.12 * Math.min(2.4, glow)));
    gradient.addColorStop(1, 'rgba(5, 6, 13, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    // Neon grid — the house style used by the rest of the bot's cards.
    ctx.strokeStyle = hexToRgba(aura, 0.08);
    ctx.lineWidth = 1;
    for (let x = 0; x <= WIDTH; x += 45) {
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, HEIGHT);
        ctx.stroke();
    }
    for (let y = 0; y <= HEIGHT; y += 45) {
        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(WIDTH, y + 0.5);
        ctx.stroke();
    }

    // Slow horizon glow at the bottom.
    const floor = ctx.createLinearGradient(0, HEIGHT - 120, 0, HEIGHT);
    floor.addColorStop(0, hexToRgba(aura, 0));
    floor.addColorStop(1, hexToRgba(aura, 0.16 * Math.min(2, glow)));
    ctx.fillStyle = floor;
    ctx.fillRect(0, HEIGHT - 120, WIDTH, 120);

    ctx.strokeStyle = hexToRgba(aura, 0.55 * Math.min(2, glow));
    ctx.lineWidth = 3;
    ctx.strokeRect(14.5, 14.5, WIDTH - 29, HEIGHT - 29);
    ctx.strokeStyle = hexToRgba(aura, 0.22);
    ctx.lineWidth = 1;
    ctx.strokeRect(24.5, 24.5, WIDTH - 49, HEIGHT - 49);

    // Corner brackets.
    ctx.strokeStyle = hexToRgba(aura, 0.8);
    ctx.lineWidth = 3;
    for (const [cx, cy, dx, dy] of [[26, 26, 1, 1], [WIDTH - 26, 26, -1, 1], [26, HEIGHT - 26, 1, -1], [WIDTH - 26, HEIGHT - 26, -1, -1]]) {
        ctx.beginPath();
        ctx.moveTo(cx + dx * 26, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + dy * 26);
        ctx.stroke();
    }
}

/* Rotating light beams that pour out of the egg. */
function drawEnergyBeams(ctx, cx, cy, { aura, accent, intensity = 0, seed = 0, rays = 14 }) {
    if (intensity <= 0) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(seed * 0.35);
    for (let i = 0; i < rays; i += 1) {
        const angle = (i / rays) * Math.PI * 2;
        const length = 170 + seeded(seed + i * 3.7) * 240;
        const width = 4 + seeded(seed + i * 1.3) * 10;
        ctx.save();
        ctx.rotate(angle);
        const beam = ctx.createLinearGradient(0, 0, length, 0);
        beam.addColorStop(0, hexToRgba(accent, 0.5 * intensity));
        beam.addColorStop(1, hexToRgba(aura, 0));
        ctx.fillStyle = beam;
        ctx.beginPath();
        ctx.moveTo(0, -width / 2);
        ctx.lineTo(length, 0);
        ctx.lineTo(0, width / 2);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    }
    ctx.restore();
}

/* Expanding shockwave ring (0..1 progress). */
function drawShockwave(ctx, cx, cy, { aura, accent, progress = 0 }) {
    if (progress <= 0) return;
    const radius = 70 + progress * 330;
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - progress * 0.75);
    for (const [extra, width] of [[0, 10], [16, 4]]) {
        ctx.beginPath();
        ctx.arc(cx, cy, radius + extra, 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(extra ? accent : aura, 0.75);
        ctx.lineWidth = width;
        ctx.shadowColor = aura;
        ctx.shadowBlur = 26;
        ctx.stroke();
    }
    ctx.restore();
}

/* Drifting sparks around the card. */
function drawParticles(ctx, { aura, accent, amount = 0.5, seed = 0, count = 34, cx = WIDTH / 2, cy = HEIGHT / 2 }) {
    if (amount <= 0) return;
    ctx.save();
    for (let i = 0; i < count; i += 1) {
        const angle = seeded(seed + i * 2.1) * Math.PI * 2;
        const dist = 90 + seeded(seed + i * 5.3) * 300;
        const drift = seeded(seed + i) * 40;
        const x = cx + Math.cos(angle) * dist;
        const y = cy + Math.sin(angle) * dist - drift;
        const radius = 1.6 + seeded(seed + i * 9.1) * 3.4;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(i % 3 === 0 ? accent : aura, (0.25 + seeded(seed + i * 4.4) * 0.55) * amount);
        ctx.shadowColor = aura;
        ctx.shadowBlur = 14;
        ctx.fill();
    }
    ctx.restore();
}

function drawBar(ctx, x, y, w, h, pct, color, label, valueText) {
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(x, y, w, h);
    const clamped = Math.max(0, Math.min(1, pct));
    const filled = clamped * w;
    if (filled > 0) {
        const grad = ctx.createLinearGradient(x, y, x + w, y);
        grad.addColorStop(0, color);
        grad.addColorStop(1, '#ffffff');
        ctx.save();
        ctx.shadowColor = color;
        ctx.shadowBlur = 12;
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, filled, h);
        ctx.restore();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    if (label) {
        ctx.fillStyle = 'rgba(255,255,255,0.72)';
        ctx.font = '600 15px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(label, x, y - 7);
    }
    if (valueText) {
        ctx.textAlign = 'right';
        ctx.fillStyle = '#ffffff';
        ctx.font = '600 15px sans-serif';
        ctx.fillText(valueText, x + w, y - 7);
    }
    ctx.textAlign = 'left';
}

// ==================================================
// DRAGON SIGIL (head + wings + glow)
// ==================================================
/*
 * `open` (0..1) opens the jaw, `glow` scales the aura, `flap` (0..1) moves
 * the wings, `tilt` rotates the head slightly.
 */
function drawSigil(ctx, cx, cy, size, { side = 'good', aura = '#00d4ff', open = 1, glow = 1, flap = 0.5, tilt = 0 }) {
    const palette = paletteFor(side);
    const s = size;
    const isDark = side === 'evil';

    // Aura rings
    for (let i = 3; i >= 1; i -= 1) {
        ctx.beginPath();
        ctx.arc(cx, cy, s * (0.52 + i * 0.13), 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(palette.aura, 0.12 * Math.min(2, glow) * (1 - (i - 1) * 0.22));
        ctx.lineWidth = 2 + i * 3;
        ctx.stroke();
    }

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(tilt);
    ctx.shadowColor = palette.aura;
    ctx.shadowBlur = 30 * Math.min(2, glow);

    // ---- Wings ----
    if (isDark) {
        // Jagged bat-style wings that beat with `flap`.
        for (const dir of [-1, 1]) {
            const lift = (flap - 0.5) * s * 0.34;
            ctx.beginPath();
            ctx.moveTo(dir * s * 0.2, -s * 0.1);
            ctx.lineTo(dir * s * 0.96, -s * (0.62 + lift / s));
            ctx.lineTo(dir * s * 0.74, -s * (0.18 + lift / s));
            ctx.lineTo(dir * s * 0.88, s * (0.06 + lift / s));
            ctx.lineTo(dir * s * 0.6, s * 0.02);
            ctx.lineTo(dir * s * 0.66, s * 0.3);
            ctx.lineTo(dir * s * 0.24, s * 0.16);
            ctx.closePath();
            const wingGradient = ctx.createLinearGradient(dir * s * 0.2, 0, dir * s * 0.95, 0);
            wingGradient.addColorStop(0, hexToRgba(palette.edge, 0.92));
            wingGradient.addColorStop(1, hexToRgba(palette.core, 0.34));
            ctx.fillStyle = wingGradient;
            ctx.fill();
            ctx.strokeStyle = hexToRgba(palette.core, 0.5);
            ctx.lineWidth = 2;
            ctx.stroke();
            // Wing bones
            ctx.strokeStyle = hexToRgba(palette.accent, 0.55);
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(dir * s * 0.24, -s * 0.08);
            ctx.lineTo(dir * s * 0.84, -s * (0.48 + lift / s));
            ctx.stroke();
        }
    } else {
        // Swept feathered wings that rise with `flap`.
        for (const dir of [-1, 1]) {
            const lift = (flap - 0.5) * s * 0.3;
            ctx.beginPath();
            ctx.moveTo(dir * s * 0.2, -s * 0.08);
            ctx.quadraticCurveTo(dir * s * 0.88, -s * (0.9 + lift / s), dir * s * 0.94, -s * (0.06 + lift / s * 0.5));
            ctx.quadraticCurveTo(dir * s * 0.8, s * 0.3, dir * s * 0.24, s * 0.18);
            ctx.closePath();
            const wingGradient = ctx.createLinearGradient(dir * s * 0.2, -s * 0.4, dir * s * 0.95, s * 0.2);
            wingGradient.addColorStop(0, hexToRgba(palette.edge, 0.82));
            wingGradient.addColorStop(0.65, hexToRgba(palette.core, 0.42));
            wingGradient.addColorStop(1, hexToRgba(palette.accent, 0.2));
            ctx.fillStyle = wingGradient;
            ctx.fill();
            ctx.strokeStyle = hexToRgba(palette.core, 0.7);
            ctx.lineWidth = 2;
            ctx.stroke();
            // Feather ribs
            ctx.strokeStyle = hexToRgba(palette.accent, 0.45);
            ctx.lineWidth = 1.5;
            for (let i = 0; i < 3; i += 1) {
                ctx.beginPath();
                ctx.moveTo(dir * s * 0.26, s * (0.02 + i * 0.05));
                ctx.quadraticCurveTo(
                    dir * s * (0.62 + i * 0.05), -s * (0.42 - i * 0.08) + lift * 0.5,
                    dir * s * (0.84 - i * 0.07), -s * (0.2 - i * 0.12) + lift * 0.4
                );
                ctx.stroke();
            }
        }
    }

    // ---- Horns / crest ----
    for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(dir * s * 0.2, -s * 0.3);
        ctx.lineTo(dir * s * (isDark ? 0.56 : 0.5), -s * (isDark ? 0.98 : 0.9));
        ctx.lineTo(dir * s * 0.1, -s * 0.56);
        ctx.closePath();
        ctx.fillStyle = hexToRgba(palette.accent, 0.94);
        ctx.fill();
    }
    if (!isDark) {
        // Light side crest gem.
        ctx.beginPath();
        ctx.arc(0, -s * 0.52, s * 0.09, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(palette.accent, 0.9);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(palette.core, 0.9);
        ctx.lineWidth = 2;
        ctx.stroke();
    }

    // ---- Head ----
    const headGradient = ctx.createLinearGradient(-s * 0.44, -s * 0.4, s * 0.44, s * 0.4);
    headGradient.addColorStop(0, hexToRgba(palette.core, 0.9));
    headGradient.addColorStop(0.5, hexToRgba(palette.edge, 0.96));
    headGradient.addColorStop(1, hexToRgba(palette.edge, 0.72));
    ctx.beginPath();
    ctx.ellipse(0, 0, s * 0.44, s * 0.4, 0, 0, Math.PI * 2);
    ctx.fillStyle = headGradient;
    ctx.fill();
    ctx.strokeStyle = palette.core;
    ctx.lineWidth = 3;
    ctx.stroke();

    // Cheek spikes (dark side)
    if (isDark) {
        for (const dir of [-1, 1]) {
            ctx.beginPath();
            ctx.moveTo(dir * s * 0.38, s * 0.02);
            ctx.lineTo(dir * s * 0.58, s * 0.1);
            ctx.lineTo(dir * s * 0.34, s * 0.2);
            ctx.closePath();
            ctx.fillStyle = hexToRgba(palette.accent, 0.8);
            ctx.fill();
        }
    }

    // Scale markings
    ctx.strokeStyle = hexToRgba(palette.accent, 0.28);
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 3; i += 1) {
        ctx.beginPath();
        ctx.arc(0, -s * 0.12 - i * s * 0.07, s * (0.3 - i * 0.07), Math.PI * 1.1, Math.PI * 1.9);
        ctx.stroke();
    }

    // Snout
    ctx.beginPath();
    ctx.moveTo(-s * 0.26, s * 0.16);
    ctx.quadraticCurveTo(0, s * 0.76, s * 0.26, s * 0.16);
    ctx.quadraticCurveTo(0, s * 0.34, -s * 0.26, s * 0.16);
    ctx.closePath();
    ctx.fillStyle = hexToRgba(palette.core, 0.55);
    ctx.fill();

    // Nostrils
    for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(dir * s * 0.09, s * 0.38, s * 0.024, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(5,6,13,0.75)';
        ctx.fill();
    }

    // Jaw gap — widens as `open` rises
    const gap = s * (0.04 + 0.17 * Math.max(0, Math.min(1, open)));
    ctx.fillStyle = '#05060d';
    ctx.beginPath();
    ctx.ellipse(0, s * 0.36 + gap / 2, s * 0.24, gap / 2 + s * 0.03, 0, 0, Math.PI * 2);
    ctx.fill();

    // Inner fire in the mouth
    const mouthGlow = ctx.createRadialGradient(0, s * 0.36 + gap / 2, 1, 0, s * 0.36 + gap / 2, s * 0.3);
    mouthGlow.addColorStop(0, hexToRgba(palette.accent, 0.85 * open));
    mouthGlow.addColorStop(1, hexToRgba(palette.aura, 0));
    ctx.fillStyle = mouthGlow;
    ctx.beginPath();
    ctx.ellipse(0, s * 0.36 + gap / 2, s * 0.24, gap / 2 + s * 0.06, 0, 0, Math.PI * 2);
    ctx.fill();

    // Fangs
    ctx.fillStyle = '#ffffff';
    for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(dir * s * 0.2, s * 0.16);
        ctx.lineTo(dir * s * 0.14, s * 0.16 + gap + s * 0.1);
        ctx.lineTo(dir * s * 0.08, s * 0.16);
        ctx.closePath();
        ctx.fill();
    }
    // Lower fangs
    for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(dir * s * 0.16, s * 0.34 + gap);
        ctx.lineTo(dir * s * 0.11, s * 0.34 + gap - s * 0.07);
        ctx.lineTo(dir * s * 0.06, s * 0.34 + gap);
        ctx.closePath();
        ctx.fill();
    }

    // Eyes — bright with `open`, slit pupils for dark side.
    for (const dir of [-1, 1]) {
        const ex = dir * s * 0.2;
        const ey = -s * 0.1;
        const eyeGlow = ctx.createRadialGradient(ex, ey, 1, ex, ey, s * 0.16);
        eyeGlow.addColorStop(0, hexToRgba(palette.accent, 1));
        eyeGlow.addColorStop(1, hexToRgba(palette.aura, 0));
        ctx.fillStyle = eyeGlow;
        ctx.beginPath();
        ctx.arc(ex, ey, s * 0.16, 0, Math.PI * 2);
        ctx.fill();

        ctx.beginPath();
        ctx.ellipse(ex, ey, s * (isDark ? 0.07 : 0.075), s * (isDark ? 0.045 : 0.075), isDark ? dir * 0.3 : 0, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(palette.accent, 0.45 + 0.55 * Math.min(1, glow));
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(ex, ey, s * (isDark ? 0.02 : 0.03), s * (isDark ? 0.036 : 0.03), 0, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
    }

    ctx.restore();
}

// ==================================================
// EGG SIGIL (cracking, splitting shell, inner light)
// ==================================================
function eggCrackPaths() {
    return [
        [[-0.30, -0.34], [-0.08, -0.10], [-0.22, 0.08], [0.04, 0.26]],
        [[0.30, -0.38], [0.10, -0.10], [0.28, 0.04], [0.04, 0.3]],
        [[-0.34, 0.22], [-0.08, 0.36], [0.12, 0.16]],
        [[0.36, 0.24], [0.14, 0.42], [-0.06, 0.54]],
        [[-0.26, -0.56], [-0.02, -0.42], [-0.18, -0.24]],
        [[0.22, -0.58], [0.04, -0.4], [0.2, -0.22]]
    ];
}

function drawEggSigil(ctx, cx, cy, size, { side = 'good', crack = 0, glow = 1, sparks = 0, tilt = 0, wobble = 0 }) {
    const palette = paletteFor(side);
    const t = Math.max(0, Math.min(1, crack));

    ctx.save();
    ctx.translate(cx + wobble, cy);
    ctx.rotate(tilt);
    ctx.shadowColor = palette.aura;
    ctx.shadowBlur = 34 * Math.min(2.2, glow);

    // Aura rings
    for (let i = 3; i >= 1; i -= 1) {
        ctx.beginPath();
        ctx.arc(0, 0, size * (0.62 + i * 0.14), 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(palette.aura, 0.10 * Math.min(2, glow) * (1 + t * 0.8));
        ctx.lineWidth = 2 + i * 3;
        ctx.stroke();
    }

    // Inner light core (shines through the cracks)
    const coreGlow = ctx.createRadialGradient(0, 0, 2, 0, 0, size * 0.62);
    coreGlow.addColorStop(0, hexToRgba('#ffffff', 0.9 * t));
    coreGlow.addColorStop(0.4, hexToRgba(palette.accent, 0.7 * t));
    coreGlow.addColorStop(1, hexToRgba(palette.aura, 0));
    ctx.fillStyle = coreGlow;
    ctx.beginPath();
    ctx.ellipse(0, 0, size * 0.48, size * 0.64, 0, 0, Math.PI * 2);
    ctx.fill();

    /* Shell shell path = ellipse; when crack is high it splits into two halves
     * along a jagged equator and lifts apart. */
    const split = Math.max(0, t - 0.72) / 0.28; // 0 until 72% crack
    const lift = split * size * 0.42;
    const rx = size * 0.48;
    const ry = size * 0.64;

    const drawHalf = (top, offset) => {
        ctx.save();
        ctx.translate(0, top ? -offset : offset);
        ctx.beginPath();
        if (top) {
            ctx.ellipse(0, 0, rx, ry, 0, Math.PI, Math.PI * 2);
            // jagged equator back
            ctx.lineTo(rx * 0.6, -ry * 0.06);
            ctx.lineTo(rx * 0.3, ry * 0.05);
            ctx.lineTo(0, -ry * 0.05);
            ctx.lineTo(-rx * 0.34, ry * 0.06);
            ctx.lineTo(-rx * 0.66, -ry * 0.04);
        } else {
            ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI);
            ctx.lineTo(-rx * 0.66, -ry * 0.04);
            ctx.lineTo(-rx * 0.34, ry * 0.06);
            ctx.lineTo(0, -ry * 0.05);
            ctx.lineTo(rx * 0.3, ry * 0.05);
            ctx.lineTo(rx * 0.6, -ry * 0.06);
        }
        ctx.closePath();
        const shell = ctx.createLinearGradient(-rx, -ry, rx, ry);
        shell.addColorStop(0, hexToRgba(palette.edge, 0.86));
        shell.addColorStop(0.55, hexToRgba(palette.edge, 0.5));
        shell.addColorStop(1, hexToRgba(palette.core, 0.42));
        ctx.fillStyle = shell;
        ctx.fill();
        ctx.strokeStyle = hexToRgba(palette.core, 0.9);
        ctx.lineWidth = 3;
        ctx.stroke();

        // Shell spots
        ctx.fillStyle = hexToRgba(palette.accent, 0.22);
        const spots = top
            ? [[-0.2, -0.34, 0.1], [0.18, -0.42, 0.08], [0.05, -0.2, 0.07], [-0.3, -0.12, 0.06]]
            : [[-0.18, 0.34, 0.09], [0.2, 0.26, 0.08], [0.02, 0.46, 0.06], [0.26, 0.12, 0.05]];
        for (const [sx, sy, r] of spots) {
            ctx.beginPath();
            ctx.arc(sx * size, sy * size, r * size, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
    };

    if (split > 0) {
        // Glowing hollow between the halves
        const cavity = ctx.createRadialGradient(0, 0, 2, 0, 0, size * 0.5);
        cavity.addColorStop(0, hexToRgba('#ffffff', 0.95));
        cavity.addColorStop(0.5, hexToRgba(palette.accent, 0.6));
        cavity.addColorStop(1, hexToRgba(palette.aura, 0));
        ctx.fillStyle = cavity;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx * 0.95, ry * 0.5, 0, 0, Math.PI * 2);
        ctx.fill();
        drawHalf(true, lift);
        drawHalf(false, lift * 0.8);
        // Shell shards flying free
        ctx.fillStyle = hexToRgba(palette.core, 0.85);
        for (let i = 0; i < 5; i += 1) {
            const angle = -Math.PI / 2 + (i - 2) * 0.5 + seeded(i * 3.1) * 0.2;
            const dist = size * (0.75 + split * (0.4 + seeded(i) * 0.35));
            const sx = Math.cos(angle) * dist;
            const sy = Math.sin(angle) * dist * 0.9;
            const shard = size * (0.03 + seeded(i * 5.7) * 0.035);
            ctx.beginPath();
            ctx.moveTo(sx, sy - shard);
            ctx.lineTo(sx + shard, sy + shard * 0.7);
            ctx.lineTo(sx - shard * 0.8, sy + shard);
            ctx.closePath();
            ctx.fill();
        }
    } else {
        drawHalf(true, 0);
        drawHalf(false, 0);
    }

    // Cracks grow with progress
    const cracks = eggCrackPaths();
    const visible = Math.round(t * cracks.length);
    ctx.strokeStyle = hexToRgba(palette.accent, 0.95);
    ctx.lineWidth = 3;
    ctx.shadowBlur = 18 * glow;
    for (let i = 0; i < visible; i += 1) {
        const path = cracks[i];
        ctx.beginPath();
        const topShift = split > 0 && i < 2 ? -lift : split > 0 ? lift * 0.5 : 0;
        path.forEach(([px, py], index) => {
            const x = px * size;
            const y = py * size + topShift;
            if (index === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();
    }

    // Sparks at the end of the sequence
    const count = Math.round(sparks * 22);
    for (let i = 0; i < count; i += 1) {
        const angle = (i / 22) * Math.PI * 2 + seeded(i * 1.7) * 0.4;
        const radius = size * (0.9 + seeded(i * 2.3) * 0.7);
        ctx.beginPath();
        ctx.arc(Math.cos(angle) * radius, Math.sin(angle) * radius, 2 + (i % 3), 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(i % 2 ? palette.accent : palette.aura, 0.4 + 0.55 * sparks);
        ctx.fill();
    }

    ctx.restore();
}

/*
 * Canvas fonts on the host have no colour-emoji or dingbat glyphs, so every
 * character drawn on an image goes through this ASCII map first. That keeps
 * captions and trait names readable instead of turning into tofu boxes.
 */
const CANVAS_GLYPHS = {
    '✦': '*', '✧': '*', '░': '#', '▒': '#', '▓': '#',
    '—': '-', '–': '-', '·': '-', '•': '-', '…': '...',
    '’': "'", '‘': "'", '“': '"', '”': '"', '×': 'x'
};

function canvasSafeText(value) {
    let out = String(value ?? '');
    for (const [glyph, ascii] of Object.entries(CANVAS_GLYPHS)) {
        out = out.split(glyph).join(ascii);
    }
    // Drop any remaining emoji / pictographs (outside basic Latin + punctuation).
    return out.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '').replace(/\s{2,}/g, ' ').trim();
}

function drawText(ctx, text, x, y, { size = 28, weight = '700', color = '#ffffff', align = 'left', maxWidth = null } = {}) {
    ctx.font = `${weight} ${size}px sans-serif`;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    const clean = canvasSafeText(text);
    if (maxWidth) ctx.fillText(clean, x, y, maxWidth);
    else ctx.fillText(clean, x, y);
    ctx.textAlign = 'left';
}

// ==================================================
// HATCH ANIMATION
// ==================================================
/*
 * 16 frames of escalating tension. `crack` ramps 0 → 1, the shell lifts and
 * splits, beams and shockwaves pulse, and the last frames flash.
 */
const HATCH_FRAMES = [
    { crack: 0.00, glow: 0.32, sparks: 0.00, shake: 0, beams: 0.00, ring: 0.00, flash: 0.00, tilt: 0.00, wobble: 0, caption: 'The egg is still.\n_Too still._' },
    { crack: 0.00, glow: 0.48, sparks: 0.00, shake: 2, beams: 0.00, ring: 0.00, flash: 0.00, tilt: -0.04, wobble: 2, caption: 'Something shifts inside.' },
    { crack: 0.12, glow: 0.62, sparks: 0.00, shake: 3, beams: 0.00, ring: 0.00, flash: 0.00, tilt: 0.05, wobble: -3, caption: 'A hairline crack splits the shell.' },
    { crack: 0.20, glow: 0.78, sparks: 0.00, shake: 5, beams: 0.10, ring: 0.00, flash: 0.00, tilt: -0.06, wobble: 3, caption: 'The shell is *hot* to look at.' },
    { crack: 0.28, glow: 0.92, sparks: 0.00, shake: 4, beams: 0.22, ring: 0.12, flash: 0.00, tilt: 0.05, wobble: -4, caption: 'Light bleeds through the cracks.' },
    { crack: 0.36, glow: 1.02, sparks: 0.00, shake: 7, beams: 0.34, ring: 0.00, flash: 0.00, tilt: -0.06, wobble: 4, caption: 'A sound like a struck bell.' },
    { crack: 0.44, glow: 1.10, sparks: 0.04, shake: 8, beams: 0.40, ring: 0.22, flash: 0.00, tilt: 0.08, wobble: -5, caption: 'The egg lifts an inch off the ground.' },
    { crack: 0.52, glow: 1.18, sparks: 0.10, shake: 10, beams: 0.48, ring: 0.00, flash: 0.00, tilt: -0.08, wobble: 5, caption: 'Pressure builds. Everyone nearby steps back.' },
    { crack: 0.60, glow: 1.28, sparks: 0.18, shake: 11, beams: 0.56, ring: 0.34, flash: 0.00, tilt: 0.09, wobble: -6, caption: 'The shell is holding on out of politeness.' },
    { crack: 0.68, glow: 1.38, sparks: 0.26, shake: 12, beams: 0.64, ring: 0.00, flash: 0.00, tilt: -0.1, wobble: 6, caption: 'Light is pouring out now' },
    { crack: 0.76, glow: 1.48, sparks: 0.34, shake: 13, beams: 0.72, ring: 0.46, flash: 0.00, tilt: 0.11, wobble: -7, caption: 'Cracks race across every scale.' },
    { crack: 0.84, glow: 1.58, sparks: 0.44, shake: 14, beams: 0.80, ring: 0.00, flash: 0.00, tilt: -0.11, wobble: 7, caption: 'The shell begins to split.' },
    { crack: 0.92, glow: 1.72, sparks: 0.56, shake: 16, beams: 0.88, ring: 0.58, flash: 0.00, tilt: 0.08, wobble: -8, caption: 'Almost - it is giving way!' },
    { crack: 1.00, glow: 1.95, sparks: 0.70, shake: 14, beams: 0.96, ring: 0.72, flash: 0.18, tilt: 0.04, wobble: -5, caption: '*** SHELL BREACH ***' },
    { crack: 1.00, glow: 2.30, sparks: 0.86, shake: 6, beams: 1.00, ring: 0.86, flash: 0.42, tilt: 0.00, wobble: 0, caption: '### LIGHT SPILLS ACROSS THE GRID ###' },
    { crack: 1.00, glow: 2.70, sparks: 1.00, shake: 0, beams: 1.00, ring: 1.00, flash: 0.26, tilt: 0.00, wobble: 0, caption: '*** IT IS AWAKE ***' }
];

function renderEggFrame({ eggType, rarityColor, side, frameIndex = 0, owner, progressPct = null }) {
    if (!ensureCanvas()) return null;
    const frame = HATCH_FRAMES[Math.max(0, Math.min(HATCH_FRAMES.length - 1, frameIndex))];
    const palette = paletteFor(side);
    const aura = rarityColor ? rarityHex(rarityColor) : palette.aura;
    const seed = frameIndex * 1.37;

    const canvas = createCanvas(WIDTH, HEIGHT);
    const ctx = canvas.getContext('2d');
    drawBackdrop(ctx, { aura, glow: frame.glow, shake: frame.shake });

    // Energy beams behind the egg
    drawEnergyBeams(ctx, 255, 230, {
        aura, accent: palette.accent, intensity: frame.beams || 0, seed, rays: 14
    });

    // Drifting particles
    drawParticles(ctx, {
        aura, accent: palette.accent, amount: 0.25 + frame.sparks * 0.9, seed, count: 30, cx: 255, cy: 230
    });

    // Egg (tilts, wobbles and lifts as it cracks)
    const liftY = Math.max(0, (frame.crack - 0.85)) * 60 + (frame.crack > 0.6 ? Math.sin(seed * 3) * 4 : 0);
    drawEggSigil(ctx, 255, 230 - liftY, 118, {
        side,
        crack: frame.crack,
        glow: frame.glow,
        sparks: frame.sparks,
        tilt: frame.tilt || 0,
        wobble: (frame.wobble || 0) + Math.sin(seed * 2.1) * 3
    });

    // Shockwave ring
    drawShockwave(ctx, 255, 230 - liftY, { aura, accent: palette.accent, progress: frame.ring || 0 });

    // Side label + egg name
    drawText(ctx, palette.label, 500, 74, { size: 16, weight: '600', color: 'rgba(255,255,255,0.55)' });
    drawText(ctx, 'DRAGON HATCHERY', 500, 102, { size: 28, color: hexToRgba(aura, 0.96) });
    drawText(ctx, eggType?.name || 'Unknown Egg', 500, 146, { size: 40, color: '#ffffff', maxWidth: 360 });

    const captionLines = String(frame.caption || '').split('\n');
    captionLines.forEach((line, index) => {
        drawText(ctx, line.replace(/[_*]/g, ''), 500, 198 + index * 32, {
            size: 22, weight: '600', color: 'rgba(205, 230, 255, 0.9)', maxWidth: 360
        });
    });

    const barY = 304;
    const progress = progressPct === null ? frame.crack : Math.min(frame.crack, Math.max(0.04, progressPct));
    drawText(ctx, 'HATCH PROGRESS', 500, 284, { size: 15, weight: '600', color: 'rgba(255,255,255,0.6)' });
    drawBar(ctx, 500, barY, 340, 14, progress, hexToRgba(aura, 0.95), '', `${Math.round(progress * 100)}%`);

    // Frame pips
    const pipW = 8;
    const gap = 4;
    const totalW = HATCH_FRAMES.length * (pipW + gap) - gap;
    const startX = 500 + (340 - totalW) / 2;
    for (let i = 0; i < HATCH_FRAMES.length; i += 1) {
        ctx.fillStyle = i <= frameIndex ? hexToRgba(palette.accent, 0.95) : 'rgba(255,255,255,0.16)';
        ctx.fillRect(startX + i * (pipW + gap), 334, pipW, 6);
    }
    drawText(ctx, `FRAME ${frameIndex + 1}/${HATCH_FRAMES.length}`, 500, 370, {
        size: 15, weight: '600', color: 'rgba(255,255,255,0.45)'
    });
    if (owner) drawText(ctx, `HATCHER // ${owner}`, 500, 404, { size: 16, color: hexToRgba(aura, 0.85) });
    drawText(ctx, `TYPE // ${palette.label}`, WIDTH - 40, 42, {
        size: 15, weight: '700', color: hexToRgba(aura, 0.85), align: 'right'
    });

    // Flash overlay (last frames)
    if (frame.flash > 0) {
        const flash = ctx.createRadialGradient(255, 230, 10, 255, 230, 520);
        flash.addColorStop(0, hexToRgba('#ffffff', frame.flash));
        flash.addColorStop(0.35, hexToRgba(palette.accent, frame.flash * 0.7));
        flash.addColorStop(1, hexToRgba(palette.aura, 0));
        ctx.fillStyle = flash;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }

    return new AttachmentBuilder(canvas.toBuffer('image/png'), { name: 'dragon-hatch.png' });
}

// ==================================================
// FINAL DRAGON CARD
// ==================================================
function renderDragonCard({ dragon, species, trait, trait2, progress, owner, title, side }) {
    if (!ensureCanvas()) return null;
    const resolvedSide = side || species?.side || dragon?.side || 'good';
    const palette = paletteFor(resolvedSide);
    const aura = rarityHex(
        { common: 0x8fa1b3, uncommon: 0x4ade80, rare: 0x38bdf8, epic: 0xa855f7, legendary: 0xf59e0b, mythic: 0xff3d81 }[dragon?.rarity]
    );
    const rarity = dragon?.rarity || species?.rarity || 'common';
    const isMythic = rarity === 'mythic';

    const canvas = createCanvas(WIDTH, HEIGHT);
    const ctx = canvas.getContext('2d');
    drawBackdrop(ctx, { aura, glow: isMythic ? 1.5 : 1.15, tint: palette.aura });

    // Aura rays + floating embers behind the dragon
    drawEnergyBeams(ctx, 240, 230, {
        aura: palette.aura, accent: palette.accent, intensity: isMythic ? 0.4 : 0.20, seed: 3.2, rays: isMythic ? 18 : 12
    });
    drawParticles(ctx, {
        aura, accent: palette.accent, amount: isMythic ? 0.9 : 0.55, seed: 7.4, count: isMythic ? 44 : 30, cx: 240, cy: 230
    });

    // Dragon sigil — wings spread, jaw open
    drawSigil(ctx, 240, 232, 132, {
        side: resolvedSide, aura, open: 0.85, glow: isMythic ? 1.6 : 1.15, flap: isMythic ? 0.78 : 0.6, tilt: -0.03
    });

    // Type + name
    drawText(ctx, `TYPE // ${palette.label}`, 500, 68, {
        size: 17, weight: '700', color: hexToRgba(aura, 0.95)
    });
    drawText(ctx, 'APEX DRAGON' + (isMythic ? '' : ' LINE'), 500, 90, {
        size: 13, weight: '600', color: 'rgba(255,255,255,0.45)'
    });
    const displayName = String(species?.name || dragon?.name || 'Dragon');
    drawText(ctx, displayName.toUpperCase(), 500, 138, {
        size: 40, color: '#ffffff', maxWidth: 360
    });
    drawText(ctx, `Lv ${progress?.level ?? dragon.level}${dragon?.name && dragon.name !== species?.name ? `  -  "${dragon.name}"` : ''}`, 500, 172, {
        size: 22, weight: '600', color: 'rgba(200, 226, 255, 0.9)', maxWidth: 360
    });

    const traitLine = [trait, trait2].filter(Boolean).map(t => t.name).join('  /  ');
    drawText(ctx, traitLine ? `TRAITS // ${traitLine}` : 'TRAITS // none', 500, 202, {
        size: 18, weight: '600', color: hexToRgba(aura, 0.9), maxWidth: 360
    });

    const stats = [
        ['POWER', Number(dragon?.power) || 0, 90],
        ['SPEED', Number(dragon?.speed) || 0, 90],
        ['STAMINA', Number(dragon?.stamina) || 0, 90]
    ];
    stats.forEach(([label, value, max], index) => {
        drawBar(ctx, 500, 242 + index * 38, 340, 14, value / max, hexToRgba(aura, 0.9), label, String(value));
    });

    drawBar(ctx, 500, 356, 160, 12, (Number(dragon?.hunger) || 0) / 100, '#ffb347', 'HUNGER', `${dragon?.hunger ?? 0}%`);
    drawBar(ctx, 680, 356, 160, 12, (Number(dragon?.happiness) || 0) / 100, '#7bffb0', 'HAPPY', `${dragon?.happiness ?? 0}%`);

    if (progress && !progress.maxed) {
        drawBar(ctx, 500, 410, 340, 10, progress.pct / 100, hexToRgba(palette.accent, 0.9), 'XP', `${progress.xp}/${progress.needed}`);
    } else {
        drawText(ctx, 'XP // MAX LEVEL REACHED', 500, 416, { size: 16, weight: '600', color: hexToRgba(palette.accent, 0.95) });
    }

    if (isMythic) {
        // Apex crown mark
        ctx.save();
        ctx.strokeStyle = '#ffd166';
        ctx.fillStyle = '#ffd166';
        ctx.shadowColor = '#ffd166';
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.moveTo(40, 62);
        ctx.lineTo(48, 42);
        ctx.lineTo(58, 56);
        ctx.lineTo(68, 40);
        ctx.lineTo(78, 56);
        ctx.lineTo(88, 42);
        ctx.lineTo(96, 62);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        drawText(ctx, 'APEX', 106, 60, { size: 18, weight: '700', color: '#ffd166' });
    }

    if (title) drawText(ctx, title, 40, 92, { size: 20, weight: '600', color: hexToRgba(aura, 0.9), maxWidth: 400 });
    if (owner) drawText(ctx, owner, WIDTH - 40, HEIGHT - 34, { size: 18, color: 'rgba(255,255,255,0.6)', align: 'right', maxWidth: 400 });

    return new AttachmentBuilder(canvas.toBuffer('image/png'), { name: 'dragon.png' });
}

/** Compact egg card for the incubator panel. */
function renderEggCard({ eggType, rarityColor, side, owner, progressPct = 0, ready = false }) {
    if (!ensureCanvas()) return null;
    const palette = paletteFor(side);
    const aura = rarityColor ? rarityHex(rarityColor) : palette.aura;
    const pct = Math.max(0, Math.min(100, Number(progressPct) || 0));

    const canvas = createCanvas(WIDTH, HEIGHT);
    const ctx = canvas.getContext('2d');
    drawBackdrop(ctx, { aura, glow: ready ? 2.1 : 0.9 });

    drawEnergyBeams(ctx, 240, 230, {
        aura, accent: palette.accent, intensity: ready ? 0.65 : 0.12 + (pct / 100) * 0.3, seed: 2.4
    });
    drawParticles(ctx, {
        aura, accent: palette.accent, amount: ready ? 0.9 : 0.3, seed: 5.8, cx: 240, cy: 230
    });

    drawEggSigil(ctx, 240, 230, 132, {
        side,
        crack: ready ? 0.94 : Math.max(0.04, (pct / 100) * 0.55),
        glow: ready ? 1.9 : 0.8 + (pct / 100) * 0.5,
        sparks: ready ? 0.65 : 0,
        tilt: ready ? Math.sin(Date.now() / 220) * 0.05 : 0,
        wobble: ready ? Math.sin(Date.now() / 160) * 3 : 0
    });
    if (ready) drawShockwave(ctx, 240, 230, { aura, accent: palette.accent, progress: 0.55 });

    drawText(ctx, 'INCUBATOR // DRAGON EGG', 500, 92, { size: 24, color: hexToRgba(aura, 0.95) });
    drawText(ctx, `TYPE // ${palette.label}`, 500, 120, { size: 16, weight: '700', color: 'rgba(255,255,255,0.65)' });
    drawText(ctx, eggType?.name || 'Egg', 500, 162, { size: 38, color: '#ffffff', maxWidth: 360 });
    drawText(ctx, ready ? 'SHELL CONDITION // CRITICAL' : 'SHELL CONDITION // STABLE', 500, 198, {
        size: 18, weight: '600', color: ready ? '#ff7b96' : 'rgba(200, 226, 255, 0.85)'
    });
    drawBar(ctx, 500, 254, 340, 16, pct / 100, hexToRgba(aura, 0.95), 'INCUBATION', `${pct}%`);
    drawText(ctx, ready ? 'READY TO HATCH - use /profile > Eggs' : 'Keep it warm. It knows if you leave.', 500, 314, {
        size: 19, weight: '600', color: 'rgba(200, 226, 255, 0.85)', maxWidth: 360
    });
    if (owner) drawText(ctx, owner, WIDTH - 40, HEIGHT - 34, { size: 18, color: 'rgba(255,255,255,0.6)', align: 'right', maxWidth: 400 });

    return new AttachmentBuilder(canvas.toBuffer('image/png'), { name: 'dragon-egg.png' });
}

module.exports = {
    HATCH_FRAMES,
    canvasAvailable: ensureCanvas,
    renderEggFrame,
    renderEggCard,
    renderDragonCard,
    SIDE_PALETTE
};
