/*
 * Weekly XP leaderboard + graphical podium.
 *
 * Every XP gain is also recorded in `weekly_xp` under its ISO week key
 * (Monday-start, UTC). Lifetime users.xp is never modified here, so weekly
 * stats roll over naturally each week without touching lifetime totals.
 *
 * The recap posts once per week (Sunday at 18:00 UTC, with a Monday-morning
 * catch-up window) to the configured channel (default 1504407044164161627).
 * A bot_meta stamp `weeklyxp:posted:<weekKey>` makes posting idempotent.
 */
const { EmbedBuilder } = require('discord.js');
const db = require('../../database');

const DEFAULT_WEEKLY_XP_CHANNEL_ID = '1504407044164161627';
const DEFAULT_POST_HOUR_UTC = 18;
const META_CHANNEL = 'weeklyxp:channel';
const META_POST_HOUR = 'weeklyxp:hour';

let createCanvas;
let loadImage;
try {
    ({ createCanvas, loadImage } = require('@napi-rs/canvas'));
} catch {
    /* canvas unavailable: recap falls back to embed-only */
}

db.exec(`
CREATE TABLE IF NOT EXISTS weekly_xp (
    weekKey TEXT NOT NULL,
    userId TEXT NOT NULL,
    xpEarned INTEGER NOT NULL DEFAULT 0,
    messages INTEGER NOT NULL DEFAULT 0,
    updatedAt INTEGER NOT NULL,
    PRIMARY KEY (weekKey, userId)
);
CREATE INDEX IF NOT EXISTS idx_weekly_xp_week ON weekly_xp(weekKey, xpEarned);
`);

function metaGet(key) {
    try {
        return db.prepare('SELECT value FROM bot_meta WHERE key = ?').get(key)?.value ?? null;
    } catch {
        return null;
    }
}

function metaSet(key, value) {
    try {
        db.prepare(`INSERT INTO bot_meta (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(value));
    } catch (error) {
        console.error('Weekly XP meta write failed:', error.message);
    }
}

function getWeeklyXpChannel() {
    return metaGet(META_CHANNEL) || DEFAULT_WEEKLY_XP_CHANNEL_ID;
}

function setWeeklyXpChannel(channelId) {
    metaSet(META_CHANNEL, String(channelId));
    return getWeeklyXpChannel();
}

function getPostHourUtc() {
    const hour = Number(metaGet(META_POST_HOUR));
    return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_POST_HOUR_UTC;
}

/* ISO week key 'YYYY-Www' (UTC, Monday-start). Accepts ms or Date. */
function getWeekKey(date = Date.now()) {
    const d = new Date(date);
    const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dayNum = (target.getUTCDay() + 6) % 7; // Monday = 0
    target.setUTCDate(target.getUTCDate() - dayNum + 3); // Thursday of this week
    const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
    const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
    firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
    const week = 1 + Math.round((target - firstThursday) / (7 * 24 * 60 * 60 * 1000));
    return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function recordWeeklyXP(userId, amount, now = Date.now(), messageCount = 1) {
    if (!userId) return;
    const xp = Math.floor(Number(amount) || 0);
    if (xp <= 0) return;
    const count = Math.max(1, Math.floor(Number(messageCount) || 1));
    const weekKey = getWeekKey(now);
    try {
        db.prepare(`
            INSERT INTO weekly_xp (weekKey, userId, xpEarned, messages, updatedAt)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(weekKey, userId) DO UPDATE SET
                xpEarned = xpEarned + excluded.xpEarned,
                messages = messages + excluded.messages,
                updatedAt = excluded.updatedAt
        `).run(weekKey, userId, xp, count, now);
    } catch (error) {
        console.error('Weekly XP update failed:', error.message);
    }
}

function getWeeklyTopForWeek(weekKey, limit = 3) {
    try {
        return db.prepare(`
            SELECT userId, xpEarned FROM weekly_xp
            WHERE weekKey = ? AND xpEarned > 0
            ORDER BY xpEarned DESC, updatedAt ASC
            LIMIT ?
        `).all(String(weekKey), Number(limit) || 3)
            .map(row => ({ userId: row.userId, xpEarned: Number(row.xpEarned) || 0 }));
    } catch {
        return [];
    }
}

function getWeeklyTop(now = Date.now(), limit = 3) {
    return getWeeklyTopForWeek(getWeekKey(now), limit);
}

function roundRectPath(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.arcTo(x + width, y, x + width, y + radius, radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.arcTo(x + width, y + height, x + width - radius, y + height, radius);
    ctx.lineTo(x + radius, y + height);
    ctx.arcTo(x, y + height, x, y + height - radius, radius);
    ctx.lineTo(x, y + radius);
    ctx.arcTo(x, y, x + radius, y, radius);
    ctx.closePath();
}

async function fetchAvatarBuffer(user) {
    try {
        const url = user?.displayAvatarURL?.({ extension: 'png', size: 256 });
        if (!url) return null;
        const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) return null;
        return Buffer.from(await response.arrayBuffer());
    } catch {
        return null;
    }
}

/* Canvas podium: 2nd on the left, 1st in the center, 3rd on the right. */
async function renderPodiumCard(top, { weekLabel = '', avatars = new Map() } = {}) {
    if (typeof createCanvas !== 'function') return null;
    const canvas = createCanvas(1200, 620);
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;

    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#07001c');
    bg.addColorStop(0.5, '#11003a');
    bg.addColorStop(1, '#03000d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(0,229,255,0.08)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= W; x += 40) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
        ctx.stroke();
    }
    for (let y = 0; y <= H; y += 40) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
    }

    const glow = ctx.createRadialGradient(W / 2, 250, 40, W / 2, 250, 520);
    glow.addColorStop(0, 'rgba(255,209,102,0.16)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ffd166';
    ctx.font = 'bold 44px sans-serif';
    ctx.fillText('WEEKLY XP PODIUM', W / 2, 74);
    ctx.fillStyle = 'rgba(226,232,240,0.8)';
    ctx.font = '20px monospace';
    ctx.fillText(`TOP THREE XP EARNERS  •  ${weekLabel}`, W / 2, 110);

    const baseY = 548;
    const places = [
        { index: 0, x: 600, height: 215, color: '#ffd166', dark: '#8a6a12', label: '1st' },
        { index: 1, x: 300, height: 165, color: '#c7d2e0', dark: '#5e6b7d', label: '2nd' },
        { index: 2, x: 900, height: 125, color: '#d98c5f', dark: '#77462d', label: '3rd' }
    ];

    for (const place of places) {
        const entry = top[place.index];
        const topY = baseY - place.height;
        const blockW = 230;

        const blockGrad = ctx.createLinearGradient(0, topY, 0, baseY);
        blockGrad.addColorStop(0, place.color);
        blockGrad.addColorStop(1, place.dark);
        ctx.fillStyle = blockGrad;
        roundRectPath(ctx, place.x - blockW / 2, topY, blockW, place.height, 16);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 2;
        roundRectPath(ctx, place.x - blockW / 2, topY, blockW, place.height, 16);
        ctx.stroke();

        /* Rank number on the block */
        ctx.fillStyle = 'rgba(8,4,24,0.85)';
        ctx.font = 'bold 56px monospace';
        ctx.fillText(String(place.index + 1), place.x, topY + 68);

        /* Avatar circle above the block */
        const avatarY = topY - 72;
        const radius = 54;
        let avatar = null;
        const source = entry ? avatars.get(entry.userId) : null;
        if (source) {
            try {
                avatar = await loadImage(source);
            } catch {
                avatar = null;
            }
        }
        ctx.save();
        ctx.beginPath();
        ctx.arc(place.x, avatarY, radius, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        if (avatar) {
            ctx.drawImage(avatar, place.x - radius, avatarY - radius, radius * 2, radius * 2);
        } else {
            ctx.fillStyle = '#101a3a';
            ctx.fillRect(place.x - radius, avatarY - radius, radius * 2, radius * 2);
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 44px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(entry ? '★' : '—', place.x, avatarY + 2);
            ctx.textBaseline = 'alphabetic';
        }
        ctx.restore();
        ctx.beginPath();
        ctx.arc(place.x, avatarY, radius + 5, 0, Math.PI * 2);
        ctx.strokeStyle = place.color;
        ctx.lineWidth = 5;
        ctx.stroke();

        /* Name + XP under the rank number */
        ctx.textAlign = 'center';
        if (entry) {
            const name = String(entry.username || entry.userId);
            ctx.fillStyle = '#0b0620';
            ctx.font = 'bold 22px sans-serif';
            ctx.fillText(name.length > 14 ? `${name.slice(0, 13)}…` : name, place.x, topY + 108);
            ctx.fillStyle = '#0b0620';
            ctx.font = 'bold 20px monospace';
            ctx.fillText(`${Number(entry.xpEarned).toLocaleString()} XP`, place.x, topY + 138);
        } else {
            ctx.fillStyle = 'rgba(11,6,32,0.65)';
            ctx.font = 'bold 20px monospace';
            ctx.fillText('NO DATA', place.x, topY + 112);
        }
    }

    /* Floor line */
    ctx.fillStyle = 'rgba(0,229,255,0.35)';
    ctx.fillRect(80, baseY, W - 160, 4);

    ctx.fillStyle = 'rgba(226,232,240,0.55)';
    ctx.font = '16px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('DRAGON CODE  •  WEEKLY XP RECAP  •  EVERY SUNDAY', W / 2, 598);

    return canvas.toBuffer('image/png');
}

function buildWeeklyRecapEmbed(top, { weekKey = getWeekKey(), withImage = false } = {}) {
    const medals = ['🥇', '🥈', '🥉'];
    const lines = top.length
        ? top.map((entry, index) => `${medals[index] || `#${index + 1}`} <@${entry.userId}> — **${Number(entry.xpEarned).toLocaleString()} XP**`)
        : ['_No XP was earned this week — be the first to claim the podium!_'];
    const total = top.reduce((sum, entry) => sum + Number(entry.xpEarned || 0), 0);
    const embed = new EmbedBuilder()
        .setColor(0xffd166)
        .setTitle('🏆 WEEKLY XP LEADERBOARD')
        .setDescription([
            '## ⚡ Weekly XP Podium',
            '',
            ...lines,
            '',
            `**Week:** \`${weekKey}\` · **Top 3 XP:** ${total.toLocaleString()} XP`
        ].join('\n'))
        .setFooter({ text: 'Dragon Code • Weekly XP Recap • Every Sunday' })
        .setTimestamp();
    if (withImage) embed.setImage('attachment://weekly-xp-podium.png');
    return embed;
}

/* Week key to post right now, or null when nothing is due.
 * The recap is due from Sunday at the configured UTC hour onward. If the bot
 * was offline for that slot, the most recent unposted Sunday recap is caught
 * up until the next Sunday slot arrives — so an outage never loses a week. */
function getRecapDueWeekKey(now = Date.now()) {
    const date = new Date(now);
    const candidate = new Date(Date.UTC(
        date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(),
        getPostHourUtc(), 0, 0, 0
    ));
    candidate.setUTCDate(candidate.getUTCDate() - date.getUTCDay()); // most recent Sunday
    if (candidate.getTime() > now) candidate.setUTCDate(candidate.getUTCDate() - 7);
    const weekKey = getWeekKey(candidate.getTime());
    if (metaGet(`weeklyxp:posted:${weekKey}`)) return null;
    return weekKey;
}

function isWeeklyRecapDue(now = Date.now()) {
    return getRecapDueWeekKey(now) !== null;
}

async function postWeeklyRecap(client, { now = Date.now(), force = false, weekKey = null } = {}) {
    const key = weekKey || getWeekKey(now);
    if (!force && metaGet(`weeklyxp:posted:${key}`)) {
        return { ok: false, alreadyPosted: true, weekKey: key, message: `Weekly XP recap for ${key} was already posted.` };
    }

    let channel = null;
    const channelId = getWeeklyXpChannel();
    try {
        channel = await client?.channels?.fetch?.(channelId);
    } catch {
        channel = null;
    }
    if (!channel) {
        try {
            channel = client?.channels?.cache?.get?.(channelId) || null;
        } catch {
            channel = null;
        }
    }
    if (!channel || !channel.isTextBased?.()) {
        return { ok: false, weekKey: key, message: 'The weekly XP channel is unavailable.' };
    }

    const top = getWeeklyTopForWeek(key, 3);
    const avatars = new Map();
    for (const entry of top) {
        try {
            const user = await client?.users?.fetch?.(entry.userId);
            const buffer = await fetchAvatarBuffer(user);
            if (buffer) avatars.set(entry.userId, buffer);
            entry.username = user?.globalName || user?.username || entry.userId;
        } catch {
            entry.username = entry.userId;
        }
    }

    let png = null;
    try {
        png = await renderPodiumCard(top, { weekLabel: key, avatars });
    } catch (error) {
        console.error('Weekly XP podium render failed:', error.message);
    }

    const embed = buildWeeklyRecapEmbed(top, { weekKey: key, withImage: Boolean(png) });
    try {
        await channel.send({
            embeds: [embed],
            files: png ? [{ attachment: png, name: 'weekly-xp-podium.png' }] : [],
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        return { ok: false, weekKey: key, message: `Could not post the weekly XP recap: ${error.message}` };
    }

    metaSet(`weeklyxp:posted:${key}`, String(now));
    return { ok: true, weekKey: key, top, message: `Weekly XP recap posted for ${key}.` };
}

async function maybePostWeeklyRecap(client, now = Date.now()) {
    const weekKey = getRecapDueWeekKey(now);
    if (!weekKey) return { skipped: true };
    return postWeeklyRecap(client, { now, weekKey });
}

module.exports = {
    DEFAULT_WEEKLY_XP_CHANNEL_ID,
    DEFAULT_POST_HOUR_UTC,
    getWeeklyXpChannel,
    setWeeklyXpChannel,
    getPostHourUtc,
    getWeekKey,
    recordWeeklyXP,
    getWeeklyTopForWeek,
    getWeeklyTop,
    renderPodiumCard,
    buildWeeklyRecapEmbed,
    getRecapDueWeekKey,
    isWeeklyRecapDue,
    postWeeklyRecap,
    maybePostWeeklyRecap,
    fetchAvatarBuffer
};
