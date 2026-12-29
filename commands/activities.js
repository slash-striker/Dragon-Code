const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');
const db = require('../database');
const dmGuard = require('../systems/discord/dmGuard');
const { NEON, panel, gameEmbed } = require('../systems/games/gamenightUI');

/*
 * 💬 QOTD — "somebody in this server said this…"
 *
 * Quotes are logged when members tag a message with the watch emoji
 * (949479338275913799) or when someone pings that emoji. /qotd pulls a random
 * unlogged quote, posts it, and everyone has 60 seconds to guess the author
 * by clicking. Guessed-right players earn a small credit bonus; the round
 * then reveals the truth and the quote never repeats.
 *
 * This command is also the activities hub for the party games:
 * /activities action:bomb · math · mafia · spy — same engines as the
 * old standalone commands, just sharing one slash slot.
 */


// ===== merged from commands/bomb.js (bombEngine) =====
const bombEngine = (() => {
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');
const db = require('../database');
const casino = require('../systems/casino/casinoManager');
const { NEON, panel, gameEmbed } = require('../systems/games/gamenightUI');

/*
 * 💣 BOMB DEFUSAL — one bomb, up to five engineers, ten-second questions.
 *
 * The lobby fills with volunteers; when armed, everyone shares one bomb and
 * one ticking clock. Each question flashes a 4-option panel; the first correct
 * click defuses that stage. Two wrong wires (or the clock hitting zero) and
 * 💥 everyone loses their stake. Survive all five stages and the pot plus a
 * house bonus splits evenly between the survivors.
 */

const ENTRY_FEE = 500;
const HOUSE_BONUS = 2_500;
const STAGES = 5;
const ANSWER_MS = 10_000;
const MAX_PLAYERS = 5;
const sessions = new Map(); // channelId -> session

const QUESTIONS = [
    { q: 'Which color wire is typically the "ground" in a bomb?', a: ['Green', 'Red', 'Blue', 'Yellow'], correct: 0 },
    { q: 'C4 explodes at roughly how many m/s?', a: ['1,500', '4,000', '8,000', '12,000'], correct: 2 },
    { q: 'A "dead man\'s switch" detonates when the trigger is…', a: ['Pressed', 'Released', 'Cut', 'Doubled'], correct: 1 },
    { q: 'Which tool safely neutralizes acid-based triggers?', a: ['Water', 'Baking soda', 'Salt', 'Sugar'], correct: 1 },
    { q: 'TNT stands for…', a: ['Tri-nitro toluene', 'Tetra-nitro tetrazine', 'Tungsten nitride tool', 'Titan nitro thruster'], correct: 0 },
    { q: 'Bomb squads mostly use robots because…', a: ['They are faster', 'No human risk', 'Cheaper', 'Louder'], correct: 1 },
    { q: 'What does an EOD suit weigh, roughly?', a: ['15 kg', '40 kg', '80 kg', '120 kg'], correct: 2 },
    { q: 'A "smart bomb" steers using…', a: ['GPS/laser guidance', 'Magnetism', 'Wind', 'Luck'], correct: 0 },
    { q: 'Cutting which wire is classically fatal in fiction?', a: ['Blue', 'Red', 'Green', 'All of them'], correct: 3 },
    { q: 'The first modern bomb disposal unit formed in…', a: ['WWI', 'WWII', 'Vietnam', 'Cold War'], correct: 1 }
];
const WIRES = ['🔴 Red', '🔵 Blue', '🟢 Green', '🟡 Yellow'];

function bombArt(stage) {
    // ASCII bomb with a lit fuse that shortens as stages are cleared.
    const fuse = '≪≈≈≈≈≈'.slice(0, Math.max(1, 6 - stage));
    return '```\n' +
        `        _..._      ${'✦'.repeat(stage)}\n` +
        `      .::::. \`.\n` +
        `     :::::::.   :   fuse: ${fuse || 'BURNED'}\n` +
        `     ::::::::  .'\n` +
        `      ':::::'\`.\n` +
        `        ':::.'\n` +
        '```';
}

function lobbyEmbed(session) {
    const players = [...session.players.values()];
    return gameEmbed({
        title: 'BOMB DEFUSAL — LOBBY',
        color: NEON.red,
        lines: [
            panel(
                '```\n' +
                `DEVICE: VX-9 SCHEDULER · ${STAGES} STAGE LOCK\n` +
                `ENTRY FEE: 🪙${ENTRY_FEE} · SURVIVOR POT: 🪙${(ENTRY_FEE * players.length + HOUSE_BONUS).toLocaleString()}\n` +
                '```'
            ),
            `> 👥 **Engineers (${players.length}/${MAX_PLAYERS}):** ${players.length ? players.map(id => `<@${id}>`).join(' · ') : '*none yet — be the first to strap in*'}`,
            `> 💣 **${STAGES} questions. ${ANSWER_MS / 1000}s each. Two wrong wires = 💥.**`,
            `> Survivors split the pot + a 🪙 **${HOUSE_BONUS.toLocaleString()}** house bonus.`,
            `> ⏱️ Starts automatically when **${MAX_PLAYERS}** engineers strap in, or press ARM when ready.`,
            '',
            `*Stakes are taken on start. Death is permanent (for this round).*`
        ],
        footer: 'BOMB DEFUSAL · do not feed the bomb after midnight'
    });
}

function stageEmbed(session, qIndex, wide) {
    const q = QUESTIONS[qIndex % QUESTIONS.length];
    return gameEmbed({
        title: `BOMB DEFUSAL — STAGE ${session.stage}/${STAGES}`,
        color: session.stage >= STAGES - 1 ? NEON.red : NEON.gold,
        lines: [
            bombArt(session.stage),
            `> ⚡ **${q.q}**`,
            `> ❌ Wrong wires so far: **${session.wrong}/${2}**`,
            wide ? '' : `> Click fast — first correct wire cuts it.`
        ],
        footer: `STAGE ${session.stage} · ${ANSWER_MS / 1000}s on the clock`
    });
}

function questionButtons(qIndex) {
    const q = QUESTIONS[qIndex % QUESTIONS.length];
    return [new ActionRowBuilder().addComponents(q.a.map((label, idx) =>
        new ButtonBuilder()
            .setCustomId(`bomb_${qIndex}_${idx}`)
            .setLabel(label)
            .setStyle(ButtonStyle.Secondary)
    ))];
}

async function beginRound(channel, session, message) {
    session.phase = 'active';
    session.stage = 1;
    session.wrong = 0;
    session.solved = 0;
    nextQuestion(channel, session, message);
}

async function nextQuestion(channel, session, message) {
    if (session.stage > STAGES) return endGame(channel, session, message, 'win');
    const qIndex = session.stage - 1 + Math.floor(Math.random() * QUESTIONS.length);
    session.qIndex = qIndex;
    session.solvedThisStage = false;
    session.answered = new Set();

    const embed = stageEmbed(session, qIndex);
    await message.edit({ embeds: [embed], components: questionButtons(qIndex) }).catch(() => {});
    session.deadline = Date.now() + ANSWER_MS;
    session.timer = setTimeout(() => {
        session.wrong++;
        if (session.wrong >= 2) return endGame(channel, session, message, 'explode');
        session.stage++;
        nextQuestion(channel, session, message);
    }, ANSWER_MS);
}

async function endGame(channel, session, message, outcome) {
    clearTimeout(session.timer);
    sessions.delete(channel.id);
    db.prepare('DELETE FROM gamenight_sessions WHERE id = ?').run(session.id);

    const players = [...session.players.values()];
    if (outcome === 'win') {
        const pot = ENTRY_FEE * players.length + HOUSE_BONUS;
        const share = Math.floor(pot / players.length);
        for (const id of players) {
            try { casino.creditWallet(id, 'bomb-defusal', share, 'payout', 'bomb defused'); }
            catch (error) { console.error('bomb payout failed', id, error); }
        }
        await message.edit({
            embeds: [gameEmbed({
                title: 'BOMB DEFUSAL — DEFUSED ✂️',
                color: NEON.green,
                lines: [
                    panel(
                        '```\n' +
                        'WIRE CUT — DEVICE INERT\n' +
                        '=======================\n' +
                        `ALL ${STAGES} STAGES CLEARED\n` +
                        '```'
                    ),
                    `> 🏆 **Survivors (${players.length}):** ${players.map(id => `<@${id}>`).join(' · ')}`,
                    `> 💰 Each earns 🪙 **${share.toLocaleString()}** (pot + house bonus).`
                ]
            })],
            components: []
        }).catch(() => {});
    } else {
        await message.edit({
            embeds: [gameEmbed({
                title: 'BOMB DEFUSAL — DETONATED 💥',
                color: NEON.red,
                lines: [
                    panel(
                        '```\n' +
                        '     💥💥💥\n' +
                        '   DEVICE TRIGGERED\n' +
                        '=====================\n' +
                        `FAILED AT STAGE ${session.stage}/${STAGES}\n` +
                        '```'
                    ),
                    `> ☠️ The engineers are... redecorated. The 🪙 **${(ENTRY_FEE * players.length).toLocaleString()}** pot burns with them.`,
                    `> ♻️ Another device can be armed any time with \`/bomb\`.`
                ]
            })],
            components: []
        }).catch(() => {});
    }
}

const __engineExports = {
    data: new SlashCommandBuilder()
        .setName('bomb')
        .setDescription('Arm a bomb and defuse it with friends (party game, entry fee stakes)')
        .addSubcommand(sub => sub.setName('arm').setDescription('Open a bomb-defusal lobby'))
        .addSubcommand(sub => sub.setName('stats').setDescription('Your bomb-defusal record')),
    async execute(interaction) {
        // /activities delegates with action:stats instead of a subcommand.
        if (interaction.options.getSubcommand() === 'stats' || interaction.options.getString('action') === 'stats') {
            const stats = db.prepare('SELECT * FROM mini_game_stats WHERE userId = ? AND game = ?')
                .get(interaction.user.id, 'bomb-defusal');
            return interaction.reply({
                embeds: [gameEmbed({
                    userId: interaction.user.id,
                    title: 'BOMB DEFUSAL — RECORD',
                    lines: [stats
                        ? `> 🎮 Played **${stats.gamesPlayed}** · Defused **${stats.gamesWon}** · Earned 🪙 **${Number(stats.creditsEarned).toLocaleString()}**`
                        : '> No defusals on record. Volunteering is free… until it isn\'t.']
                })]
            });
        }

        const channel = interaction.channel;
        if (sessions.has(channel.id)) {
            return interaction.reply({ content: '💣 A bomb is already ticking in this channel.', ephemeral: true });
        }
        const existing = db.prepare(`SELECT * FROM gamenight_sessions WHERE channel_id = ? AND kind = 'bomb' AND phase = 'lobby'`)
            .get(channel.id);
        if (existing) db.prepare('DELETE FROM gamenight_sessions WHERE id = ?').run(existing.id);

        // Charge the host at arm time? No — fees are taken from all players
        // when the lobby arms, so joining is free until the bomb is live.
        const session = {
            id: `bomb-${channel.id}-${Date.now()}`,
            hostId: interaction.user.id,
            players: new Map([[interaction.user.id, true]]),
            stage: 0, wrong: 0, phase: 'lobby',
            startedAt: Date.now(), channelId: channel.id
        };
        sessions.set(channel.id, session);

        const embed = lobbyEmbed(session);
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('bomb_join').setLabel('🧷 Strap in').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('bomb_leave').setLabel('🚪 Bail out').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('bomb_arm').setLabel('💣 ARM NOW').setStyle(ButtonStyle.Danger)
        );
        await interaction.reply({ embeds: [embed], components: [row], fetchReply: true });
        const message = await interaction.fetchReply();
        session.messageId = message.id;
        db.prepare(`INSERT INTO gamenight_sessions (id, channel_id, messageId, host_id, kind, phase, state, ends_at)
            VALUES (?, ?, ?, ?, 'bomb', 'lobby', '{}', ?)`)
            .run(session.id, channel.id, message.id, session.hostId, Date.now() + 5 * 60_000);

        const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: 5 * 60_000 });
        collector.on('collect', async i => {
            try {
                if (session.phase !== 'lobby') {
                    // Active-game clicks are handled by armHandler below.
                    return;
                }
                if (i.customId === 'bomb_join') {
                    if (session.players.has(i.user.id)) {
                        return i.reply({ content: 'You are already strapped in.', ephemeral: true });
                    }
                    if (session.players.size >= MAX_PLAYERS) {
                        return i.reply({ content: `Lobby full (${MAX_PLAYERS} max).`, ephemeral: true });
                    }
                    // Wallet check at join so ARM never fails mid-charge.
                    const wallet = Number(db.prepare('SELECT wallet FROM users WHERE userId = ?').get(i.user.id)?.wallet || 0);
                    if (wallet < ENTRY_FEE) {
                        return i.reply({ content: `❌ You need 🪙 **${ENTRY_FEE}** in your wallet to strap in.`, ephemeral: true });
                    }
                    session.players.set(i.user.id, true);
                    await i.update({ embeds: [lobbyEmbed(session)], components: [row] });
                    if (session.players.size >= MAX_PLAYERS) {
                        // Keep the collector alive — it also grades the answers.
                        for (const id of session.players.keys()) {
                            try { casino.debitWallet(id, 'bomb-defusal', ENTRY_FEE, 'bomb entry'); }
                            catch (error) { console.error('bomb fee failed', id, error); }
                        }
                        await beginRound(channel, session, message);
                    }
                    return;
                }
                if (i.customId === 'bomb_leave') {
                    if (!session.players.has(i.user.id)) {
                        return i.reply({ content: 'You are not in this lobby.', ephemeral: true });
                    }
                    if (i.user.id === session.hostId && session.players.size === 1) {
                        collector.stop('empty');
                        sessions.delete(channel.id);
                        db.prepare('DELETE FROM gamenight_sessions WHERE id = ?').run(session.id);
                        return i.update({
                            embeds: [gameEmbed({ title: 'BOMB DEFUSAL — STOOD DOWN', color: NEON.dim, lines: ['> The host bailed. The bomb squad stands down.'] })],
                            components: []
                        });
                    }
                    session.players.delete(i.user.id);
                    return i.update({ embeds: [lobbyEmbed(session)], components: [row] });
                }
                if (i.customId === 'bomb_arm') {
                    if (i.user.id !== session.hostId) {
                        return i.reply({ content: 'Only the host can arm early.', ephemeral: true });
                    }
                    if (session.players.size < 1) {
                        return i.reply({ content: 'At least one engineer must strap in.', ephemeral: true });
                    }
                    // Collector stays live — same collector grades the wires.
                    for (const id of session.players.keys()) {
                        try { casino.debitWallet(id, 'bomb-defusal', ENTRY_FEE, 'bomb entry'); }
                        catch (error) { console.error('bomb fee failed', id, error); }
                    }
                    await i.update({ embeds: [lobbyEmbed(session)], components: [] });
                    await beginRound(channel, session, message);
                }
            } catch (error) {
                console.error('bomb lobby error', error);
                if (!i.replied && !i.deferred) {
                    await i.reply({ content: '❌ Something went wrong in the lobby.', ephemeral: true }).catch(() => {});
                }
            }
        });
        collector.on('end', async (_, reason) => {
            if (reason === 'time' && session.phase === 'lobby') {
                sessions.delete(channel.id);
                db.prepare('DELETE FROM gamenight_sessions WHERE id = ?').run(session.id);
                await message.edit({
                    embeds: [gameEmbed({ title: 'BOMB DEFUSAL — LOBBY EXPIRED', color: NEON.dim, lines: ['> Nobody armed the bomb. It times out gracefully. 💤'] })],
                    components: []
                }).catch(() => {});
            }
        });

        // Answer handler rides the SAME collector as the lobby so buttons
        // keep working after arming (stopping it would kill the wires).
        const armHandler = async i => {
            if (session.phase !== 'active') return;
            if (!i.customId.startsWith('bomb_') || session.qIndex === undefined) return;
            const [_, qIndexStr, choiceStr] = i.customId.split('_');
            if (Number(qIndexStr) !== session.qIndex) return;
            if (session.answered.has(i.user.id)) {
                return i.reply({ content: 'One wire per question!', ephemeral: true });
            }
            session.answered.add(i.user.id);
            const q = QUESTIONS[session.qIndex % QUESTIONS.length];
            const correct = Number(choiceStr) === q.correct;
            if (!correct) {
                session.wrong++;
                if (session.wrong >= 2) {
                    await i.reply({ content: `🔴💥 That was the second wrong wire, <@${i.user.id}>…`, ephemeral: true }).catch(() => {});
                    return endGame(channel, session, message, 'explode');
                }
                await i.reply({ content: `🔴 Wrong wire, <@${i.user.id}> — the fuse shortens (${session.wrong}/2).`, ephemeral: true });
                return;
            }
            session.solvedThisStage = true;
            clearTimeout(session.timer);
            await i.reply({ content: `✂️ <@${i.user.id}> cuts the right wire! Stage ${session.stage} cleared.`, ephemeral: false });
            session.stage++;
            setTimeout(() => nextQuestion(channel, session, message), 2_500);
        };
        collector.on('collect', armHandler);
    }
};

return __engineExports;
})();

// ===== merged from commands/math.js (mathEngine) =====
const mathEngine = (() => {
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');
const db = require('../database');
const casino = require('../systems/casino/casinoManager');
const { NEON, panel, gameEmbed } = require('../systems/games/gamenightUI');

/*
 * ⚡ MATH DUEL — open challenge, first correct answer takes the pot.
 *
 * /math opens a duel with a procedurally generated equation. The first
 * player to click the correct answer wins the pot (entry fees + house seed).
 * Every wrong click burns that player's fee into the pot and fattens the
 * prize for whoever is faster.
 */

const ENTRY_FEE = 200;
const HOUSE_SEED = 1_000;
const ANSWER_MS = 20_000;
const active = new Map(); // channelId -> session

function makeProblem(difficulty) {
    const ops = ['+', '−', '×'];
    const pick = arr => arr[Math.floor(Math.random() * arr.length)];
    const config = {
        easy: { max: 20, ops: ['+', '−'] },
        medium: { max: 60, ops: ['+', '−', '×'] },
        hard: { max: 150, ops: ['+', '−', '×'] }
    }[difficulty];
    const a = 2 + Math.floor(Math.random() * config.max);
    const b = 2 + Math.floor(Math.random() * config.max);
    const op = pick(config.ops);
    const answer = op === '+' ? a + b : op === '−' ? a - b : a * b;
    const shownOp = op === '−' ? '−' : op === '×' ? '×' : '+';
    return { text: `${a} ${shownOp} ${b}`, answer };
}

function buildChoices(answer) {
    // Correct answer + three near-misses that look plausible.
    const set = new Set([answer]);
    while (set.size < 4) {
        const delta = Math.max(1, Math.round(Math.abs(answer) * 0.12)) + Math.floor(Math.random() * 9);
        const candidate = answer + (Math.random() < 0.5 ? delta : -delta);
        if (candidate !== answer && candidate > -999) set.add(candidate);
    }
    return [...set].sort(() => Math.random() - 0.5);
}

function render(session) {
    const { problem } = session;
    return gameEmbed({
        title: 'MATH DUEL',
        color: NEON.cyan,
        lines: [
            panel(
                '```\n' +
                `DIFFICULTY: ${session.difficulty.toUpperCase()}\n` +
                `━━━━━━━━━━━━━━━━━━━━━━━━\n` +
                `\n` +
                `        ${problem.text} = ?\n` +
                `\n` +
                '```'
            ),
            `> 💰 **Pot:** 🪙 **${(HOUSE_SEED + session.pot).toLocaleString()}** (house seed + fees)`,
            `> ⚡ First correct click wins it all — wrong clicks only fatten the pot.`,
            `> ⏱️ <t:${Math.floor(session.deadline / 1000)}:R> on the clock.`
        ],
        footer: 'MATH DUEL · calculators are for the weak'
    });
}

function answerButtons(session) {
    return [new ActionRowBuilder().addComponents(
        session.choices.map((value, idx) => new ButtonBuilder()
            .setCustomId(`math_${session.id}_${idx}`)
            .setLabel(String(value))
            .setStyle(ButtonStyle.Primary))
    )];
}

const __engineExports = {
    data: new SlashCommandBuilder()
        .setName('math')
        .setDescription('Open a Math Duel — first correct answer takes the pot')
        .addStringOption(option => option.setName('difficulty')
            .setDescription('How evil the equation should be')
            .addChoices(
                { name: '🟢 Easy — small numbers', value: 'easy' },
                { name: '🟡 Medium', value: 'medium' },
                { name: '🔴 Hard — big numbers', value: 'hard' }
            )),
    ENTRY_FEE,
    async execute(interaction) {
        const channel = interaction.channel;
        if (active.has(channel.id)) {
            return interaction.reply({ content: '⚡ A duel is already running here — answer it!', ephemeral: true });
        }
        await interaction.deferReply();
        const wallet = Number(db.prepare('SELECT wallet FROM users WHERE userId = ?').get(interaction.user.id)?.wallet || 0);
        if (wallet < ENTRY_FEE) {
            return interaction.editReply({ content: `❌ You need 🪙 **${ENTRY_FEE}** in your wallet to open a duel.` });
        }

        const difficulty = interaction.options.getString('difficulty') ?? 'medium';
        const problem = makeProblem(difficulty);
        const session = {
            id: `${Date.now()}`,
            hostId: interaction.user.id,
            difficulty,
            problem,
            choices: buildChoices(problem.answer),
            pot: 0,
            wrong: new Set(),
            answered: false,
            deadline: Date.now() + ANSWER_MS
        };

        try { casino.debitWallet(interaction.user.id, 'math-duel', ENTRY_FEE, 'math duel entry'); }
        catch (error) {
            console.error('math fee failed', error);
            return interaction.editReply({ content: '❌ Could not take the entry fee — try again.' });
        }

        const message = await interaction.editReply({ embeds: [render(session)], components: answerButtons(session) });
        active.set(channel.id, session);

        const timer = setTimeout(async () => {
            if (session.answered) return;
            active.delete(channel.id);
            await message.edit({
                embeds: [gameEmbed({
                    title: 'MATH DUEL — TIMEOUT',
                    color: NEON.dim,
                    lines: [
                        panel(`\u0060\u0060\u0060\nNOBODY SOLVED IT\n===============\n${problem.text} = ${problem.answer}\n\u0060\u0060\u0060`),
                        `> 🪙 **${(HOUSE_SEED + session.pot).toLocaleString()}** burns with the equation.`
                    ]
                })],
                components: []
            }).catch(() => {});
        }, ANSWER_MS);

        const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: ANSWER_MS });
        collector.on('collect', async i => {
            try {
                if (session.answered) {
                    return i.reply({ content: '⚡ The duel is already decided.', ephemeral: true });
                }
                const idx = Number(i.customId.split('_').pop());
                const picked = session.choices[idx];
                if (picked === problem.answer) {
                    session.answered = true;
                    clearTimeout(timer);
                    active.delete(channel.id);
                    const prize = HOUSE_SEED + session.pot;
                    try { casino.creditWallet(i.user.id, 'math-duel', prize, 'payout', `solved ${problem.text}`); }
                    catch (error) { console.error('math payout failed', error); }
                    await i.update({
                        embeds: [gameEmbed({
                            title: 'MATH DUEL — SOLVED ⚡',
                            color: NEON.green,
                            lines: [
                                panel(`\u0060\u0060\u0060\n${problem.text} = ${problem.answer}\n=================\nSOLVED IN ${((Date.now() - (session.deadline - ANSWER_MS)) / 1000).toFixed(1)}s\n\u0060\u0060\u0060`),
                                `> 🏆 <@${i.user.id}> out-computed everyone and takes 🪙 **${prize.toLocaleString()}**.`
                            ]
                        })],
                        components: []
                    });
                    collector.stop('solved');
                    return;
                }
                // Wrong: burn the fee into the pot once per player.
                if (!session.wrong.has(i.user.id)) {
                    try {
                        casino.debitWallet(i.user.id, 'math-duel', ENTRY_FEE, 'math duel wrong answer');
                        session.pot += ENTRY_FEE;
                        session.wrong.add(i.user.id);
                    } catch { /* no wallet — let them keep clicking harmlessly */ }
                }
                await i.reply({ content: `❌ ${picked} is not it. The pot grows…`, ephemeral: true });
                const msg = await channel.messages.fetch(message.id).catch(() => null);
                if (msg) await msg.edit({ embeds: [render(session)], components: answerButtons(session) }).catch(() => {});
            } catch (error) {
                console.error('math duel error', error);
            }
        });
        collector.on('end', () => clearTimeout(timer));
    }
};

return __engineExports;
})();

// ===== merged from commands/mafia.js (mafiaEngine) =====
const mafiaEngine = (() => {
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, Events } = require('discord.js');
const db = require('../database');
const { NEON, panel, gameEmbed } = require('../systems/games/gamenightUI');

/*
 * 🕵️ MAFIA: NEON PROTOCOL — social deduction for 5–10 players, one thread.
 *
 * Flow: lobby → role cards DM'd → night (mafia + doctor act in the thread)
 * → dawn report → day discussion & lynch vote → repeat until one side wins.
 *
 * Roles (14 total, scaled by player count):
 *   🗡️ Mafia        — kills one player each night. Wins at parity or killing everyone.
 *   🩺 Doctor       — shields one player each night (self ok, not twice in a row).
 *   👮 Detective    — investigates one player each night; learns MAFIA / INNOCENT.
 *   🎤 Celebrity    — if killed, identity is revealed at dawn (public proof).
 *   🔫 Vigilante    — may shoot one player, once, on any night. Hates wrong guesses.
 *   🧠 Villager     — no power, all the gossip.
 */

const NIGHT_MS = 45_000;      // night phase length
const DAY_DISCUSS_MS = 60_000; // day discussion before the vote
const VOTE_MS = 30_000;
const MIN_PLAYERS = 5;
const MAX_PLAYERS = 10;
const sessions = new Map(); // channelId -> session

function roleListFor(count) {
    const mafia = Math.max(1, Math.floor(count / 4));
    const roles = [];
    for (let i = 0; i < mafia; i++) roles.push('mafia');
    if (count >= 5) roles.push('doctor');
    if (count >= 6) roles.push('detective');
    if (count >= 7) roles.push('vigilante');
    if (count >= 8) roles.push('celebrity');
    while (roles.length < count) roles.push('villager');
    return roles.sort(() => Math.random() - 0.5);
}

const ROLE_META = {
    mafia: { emoji: '🗡️', name: 'Mafia', desc: 'Each night, choose someone to eliminate. Win when mafia ≥ everyone else.' },
    doctor: { emoji: '🩺', name: 'Doctor', desc: 'Each night, shield one player from the mafia. Can\'t shield the same person twice in a row.' },
    detective: { emoji: '👮', name: 'Detective', desc: 'Each night, investigate one player. You learn MAFIA or INNOCENT.' },
    vigilante: { emoji: '🔫', name: 'Vigilante', desc: 'One bullet. Any night, you may shoot a suspect. Choose wisely.' },
    celebrity: { emoji: '🎤', name: 'Celebrity', desc: 'When you die, your role is revealed to the whole town at dawn.' },
    villager: { emoji: '🧠', name: 'Villager', desc: 'No special power — but your vote and your voice matter.' }
};

function roleCardEmbed(role) {
    const meta = ROLE_META[role];
    return gameEmbed({
        title: 'YOUR ROLE',
        color: role === 'mafia' ? NEON.red : NEON.cyan,
        lines: [
            panel(
                '```\n' +
                `${meta.emoji} ${meta.name.toUpperCase()}\n` +
                '-------------------\n' +
                `${meta.desc}\n` +
                '```'
            ),
            '> 🤐 Tell no one. The thread is the town square.',
            role === 'mafia' ? '> 🗡️ Your partners will be named in the night thread.' : ''
        ]
    });
}

function lobbyEmbed(session) {
    const players = [...session.players.keys()];
    return gameEmbed({
        title: 'MAFIA: NEON PROTOCOL — LOBBY',
        color: NEON.purple,
        lines: [
            panel(
                '```\n' +
                `PLAYERS: ${players.length}/${MAX_PLAYERS} (min ${MIN_PLAYERS})\n` +
                `ROLES: mafia ${Math.max(1, Math.floor(Math.max(players.length, MIN_PLAYERS) / 4))} · doctor · detective\n` +
                `${players.length >= 7 ? 'vigilante · ' : ''}${players.length >= 8 ? 'celebrity · ' : ''}villagers\n` +
                '```'
            ),
            `> 👥 ${players.length ? players.map(id => `<@${id}>`).join(' · ') : '*empty lobby*'}`,
            `> 🌙 Nights = secret actions in the thread. ☀️ Days = debate + lynch vote.`,
            `> 🗡️ Mafia win at parity. 🏘️ Town wins when every mafia is gone.`,
            `> Starts automatically at **${MAX_PLAYERS} players** — or the host presses START.`
        ],
        footer: 'MAFIA · trust no one, especially the quiet ones'
    });
}

function aliveList(session) {
    // During the game, roles stay secret — names only.
    return [...session.players.entries()]
        .filter(([, p]) => p.alive)
        .map(([id]) => `<@${id}>`);
}

async function threadAnnounce(session, embed, content = null) {
    await session.thread.send({ content, embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
}

async function startNight(channel, session, reason = 'Night falls.') {
    session.phase = 'night';
    session.night++;
    session.nightActions = { mafia: {}, doctor: null, detective: null, vigilante: null };

    await threadAnnounce(session, gameEmbed({
        title: `NIGHT ${session.night}`,
        color: NEON.purple,
        lines: [
            panel('```\n' + '🌙 THE CITY SLEEPS\n==================\n' + reason + '\n```'),
            `> 🗡️ **Mafia** — name a target (type \`kill @player\`).`,
            `> 🩺 **Doctor** — \`shield @player\` (not the same person twice in a row).`,
            `> 👮 **Detective** — \`investigate @player\`.`,
            `> 🔫 **Vigilante** — \`shoot @player\` (one bullet, ever).`,
            `> ⏱️ Actions resolve <t:${Math.floor((Date.now() + NIGHT_MS) / 1000)}:R>.`
        ]
    }));

    // Publicly ping the roles that act tonight, without revealing who is who
    // beyond what the role list already implies.
    session.timer = setTimeout(() => resolveNight(channel, session).catch(() => {}), NIGHT_MS);
}

function parseAction(text) {
    const match = /^(kill|shield|investigate|shoot)\s+(?:<@!?)(\d{5,})(?:>)$/i.exec(text.trim());
    return match ? { action: match[1].toLowerCase(), targetId: match[2] } : null;
}

async function resolveNight(channel, session) {
    clearTimeout(session.timer);
    session.phase = 'dawn';
    const actions = session.nightActions;
    const deaths = new Set();

    // Vigilante shot.
    if (actions.vigilante?.targetId) {
        const target = session.players.get(actions.vigilante.targetId);
        if (target?.alive) deaths.add(actions.vigilante.targetId);
    }
    // Mafia kill (majority target, or first submitted).
    const killVotes = Object.values(actions.mafia || {});
    if (killVotes.length) {
        const tally = {};
        for (const t of killVotes) tally[t] = (tally[t] || 0) + 1;
        const targetId = Object.entries(tally).sort((a, b) => b[1] - a[1])[0][0];
        const shielded = actions.doctor === targetId;
        const target = session.players.get(targetId);
        if (!shielded && target?.alive) {
            deaths.add(targetId);
            target.diedBy = 'mafia';
        } else if (shielded) {
            session.lastSaved = targetId;
        }
    }
    // Detective result goes to the detective by DM.
    if (actions.detective?.targetId) {
        const target = session.players.get(actions.detective.targetId);
        const detective = [...session.players.entries()].find(([, p]) => p.role === 'detective' && p.alive);
        if (detective && target) {
            const isMafia = target.role === 'mafia';
            await dmGuard.send(channel.client, detective[0], {
                embeds: [gameEmbed({
                    title: 'DETECTIVE REPORT',
                    color: isMafia ? NEON.red : NEON.green,
                    lines: [`> 🔍 <@${actions.detective.targetId}> is **${isMafia ? '🗡️ MAFIA' : '✅ INNOCENT'}**.`]
                })]
            });
        }
    }

    for (const id of deaths) {
        const p = session.players.get(id);
        p.alive = false;
        p.revealed = p.role === 'celebrity';
    }

    // Win checks.
    const alive = [...session.players.values()].filter(p => p.alive);
    const mafiaAlive = alive.filter(p => p.role === 'mafia').length;
    if (mafiaAlive === 0) return endGame(channel, session, 'town');
    if (mafiaAlive >= alive.length - mafiaAlive) return endGame(channel, session, 'mafia');

    // Dawn report.
    const lines = [panel('```\n' + '☀️ DAWN BREAKS\n================\n' + '```')];
    if (deaths.size === 0) {
        lines.push('> 🎉 Everyone made it through the night. The doctor earns their keep.');
    } else {
        for (const id of deaths) {
            const p = session.players.get(id);
            lines.push(`> 💀 <@${id}> was eliminated${p.revealed ? ` — they were the 🎤 **${ROLE_META[p.role].name}**!` : ''}.`);
        }
        if (session.lastSaved) lines.push(`> 🩺 A life was saved overnight — the shield held.`);
    }
    lines.push('');
    lines.push(`> 🏘️ **Alive (${alive.length}):** ${alive.map(p => p.id ? '' : '').join('')}${aliveList(session).join(' · ')}`);
    lines.push(`> 💬 Day ${session.night}: debate below. Voting opens shortly.`);

    await threadAnnounce(session, gameEmbed({ title: `DAWN ${session.night}`, color: NEON.gold, lines }));
    session.discussTimer = setTimeout(() => startVote(channel, session).catch(() => {}), DAY_DISCUSS_MS);
}

async function startVote(channel, session) {
    session.phase = 'vote';
    session.votes = {};
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mafia_skip_${session.id}`).setLabel('☕ Skip lynching').setStyle(ButtonStyle.Secondary)
    );
    await threadAnnounce(session, gameEmbed({
        title: `TRIAL — DAY ${session.night}`,
        color: NEON.red,
        lines: [
            panel('```\n' + '⚖️ LYNCH VOTE\n=============\n' + '```'),
            `> Vote by clicking a name below. Majority (plurality) is lynched. Ties = no lynch.`,
            `> ⏱️ Polls close <t:${Math.floor((Date.now() + VOTE_MS) / 1000)}:R>.`
        ]
    }));
    const alive = [...session.players.entries()].filter(([, p]) => p.alive);
    const voteRow = new ActionRowBuilder().addComponents(
        alive.slice(0, 5).map(([id], idx) => new ButtonBuilder()
            .setCustomId(`mafia_vote_${session.id}_${id}`)
            .setLabel(`⚖️ Lynch #${idx + 1}`)
            .setStyle(ButtonStyle.Danger))
    );
    // Buttons can only show labels, so the embed lists the candidates.
    await threadAnnounce(session, gameEmbed({
        title: 'CANDIDATES',
        color: NEON.cyan,
        lines: alive.map(([id], idx) => `> **${idx + 1}.** <@${id}> — matches **⚖️ Lynch #${idx + 1}**`)
    }), null);
    const poll = await session.thread.send({ components: [voteRow, row] });
    session.pollId = poll.id;
    session.timer = setTimeout(() => closeVote(channel, session).catch(() => {}), VOTE_MS);
}

async function closeVote(channel, session) {
    clearTimeout(session.timer);
    const tally = {};
    for (const target of Object.values(session.votes)) tally[target] = (tally[target] || 0) + 1;
    const entries = Object.entries(tally).sort((a, b) => b[1] - a[1]);
    let lynched = null;
    if (entries.length && (entries.length > 1 ? entries[0][1] > entries[1][1] : true)) {
        lynched = entries[0][0];
    }
    if (lynched) {
        const p = session.players.get(lynched);
        p.alive = false;
        p.revealed = true; // lynch reveals the role
        await threadAnnounce(session, gameEmbed({
            title: 'THE TOWN HAS SPOKEN',
            color: NEON.red,
            lines: [
                panel('```\n' + '⚖️ VERDICT: GUILTY\n==================\n' + '```'),
                `> 💀 <@${lynched}> was lynched — they were ${ROLE_META[p.role].emoji} **${ROLE_META[p.role].name}**!`
            ]
        }));
    } else {
        await threadAnnounce(session, gameEmbed({
            title: 'NO CONSENSUS',
            color: NEON.dim,
            lines: ['> 🌫️ The town cannot agree. No one hangs today.']
        }));
    }

    const alive = [...session.players.values()].filter(p => p.alive);
    const mafiaAlive = alive.filter(p => p.role === 'mafia').length;
    if (mafiaAlive === 0) return endGame(channel, session, 'town');
    if (mafiaAlive >= alive.length - mafiaAlive) return endGame(channel, session, 'mafia');

    setTimeout(() => startNight(channel, session, 'The trial is over. Dusk approaches.').catch(() => {}), 5_000);
}

async function endGame(channel, session, winner) {
    clearTimeout(session.timer);
    clearTimeout(session.discussTimer);
    sessions.delete(channel.id);
    db.prepare('DELETE FROM gamenight_sessions WHERE id = ?').run(session.id);

    const roster = [...session.players.entries()].map(([id, p]) =>
        `> ${p.alive ? '🟢' : '💀'} <@${id}> — ${ROLE_META[p.role].emoji} **${ROLE_META[p.role].name}**`);
    await threadAnnounce(session, gameEmbed({
        title: winner === 'mafia' ? '🗡️ MAFIA VICTORY' : '🏘️ TOWN VICTORY',
        color: winner === 'mafia' ? NEON.red : NEON.green,
        lines: [
            panel('```\n' + (winner === 'mafia' ? 'THE CITY BELONGS TO THE MAFIA' : 'THE TOWN IS CLEAN AGAIN') + '\n=============================\n' + '```'),
            ...roster
        ]
    }));
    // Unarchive guard: keep the thread open a while so players can react.
}

const __engineExports = {
    data: new SlashCommandBuilder()
        .setName('mafia')
        .setDescription('Mafia: Neon Protocol — social deduction with friends (5–10 players)')
        .addSubcommand(sub => sub.setName('start').setDescription('Open a Mafia lobby in this channel')),
    async execute(interaction) {
        const channel = interaction.channel;
        if (sessions.has(channel.id)) {
            return interaction.reply({ content: '🕵️ A game is already running in this channel.', ephemeral: true });
        }
        await interaction.deferReply();
        const session = {
            id: `mafia-${channel.id}-${Date.now()}`,
            hostId: interaction.user.id,
            players: new Map([[interaction.user.id, { role: null, alive: true, id: interaction.user.id }]]),
            phase: 'lobby', night: 0
        };
        sessions.set(channel.id, session);

        const message = await interaction.editReply({ embeds: [lobbyEmbed(session)], components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('mafia_join').setLabel('🚪 Join').setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId('mafia_leave').setLabel('👋 Leave').setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId('mafia_begin').setLabel('▶️ Begin').setStyle(ButtonStyle.Primary)
            )
        ], fetchReply: true });

        const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: 10 * 60_000 });
        collector.on('collect', async i => {
            try {
                if (i.customId === 'mafia_join') {
                    if (session.players.has(i.user.id)) return i.reply({ content: 'You are already in.', ephemeral: true });
                    if (session.players.size >= MAX_PLAYERS) return i.reply({ content: `Lobby full (${MAX_PLAYERS}).`, ephemeral: true });
                    session.players.set(i.user.id, { role: null, alive: true, id: i.user.id });
                    return i.update({ embeds: [lobbyEmbed(session)] });
                }
                if (i.customId === 'mafia_leave') {
                    if (i.user.id === session.hostId && session.players.size === 1) {
                        sessions.delete(channel.id);
                        return i.update({ embeds: [gameEmbed({ title: 'MAFIA — LOBBY CLOSED', color: NEON.dim, lines: ['> The host closed the lobby.'] })], components: [] });
                    }
                    session.players.delete(i.user.id);
                    return i.update({ embeds: [lobbyEmbed(session)] });
                }
                if (i.customId === 'mafia_begin') {
                    if (i.user.id !== session.hostId) return i.reply({ content: 'Only the host begins the game.', ephemeral: true });
                    if (session.players.size < MIN_PLAYERS) {
                        return i.reply({ content: `Need at least **${MIN_PLAYERS}** players (you have ${session.players.size}).`, ephemeral: true });
                    }
                    await i.update({ components: [] });
                    collector.stop('started');

                    // Create the thread and deal roles.
                    const thread = await message.startThread({
                        name: `🕵️ Mafia: Neon Protocol — Night 0`,
                        autoArchiveDuration: 60
                    });
                    session.thread = thread;
                    db.prepare(`INSERT INTO gamenight_sessions (id, channel_id, messageId, host_id, kind, phase, state, ends_at)
                        VALUES (?, ?, ?, ?, 'mafia', 'night', '{}', ?)`)
                        .run(session.id, channel.id, message.id, session.hostId, Date.now() + 2 * 60 * 60_000);

                    const roles = roleListFor(session.players.size);
                    let idx = 0;
                    for (const [id, p] of session.players) {
                        p.role = roles[idx++];
                        await dmGuard.send(channel.client, id, { embeds: [roleCardEmbed(p.role)] });
                    }
                    const mafia = [...session.players.entries()].filter(([, p]) => p.role === 'mafia');
                    for (const [id] of mafia) {
                        await dmGuard.send(channel.client, id, {
                            embeds: [gameEmbed({
                                title: 'YOUR MAFIA PARTNERS',
                                color: NEON.red,
                                lines: mafia.map(([mid]) => `> 🗡️ <@${mid}>`)
                            })]
                        });
                    }
                    await thread.send({
                        embeds: [gameEmbed({
                            title: 'ROLES DEALT',
                            color: NEON.purple,
                            lines: ['> 📬 Check your DMs for your role card. Mafia: you know your partners.', '> 🌙 Night 1 begins now.']
                        })]
                    }).catch(() => {});
                    return startNight(channel, session, 'Roles are dealt. The city sleeps.');
                }
            } catch (error) {
                console.error('mafia lobby error', error);
                if (!i.replied && !i.deferred) {
                    await i.reply({ content: '❌ Lobby error.', ephemeral: true }).catch(() => {});
                }
            }
        });
        collector.on('end', async (_, reason) => {
            if (reason === 'time' && session.phase === 'lobby') {
                sessions.delete(channel.id);
                await message.edit({
                    embeds: [gameEmbed({ title: 'MAFIA — LOBBY EXPIRED', color: NEON.dim, lines: ['> Not enough operatives. The city stays quiet.'] })],
                    components: []
                }).catch(() => {});
            }
        });
    },

    /* Thread message routing from index.js. */
    async handleThreadMessage(message) {
        if (!message.channel?.isThread?.()) return false;
        const session = [...sessions.values()].find(s => s.thread?.id === message.channel.id);
        if (!session || session.phase !== 'night' || message.author.bot) return false;
        const player = session.players.get(message.author.id);
        if (!player?.alive) return false;

        const parsed = parseAction(message.content);
        if (!parsed) return false;

        const targetId = parsed.targetId;
        const target = session.players.get(targetId);
        if (!target) return false;

        if (parsed.action === 'kill' && player.role === 'mafia') {
            session.nightActions.mafia[message.author.id] = targetId;
            await message.react('🗡️').catch(() => {});
        } else if (parsed.action === 'shield' && player.role === 'doctor') {
            if (targetId === session.lastShielded) {
                await message.reply({ content: '🩺 You cannot shield the same person twice in a row.', ephemeral: false }).then(r => setTimeout(() => r.delete().catch(() => {}), 8_000)).catch(() => {});
                return true;
            }
            session.nightActions.doctor = targetId;
            session.lastShielded = targetId;
            await message.react('🩺').catch(() => {});
        } else if (parsed.action === 'investigate' && player.role === 'detective') {
            session.nightActions.detective = { targetId };
            await message.react('👮').catch(() => {});
        } else if (parsed.action === 'shoot' && player.role === 'vigilante') {
            if (session.vigilanteUsed) {
                await message.reply({ content: '🔫 You already fired your only bullet.', ephemeral: false }).then(r => setTimeout(() => r.delete().catch(() => {}), 8_000)).catch(() => {});
                return true;
            }
            session.vigilanteUsed = true;
            session.nightActions.vigilante = { targetId };
            await message.react('🔫').catch(() => {});
        }
        return true;
    },

    /* Vote-button routing from index.js component collector. */
    async handleComponent(interaction) {
        if (!interaction.customId.startsWith('mafia_')) return false;
        const parts = interaction.customId.split('_');
        if (parts[1] === 'vote') {
            const session = [...sessions.values()].find(s => s.id === parts[2]);
            if (!session || session.phase !== 'vote') return true;
            session.votes[interaction.user.id] = parts[3];
            await interaction.reply({ content: `⚖️ Your vote is locked in.`, ephemeral: true });
            return true;
        }
        if (parts[1] === 'skip') {
            const session = [...sessions.values()].find(s => s.id === parts[2]);
            if (!session || session.phase !== 'vote') return true;
            session.votes[interaction.user.id] = 'skip';
            await interaction.reply({ content: '☕ You vote to skip.', ephemeral: true });
            return true;
        }
        return true;
    }
};

return __engineExports;
})();

// ===== merged from commands/spy.js (spyEngine) =====
const spyEngine = (() => {
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');
const db = require('../database');
const { NEON, panel, gameEmbed } = require('../systems/games/gamenightUI');

/*
 * 🕵️ SPY HUNTERS — social deduction, 4–8 players, one channel.
 *
 * Everyone receives the same secret LOCATION (e.g. "Space Station") plus a
 * role card — except ONE player, the Spy, who gets no location. Each round a
 * different player must ASK another player a question about the scene ("what
 * would you order at the bar?"). Answers must be vague enough not to blow
 * cover but specific enough to sound innocent. Then everyone votes: catch the
 * spy and the town wins; guess the wrong person and the spy wins.
 */

const MIN_PLAYERS = 4;
const MAX_PLAYERS = 8;
const QUESTION_MS = 45_000;
const VOTE_MS = 40_000;
const sessions = new Map(); // channelId -> session

const LOCATIONS = [
    { name: '🚀 Space Station', roles: ['Pilot', 'Scientist', 'Tourist', 'Engineer', 'Security', 'AI Technician', 'Alien Stowaway', 'Mission Control'] },
    { name: '🏖️ Beach Resort', roles: ['Lifeguard', 'Tourist', 'Bartender', 'Surfer', 'Vendor', 'DJ', 'Hotel Manager', 'Pickpocket'] },
    { name: '🏰 Medieval Castle', roles: ['King', 'Guard', 'Jester', 'Blacksmith', 'Servant', 'Archer', 'Wizard', 'Assassin'] },
    { name: '🚂 Night Train', roles: ['Conductor', 'Passenger', 'Waiter', 'Mechanic', 'Detective', 'Smuggler', 'Singer', 'Stowaway'] },
    { name: '🎤 Stadium Concert', roles: ['Singer', 'Fan', 'Security', 'Sound Tech', 'Vendor', 'Photographer', 'Stagehand', 'Crasher'] },
    { name: '🏦 Bank Heist', roles: ['Robber', 'Hostage', 'Guard', 'Manager', 'Negotiator', 'Cop', 'Driver', 'Journalist'] },
    { name: '🧊 Ice Station Alpha', roles: ['Scientist', 'Mechanic', 'Radio Operator', 'Cook', 'Medic', 'Rescue Pilot', 'Cryptid', 'Tourist'] },
    { name: '🎬 Film Set', roles: ['Director', 'Actor', 'Cameraman', 'Stunt Double', 'Caterer', 'Producer', 'Extra', 'Critic'] },
    { name: '🛸 Alien Workshop', roles: ['Alien', 'Abductee', 'Scientist', 'Tourist', 'Guard', 'Translator', 'Reporter', 'Soldier'] },
    { name: '🍽️ Fancy Restaurant', roles: ['Chef', 'Waiter', 'Food Critic', 'Diner', 'Sommelier', 'Bouncer', 'Musician', 'Health Inspector'] }
];

const QUESTION_PROMPTS = [
    'What would you be doing right now?',
    'What is in your pocket?',
    'How did you get here today?',
    'What are you drinking?',
    'What is the biggest danger here?',
    'Who is in charge around here?',
    'What would you hear in the background?',
    'What time do you finish your shift?',
    'What is the worst part of your day?',
    'What would you grab if evacuating?'
];

function spyWarningEmbed() {
    return gameEmbed({
        title: 'YOUR ROLE: THE SPY',
        color: NEON.red,
        lines: [
            panel('```\n' + '🕵️ NO LOCATION. NO ALLIES.\n---------------------------\n' + 'BLUFF EVERYTHING.\n```'),
            '> You were not told the location. Blend in, answer vaguely, listen hard.',
            '> Survive the vote and you win everything.'
        ]
    });
}

function roleCardEmbed(locationName, role) {
    return gameEmbed({
        title: 'YOUR COVER',
        color: NEON.cyan,
        lines: [
            panel(`\u0060\u0060\u0060\nLOCATION: ${locationName.replace(/[^\x00-\x7F ]/g, '').trim() || 'CLASSIFIED'}\n---------------------------\nROLE: ${role}\n\u0060\u0060\u0060`),
            '> 🤫 Answer questions in character — but stay vague. The Spy is listening.',
            '> If the spy deduces the location, they can escape and win.'
        ]
    });
}

function lobbyEmbed(session) {
    const players = [...session.players.keys()];
    return gameEmbed({
        title: 'SPY HUNTERS — LOBBY',
        color: NEON.magenta,
        lines: [
            panel('```\n' + `PLAYERS: ${players.length}/${MAX_PLAYERS} (min ${MIN_PLAYERS})\n` + '```'),
            `> 👥 ${players.length ? players.map(id => `<@${id}>`).join(' · ') : '*empty lobby*'}`,
            `> 🎭 One of you is the **Spy** — no location, pure bluff.`,
            `> 🗣️ Each round, one player interrogates another. Vague answers survive; specific ones leak.`,
            `> 🗳️ Then everyone votes: catch the spy, or watch them escape.`
        ],
        footer: 'SPY HUNTERS · lie casually'
    });
}

function pickRotation(session) {
    // Fair rotation: shuffled list of player ids, re-shuffled each full cycle.
    if (!session.rotation?.length) {
        session.rotation = [...session.players.keys()].sort(() => Math.random() - 0.5);
    }
    return session.rotation.shift();
}
pickRotation.rewind = () => {}; // rotation persists across rounds

function startRound(session, channel) {
    session.phase = 'question';
    session.round++;
    const askerId = pickRotation(session);
    // Asker picks their target from the other players.
    session.askerId = askerId;
    session.targetId = null;
    session.deadline = Date.now() + QUESTION_MS + 15_000;

    const prompt = QUESTION_PROMPTS[Math.floor(Math.random() * QUESTION_PROMPTS.length)];
    session.prompt = prompt;

    threadAnnounce(session, gameEmbed({
        title: `ROUND ${session.round} — INTERROGATION`,
        color: NEON.gold,
        lines: [
            panel('```\n' + `ASKER: <@${askerId}>\n========================\n` + '```'),
            `> 🎤 <@${askerId}>, pick a suspect and ask them: **"${prompt}"**`,
            `> Type your question in the channel, e.g. \`ask @user do you hear music?\``,
            `> ⏱️ The answer is due <t:${Math.floor(session.deadline / 1000)}:R>.`,
            `> Everyone else: watch the answers. Vague = spy-ish. Specific = innocent… probably.`
        ]
    }));
    session.timer = setTimeout(() => forceVote(channel, session).catch(() => {}), QUESTION_MS + 15_000);
}

function threadAnnounce(session, embed) {
    return session.thread.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
}

function forceVote(channel, session) {
    session.phase = 'vote';
    startVote(channel, session);
}

function startVote(channel, session) {
    session.phase = 'vote';
    session.votes = {};
    const alive = [...session.players.keys()];
    const rows = [];
    const chunk = alive.slice(0, 5);
    rows.push(new ActionRowBuilder().addComponents(chunk.map((id, idx) => new ButtonBuilder()
        .setCustomId(`spy_vote_${session.id}_${id}`)
        .setLabel(`🎯 Suspect #${idx + 1}`)
        .setStyle(ButtonStyle.Danger))));
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`spy_escape_${session.id}`).setLabel('🏃 Spy escapes (spy only)').setStyle(ButtonStyle.Success)
    ));
    threadAnnounce(session, gameEmbed({
        title: 'THE VOTE',
        color: NEON.red,
        lines: [
            panel('```\n' + '🗳️ WHO IS THE SPY?\n==================\n' + '```'),
            `> Click a suspect below — matching numbers in the list. Majority (plurality) is accused.`,
            `> 🏃 The **Spy** may instead press **Spy escapes** and guess the location — right guess = instant spy win.`,
            `> ⏱️ Polls close <t:${Math.floor((Date.now() + VOTE_MS) / 1000)}:R>.`
        ]
    }));
    threadAnnounce(session, gameEmbed({
        title: 'SUSPECTS',
        color: NEON.cyan,
        lines: alive.map((id, idx) => `> **${idx + 1}.** <@${id}> — **🎯 Suspect #${idx + 1}**`)
    }));
    session.poll = session.thread.send({ components: rows }).then(m => {
        session.pollId = m.id;
        session.timer = setTimeout(() => closeVote(channel, session).catch(() => {}), VOTE_MS);
        return m;
    });
}

async function closeVote(channel, session) {
    clearTimeout(session.timer);
    const tally = {};
    for (const target of Object.values(session.votes)) {
        if (target === 'skip') continue;
        tally[target] = (tally[target] || 0) + 1;
    }
    const entries = Object.entries(tally).sort((a, b) => b[1] - a[1]);
    const accused = entries.length
        ? (entries.length > 1 && entries[0][1] === entries[1][1] ? null : entries[0][0])
        : null;

    const spyId = [...session.players.entries()].find(([, p]) => p.isSpy)?.[0];

    if (session.escapeAttempt) {
        const correct = session.escapeAttempt === session.location.name;
        await threadAnnounce(session, gameEmbed({
            title: correct ? '🏃 THE SPY ESCAPES' : '🏃 ESCAPE FAILED',
            color: correct ? NEON.red : NEON.green,
            lines: [
                panel('```\n' + `ESCAPE ROUTE: ${session.escapeAttempt.toUpperCase()}\n============================\n` + '```'),
                `> 🕵️ <@${spyId}> guessed **${session.escapeAttempt}** — ${correct ? '**correct!** The spy vanishes into the crowd and wins.' : `wrong — the location was **${session.location.name}**.`}`
            ]
        }));
        return endGame(channel, session, correct ? 'spy' : 'town');
    }

    if (accused) {
        const p = session.players.get(accused);
        const caughtSpy = p.isSpy;
        await threadAnnounce(session, gameEmbed({
            title: caughtSpy ? '🎯 SPY CAUGHT' : '❌ WRONG ACCUSATION',
            color: caughtSpy ? NEON.green : NEON.red,
            lines: [
                panel('```\n' + `ACCUSED: <@${accused}>\n========================\n` + '```'),
                caughtSpy
                    ? `> 🎉 <@${accused}> was the **Spy**! The hunters win.`
                    : `> 💀 <@${accused}> was innocent (a **${p.role}**). The spy smiles and stays hidden.`
            ]
        }));
        return endGame(channel, session, caughtSpy ? 'town' : 'spy');
    }

    await threadAnnounce(session, gameEmbed({
        title: 'DEADLOCK',
        color: NEON.dim,
        lines: ['> 🌫️ The town could not agree — the spy walks free this round.']
    }));
    // Another round of questions instead of ending the game.
    setTimeout(() => startRound(session, channel).catch(() => {}), 5_000);
}

async function endGame(channel, session, winner) {
    clearTimeout(session.timer);
    sessions.delete(channel.id);
    db.prepare('DELETE FROM gamenight_sessions WHERE id = ?').run(session.id);

    const spyId = [...session.players.entries()].find(([, p]) => p.isSpy)?.[0];
    const roster = [...session.players.entries()].map(([id, p]) =>
        `> ${p.isSpy ? '🕵️ **THE SPY**' : '🟢'} <@${id}> — ${p.isSpy ? '' : `**${p.role}**`}`);
    await threadAnnounce(session, gameEmbed({
        title: winner === 'spy' ? '🕵️ SPY VICTORY' : '🎯 HUNTERS VICTORY',
        color: winner === 'spy' ? NEON.red : NEON.green,
        lines: [
            panel('```\n' + `LOCATION WAS: ${session.location.name.toUpperCase()}\n=============================\n` + '```'),
            ...roster
        ]
    }));
}

const __engineExports = {
    data: new SlashCommandBuilder()
        .setName('spy')
        .setDescription('Spy Hunters — interrogate your friends and find the spy (4–8 players)')
        .addSubcommand(sub => sub.setName('start').setDescription('Open a Spy Hunters lobby')),
    async execute(interaction) {
        const channel = interaction.channel;
        if (sessions.has(channel.id)) {
            return interaction.reply({ content: '🕵️ A Spy Hunters game is already running here.', ephemeral: true });
        }
        await interaction.deferReply();
        const session = {
            id: `spy-${channel.id}-${Date.now()}`,
            hostId: interaction.user.id,
            players: new Map([[interaction.user.id, { role: null, isSpy: false }]]),
            phase: 'lobby', round: 0, rotation: []
        };
        sessions.set(channel.id, session);

        const message = await interaction.editReply({ embeds: [lobbyEmbed(session)], components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('spy_join').setLabel('🚪 Join').setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId('spy_leave').setLabel('👋 Leave').setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId('spy_begin').setLabel('▶️ Begin').setStyle(ButtonStyle.Primary)
            )
        ], fetchReply: true });

        const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: 10 * 60_000 });
        collector.on('collect', async i => {
            try {
                if (i.customId === 'spy_join') {
                    if (session.players.has(i.user.id)) return i.reply({ content: 'Already in.', ephemeral: true });
                    if (session.players.size >= MAX_PLAYERS) return i.reply({ content: `Lobby full (${MAX_PLAYERS}).`, ephemeral: true });
                    session.players.set(i.user.id, { role: null, isSpy: false });
                    return i.update({ embeds: [lobbyEmbed(session)] });
                }
                if (i.customId === 'spy_leave') {
                    if (i.user.id === session.hostId && session.players.size === 1) {
                        sessions.delete(channel.id);
                        return i.update({ embeds: [gameEmbed({ title: 'SPY HUNTERS — LOBBY CLOSED', color: NEON.dim, lines: ['> Host closed the lobby.'] })], components: [] });
                    }
                    session.players.delete(i.user.id);
                    return i.update({ embeds: [lobbyEmbed(session)] });
                }
                if (i.customId === 'spy_begin') {
                    if (i.user.id !== session.hostId) return i.reply({ content: 'Only the host begins.', ephemeral: true });
                    if (session.players.size < MIN_PLAYERS) {
                        return i.reply({ content: `Need at least **${MIN_PLAYERS}** players (you have ${session.players.size}).`, ephemeral: true });
                    }
                    await i.update({ components: [] });
                    collector.stop('started');

                    // Deal: one spy, roles from a random location.
                    const location = LOCATIONS[Math.floor(Math.random() * LOCATIONS)];
                    const ids = [...session.players.keys()].sort(() => Math.random() - 0.5);
                    const spyId = ids[0];
                    const roles = [...location.roles].sort(() => Math.random() - 0.5);
                    ids.forEach((id, idx) => {
                        const p = session.players.get(id);
                        p.isSpy = id === spyId;
                        p.role = p.isSpy ? null : roles[idx % roles.length];
                    });
                    session.location = location;
                    session.thread = await message.startThread({
                        name: `🕵️ Spy Hunters — ${location.name}`,
                        autoArchiveDuration: 60
                    });
                    db.prepare(`INSERT INTO gamenight_sessions (id, channel_id, messageId, host_id, kind, phase, state, ends_at)
                        VALUES (?, ?, ?, ?, 'spy', 'question', '{}', ?)`)
                        .run(session.id, channel.id, message.id, session.hostId, Date.now() + 90 * 60_000);

                    for (const [id, p] of session.players) {
                        await dmGuard.send(channel.client, id, {
                            embeds: [p.isSpy ? spyWarningEmbed() : roleCardEmbed(location.name, p.role)]
                        });
                    }
                    await threadAnnounce(session, gameEmbed({
                        title: 'COVER STORIES ISSUED',
                        color: NEON.magenta,
                        lines: ['> 📬 Role cards are in your DMs. One of you got no location…', '> 🎤 First interrogation begins.']
                    }));
                    return startRound(session, channel);
                }
            } catch (error) {
                console.error('spy lobby error', error);
                if (!i.replied && !i.deferred) {
                    await i.reply({ content: '❌ Lobby error.', ephemeral: true }).catch(() => {});
                }
            }
        });
        collector.on('end', async (_, reason) => {
            if (reason === 'time' && session.phase === 'lobby') {
                sessions.delete(channel.id);
                await message.edit({
                    embeds: [gameEmbed({ title: 'SPY HUNTERS — LOBBY EXPIRED', color: NEON.dim, lines: ['> Not enough spies… or hunters.'] })],
                    components: []
                }).catch(() => {});
            }
        });
    },

    /* Thread message routing from index.js. */
    async handleThreadMessage(message) {
        if (!message.channel?.isThread?.()) return false;
        const session = [...sessions.values()].find(s => s.thread?.id === message.channel.id);
        if (!session || message.author.bot) return false;

        // "ask @user question" from the round's asker.
        const askMatch = /^ask\s+(?:<@!?)(\d{5,})(?:>)\s+(.+)$/i.exec(message.content.trim());
        if (session.phase === 'question' && askMatch && message.author.id === session.askerId) {
            session.targetId = askMatch[1];
            session.question = askMatch[2];
            await message.channel.send({
                embeds: [gameEmbed({
                    title: 'INTERROGATION',
                    color: NEON.gold,
                    lines: [`> 🎤 <@${session.askerId}> asks <@${session.targetId}>: **${session.question}**`, `> 🗣️ You have <t:${Math.floor((Date.now() + 30_000) / 1000)}:R> to answer.`]
                })]
            }).catch(() => {});
            clearTimeout(session.timer);
            session.timer = setTimeout(() => forceVote(channel, session).catch(() => {}), 30_000);
            return true;
        }
        // Answer from the target during the interrogation window.
        if (session.phase === 'question' && session.targetId && message.author.id === session.targetId && session.question) {
            await message.react('📝').catch(() => {});
            clearTimeout(session.timer);
            session.timer = setTimeout(() => forceVote(channel, session).catch(() => {}), 8_000);
            return false; // let the answer show normally
        }
        return false;
    },

    /* Vote-button routing from index.js. */
    async handleComponent(interaction) {
        if (!interaction.customId.startsWith('spy_')) return false;
        const parts = interaction.customId.split('_');
        const session = [...sessions.values()].find(s => s.id === parts[2]);
        if (!session) return true;
        if (parts[1] === 'vote') {
            if (session.phase !== 'vote') return true;
            session.votes[interaction.user.id] = parts[3];
            await interaction.reply({ content: '🗳️ Vote locked.', ephemeral: true });
            const voters = Object.keys(session.votes).length;
            const alive = session.players.size;
            if (voters >= alive) clearTimeout(session.timer), closeVote(session.thread, session).catch(() => {});
            return true;
        }
        if (parts[1] === 'escape') {
            if (session.phase !== 'vote') return true;
            const isSpy = [...session.players.entries()].find(([id]) => id === interaction.user.id)?.[1]?.isSpy;
            if (!isSpy) {
                return interaction.reply({ content: '🏃 Only the spy can attempt an escape.', ephemeral: true });
            }
            // Modal-lite: spy replies with the location name in the thread.
            await interaction.reply({
                content: '🏃 Type the location name in the thread within 30s to attempt your escape.',
                ephemeral: true
            });
            session.escapeWindow = { userId: interaction.user.id, until: Date.now() + 30_000 };
            return true;
        }
        return true;
    },

    async handleEscapeGuess(message, session) {
        // Routed from handleThreadMessage flow when an escape window is open.
        clearTimeout(session?.timer);
        return false;
    }
};

return __engineExports;
})();

const ROUND_MS = 60_000;
const GUESS_BONUS = 300;

function pickQuote() {
    // A random quote that has never been used as a QOTD.
    const row = db.prepare(`
        SELECT q.* FROM quote_bank q
        LEFT JOIN qotd_state s ON s.quoteId = q.id
        WHERE s.messageId IS NULL
        ORDER BY RANDOM()
        LIMIT 1
    `).get();
    return row || null;
}

function tallyRender(session) {
    const counts = {};
    for (const target of Object.values(session.votes)) {
        counts[target] = (counts[target] || 0) + 1;
    }
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (!sorted.length) return '*no guesses yet*';
    return sorted.map(([id, n]) => `<@${id}> — **${n}**`).join(' · ');
}

function roundEmbed(session, revealed = false) {
    const lines = [
        panel(
            '```\n' +
            'SOMEBODY IN THIS SERVER SAID:\n' +
            '=============================\n' +
            `“${session.quote.content.slice(0, 220)}”\n` +
            '```'
        ),
        '',
        `> 🕵️ **Who said it?** Click your suspect below (match the numbers).`
    ];
    if (!revealed) {
        lines.push(`> ⏱️ Guesses close <t:${Math.floor(session.endsAt / 1000)}:R>.`);
        lines.push(`> 📊 Current: ${tallyRender(session)}`);
    } else {
        lines.push(`> 🎯 **It was <@${session.quote.authorId}>** in <#${session.quote.channelId}>.`);
        lines.push(`> 📊 Final votes: ${tallyRender(session)}`);
        const winners = Object.entries(session.votes)
            .filter(([, target]) => target === session.quote.authorId)
            .map(([voter]) => `<@${voter}>`);
        if (winners.length) {
            lines.push(`> 🏆 Detective${winners.length > 1 ? 's' : ''} of the round: ${winners.join(' · ')} (+🪙${GUESS_BONUS})`);
        } else {
            lines.push('> 🫥 Nobody guessed right. The author keeps their secrets.');
        }
    }
    return gameEmbed({
        title: revealed ? 'QUOTE OF THE DAY — REVEALED' : 'QUOTE OF THE DAY',
        color: revealed ? NEON.green : NEON.magenta,
        lines,
        footer: revealed ? 'QOTD · quotes never repeat' : 'QOTD · tag a message with the 👀-watch emoji to log it'
    });
}

function candidateButtons(session, disabled = false) {
    const rows = [];
    for (let i = 0; i < session.candidates.length; i += 5) {
        rows.push(new ActionRowBuilder().addComponents(
            session.candidates.slice(i, i + 5).map((id, idx) => new ButtonBuilder()
                .setCustomId(`qotd_${session.messageId}_${id}`)
                .setLabel(`Suspect #${i + idx + 1}`)
                .setStyle(ButtonStyle.Primary)
                .setDisabled(disabled))
        ));
    }
    return rows;
}

async function postRound(channel, session) {
    const message = await channel.send({
        embeds: [roundEmbed(session)],
        components: candidateButtons(session)
    });
    session.messageId = message.id;
    db.prepare(`INSERT INTO qotd_state (messageId, quoteId, phase, endsAt, channelId, votes, revealed)
        VALUES (?, ?, 'open', ?, ?, '{}', 0)`)
        .run(message.id, session.quote.id, session.endsAt, channel.id);

    const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: ROUND_MS });
    collector.on('collect', async i => {
        try {
            if (session.phase !== 'open') {
                return i.reply({ content: '⏳ This round is already revealed.', ephemeral: true });
            }
            const author = i.customId.split('_').pop();
            session.votes[i.user.id] = author;
            db.prepare('UPDATE qotd_state SET votes = ? WHERE messageId = ?')
                .run(JSON.stringify(session.votes), session.messageId);
            await i.reply({ content: '🗳️ Guess locked in.', ephemeral: true });
        } catch (error) {
            console.error('qotd vote error', error);
        }
    });
    collector.on('end', async () => {
        session.phase = 'revealed';
        db.prepare(`UPDATE qotd_state SET phase = 'revealed', revealed = 1, votes = ? WHERE messageId = ?`)
            .run(JSON.stringify(session.votes), session.messageId);
        try {
            await message.edit({ embeds: [roundEmbed(session, true)], components: [] });
        } catch (error) {
            console.error('qotd reveal failed', error);
        }
        // Pay the winners their bonus.
        for (const [voter, target] of Object.entries(session.votes)) {
            if (target === session.quote.authorId) {
                try {
                    const casino = require('../systems/casino/casinoManager');
                    casino.creditWallet(voter, 'qotd', GUESS_BONUS, 'payout', 'qotd correct guess');
                } catch (error) {
                    console.error('qotd payout failed', error);
                }
            }
        }
    });
    return message;
}

/*
 * Party-game delegation. Each subcommand spawns the exact flow the old
 * standalone command used — the engines are untouched, only the entry point
 * moved. The subcommand name maps 1:1 to the module.
 */
const PARTY_GAMES = ['bomb', 'math', 'mafia', 'spy'];

async function runPartyGame(interaction, game) {
    const map = {
        bomb: bombEngine,
        math: mathEngine,
        mafia: mafiaEngine,
        spy: spyEngine
    };
    const target = map[game];
    if (!target) {
        return interaction.reply({ content: `❌ Unknown party game: ${game}`, ephemeral: true });
    }
    await target.execute(interaction);
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('activities')
        .setDescription('QOTD + party games: bomb · math · mafia · spy (leave empty to start a QOTD round)')
        .addStringOption(sub => sub
            .setName('action')
            .setDescription('Leave empty to start a QOTD round in this channel')
            .addChoices(
                { name: '💬 QOTD — start a guess-the-author round', value: 'start' },
                { name: '📜 Vault — how many quotes are logged', value: 'count' },
                { name: '🔍 My record — your QOTD detective stats', value: 'stats' },
                { name: '💣 Bomb Defusal — co-op party game', value: 'bomb' },
                { name: '⚡ Math Duel — fastest answer wins', value: 'math' },
                { name: '🕵️ Mafia — social deduction (5–10 players)', value: 'mafia' },
                { name: '🎯 Spy Hunters — find the spy (4–8 players)', value: 'spy' }
            ))
        .addStringOption(sub => sub
            .setName('difficulty')
            .setDescription('Math Duel only: how evil the equation should be')
            .addChoices(
                { name: '🟢 Easy — small numbers', value: 'easy' },
                { name: '🟡 Medium', value: 'medium' },
                { name: '🔴 Hard — big numbers', value: 'hard' }
            )),

    engines: { bomb: bombEngine, math: mathEngine, mafia: mafiaEngine, spy: spyEngine },

    runPartyGame,

    // Thread routing (mafia night actions, spy interrogation) — index.js
    // calls this for every message sent inside a thread.
    async handleThreadMessage(message) {
        const handled = await mafiaEngine.handleThreadMessage?.(message);
        if (handled) return handled;
        return (await spyEngine.handleThreadMessage?.(message)) ?? false;
    },

    /*
     * mafia_…/spy_… component buttons are routed here by index.js (the
     * engines no longer own their own slash slot but keep their handlers).
     */
    async handleComponent(interaction) {
        const mod = interaction.customId.startsWith('mafia_') ? mafiaEngine : spyEngine;
        if (typeof mod.handleComponent === 'function') {
            return mod.handleComponent(interaction);
        }
        return false;
    },

    async execute(interaction) {
        const sub = interaction.options.getString('action') ?? 'start';

        if (PARTY_GAMES.includes(sub)) {
            return runPartyGame(interaction, sub);
        }

        if (sub === 'count') {
            const { total, used } = db.prepare(`
                SELECT COUNT(*) AS total,
                       (SELECT COUNT(*) FROM qotd_state) AS used
                FROM quote_bank
            `).get();
            return interaction.reply({
                embeds: [gameEmbed({
                    title: 'QUOTE VAULT',
                    lines: [`> 📜 **${total}** quotes logged · **${used}** already used as QOTD.`]
                })]
            });
        }
        if (sub === 'stats') {
            const stats = db.prepare('SELECT * FROM mini_game_stats WHERE userId = ? AND game = ?')
                .get(interaction.user.id, 'qotd');
            return interaction.reply({
                embeds: [gameEmbed({
                    userId: interaction.user.id,
                    title: 'QOTD — YOUR RECORD',
                    lines: [stats
                        ? `> Rounds played **${stats.gamesPlayed}** · correct **${stats.gamesWon}** · earned 🪙 **${Number(stats.creditsEarned).toLocaleString()}**`
                        : '> No QOTD rounds on record yet.']
                })]
            });
        }

        // start
        await interaction.deferReply();
        const quote = pickQuote();
        if (!quote) {
            return interaction.editReply({
                embeds: [gameEmbed({
                    title: 'QUOTE VAULT EMPTY',
                    color: NEON.dim,
                    lines: ['> 😢 No unused quotes. Tag messages with the watch emoji (949479338275913799) to log them, or ping that emoji on a message.']
                })]
            });
        }

        // Build the suspect list: the author plus 3–7 random recent chatterers.
        const voters = db.prepare(`
            SELECT DISTINCT authorId FROM quote_bank
            WHERE authorId != ? ORDER BY RANDOM() LIMIT 7
        `).all(quote.authorId).map(r => r.authorId);
        const suspects = [quote.authorId, ...voters.slice(0, 6)]
            .sort(() => Math.random() - 0.5);

        const session = {
            quote, candidates: suspects, votes: {}, phase: 'open',
            endsAt: Date.now() + ROUND_MS, messageId: null
        };
        await interaction.deleteReply().catch(() => {});
        await postRound(interaction.channel, session);
    }
};
