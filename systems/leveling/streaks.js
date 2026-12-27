/*
 * Chat and XP streak tracking.
 *
 * Two independent active-day streaks per user, stored in `activity_streaks`
 * (SQLite, so restarts keep them):
 *   kind = 'chat' → at least one counted message sent that UTC day
 *   kind = 'xp'   → XP actually earned that day
 *
 * Reaching 10, 20, 30 … consecutive days posts a milestone embed to
 * STREAK_NOTIFY_CHANNEL_ID (1504407044164161627). `streak_milestones` has a
 * PRIMARY KEY on (userId, kind, milestone) so each user is notified at most
 * once per milestone, even across restarts.
 */
const { EmbedBuilder } = require('discord.js');
const db = require('../../database');

const STREAK_NOTIFY_CHANNEL_ID = '1504407044164161627';
const MILESTONE_STEP = 10;
const KINDS = ['chat', 'xp'];

db.exec(`
CREATE TABLE IF NOT EXISTS activity_streaks (
    userId TEXT NOT NULL,
    kind TEXT NOT NULL,
    currentStreak INTEGER NOT NULL DEFAULT 0,
    longestStreak INTEGER NOT NULL DEFAULT 0,
    lastActiveDay TEXT,
    lastMilestone INTEGER NOT NULL DEFAULT 0,
    updatedAt INTEGER NOT NULL,
    PRIMARY KEY (userId, kind)
);
CREATE TABLE IF NOT EXISTS streak_milestones (
    userId TEXT NOT NULL,
    kind TEXT NOT NULL,
    milestone INTEGER NOT NULL,
    notifiedAt INTEGER NOT NULL,
    PRIMARY KEY (userId, kind, milestone)
);
`);

function dayKey(now = Date.now()) {
    return new Date(now).toISOString().slice(0, 10);
}

function shiftDayKey(key, delta) {
    const [y, m, d] = String(key).split('-').map(Number);
    const date = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
    date.setUTCDate(date.getUTCDate() + delta);
    return date.toISOString().slice(0, 10);
}

function normalizeKind(kind) {
    return kind === 'xp' ? 'xp' : 'chat';
}

function getStreakRow(userId, kind) {
    const normalized = normalizeKind(kind);
    try {
        return db.prepare('SELECT * FROM activity_streaks WHERE userId = ? AND kind = ?')
            .get(userId, normalized) || null;
    } catch {
        return null;
    }
}

function getStreak(userId, kind) {
    const row = getStreakRow(userId, kind);
    if (!row) return { kind: normalizeKind(kind), currentStreak: 0, longestStreak: 0, lastActiveDay: null };
    return {
        kind: row.kind,
        currentStreak: Number(row.currentStreak) || 0,
        longestStreak: Number(row.longestStreak) || 0,
        lastActiveDay: row.lastActiveDay
    };
}

/*
 * Record activity for today. Returns { streak, longest, milestone } where
 * `milestone` is set only the FIRST time a 10/20/30… day milestone is
 * reached (the unique row in streak_milestones reserves the notification).
 */
function recordActivity(userId, kind, now = Date.now()) {
    if (!userId) return { streak: 0, longest: 0, milestone: null };
    const normalized = normalizeKind(kind);
    const today = dayKey(now);
    try {
        return db.transaction(() => {
            const row = getStreakRow(userId, normalized);
            if (row && row.lastActiveDay === today) {
                const streakNow = Number(row.currentStreak) || 0;
                let milestone = null;
                // Retry path: if a milestone delivery failed and was released
                // earlier today, claim it again on the next activity.
                if (streakNow >= MILESTONE_STEP && streakNow % MILESTONE_STEP === 0) {
                    const info = db.prepare(`
                        INSERT OR IGNORE INTO streak_milestones (userId, kind, milestone, notifiedAt)
                        VALUES (?, ?, ?, ?)
                    `).run(userId, normalized, streakNow, now);
                    if (info.changes === 1) {
                        milestone = streakNow;
                        db.prepare('UPDATE activity_streaks SET lastMilestone = ? WHERE userId = ? AND kind = ?')
                            .run(streakNow, userId, normalized);
                    }
                }
                return {
                    streak: streakNow,
                    longest: Number(row.longestStreak) || 0,
                    milestone
                };
            }
            const yesterday = shiftDayKey(today, -1);
            const continued = Boolean(row && row.lastActiveDay === yesterday);
            const streak = continued ? (Number(row.currentStreak) || 0) + 1 : 1;
            const longest = Math.max(Number(row?.longestStreak) || 0, streak);

            db.prepare(`
                INSERT INTO activity_streaks
                    (userId, kind, currentStreak, longestStreak, lastActiveDay, lastMilestone, updatedAt)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(userId, kind) DO UPDATE SET
                    currentStreak = excluded.currentStreak,
                    longestStreak = excluded.longestStreak,
                    lastActiveDay = excluded.lastActiveDay,
                    updatedAt = excluded.updatedAt
            `).run(
                userId, normalized, streak, longest, today,
                Math.max(Number(row?.lastMilestone) || 0, streak >= MILESTONE_STEP && streak % MILESTONE_STEP === 0 ? streak : 0),
                now
            );

            let milestone = null;
            if (streak >= MILESTONE_STEP && streak % MILESTONE_STEP === 0) {
                const info = db.prepare(`
                    INSERT OR IGNORE INTO streak_milestones (userId, kind, milestone, notifiedAt)
                    VALUES (?, ?, ?, ?)
                `).run(userId, normalized, streak, now);
                if (info.changes === 1) {
                    milestone = streak;
                    db.prepare('UPDATE activity_streaks SET lastMilestone = ? WHERE userId = ? AND kind = ?')
                        .run(streak, userId, normalized);
                }
            }
            return { streak, longest, milestone };
        })();
    } catch (error) {
        console.error('Streak update failed:', error.message);
        return { streak: 0, longest: 0, milestone: null };
    }
}

function buildStreakMilestoneEmbed({ userId, username = null, kind = 'chat', streak = MILESTONE_STEP } = {}) {
    const normalized = normalizeKind(kind);
    const label = normalized === 'xp' ? 'XP' : 'CHAT';
    const displayName = username || `User ${userId}`;
    const streakValue = Number(streak) || MILESTONE_STEP;
    const next = Math.ceil((streakValue + 1) / MILESTONE_STEP) * MILESTONE_STEP;
    return new EmbedBuilder()
        .setColor(normalized === 'xp' ? 0x9b5cff : 0xff8a00)
        .setTitle(`🔥 ${streakValue}-DAY ${label} STREAK MILESTONE!`)
        .setDescription(`**${displayName}** just kept a **${streakValue}-day ${label.toLowerCase()} streak** alive!`)
        .addFields(
            { name: '👤 Member', value: `<@${userId}>\n**${displayName}**`, inline: true },
            { name: '🔥 Streak', value: `**${streakValue} days**`, inline: true },
            { name: '🎯 Next Milestone', value: `**${next} days**`, inline: true },
            { name: '🏷️ Streak Type', value: normalized === 'xp' ? '⚡ XP Streak' : '💬 Chat Streak', inline: true }
        )
        .setFooter({ text: 'Dragon Code • Streak Milestone Notifications • every 10 days' })
        .setTimestamp();
}

async function sendStreakMilestone(client, payload) {
    let username = payload.username;
    if (!username && client?.users?.fetch) {
        try {
            const user = await client.users.fetch(payload.userId);
            username = user?.globalName || user?.username || null;
        } catch {
            username = null;
        }
    }
    const embed = buildStreakMilestoneEmbed({ ...payload, username });
    let channel = null;
    try {
        channel = client?.channels?.cache?.get?.(STREAK_NOTIFY_CHANNEL_ID) || null;
        if (!channel && client?.channels?.fetch) channel = await client.channels.fetch(STREAK_NOTIFY_CHANNEL_ID);
    } catch {
        channel = null;
    }
    if (!channel || !channel.isTextBased?.()) return false;
    try {
        await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
        return true;
    } catch (error) {
        console.error('Streak milestone notification failed:', error.message);
        return false;
    }
}

/*
 * Undo a milestone claim when the notification could not be delivered, so the
 * next activity retries instead of the milestone being lost forever.
 */
function releaseStreakMilestone(userId, kind, milestone) {
    if (!userId) return false;
    const normalized = normalizeKind(kind);
    const value = Number(milestone) || 0;
    if (value <= 0) return false;
    try {
        const info = db.prepare('DELETE FROM streak_milestones WHERE userId = ? AND kind = ? AND milestone = ?')
            .run(userId, normalized, value);
        if (info.changes > 0) {
            db.prepare(`
                UPDATE activity_streaks
                SET lastMilestone = CASE WHEN lastMilestone = ? THEN 0 ELSE lastMilestone END
                WHERE userId = ? AND kind = ?
            `).run(value, userId, normalized);
            return true;
        }
        return false;
    } catch (error) {
        console.error('Streak milestone release failed:', error.message);
        return false;
    }
}

module.exports = {
    STREAK_NOTIFY_CHANNEL_ID,
    MILESTONE_STEP,
    KINDS,
    dayKey,
    shiftDayKey,
    getStreak,
    recordActivity,
    releaseStreakMilestone,
    buildStreakMilestoneEmbed,
    sendStreakMilestone
};
