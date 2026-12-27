/*
 * /work — interactive career shifts.
 *
 *   /work  → checks cooldown and opens a "Ready to clock in" panel with a
 *            Clock In button tied to a single-use work session in SQLite.
 *   button → resolves the session atomically (status pending → used), rolls a
 *            random scenario + success/failure outcome, pays randomized
 *            earnings, sets the cooldown and repaints the panel with the
 *            result and cooldown countdown.
 *
 * Exploit guards:
 *   • Only the user who started the session can press its button.
 *   • The session is claimed inside a DB transaction; a second click (even a
 *     simultaneous one) sees status 'used' and is refused with no payout.
 *   • Coffee / energy drinks are consumed only when the shift actually runs
 *     (not when the panel is opened), and the whole payout is atomic.
 *   • The normal /work cooldown is checked again at click time.
 */
const { EmbedBuilder, SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { getUser, updateUser } = require('../systems/economy/userManager');
const { createProgressBar, getCareerLevel, getJob, jobs } = require('./job');
const { getItemQuantity, removeItem } = require('../systems/economy/shopItems');
const { logTransaction } = require('../systems/economy/transactionLogger');
const {
    setCooldown,
    getRemainingTime,
    getCooldown,
    formatCooldownExpiry
} = require('../systems/economy/cooldownManager');
const { getColor, formatTitle, formatFieldName, isHighTech } = require('../systems/economy/uiStyleHelper');
const db = require('../database');

const ALLOWED_CHANNEL = '1504562791967756448';
const WORK_SESSION_TTL_MS = 5 * 60 * 1000;
const CRITICAL_SHIFT_CHANCE = 0.10;

/* Randomized work scenarios — one is chosen for every shift. */
const WORK_SCENARIOS = [
    {
        id: 'cargo_rush', emoji: '📦', title: 'Cargo Rush',
        success: 'You rerouted a runaway cargo crate through the neon freight arteries and saved the whole shipment.',
        failure: 'A cargo crate clipped your cart and spilled supplies across the loading dock.'
    },
    {
        id: 'quantum_calibration', emoji: '⚛️', title: 'Quantum Calibration',
        success: 'You balanced the quantum flux capacitors on the first try. The panel sang a perfect chord.',
        failure: 'The calibration oscillated the wrong way and scrambled the lab readouts.'
    },
    {
        id: 'drone_sweep', emoji: '🤖', title: 'Drone Swarm Sweep',
        success: 'Your drone swarm swept every sector clean and returned in perfect formation.',
        failure: 'Two drones chased a laser pointer and the swarm scattered into the vents.'
    },
    {
        id: 'hull_patch', emoji: '🔧', title: 'Hull Breach Patch',
        success: 'You sealed a micro-fracture on the outer hull before the air alarm could even blink.',
        failure: 'The sealant gun jammed and you spent the shift chasing leaks with tape.'
    },
    {
        id: 'signal_relay', emoji: '📡', title: 'Deep-Space Signal Relay',
        success: 'You boosted a dying relay and restored contact with the outer colonies.',
        failure: 'You boosted the wrong frequency and the relay answered in static.'
    },
    {
        id: 'reactor_leak', emoji: '☢️', title: 'Reactor Coolant Leak',
        success: 'You clamped the leaking coolant line and kept the reactor purring at safe temperature.',
        failure: 'The coolant sprayed everywhere before you found the valve. Cold, wet, and late.'
    },
    {
        id: 'asteroid_survey', emoji: '🪨', title: 'Asteroid Survey',
        success: 'You charted a rich ore vein on a drifting asteroid and tagged it for the mining fleet.',
        failure: 'Your survey probe tumbled off into the dark before sending usable data.'
    },
    {
        id: 'checkpoint_scan', emoji: '🛰️', title: 'Smuggler Checkpoint',
        success: 'You spotted a hidden contraband compartment on the first scan.',
        failure: 'A cargo hauler slipped past while you argued with the manifest scanner.'
    },
    {
        id: 'data_audit', emoji: '💾', title: 'Data Core Audit',
        success: 'You tracked down a corrupted sector and restored the core with zero data loss.',
        failure: 'Your audit script deleted the wrong cache and the core sulked all shift.'
    },
    {
        id: 'escape_drill', emoji: '🚀', title: 'Escape Pod Drill',
        success: 'You launched all escape pods in record time and the drill scored a perfect run.',
        failure: 'One pod hatch jammed and the drill timer expired while you argued with the latch.'
    },
    {
        id: 'hydro_harvest', emoji: '🌱', title: 'Hydroponic Harvest',
        success: 'You harvested a glowing crop batch at peak ripeness — the galley is thrilled.',
        failure: 'A nutrient line burst and you spent the shift mopping glowing water.'
    },
    {
        id: 'vip_escort', emoji: '🛸', title: 'VIP Shuttle Escort',
        success: 'You escorted the dignitary shuttle through the lane with smooth flying and zero complaints.',
        failure: 'A stray asteroid forced a hard swerve and the VIP spilled their drink.'
    },
    {
        id: 'mech_repair', emoji: '🦾', title: 'Mech Bay Repair',
        success: 'You rebuilt a loader mech from spare parts and it walked out of the bay on its own.',
        failure: 'The mech booted in reverse and walked into a wall. Repeatedly.'
    },
    {
        id: 'beacon_tuning', emoji: '🔭', title: 'Beacon Tuning',
        success: 'You tuned the navigation beacon to a razor-sharp signal across three sectors.',
        failure: 'The beacon locked onto a commercial jingle station instead of the nav grid.'
    }
];

function rand(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

db.exec(`
CREATE TABLE IF NOT EXISTS work_sessions (
    sessionId TEXT PRIMARY KEY,
    userId TEXT NOT NULL,
    channelId TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL,
    result TEXT
);
CREATE INDEX IF NOT EXISTS idx_work_sessions_user ON work_sessions(userId, status);
`);

/* ------------------------------------------------------------------ helpers */

function timingTextFor(timingStatus, coffeeUsed) {
    if (timingStatus === 'early') return '⚡ **EARLY SHIFT** — You arrived ahead of schedule!';
    if (timingStatus === 'late') return `⏰ **LATE ARRIVAL** — ${coffeeUsed ? 'Coffee saved you from penalty!' : 'Salary reduced by 50%'}`;
    return '';
}

function itemUsageFor({ coffeeUsed, energyDrinkUsed, bonusAmount, timingStatus, scenarioBonus, critical }) {
    const lines = [];
    if (coffeeUsed) {
        lines.push(timingStatus === 'early'
            ? '☕ Coffee: you arrived early, doubling your base salary.'
            : '☕ Coffee: guaranteed an on-time arrival and protected your full salary.');
    }
    if (energyDrinkUsed) {
        lines.push(`⚡ Energy drink: boosted your energy and added 🪙 ${Number(bonusAmount).toLocaleString()}.`);
    }
    if (scenarioBonus > 0) {
        lines.push(`🎲 Scenario payout: ${critical ? 'critical bonus ×2 — ' : ''}🪙 ${Number(scenarioBonus).toLocaleString()}.`);
    }
    return lines.length ? `**ITEMS & BONUSES:**\n${lines.join('\n')}` : '';
}

/*
 * Pure outcome roll — exported so tests can verify randomized earnings and
 * success/failure without touching the database.
 */
function rollWorkOutcome({
    job,
    level = 0,
    baseSalary,
    bonusAmount = 0,
    coffeeUsed = false,
    energyDrinkUsed = false,
    rng = Math.random
} = {}) {
    const salary = Math.max(0, Number(baseSalary ?? job?.salary ?? 0) || 0);
    const bonus = Math.max(0, Number(bonusAmount) || 0);
    const pickIndex = Math.min(WORK_SCENARIOS.length - 1, Math.floor(rng() * WORK_SCENARIOS.length));
    const scenario = WORK_SCENARIOS[Math.max(0, pickIndex)];
    const successChance = Math.min(
        0.95,
        0.76 + (coffeeUsed ? 0.06 : 0) + (energyDrinkUsed ? 0.10 : 0) + Math.min(0.06, Math.max(0, Number(level) || 0) * 0.005)
    );
    const success = rng() < successChance;
    const critical = success && rng() < CRITICAL_SHIFT_CHANCE;
    let finalPay = 0;
    let scenarioBonus = 0;
    let mishapPenalty = 0;

    if (success) {
        scenarioBonus = Math.floor(Number(job?.salary ?? salary) * (0.15 + rng() * 0.45));
        if (critical) scenarioBonus *= 2;
        finalPay = Math.max(1, salary) + scenarioBonus + bonus;
    } else {
        const keptRate = 0.25 + rng() * 0.30; // 25%–55% of base salary still paid
        const keptBase = Math.max(1, Math.floor(salary * keptRate));
        mishapPenalty = Math.max(0, salary - keptBase);
        finalPay = keptBase + bonus;
    }

    return { scenario, success, critical, successChance, scenarioBonus, mishapPenalty, finalPay };
}

function createWorkSession(userId, channelId, now = Date.now()) {
    const sessionId = `work-${userId}-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const expiresAt = now + WORK_SESSION_TTL_MS;
    db.transaction(() => {
        // Keep the session table bounded: finished sessions older than 7 days are removed.
        db.prepare("DELETE FROM work_sessions WHERE status != 'pending' AND createdAt < ?").run(now - 7 * 24 * 60 * 60 * 1000);
        db.prepare("UPDATE work_sessions SET status = 'expired' WHERE status = 'pending' AND expiresAt <= ?").run(now);
        db.prepare("UPDATE work_sessions SET status = 'cancelled' WHERE userId = ? AND status = 'pending'").run(userId);
        db.prepare(`
            INSERT INTO work_sessions (sessionId, userId, channelId, status, createdAt, expiresAt)
            VALUES (?, ?, ?, 'pending', ?, ?)
        `).run(sessionId, userId, channelId || null, now, expiresAt);
    })();
    return { sessionId, userId, channelId, status: 'pending', createdAt: now, expiresAt };
}

/* ------------------------------------------------------------------ embeds */

function buildWorkPanelEmbed({ userId, job, level, progress, isMaxRank, nextJob }) {
    const target = job.workRequired || Math.max(1, progress);
    const displayed = isMaxRank ? 0 : Math.min(progress, target);
    const progressLine = isMaxRank
        ? '`MAXIMUM CLEARANCE HELD`'
        : `\`${createProgressBar(displayed, target)}\` **${displayed}/${target}**`;
    return new EmbedBuilder()
        .setColor(getColor(userId, 0x00d4ff))
        .setTitle(formatTitle(userId, '◢ SHIFT TERMINAL // READY TO CLOCK IN ◣', 'Work — Ready'))
        .setDescription([
            `**${job.icon} ${job.name}**`,
            `> ${job.description}`,
            '',
            '🎲 Each shift rolls a random situation with success, critical, or mishap outcomes.',
            'Press **Clock In & Work** below to start your shift.',
            '',
            `**PAY RANGE**  base 🪙 ${Number(job.salary).toLocaleString()} + random scenario earnings`,
            `**PROMOTION MATRIX**  ${progressLine}`
        ].join('\n'))
        .addFields(
            { name: formatFieldName(userId, '◈ Career Level', 'Career Level'), value: `${level + 1}/${jobs.length}`, inline: true },
            { name: formatFieldName(userId, '◈ Base Salary', 'Base Salary'), value: `🪙 ${Number(job.salary).toLocaleString()}`, inline: true },
            { name: formatFieldName(userId, '◈ Cooldown', 'Cooldown'), value: '✅ Ready now', inline: true }
        )
        .setFooter({ text: isHighTech(userId) ? 'NETQUEL CAREER GRID • press the button to begin your shift' : 'Career System' })
        .setTimestamp();
}

function buildWorkCooldownEmbed(userId, remainingMs, expiresAt) {
    const ready = expiresAt ? formatCooldownExpiry(expiresAt) : formatCooldownExpiry(Date.now() + remainingMs);
    return new EmbedBuilder()
        .setColor(getColor(userId, 0xffa640))
        .setTitle(formatTitle(userId, '◢ SHIFT LOCKOUT ACTIVE // COOLDOWN ◣', 'Work Cooldown'))
        .setDescription([
            '⏳ You are on cooldown for **/work**.',
            '',
            `**Ready:** ${ready}`,
            `**Remaining:** ${Math.max(1, Math.ceil(remainingMs / 1000))} seconds`
        ].join('\n'))
        .setFooter({ text: isHighTech(userId) ? 'NETQUEL CAREER GRID • cooldown synced' : 'Career System' })
        .setTimestamp();
}

function buildWorkPromotionEmbed(userId, job, nextJob) {
    return new EmbedBuilder()
        .setColor(getColor(userId, 0xffd166))
        .setTitle(formatTitle(userId, '◢ PROMOTION CLEARANCE AVAILABLE ◣', 'Promotion Available'))
        .setDescription(`Your record as **${job.name}** is complete. Submit **/job action:apply** to accept your next assignment: ${nextJob.icon} **${nextJob.name}**.`);
}

function buildWorkExpiredEmbed(userId) {
    return new EmbedBuilder()
        .setColor(getColor(userId, 0x778899))
        .setTitle('⏰ SHIFT EXPIRED')
        .setDescription('This shift offer expired before you clocked in. Run `/work` again to open a fresh shift.');
}

function buildWorkResultEmbed({
    userId,
    job,
    level,
    outcome,
    grossReward,
    taxAmount,
    netPay,
    timingStatus,
    coffeeUsed,
    energyDrinkUsed,
    bonusAmount,
    promotionUnlocked,
    nextJob,
    isMaxRank,
    progress,
    wallet,
    lifetimeWorkCount,
    lifetimeWorkEarnings,
    cooldownExpiresAt
}) {
    const scenario = outcome.scenario;
    const success = outcome.success;
    const critical = outcome.critical;
    const color = getColor(userId, critical ? 0xffd166 : success ? 0x00e5ff : 0xff5577);
    const headline = critical
        ? formatTitle(userId, '◢ CRITICAL SHIFT // JACKPOT ◣', 'Critical Shift!')
        : success
            ? formatTitle(userId, '◢ ASSIGNMENT COMPLETE // CREDIT LEDGER SYNCED ◣', 'Assignment Complete')
            : formatTitle(userId, '◢ SHIFT MISHAP // PARTIAL PAY ◣', 'Shift Mishap');
    const target = job.workRequired || Math.max(1, progress);
    const displayed = isMaxRank ? 0 : Math.min(progress, target);
    const progressLine = isMaxRank
        ? '`MAXIMUM CLEARANCE HELD`'
        : `\`${createProgressBar(displayed, target)}\` **${displayed}/${target}**`;
    const promoNote = promotionUnlocked && nextJob
        ? `\n⚡ **PROMOTION SIGNAL DETECTED** — use \`/job action:apply\` to advance to ${nextJob.icon} **${nextJob.name}**.`
        : '';
    const outcomeLabel = critical ? '🌟 **CRITICAL SUCCESS**' : success ? '✅ **SUCCESS**' : '💥 **MISHAP**';
    const nextShiftLine = cooldownExpiresAt
        ? `⏳ **Next shift ready:** ${formatCooldownExpiry(cooldownExpiresAt)}`
        : '⏳ **Next shift ready:** shortly';

    const description = [
        `**${scenario.emoji} ${scenario.title}**`,
        `> ${success ? scenario.success : scenario.failure}`,
        '',
        outcomeLabel,
        `**REWARD DEPOSITED**  \`🪙 +${Number(netPay).toLocaleString()} credits\``,
        taxAmount > 0 ? `**SLASHDRAGON BANK TAX**  \`🪙 -${Number(taxAmount).toLocaleString()} credits\`` : '',
        success && outcome.scenarioBonus > 0
            ? `**SCENARIO BONUS**  \`🪙 +${Number(outcome.scenarioBonus).toLocaleString()}${critical ? ' (critical ×2)' : ''}\``
            : '',
        !success && outcome.mishapPenalty > 0
            ? `**MISHAP DEDUCTION**  \`🪙 -${Number(outcome.mishapPenalty).toLocaleString()}\``
            : '',
        `**PROMOTION MATRIX**  ${progressLine}`,
        promoNote,
        timingTextFor(timingStatus, coffeeUsed),
        itemUsageFor({
            coffeeUsed,
            energyDrinkUsed,
            bonusAmount,
            timingStatus,
            scenarioBonus: outcome.scenarioBonus,
            critical
        }),
        nextShiftLine
    ].filter(Boolean).join('\n');

    return new EmbedBuilder()
        .setColor(color)
        .setTitle(headline)
        .setDescription(description)
        .addFields(
            { name: formatFieldName(userId, '◈ Outcome', 'Outcome'), value: critical ? '🌟 Critical Success' : success ? '✅ Success' : '💥 Mishap', inline: true },
            { name: formatFieldName(userId, '◈ Career Level', 'Career Level'), value: `${level + 1}/${jobs.length}`, inline: true },
            { name: formatFieldName(userId, '◈ Lifetime Assignments', 'Lifetime Assignments'), value: Number(lifetimeWorkCount).toLocaleString(), inline: true },
            { name: formatFieldName(userId, '◈ Work Revenue', 'Work Revenue'), value: `🪙 ${Number(lifetimeWorkEarnings).toLocaleString()}`, inline: true },
            { name: formatFieldName(userId, '◈ Wallet Node', 'Wallet'), value: `🪙 ${Number(wallet).toLocaleString()}`, inline: false }
        )
        .setFooter({ text: isHighTech(userId) ? 'NETQUEL CAREER GRID • Assignment telemetry verified' : 'Career System' })
        .setTimestamp();
}

function buildButtonRow(sessionId, disabled = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`work:clock:${sessionId}`)
            .setLabel(disabled ? 'Shift Completed' : 'Clock In & Work')
            .setEmoji(disabled ? '✅' : '🛠️')
            .setStyle(disabled ? ButtonStyle.Secondary : ButtonStyle.Success)
            .setDisabled(disabled)
    );
}

/*
 * Resolve a shift atomically. Exported for tests.
 * Returns { ok:true, type:'worked'|'promotion', ... } or { ok:false, reason }.
 */
function performWork(sessionId, userId, now = Date.now(), botUserId = null) {
    return db.transaction(() => {
        const session = db.prepare('SELECT * FROM work_sessions WHERE sessionId = ?').get(sessionId);
        if (!session) return { ok: false, reason: 'missing' };
        if (session.userId !== userId) return { ok: false, reason: 'not_owner' };
        if (session.status === 'used') return { ok: false, reason: 'used' };
        if (session.status === 'pending' && Number(session.expiresAt) <= now) {
            db.prepare("UPDATE work_sessions SET status = 'expired' WHERE sessionId = ? AND status = 'pending'").run(sessionId);
            return { ok: false, reason: 'expired' };
        }
        if (session.status !== 'pending') return { ok: false, reason: 'used' };

        const remaining = getRemainingTime(userId, 'work');
        if (remaining > 0) {
            db.prepare("UPDATE work_sessions SET status = 'cancelled' WHERE sessionId = ?").run(sessionId);
            return { ok: false, reason: 'cooldown', remaining };
        }

        const user = getUser(userId);
        const level = getCareerLevel(user);
        const job = getJob(level);
        const progress = Number(user.jobWorkProgress) || 0;
        const nextRank = jobs[level + 2];
        const isMaxRank = !nextRank;
        const isPromotionReady = !isMaxRank && progress >= job.workRequired;
        if (isPromotionReady) {
            db.prepare("UPDATE work_sessions SET status = 'used', result = ? WHERE sessionId = ?")
                .run(JSON.stringify({ type: 'promotion' }), sessionId);
            return { ok: true, type: 'promotion', job, nextJob: jobs[level + 1], level, isMaxRank };
        }

        let baseSalary = job.salary;
        let coffeeUsed = false;
        let energyDrinkUsed = false;
        let bonusAmount = 0;
        let timingStatus = 'normal';

        const lastWorkedAt = user.lastWorkedAt ? new Date(user.lastWorkedAt).getTime() : 0;
        const hoursSinceLastWork = lastWorkedAt ? (now - lastWorkedAt) / (1000 * 60 * 60) : Infinity;
        const EARLY_THRESHOLD = 1.5;
        const LATE_THRESHOLD = 2.5;
        if (hoursSinceLastWork < EARLY_THRESHOLD && lastWorkedAt > 0) timingStatus = 'early';
        else if (hoursSinceLastWork > LATE_THRESHOLD) timingStatus = 'late';
        else timingStatus = 'ontime';

        const coffeeQty = getItemQuantity(userId, 'coffee', db);
        if (coffeeQty > 0) {
            coffeeUsed = true;
            removeItem(userId, 'coffee', 1);
            if (timingStatus === 'early') {
                baseSalary = job.salary * 2;
            } else {
                timingStatus = 'ontime';
                baseSalary = job.salary;
            }
        } else if (timingStatus === 'late') {
            baseSalary = Math.floor(job.salary / 2);
        }

        const energyDrinkQty = getItemQuantity(userId, 'energy_drink', db);
        if (energyDrinkQty > 0) {
            energyDrinkUsed = true;
            removeItem(userId, 'energy_drink', 1);
            bonusAmount = rand(130, 500);
        }

        const outcome = rollWorkOutcome({
            job,
            level,
            baseSalary,
            bonusAmount,
            coffeeUsed,
            energyDrinkUsed
        });
        const prestigeMultiplier = Math.max(1, Number(user.prestigeMultiplier) || 1);
        const grossReward = Math.max(0, Math.floor(outcome.finalPay * prestigeMultiplier));
        let taxAmount = 0;
        if (level >= 1 && botUserId) {
            taxAmount = Math.floor(grossReward * 0.10);
            const bankUser = getUser(botUserId);
            bankUser.bank = Number(bankUser.bank || 0) + taxAmount;
            updateUser(bankUser);
            logTransaction(botUserId, 'tax', taxAmount, `Tax received from ${userId}`);
        }
        const netPay = grossReward - taxAmount;

        user.wallet = Number(user.wallet || 0) + netPay;
        user.jobWorkProgress = progress + 1;
        user.lifetimeWorkCount = (Number(user.lifetimeWorkCount) || 0) + 1;
        user.lifetimeWorkEarnings = (Number(user.lifetimeWorkEarnings) || 0) + grossReward;
        user.lastWorkedAt = new Date(now).toISOString();
        user.careerLevel = level;
        user.currentJobSalary = job.salary;
        const promotionUnlocked = !isMaxRank && user.jobWorkProgress >= job.workRequired;
        user.promotionStatus = isMaxRank
            ? 'MAXIMUM CLEARANCE'
            : promotionUnlocked ? 'ADVANCEMENT AVAILABLE' : 'IN PROGRESS';
        updateUser(user);

        // Annual recap work counter first, then the transaction log (so the
        // first tracked shift is not counted twice in the baseline year).
        try {
            require('../systems/leveling/yearlyRecap').recordWork(userId, now);
        } catch (error) {
            console.error('Work recap hook failed:', error.message);
        }
        logTransaction(userId, 'work', netPay, `${job.name}${taxAmount ? `; 10% tax paid: ${taxAmount}` : ''}`);
        setCooldown(userId, 'work');
        try {
            require('../systems/economy/questManager').recordQuestEvent(userId, 'work', 1, { job: job.name });
        } catch (error) {
            console.error('Work quest hook failed:', error.message);
        }

        const marked = db.prepare(
            "UPDATE work_sessions SET status = 'used', result = ? WHERE sessionId = ? AND status = 'pending'"
        ).run(JSON.stringify({ type: 'worked', success: outcome.success, netPay }), sessionId);
        if (marked.changes !== 1) throw new Error('Work session was already claimed.');

        return {
            ok: true,
            type: 'worked',
            job,
            level,
            outcome,
            grossReward,
            taxAmount,
            netPay,
            timingStatus,
            coffeeUsed,
            energyDrinkUsed,
            bonusAmount,
            promotionUnlocked,
            nextJob: promotionUnlocked ? jobs[level + 1] : null,
            isMaxRank,
            progress: user.jobWorkProgress,
            wallet: user.wallet,
            lifetimeWorkCount: user.lifetimeWorkCount,
            lifetimeWorkEarnings: user.lifetimeWorkEarnings,
            cooldownExpiresAt: getCooldown(userId, 'work')
        };
    })();
}

async function replyEphemeral(interaction, payload) {
    const body = typeof payload === 'string' ? { content: payload } : payload;
    try {
        if (interaction.replied || interaction.deferred) {
            return await interaction.followUp({ ...body, ephemeral: true });
        }
        return await interaction.reply({ ...body, ephemeral: true });
    } catch {
        return null;
    }
}

/* ------------------------------------------------------------------ command */

module.exports = {
    WORK_SCENARIOS,
    WORK_SESSION_TTL_MS,
    rollWorkOutcome,
    createWorkSession,
    performWork,
    buildWorkPanelEmbed,
    buildWorkCooldownEmbed,
    buildWorkResultEmbed,
    data: new SlashCommandBuilder().setName('work').setDescription('Complete a career assignment and earn credits'),

    async execute(interaction) {
        // Acknowledge FIRST — before any check, DB read, or lookup.
        await interaction.deferReply();

        if (interaction.channelId !== ALLOWED_CHANNEL) {
            return interaction.editReply({
                content: `❌ Access denied. Terminal locked to <#${ALLOWED_CHANNEL}>.`
            });
        }

        const userId = interaction.user.id;
        const remainingTime = getRemainingTime(userId, 'work');
        if (remainingTime > 0) {
            const expiresAt = getCooldown(userId, 'work');
            return interaction.editReply({
                embeds: [buildWorkCooldownEmbed(userId, remainingTime, expiresAt)]
            });
        }

        const user = getUser(userId);
        const level = getCareerLevel(user);
        const job = getJob(level);
        const progress = Number(user.jobWorkProgress) || 0;
        const nextRank = jobs[level + 2];
        const isMaxRank = !nextRank;

        if (!isMaxRank && progress >= job.workRequired) {
            return interaction.editReply({
                embeds: [buildWorkPromotionEmbed(userId, job, jobs[level + 1])]
            });
        }

        const session = createWorkSession(userId, interaction.channelId);
        return interaction.editReply({
            embeds: [buildWorkPanelEmbed({ userId, job, level, progress, isMaxRank, nextJob: nextRank })],
            components: [buildButtonRow(session.sessionId)]
        });
    },

    async handleComponent(interaction) {
        if (!interaction?.isButton?.() || !String(interaction.customId || '').startsWith('work:')) return;
        const parts = String(interaction.customId).split(':');
        const sessionId = parts.slice(2).join(':');
        if (!sessionId) return replyEphemeral(interaction, '❌ Unknown shift button.');

        const session = db.prepare('SELECT * FROM work_sessions WHERE sessionId = ?').get(sessionId);
        if (!session) {
            return replyEphemeral(interaction, '⏰ This shift no longer exists. Run `/work` to start a new one.');
        }
        if (session.userId !== interaction.user.id) {
            return replyEphemeral(interaction, '❌ This shift belongs to another worker. Run `/work` to start your own.');
        }
        if (session.status === 'used') {
            return replyEphemeral(interaction, '✅ You already completed this shift — rewards are paid only once. Run `/work` again when your cooldown ends.');
        }

        let result;
        try {
            result = performWork(sessionId, interaction.user.id, Date.now(), interaction.client?.user?.id || null);
        } catch (error) {
            console.error('Work shift failed:', error);
            return replyEphemeral(interaction, '❌ The shift could not be completed. Nothing was paid or consumed — try `/work` again.');
        }

        if (!result.ok) {
            if (result.reason === 'expired') {
                return interaction.update({
                    embeds: [buildWorkExpiredEmbed(interaction.user.id)],
                    components: [buildButtonRow(sessionId, true)]
                }).catch(() => {});
            }
            if (result.reason === 'cooldown') {
                const expiresAt = getCooldown(interaction.user.id, 'work') || (Date.now() + result.remaining);
                return interaction.update({
                    embeds: [buildWorkCooldownEmbed(interaction.user.id, result.remaining, expiresAt)],
                    components: [buildButtonRow(sessionId, true)]
                }).catch(() => {});
            }
            return replyEphemeral(interaction, '⏳ That shift was already processed. Run `/work` to check your cooldown.');
        }

        if (result.type === 'promotion') {
            return interaction.update({
                embeds: [buildWorkPromotionEmbed(interaction.user.id, result.job, result.nextJob)],
                components: [buildButtonRow(sessionId, true)]
            }).catch(() => {});
        }

        const embed = buildWorkResultEmbed({ userId: interaction.user.id, ...result });
        return interaction.update({
            embeds: [embed],
            components: [buildButtonRow(sessionId, true)]
        }).catch(() => {});
    }
};
