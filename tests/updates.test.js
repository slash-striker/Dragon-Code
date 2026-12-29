/*
 * Tests for the 12-feature bot update.
 *
 * Runs against the real SQLite database like the other suites and restores
 * everything it touches: throwaway `upd-test-*` users are purged before and
 * after, and bot_meta recap/weekly/capsule keys, the owner's sleep/activity
 * columns and ping subscriptions are snapshotted at load and restored in after().
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const db = require('../database');

const swearJar = require('../systems/economy/swearJar');
const swearCommand = require('../commands/swear');
const yearlyCommand = require('../commands/yearly-recap');
const yearlyRecap = require('../systems/leveling/yearlyRecap');
const weeklyXp = require('../systems/leveling/weeklyXp');
const streaks = require('../systems/leveling/streaks');
const capsules = require('../systems/economy/capsuleDrops');
const welcome = require('../events/guildMemberAdd');
const gifPing = require('../events/gifPing');
const mentionWatcher = require('../events/mentionWatcher');
const workCommand = require('../commands/work');
const { getUser, updateUser } = require('../systems/economy/userManager');
const { getRemainingTime, getCooldown } = require('../systems/economy/cooldownManager');
const { getItemQuantity } = require('../systems/economy/shopItems');

const { PermissionFlagsBits } = require('discord.js');

const OWNER = '1466461677783351447';
const LIGHT = '1543876836209991682';
const TARGET = '1505829367631183963';
const WORK_CHANNEL = '1504562791967756448';
const WEEKLY_CHANNEL = '1504407044164161627';
const STREAK_CHANNEL = '1504407044164161627';

const T1 = 'upd-test-u1';
const T2 = 'upd-test-u2';
const T3 = 'upd-test-u3';
const T4 = 'upd-test-u4';
const T5 = 'upd-test-u5';
const BOT = 'upd-test-bot';
const TEST_IDS = [T1, T2, T3, T4, T5, BOT];

const META_WHERE = "key LIKE 'recap:%' OR key LIKE 'weeklyxp:%' OR key LIKE 'capsule:%'";

const metaSnapshot = db.prepare(`SELECT key, value FROM bot_meta WHERE ${META_WHERE}`).all();
const ownerSnapshot = db.prepare('SELECT timezone, wakeTime, sleepTime, lastSeenAt FROM users WHERE userId = ?').get(OWNER);
const pingSnapshot = db.prepare('SELECT * FROM ping_subscriptions WHERE userId IN (?, ?)').all(OWNER, LIGHT);

function safeRun(sql, ...args) {
    try {
        return db.prepare(sql).run(...args);
    } catch {
        return null;
    }
}

function safeGet(sql, ...args) {
    try {
        return db.prepare(sql).get(...args);
    } catch {
        return null;
    }
}

function clearMeta(prefix) {
    safeRun('DELETE FROM bot_meta WHERE key LIKE ?', `${prefix}%`);
}

function purgeTestData() {
    for (const id of TEST_IDS) {
        for (const table of [
            'yearly_stats', 'yearly_recap_log', 'activity_streaks', 'streak_milestones',
            'weekly_xp', 'work_sessions', 'swear_jar', 'command_cooldowns',
            'transactions', 'inventory', 'quest_progress', 'quest_stats', 'badges',
            'fishing_inventory', 'mining_profile', 'dragons'
        ]) {
            safeRun(`DELETE FROM ${table} WHERE userId = ?`, id);
        }
        safeRun('DELETE FROM users WHERE userId = ?', id);
    }
    safeRun("DELETE FROM credit_capsules WHERE channelId LIKE 'upd-test-ch-%'");
    safeRun("DELETE FROM work_sessions WHERE sessionId LIKE 'work-upd-test-%'");
}

function makeInteraction({
    userId,
    options = {},
    member = null,
    client = {},
    channelId = 'chan',
    isButton = false,
    customId = null
} = {}) {
    const calls = [];
    const payload = {
        user: { id: userId, username: 'tester', globalName: 'Tester' },
        member: member || { roles: { cache: new Map() }, permissions: { has: () => false } },
        channelId,
        guild: null,
        client,
        deferred: false,
        replied: false,
        customId,
        options: {
            getString: name => (name in options ? options[name] : null),
            getInteger: name => (name in options ? options[name] : null),
            getUser: name => (name in options ? options[name] : null),
            getChannel: name => (name in options ? options[name] : null),
            getSubcommand: () => options.subcommand ?? null,
            getFocused: () => ''
        },
        isChatInputCommand: () => !isButton,
        isButton: () => isButton,
        reply: async body => { payload.replied = true; calls.push({ via: 'reply', body }); return {}; },
        deferReply: async body => { payload.deferred = true; calls.push({ via: 'deferReply', body }); return {}; },
        editReply: async body => { calls.push({ via: 'editReply', body }); return {}; },
        followUp: async body => { calls.push({ via: 'followUp', body }); return {}; },
        update: async body => { calls.push({ via: 'update', body }); return {}; }
    };
    return { payload, calls };
}

function modMember() {
    return { roles: { cache: new Map() }, permissions: { has: () => true } };
}

function seedUser(id, fields = {}) {
    const user = getUser(id);
    Object.assign(user, fields);
    updateUser(user);
    return user;
}

after(() => {
    purgeTestData();
    db.prepare(`DELETE FROM bot_meta WHERE ${META_WHERE}`).run();
    for (const row of metaSnapshot) {
        db.prepare('INSERT INTO bot_meta (key, value) VALUES (?, ?)').run(row.key, row.value);
    }
    if (ownerSnapshot) {
        db.prepare('UPDATE users SET timezone = ?, wakeTime = ?, sleepTime = ?, lastSeenAt = ? WHERE userId = ?')
            .run(ownerSnapshot.timezone ?? null, ownerSnapshot.wakeTime ?? null, ownerSnapshot.sleepTime ?? null, ownerSnapshot.lastSeenAt ?? null, OWNER);
    }
    db.prepare('DELETE FROM ping_subscriptions WHERE userId IN (?, ?)').run(OWNER, LIGHT);
    for (const row of pingSnapshot) {
        db.prepare('INSERT INTO ping_subscriptions (userId, command, enabled) VALUES (?, ?, ?)')
            .run(row.userId, row.command, row.enabled);
    }
    for (const id of ['upd-test-ping-a', 'upd-test-ping-b']) {
        safeRun('DELETE FROM ping_rate_limit WHERE userId = ?', id);
        safeRun('DELETE FROM ping_lockouts WHERE userId = ?', id);
    }
});

// ------------------------------------------------------------------ 1. GIF ping

test('GIF ping: detects the Fall Guys Dance link and pings only once per message', async () => {
    assert.equal(gifPing.isFallGuysDanceGif({ content: 'https://klipy.com/gifs/fall-guys-dance' }), true);
    assert.equal(gifPing.isFallGuysDanceGif({ content: 'look https://klipy.com/gifs/fall-guys-dance-99120 lol' }), true);
    assert.equal(gifPing.isFallGuysDanceGif({ content: 'x', embeds: [{ url: 'https://www.klipy.com/gifs/fall-guys-dance' }] }), true);
    assert.equal(gifPing.isFallGuysDanceGif({ content: 'https://klipy.com/gifs/some-other-gif' }), false);
    assert.equal(gifPing.isFallGuysDanceGif({ content: 'https://example.com/gifs/fall-guys-dance' }), false);

    const replies = [];
    const message = {
        id: 'upd-test-gif-msg-1',
        author: { id: T1, bot: false },
        content: 'https://klipy.com/gifs/fall-guys-dance',
        reply: async payload => { replies.push(payload); return {}; }
    };
    await gifPing.execute(message);
    await gifPing.execute(message); // same message id → no duplicate ping
    assert.equal(replies.length, 1);
    assert.match(replies[0].content, new RegExp(OWNER));
    assert.deepEqual(replies[0].allowedMentions.users, [OWNER]);
    assert.deepEqual(replies[0].allowedMentions.parse, []);

    await gifPing.execute({
        id: 'upd-test-gif-msg-2',
        author: { id: T2, bot: false },
        content: '',
        embeds: [{ url: 'https://klipy.com/gifs/fall-guys-dance' }],
        reply: async payload => { replies.push(payload); return {}; }
    });
    assert.equal(replies.length, 2);

    await gifPing.execute({ id: 'upd-test-gif-msg-3', author: { id: T1, bot: true }, content: 'https://klipy.com/gifs/fall-guys-dance', reply: async p => replies.push(p) });
    await gifPing.execute({ id: 'upd-test-gif-msg-4', author: { id: T1, bot: false }, content: 'nothing here', reply: async p => replies.push(p) });
    assert.equal(replies.length, 2);
    assert.equal(gifPing.name, 'messageCreate');
});

// ------------------------------------------------------------------ 2. Swear jar

test('swear jar: persistent counts, safe adjustments, clamping and validation', () => {
    purgeTestData();

    assert.equal(swearJar.addSwears(T1, 3), 3);
    assert.equal(swearJar.getSwearCount(T1), 3);

    const removed = swearJar.removeSwears(T1, 5);
    assert.equal(removed.ok, true);
    assert.equal(removed.previous, 3);
    assert.equal(removed.current, 0, 'removal clamps at zero');
    assert.equal(removed.applied, -3);

    const added = swearJar.addSwearsAdmin(T1, 4);
    assert.equal(added.ok, true);
    assert.equal(added.current, 4);
    assert.equal(swearJar.addSwearsAdmin(T1, -1).ok, false);
    assert.equal(swearJar.addSwearsAdmin(T1, 0).ok, false);
    assert.equal(swearJar.removeSwears(T1, 0).ok, false);
    assert.equal(swearJar.removeSwears(T1, 1.5).ok, false);
    assert.equal(swearCommand.validateAdjustment(0) !== null, true);
    assert.equal(swearCommand.validateAdjustment(2.5) !== null, true);
    assert.equal(swearCommand.validateAdjustment(5), null);

    swearJar.addSwears(T2, 7);
    const rows = swearJar.getSwearLeaderboard(1000);
    assert.equal(rows.find(r => r.userId === T1).count, 4);
    assert.equal(rows.find(r => r.userId === T2).count, 7);

    const embed = swearJar.buildSwearLeaderboardEmbed(rows, { total: swearJar.getSwearTotal() }).toJSON();
    assert.match(embed.title, /SWEAR JAR LEADERBOARD/);
    assert.match(embed.description, new RegExp(T1));
    assert.ok(embed.fields.some(f => /Top offender/.test(f.name)));

    const schema = swearCommand.data.toJSON();
    assert.equal(schema.name, 'swear');
    const actions = schema.options.find(o => o.name === 'action');
    assert.deepEqual(actions.choices.map(c => c.value), ['leaderboard', 'check', 'add', 'remove']);
    assert.equal(schema.options.find(o => o.name === 'amount').min_value, 1);
});

test('/swear command: mods can add/remove, non-mods are refused, inputs validated', async () => {
    purgeTestData();
    const logPosts = [];
    const client = {
        channels: {
            fetch: async id => ({
                id,
                isTextBased: () => true,
                send: async payload => { logPosts.push({ id, payload }); return { id: 'log' }; }
            })
        }
    };

    const denied = makeInteraction({ userId: T2, options: { action: 'add', user: { id: T1, username: 'tester' }, amount: 5 }, client });
    await swearCommand.execute(denied.payload);
    const deniedReply = denied.calls.find(c => c.via === 'reply');
    assert.match(deniedReply.body.content, /Only administrators and moderators can add or remove swear counts/i);
    assert.equal(swearJar.getSwearCount(T1), 0);

    const added = makeInteraction({ userId: T2, member: modMember(), options: { action: 'add', user: { id: T1, username: 'tester' }, amount: 5 }, client });
    await swearCommand.execute(added.payload);
    assert.equal(swearJar.getSwearCount(T1), 5);
    const addReply = added.calls.find(c => c.via === 'reply');
    assert.match(addReply.body.embeds[0].toJSON().title, /COUNTS ADDED/);
    assert.equal(logPosts.length, 1);
    assert.equal(logPosts[0].id, swearJar.SWEAR_JAR_CHANNEL_ID);

    const removed = makeInteraction({ userId: T2, member: modMember(), options: { action: 'remove', user: { id: T1, username: 'tester' }, amount: 2 }, client });
    await swearCommand.execute(removed.payload);
    assert.equal(swearJar.getSwearCount(T1), 3);
    assert.match(removed.calls.find(c => c.via === 'reply').body.embeds[0].toJSON().title, /COUNTS REMOVED/);

    const badAmount = makeInteraction({ userId: T2, member: modMember(), options: { action: 'add', user: { id: T1, username: 'tester' }, amount: 0 }, client });
    await swearCommand.execute(badAmount.payload);
    assert.match(badAmount.calls.find(c => c.via === 'reply').body.content, /whole number between 1/i);
    assert.equal(swearJar.getSwearCount(T1), 3);

    const botTarget = makeInteraction({ userId: T2, member: modMember(), options: { action: 'add', user: { id: T3, bot: true, username: 'bot' }, amount: 2 }, client });
    await swearCommand.execute(botTarget.payload);
    assert.match(botTarget.calls.find(c => c.via === 'reply').body.content, /Bots cannot/i);

    const board = makeInteraction({ userId: T1, options: { action: 'leaderboard' }, client });
    await swearCommand.execute(board.payload);
    assert.match(board.calls.find(c => c.via === 'reply').body.embeds[0].toJSON().title, /SWEAR JAR LEADERBOARD/);

});

// ------------------------------------------------------------------ 3. Capsules any channel

test('capsules: eligible channel discovery covers any text channel with bot permissions and new channels', async () => {
    const sent = [];
    const mkChannel = (id, { text = true, allowed = true, missing = [] } = {}) => ({
        id,
        isTextBased: () => text,
        permissionsFor: () => ({ has: flag => allowed && !missing.includes(flag) }),
        send: async payload => { sent.push({ id, payload }); return { id: `msg-${id}` }; }
    });

    const channels = new Map([
        ['upd-test-ch-good', mkChannel('upd-test-ch-good')],
        ['upd-test-ch-new', mkChannel('upd-test-ch-new')],
        ['upd-test-ch-voice', mkChannel('upd-test-ch-voice', { text: false })],
        ['upd-test-ch-noembed', mkChannel('upd-test-ch-noembed', { missing: [PermissionFlagsBits.EmbedLinks] })],
        ['upd-test-ch-noperm', mkChannel('upd-test-ch-noperm', { allowed: false })],
        ['1504562791967756448', mkChannel('1504562791967756448')],
        ['1527147135542366409', mkChannel('1527147135542366409')]
    ]);
    const guild = { channels: { fetch: async () => channels, cache: channels } };
    const client = { user: { id: 'upd-test-bot-user' }, guilds: { cache: new Map([['g1', guild]]) } };

    assert.equal(capsules.channelAllowsCapsule(channels.get('upd-test-ch-good'), client), true);
    assert.equal(capsules.channelAllowsCapsule(channels.get('upd-test-ch-voice'), client), false);
    assert.equal(capsules.channelAllowsCapsule(channels.get('upd-test-ch-noembed'), client), false);
    assert.equal(capsules.channelAllowsCapsule(channels.get('upd-test-ch-noperm'), client), false);

    const eligible = await capsules.getEligibleCapsuleChannels(client);
    const ids = eligible.map(c => c.id);
    for (const id of ['upd-test-ch-good', 'upd-test-ch-new', '1504562791967756448', '1527147135542366409']) {
        assert.ok(ids.includes(id), `${id} should be eligible`);
    }
    assert.ok(!ids.includes('upd-test-ch-voice'));
    assert.ok(!ids.includes('upd-test-ch-noembed'));
    assert.ok(!ids.includes('upd-test-ch-noperm'));

    // Even with a legacy manual list set, spawn picks from the auto-detected set (including the new channel).
    clearMeta('capsule:');
    capsules.setAllowedChannels(['upd-test-legacy-only']);
    assert.deepEqual(capsules.getAllowedChannels(), ['upd-test-legacy-only']);
    const result = await capsules.spawnCapsule(client, { now: Date.now() });
    assert.equal(result.ok, true);
    assert.ok(result.channelId !== 'upd-test-legacy-only');
    assert.ok(['upd-test-ch-good', 'upd-test-ch-new', '1504562791967756448', '1527147135542366409'].includes(result.channelId));
    assert.equal(sent.length, 1);
    assert.ok(result.capsuleId);
    assert.equal(result.messageId, `msg-${result.channelId}`);
    assert.ok(result.amount >= capsules.minCapsuleValue() && result.amount <= capsules.maxCapsuleValue());
    assert.ok(db.prepare('SELECT 1 AS hit FROM credit_capsules WHERE capsuleId = ?').get(result.capsuleId), 'capsule row persisted');

    // A failed send must not leave a ghost live capsule row behind.
    const failingChannels = new Map([
        ['upd-test-ch-fail', {
            id: 'upd-test-ch-fail',
            isTextBased: () => true,
            permissionsFor: () => ({ has: () => true }),
            send: async () => { throw new Error('Missing Permissions'); }
        }]
    ]);
    const failingClient = {
        user: { id: 'upd-test-bot-user' },
        guilds: { cache: new Map([['g2', { channels: { fetch: async () => failingChannels, cache: failingChannels } }]]) }
    };
    const failedSpawn = await capsules.spawnCapsule(failingClient, { now: Date.now() });
    assert.equal(failedSpawn.ok, false);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_capsules WHERE channelId = 'upd-test-ch-fail'").get().n, 0, 'failed send leaves no ghost capsule row');
    capsuleCleanup();
});

function capsuleCleanup() {
    safeRun("DELETE FROM credit_capsules WHERE channelId LIKE 'upd-test-ch-%' OR channelId IN ('1504562791967756448', '1527147135542366409') AND capsuleId = (SELECT MAX(capsuleId) FROM credit_capsules)");
    // Remove any capsule created during this run (messageId points at our fake msg-<channelId>).
    safeRun("DELETE FROM credit_capsules WHERE messageId LIKE 'msg-%'");
}

// ------------------------------------------------------------------ 4. Yearly recap

test('yearly recap: yearly tracking, embed (no swear stats), card render, DMs, duplicates and year selection', async () => {
    purgeTestData();
    clearMeta('recap:');
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const Y = new Date(now).getUTCFullYear();

    seedUser(T1, {
        xp: 150, level: 1, totalMessageCount: 10, lifetimeWorkCount: 2,
        lifetimeWorkEarnings: 300, wallet: 500, bank: 200, fishCount: 4
    });
    // T2 is eligible but cannot receive DMs; T3 has no tracked stats (ineligible).
    seedUser(T2, { xp: 0, level: 0, totalMessageCount: 1, wallet: 0, bank: 0 });

    assert.equal(yearlyRecap.trackingStartYear(), Y);
    yearlyRecap.recordWork(T1, now); // baseline from lifetime totals
    yearlyRecap.recordMessageActivity(T1, 5, now);
    yearlyRecap.recordTransactionIncome(T1, 'work', 100, now);
    yearlyRecap.recordTransactionIncome(T1, 'transfer_credit', 999, now);
    yearlyRecap.recordLevel(T1, 3, now);
    yearlyRecap.recordLevel(T1, 1, now);

    const recap = yearlyRecap.getAnnualRecap(T1, Y, now);
    assert.equal(recap.eligible, true);
    assert.equal(recap.xpEarned, 155);
    assert.equal(recap.messagesSent, 11);
    assert.equal(recap.workCompleted, 2);
    assert.equal(recap.creditsEarned, 400);
    assert.equal(recap.highestLevel, 3);
    assert.equal(recap.currentLevel, 1);
    assert.equal(recap.estimated, true, 'first tracking year seeded from lifetime totals is disclosed as estimated');

    const embed = yearlyRecap.buildRecapEmbed(recap, { username: 'Tester' }).toJSON();
    assert.match(embed.footer.text, /includes lifetime totals/);
    assert.match(embed.title, new RegExp(`${Y} YEAR IN REVIEW`));
    const fields = Object.fromEntries(embed.fields.map(f => [f.name, f.value]));
    assert.match(fields['⚡ XP Earned'], /155/);
    assert.match(fields['💬 Messages Sent'], /11/);
    assert.match(fields['🏆 Level'], /Current: \*\*Lv 1\*\*/);
    assert.match(fields['🏆 Level'], /Highest: \*\*Lv 3\*\*/);
    assert.match(fields['💼 Work Completed'], /2/);
    assert.match(fields['🪙 Credits Earned'], /400/);
    assert.match(fields['🎖️ Achievements & Milestones'], /Reached Level 3/);
    assert.ok(!/swear/i.test(JSON.stringify(recap)), 'recap data must not include swear stats');
    assert.ok(!/swear/i.test(JSON.stringify(embed)), 'recap embed must not include swear stats');

    // Bonus XP sources that bypass chat (xpManager.addXP / Lucky Box) must count too.
    const beforeBonus = recap.xpEarned;
    require('../systems/economy/xpManager').addXP(T1, 30);
    const afterBonus = yearlyRecap.getAnnualRecap(T1, Y, now);
    assert.equal(afterBonus.xpEarned, beforeBonus + 30);
    assert.equal(getUser(T1).xp, 180);

    const png = await yearlyRecap.renderRecapCard(recap, 'Tester', null);
    assert.ok(png === null || (Buffer.isBuffer(png) && png.slice(1, 4).toString() === 'PNG'));

    // DM delivery: one success, one closed-DM failure, one ineligible user, one bot.
    const dms = [];
    const members = new Map([
        [T1, { id: T1, displayName: 'Tester One', user: { id: T1, bot: false, username: 'tester1', globalName: 'Tester One', displayAvatarURL: () => null, send: async p => { dms.push({ to: T1, p }); } } }],
        [T2, { id: T2, displayName: 'Tester Two', user: { id: T2, bot: false, username: 'tester2', globalName: 'Tester Two', displayAvatarURL: () => null, send: async () => { throw new Error('Cannot send messages to this user'); } } }],
        [T3, { id: T3, displayName: 'Tester Three', user: { id: T3, bot: false, username: 'tester3', displayAvatarURL: () => null, send: async p => { dms.push({ to: T3, p }); } } }],
        ['upd-test-botmember', { id: 'upd-test-botmember', displayName: 'Bot', user: { id: 'upd-test-botmember', bot: true, send: async () => {} } }]
    ]);
    const client = {
        guilds: { cache: new Map([['g1', { members: { fetch: async () => members, cache: members } }]]) },
        users: { fetch: async id => members.get(id)?.user || null }
    };

    const summary = await yearlyRecap.sendYearlyRecaps(client, { year: Y, delayMs: 0 });
    assert.equal(summary.total, 3);
    assert.equal(summary.sent, 1);
    assert.equal(summary.failed, 1);
    assert.equal(summary.skipped, 1);
    assert.equal(dms.length, 1);
    assert.equal(dms[0].to, T1);
    assert.equal(dms[0].p.embeds.length, 1);
    assert.match(yearlyRecap.getRecapLog(T1, Y).status, /sent/);
    assert.match(yearlyRecap.getRecapLog(T2, Y).status, /failed/);

    const summary2 = await yearlyRecap.sendYearlyRecaps(client, { year: Y, delayMs: 0 });
    assert.equal(summary2.sent, 0);
    assert.equal(summary2.failed, 0, 'failed DMs are not retried by scheduled runs');
    assert.equal(summary2.skipped, 3);
    assert.equal(dms.length, 1, 'no duplicate DM to an already-sent member');

    // Year selector + auto schedule window.
    assert.equal(yearlyRecap.setRecapYear(2031), 2031);
    assert.equal(yearlyRecap.getConfiguredRecapYear(), 2031);
    assert.equal(yearlyRecap.resolveRecapYear(null, now), 2031);
    assert.equal(yearlyRecap.resolveRecapYear(2024, now), 2024);
    assert.throws(() => yearlyRecap.setRecapYear(1999));
    clearMeta('recap:');
    assert.equal(yearlyRecap.isYearlyRecapDue(Date.UTC(Y + 1, 0, 3, 12)), Y);
    assert.equal(yearlyRecap.isYearlyRecapDue(Date.UTC(Y, 5, 1, 12)), null);
    assert.equal(yearlyRecap.isYearlyRecapDue(Date.UTC(Y + 1, 0, 20, 12)), null);

    // Scheduler run: already-sent and failed auto recipients are skipped, and the run is stamped once.
    const autoFirst = await yearlyRecap.maybeRunScheduledRecap(client, Date.UTC(Y + 1, 0, 3, 12));
    assert.equal(autoFirst.year, Y);
    assert.equal(autoFirst.sent, 0);
    assert.equal(autoFirst.failed, 0);
    assert.equal(autoFirst.skipped, 3);
    const autoSecond = await yearlyRecap.maybeRunScheduledRecap(client, Date.UTC(Y + 1, 0, 3, 13));
    assert.equal(autoSecond.skipped, true, 'automatic recap runs once per year');

    // Command schema and admin actions.
    const schema = yearlyCommand.data.toJSON();
    assert.equal(schema.name, 'yearly-recap');
    assert.deepEqual(schema.options.find(o => o.name === 'action').choices.map(c => c.value), ['preview', 'send', 'status', 'set-year']);

    const admin = makeInteraction({ userId: T5, member: modMember(), client, options: { action: 'set-year', year: 2032 } });
    await yearlyCommand.execute(admin.payload);
    assert.equal(yearlyRecap.getConfiguredRecapYear(), 2032);
    assert.match(admin.calls.find(c => c.via === 'editReply').body.embeds[0].toJSON().title, /Recap year saved/);

    const status = makeInteraction({ userId: T5, member: modMember(), client, options: { action: 'status', year: Y } });
    await yearlyCommand.execute(status.payload);
    assert.match(status.calls.find(c => c.via === 'editReply').body.embeds[0].toJSON().title, new RegExp(`status — ${Y}`, 'i'));

    const previewUser = { id: T1, username: 'tester1', globalName: 'Tester One', displayAvatarURL: () => null };
    const preview = makeInteraction({ userId: T5, member: modMember(), client, options: { action: 'preview', year: Y, user: previewUser } });
    await yearlyCommand.execute(preview.payload);
    const previewEdit = preview.calls.find(c => c.via === 'editReply');
    assert.match(previewEdit.body.embeds[0].toJSON().title, new RegExp(`${Y} YEAR IN REVIEW`));
    assert.ok(Array.isArray(previewEdit.body.files));

    const sendCmd = makeInteraction({ userId: T5, member: modMember(), client, options: { action: 'send', year: Y, user: { id: T1, username: 'tester1' } } });
    await yearlyCommand.execute(sendCmd.payload);
    const sendEdit = sendCmd.calls.find(c => c.via === 'editReply');
    assert.match(sendEdit.body.embeds[0].toJSON().title, new RegExp(`Yearly recap DMs — ${Y}`));
    assert.match(sendEdit.body.embeds[0].toJSON().description, /Skipped \(ineligible or already sent\):\*\* 1/);

    const notAdmin = makeInteraction({ userId: T1, client, options: { action: 'status' } });
    await yearlyCommand.execute(notAdmin.payload);
    assert.match(notAdmin.calls.find(c => c.via === 'reply').body.content, /restricted to administrators/i);
});

// ------------------------------------------------------------------ 5. Welcome embed

test('welcome messages: old text inside a simple embed only', () => {
    const oldText = '🤖 New user detected: Tester. Welcome to the network. We now have 1,234 members.\n🏠 Server: **Dragon Guild**';
    const embed = welcome.buildWelcomeEmbed(oldText).toJSON();
    assert.equal(embed.description, oldText);
    assert.equal(embed.title, undefined);
    assert.ok(!embed.fields || embed.fields.length === 0);
    assert.equal(embed.author, undefined);
    assert.equal(embed.thumbnail, undefined);
    assert.equal(embed.image, undefined);
    assert.equal(embed.footer, undefined);
    assert.equal(welcome.name, 'guildMemberAdd');
});

test('join flow: DM boot ends with cleared text, card channel is plain text and feeds get message-only embeds', async () => {
    const sent = { card: [], messages: [], dm: [] };
    const edits = [];
    const dmMessage = {
        edit: async payload => { edits.push(payload); return dmMessage; },
        createMessageComponentCollector: () => ({ on: () => {} })
    };
    const makeChannel = (id, bucket) => ({
        id,
        send: async payload => { bucket.push(payload); return { react: async () => {} }; }
    });
    const channels = new Map([
        ['1504365032320798841', makeChannel('1504365032320798841', sent.card)],
        ['1504365032320798844', makeChannel('1504365032320798844', sent.messages)],
        ['1504365034216624192', makeChannel('1504365034216624192', sent.messages)]
    ]);
    const member = {
        id: T1,
        displayName: 'Tester',
        user: { id: T1, username: 'tester', displayName: 'Tester', displayAvatarURL: () => null },
        guild: {
            name: 'Dragon Guild',
            memberCount: 1234,
            channels: { cache: channels, fetch: async () => null }
        },
        roles: { add: async () => {} },
        createDM: async () => ({
            send: async payload => { sent.dm.push(payload); return dmMessage; }
        }),
        client: { guilds: { cache: { first: () => null } }, channels: { cache: new Map() } }
    };
    const realSetTimeout = global.setTimeout;
    global.setTimeout = fn => { fn(); return 0; };
    try {
        await welcome.execute(member);
    } finally {
        global.setTimeout = realSetTimeout;
    }

    // Card channel: old plain text + image, no embed.
    assert.equal(sent.card.length, 1);
    assert.match(sent.card[0].content, /⚡ Welcome \*\*Tester\*\* to \*\*Dragon Guild\*\*!/);
    assert.equal(sent.card[0].files[0].name, 'welcome.png');
    assert.equal(sent.card[0].embeds, undefined);

    // Welcome channels: exactly the old message text inside an embed, nothing else.
    assert.equal(sent.messages.length, 2);
    for (const payload of sent.messages) {
        assert.equal(payload.content, undefined);
        const embed = payload.embeds[0].toJSON();
        assert.equal(embed.title, undefined);
        assert.equal(embed.author, undefined);
        assert.equal(embed.thumbnail, undefined);
        assert.equal(embed.footer, undefined);
        assert.ok(!embed.fields || embed.fields.length === 0);
        assert.match(embed.description, /Tester/);
        assert.match(embed.description, /1,234/);
        assert.match(embed.description, /🏠 Server: \*\*Dragon Guild\*\*/);
    }

    // DM: boot stages are text, final panel clears the text and adds the embed/button.
    assert.ok(sent.dm.length >= 1);
    const stageEdits = edits.slice(0, -1);
    assert.ok(stageEdits.length >= 3);
    assert.ok(stageEdits.every(edit => typeof edit.content === 'string' && edit.content.length > 0));
    assert.ok(stageEdits.every(edit => Array.isArray(edit.embeds) && edit.embeds.length === 0));
    const finalEdit = edits[edits.length - 1];
    assert.equal(finalEdit.content, null);
    assert.equal(finalEdit.embeds.length, 1);
    assert.match(finalEdit.embeds[0].toJSON().title, /ACCESS GRANTED/);
    assert.equal(finalEdit.components.length, 1);
});

// ------------------------------------------------------------------ 6. Interactive /work

function seqRng(values) {
    let i = 0;
    return () => values[Math.min(i++, values.length - 1)];
}

test('work outcomes: randomized scenarios, success/critical/failure and varied earnings', () => {
    assert.ok(workCommand.WORK_SCENARIOS.length >= 10);
    const job = { name: 'Dock Worker', salary: 100 };

    const crit = workCommand.rollWorkOutcome({ job, baseSalary: 100, rng: seqRng([0, 0, 0.05, 0, 0.5]) });
    assert.equal(crit.success, true);
    assert.equal(crit.critical, true);
    assert.equal(crit.scenario, workCommand.WORK_SCENARIOS[0]);
    assert.equal(crit.scenarioBonus, 30);
    assert.equal(crit.finalPay, 130);

    const fail = workCommand.rollWorkOutcome({ job, baseSalary: 100, rng: seqRng([0.25, 0.999, 0.5]) });
    assert.equal(fail.success, false);
    assert.equal(fail.critical, false);
    assert.equal(fail.finalPay, 40);
    assert.equal(fail.mishapPenalty, 60);

    const payouts = new Set();
    const scenarios = new Set();
    for (let i = 0; i < 60; i++) {
        const out = workCommand.rollWorkOutcome({ job, baseSalary: 100, bonusAmount: 0 });
        payouts.add(out.finalPay);
        scenarios.add(out.scenario.id);
    }
    assert.ok(payouts.size > 1, 'earnings vary between shifts');
    assert.ok(scenarios.size > 1, 'scenarios vary between shifts');
});

test('/work: button panel, single payout, owner-only click, double-click guard, cooldown and expiry', async () => {
    purgeTestData();
    const client = { user: { id: BOT }, channels: { fetch: async () => null } };
    seedUser(BOT, { wallet: 0, bank: 0 });
    seedUser(T1, { wallet: 1000, bank: 0, job: 'Dock Worker', jobWorkProgress: 0 });
    db.prepare("INSERT INTO inventory (userId, itemId, quantity) VALUES (?, 'coffee', 1)").run(T1);

    // /work opens the panel; nothing is paid or consumed yet.
    const open = makeInteraction({ userId: T1, channelId: WORK_CHANNEL, client });
    await workCommand.execute(open.payload);
    const panelEdit = open.calls.find(c => c.via === 'editReply');
    assert.equal(panelEdit.body.embeds.length, 1);
    const buttonJson = panelEdit.body.components[0].toJSON();
    const customId = buttonJson.components[0].custom_id;
    assert.match(customId, /^work:clock:work-upd-test-u1-/);
    assert.equal(getUser(T1).wallet, 1000);
    assert.equal(getItemQuantity(T1, 'coffee'), 1);
    const session = db.prepare("SELECT * FROM work_sessions WHERE userId = ? AND status = 'pending'").get(T1);
    assert.ok(session);

    // Another user cannot press the button.
    const other = makeInteraction({ userId: T2, isButton: true, customId, client });
    await workCommand.handleComponent(other.payload);
    assert.match(other.calls.find(c => c.via === 'reply').body.content, /another worker/i);
    assert.equal(db.prepare('SELECT status FROM work_sessions WHERE sessionId = ?').get(session.sessionId).status, 'pending');
    assert.equal(getUser(T1).wallet, 1000);

    // Owner presses: shift resolves, pays once, consumes coffee, sets cooldown.
    const click = makeInteraction({ userId: T1, isButton: true, customId, client, channelId: WORK_CHANNEL });
    await workCommand.handleComponent(click.payload);
    const resultUpdate = click.calls.find(c => c.via === 'update');
    assert.ok(resultUpdate, 'result is painted into the panel');
    const resultEmbed = resultUpdate.body.embeds[0].toJSON();
    assert.ok(!/COOLDOWN/.test(resultEmbed.title), 'result embed, not a cooldown refusal');
    assert.match(resultEmbed.description, /Next shift/);
    assert.match(resultEmbed.description, /<t:\d+:R>/);
    assert.ok(!resultEmbed.fields.some(f => /wallet/i.test(f.name)), 'wallet node field removed');
    assert.equal(resultUpdate.body.components[0].toJSON().components[0].disabled, true);

    const afterFirst = getUser(T1);
    assert.ok(afterFirst.wallet > 1000, 'reward was saved');
    assert.equal(afterFirst.lifetimeWorkCount, 1);
    assert.equal(afterFirst.jobWorkProgress, 1);
    assert.equal(getItemQuantity(T1, 'coffee'), 0, 'coffee consumed exactly once on click');
    assert.equal(db.prepare('SELECT status FROM work_sessions WHERE sessionId = ?').get(session.sessionId).status, 'used');
    assert.ok(getRemainingTime(T1, 'work') > 0, 'cooldown is active');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE userId = ? AND type = 'work'").get(T1).n, 1);

    // Double-click: refused, no second payout.
    const walletAfterFirst = afterFirst.wallet;
    const again = makeInteraction({ userId: T1, isButton: true, customId, client, channelId: WORK_CHANNEL });
    await workCommand.handleComponent(again.payload);
    assert.match(again.calls.find(c => c.via === 'reply').body.content, /already completed/i);
    assert.equal(getUser(T1).wallet, walletAfterFirst);
    assert.equal(getUser(T1).lifetimeWorkCount, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE userId = ? AND type = 'work'").get(T1).n, 1);

    // /work while on cooldown shows cooldown info and opens no session.
    const cooling = makeInteraction({ userId: T1, channelId: WORK_CHANNEL, client });
    await workCommand.execute(cooling.payload);
    const coolingEmbed = cooling.calls.find(c => c.via === 'editReply').body.embeds[0].toJSON();
    assert.match(coolingEmbed.description, /cooldown/i);
    assert.match(coolingEmbed.description, /Ready:/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM work_sessions WHERE userId = ? AND status = 'pending'").get(T1).n, 0);

    // Expired session is refused with no payout.
    seedUser(T3, { wallet: 500, bank: 0, job: 'Dock Worker' });
    const expired = workCommand.createWorkSession(T3, WORK_CHANNEL, Date.now() - 6 * 60 * 1000);
    const expiredClick = makeInteraction({ userId: T3, isButton: true, customId: `work:clock:${expired.sessionId}`, client });
    await workCommand.handleComponent(expiredClick.payload);
    assert.match(expiredClick.calls.find(c => c.via === 'update').body.embeds[0].toJSON().title, /EXPIRED/i);
    assert.equal(getUser(T3).wallet, 500);
    assert.equal(db.prepare('SELECT status FROM work_sessions WHERE sessionId = ?').get(expired.sessionId).status, 'expired');

    // Level 1+ shift pays tax to the bank account; all payout math is persisted.
    seedUser(T4, { wallet: 1000, bank: 0, job: 'Orbital Salvager' });
    const taxedSession = workCommand.createWorkSession(T4, WORK_CHANNEL);
    const taxed = workCommand.performWork(taxedSession.sessionId, T4, Date.now(), BOT);
    assert.equal(taxed.ok, true);
    assert.equal(taxed.taxAmount, Math.floor(taxed.grossReward * 0.10));
    assert.equal(taxed.netPay, taxed.grossReward - taxed.taxAmount);
    assert.equal(getUser(T4).wallet, 1000 + taxed.netPay);
    assert.equal(getUser(BOT).bank, taxed.taxAmount);

    // Old finished sessions are pruned when a new session is created.
    seedUser(T5, { wallet: 0, bank: 0, job: 'Dock Worker' });
    const oldAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
    db.prepare(`INSERT INTO work_sessions (sessionId, userId, channelId, status, createdAt, expiresAt) VALUES (?, ?, ?, 'used', ?, ?)`)
        .run('work-upd-test-old', T5, WORK_CHANNEL, oldAt, oldAt + 300000);
    workCommand.createWorkSession(T5, WORK_CHANNEL);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM work_sessions WHERE sessionId = 'work-upd-test-old'").get().n, 0);
});

// ------------------------------------------------------------------ 7. Mention watcher (no ping-rate suppression)

test('mention watcher: every qualifying user triggers slash keywords with no lockout, once per message', async () => {
    for (const id of ['upd-test-ping-a', 'upd-test-ping-b']) {
        safeRun('DELETE FROM ping_rate_limit WHERE userId = ?', id);
        safeRun('DELETE FROM ping_lockouts WHERE userId = ?', id);
        safeRun('DELETE FROM ping_subscriptions WHERE userId = ?', id);
    }
    db.prepare("DELETE FROM ping_subscriptions WHERE userId = ? AND command = 'slash'").run(OWNER);
    const nowIso = new Date().toISOString();
    if (ownerSnapshot) {
        // Neutral schedule so the test gives the same result at any hour.
        db.prepare('UPDATE users SET wakeTime = ?, sleepTime = ?, lastSeenAt = ? WHERE userId = ?').run('00:00', '00:00', nowIso, OWNER);
    } else {
        db.prepare("INSERT OR IGNORE INTO users (userId, wallet, bank, mining_bank, timezone, wakeTime, sleepTime, lastSeenAt) VALUES (?, 0, 0, 0, '0', '00:00', '00:00', ?)").run(OWNER, nowIso);
    }

    const fakeMessage = (id, authorId, content, mentionedUsers = [], { channelId = null, repliedUser = null, referencedAuthor = null } = {}) => {
        const replies = [];
        const reactions = [];
        return {
            replies,
            reactions,
            msg: {
                id,
                channelId,
                guild: { id: 'upd-test-guild' },
                author: { id: authorId, bot: false },
                channel: {
                    name: 'general',
                    messages: {
                        cache: new Map(),
                        fetch: async () => (referencedAuthor ? { author: { id: referencedAuthor } } : null)
                    }
                },
                reference: referencedAuthor ? { messageId: `ref-${id}` } : null,
                mentions: { users: mentionedUsers.map(uid => ({ id: uid })), repliedUser: repliedUser ? { id: repliedUser } : null },
                content,
                client: { channels: { cache: new Map(), fetch: async () => null }, guilds: { cache: { first: () => null } } },
                reply: async payload => { replies.push(payload); return { delete: async () => {} }; },
                react: async emoji => { reactions.push(emoji); return {}; }
            }
        };
    };

    const A = 'upd-test-ping-a';
    const B = 'upd-test-ping-b';

    // Same user fires many times in a row: every message still triggers (old limiter locked after 2).
    for (let i = 0; i < 5; i++) {
        const fake = fakeMessage(`upd-test-m-a-${i}`, A, 'slay');
        await mentionWatcher.execute(fake.msg);
        assert.equal(fake.replies.length, 1, `message ${i} triggers exactly one reply`);
        assert.match(fake.replies[0].content, new RegExp(OWNER));
    }

    // A different user triggers independently in the same window.
    for (let i = 0; i < 2; i++) {
        const fake = fakeMessage(`upd-test-m-b-${i}`, B, 'slay');
        await mentionWatcher.execute(fake.msg);
        assert.equal(fake.replies.length, 1);
        assert.match(fake.replies[0].content, new RegExp(OWNER));
    }

    assert.equal(safeGet('SELECT COUNT(*) AS n FROM ping_rate_limit WHERE userId IN (?, ?)', A, B)?.n ?? 0, 0);
    assert.equal(safeGet('SELECT COUNT(*) AS n FROM ping_lockouts WHERE userId IN (?, ?)', A, B)?.n ?? 0, 0);
    assert.equal(typeof mentionWatcher.checkPingRate, 'function');

    // Unrelated suppression preserved: mentioning the target user only reacts 👀.
    const watched = fakeMessage('upd-test-m-watch', A, 'slay', [TARGET]);
    await mentionWatcher.execute(watched.msg);
    assert.equal(watched.replies.length, 0);
    assert.deepEqual(watched.reactions, ['👀']);

    // Replying to the owner's message already notifies him — no extra ping.
    const replyKeyword = fakeMessage('upd-test-m-reply-kw', A, 'slash', [], { repliedUser: OWNER });
    await mentionWatcher.execute(replyKeyword.msg);
    assert.equal(replyKeyword.replies.length, 0);
    const replyMention = fakeMessage('upd-test-m-reply-mention', A, `<@${OWNER}> slash`, [OWNER], { repliedUser: OWNER });
    await mentionWatcher.execute(replyMention.msg);
    assert.equal(replyMention.replies.length, 0);
    // Fallback when mentions.repliedUser is absent but the reference is present.
    const replyFallback = fakeMessage('upd-test-m-reply-fallback', A, 'slash', [], { referencedAuthor: OWNER });
    await mentionWatcher.execute(replyFallback.msg);
    assert.equal(replyFallback.replies.length, 0);

    // Counting channel: mention pings, replies and reactions are disabled.
    const counting = fakeMessage('upd-test-m-counting', A, 'slay', [OWNER], { channelId: '1548362129713930355' });
    await mentionWatcher.execute(counting.msg);
    assert.equal(counting.replies.length, 0);
    assert.deepEqual(counting.reactions, []);

    // Sleep window must never silence the slash ping: inside the stored sleep
    // window keyword and mention still fire and the panel just notes SLEEP_MODE.
    const sleepOffset = String(9 - new Date().getUTCHours()); // 09:00 in the owner's timezone
    const sleepUpdate = db.prepare('UPDATE users SET timezone = ?, wakeTime = ?, sleepTime = ?, lastSeenAt = ? WHERE userId = ?')
        .run(sleepOffset, '11:00', '23:00', '2020-01-01T00:00:00.000Z', OWNER);
    if (sleepUpdate.changes === 0) {
        db.prepare("INSERT INTO users (userId, wallet, bank, mining_bank, timezone, wakeTime, sleepTime, lastSeenAt) VALUES (?, 0, 0, 0, ?, '11:00', '23:00', ?)")
            .run(OWNER, sleepOffset, '2020-01-01T00:00:00.000Z');
    }
    const sleepingKeyword = fakeMessage('upd-test-m-sleep-kw', A, 'slay');
    await mentionWatcher.execute(sleepingKeyword.msg);
    assert.equal(sleepingKeyword.replies.length, 1, 'sleep schedule does not suppress slash keyword pings');
    assert.match(sleepingKeyword.replies[0].content, new RegExp(OWNER));
    assert.match(sleepingKeyword.replies[0].content, /SLEEP_MODE/);
    assert.equal(sleepingKeyword.replies[0].allowedMentions.users[0], OWNER);

    const sleepingMention = fakeMessage('upd-test-m-sleep-mention', A, `<@${OWNER}>`, [OWNER]);
    await mentionWatcher.execute(sleepingMention.msg);
    assert.equal(sleepingMention.replies.length, 1, 'sleep schedule does not suppress direct mention pings');
    assert.match(sleepingMention.replies[0].content, /SLEEP_MODE/);
    assert.deepEqual(sleepingMention.replies[0].allowedMentions, { parse: [] });
});

// ------------------------------------------------------------------ 8. Weekly XP leaderboard

test('weekly XP: current-week math, rollover, podium, embed, single post per week', async () => {
    purgeTestData();
    clearMeta('weeklyxp:');
    assert.equal(weeklyXp.DEFAULT_WEEKLY_XP_CHANNEL_ID, WEEKLY_CHANNEL);

    const sunday = Date.UTC(2026, 0, 4, 19, 0, 0); // Sunday 19:00 UTC
    const weekKey = weeklyXp.getWeekKey(sunday);
    seedUser(T1, { xp: 500 });
    seedUser(T2, { xp: 700 });
    seedUser(T3, { xp: 100 });
    seedUser(T4, { xp: 900 });

    weeklyXp.recordWeeklyXP(T1, 50, sunday);
    weeklyXp.recordWeeklyXP(T1, 20, sunday);
    weeklyXp.recordWeeklyXP(T2, 80, sunday);
    weeklyXp.recordWeeklyXP(T3, 10, sunday);
    weeklyXp.recordWeeklyXP(T4, 999, sunday - 7 * 24 * 60 * 60 * 1000); // previous week

    const top = weeklyXp.getWeeklyTopForWeek(weekKey, 3);
    assert.deepEqual(top.map(t => t.userId), [T2, T1, T3]);
    assert.deepEqual(top.map(t => t.xpEarned), [80, 70, 10]);
    assert.equal(getUser(T1).xp, 500, 'weekly tracking does not change lifetime XP');

    const nextWeekKey = weeklyXp.getWeekKey(sunday + 7 * 24 * 60 * 60 * 1000);
    assert.notEqual(nextWeekKey, weekKey);
    assert.deepEqual(weeklyXp.getWeeklyTopForWeek(nextWeekKey, 3), [], 'new week starts fresh');
    assert.equal(getUser(T1).xp, 500, 'lifetime XP survives weekly rollover');

    const embed = weeklyXp.buildWeeklyRecapEmbed(top, { weekKey, withImage: true }).toJSON();
    assert.match(embed.title, /WEEKLY XP LEADERBOARD/);
    assert.match(embed.description, new RegExp(T1));
    assert.match(embed.description, /80 XP/);
    assert.equal(embed.image.url, 'attachment://weekly-xp-podium.png');

    const podium = await weeklyXp.renderPodiumCard(top, { weekLabel: weekKey, avatars: new Map() });
    assert.ok(podium === null || (Buffer.isBuffer(podium) && podium.slice(1, 4).toString() === 'PNG'));

    // Schedule: due Sunday evening, catches up after an outage until the next Sunday slot.
    db.prepare("DELETE FROM bot_meta WHERE key LIKE 'weeklyxp:%'").run();
    assert.equal(weeklyXp.getRecapDueWeekKey(sunday), weekKey);
    assert.equal(weeklyXp.getRecapDueWeekKey(Date.UTC(2026, 0, 5, 10, 0, 0)), weekKey);
    assert.equal(weeklyXp.getRecapDueWeekKey(Date.UTC(2026, 0, 7, 19, 0, 0)), weekKey, 'missed Sunday slots are caught up');

    const posts = [];
    const fetchedChannels = [];
    const client = {
        channels: {
            fetch: async id => {
                fetchedChannels.push(id);
                return {
                    id,
                    isTextBased: () => true,
                    send: async payload => { posts.push({ id, payload }); return { id: 'weekly-msg' }; }
                };
            },
            cache: new Map()
        },
        users: { fetch: async id => ({ id, username: `user-${id}`, displayAvatarURL: () => null }) }
    };

    const first = await weeklyXp.postWeeklyRecap(client, { now: sunday, weekKey });
    assert.equal(first.ok, true);
    assert.deepEqual(first.top.map(t => t.userId), [T2, T1, T3]);
    assert.equal(posts.length, 1);
    assert.equal(fetchedChannels[0], WEEKLY_CHANNEL);
    assert.match(posts[0].payload.embeds[0].toJSON().title, /WEEKLY XP LEADERBOARD/);
    const sentFiles = posts[0].payload.files || [];
    assert.ok(sentFiles.length === 0 || sentFiles[0].name === 'weekly-xp-podium.png');

    const duplicate = await weeklyXp.postWeeklyRecap(client, { now: sunday, weekKey });
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.alreadyPosted, true);
    assert.equal(posts.length, 1, 'duplicate weekly posts are prevented');
    assert.equal(weeklyXp.getRecapDueWeekKey(sunday), null);
    assert.equal(weeklyXp.isWeeklyRecapDue(sunday), false);
    assert.equal(weeklyXp.isWeeklyRecapDue(Date.UTC(2026, 0, 7, 19, 0, 0)), false, 'late catch-up post still counts as the single weekly post');

    const skipped = await weeklyXp.maybePostWeeklyRecap(client, sunday);
    assert.equal(skipped.skipped, true);
});

// ------------------------------------------------------------------ 9. Streak milestones

test('streaks: chat and XP streaks tracked separately, 10/20/every-10 milestones fire once, restart-safe', async () => {
    purgeTestData();
    const send = async (userId, kind, days, startDay = 1, month = 2) => {
        const milestones = [];
        for (let d = startDay; d < startDay + days; d++) {
            const res = streaks.recordActivity(userId, kind, Date.UTC(2026, month, d, 12, 0, 0));
            if (res.milestone) milestones.push(res.milestone);
        }
        return milestones;
    };

    assert.deepEqual(await send(T1, 'chat', 9), []);
    const day10 = streaks.recordActivity(T1, 'chat', Date.UTC(2026, 2, 10, 12, 0, 0));
    assert.equal(day10.streak, 10);
    assert.equal(day10.milestone, 10);
    assert.equal(streaks.recordActivity(T1, 'chat', Date.UTC(2026, 2, 10, 18, 0, 0)).milestone, null, 'same day never re-notifies');
    // Delivery failure rollback: a released milestone can be claimed again on the next activity.
    assert.equal(streaks.releaseStreakMilestone(T1, 'chat', 10), true);
    assert.equal(streaks.recordActivity(T1, 'chat', Date.UTC(2026, 2, 10, 20, 0, 0)).milestone, 10, 'released milestone retries');
    assert.equal(streaks.recordActivity(T1, 'chat', Date.UTC(2026, 2, 10, 21, 0, 0)).milestone, null, 'retry claim blocks further duplicates');
    assert.equal(streaks.releaseStreakMilestone(T1, 'chat', 999), false);
    const day11 = streaks.recordActivity(T1, 'chat', Date.UTC(2026, 2, 11, 12, 0, 0));
    assert.equal(day11.streak, 11);
    assert.equal(day11.milestone, null);
    assert.equal(streaks.getStreak(T1, 'chat').currentStreak, 11);

    // XP streak is independent of the chat streak.
    const xpFirst = streaks.recordActivity(T1, 'xp', Date.UTC(2026, 2, 11, 12, 0, 0));
    assert.equal(xpFirst.streak, 1);
    assert.equal(streaks.getStreak(T1, 'xp').currentStreak, 1);
    assert.equal(streaks.getStreak(T1, 'chat').currentStreak, 11);

    // 20-day streak notifies at 10 and 20 only, each exactly once.
    const milestones = await send(T2, 'chat', 20);
    assert.deepEqual(milestones, [10, 20]);
    assert.equal(streaks.recordActivity(T2, 'chat', Date.UTC(2026, 2, 20, 20, 0, 0)).milestone, null);
    assert.equal(streaks.getStreak(T2, 'chat').currentStreak, 20);
    assert.equal(streaks.getStreak(T2, 'chat').longestStreak, 20);

    // Restart-safe: state lives in SQLite, so a freshly loaded module still sees the streak.
    delete require.cache[require.resolve('../systems/leveling/streaks')];
    const freshStreaks = require('../systems/leveling/streaks');
    assert.equal(freshStreaks.getStreak(T2, 'chat').currentStreak, 20);
    assert.equal(freshStreaks.getStreak(T1, 'chat').currentStreak, 11);

    const chatEmbed = freshStreaks.buildStreakMilestoneEmbed({ userId: T2, username: 'Tester Two', kind: 'chat', streak: 20 }).toJSON();
    assert.match(chatEmbed.title, /20-DAY CHAT STREAK MILESTONE/);
    assert.match(chatEmbed.description, /Tester Two/);
    const chatFields = Object.fromEntries(chatEmbed.fields.map(f => [f.name, f.value]));
    assert.match(chatFields['🔥 Streak'], /20 days/);
    assert.match(chatFields['👤 Member'], new RegExp(T2));
    assert.match(chatFields['🏷️ Streak Type'], /Chat Streak/);

    const xpEmbed = freshStreaks.buildStreakMilestoneEmbed({ userId: T1, username: 'Tester', kind: 'xp', streak: 10 }).toJSON();
    assert.match(xpEmbed.title, /10-DAY XP STREAK MILESTONE/);
    assert.match(xpEmbed.description, /xp streak/);
    assert.notEqual(xpEmbed.color, chatEmbed.color);

    assert.equal(freshStreaks.STREAK_NOTIFY_CHANNEL_ID, STREAK_CHANNEL);
    const posted = [];
    const client = {
        channels: {
            cache: new Map([[STREAK_CHANNEL, { id: STREAK_CHANNEL, isTextBased: () => true, send: async payload => { posted.push(payload); return { id: 'streak-msg' }; } }]])
        }
    };
    const ok = await freshStreaks.sendStreakMilestone(client, { userId: T2, username: 'Tester Two', kind: 'chat', streak: 20 });
    assert.equal(ok, true);
    assert.equal(posted.length, 1);
    assert.match(posted[0].embeds[0].toJSON().title, /20-DAY CHAT STREAK/);
    assert.equal(await freshStreaks.sendStreakMilestone({ channels: { cache: new Map() } }, { userId: T2, username: 'X', kind: 'chat', streak: 20 }), false);
});

// ------------------------------------------------------------------ 10/11. Schema, wiring and listings

test('database tables, command listing and interaction wiring are in place', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
    for (const table of ['weekly_xp', 'yearly_stats', 'yearly_recap_log', 'activity_streaks', 'streak_milestones', 'work_sessions', 'swear_jar', 'users', 'transactions']) {
        assert.ok(tables.includes(table), `${table} table exists`);
    }

    const commandsList = fs.readFileSync(require.resolve('../commands/commands-list'), 'utf8');
    assert.match(commandsList, /'\/swear'/);
    assert.match(commandsList, /'\/yearly-recap'/);

    const indexSource = fs.readFileSync(require.resolve('../index'), 'utf8');
    assert.match(indexSource, /customId\.startsWith\('work:'\)/);
    assert.match(indexSource, /handleComponent/);
});
