/*
 * Per-message stats buffer.
 *
 * Before this module, every counted message ran ~7 SQLite write transactions
 * (users xp, chat streak, xp streak, yearly_stats, weekly_xp). Now handleXP
 * only buffers deltas in memory; one transaction flushes every user's:
 *   • users.xp / totalMessageCount / lastSeenAt
 *   • yearly_stats.xpEarned / messagesSent
 *   • weekly_xp.xpEarned / messages
 * every 15 seconds (or early when the buffer is large, and on process exit).
 *
 * Streaks are handled by a per-user "already recorded today" cache in
 * handleXP, so they normally cause zero writes per message.
 */
const db = require('../../database');

const FLUSH_INTERVAL_MS = 15_000;
const MAX_PENDING_USERS = 500;

const pending = new Map();
let flushTimer = null;

function floorInt(value, min = 0) {
    return Math.max(min, Math.floor(Number(value) || 0));
}

function ensureTimer() {
    if (flushTimer) return;
    flushTimer = setInterval(() => flushPendingStats(), FLUSH_INTERVAL_MS);
    if (typeof flushTimer.unref === 'function') flushTimer.unref();
}

/* Buffer one counted message's stats deltas for a user. */
function queueUserStats({ userId, xp = 0, messages = 1, now = Date.now() } = {}) {
    if (!userId) return;
    const gained = floorInt(xp);
    const count = floorInt(messages, 1);

    let entry = pending.get(userId);
    if (!entry) {
        entry = {
            xp: 0,
            messages: 0,
            lastSeenAt: new Date(now).toISOString(),
            years: new Map(),
            weeks: new Map()
        };
        pending.set(userId, entry);
    }
    entry.xp += gained;
    entry.messages += count;
    entry.lastSeenAt = new Date(now).toISOString();

    const year = new Date(now).getUTCFullYear();
    let yearBucket = entry.years.get(year);
    if (!yearBucket) {
        yearBucket = { xp: 0, messages: 0, ts: now };
        entry.years.set(year, yearBucket);
    }
    yearBucket.xp += gained;
    yearBucket.messages += count;
    if (now > yearBucket.ts) yearBucket.ts = now;

    if (gained > 0) {
        let weekKey = null;
        try {
            weekKey = require('./weeklyXp').getWeekKey(now);
        } catch {
            weekKey = null;
        }
        if (weekKey) {
            let weekBucket = entry.weeks.get(weekKey);
            if (!weekBucket) {
                weekBucket = { xp: 0, messages: 0, ts: now };
                entry.weeks.set(weekKey, weekBucket);
            }
            weekBucket.xp += gained;
            weekBucket.messages += count;
            if (now > weekBucket.ts) weekBucket.ts = now;
        }
    }

    if (pending.size >= MAX_PENDING_USERS) flushPendingStats();
    else ensureTimer();
}

/* XP already buffered for this user but not yet written to users.xp. */
function getPendingXP(userId) {
    return pending.get(userId)?.xp || 0;
}

/*
 * Write every buffered user in ONE SQLite transaction. Synchronous, so it is
 * safe to call from process exit handlers.
 * Returns the number of users flushed.
 */
function flushPendingStats() {
    if (pending.size === 0) return 0;
    const batch = [...pending.entries()];
    pending.clear();

    let yearlyRecap = null;
    let weeklyXp = null;
    try {
        yearlyRecap = require('./yearlyRecap');
        weeklyXp = require('./weeklyXp');
    } catch (error) {
        console.error('Stats buffer dependencies failed to load:', error.message);
    }

    try {
        db.transaction(() => {
            for (const [userId, entry] of batch) {
                // 1) Lifetime user totals (the row already exists — handleXP
                //    creates new users immediately so level-ups can update it).
                db.prepare(`
                    UPDATE users
                    SET xp = xp + ?, totalMessageCount = totalMessageCount + ?, lastSeenAt = ?
                    WHERE userId = ?
                `).run(entry.xp, entry.messages, entry.lastSeenAt, userId);

                // 2) Yearly recap counters (after the user row is current, so a
                //    first-year baseline seeded here includes this batch once).
                if (yearlyRecap) {
                    for (const [, bucket] of entry.years) {
                        yearlyRecap.recordMessageActivity(userId, bucket.xp, bucket.ts, bucket.messages);
                    }
                }

                // 3) Weekly XP leaderboard counters.
                if (weeklyXp) {
                    for (const [, bucket] of entry.weeks) {
                        if (bucket.xp > 0) {
                            weeklyXp.recordWeeklyXP(userId, bucket.xp, bucket.ts, bucket.messages);
                        }
                    }
                }
            }
        })();
        return batch.length;
    } catch (error) {
        console.error('Message stats flush failed:', error.message);
        // Put the batch back so the next flush retries it.
        for (const [userId, entry] of batch) {
            if (!pending.has(userId)) pending.set(userId, entry);
        }
        ensureTimer();
        return 0;
    }
}

function stopStatsBuffer() {
    if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
    }
}

// Never lose buffered stats on a normal shutdown (Ctrl+C, kill, exit).
process.once('exit', () => {
    try {
        flushPendingStats();
    } catch {
        /* process is exiting */
    }
});

module.exports = {
    FLUSH_INTERVAL_MS,
    queueUserStats,
    getPendingXP,
    flushPendingStats,
    stopStatsBuffer
};
