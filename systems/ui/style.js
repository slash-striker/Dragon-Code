/*
 * Shared UI style module — ONE file for everything visual in the bot:
 *   • per-user style preference (high-tech vs normal): getUserUIStyle, formatTitle,
 *     formatDescription, getColor, formatFieldName, formatButtonLabel, isHighTech
 *   • high-tech embeds and ANSI panels: NEON, panel, kv, neonEmbed, ...
 *   • canvas casino table rendering: casinoTable
 *
 * Merged from systems/economy/uiStyleHelper.js, systems/games/neonUI.js and
 * systems/casino/tableRenderer.js so every surface draws from one palette.
 */
const { EmbedBuilder, AttachmentBuilder } = require('discord.js');
const { getUser } = require('../economy/userManager');
const { cardText } = require('../casino/cards');

// ==================================================
// 1) PER-USER STYLE PREFERENCE
// ==================================================
/**
 * Get a user's UI style preference
 * @param {string} userId - The user's ID
 * @returns {string} - 'hightech' or 'normal'
 */
function getUserUIStyle(userId) {
    const user = userId ? getUser(userId) : null;
    return user?.uiStyle || 'hightech';
}

/**
 * Format an embed title based on UI style
 * @param {string} userId - The user's ID
 * @param {string} hightechTitle - Title for high-tech mode
 * @param {string} normalTitle - Title for normal mode (optional, defaults to hightech without emojis/tech terms)
 * @returns {string} - Formatted title
 */
function formatTitle(userId, hightechTitle, normalTitle) {
    const style = getUserUIStyle(userId);
    if (style === 'hightech') {
        return hightechTitle;
    }
    if (normalTitle) return normalTitle;
    
    // Fallback: remove emojis and replace high-tech terms
    return hightechTitle
        .replace(/[⚡🛒🎰💼👤🌐🔧⚙️💎📦🌟✨🎮🎪🎭🎨🎬🎵🎶🎹🎺🎻🎸🥁🎤🎧🎼🎵📱💻🖥️🖨️📠📺📷📸📹🎥📼📀💿📼📽️🎞️📟📠📺📻🎙️🎚️🎛️🧮🎰🎲🎯🎳🎮🕹️🎗️🎟️🎫🎪🎭🩰🎨🎬📽️🎞️📽️🎞️📽️🎞️🎞️]/g, '')
        .replace(/🌐/g, '')
        .replace(/NEURAL/g, '')
        .replace(/TERMINAL/g, '')
        .replace(/MATRIX/g, '')
        .replace(/SYSTEM/g, '')
        .replace(/NODE/g, '')
        .replace(/GRID/g, '')
        .replace(/CORE/g, '')
        .replace(/ACCESS/g, '')
        .replace(/AUTH/g, '')
        .replace(/SYNCED/g, '')
        .replace(/ACTIVE/g, '')
        .replace(/ONLINE/g, '')
        .replace(/SCAN/g, '')
        .replace(/LINK/g, '')
        .replace(/SECURE/g, '')
        .replace(/FIREWALL/g, '')
        .replace(/PROTOCOL/g, '')
        .replace(/NETWORK/g, '')
        .replace(/STATUS/g, '')
        .replace(/DATA/g, '')
        .replace(/OUTPUT/g, '')
        .replace(/INPUT/g, '')
        .replace(/RESULT/g, '')
        .replace(/QUANTUM/g, '')
        .replace(/ENCRYPTED/g, '')
        .replace(/DARKNET/g, '')
        .replace(/TRACE/g, '')
        .replace(/BYPASS/g, '')
        .replace(/INJECT/g, '')
        .replace(/PAYLOAD/g, '')
        .replace(/DETECT/g, '')
        .replace(/COUNTER/g, '')
        .replace(/MEASURE/g, '')
        .replace(/SIGNAL/g, '')
        .replace(/ROUTING/g, '')
        .replace(/MESSAGE/g, '')
        .replace(/LOG/g, '')
        .replace(/LEDGER/g, '')
        .replace(/WALLET/g, '')
        .replace(/BANK/g, '')
        .replace(/STASH/g, '')
        .replace(/INVENTORY/g, '')
        .replace(/PROFILE/g, '')
        .replace(/STATS/g, '')
        .replace(/ECONOMY/g, '')
        .replace(/CREDIT/g, '')
        .replace(/COIN/g, '')
        .replace(/MONEY/g, '')
        .replace(/CASH/g, '')
        .replace(/BALANCE/g, '')
        .replace(/XP/g, '')
        .replace(/LEVEL/g, '')
        .replace(/RANK/g, '')
        .replace(/STREAK/g, '')
        .replace(/DAILY/g, '')
        .replace(/WEEKLY/g, '')
        .replace(/WORK/g, '')
        .replace(/JOB/g, '')
        .replace(/SHIFT/g, '')
        .replace(/EARNINGS/g, '')
        .replace(/CRIME/g, '')
        .replace(/HEIST/g, '')
        .replace(/LOBBY/g, '')
        .replace(/PARTICIPANT/g, '')
        .replace(/PLAYER/g, '')
        .replace(/TARGET/g, '')
        .replace(/STOLE/g, '')
        .replace(/SHARED/g, '')
        .replace(/INSURANCE/g, '')
        .replace(/REIMBURSED/g, '')
        .replace(/FISH/g, '')
        .replace('◢', '')
        .replace('◣', '')
        .replace('◈', '')
        .replace('◇', '')
        .replace('◆', '');
}

/**
 * Format a description based on UI style
 * @param {string} userId - The user's ID
 * @param {string} hightechDesc - Description for high-tech mode
 * @param {string} normalDesc - Description for normal mode (optional)
 * @returns {string} - Formatted description
 */
function formatDescription(userId, hightechDesc, normalDesc) {
    const style = getUserUIStyle(userId);
    if (style === 'hightech') {
        return hightechDesc;
    }
    if (normalDesc) return normalDesc;
    
    // Fallback: remove high-tech terms from description
    return hightechDesc
        .replace(/NEURAL/g, '')
        .replace(/TERMINAL/g, '')
        .replace(/MATRIX/g, '')
        .replace(/SYSTEM/g, '')
        .replace(/NODE/g, '')
        .replace(/GRID/g, '')
        .replace(/CORE/g, '')
        .replace(/ACCESS/g, '')
        .replace(/AUTH/g, '')
        .replace(/SYNCED/g, '')
        .replace(/ACTIVE/g, '')
        .replace(/ONLINE/g, '')
        .replace(/SCAN/g, '')
        .replace(/LINK/g, '')
        .replace(/SECURE/g, '')
        .replace(/FIREWALL/g, '')
        .replace(/PROTOCOL/g, '')
        .replace(/NETWORK/g, '')
        .replace(/STATUS/g, '')
        .replace(/DATA/g, '')
        .replace(/OUTPUT/g, '')
        .replace(/INPUT/g, '')
        .replace(/RESULT/g, '')
        .replace(/QUANTUM/g, '')
        .replace(/ENCRYPTED/g, '')
        .replace(/DARKNET/g, '')
        .replace(/TRACE/g, '')
        .replace(/BYPASS/g, '')
        .replace(/INJECT/g, '')
        .replace(/PAYLOAD/g, '')
        .replace(/DETECT/g, '')
        .replace(/COUNTER/g, '')
        .replace(/MEASURE/g, '')
        .replace(/SIGNAL/g, '')
        .replace(/ROUTING/g, '')
        .replace(/MESSAGE/g, '')
        .replace(/LOG/g, '')
        .replace(/LEDGER/g, '')
        .replace(/WALLET/g, '')
        .replace(/BANK/g, '')
        .replace(/STASH/g, '')
        .replace(/INVENTORY/g, '')
        .replace(/PROFILE/g, '')
        .replace(/STATS/g, '')
        .replace(/ECONOMY/g, '')
        .replace(/CREDIT/g, '')
        .replace(/COIN/g, '')
        .replace(/MONEY/g, '')
        .replace(/CASH/g, '')
        .replace(/BALANCE/g, '')
        .replace(/XP/g, '')
        .replace(/LEVEL/g, '')
        .replace(/RANK/g, '')
        .replace(/STREAK/g, '')
        .replace(/DAILY/g, '')
        .replace(/WEEKLY/g, '')
        .replace(/WORK/g, '')
        .replace(/JOB/g, '')
        .replace(/SHIFT/g, '')
        .replace(/EARNINGS/g, '')
        .replace(/CRIME/g, '')
        .replace(/HEIST/g, '')
        .replace(/LOBBY/g, '')
        .replace(/PARTICIPANT/g, '')
        .replace(/PLAYER/g, '')
        .replace(/TARGET/g, '')
        .replace(/STOLE/g, '')
        .replace(/SHARED/g, '')
        .replace(/INSURANCE/g, '')
        .replace(/REIMBURSED/g, '')
        .replace(/FISH/g, '')
        .replace(/[⚡🛒🎰💼👤🌐🔧⚙️💎📦🌟✨🎮🎪🎭🎨🎬🎵🎶🎹🎺🎻🎸🥁🎤🎧🎼🎵📱💻🖥️🖨️📠📺📷📸📹🎥📼📀💿📼📽️🎞️📟📠📺📻🎙️🎚️🎛️🧮🎰🎲🎯🎳🎮🕹️🎗️🎟️🎫🎪🎭🩰🎨🎬📽️🎞️📽️🎞️📽️🎞️🎞️]/g, '')
        .replace('◢', '')
        .replace('◣', '')
        .replace('◈', '')
        .replace('◇', '')
        .replace('◆', '');
}

/**
 * Get embed color based on UI style and category
 * @param {string} userId - The user's ID
 * @param {number} categoryColor - Category-specific color for high-tech mode
 * @returns {number} - Color hex code
 */
function getColor(userId, categoryColor = 0x00d4ff) {
    const style = getUserUIStyle(userId);
    return style === 'hightech' ? categoryColor : 0x00d4ff;
}

/**
 * Format a field name based on UI style
 * @param {string} userId - The user's ID
 * @param {string} hightechName - Field name for high-tech mode
 * @param {string} normalName - Field name for normal mode (optional)
 * @returns {string} - Formatted field name
 */
function formatFieldName(userId, hightechName, normalName) {
    const style = getUserUIStyle(userId);
    if (style === 'hightech') {
        return hightechName;
    }
    if (normalName) return normalName;
    
    // Fallback: remove emojis and replace high-tech terms
    return hightechName
        .replace(/[⚡🛒🎰💼👤🌐🔧⚙️💎📦🌟✨🎮🎪🎭🎨🎬🎵🎶🎹🎺🎻🎸🥁🎤🎧🎼🎵📱💻🖥️🖨️📠📺📷📸📹🎥📼📀💿📼📽️🎞️📟📠📺📻🎙️🎚️🎛️🧮🎰🎲🎯🎳🎮🕹️🎗️🎟️🎫🎪🎭🩰🎨🎬📽️🎞️📽️🎞️🎞️]/g, '')
        .replace(/🌐/g, '')
        .replace(/NEURAL/g, '')
        .replace(/TERMINAL/g, '')
        .replace(/MATRIX/g, '')
        .replace(/SYSTEM/g, '')
        .replace(/NODE/g, '')
        .replace(/GRID/g, '')
        .replace(/CORE/g, '')
        .replace(/ACCESS/g, '')
        .replace(/AUTH/g, '')
        .replace(/SYNCED/g, '')
        .replace(/ACTIVE/g, '')
        .replace(/ONLINE/g, '')
        .replace(/SCAN/g, '')
        .replace(/LINK/g, '')
        .replace(/SECURE/g, '')
        .replace(/FIREWALL/g, '')
        .replace(/PROTOCOL/g, '')
        .replace(/NETWORK/g, '')
        .replace(/STATUS/g, '')
        .replace(/DATA/g, '')
        .replace(/OUTPUT/g, '')
        .replace(/INPUT/g, '')
        .replace(/RESULT/g, '')
        .replace(/QUANTUM/g, '')
        .replace(/ENCRYPTED/g, '')
        .replace(/DARKNET/g, '')
        .replace(/TRACE/g, '')
        .replace(/BYPASS/g, '')
        .replace(/INJECT/g, '')
        .replace(/PAYLOAD/g, '')
        .replace(/DETECT/g, '')
        .replace(/COUNTER/g, '')
        .replace(/MEASURE/g, '')
        .replace(/SIGNAL/g, '')
        .replace(/ROUTING/g, '')
        .replace(/MESSAGE/g, '')
        .replace(/LOG/g, '')
        .replace(/LEDGER/g, '')
        .replace(/WALLET/g, '')
        .replace(/BANK/g, '')
        .replace(/STASH/g, '')
        .replace(/INVENTORY/g, '')
        .replace(/PROFILE/g, '')
        .replace(/STATS/g, '')
        .replace(/ECONOMY/g, '')
        .replace(/CREDIT/g, '')
        .replace(/COIN/g, '')
        .replace(/MONEY/g, '')
        .replace(/CASH/g, '')
        .replace(/BALANCE/g, '')
        .replace(/XP/g, '')
        .replace(/LEVEL/g, '')
        .replace(/RANK/g, '')
        .replace(/STREAK/g, '')
        .replace(/DAILY/g, '')
        .replace(/WEEKLY/g, '')
        .replace(/WORK/g, '')
        .replace(/JOB/g, '')
        .replace(/SHIFT/g, '')
        .replace(/EARNINGS/g, '')
        .replace(/CRIME/g, '')
        .replace(/HEIST/g, '')
        .replace(/LOBBY/g, '')
        .replace(/PARTICIPANT/g, '')
        .replace(/PLAYER/g, '')
        .replace(/TARGET/g, '')
        .replace(/STOLE/g, '')
        .replace(/SHARED/g, '')
        .replace(/INSURANCE/g, '')
        .replace(/REIMBURSED/g, '')
        .replace(/FISH/g, '')
        .replace('◢', '')
        .replace('◣', '')
        .replace('◈', '')
        .replace('◇', '')
        .replace('◆', '');
}

/**
 * Format a button label based on UI style
 * @param {string} userId - The user's ID
 * @param {string} hightechLabel - Button label for high-tech mode
 * @param {string} normalLabel - Button label for normal mode (optional)
 * @returns {string} - Formatted button label
 */
function formatButtonLabel(userId, hightechLabel, normalLabel) {
    const style = getUserUIStyle(userId);
    if (style === 'hightech') {
        return hightechLabel;
    }
    if (normalLabel) return normalLabel;
    
    // Fallback: remove emojis and replace high-tech terms
    return hightechLabel
        .replace(/[⚡🛒🎰💼👤🌐🔧⚙️💎📦🌟✨🎮🎪🎭🎨🎬🎵🎶🎹🎺🎻🎸🥁🎤🎧🎼🎵📱💻🖥️🖨️📠📺📷📸📹🎥📼📀💿📼📽️🎞️📟📠📺📻🎙️🎚️🎛️🧮🎰🎲🎯🎳🎮🕹️🎗️🎟️🎫🎪🎭🩰🎨🎬📽️🎞️📽️🎞️🎞️]/g, '')
        .replace(/🌐/g, '')
        .replace(/NEURAL/g, '')
        .replace(/TERMINAL/g, '')
        .replace(/MATRIX/g, '')
        .replace(/SYSTEM/g, '')
        .replace(/NODE/g, '')
        .replace(/GRID/g, '')
        .replace(/CORE/g, '')
        .replace(/ACCESS/g, '')
        .replace(/AUTH/g, '')
        .replace(/SYNCED/g, '')
        .replace(/ACTIVE/g, '')
        .replace(/ONLINE/g, '')
        .replace(/SCAN/g, '')
        .replace(/LINK/g, '')
        .replace(/SECURE/g, '')
        .replace(/FIREWALL/g, '')
        .replace(/PROTOCOL/g, '')
        .replace(/NETWORK/g, '')
        .replace(/STATUS/g, '')
        .replace(/DATA/g, '')
        .replace(/OUTPUT/g, '')
        .replace(/INPUT/g, '')
        .replace(/RESULT/g, '')
        .replace(/QUANTUM/g, '')
        .replace(/ENCRYPTED/g, '')
        .replace(/DARKNET/g, '')
        .replace(/TRACE/g, '')
        .replace(/BYPASS/g, '')
        .replace(/INJECT/g, '')
        .replace(/PAYLOAD/g, '')
        .replace(/DETECT/g, '')
        .replace(/COUNTER/g, '')
        .replace(/MEASURE/g, '')
        .replace(/SIGNAL/g, '')
        .replace(/ROUTING/g, '')
        .replace(/MESSAGE/g, '')
        .replace(/LOG/g, '')
        .replace(/LEDGER/g, '')
        .replace(/WALLET/g, '')
        .replace(/BANK/g, '')
        .replace(/STASH/g, '')
        .replace(/INVENTORY/g, '')
        .replace(/PROFILE/g, '')
        .replace(/STATS/g, '')
        .replace(/ECONOMY/g, '')
        .replace(/CREDIT/g, '')
        .replace(/COIN/g, '')
        .replace(/MONEY/g, '')
        .replace(/CASH/g, '')
        .replace(/BALANCE/g, '')
        .replace(/XP/g, '')
        .replace(/LEVEL/g, '')
        .replace(/RANK/g, '')
        .replace(/STREAK/g, '')
        .replace(/DAILY/g, '')
        .replace(/WEEKLY/g, '')
        .replace(/WORK/g, '')
        .replace(/JOB/g, '')
        .replace(/SHIFT/g, '')
        .replace(/EARNINGS/g, '')
        .replace(/CRIME/g, '')
        .replace(/HEIST/g, '')
        .replace(/LOBBY/g, '')
        .replace(/PARTICIPANT/g, '')
        .replace(/PLAYER/g, '')
        .replace(/TARGET/g, '')
        .replace(/STOLE/g, '')
        .replace(/SHARED/g, '')
        .replace(/INSURANCE/g, '')
        .replace(/REIMBURSED/g, '')
        .replace(/FISH/g, '')
        .replace('◢', '')
        .replace('◣', '')
        .replace('◈', '')
        .replace('◇', '')
        .replace('◆', '');
}

/**
 * Check if user has high-tech UI enabled
 * @param {string} userId - The user's ID
 * @returns {boolean} - True if high-tech mode is enabled
 */
function isHighTech(userId) {
    return getUserUIStyle(userId) === 'hightech';
}

// ==================================================
// 2) HIGH-TECH EMBEDS / ANSI PANELS
// ==================================================
// Shared "high-tech" visual language for the Netquel mini-game suite:
// neon palette, panel dividers, ANSI stat blocks, and progress bars.
//
// Plain-style support: when a player has picked the "normal" UI via
// /ui-style, the shared builders automatically render a cleaner, plainer
// panel (no neon header bars, no ANSI color codes) — commands only pass
// their plainStyle option to go further.

const NEON = {
    cyan: 0x00d4ff,
    green: 0x00e5a8,
    magenta: 0xff38d1,
    red: 0xff5577,
    gold: 0xffcc66,
    purple: 0x8b5cf6
};

const RESET = '\u001b[0m';
const CYAN = '\u001b[0;36m';
const GREEN = '\u001b[0;32m';
const RED = '\u001b[0;31m';
const YELLOW = '\u001b[0;33m';
const MAGENTA = '\u0b1b[0;35m'.replace('\u0b1b', '\u001b'); // safety: keep ESC correct
const DIM = '\u001b[0;90m';
const BOLD = '\u001b[1m';

// `◢ ═══ TITLE ═══ ◣` header style already used across the bot (career grid).
function neonTitle(text) {
    return `◢ ═══ ${text} ═══ ◣`;
}

function heading(text) {
    return `${BOLD}${MAGENTA}◈ ${text}${RESET}`;
}

function divider(width = 26) {
    return `${DIM}${'▓▒░'.repeat(Math.ceil(width / 3)).slice(0, width)}${RESET}`;
}

// An ```ansi``` block renders as a futuristic terminal panel in Discord.
// Falsy lines (null/undefined/'') collapse: '' becomes a blank spacer line.
function panel(...lines) {
    return ['```ansi', ...lines.filter(line => line !== null && line !== undefined), '```'].join('\n');
}

// Plain counterpart of panel(): no code block, no ANSI — just the lines.
function plainPanel(...lines) {
    return lines.filter(line => line !== null && line !== undefined).join('\n');
}

// `Label            » value` row for stat panels.
function kv(label, value, color = CYAN) {
    return `${DIM}${String(label).padEnd(16)}${RESET}${color}»${RESET} ${value}`;
}

function progressBar(value, max, width = 10) {
    const clamped = Math.max(0, Math.min(value, max));
    const filled = max > 0 ? Math.round((clamped / max) * width) : 0;
    return `${GREEN}${'▰'.repeat(filled)}${RESET}${DIM}${'▱'.repeat(width - filled)}${RESET}`;
}

// Resolve the per-player style: 'auto' defers to their saved preference,
// 'hightech'/'normal' force one explicitly (e.g. channel-fixed games).
function styleOf(userId, override) {
    if (override === 'hightech' || override === 'normal') return override;
    return isHighTech(userId) ? 'hightech' : 'normal';
}

/* Strip terminal colour codes, for the plain rendering of the same lines. */
function stripAnsi(text) {
    return String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '');
}

/* Markdown bold → ANSI bold, so a line keeps its emphasis inside a panel. */
function toAnsi(text) {
    return String(text).replace(/\*\*(.+?)\*\*/g, `${BOLD}$1${RESET}`);
}

/* Split a multi-line body into panel-ready ANSI lines. */
function panelLines(text) {
    return String(text ?? '').split('\n').map(toAnsi);
}

/*
 * One embed, two looks:
 *   high-tech → `◢ ═══ TITLE ═══ ◣` + a ```ansi terminal panel
 *   normal    → the plain title and the same lines as ordinary text
 * Pass `normalTitle` / `normalLines` when the plain version should read
 * differently (shorter headers, no terminal jargon) rather than just losing
 * its colour codes.
 */
function neonEmbed({
    title,
    normalTitle,
    lines,
    normalLines,
    description,
    color = NEON.cyan,
    footer,
    timestamp = true,
    userId,
    plainStyle
}) {
    const style = styleOf(userId, plainStyle);
    const embed = new EmbedBuilder().setColor(color);

    if (style === 'normal') {
        embed.setTitle(String(normalTitle || title).replace(/[\uE000-\uF8FF]/g, '').trim());
        // Callers that pass ANSI-coloured `lines` still get readable plain text:
        // escape codes are stripped instead of leaking into the embed.
        const bodyLines = normalLines || (lines ? lines.map(stripAnsi) : null);
        embed.setDescription(bodyLines ? plainPanel(...bodyLines) : (description || ''));
    } else {
        embed.setTitle(neonTitle(title));
        embed.setDescription(lines ? panel(...lines) : description);
    }

    if (footer) embed.setFooter({ text: footer });
    if (timestamp) embed.setTimestamp();
    return embed;
}

// ==================================================
// 3) CASINO TABLE CANVAS
// ==================================================
let createCanvas;

function warnCanvasFallback(message) {
    if (process.env.DEBUG_CANVAS === '1' || process.env.DEBUG_CANVAS === 'true') {
        console.warn(message);
    }
}

try {
    ({ createCanvas } = require('@napi-rs/canvas'));
} catch (error) {
    warnCanvasFallback('Canvas support unavailable: casino table images will fall back to a placeholder PNG.');
}


const FALLBACK_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAF' +
    'r7MZAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJ0UkG' +
    'AAAAAAgIY0l5AAAAC0lEQVR4n2NgYAAAAAIAAeIhvAAAAABJRU5ErkJggg==',
    'base64'
);

const CARD_WIDTH = 112;
const CARD_HEIGHT = 154;
const CARD_SPACING = 130;

function renderCard(ctx, card, x, y, hidden = false, useHighTech = true) {
    if (useHighTech) {
        ctx.fillStyle = hidden ? '#27105a' : '#f4f7ff';
        ctx.strokeStyle = hidden ? '#ff38d1' : '#00e5ff';
        ctx.lineWidth = 4;

        ctx.beginPath();
        ctx.roundRect(x, y, CARD_WIDTH, CARD_HEIGHT, 12);
        ctx.fill();
        ctx.stroke();

        if (hidden) {
            ctx.fillStyle = '#00e5ff';
            ctx.font = 'bold 28px sans-serif';
            ctx.fillText('◈', x + 42, y + 88);
            return;
        }

        const red = card.suit === '♥' || card.suit === '♦';

        ctx.fillStyle = red ? '#ed365f' : '#101725';
        ctx.font = 'bold 25px sans-serif';
        ctx.fillText(cardText(card), x + 13, y + 37);

        ctx.font = 'bold 46px sans-serif';
        ctx.fillText(card.suit, x + 38, y + 103);
    } else {
        // Normal/basic card styling
        ctx.fillStyle = hidden ? '#2c3e50' : '#ffffff';
        ctx.strokeStyle = hidden ? '#34495e' : '#000000';
        ctx.lineWidth = 2;

        ctx.beginPath();
        ctx.roundRect(x, y, CARD_WIDTH, CARD_HEIGHT, 8);
        ctx.fill();
        ctx.stroke();

        if (hidden) {
            ctx.fillStyle = '#34495e';
            ctx.font = 'bold 24px sans-serif';
            ctx.fillText('?', x + 48, y + 88);
            return;
        }

        const red = card.suit === '♥' || card.suit === '♦';

        ctx.fillStyle = red ? '#e74c3c' : '#2c3e50';
        ctx.font = 'bold 22px sans-serif';
        ctx.fillText(cardText(card), x + 13, y + 37);

        ctx.font = 'bold 42px sans-serif';
        ctx.fillText(card.suit, x + 38, y + 103);
    }
}

function casinoTable({
    title,
    playerCards = [],
    dealerCards = [],
    dealerValue = null,
    playerValue = null,
    communityCards = [],
    status,
    filename = 'table.png',
    large = false,
    userId = null
}) {
    if (!createCanvas) {
        return new AttachmentBuilder(FALLBACK_PNG, { name: filename });
    }

    const isHoldem = large || communityCards.length > 0;
    const useHighTech = userId ? (getUser(userId)?.uiStyle !== 'normal') : true;

    // Bigger Hold'em table, much taller Blackjack table.
    const WIDTH = isHoldem ? 1500 : 900;
    const HEIGHT = isHoldem ? 850 : 700;

    const canvas = createCanvas(WIDTH, HEIGHT);
    const ctx = canvas.getContext('2d');

    if (useHighTech) {
        // High-tech styling
        const gradient = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
        gradient.addColorStop(0, '#050916');
        gradient.addColorStop(1, '#13052a');

        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);

        // Subtle scanline layer keeps the table unmistakably cyber-tech without
        // affecting card readability.
        ctx.fillStyle = 'rgba(82, 255, 240, 0.055)';
        for (let y = 0; y < HEIGHT; y += 8) ctx.fillRect(0, y, WIDTH, 1);

        // Border
        ctx.strokeStyle = '#00d4ff';
        ctx.lineWidth = 3;
        ctx.strokeRect(18, 18, WIDTH - 36, HEIGHT - 36);
        ctx.strokeStyle = 'rgba(255, 56, 209, 0.7)';
        ctx.lineWidth = 1;
        ctx.strokeRect(25, 25, WIDTH - 50, HEIGHT - 50);

        // Title
        ctx.fillStyle = '#6fffe9';
        ctx.font = 'bold 30px sans-serif';
        ctx.fillText(title, 42, 60);

        ctx.fillStyle = '#a9b5d1';
        ctx.font = '18px sans-serif';
        ctx.fillText(status || '', 42, 91);
    } else {
        // Normal style - transparent background, no table
        // Leave canvas transparent (no fill)
    }

    //
    // BLACKJACK
    //

    if (!isHoldem) {

        if (dealerCards.length) {
            ctx.fillStyle = useHighTech ? '#ff8de6' : '#000000';
            ctx.font = 'bold 18px sans-serif';
            ctx.fillText(`DEALER: ${dealerValue ?? '?'}`, 42, useHighTech ? 165 : 30);

            dealerCards.forEach((card, i) => {
                renderCard(
                    ctx,
                    card.card || card,
                    42 + i * CARD_SPACING,
                    useHighTech ? 180 : 50,
                    card.hidden,
                    useHighTech
                );
            });
        }

        if (playerCards.length) {
            ctx.fillStyle = useHighTech ? '#6fffe9' : '#000000';
            ctx.font = 'bold 18px sans-serif';
            ctx.fillText(`YOUR CARDS: ${playerValue ?? '?'}`, 42, useHighTech ? 455 : 230);

            // Left-aligned blackjack hand
            playerCards.forEach((card, i) => {
                renderCard(
                    ctx,
                    card,
                    42 + i * CARD_SPACING,
                    useHighTech ? 470 : 250,
                    false,
                    useHighTech
                );
            });
        }


    //
    // HOLD'EM
    //
    } else {

        const LEFT = 50;

        // Opponents
        if (dealerCards.length) {
            if (useHighTech) {
                ctx.fillStyle = '#ff8de6';
                ctx.font = 'bold 22px sans-serif';
                ctx.fillText('DEALER / OPPONENTS', LEFT, 160);
            }

            dealerCards.forEach((card, i) => {
                renderCard(
                    ctx,
                    card.card || card,
                    LEFT + i * CARD_SPACING,
                    useHighTech ? 180 : 50,
                    card.hidden,
                    useHighTech
                );
            });
        }

        // Community Cards
        if (communityCards.length) {
            if (useHighTech) {
                ctx.fillStyle = '#ffdd76';
                ctx.font = 'bold 24px sans-serif';
                ctx.fillText('COMMUNITY CARDS', LEFT, 390);
            }

            communityCards.forEach((card, i) => {
                renderCard(
                    ctx,
                    card,
                    LEFT + i * CARD_SPACING,
                    useHighTech ? 410 : 200,
                    false,
                    useHighTech
                );
            });
        }

        // Player
        if (playerCards.length) {
            if (useHighTech) {
                ctx.fillStyle = '#6fffe9';
                ctx.font = 'bold 24px sans-serif';
                ctx.fillText('YOUR HAND', LEFT, 610);
            }

            playerCards.forEach((card, i) => {
                renderCard(
                    ctx,
                    card,
                    LEFT + i * CARD_SPACING,
                    useHighTech ? 630 : 350,
                    false,
                    useHighTech
                );
            });
        }
    }

    return new AttachmentBuilder(
        canvas.toBuffer('image/png'),
        {
            name: filename
        }
    );
}

const ANSI = { RESET, CYAN, GREEN, RED, YELLOW, MAGENTA, DIM, BOLD };

module.exports = {
    // per-user style preference
    getUserUIStyle, formatTitle, formatDescription, getColor, formatFieldName, formatButtonLabel, isHighTech,
    // high-tech embeds / ANSI panels
    NEON, panel, plainPanel, kv, heading, divider, neonTitle, neonEmbed, progressBar, styleOf, toAnsi, stripAnsi, panelLines,
    ANSI,
    // canvas table rendering
    casinoTable
};
