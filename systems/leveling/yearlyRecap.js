/*
 * Yearly user recap.
 *
 * Tracks per-year activity in `yearly_stats`:
 *   xpEarned, messagesSent, workCompleted, creditsEarned, highestLevel
 * and DM's each eligible member a personalized recap (embed + canvas card)
 * once per year. `yearly_recap_log` makes the DM idempotent per (year, user)
 * so a restart or repeated run never sends the same recap twice.
 *
 * Credits earned are recorded by transactionLogger for positive income rows
 * (transfers / deposits are excluded so moving your own money is not income).
 *
 * The first tracking year seeds a user's row from their existing lifetime
 * totals, so the first annual recap is useful even though tracking started
 * mid-year. Later years start from zero and count exactly.
 */
const { EmbedBuilder } = require('discord.js');
const dmGuard = require('../discord/dmGuard');
const db = require('../../database');

const META_TRACKING_START = 'recap:trackingStartYear';
const META_YEAR = 'recap:year';
const AUTO_WINDOW_DAYS = 7;
const BOT_ACCOUNT_IDS = new Set(['1505829367631183963']);

/* Positive transactions of these types are wallet moves, not new income. */
const CREDIT_EXCLUDED_TYPES = new Set([
    'transfer_credit', 'trade_in', 'credits_give', 'auto_deposit',
    'tax_share', 'allowance', 'reserve_deposit', 'deposit', 'withdraw'
]);

db.exec(`
CREATE TABLE IF NOT EXISTS yearly_stats (
    year INTEGER NOT NULL,
    userId TEXT NOT NULL,
    xpEarned INTEGER NOT NULL DEFAULT 0,
    messagesSent INTEGER NOT NULL DEFAULT 0,
    workCompleted INTEGER NOT NULL DEFAULT 0,
    creditsEarned INTEGER NOT NULL DEFAULT 0,
    highestLevel INTEGER NOT NULL DEFAULT 0,
    baselineSeeded INTEGER NOT NULL DEFAULT 0,
    updatedAt INTEGER NOT NULL,
    PRIMARY KEY (year, userId)
);
CREATE TABLE IF NOT EXISTS yearly_recap_log (
    year INTEGER NOT NULL,
    userId TEXT NOT NULL,
    status TEXT NOT NULL,
    sentAt INTEGER NOT NULL,
    note TEXT,
    PRIMARY KEY (year, userId)
);
`);

// Safe additive migration for databases created before baselineSeeded existed.
try {
    db.prepare('ALTER TABLE yearly_stats ADD COLUMN baselineSeeded INTEGER NOT NULL DEFAULT 0').run();
} catch { /* column already exists */ }

let createCanvas;
let loadImage;
try {
    ({ createCanvas, loadImage } = require('@napi-rs/canvas'));
} catch {
    /* canvas unavailable: recap falls back to embed-only */
}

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
        console.error('Yearly recap meta write failed:', error.message);
    }
}

function utcYear(now = Date.now()) {
    return new Date(now).getUTCFullYear();
}

function trackingStartYear() {
    const stored = metaGet(META_TRACKING_START);
    if (stored && /^\d{4}$/.test(stored)) return Number(stored);
    const year = utcYear();
    metaSet(META_TRACKING_START, String(year));
    return year;
}

function getConfiguredRecapYear() {
    const raw = metaGet(META_YEAR);
    const year = Number(raw);
    return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null;
}

function setRecapYear(year) {
    const value = Number(year);
    if (!Number.isInteger(value) || value < 2000 || value > 2100) {
        throw new Error('Recap year must be a whole number between 2000 and 2100.');
    }
    metaSet(META_YEAR, String(value));
    return value;
}

function resolveRecapYear(explicitYear = null, now = Date.now()) {
    const value = Number(explicitYear);
    if (Number.isInteger(value) && value >= 2000 && value <= 2100) return value;
    return getConfiguredRecapYear() ?? utcYear(now);
}

function safeUser(userId) {
    try {
        return db.prepare('SELECT * FROM users WHERE userId = ?').get(userId) || null;
    } catch {
        return null;
    }
}

function xpLevel(xp) {
    try {
        return require('./levelingSystem').getLevelFromXP(Number(xp) || 0);
    } catch {
        return 0;
    }
}

function currentUserLevel(userId) {
    const user = safeUser(userId);
    if (!user) return 0;
    return Math.max(Number(user.level || 0), xpLevel(user.xp));
}

function estimateCreditsInYear(userId, year) {
    try {
        const start = Date.UTC(year, 0, 1);
        const end = Date.UTC(year + 1, 0, 1);
        const excluded = [...CREDIT_EXCLUDED_TYPES];
        const placeholders = excluded.map(() => '?').join(',');
        const row = db.prepare(`
            SELECT COALESCE(SUM(amount), 0) AS total FROM transactions
            WHERE userId = ? AND amount > 0 AND timestamp >= ? AND timestamp < ?
              AND type NOT IN (${placeholders})
        `).get(userId, start, end, ...excluded);
        return Math.max(0, Number(row?.total || 0));
    } catch {
        return 0;
    }
}

/* First-year baseline: reads the user's already-updated lifetime record. */
function insertBaselineRow(userId, year, now) {
    const user = safeUser(userId) || {};
    if (year !== trackingStartYear()) return false;
    const credits = estimateCreditsInYear(userId, year);
    db.prepare(`
        INSERT OR IGNORE INTO yearly_stats
            (year, userId, xpEarned, messagesSent, workCompleted, creditsEarned, highestLevel, baselineSeeded, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
        year,
        userId,
        Number(user.xp || 0),
        Number(user.totalMessageCount || 0),
        Number(user.lifetimeWorkCount || 0),
        credits > 0 ? credits : Number(user.lifetimeWorkEarnings || 0),
        Math.max(Number(user.level || 0), xpLevel(user.xp)),
        now
    );
    return true;
}

function hasStatsRow(userId, year) {
    return Boolean(db.prepare('SELECT 1 AS hit FROM yearly_stats WHERE year = ? AND userId = ?').get(year, userId));
}

/* Called from handleXP after the user's xp / totalMessageCount were updated. */
function recordMessageActivity(userId, xpGained = 0, now = Date.now(), messageCount = 1) {
    if (!userId) return;
    const year = utcYear(now);
    const xp = Math.max(0, Math.floor(Number(xpGained) || 0));
    const count = Math.max(1, Math.floor(Number(messageCount) || 1));
    try {
        if (!hasStatsRow(userId, year)) {
            if (insertBaselineRow(userId, year, now)) return;
            const level = currentUserLevel(userId);
            db.prepare(`
                INSERT INTO yearly_stats
                    (year, userId, xpEarned, messagesSent, workCompleted, creditsEarned, highestLevel, updatedAt)
                VALUES (?, ?, ?, ?, 0, 0, ?, ?)
            `).run(year, userId, xp, count, level, now);
            return;
        }
        db.prepare(`
            UPDATE yearly_stats
            SET xpEarned = xpEarned + ?, messagesSent = messagesSent + ?,
                highestLevel = MAX(highestLevel, ?), updatedAt = ?
            WHERE year = ? AND userId = ?
        `).run(xp, count, currentUserLevel(userId), now, year, userId);
    } catch (error) {
        console.error('Yearly stats update failed:', error.message);
    }
}

function recordWork(userId, now = Date.now()) {
    if (!userId) return;
    const year = utcYear(now);
    try {
        if (!hasStatsRow(userId, year)) {
            if (insertBaselineRow(userId, year, now)) return;
            const level = currentUserLevel(userId);
            db.prepare(`
                INSERT INTO yearly_stats
                    (year, userId, xpEarned, messagesSent, workCompleted, creditsEarned, highestLevel, updatedAt)
                VALUES (?, ?, 0, 0, 1, 0, ?, ?)
            `).run(year, userId, level, now);
            return;
        }
        db.prepare(`
            UPDATE yearly_stats SET workCompleted = workCompleted + 1, updatedAt = ?
            WHERE year = ? AND userId = ?
        `).run(now, year, userId);
    } catch (error) {
        console.error('Yearly work update failed:', error.message);
    }
}

function recordLevel(userId, level, now = Date.now()) {
    if (!userId) return;
    const year = utcYear(now);
    const value = Math.max(0, Math.floor(Number(level) || 0));
    try {
        if (!hasStatsRow(userId, year)) {
            if (insertBaselineRow(userId, year, now)) {
                db.prepare(`
                    UPDATE yearly_stats SET highestLevel = MAX(highestLevel, ?), updatedAt = ?
                    WHERE year = ? AND userId = ?
                `).run(value, now, year, userId);
                return;
            }
            db.prepare(`
                INSERT INTO yearly_stats
                    (year, userId, xpEarned, messagesSent, workCompleted, creditsEarned, highestLevel, updatedAt)
                VALUES (?, ?, 0, 0, 0, 0, ?, ?)
            `).run(year, userId, value, now);
            return;
        }
        db.prepare(`
            UPDATE yearly_stats SET highestLevel = MAX(highestLevel, ?), updatedAt = ?
            WHERE year = ? AND userId = ?
        `).run(value, now, year, userId);
    } catch (error) {
        console.error('Yearly level update failed:', error.message);
    }
}

/* Called by transactionLogger for every logged transaction. Only positive
 * income counts; transfers, deposits and the bot account are ignored. */
function recordTransactionIncome(userId, type, amount, now = Date.now()) {
    if (!userId || BOT_ACCOUNT_IDS.has(String(userId))) return;
    if (CREDIT_EXCLUDED_TYPES.has(String(type))) return;
    const value = Math.floor(Number(amount) || 0);
    if (value <= 0) return;
    const year = utcYear(now);
    try {
        if (!hasStatsRow(userId, year)) {
            if (insertBaselineRow(userId, year, now)) {
                const row = db.prepare('SELECT creditsEarned FROM yearly_stats WHERE year = ? AND userId = ?')
                    .get(year, userId);
                if (Number(row?.creditsEarned || 0) < value) {
                    db.prepare(`
                        UPDATE yearly_stats SET creditsEarned = creditsEarned + ?, updatedAt = ?
                        WHERE year = ? AND userId = ?
                    `).run(value, now, year, userId);
                }
                return;
            }
            const level = currentUserLevel(userId);
            db.prepare(`
                INSERT INTO yearly_stats
                    (year, userId, xpEarned, messagesSent, workCompleted, creditsEarned, highestLevel, updatedAt)
                VALUES (?, ?, 0, 0, 0, ?, ?, ?)
            `).run(year, userId, value, level, now);
            return;
        }
        db.prepare(`
            UPDATE yearly_stats SET creditsEarned = creditsEarned + ?, updatedAt = ?
            WHERE year = ? AND userId = ?
        `).run(value, now, year, userId);
    } catch (error) {
        console.error('Yearly credits update failed:', error.message);
    }
}

/* Bonus XP sources that do not go through chat (e.g. Lucky Mystery Box). */
function recordBonusXP(userId, amount, now = Date.now()) {
    if (!userId) return;
    const xp = Math.max(0, Math.floor(Number(amount) || 0));
    if (xp <= 0) return;
    const year = utcYear(now);
    try {
        if (!hasStatsRow(userId, year)) {
            // First tracked event: the baseline already read the updated user row.
            if (insertBaselineRow(userId, year, now)) return;
            const level = currentUserLevel(userId);
            db.prepare(`
                INSERT INTO yearly_stats
                    (year, userId, xpEarned, messagesSent, workCompleted, creditsEarned, highestLevel, updatedAt)
                VALUES (?, ?, ?, 0, 0, 0, ?, ?)
            `).run(year, userId, xp, level, now);
            return;
        }
        db.prepare(`
            UPDATE yearly_stats
            SET xpEarned = xpEarned + ?, highestLevel = MAX(highestLevel, ?), updatedAt = ?
            WHERE year = ? AND userId = ?
        `).run(xp, currentUserLevel(userId), now, year, userId);
    } catch (error) {
        console.error('Yearly bonus XP update failed:', error.message);
    }
}

function getYearBadges(userId, year) {
    let definitions = [];
    try {
        definitions = require('../economy/questManager').BADGES || [];
    } catch {
        definitions = [];
    }
    try {
        const rows = db.prepare('SELECT badgeId, earnedAt FROM badges WHERE userId = ?').all(userId);
        return rows
            .filter(row => {
                const parsed = Date.parse(row.earnedAt);
                if (!Number.isNaN(parsed)) return new Date(parsed).getUTCFullYear() === year;
                return String(row.earnedAt || '').startsWith(`${year}-`);
            })
            .map(row => {
                const def = definitions.find(entry => entry.id === row.badgeId);
                return {
                    id: row.badgeId,
                    name: def?.name || row.badgeId,
                    emoji: def?.emoji || '🏅',
                    earnedAt: row.earnedAt
                };
            });
    } catch {
        return [];
    }
}

function getYearStreakMilestones(userId, year) {
    try {
        const rows = db.prepare('SELECT kind, milestone, notifiedAt FROM streak_milestones WHERE userId = ?').all(userId);
        return rows
            .filter(row => new Date(Number(row.notifiedAt)).getUTCFullYear() === year)
            .map(row => ({ kind: row.kind, milestone: Number(row.milestone) || 0 }));
    } catch {
        return [];
    }
}

function getExtraStats(userId, user, year) {
    const count = (sql, ...params) => {
        try {
            return Number(db.prepare(sql).get(...params)?.n || 0);
        } catch {
            return 0;
        }
    };
    const fishCaughtYear = count(
        'SELECT COUNT(*) AS n FROM fishing_inventory WHERE userId = ? AND substr(caughtAt, 1, 4) = ?',
        userId, String(year)
    );
    const fishCaught = fishCaughtYear || (year === trackingStartYear() ? Number(user?.fishCount || 0) : 0);
    const streaks = {};
    try {
        for (const row of db.prepare(
            'SELECT kind, currentStreak, longestStreak FROM activity_streaks WHERE userId = ?'
        ).all(userId)) {
            streaks[row.kind] = {
                current: Number(row.currentStreak) || 0,
                longest: Number(row.longestStreak) || 0
            };
        }
    } catch {
        /* table missing in a very old database — optional stat */
    }
    return {
        dragonsOwned: count('SELECT COUNT(*) AS n FROM dragons WHERE userId = ?', userId),
        fishCaught,
        oreMined: count('SELECT COALESCE(totalOreFound, 0) AS n FROM mining_profile WHERE userId = ?', userId),
        questsClaimed: count('SELECT COALESCE(questsClaimed, 0) AS n FROM quest_stats WHERE userId = ?', userId),
        dailyStreak: Number(user?.dailyStreak || 0),
        prestigeLevel: Number(user?.prestigeLevel || 0),
        crimeSuccess: Number(user?.crimeSuccess || 0),
        wallet: Number(user?.wallet || 0),
        bank: Number(user?.bank || 0),
        streaks
    };
}

function getAnnualRecap(userId, year, now = Date.now()) {
    const y = Number(year);
    const user = safeUser(userId);
    const tracked = db.prepare('SELECT * FROM yearly_stats WHERE year = ? AND userId = ?').get(y, userId);
    const badges = getYearBadges(userId, y);
    const streakMilestones = getYearStreakMilestones(userId, y);
    const currentLevel = Math.max(Number(user?.level || 0), xpLevel(user?.xp || 0));
    const eligible = Boolean(user && (
        tracked ||
        Number(user.xp || 0) > 0 ||
        Number(user.totalMessageCount || 0) > 0 ||
        Number(user.lifetimeWorkCount || 0) > 0 ||
        Number(user.wallet || 0) > 0 ||
        Number(user.bank || 0) > 0 ||
        Number(user.fishCount || 0) > 0 ||
        Number(user.dailyStreak || 0) > 0 ||
        Number(user.crimeSuccess || 0) > 0 ||
        badges.length > 0
    ));

    let stats;
    let estimated = false;
    if (tracked) {
        stats = {
            xpEarned: Number(tracked.xpEarned || 0),
            messagesSent: Number(tracked.messagesSent || 0),
            workCompleted: Number(tracked.workCompleted || 0),
            creditsEarned: Number(tracked.creditsEarned || 0),
            highestLevel: Number(tracked.highestLevel || 0) || (y === trackingStartYear() ? currentLevel : 0)
        };
        // Rows seeded from lifetime totals before yearly tracking began mix
        // pre-tracking history into the first year — disclose that in the recap.
        estimated = Number(tracked.baselineSeeded || 0) === 1;
    } else if (user && y === trackingStartYear()) {
        estimated = true;
        const credits = estimateCreditsInYear(userId, y) || Number(user.lifetimeWorkEarnings || 0);
        stats = {
            xpEarned: Number(user.xp || 0),
            messagesSent: Number(user.totalMessageCount || 0),
            workCompleted: Number(user.lifetimeWorkCount || 0),
            creditsEarned: credits,
            highestLevel: currentLevel
        };
    } else if (user && y === utcYear(now)) {
        estimated = true;
        const credits = estimateCreditsInYear(userId, y);
        stats = {
            xpEarned: Number(user.xp || 0),
            messagesSent: Number(user.totalMessageCount || 0),
            workCompleted: Number(user.lifetimeWorkCount || 0),
            creditsEarned: credits,
            highestLevel: currentLevel
        };
    } else {
        stats = { xpEarned: 0, messagesSent: 0, workCompleted: 0, creditsEarned: 0, highestLevel: 0 };
    }

    return {
        year: y,
        userId,
        eligible,
        estimated,
        ...stats,
        currentLevel,
        badges,
        streakMilestones,
        extra: getExtraStats(userId, user, y)
    };
}

function buildRecapEmbed(recap, { username = 'Member', withImage = false } = {}) {
    const badgeCount = recap.badges.length;
    const achievementLines = [];
    for (const badge of recap.badges.slice(0, 8)) {
        achievementLines.push(`${badge.emoji} ${badge.name}`);
    }
    if (badgeCount > 8) achievementLines.push(`+${badgeCount - 8} more badge${badgeCount - 8 === 1 ? '' : 's'}`);
    for (const milestone of recap.streakMilestones.slice(0, 6)) {
        achievementLines.push(`🔥 ${milestone.milestone}-day ${milestone.kind} streak milestone`);
    }
    if (recap.highestLevel > 0) achievementLines.push(`🏆 Reached Level ${recap.highestLevel}`);
    const extra = recap.extra || {};
    const streaks = extra.streaks || {};
    const extraLines = [
        `🐉 Dragons: **${Number(extra.dragonsOwned || 0).toLocaleString()}** · 🎣 Fish: **${Number(extra.fishCaught || 0).toLocaleString()}** · ⛏️ Ore: **${Number(extra.oreMined || 0).toLocaleString()}**`,
        `📜 Quests: **${Number(extra.questsClaimed || 0).toLocaleString()}** · 🔥 Daily streak: **${Number(extra.dailyStreak || 0)}** · 😈 Crimes: **${Number(extra.crimeSuccess || 0).toLocaleString()}**`,
        `💬 Best chat streak: **${Number(streaks.chat?.longest || 0)}** days · ⚡ Best XP streak: **${Number(streaks.xp?.longest || 0)}** days`,
        `💳 Wallet: 🪙${Number(extra.wallet || 0).toLocaleString()} · 🏦 Bank: 🪙${Number(extra.bank || 0).toLocaleString()} · 🌟 Prestige: ${Number(extra.prestigeLevel || 0)}`
    ];

    const embed = new EmbedBuilder()
        .setColor(0x00d4ff)
        .setTitle(`🎊 ${recap.year} YEAR IN REVIEW`)
        .setDescription(`**${username}**, here is your year in the Dragon Code network.`)
        .addFields(
            { name: '⚡ XP Earned', value: `**${Number(recap.xpEarned || 0).toLocaleString()} XP**`, inline: true },
            { name: '💬 Messages Sent', value: `**${Number(recap.messagesSent || 0).toLocaleString()}**`, inline: true },
            { name: '🏆 Level', value: `Current: **Lv ${recap.currentLevel}**\nHighest: **Lv ${recap.highestLevel}**`, inline: true },
            { name: '💼 Work Completed', value: `**${Number(recap.workCompleted || 0).toLocaleString()}** shift${Number(recap.workCompleted || 0) === 1 ? '' : 's'}`, inline: true },
            { name: '🪙 Credits Earned', value: `**🪙 ${Number(recap.creditsEarned || 0).toLocaleString()}**`, inline: true },
            { name: '🏅 Badges Earned', value: `**${badgeCount}** badge${badgeCount === 1 ? '' : 's'}`, inline: true },
            {
                name: '🎖️ Achievements & Milestones',
                value: (achievementLines.length
                    ? achievementLines.join('\n')
                    : 'No badges or streak milestones yet — the next year is yours.').slice(0, 1024),
                inline: false
            },
            { name: '📊 More Stats', value: extraLines.join('\n').slice(0, 1024), inline: false }
        )
        .setFooter({
            text: `Dragon Code • ${recap.year} Annual Recap${recap.estimated ? ' • includes lifetime totals from before yearly tracking' : ''}`
        })
        .setTimestamp();

    if (withImage) embed.setImage('attachment://yearly-recap.png');
    return embed;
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

async function renderRecapCard(recap, username = 'Member', avatarSource = null) {
    if (typeof createCanvas !== 'function') return null;
    const canvas = createCanvas(1000, 620);
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;

    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#050014');
    bg.addColorStop(0.5, '#0a0030');
    bg.addColorStop(1, '#020010');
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

    const glow = ctx.createRadialGradient(800, 140, 20, 800, 140, 340);
    glow.addColorStop(0, 'rgba(0,229,255,0.22)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    const cx = 850;
    const cy = 140;
    const radius = 82;
    let avatar = null;
    if (avatarSource) {
        try {
            avatar = await loadImage(avatarSource);
        } catch {
            avatar = null;
        }
    }
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (avatar) {
        ctx.drawImage(avatar, cx - radius, cy - radius, radius * 2, radius * 2);
    } else {
        ctx.fillStyle = '#0e2a4a';
        ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 72px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(username || 'M').slice(0, 1).toUpperCase(), cx, cy + 4);
    }
    ctx.restore();
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 5, 0, Math.PI * 2);
    ctx.strokeStyle = '#00e5ff';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#00e5ff';
    ctx.font = 'bold 26px monospace';
    ctx.fillText('YEAR IN REVIEW', 60, 80);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 96px sans-serif';
    ctx.fillText(String(recap.year), 56, 176);
    ctx.fillStyle = 'rgba(226,232,240,0.9)';
    ctx.font = 'bold 30px sans-serif';
    const shownName = String(username || 'Member');
    ctx.fillText(shownName.length > 20 ? `${shownName.slice(0, 19)}…` : shownName, 330, 110);
    ctx.fillStyle = 'rgba(0,229,255,0.85)';
    ctx.font = '18px monospace';
    ctx.fillText(`LEVEL ${recap.currentLevel}  •  HIGHEST LV ${recap.highestLevel}`, 330, 148);

    const stats = [
        { label: 'XP EARNED', text: `${Number(recap.xpEarned || 0).toLocaleString()} XP`, value: recap.xpEarned, color: '#00e5ff' },
        { label: 'MESSAGES SENT', text: `${Number(recap.messagesSent || 0).toLocaleString()}`, value: recap.messagesSent, color: '#9b5cff' },
        { label: 'CREDITS EARNED', text: `$${Number(recap.creditsEarned || 0).toLocaleString()}`, value: recap.creditsEarned, color: '#ffd166' },
        { label: 'WORK COMPLETED', text: `${Number(recap.workCompleted || 0).toLocaleString()} SHIFTS`, value: recap.workCompleted, color: '#57f287' }
    ];
    const maxLog = Math.max(1, ...stats.map(stat => Math.log10(1 + Math.max(0, Number(stat.value) || 0))));
    let y = 232;
    for (const stat of stats) {
        ctx.fillStyle = 'rgba(255,255,255,0.04)';
        roundRectPath(ctx, 60, y, 880, 70, 12);
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,229,255,0.18)';
        ctx.lineWidth = 1;
        roundRectPath(ctx, 60, y, 880, 70, 12);
        ctx.stroke();

        ctx.fillStyle = 'rgba(226,232,240,0.75)';
        ctx.font = 'bold 15px monospace';
        ctx.fillText(stat.label, 84, y + 27);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 25px monospace';
        ctx.fillText(stat.text, 84, y + 57);

        const barX = 480;
        const barW = 430;
        const barH = 18;
        const barY = y + 26;
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        roundRectPath(ctx, barX, barY, barW, barH, 9);
        ctx.fill();
        const magnitude = Math.log10(1 + Math.max(0, Number(stat.value) || 0));
        const widthRatio = Math.max(0.02, magnitude / maxLog);
        ctx.fillStyle = stat.color;
        roundRectPath(ctx, barX, barY, Math.max(barH, barW * widthRatio), barH, 9);
        ctx.fill();
        y += 84;
    }

    const extra = recap.extra || {};
    const streaks = extra.streaks || {};
    ctx.fillStyle = 'rgba(226,232,240,0.82)';
    ctx.font = '15px sans-serif';
    ctx.fillText(
        `BADGES ${recap.badges.length}  •  DRAGONS ${extra.dragonsOwned || 0}  •  QUESTS ${extra.questsClaimed || 0}  •  CHAT STREAK ${streaks.chat?.longest || 0}d  •  XP STREAK ${streaks.xp?.longest || 0}d`,
        60, 598
    );

    return canvas.toBuffer('image/png');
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

function getRecapLog(userId, year) {
    try {
        return db.prepare('SELECT * FROM yearly_recap_log WHERE year = ? AND userId = ?').get(year, userId) || null;
    } catch {
        return null;
    }
}

function logRecap(userId, year, status, note = null) {
    try {
        db.prepare(`
            INSERT INTO yearly_recap_log (year, userId, status, sentAt, note)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(year, userId) DO UPDATE SET
                status = excluded.status, sentAt = excluded.sentAt, note = excluded.note
        `).run(year, userId, String(status), Date.now(), note);
    } catch (error) {
        console.error('Yearly recap log write failed:', error.message);
    }
}

async function sendRecapDM(client, user, recap, { username = null } = {}) {
    const displayName = username || user?.globalName || user?.username || recap.userId;
    const avatarBuffer = await fetchAvatarBuffer(user);
    let png = null;
    try {
        png = await renderRecapCard(recap, displayName, avatarBuffer);
    } catch (error) {
        console.error('Yearly recap card render failed:', error.message);
    }
    const embed = buildRecapEmbed(recap, { username: displayName, withImage: Boolean(png) });
    const dm = await dmGuard.sendUser(user, {
        embeds: [embed],
        files: png ? [{ attachment: png, name: 'yearly-recap.png' }] : []
    });
    if (!dm.sent) {
        const reason = dm.blocked ? 'User left the server' : String(dm.error?.message || dm.error || 'User cannot receive DMs.');
        if (dm.blocked) {
            logRecap(recap.userId, recap.year, 'skipped', reason.slice(0, 200));
            return { ok: false, blocked: true, error: reason };
        }
        logRecap(recap.userId, recap.year, 'failed', reason.slice(0, 200));
        return { ok: false, error: reason };
    }
    logRecap(recap.userId, recap.year, 'sent');
    return { ok: true };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function sendYearlyRecaps(client, { year = resolveRecapYear(), onlyUserId = null, delayMs = null } = {}) {
    const summary = { year: Number(year), sent: 0, failed: 0, skipped: 0, total: 0 };
    const delay = delayMs ?? (onlyUserId ? 0 : 250);
    const seen = new Set();

    // Only members who are still in a server the bot can see are contacted.
    const handleMember = async (member) => {
        const userId = member?.id || member?.user?.id;
        if (!userId) return;
        const userKey = String(userId);
        if (seen.has(userKey)) return;
        seen.add(userKey);
        if (member.user?.bot) return;
        if (onlyUserId && userKey !== String(onlyUserId)) return;
        // Left the server (dmGuard block) → no DM.
        if (dmGuard.isBlocked(userId)) {
            summary.skipped += 1;
            return;
        }
        summary.total += 1;

        const existing = getRecapLog(userId, summary.year);
        if (existing && (existing.status === 'sent' || (!onlyUserId && existing.status === 'failed'))) {
            summary.skipped += 1;
            return;
        }
        const recap = getAnnualRecap(userId, summary.year);
        if (!recap.eligible) {
            summary.skipped += 1;
            return;
        }
        let user = member.user || null;
        if (!user && client?.users?.fetch) {
            user = await client.users.fetch(userId).catch(() => null);
        }
        if (!user) {
            summary.failed += 1;
            logRecap(userId, summary.year, 'failed', 'User record unavailable');
            return;
        }
        const username = member.displayName || user.globalName || user.username || userId;
        const result = await sendRecapDM(client, user, recap, { username });
        if (result.ok) summary.sent += 1;
        else if (result.blocked) summary.skipped += 1;
        else summary.failed += 1;
        if (delay > 0) await sleep(delay);
    };

    /*
     * Only members of the home server (GUILD_ID when set) receive recaps.
     * Without a configured GUILD_ID every cached guild is checked (tests).
     * Members who left the home server are caught by dmGuard below.
     */
    const homeGuildId = process.env.GUILD_ID || null;
    let targetGuilds = [];
    if (homeGuildId) {
        const guild = client?.guilds?.cache?.get?.(homeGuildId)
            || await client?.guilds?.fetch?.(homeGuildId).catch(() => null);
        if (guild) targetGuilds = [guild];
    } else if (client?.guilds?.cache?.size) {
        targetGuilds = [...client.guilds.cache.values()];
    }

    for (const guild of targetGuilds) {
        let members = null;
        try {
            members = await guild.members.fetch();
        } catch {
            members = guild.members.cache;
        }
        if (!members?.values) continue;
        for (const member of members.values()) {
            await handleMember(member);
        }
    }

    // No raw user fetch fallback: a user who is not in any server is never DM'd.

    return summary;
}

function isYearlyRecapDue(now = Date.now()) {
    const date = new Date(now);
    if (date.getUTCMonth() !== 0) return null;
    if (date.getUTCDate() > AUTO_WINDOW_DAYS) return null;
    const year = getConfiguredRecapYear() ?? (date.getUTCFullYear() - 1);
    if (metaGet(`recap:auto:${year}`)) return null;
    return year;
}

async function maybeRunScheduledRecap(client, now = Date.now()) {
    const year = isYearlyRecapDue(now);
    if (year === null) return { skipped: true };
    const summary = await sendYearlyRecaps(client, { year });
    metaSet(`recap:auto:${year}`, JSON.stringify({ at: now, ...summary }));
    return summary;
}

function getRecapStatus(year) {
    const rows = db.prepare(`
        SELECT status, COUNT(*) AS total FROM yearly_recap_log WHERE year = ? GROUP BY status
    `).all(Number(year));
    const status = { sent: 0, failed: 0 };
    for (const row of rows) status[row.status] = Number(row.total) || 0;
    let tracked = 0;
    try {
        tracked = Number(db.prepare('SELECT COUNT(*) AS n FROM yearly_stats WHERE year = ?').get(Number(year))?.n || 0);
    } catch {
        tracked = 0;
    }
    return { ...status, tracked };
}

module.exports = {
    AUTO_WINDOW_DAYS,
    CREDIT_EXCLUDED_TYPES,
    trackingStartYear,
    getConfiguredRecapYear,
    setRecapYear,
    resolveRecapYear,
    recordMessageActivity,
    recordWork,
    recordLevel,
    recordBonusXP,
    recordTransactionIncome,
    getAnnualRecap,
    buildRecapEmbed,
    renderRecapCard,
    fetchAvatarBuffer,
    getRecapLog,
    sendRecapDM,
    sendYearlyRecaps,
    isYearlyRecapDue,
    maybeRunScheduledRecap,
    getRecapStatus
};
