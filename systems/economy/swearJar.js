const { EmbedBuilder } = require('discord.js');
const db = require('../../database');

/* Channel that receives the swear-jar reports. */
const SWEAR_JAR_CHANNEL_ID = '1504365033637806134';

/*
 * Whole-word profanity list. Matching is done on word boundaries after
 * lowercasing and stripping common leetspeak, so "f*ck" style evasions are not
 * counted but plain swears and obvious substitutions are.
 */
const PROFANITY = [
    'fuck', 'fucking', 'fucked', 'fucker', 'shit', 'shitty', 'bullshit', 'bitch', 'bitches',
    'bastard', 'asshole', 'ass', 'damn', 'dammit', 'crap', 'piss', 'dick', 'cunt', 'wtf', 'stfu'
];
const PROFANITY_SET = new Set(PROFANITY);

db.exec(`
    CREATE TABLE IF NOT EXISTS swear_jar (
        userId TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0
    )
`);

function normalize(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/[@]/g, 'a')
        .replace(/[0]/g, 'o')
        .replace(/[1!|]/g, 'i')
        .replace(/[3]/g, 'e')
        .replace(/[$5]/g, 's');
}

/* Counts profanity words in a message. Returns 0 for clean text. */
function countSwears(text) {
    const words = normalize(text).match(/[a-z]+/g) ?? [];
    let count = 0;
    for (const word of words) {
        if (PROFANITY_SET.has(word)) count++;
    }
    return count;
}

/* Adds swears to a user's lifetime jar total and returns the new total. */
function addSwears(userId, amount) {
    db.prepare(`
        INSERT INTO swear_jar (userId, count) VALUES (?, ?)
        ON CONFLICT(userId) DO UPDATE SET count = count + excluded.count
    `).run(userId, amount);
    return getSwearCount(userId);
}

function getSwearCount(userId) {
    return db.prepare('SELECT count FROM swear_jar WHERE userId = ?').get(userId)?.count ?? 0;
}

/*
 * Admin/mod adjustment used by /swear add|remove. Delta may be positive or
 * negative; the stored count never drops below zero. Returns the previous
 * value, the new value, and how much actually changed.
 */
function adjustSwears(userId, delta) {
    if (!userId) return { ok: false, message: 'A user is required.' };
    const change = Number(delta);
    if (!Number.isInteger(change) || change === 0) {
        return { ok: false, message: 'Amount must be a valid non-zero whole number.' };
    }
    return db.transaction(() => {
        db.prepare('INSERT OR IGNORE INTO swear_jar (userId, count) VALUES (?, 0)').run(userId);
        const previous = Number(getSwearCount(userId)) || 0;
        const next = Math.max(0, previous + change);
        db.prepare('UPDATE swear_jar SET count = ? WHERE userId = ?').run(next, userId);
        return { ok: true, previous, current: next, applied: next - previous };
    })();
}

function addSwearsAdmin(userId, amount) {
    const value = Number(amount);
    if (!Number.isInteger(value) || value <= 0) {
        return { ok: false, message: 'Amount must be a positive whole number.' };
    }
    return adjustSwears(userId, value);
}

function removeSwears(userId, amount) {
    const value = Number(amount);
    if (!Number.isInteger(value) || value <= 0) {
        return { ok: false, message: 'Amount must be a positive whole number.' };
    }
    return adjustSwears(userId, -value);
}

function getSwearLeaderboard(limit = 10) {
    return db.prepare(`
        SELECT userId, count FROM swear_jar
        WHERE count > 0
        ORDER BY count DESC, userId ASC
        LIMIT ?
    `).all(limit);
}

function getSwearTotal() {
    const row = db.prepare('SELECT COALESCE(SUM(count), 0) AS total FROM swear_jar WHERE count > 0').get();
    return Number(row?.total || 0);
}

/* Shared visually styled leaderboard embed (used by /swear and /swear-leaderboard). */
function buildSwearLeaderboardEmbed(rows = [], { total = null } = {}) {
    const medals = ['🥇', '🥈', '🥉'];
    const maxCount = Math.max(1, ...rows.map(row => Number(row.count) || 0));
    const lines = rows.length
        ? rows.map((row, index) => {
            const count = Number(row.count) || 0;
            const medal = medals[index] || `**#${index + 1}**`;
            const blocks = Math.max(1, Math.round((count / maxCount) * 12));
            const bar = `\`${'█'.repeat(blocks)}${'░'.repeat(12 - blocks)}\``;
            return `${medal} <@${row.userId}> — **${count.toLocaleString()}** swears ${bar}`;
        })
        : ['_No swears recorded yet — the jar is squeaky clean._'];
    const sum = total === null || total === undefined
        ? rows.reduce((acc, row) => acc + (Number(row.count) || 0), 0)
        : Number(total);
    const embed = new EmbedBuilder()
        .setColor(0xffd166)
        .setTitle('🫙 SWEAR JAR LEADERBOARD')
        .setDescription(lines.join('\n'))
        .addFields(
            { name: '📊 Total logged', value: `**${sum.toLocaleString()}** swears`, inline: true },
            { name: '👑 Top offender', value: rows.length ? `<@${rows[0].userId}> — **${Number(rows[0].count).toLocaleString()}**` : '—', inline: true },
            { name: '🏦 Jar channel', value: `<#${SWEAR_JAR_CHANNEL_ID}>`, inline: true }
        )
        .setFooter({ text: 'Swear Jar • lifetime counts • admin/mod adjustments with /swear' })
        .setTimestamp();
    return embed;
}

module.exports = {
    SWEAR_JAR_CHANNEL_ID,
    PROFANITY,
    countSwears,
    addSwears,
    getSwearCount,
    adjustSwears,
    addSwearsAdmin,
    removeSwears,
    getSwearLeaderboard,
    getSwearTotal,
    buildSwearLeaderboardEmbed
};
