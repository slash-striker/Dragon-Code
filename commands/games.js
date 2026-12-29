const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    StringSelectMenuBuilder,
    ComponentType
} = require('discord.js');

const db = require('../database');

const tttElo = require('../systems/economy/tttElo');
const neonUI = require('../systems/ui/style.js');
const { isHighTech } = require('../systems/ui/style.js');


// ===== merged from commands/5dice.js (fiveDiceEngine) =====
const fiveDiceEngine = (() => {
const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType
} = require('discord.js');
const db = require('../database');
const casino = require('../systems/casino/casinoManager');
const { renderDiceRow, UNICODE_FACES } = require('../systems/games/diceRenderer');
const { NEON, panel, kv, neonEmbed, progressBar, ANSI } = require('../systems/ui/style.js');
const {
    getRemainingTime,
    formatRemainingTime,
    setCooldown
} = require('../systems/economy/cooldownManager');

const DICE_COUNT = 5;
const SIDES = 6;
const TOTAL_ROLLS = 3;
const COLLECTOR_TIME = 5 * 60 * 1000;
const LUCKY_ROLL_CHANCE = 0.05;
const LUCKY_MULTIPLIER = 1.5;
const DAILY_MULTIPLIER = 2;
const DAILY_BONUS = 500;
const STREAK_MULTIPLIERS = [1, 1.05, 1.1, 1.15, 1.25];
const BASE_REWARDS = {
    'Five of a Kind': 1500,
    'Four of a Kind': 800,
    'Full House': 500,
    'Three of a Kind': 300,
    'Two Pairs': 200,
    'One Pair': 100,
    'No Match': 0
};
const SCORE_MULTIPLIERS = {
    'Five of a Kind': 2,
    'Four of a Kind': 1.25,
    'Full House': 1.15,
    'Three of a Kind': 1.05,
    'Two Pairs': 1,
    'One Pair': 1,
    'No Match': 1
};
const ACHIEVEMENTS = {
    first: '🏁 First Roll',
    lucky: '🍀 Lucky Roller',
    triple: '🎯 Triple Threat',
    full: '🏠 Full House',
    quad: '💎 Quad Master',
    yahtzee: '🎲 Yahtzee!',
    streak: '🔥 Hot Streak',
    high: '💰 High Roller'
};
const DICE_FACES = ['\u2680', '\u2681', '\u2682', '\u2683', '\u2684', '\u2685'];
const games = new Map();

function today() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
}

function rollDice() {
    return Array.from({ length: DICE_COUNT }, () => Math.floor(Math.random() * SIDES) + 1);
}

function calculateScore(dice) {
    if (!Array.isArray(dice) || dice.length !== DICE_COUNT ||
        dice.some(die => !Number.isInteger(die) || die < 1 || die > SIDES)) {
        throw new Error('Invalid dice state');
    }
    const counts = new Map();
    dice.forEach(die => counts.set(die, (counts.get(die) || 0) + 1));
    const values = [...counts.values()].sort((a, b) => b - a);
    let type = 'No Match';
    if (values[0] === 5) type = 'Five of a Kind';
    else if (values[0] === 4) type = 'Four of a Kind';
    else if (values[0] === 3 && values[1] === 2) type = 'Full House';
    else if (values[0] === 3) type = 'Three of a Kind';
    else if (values.filter(value => value === 2).length === 2) type = 'Two Pairs';
    else if (values[0] === 2) type = 'One Pair';
    return { type, baseReward: BASE_REWARDS[type], scoreMultiplier: SCORE_MULTIPLIERS[type] };
}

function streakMultiplier(streak) {
    return STREAK_MULTIPLIERS[Math.min(Math.max(streak, 1), STREAK_MULTIPLIERS.length) - 1];
}

function calculateReward(result, multipliers) {
    if (result.baseReward === 0) return 0;
    return Math.floor(result.baseReward * multipliers.score * multipliers.lucky *
        multipliers.streak * multipliers.daily);
}

function getStats(userId) {
    return db.prepare('SELECT * FROM five_dice_stats WHERE userId = ?').get(userId) || {
        userId, gamesPlayed: 0, gamesWon: 0, totalCredits: 0, highestPayout: 0,
        currentStreak: 0, bestStreak: 0, fiveOfAKind: 0, fourOfAKind: 0,
        fullHouses: 0, achievements: '[]', dailyDateKey: null, dailyCompleted: 0
    };
}

function parseAchievements(stats) {
    try {
        const achievements = JSON.parse(stats.achievements || '[]');
        return Array.isArray(achievements) ? achievements : [];
    } catch {
        return [];
    }
}

// Compact unicode line for the description (scrollback + canvas fallback).
function formatDice(dice, kept) {
    return dice.map((die, index) => `**${index + 1}:** ${UNICODE_FACES[die - 1]}${kept[index] ? ' ✅' : ''}`).join('  ');
}

const DICE_IMAGE_NAME = 'five-dice.png';

async function diceArt(dice, kept) {
    const rendered = await renderDiceRow(dice, kept, { filename: DICE_IMAGE_NAME });
    if (!rendered.attachment) return { files: [] };
    return { files: [rendered.attachment] };
}

/*
 * Discord renders loose attachments ABOVE the embed inside a single message,
 * so there is no way to place an image between an embed and its buttons.
 * Instead the dice strip travels as its own message right below the game
 * message — the strip then sits directly above the keep-button row, one die
 * per button (same 40px pitch).
 */
async function syncDiceMessage(diceMessage, dice, kept) {
    if (!diceMessage) return;
    const art = await diceArt(dice, kept);
    try {
        if (art.files.length) {
            // attachments: [] clears the previous strip so images don't stack.
            await diceMessage.edit({ attachments: [], files: art.files });
        } else {
            // Canvas unavailable: fall back to a unicode-dice text line.
            await diceMessage.edit({
                content: dice.map((die, index) => `${UNICODE_FACES[die - 1]}${kept[index] ? ' ✅' : ''}`).join('  '),
                attachments: [],
                files: []
            });
        }
    } catch (error) {
        console.error('Unable to update Five Dice strip:', error);
    }
}

// Futuristic game console panel.
function gameEmbed(game, text, color = NEON.cyan) {
    return new EmbedBuilder()
        .setColor(color)
        .setTitle(`◢ ═══ 🎲 FIVE DICE ${game.daily ? '// DAILY' : ''} ═══ ◣`)
        .setDescription(text)
        .setFooter({ text: `NODE ${game.id.slice(-6).toUpperCase()} • LUCKY CHIP ${LUCKY_ROLL_CHANCE * 100}%` })
        .setTimestamp();
}

function gamePanel(game, stats) {
    const result = calculateScore(game.dice);
    const projectedStreak = stats.currentStreak + (result.baseReward > 0 ? 1 : 0);
    const lucky = game.luckyRoll ? LUCKY_MULTIPLIER : 1;
    const daily = game.daily ? DAILY_MULTIPLIER : 1;
    const potential = calculateReward(result, {
        score: result.scoreMultiplier, lucky,
        streak: streakMultiplier(projectedStreak), daily
    }) + (game.daily && result.baseReward > 0 ? DAILY_BONUS : 0);

    const lines = [
        `${ANSI.MAGENTA}◈ HAND SCAN${ANSI.RESET}`,
        kv('Hand', result.type, result.baseReward > 0 ? ANSI.GREEN : ANSI.DIM),
        kv('Potential', `🪙${potential.toLocaleString()}`),
        kv('Rolls left', `${game.rollsLeft}/${TOTAL_ROLLS}`),
        '',
        `${ANSI.MAGENTA}◈ MULTIPLIERS${ANSI.RESET}`,
        kv('Score', `${result.scoreMultiplier}x`),
        kv('Lucky', game.luckyRoll ? `${LUCKY_MULTIPLIER}x ACTIVE` : '—'),
        kv('Streak', `${streakMultiplier(projectedStreak)}x`),
        kv('Daily', game.daily ? `${DAILY_MULTIPLIER}x ACTIVE` : '—'),
        '',
        `${ANSI.MAGENTA}◈ STREAK${ANSI.RESET}`,
        progressBar(stats.currentStreak, 5),
        `${ANSI.DIM}win streak ${stats.currentStreak}${ANSI.RESET}`
    ];

    if (game.luckyRoll) {
        lines.unshift(`🍀 ${ANSI.GREEN}LUCKY ROLL ENGAGED — payouts boosted!${ANSI.RESET}`, '');
    }

    return panel(...lines);
}

function description(game, stats) {
    return `${formatDice(game.dice, game.kept)}\n${gamePanel(game, stats)}`;
}

function buttons(game) {
    const dice = new ActionRowBuilder().addComponents(
        ...game.dice.map((_, index) => new ButtonBuilder()
            .setCustomId(`5dice:keep:${game.id}:${index}`)
            // Uniform single-digit labels keep all five buttons the same
            // width so each one sits under its die in the strip image.
            .setLabel(`${index + 1}`)
            .setStyle(game.kept[index] ? ButtonStyle.Success : ButtonStyle.Secondary)
            .setDisabled(!game.active))
    );
    const actions = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`5dice:roll:${game.id}`).setLabel('⚡ ROLL').setStyle(ButtonStyle.Primary).setDisabled(!game.active || game.rollsLeft < 1),
        new ButtonBuilder().setCustomId(`5dice:finish:${game.id}`).setLabel('💾 LOCK IN').setStyle(ButtonStyle.Success).setDisabled(!game.active),
        new ButtonBuilder().setCustomId(`5dice:quit:${game.id}`).setLabel('✖ ABORT').setStyle(ButtonStyle.Danger).setDisabled(!game.active)
    );
    return [dice, actions];
}

function playAgainButton(gameId) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`5dice:again:${gameId}`).setLabel('⟳ PLAY AGAIN').setStyle(ButtonStyle.Primary)
    );
}

function updateStats(userId, game, result, reward, won, daily) {
    const previous = getStats(userId);
    const achievements = parseAchievements(previous);
    const unlock = (key, condition) => {
        if (condition && !achievements.includes(key)) achievements.push(key);
    };
    const nextStreak = won ? previous.currentStreak + 1 : 0;
    unlock('first', previous.gamesPlayed === 0);
    unlock('lucky', game.luckyRoll);
    unlock('triple', result.type === 'Three of a Kind');
    unlock('full', result.type === 'Full House');
    unlock('quad', result.type === 'Four of a Kind');
    unlock('yahtzee', result.type === 'Five of a Kind');
    unlock('streak', nextStreak >= 5);
    unlock('high', previous.totalCredits + reward >= 5000);
    db.prepare(`
        INSERT INTO five_dice_stats
            (userId, gamesPlayed, gamesWon, totalCredits, highestPayout, currentStreak, bestStreak,
             fiveOfAKind, fourOfAKind, fullHouses, achievements, dailyDateKey, dailyCompleted)
        VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(userId) DO UPDATE SET
            gamesPlayed = gamesPlayed + 1,
            gamesWon = gamesWon + excluded.gamesWon,
            totalCredits = totalCredits + excluded.totalCredits,
            highestPayout = MAX(highestPayout, excluded.highestPayout),
            currentStreak = excluded.currentStreak,
            bestStreak = MAX(bestStreak, excluded.bestStreak),
            fiveOfAKind = fiveOfAKind + excluded.fiveOfAKind,
            fourOfAKind = fourOfAKind + excluded.fourOfAKind,
            fullHouses = fullHouses + excluded.fullHouses,
            achievements = excluded.achievements,
            dailyDateKey = excluded.dailyDateKey,
            dailyCompleted = excluded.dailyCompleted
    `).run(
        userId, won ? 1 : 0, reward, reward, nextStreak, nextStreak,
        result.type === 'Five of a Kind' ? 1 : 0,
        result.type === 'Four of a Kind' ? 1 : 0,
        result.type === 'Full House' ? 1 : 0,
        JSON.stringify(achievements), daily ? today() : previous.dailyDateKey,
        daily ? 1 : previous.dailyCompleted
    );
    return { achievements, nextStreak };
}

async function finishGame(game, message, collector, quit = false) {
    if (!game.active) return;
    game.active = false;
    collector.stop('finished');
    const result = calculateScore(game.dice);
    const stats = getStats(game.userId);
    const won = !quit && result.baseReward > 0;
    const nextStreak = won ? stats.currentStreak + 1 : 0;
    const reward = won
        ? calculateReward(result, {
            score: result.scoreMultiplier,
            lucky: game.luckyRoll ? LUCKY_MULTIPLIER : 1,
            streak: streakMultiplier(nextStreak),
            daily: game.daily ? DAILY_MULTIPLIER : 1
        }) + (game.daily ? DAILY_BONUS : 0)
        : 0;
    if (reward > 0) {
        casino.creditWallet(game.userId, '5dice', reward, 'payout', 'Five Dice win');
    }
    const updated = updateStats(game.userId, game, result, reward, won, game.daily);
    setCooldown(game.userId, game.daily ? 'fivedice-daily' : 'fivedice');
    games.delete(game.id);
    const unlocked = updated.achievements
        .filter(key => !parseAchievements(stats).includes(key))
        .map(key => ACHIEVEMENTS[key])
        .filter(Boolean);
    await syncDiceMessage(game.diceMessage, game.dice, game.kept);
    await message.edit({
        embeds: [gameEmbed(game,
            `Final dice:\n${formatDice(game.dice, game.kept)}\n` +
            panel(
                `${ANSI.MAGENTA}◈ RESULT${ANSI.RESET}`,
                kv('Hand', result.type),
                kv('Base', `🪙${result.baseReward.toLocaleString()}`),
                kv('Lucky', game.luckyRoll ? `${LUCKY_MULTIPLIER}x` : '—'),
                kv('Score', `${result.scoreMultiplier}x`),
                kv('Streak', won ? `${streakMultiplier(updated.nextStreak)}x` : '—'),
                kv('Daily', game.daily && won ? `${DAILY_MULTIPLIER}x + 🪙${DAILY_BONUS.toLocaleString()}` : '—'),
                '',
                won
                    ? `${ANSI.GREEN}${ANSI.BOLD}≫ PAYOUT: 🪙${reward.toLocaleString()} <<${ANSI.RESET}`
                    : `${ANSI.RED}≫ NO PAYOUT THIS RUN${ANSI.RESET}`,
                `${ANSI.DIM}win streak ${updated.nextStreak}${ANSI.RESET}`,
                ...(unlocked.length ? ['', `${ANSI.YELLOW}🏆 ${unlocked.join(' · ')}${ANSI.RESET}`] : [])
            ),
            won ? NEON.green : NEON.red)],
        components: [playAgainButton(game.id)]
    });
    setupReplayCollector(message, game);
}

function setupReplayCollector(message, game) {
    const replayCollector = message.createMessageComponentCollector({
        componentType: ComponentType.Button, time: COLLECTOR_TIME
    });
    replayCollector.on('collect', async button => {
        if (button.customId !== `5dice:again:${game.id}`) return;
        if (button.user.id !== game.userId) {
            return button.reply({ content: 'This is not your game.' });
        }
        replayCollector.stop('replay');
        await startGame(button, game.daily);
    });
    replayCollector.on('end', async () => {
        try {
            await message.edit({ components: [] });
        } catch (error) {
            console.error('Unable to disable Five Dice replay button:', error);
        }
        if (game.diceMessage) {
            game.diceMessage.delete().catch(() => {});
        }
    });
}

async function startGame(interaction, daily) {
    const userId = interaction.user.id;
    if ([...games.values()].some(game => game.userId === userId && game.active)) {
        return interaction.reply({ content: 'You already have an active Five Dice game. Finish it before starting another.' });
    }
    const cooldownKey = daily ? 'fivedice-daily' : 'fivedice';
    const remaining = getRemainingTime(userId, cooldownKey);
    if (remaining > 0) return interaction.reply({ content: `You can play Five Dice again ${formatRemainingTime(remaining)}.` });
    const stats = getStats(userId);
    if (daily && stats.dailyDateKey === today() && stats.dailyCompleted) {
        return interaction.reply({ content: 'You have already completed today’s Five Dice challenge.' });
    }
    const game = {
        id: `${userId}-${Date.now()}`,
        userId,
        dice: rollDice(),
        kept: Array(DICE_COUNT).fill(false),
        rollsLeft: TOTAL_ROLLS - 1,
        active: true,
        luckyRoll: false,
        daily
    };
    const message = await interaction.reply({
        embeds: [gameEmbed(game, description(game, stats))],
        components: buttons(game),
        fetchReply: true
    });
    game.message = message;
    game.diceMessage = null;
    if (message.channel) {
        try {
            game.diceMessage = await message.channel.send({ files: (await diceArt(game.dice, game.kept)).files });
        } catch (error) {
            console.error('Unable to send Five Dice strip:', error);
        }
    }
    games.set(game.id, game);
    const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: COLLECTOR_TIME });
    collector.on('collect', async button => {
        if (button.user.id !== userId) return button.reply({ content: 'This is not your game.' });
        if (!game.active) return button.reply({ content: 'This game has ended.' });
        if (button.customId.startsWith('5dice:keep:')) {
            const index = Number(button.customId.split(':').pop());
            game.kept[index] = !game.kept[index];
            await button.update({
                embeds: [gameEmbed(game, description(game, getStats(userId)))],
                components: buttons(game)
            });
            await syncDiceMessage(game.diceMessage, game.dice, game.kept);
        } else if (button.customId === `5dice:roll:${game.id}`) {
            game.dice = game.dice.map((die, index) => game.kept[index] ? die : Math.floor(Math.random() * SIDES) + 1);
            game.kept.fill(false);
            game.rollsLeft -= 1;
            if (!game.luckyRoll) game.luckyRoll = Math.random() < LUCKY_ROLL_CHANCE;
            await button.update({
                embeds: [gameEmbed(game, description(game, getStats(userId)))],
                components: buttons(game)
            });
            await syncDiceMessage(game.diceMessage, game.dice, game.kept);
        } else if (button.customId === `5dice:finish:${game.id}` || button.customId === `5dice:quit:${game.id}`) {
            await button.deferUpdate();
            await finishGame(game, message, collector, button.customId.endsWith(`:quit:${game.id}`));
        }
    });
    collector.on('end', () => {
        if (game.active) finishGame(game, message, collector).catch(error => console.error('Unable to finish Five Dice:', error));
    });
}

function buildStatsEmbed(userId) {
    const stats = getStats(userId);
    const achievements = parseAchievements(stats).map(key => ACHIEVEMENTS[key]).filter(Boolean);
    return neonEmbed({
        userId,
        title: '🎲 FIVE DICE // PLAYER DOSSIER',
        lines: [
            kv('Games', `${stats.gamesPlayed}`),
            kv('Wins', `${stats.gamesWon}`),
            kv('Earned', `🪙${Number(stats.totalCredits).toLocaleString()}`),
            kv('Best payout', `🪙${Number(stats.highestPayout).toLocaleString()}`),
            kv('Streak', `${stats.currentStreak} (best ${stats.bestStreak})`),
            '',
            `${ANSI.MAGENTA}◈ HAND FREQUENCY${ANSI.RESET}`,
            kv('Five of a Kind', `${stats.fiveOfAKind}`),
            kv('Four of a Kind', `${stats.fourOfAKind}`),
            kv('Full Houses', `${stats.fullHouses}`),
            '',
            `${ANSI.MAGENTA}◈ ACHIEVEMENTS${ANSI.RESET}`,
            achievements.length ? achievements.map(a => `${ANSI.YELLOW}🏆 ${a}${ANSI.RESET}`).join('\n') : `${ANSI.DIM}none decrypted yet${ANSI.RESET}`
        ]
    });
}

const __engineExports = {
    calculateScore,
    streakMultiplier,
    calculateReward,
    data: new SlashCommandBuilder()
        .setName('5dice')
        .setDescription('Play a Yahtzee-style five-dice game')
        .addStringOption(option => option.setName('mode').setDescription('What to do').addChoices(
            { name: 'Play', value: 'play' },
            { name: 'Daily', value: 'daily' },
            { name: 'Stats', value: 'stats' }
        )),
    async execute(interaction) {
        const mode = interaction.options.getString('mode') ?? 'play';
        if (mode === 'stats') return showStats(interaction);
        return startGame(interaction, mode === 'daily');
    }
};

async function showStats(interaction) {
    return interaction.reply({ embeds: [buildStatsEmbed(interaction.user.id)] });
}

return __engineExports;
})();

// ===== merged from commands/hangman.js (hangmanEngine) =====
const hangmanEngine = (() => {
const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ComponentType
} = require('discord.js');
const casino = require('../systems/casino/casinoManager');
const neonUI = require('../systems/ui/style.js');
const {
    getRemainingTime,
    formatRemainingTime,
    setCooldown
} = require('../systems/economy/cooldownManager');

const MAX_HINTS = 2;
const GAME_TIMEOUT = 10 * 60 * 1000;
const HANGMAN_CHANNEL = '1504562791967756448'; // games channel

const CATEGORIES = {
    general: {
        name: 'General',
        words: [
            'APPLE', 'BANANA', 'CHERRY', 'DRAGON', 'ELEPHANT', 'FLOWER', 'GUITAR', 'HOUSE',
            'ISLAND', 'JUNGLE', 'LEMON', 'LUNAR', 'MOUNTAIN', 'NEBULA', 'OCEAN', 'PIZZA',
            'QUANTUM', 'RAINBOW', 'SUNSET', 'UMBRELLA', 'VOLCANO', 'WATER', 'XYLOPHONE',
            'YACHT', 'ZEBRA', 'MARKET', 'MIRROR', 'MORNING', 'PENCIL', 'PILLOW', 'ROCKET',
            'SILVER', 'THUNDER', 'VILLAGE', 'WEEKEND', 'WHISPER'
        ]
    },
    animals: {
        name: 'Animals',
        words: [
            'ALLIGATOR', 'BEAR', 'CHEETAH', 'DOLPHIN', 'ELEPHANT', 'FALCON', 'GIRAFFE',
            'HAMSTER', 'JAGUAR', 'KANGAROO', 'LION', 'MONKEY', 'OCTOPUS', 'PENGUIN',
            'RABBIT', 'SHARK', 'TIGER', 'TURTLE', 'WHALE', 'ZEBRA'
        ]
    },
    food: {
        name: 'Food',
        words: [
            'APPLE', 'BACON', 'BREAD', 'CAKE', 'CANDY', 'CHEESE', 'COOKIE', 'CORN', 'CREAM',
            'DONUT', 'EGG', 'FRIES', 'GRAPE', 'HONEY', 'LEMON', 'MANGO', 'MILK', 'ONION',
            'PEACH', 'PEAR', 'PIZZA', 'RICE', 'SOUP', 'TOAST', 'TOMATO', 'AVOCADO', 'BANANA',
            'BURGER', 'BURRITO', 'CARROT', 'CHICKEN', 'COCONUT', 'GARLIC', 'LASAGNA',
            'LETTUCE', 'MEATBALL', 'MUSHROOM', 'NOODLES', 'ORANGE',
            'PANCAKE', 'PASTA', 'POPCORN', 'PRETZEL', 'SANDWICH', 'SAUSAGE', 'SPINACH',
            'STRAWBERRY', 'TACO', 'WAFFLE', 'WATERMELON', 'ARTICHOKE', 'ASPARAGUS',
            'BLUEBERRY', 'BROCCOLI', 'CASSEROLE', 'CHOCOLATE', 'CINNAMON', 'CRANBERRY',
            'GUACAMOLE', 'JALAPENO', 'MOZZARELLA', 'PINEAPPLE', 'PISTACHIO', 'POMEGRANATE',
            'RASPBERRY', 'SPAGHETTI', 'TORTELLINI', 'ZUCCHINI', 'QUESADILLA', 'MACARONI',
            'CHEESEBURGER'
        ]
    },
    nature: {
        name: 'Nature',
        words: [
            'BEACH', 'BUSH', 'CLOUD', 'DUST', 'FIRE', 'GRASS', 'HILL', 'LAKE', 'LEAF', 'MOON',
            'OCEAN', 'PLANT', 'RAIN', 'ROCK', 'SAND', 'SKY', 'SNOW', 'STAR', 'SUN', 'TREE',
            'WAVE', 'WIND', 'WOOD', 'CANYON', 'DESERT', 'FOREST', 'GLACIER', 'ISLAND',
            'JUNGLE', 'MEADOW', 'MOUNTAIN', 'RAINBOW', 'RIVER', 'SUNSET', 'THUNDER', 'VALLEY',
            'VOLCANO', 'WATERFALL', 'WILDFLOWER', 'EARTHQUAKE', 'HURRICANE', 'LIGHTNING',
            'TORNADO', 'AVALANCHE', 'ATMOSPHERE', 'CONSTELLATION', 'ECOSYSTEM', 'HABITAT',
            'PHOTOSYNTHESIS', 'POLLINATION', 'STALACTITE', 'SUBTERRANEAN', 'WILDERNESS',
            'BIOLUMINESCENCE'
        ]
    },
    technology: {
        name: 'Technology',
        words: [
            'APP', 'BYTE', 'CHIP', 'CODE', 'DATA', 'DISK', 'EMAIL', 'FILE', 'GAMES', 'LINK',
            'LOGIN', 'MOUSE', 'PHONE', 'SCREEN', 'SERVER', 'SOFTWARE', 'TABLET', 'WEB',
            'WIFI', 'WINDOW', 'COMPUTER', 'DATABASE', 'KEYBOARD', 'MONITOR', 'NETWORK',
            'PROCESSOR', 'PROGRAM', 'ROUTER', 'SMARTPHONE', 'STORAGE', 'TERMINAL', 'WEBSITE',
            'WIRELESS', 'BLUETOOTH', 'INTERNET', 'JAVASCRIPT', 'TYPESCRIPT', 'ALGORITHM',
            'FIREWALL', 'HARDWARE', 'BLOCKCHAIN', 'CYBERSECURITY', 'CRYPTOGRAPHY',
            'ENCRYPTION', 'INFRASTRUCTURE', 'MICROPROCESSOR', 'PROGRAMMING', 'QUANTUM',
            'RECURSION', 'SUPERCOMPUTER', 'OPTIMIZATION', 'POLYMORPHISM', 'ASYNCHRONOUS'
        ]
    },
    complex: {
        name: 'Complex',
        words: [
            'QUANTUM', 'ABERRATION', 'ACCELERATION', 'ALGORITHM', 'AMBIGUOUS', 'ANOMALOUS',
            'ARCHAEOLOGY', 'ASTRONOMICAL', 'ASYMMETRICAL', 'BUREAUCRACY', 'CATASTROPHE',
            'CHRONOLOGICAL', 'CONFLAGRATION', 'CONSCIOUSNESS', 'CRYPTOGRAPHY',
            'DECONSTRUCTION', 'DELIBERATION', 'DIMENSIONAL', 'DYSFUNCTIONAL', 'ECCENTRICITY',
            'ELECTROMAGNETIC', 'ENCRYPTION', 'ENTANGLEMENT', 'EQUILIBRIUM',
            'EXTRATERRESTRIAL', 'FLUCTUATION', 'GEOMETRICAL', 'HYPOTHESIS', 'ILLUMINATION',
            'IMPOSSIBILITY', 'INCONSISTENCY', 'JUXTAPOSITION', 'LABYRINTHINE',
            'METAMORPHOSIS', 'NEUROLOGICAL', 'OMNIPOTENT', 'PARADOXICAL', 'PHENOMENON',
            'POLYMORPHISM', 'PROCRASTINATION', 'PSYCHOLOGICAL', 'QUINTESSENTIAL',
            'RECONNAISSANCE', 'RELATIVITY', 'SPECTROSCOPY', 'SUBCONSCIOUS', 'SUPERPOSITION',
            'SYNCHRONIZATION', 'TELEPORTATION', 'THEORETICAL', 'TRANSFORMATION',
            'TRANSCENDENCE', 'VULNERABILITY', 'ZEPHYR'
        ]
    }
};

const DIFFICULTIES = {
    easy: { name: 'Easy', maxWrongGuesses: 10, reward: 200, hintPenalty: 25 },
    medium: { name: 'Medium', maxWrongGuesses: 7, reward: 300, hintPenalty: 50 },
    hard: { name: 'Hard', maxWrongGuesses: 6, reward: 500, hintPenalty: 100 },
    extreme: { name: 'Extreme', maxWrongGuesses: 4, reward: 2000, hintPenalty: 150 }
};

const hangmanGames = new Map();
const activeUserGames = new Map();

// In-memory leaderboard (session scope).
const hangmanLeaderboard = new Map();

function getRandomWord(category) {
    const categoryData = CATEGORIES[category] ?? CATEGORIES.general;
    const words = categoryData.words;
    return words[Math.floor(Math.random() * words.length)];
}

function getDisplayWord(word, guessed) {
    return word.split('').map(letter => guessed.has(letter) ? letter : '＿').join(' ');
}

function isWordGuessed(word, guessed) {
    return word.split('').every(letter => guessed.has(letter));
}

function getRemainingLetters(word, guessed) {
    return [...new Set(word.split('').filter(letter => !guessed.has(letter)))];
}

function getFinalReward(game) {
    return Math.max(25, game.reward - game.hintsUsed * game.hintPenalty);
}

function getLeaderboardEntry(userId) {
    let entry = hangmanLeaderboard.get(userId);
    if (!entry) {
        entry = { userId, wins: 0, losses: 0, quits: 0, timeouts: 0, hintsUsed: 0, creditsEarned: 0 };
        hangmanLeaderboard.set(userId, entry);
    }
    return entry;
}

function recordResult(game, result) {
    const entry = getLeaderboardEntry(game.userId);
    entry.hintsUsed += game.hintsUsed;
    if (result === 'win') {
        entry.wins++;
        entry.creditsEarned += getFinalReward(game);
    } else if (result === 'lose') {
        entry.losses++;
    } else if (result === 'quit') {
        entry.quits++;
    } else if (result === 'timeout') {
        entry.timeouts++;
    }
}

function getHangmanVisual(wrongGuesses) {
    const stages = [
        `
  +---+
      |
      |
      |
      |
      |
=========
`,
        `
  +---+
  |   |
      |
      |
      |
      |
=========
`,
        `
  +---+
  |   |
  O   |
      |
      |
      |
=========
`,
        `
  +---+
  |   |
  O   |
  |   |
      |
      |
=========
`,
        `
  +---+
  |   |
  O   |
 /|   |
      |
      |
=========
`,
        `
  +---+
  |   |
  O   |
 /|\\  |
      |
      |
=========
`,
        `
  +---+
  |   |
  O   |
 /|\\  |
 /    |
      |
=========
`,
        `
  +---+
  |   |
  O   |
 /|\\  |
 / \\  |
      |
=========
`
    ];
    return `\`\`\`${stages[Math.min(wrongGuesses, stages.length - 1)]}\`\`\``;
}

function createComponents(gameId, game, disabled = false) {
    const firstHalf = 'ABCDEFGHIJKLM'.split('');
    const secondHalf = 'NOPQRSTUVWXYZ'.split('');

    const createLetterMenu = (letters, id) => new StringSelectMenuBuilder()
        .setCustomId(`hm:${gameId}:letter:${id}`)
        .setPlaceholder('Choose a letter')
        .setDisabled(disabled)
        .addOptions(letters.map(letter => new StringSelectMenuOptionBuilder()
            .setLabel(letter)
            .setValue(letter)
            .setDescription(game.guessed.has(letter) ? 'Already guessed' : `Guess the letter ${letter}`)));

    const letterRow1 = new ActionRowBuilder().addComponents(createLetterMenu(firstHalf, '1'));
    const letterRow2 = new ActionRowBuilder().addComponents(createLetterMenu(secondHalf, '2'));

    const buttonRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`hm:${gameId}:HINT`)
            .setLabel(`💡 Hint (${Math.max(0, game.maxHints - game.hintsUsed)})`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled || game.hintsUsed >= game.maxHints),
        new ButtonBuilder().setCustomId(`hm:${gameId}:GUESS`).setLabel('📝 Guess Word').setStyle(ButtonStyle.Primary).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`hm:${gameId}:LEADERBOARD`).setLabel('🏆 Leaderboard').setStyle(ButtonStyle.Success).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`hm:${gameId}:QUIT`).setLabel('🚪 Quit').setStyle(ButtonStyle.Danger).setDisabled(disabled)
    );

    return [letterRow1, letterRow2, buttonRow];
}

function createGameEmbed(gameId, game, gameOver = false, result) {
    let title = '🎯 Hangman';
    let description = '';

    if (!gameOver) {
        const remaining = game.maxWrongGuesses - game.wrongGuesses;
        description =
            `Guess the word!\n\n` +
            `${getHangmanVisual(game.wrongGuesses)}\n` +
            `**Word:** ${getDisplayWord(game.word, game.guessed)}\n\n` +
            `📚 **Category:** ${game.category}\n` +
            `⚔️ **Difficulty:** ${game.difficulty}\n` +
            `❤️ **Wrong guesses:** ${game.wrongGuesses}/${game.maxWrongGuesses}\n` +
            `🎯 **Remaining:** ${remaining}\n` +
            `💡 **Hints:** ${game.hintsUsed}/${game.maxHints}\n` +
            `💰 **Reward:** ${getFinalReward(game)} credits`;
    } else {
        title = '🎯 Hangman — Game Over';
        if (result === 'win') {
            description =
                `🎉 **You won!**\n\n` +
                `The word was **${game.word}**.\n\n` +
                `📚 **Category:** ${game.category}\n` +
                `⚔️ **Difficulty:** ${game.difficulty}\n` +
                `💡 **Hints used:** ${game.hintsUsed}\n` +
                `💰 You earned **${getFinalReward(game)} credits**!\n\n` +
                getHangmanVisual(game.wrongGuesses);
        } else if (result === 'lose') {
            description =
                `😢 **You lost!**\n\n` +
                `The word was **${game.word}**.\n\n` +
                `📚 **Category:** ${game.category}\n` +
                `⚔️ **Difficulty:** ${game.difficulty}\n\n` +
                getHangmanVisual(game.wrongGuesses);
        } else if (result === 'quit') {
            description =
                `🚪 **You quit the game.**\n\n` +
                `The word was **${game.word}**.\n\n` +
                `📚 **Category:** ${game.category}\n` +
                `⚔️ **Difficulty:** ${game.difficulty}`;
        } else {
            description =
                `⏰ **Game timed out.**\n\n` +
                `The word was **${game.word}**.\n\n` +
                `📚 **Category:** ${game.category}\n` +
                `⚔️ **Difficulty:** ${game.difficulty}`;
        }
    }

    /*
     * Two looks, same board: high-tech players get a terminal panel, normal
     * players the plain embed. The ASCII gallows fence is dropped for the
     * panel because a ``` block inside ```ansi would close it early.
     */
    const plainLines = description.split('\n');
    const techLines = plainLines.map(line => {
        if (line.trim().startsWith('```')) return neonUI.toAnsi(line.replace(/```/g, ''));
        return neonUI.toAnsi(line);
    });

    return neonUI.neonEmbed({
        userId: game.userId,
        title: 'HANGMAN',
        normalTitle: title,
        lines: techLines,
        normalLines: plainLines,
        color: gameOver ? (result === 'win' ? neonUI.NEON.green : neonUI.NEON.red) : neonUI.NEON.cyan,
        footer: `Game ID: ${gameId}`
    });
}

function createLeaderboardEmbed(userId) {
    const entries = [...hangmanLeaderboard.values()]
        .sort((a, b) => b.creditsEarned - a.creditsEarned)
        .slice(0, 10);

    if (entries.length === 0) {
        return neonUI.neonEmbed({
            userId,
            title: 'HANGMAN LEADERBOARD',
            normalTitle: '🏆 Hangman Leaderboard',
            lines: ['No Hangman games have been completed yet.'],
            color: neonUI.NEON.cyan
        });
    }

    const plainLines = [];
    entries.forEach((entry, index) => {
        const totalGames = entry.wins + entry.losses + entry.quits + entry.timeouts;
        const winRate = totalGames > 0 ? ((entry.wins / totalGames) * 100).toFixed(1) : '0.0';
        plainLines.push(`**${index + 1}.** <@${entry.userId}>`);
        plainLines.push(`🏆 ${entry.wins} wins • ❌ ${entry.losses} losses • 📊 ${winRate}% win rate`);
        plainLines.push(`💰 ${entry.creditsEarned} credits`);
        plainLines.push('');
    });

    return neonUI.neonEmbed({
        userId,
        title: 'HANGMAN LEADERBOARD',
        normalTitle: '🏆 Hangman Leaderboard',
        lines: plainLines.map(neonUI.toAnsi),
        normalLines: plainLines,
        color: neonUI.NEON.gold
    });
}

function createWordGuessModal(gameId) {
    const input = new TextInputBuilder()
        .setCustomId('word')
        .setLabel('What is the word?')
        .setPlaceholder('Enter your full word guess')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMinLength(1)
        .setMaxLength(30);

    return new ModalBuilder()
        .setCustomId(`hm:${gameId}:WORD_MODAL`)
        .setTitle('📝 Guess the Word')
        .addComponents(new ActionRowBuilder().addComponents(input));
}

async function endGame(gameId, result, collector, message) {
    const game = hangmanGames.get(gameId);
    if (!game || !game.gameActive) return;
    game.gameActive = false;
    if (activeUserGames.get(game.userId) === gameId) activeUserGames.delete(game.userId);
    collector.stop(result);
    recordResult(game, result);
    if (result === 'win') {
        try {
            casino.creditWallet(game.userId, 'hangman', getFinalReward(game), 'payout', 'Hangman win');
        } catch (error) {
            console.error('Error rewarding Hangman winner:', error);
        }
    }
    const embed = createGameEmbed(gameId, game, true, result);
    try {
        await message.edit({ embeds: [embed], components: createComponents(gameId, game, true) });
    } catch (error) {
        console.error('Error updating Hangman end display:', error);
    } finally {
        hangmanGames.delete(gameId);
    }
}

async function startGame(interaction) {
    const userId = interaction.user.id;

    const existingGameId = activeUserGames.get(userId);
    if (existingGameId) {
        const existingGame = hangmanGames.get(existingGameId);
        if (existingGame && existingGame.gameActive) {
            return interaction.editReply({
                embeds: [new EmbedBuilder().setColor(0xff5577).setTitle('Game Already Active')
                    .setDescription(`You already have an active Hangman game.\n\n🎯 **Game ID:** \`${existingGameId}\`\n📚 **Category:** ${existingGame.category}\n⚔️ **Difficulty:** ${existingGame.difficulty}`)]
            });
        }
        activeUserGames.delete(userId);
    }

    const remaining = getRemainingTime(userId, 'hangman');
    if (remaining > 0) {
        return interaction.editReply({ content: `You can play Hangman again ${formatRemainingTime(remaining)}.` });
    }

    const category = interaction.options.getString('category') ?? 'general';
    const difficulty = interaction.options.getString('difficulty') ?? 'medium';
    const difficultyData = DIFFICULTIES[difficulty];
    const categoryData = CATEGORIES[category];

    if (!difficultyData || !categoryData) {
        return interaction.editReply({ content: '❌ The selected category or difficulty is invalid.' });
    }

    const gameId = `${userId}-${Date.now()}`;
    const game = {
        userId,
        channelId: interaction.channelId,
        messageId: '',
        word: getRandomWord(category),
        category: categoryData.name,
        difficulty: difficultyData.name,
        guessed: new Set(),
        wrongGuesses: 0,
        maxWrongGuesses: difficultyData.maxWrongGuesses,
        hintsUsed: 0,
        maxHints: MAX_HINTS,
        reward: difficultyData.reward,
        hintPenalty: difficultyData.hintPenalty,
        gameActive: true,
        processing: false
    };

    const message = await interaction.editReply({
        embeds: [createGameEmbed(gameId, game)],
        components: createComponents(gameId, game)
    });
    game.messageId = message.id;
    hangmanGames.set(gameId, game);
    activeUserGames.set(userId, gameId);
    setCooldown(userId, 'hangman');

    const collector = message.createMessageComponentCollector({ time: GAME_TIMEOUT });

    collector.on('collect', async componentInteraction => {
        const currentGame = hangmanGames.get(gameId);
        if (!currentGame || !currentGame.gameActive) {
            if (!componentInteraction.replied && !componentInteraction.deferred) {
                await componentInteraction.reply({ content: '❌ This game has ended.' });
            }
            return;
        }
        if (currentGame.processing) {
            await componentInteraction.reply({ content: '⏳ Processing your previous action...' });
            return;
        }
        currentGame.processing = true;

        try {
            if (componentInteraction.isButton() && componentInteraction.customId === `hm:${gameId}:QUIT`) {
                await componentInteraction.deferUpdate();
                await endGame(gameId, 'quit', collector, message);
                return;
            }

            if (componentInteraction.isButton() && componentInteraction.customId === `hm:${gameId}:LEADERBOARD`) {
                await componentInteraction.reply({ embeds: [createLeaderboardEmbed(currentGame.userId)] });
                return;
            }

            if (componentInteraction.isButton() && componentInteraction.customId === `hm:${gameId}:HINT`) {
                await componentInteraction.deferUpdate();
                if (currentGame.hintsUsed >= currentGame.maxHints) {
                    await componentInteraction.followUp({ content: '💡 You have already used all of your hints.' });
                    return;
                }
                const remainingLetters = getRemainingLetters(currentGame.word, currentGame.guessed);
                if (remainingLetters.length === 0) return;
                const hintedLetter = remainingLetters[Math.floor(Math.random() * remainingLetters.length)];
                currentGame.guessed.add(hintedLetter);
                currentGame.hintsUsed++;
                await message.edit({
                    embeds: [createGameEmbed(gameId, currentGame)],
                    components: createComponents(gameId, currentGame)
                });
                await componentInteraction.followUp({
                    content: `💡 **Hint:** The letter **${hintedLetter}** has been revealed!\n💰 Each hint reduces your reward by **${currentGame.hintPenalty} credits**.` });
                if (isWordGuessed(currentGame.word, currentGame.guessed)) {
                    await endGame(gameId, 'win', collector, message);
                }
                return;
            }

            if (componentInteraction.isButton() && componentInteraction.customId === `hm:${gameId}:GUESS`) {
                await componentInteraction.showModal(createWordGuessModal(gameId));
                let modal;
                try {
                    modal = await componentInteraction.awaitModalSubmit({
                        time: 60000,
                        filter: modalInteraction => modalInteraction.user.id === userId &&
                            modalInteraction.customId === `hm:${gameId}:WORD_MODAL`
                    });
                } catch {
                    return; // Modal timed out.
                }

                const latestGame = hangmanGames.get(gameId);
                if (!latestGame || !latestGame.gameActive) {
                    if (!modal.replied && !modal.deferred) {
                        await modal.reply({ content: '❌ This game has ended.' });
                    }
                    return;
                }

                const guess = modal.fields.getTextInputValue('word').trim().toUpperCase();
                if (!guess) {
                    await modal.reply({ content: '❌ Please enter a word.' });
                    return;
                }

                if (guess === latestGame.word) {
                    await modal.deferUpdate();
                    for (const letter of latestGame.word) latestGame.guessed.add(letter);
                    await endGame(gameId, 'win', collector, message);
                    return;
                }

                // Incorrect full-word guesses count as TWO wrong guesses.
                latestGame.wrongGuesses += 2;
                if (latestGame.wrongGuesses >= latestGame.maxWrongGuesses) {
                    await modal.deferUpdate();
                    await endGame(gameId, 'lose', collector, message);
                    return;
                }

                await modal.deferUpdate();
                await message.edit({
                    embeds: [createGameEmbed(gameId, latestGame)],
                    components: createComponents(gameId, latestGame)
                });
                await modal.followUp({ content: '❌ Incorrect word guess! You lost **2 wrong guesses**.' });
                return;
            }

            if (!componentInteraction.isStringSelectMenu()) {
                await componentInteraction.reply({ content: '❌ Invalid game interaction.' });
                return;
            }
            if (componentInteraction.customId !== `hm:${gameId}:letter:1` &&
                componentInteraction.customId !== `hm:${gameId}:letter:2`) {
                await componentInteraction.reply({ content: '❌ Invalid Hangman interaction.' });
                return;
            }

            const letter = componentInteraction.values[0]?.toUpperCase();
            if (!letter) {
                await componentInteraction.reply({ content: '❌ Invalid letter.' });
                return;
            }
            if (currentGame.guessed.has(letter)) {
                await componentInteraction.reply({ content: '⚠️ You already guessed that letter!' });
                return;
            }

            currentGame.guessed.add(letter);
            if (!currentGame.word.includes(letter)) currentGame.wrongGuesses++;

            if (isWordGuessed(currentGame.word, currentGame.guessed)) {
                await componentInteraction.deferUpdate();
                await endGame(gameId, 'win', collector, message);
                return;
            }
            if (currentGame.wrongGuesses >= currentGame.maxWrongGuesses) {
                await componentInteraction.deferUpdate();
                await endGame(gameId, 'lose', collector, message);
                return;
            }

            await componentInteraction.update({
                embeds: [createGameEmbed(gameId, currentGame)],
                components: createComponents(gameId, currentGame)
            });
        } catch (error) {
            console.error('Error processing Hangman interaction:', error);
            if (!componentInteraction.replied && !componentInteraction.deferred) {
                await componentInteraction.reply({ content: '❌ Something went wrong processing your action.' });
            }
        } finally {
            const game = hangmanGames.get(gameId);
            if (game) game.processing = false;
        }
    });

    collector.on('end', async () => {
        const currentGame = hangmanGames.get(gameId);
        if (currentGame && currentGame.gameActive) {
            await endGame(gameId, 'timeout', collector, message);
        }
    });
}

async function showStats(interaction) {
    const entry = getLeaderboardEntry(interaction.user.id);
    const totalGames = entry.wins + entry.losses + entry.quits + entry.timeouts;
    const winRate = totalGames > 0 ? ((entry.wins / totalGames) * 100).toFixed(1) : '0.0';
    return interaction.reply({
        embeds: [new EmbedBuilder().setColor(0x00d4ff).setTitle('🎯 Hangman Statistics')
            .setDescription(`Wins: **${entry.wins}**\nLosses: **${entry.losses}**\nQuits: **${entry.quits}**\nTimeouts: **${entry.timeouts}**\nWin rate: **${winRate}%**\nHints used: **${entry.hintsUsed}**\nCredits earned: **🪙${entry.creditsEarned.toLocaleString()}**`)] });
}

const __engineExports = {
    getRandomWord,
    getDisplayWord,
    isWordGuessed,
    getRemainingLetters,
    getFinalReward,
    data: new SlashCommandBuilder()
        .setName('hangman')
        .setDescription('Play a game of Hangman')
        .addStringOption(option => option.setName('mode').setDescription('What to do')
            .addChoices({ name: 'Play', value: 'play' }, { name: 'Stats', value: 'stats' }))
        .addStringOption(option => option.setName('category').setDescription('Choose a word category')
            .setRequired(false)
            .addChoices(
                { name: '📚 General', value: 'general' },
                { name: '🐾 Animals', value: 'animals' },
                { name: '🍕 Food', value: 'food' },
                { name: '🌿 Nature', value: 'nature' },
                { name: '💻 Technology', value: 'technology' },
                { name: '🧠 Complex', value: 'complex' }
            ))
        .addStringOption(option => option.setName('difficulty').setDescription('Choose the difficulty')
            .setRequired(false)
            .addChoices(
                { name: '🟢 Easy — 200 credits', value: 'easy' },
                { name: '🟡 Medium — 300 credits', value: 'medium' },
                { name: '🔴 Hard — 500 credits', value: 'hard' },
                { name: '💀 Extreme — 2000 credits', value: 'extreme' }
            )),
    async execute(interaction) {
        try {
            if (interaction.options.getString('mode') === 'stats') return showStats(interaction);
            await interaction.deferReply();
            await startGame(interaction);
        } catch (error) {
            console.error('Error in hangman command:', error);
            const embed = new EmbedBuilder().setColor(0xff5577).setTitle('Error')
                .setDescription('An error occurred while starting the game.');
            if (interaction.deferred || interaction.replied) {
                await interaction.editReply({ embeds: [embed], components: [] }).catch(() => {});
            } else {
                await interaction.reply({ embeds: [embed] });
            }
        }
    }
};




return __engineExports;
})();

// ===== merged from commands/highlow.js (highlowEngine) =====
const highlowEngine = (() => {
const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType
} = require('discord.js');
const db = require('../database');
const casino = require('../systems/casino/casinoManager');
const { getUser } = require('../systems/economy/userManager');
const { NEON, panel, kv, neonEmbed, progressBar, ANSI } = require('../systems/ui/style.js');
const {
    getRemainingTime,
    formatRemainingTime,
    setCooldown
} = require('../systems/economy/cooldownManager');

const MAX_ROUNDS = 5;
const TIMEOUT_MS = 5 * 60 * 1000;

// Transparent multiplier probabilities, intentionally explicit and totaling 100%.
const MULTIPLIER_PROBABILITIES = { normal: 75, twoX: 15, mystery: 8, lucky: 2 };

// Shown to the player when the mystery multiplier resolves.
const MYSTERY_MULTIPLIERS = [
    { multiplier: 2, probability: 40 },
    { multiplier: 2.5, probability: 30 },
    { multiplier: 3, probability: 20 },
    { multiplier: 5, probability: 10 }
];

const ACHIEVEMENTS = {
    FIRST_WIN: 'First Win',
    TEN_WINS: '10 Wins',
    FIFTY_ROUNDS: '50 Rounds',
    LUCKY_PLAYER: 'Lucky Player',
    MYSTERY_HUNTER: 'Mystery Hunter',
    TWO_X_CLUB: '2X Club',
    HOT_STREAK: 'Hot Streak',
    BIG_WINNER: 'Big Winner',
    PVP_CHAMPION: 'PvP Champion',
    LEVEL_FIVE: 'Level 5'
};

const games = new Map();
const pvpQueue = new Map();
const locks = new Set();

function withLock(gameId, interaction, action) {
    if (locks.has(gameId)) {
        return interaction.reply({ content: 'Please wait for the previous action to finish.' });
    }
    locks.add(gameId);
    return action().finally(() => locks.delete(gameId));
}

function generateNumber() {
    return Math.floor(Math.random() * 100) + 1;
}

// The next number is an independent uniform draw from 1-100, so the win
// probabilities shown on the buttons are exact: P(higher) = (100-n)/100,
// P(lower) = (n-1)/100, P(same) = 1/100.
function guessChances(current) {
    return { higher: 100 - current, lower: current - 1, same: 1 };
}

function getStats(userId) {
    return db.prepare('SELECT * FROM high_low_stats WHERE userId = ?').get(userId) || {
        userId, roundsPlayed: 0, roundsWon: 0, gamesPlayed: 0, gamesWon: 0, totalWinnings: 0,
        highestPayout: 0, currentStreak: 0, bestStreak: 0, luckyRounds: 0, mysteryMultipliers: 0,
        twoXMultipliers: 0, pvpGames: 0, pvpWins: 0, progressionXP: 0, level: 1, achievements: '[]'
    };
}

function parseAchievements(stats) {
    try {
        const parsed = JSON.parse(stats.achievements || '[]');
        return Array.isArray(parsed) ? new Set(parsed) : new Set();
    } catch {
        return new Set();
    }
}

function saveStats(userId) {
    const stats = getStats(userId);
    db.prepare(`
        INSERT INTO high_low_stats
            (userId, roundsPlayed, roundsWon, gamesPlayed, gamesWon, totalWinnings, highestPayout,
             currentStreak, bestStreak, luckyRounds, mysteryMultipliers, twoXMultipliers, pvpGames,
             pvpWins, progressionXP, level, achievements)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(userId) DO UPDATE SET
            roundsPlayed = excluded.roundsPlayed,
            roundsWon = excluded.roundsWon,
            gamesPlayed = excluded.gamesPlayed,
            gamesWon = excluded.gamesWon,
            totalWinnings = excluded.totalWinnings,
            highestPayout = excluded.highestPayout,
            currentStreak = excluded.currentStreak,
            bestStreak = excluded.bestStreak,
            luckyRounds = excluded.luckyRounds,
            mysteryMultipliers = excluded.mysteryMultipliers,
            twoXMultipliers = excluded.twoXMultipliers,
            pvpGames = excluded.pvpGames,
            pvpWins = excluded.pvpWins,
            progressionXP = excluded.progressionXP,
            level = excluded.level,
            achievements = excluded.achievements
    `).run(
        userId, stats.roundsPlayed, stats.roundsWon, stats.gamesPlayed, stats.gamesWon,
        stats.totalWinnings, stats.highestPayout, stats.currentStreak, stats.bestStreak,
        stats.luckyRounds, stats.mysteryMultipliers, stats.twoXMultipliers, stats.pvpGames,
        stats.pvpWins, stats.progressionXP, stats.level, JSON.stringify([...parseAchievements(stats)])
    );
}

function xpRequiredForLevel(level) {
    return 100 + (level - 1) * 100;
}

function addXP(userId, amount) {
    const stats = getStats(userId);
    stats.progressionXP += amount;
    while (stats.progressionXP >= xpRequiredForLevel(stats.level + 1)) {
        stats.level++;
    }
    updateAchievements(userId);
}

function getPresetDescription(preset) {
    if (preset === 'safe') return 'Safer mode: Same pays less, but the overall round variance is reduced.';
    if (preset === 'aggressive') return 'Aggressive mode: higher Same payout and more volatile results.';
    return 'Classic High/Low balance.';
}

function getSameMultiplier(preset) {
    if (preset === 'safe') return 3;
    if (preset === 'aggressive') return 7;
    return 5;
}

function rollMysteryMultiplier() {
    const roll = Math.random() * 100;
    let cumulative = 0;
    for (const entry of MYSTERY_MULTIPLIERS) {
        cumulative += entry.probability;
        if (roll < cumulative) return entry.multiplier;
    }
    return 2;
}

function rollMultiplier() {
    const roll = Math.random() * 100;
    if (roll < MULTIPLIER_PROBABILITIES.lucky) return { type: 'lucky', multiplier: 3 };
    if (roll < MULTIPLIER_PROBABILITIES.lucky + MULTIPLIER_PROBABILITIES.mystery) {
        return { type: 'mystery', multiplier: rollMysteryMultiplier() };
    }
    if (roll < MULTIPLIER_PROBABILITIES.lucky + MULTIPLIER_PROBABILITIES.mystery + MULTIPLIER_PROBABILITIES.twoX) {
        return { type: 'two_x', multiplier: 2 };
    }
    return { type: 'normal', multiplier: 1 };
}

function getMultiplierLabel(type, multiplier) {
    if (type === 'two_x') return '⚡ **2× Multiplier**';
    if (type === 'mystery') return `❓ **Mystery Multiplier: ${multiplier}×**`;
    if (type === 'lucky') return `🍀 **LUCKY ROUND: ${multiplier}×**`;
    return `Multiplier: **${multiplier}×**`;
}

function updateAchievements(userId) {
    const stats = getStats(userId);
    const achievements = parseAchievements(stats);
    const unlock = (key, condition) => {
        if (condition) achievements.add(key);
    };
    unlock(ACHIEVEMENTS.FIRST_WIN, stats.gamesWon >= 1);
    unlock(ACHIEVEMENTS.TEN_WINS, stats.gamesWon >= 10);
    unlock(ACHIEVEMENTS.FIFTY_ROUNDS, stats.roundsPlayed >= 50);
    unlock(ACHIEVEMENTS.LUCKY_PLAYER, stats.luckyRounds >= 1);
    unlock(ACHIEVEMENTS.MYSTERY_HUNTER, stats.mysteryMultipliers >= 5);
    unlock(ACHIEVEMENTS.TWO_X_CLUB, stats.twoXMultipliers >= 5);
    unlock(ACHIEVEMENTS.HOT_STREAK, stats.bestStreak >= 5);
    unlock(ACHIEVEMENTS.BIG_WINNER, stats.highestPayout >= 5000);
    unlock(ACHIEVEMENTS.PVP_CHAMPION, stats.pvpWins >= 10);
    unlock(ACHIEVEMENTS.LEVEL_FIVE, stats.level >= 5);
    stats.achievements = JSON.stringify([...achievements]);
}

function recordRound(userId, won) {
    const stats = getStats(userId);
    stats.roundsPlayed++;
    if (won) {
        stats.roundsWon++;
        stats.currentStreak++;
        if (stats.currentStreak > stats.bestStreak) stats.bestStreak = stats.currentStreak;
        addXP(userId, 25);
    } else {
        stats.currentStreak = 0;
        addXP(userId, 5);
    }
    updateAchievements(userId);
}

function recordMultiplier(userId, type) {
    const stats = getStats(userId);
    if (type === 'lucky') stats.luckyRounds++;
    if (type === 'mystery') stats.mysteryMultipliers++;
    if (type === 'two_x') stats.twoXMultipliers++;
    updateAchievements(userId);
}

function trackWinnings(userId, amount) {
    if (amount <= 0) return;
    const stats = getStats(userId);
    stats.totalWinnings += amount;
    if (amount > stats.highestPayout) stats.highestPayout = amount;
    updateAchievements(userId);
}

function createStatsEmbed(userId) {
    const stats = getStats(userId);
    const achievements = parseAchievements(stats);
    const achievementLines = achievements.size > 0
        ? [...achievements].map(achievement => `${ANSI.YELLOW}🏆 ${achievement}${ANSI.RESET}`).join('\n')
        : `${ANSI.DIM}no achievements unlocked yet${ANSI.RESET}`;
    const nextLevelXP = xpRequiredForLevel(stats.level + 1);
    const winRate = stats.roundsPlayed > 0
        ? ((stats.roundsWon / stats.roundsPlayed) * 100).toFixed(1)
        : '0.0';

    return neonEmbed({
        userId,
        title: '📊 HIGH/LOW // OPERATIVE DOSSIER',
        color: NEON.cyan,
        lines: [
            `${ANSI.MAGENTA}◈ PROGRESSION${ANSI.RESET}`,
            kv('Level', `${stats.level}`),
            `${ANSI.DIM}XP${ANSI.RESET} ${progressBar(stats.progressionXP, nextLevelXP)} ${ANSI.DIM}${stats.progressionXP}/${nextLevelXP}${ANSI.RESET}`,
            '',
            `${ANSI.MAGENTA}◈ PERFORMANCE${ANSI.RESET}`,
            kv('Games', `${stats.gamesPlayed} (${stats.gamesWon} won)`),
            kv('Rounds', `${stats.roundsPlayed} (${stats.roundsWon} won)`),
            kv('Win rate', `${winRate}%`),
            kv('Streak', `${stats.currentStreak} (best ${stats.bestStreak})`),
            kv('Winnings', `🪙${Number(stats.totalWinnings).toLocaleString()}`),
            kv('Best payout', `🪙${Number(stats.highestPayout).toLocaleString()}`),
            '',
            `${ANSI.MAGENTA}◈ MULTIPLIER EVENTS${ANSI.RESET}`,
            kv('2×', `${stats.twoXMultipliers}`),
            kv('Mystery', `${stats.mysteryMultipliers}`),
            kv('Lucky', `${stats.luckyRounds}`),
            '',
            `${ANSI.MAGENTA}◈ PVP RECORD${ANSI.RESET}`,
            kv('Games', `${stats.pvpGames}`),
            kv('Wins', `${stats.pvpWins}`),
            '',
            `${ANSI.MAGENTA}◈ ACHIEVEMENTS${ANSI.RESET}`,
            achievementLines
        ]
    });
}

function createRulesEmbed() {
    return neonEmbed({
        title: '📋 HIGH/LOW // RULES & ODDS',
        color: NEON.gold,
        lines: [
            `${ANSI.MAGENTA}◈ FORMAT${ANSI.RESET}`,
            kv('Rounds', '5 per game'),
            '',
            `${ANSI.MAGENTA}◈ BASE PAYOUTS${ANSI.RESET}`,
            kv('Higher', '1.5×'),
            kv('Lower', '1.5×'),
            kv('Same', '5× (Classic)'),
            '',
            `${ANSI.MAGENTA}◈ MULTIPLIER EVENTS — EXACT ODDS${ANSI.RESET}`,
            kv('Normal', `${MULTIPLIER_PROBABILITIES.normal}%`),
            kv('2× Multiplier', `${MULTIPLIER_PROBABILITIES.twoX}%`),
            kv('Mystery', `${MULTIPLIER_PROBABILITIES.mystery}%`),
            kv('Lucky 3×', `${MULTIPLIER_PROBABILITIES.lucky}%`),
            '',
            `${ANSI.MAGENTA}◈ MYSTERY ROLLS${ANSI.RESET}`,
            ...MYSTERY_MULTIPLIERS.map(entry => kv(`${entry.multiplier}×`, `${entry.probability}% of mysteries`)),
            '',
            kv('Timeout', '67% of bet refunded'),
            kv('Quit', 'stake forfeited'),
            kv('PvP', 'winner takes pool +10% bonus')
        ]
    });
}

function createGameButtons(game, disabled = false) {
    const chances = guessChances(game.firstNumber);
    const guessingRow = new ActionRowBuilder().addComponents(
        // Live odds printed on every button — they track the current number.
        new ButtonBuilder().setCustomId(`hl_higher_${game.gameId}`).setLabel(`▲ HIGHER ${chances.higher}%`).setStyle(ButtonStyle.Primary).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`hl_lower_${game.gameId}`).setLabel(`▼ LOWER ${chances.lower}%`).setStyle(ButtonStyle.Secondary).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`hl_same_${game.gameId}`).setLabel(`◆ SAME ${chances.same}%`).setStyle(ButtonStyle.Success).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`hl_quit_${game.gameId}`).setLabel('✖ ABORT').setStyle(ButtonStyle.Danger).setDisabled(disabled)
    );
    const statsRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`hl_stats_${game.gameId}`).setLabel('📊 DOSSIER').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`hl_rules_${game.gameId}`).setLabel('📋 ODDS').setStyle(ButtonStyle.Secondary)
    );
    return [guessingRow, statsRow];
}

function createRoundEmbed(game) {
    const modeLabel = game.mode === 'pvp' ? `⚔️ PvP vs <@${game.opponentId}>` : '🎮 Solo';
    const chances = guessChances(game.firstNumber);
    return neonEmbed({
        userId: game.userId,
        title: '📈 HIGH/LOW',
        lines: [
            modeLabel,
            `${ANSI.MAGENTA}◈ ROUND ${game.round}/${game.maxRounds}${ANSI.RESET}`,
            '',
            `${ANSI.BOLD}CORE NUMBER:${ANSI.RESET} ${ANSI.CYAN}${ANSI.BOLD}${game.firstNumber}${ANSI.RESET}`,
            '',
            `${ANSI.DIM}next draw odds:${ANSI.RESET} ▲${chances.higher}% ▼${chances.lower}% ◆${chances.same}%`,
            kv('Bet', `🪙${game.originalBet.toLocaleString()}`),
            kv('Preset', game.preset),
            `${ANSI.DIM}${getPresetDescription(game.preset)}${ANSI.RESET}`,
            '',
            `${ANSI.DIM}a dynamic multiplier may trigger on wins${ANSI.RESET}`
        ],
        footer: `NODE ${game.gameId.slice(-6).toUpperCase()}`
    });
}

function determineWin(choice, first, second) {
    return (choice === 'higher' && second > first) ||
        (choice === 'lower' && second < first) ||
        (choice === 'same' && second === first);
}

function playRound(game, choice) {
    game.secondNumber = generateNumber();
    game.lastChoice = choice;
    const won = determineWin(choice, game.firstNumber, game.secondNumber);
    game.currentRoundWon = won;
    recordRound(game.userId, won);

    if (!won) {
        game.totalPayout = 0;
        return { won, roundPayout: 0 };
    }

    const multiplierResult = rollMultiplier();
    game.lastMultiplier = multiplierResult.multiplier;
    game.lastMultiplierType = multiplierResult.type;
    recordMultiplier(game.userId, multiplierResult.type);

    const baseMultiplier = choice === 'same' ? getSameMultiplier(game.preset) : 1.5;
    const roundPayout = Math.floor(game.originalBet * baseMultiplier * multiplierResult.multiplier);
    game.totalPayout += roundPayout;
    trackWinnings(game.userId, roundPayout);

    return { won, roundPayout, multiplierResult, baseMultiplier };
}

async function fetchGameMessage(client, game) {
    const channel = await client.channels.fetch(game.channelId).catch(() => null);
    if (!channel || !channel.messages) return null;
    return channel.messages.fetch(game.messageId).catch(() => null);
}

async function handleRoundLoss(interaction, game, client, collector) {
    const isFinalRound = game.round >= game.maxRounds;
    game.round++;
    saveStats(game.userId);

    if (isFinalRound) {
        game.gameActive = false;
        const stats = getStats(game.userId);
        stats.gamesPlayed++;
        updateAchievements(game.userId);
        saveStats(game.userId);

        const embed = neonEmbed({
            userId: game.userId,
            title: '📈 HIGH/LOW // LINK SEVERED',
            color: NEON.red,
            lines: [
                kv('Second number', `${game.secondNumber}`),
                kv('Your call', game.lastChoice),
                '',
                `${ANSI.RED}≫ ROUND LOST — GAME OVER${ANSI.RESET}`,
                `${ANSI.DIM}final payout 🪙0${ANSI.RESET}`
            ],
            footer: `NODE ${game.gameId.slice(-6).toUpperCase()}`
        });
        await interaction.update({ embeds: [embed], components: createGameButtons(game, true) });
        games.delete(game.gameId);
        collector.stop('lost');
        return;
    }

    await interaction.update({
        embeds: [neonEmbed({
            userId: game.userId,
            title: `❌ ROUND ${game.round - 1} LOST`,
            color: NEON.red,
            lines: [
                kv('Second number', `${game.secondNumber}`),
                kv('Your call', game.lastChoice),
                '',
                `${ANSI.RED}≫ BUFFER RESET — PAYOUT WIPED${ANSI.RESET}`,
                `${ANSI.DIM}rebuilding for round ${game.round}/${game.maxRounds}...${ANSI.RESET}`
            ]
        })],
        components: []
    });
    collector.stop('round_lost');
    await advanceToNextRound(game, client);
}

async function handleWinningRound(interaction, game, roundPayout, multiplierResult, baseMultiplier, client, collector) {
    saveStats(game.userId);

    if (game.round >= game.maxRounds) {
        await finishGame(interaction, game);
        collector.stop('complete');
        return;
    }

    await interaction.update({
        embeds: [neonEmbed({
            userId: game.userId,
            title: `🎉 ROUND ${game.round} CLEARED`,
            color: NEON.green,
            lines: [
                kv('Second number', `${game.secondNumber}`),
                kv('Base payout', `${baseMultiplier}×`),
                getMultiplierLabel(multiplierResult.type, multiplierResult.multiplier),
                '',
                kv('Round payout', `🪙${roundPayout.toLocaleString()}`),
                kv('Accumulated', `🪙${game.totalPayout.toLocaleString()}`),
                '',
                `${ANSI.DIM}spooling round ${game.round + 1}/${game.maxRounds}...${ANSI.RESET}`
            ]
        })],
        components: []
    });
    collector.stop('round_complete');
    await advanceToNextRound(game, client);
}

async function finishGame(interaction, game) {
    game.gameActive = false;
    const payout = game.totalPayout;
    const stats = getStats(game.userId);
    stats.gamesPlayed++;
    if (payout > 0) {
        stats.gamesWon++;
        try {
            casino.creditWallet(game.userId, 'highlow', payout, 'payout', 'High/Low payout');
        } catch (error) {
            console.error('High/Low payout failed:', error);
        }
    }
    updateAchievements(game.userId);
    saveStats(game.userId);

    const embed = neonEmbed({
        userId: game.userId,
        title: '🏁 HIGH/LOW // RUN COMPLETE',
        color: payout > 0 ? NEON.green : NEON.red,
        lines: [
            `${ANSI.DIM}all ${game.maxRounds} rounds resolved${ANSI.RESET}`,
            '',
            kv('Original bet', `🪙${game.originalBet.toLocaleString()}`),
            kv('Total payout', `🪙${payout.toLocaleString()}`),
            '',
            payout > 0
                ? `${ANSI.GREEN}${ANSI.BOLD}≫ PAYOUT: 🪙${payout.toLocaleString()} <<${ANSI.RESET}`
                : `${ANSI.RED}≫ NO PAYOUT THIS RUN${ANSI.RESET}`,
            '',
            kv('Level', `${stats.level}`),
            kv('Best streak', `${stats.bestStreak}`)
        ],
        footer: `NODE ${game.gameId.slice(-6).toUpperCase()}`
    });

    await interaction.update({ embeds: [embed], components: createGameButtons(game, true) });
    games.delete(game.gameId);
}

async function advanceToNextRound(game, client) {
    game.round++;
    if (game.round > game.maxRounds) {
        game.gameActive = false;
        games.delete(game.gameId);
        return;
    }

    game.firstNumber = generateNumber();
    game.secondNumber = 0;
    game.lastChoice = undefined;
    game.lastMultiplier = undefined;
    game.lastMultiplierType = undefined;

    const message = await fetchGameMessage(client, game);
    if (!message) return;

    await message.edit({ embeds: [createRoundEmbed(game)], components: createGameButtons(game) });

    const newCollector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: TIMEOUT_MS });
    newCollector.on('collect', i => withLock(game.gameId, i, async () => {
        if (i.user.id !== game.userId) return i.reply({ content: 'This is not your game!' });
        if (i.customId === `hl_stats_${game.gameId}`) {
            return i.reply({ embeds: [createStatsEmbed(game.userId)] });
        }
        if (i.customId === `hl_rules_${game.gameId}`) {
            return i.reply({ embeds: [createRulesEmbed()] });
        }
        if (i.customId === `hl_quit_${game.gameId}`) {
            game.gameActive = false;
            saveStats(game.userId);
            const embed = neonEmbed({
                userId: game.userId,
                title: '📈 HIGH/LOW // LINK SEVERED',
                color: NEON.red,
                lines: [
                    '🚪 You aborted the run. Your bet is forfeited.',
                    '',
                    kv('Refund', '🪙0'),
                    '',
                    `${ANSI.DIM}aborts do not qualify for the timeout refund${ANSI.RESET}`
                ],
                footer: `NODE ${game.gameId.slice(-6).toUpperCase()}`
            });
            await i.update({ embeds: [embed], components: createGameButtons(game, true) });
            games.delete(game.gameId);
            newCollector.stop('quit');
            return;
        }

        let choice = null;
        if (i.customId === `hl_higher_${game.gameId}`) choice = 'higher';
        else if (i.customId === `hl_lower_${game.gameId}`) choice = 'lower';
        else if (i.customId === `hl_same_${game.gameId}`) choice = 'same';
        if (!choice) return;

        const outcome = playRound(game, choice);
        if (!outcome.won) {
            await handleRoundLoss(i, game, client, newCollector);
            return;
        }
        if (game.round >= game.maxRounds) {
            await finishGame(i, game);
            newCollector.stop('complete');
            return;
        }
        await handleWinningRound(i, game, outcome.roundPayout, outcome.multiplierResult, outcome.baseMultiplier, client, newCollector);
    }));

    // Only a naturally expiring collector is a timeout; explicit stops are not.
    newCollector.on('end', async (_collected, reason) => {
        if (reason === 'time') await handleTimeout(game, client);
    });
}

async function handleTimeout(game, client) {
    if (!game.gameActive) return;
    game.gameActive = false;

    // Timeout refund = exactly 67% of the original stake.
    const refund = Math.floor(game.originalBet * 0.67);
    if (refund > 0) {
        try {
            casino.creditWallet(game.userId, 'highlow', refund, 'refund', 'High/Low timeout refund');
        } catch (error) {
            console.error('High/Low refund failed:', error);
        }
    }
    saveStats(game.userId);

    const embed = neonEmbed({
        userId: game.userId,
        title: '⏰ HIGH/LOW // LINK TIMED OUT',
        color: NEON.red,
        lines: [
            `${ANSI.DIM}connection idle — run terminated${ANSI.RESET}`,
            '',
            kv('Original bet', `🪙${game.originalBet.toLocaleString()}`),
            kv('Refund', `🪙${refund.toLocaleString()} (67%)`),
            kv('Forfeited', `🪙${(game.originalBet - refund).toLocaleString()}`)
        ],
        footer: `NODE ${game.gameId.slice(-6).toUpperCase()}`
    });

    const message = await fetchGameMessage(client, game);
    if (message) {
        await message.edit({ embeds: [embed], components: createGameButtons(game, true) }).catch(() => {});
    }
    games.delete(game.gameId);
}

function createCollector(message, game, client) {
    const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: TIMEOUT_MS });
    collector.on('collect', i => withLock(game.gameId, i, async () => {
        if (i.user.id !== game.userId) return i.reply({ content: 'This is not your game!' });

        if (i.customId === `hl_cancel_queue_${game.gameId}`) {
            game.gameActive = false;
            pvpQueue.delete(`${game.originalBet}:${game.preset}`);
            await i.update({
                embeds: [neonEmbed({
                    userId: game.userId,
                    title: '🚪 PVP MATCHMAKING CANCELLED',
                    color: NEON.red,
                    lines: [
                        kv('Forfeited', `🪙${game.originalBet.toLocaleString()}`),
                        `${ANSI.DIM}voluntary cancels receive no timeout refund${ANSI.RESET}`
                    ]
                })],
                components: []
            });
            games.delete(game.gameId);
            collector.stop('cancelled');
            return;
        }
        if (i.customId === `hl_stats_${game.gameId}`) {
            return i.reply({ embeds: [createStatsEmbed(game.userId)] });
        }
        if (i.customId === `hl_rules_${game.gameId}`) {
            return i.reply({ embeds: [createRulesEmbed()] });
        }
        if (i.customId === `hl_quit_${game.gameId}`) {
            game.gameActive = false;
            saveStats(game.userId);
            await i.update({
                embeds: [neonEmbed({
                    userId: game.userId,
                    title: '📈 HIGH/LOW // LINK SEVERED',
                    color: NEON.red,
                    lines: [
                        '🚪 You aborted the run. Your bet is forfeited.',
                        '',
                        kv('Refund', '🪙0'),
                        '',
                        `${ANSI.DIM}aborts do not qualify for the timeout refund${ANSI.RESET}`
                    ]
                })],
                components: []
            });
            games.delete(game.gameId);
            collector.stop('quit');
            return;
        }

        let choice = null;
        if (i.customId === `hl_higher_${game.gameId}`) choice = 'higher';
        else if (i.customId === `hl_lower_${game.gameId}`) choice = 'lower';
        else if (i.customId === `hl_same_${game.gameId}`) choice = 'same';
        if (!choice) return;

        const outcome = playRound(game, choice);
        if (!outcome.won) {
            await handleRoundLoss(i, game, client, collector);
            return;
        }
        if (game.round >= game.maxRounds) {
            await finishGame(i, game);
            collector.stop('complete');
            return;
        }
        await handleWinningRound(i, game, outcome.roundPayout, outcome.multiplierResult, outcome.baseMultiplier, client, collector);
    }));

    collector.on('end', async (_collected, reason) => {
        if (reason === 'time') {
            const currentGame = games.get(game.gameId);
            if (currentGame && currentGame.gameActive) await handleTimeout(currentGame, client);
        }
    });
}

function createGame(gameId, userId, interaction, bet, preset, mode, opponentId) {
    return {
        gameId,
        userId,
        channelId: interaction.channelId,
        messageId: '',
        firstNumber: generateNumber(),
        secondNumber: 0,
        bet,
        originalBet: bet,
        round: 1,
        maxRounds: MAX_ROUNDS,
        totalPayout: 0,
        currentRoundWon: false,
        gameActive: true,
        mode,
        preset,
        opponentId
    };
}

async function startPvpQueue(interaction, game, queueKey) {
    const queueEmbed = neonEmbed({
        userId,
        title: '⚔️ HIGH/LOW // PVP QUEUE',
        lines: [
            kv('Stake reserved', `🪙${game.originalBet.toLocaleString()}`),
            kv('Preset', game.preset),
            kv('Rounds', `${MAX_ROUNDS}`),
            '',
            `${ANSI.DIM}scanning for an opponent with the same stake...${ANSI.RESET}`,
            `${ANSI.DIM}timeout refunds 67% of the stake${ANSI.RESET}`
        ]
    });

    const queueMessage = await interaction.editReply({
        embeds: [queueEmbed],
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`hl_cancel_queue_${game.gameId}`).setLabel('Cancel Matchmaking').setStyle(ButtonStyle.Danger)
        )]
    });

    game.messageId = queueMessage.id;
    games.set(game.gameId, game);
    pvpQueue.set(queueKey, game.gameId);
    setCooldown(interaction.user.id, 'highlow');

    setTimeout(async () => {
        const currentGame = games.get(game.gameId);
        if (currentGame && currentGame.gameActive && !currentGame.opponentId) {
            pvpQueue.delete(queueKey);
            currentGame.gameActive = false;
            const refund = Math.floor(currentGame.originalBet * 0.67);
            if (refund > 0) {
                try {
                    casino.creditWallet(currentGame.userId, 'highlow', refund, 'refund', 'High/Low PvP timeout refund');
                } catch (error) {
                    console.error('PvP timeout refund failed:', error);
                }
            }
            const message = await fetchGameMessage(interaction.client, currentGame);
            if (message) {
                await message.edit({
                    embeds: [new EmbedBuilder().setColor(0xff5577).setTitle('⏰ PvP Matchmaking Timed Out').setDescription([
                        'No opponent was found in time.',
                        '',
                        `Original stake: **🪙${currentGame.originalBet.toLocaleString()}**`,
                        `Timeout refund: **🪙${refund.toLocaleString()} (67%)**`
                    ].join('\n'))],
                    components: []
                }).catch(() => {});
            }
            games.delete(game.gameId);
        }
    }, TIMEOUT_MS);
}

async function startPvpGame(interaction, game, opponentGame) {
    game.messageId = (await interaction.fetchReply()).id;
    games.set(game.gameId, game);

    const playerStats = getStats(game.userId);
    const opponentStats = getStats(opponentGame.userId);
    playerStats.gamesPlayed++;
    playerStats.pvpGames++;
    opponentStats.gamesPlayed++;
    opponentStats.pvpGames++;
    saveStats(game.userId);
    saveStats(opponentGame.userId);

    const embed = neonEmbed({
        userId: game.userId,
        title: '⚔️ HIGH/LOW // PVP MATCH',
        lines: [
            `Opponent locked: <@${opponentGame.userId}>`,
            '',
            kv('Stake', `🪙${game.originalBet.toLocaleString()} each`),
            kv('Prize pool', `🪙${(game.originalBet * 2).toLocaleString()}`),
            kv('Rounds', `${MAX_ROUNDS}`),
            '',
            `${ANSI.GREEN}no house fee — winner takes pool +10%${ANSI.RESET}`
        ],
        footer: `NODE ${game.gameId.slice(-6).toUpperCase()}`
    });

    const message = await fetchGameMessage(interaction.client, game);
    if (!message) return;

    await message.edit({ embeds: [embed], components: createGameButtons(game) });

    const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: TIMEOUT_MS });
    let playerWins = 0;
    let opponentWins = 0;

    collector.on('collect', i => withLock(game.gameId, i, async () => {
        if (i.user.id !== game.userId) return i.reply({ content: 'This is not your game!' });

        if (i.customId === `hl_stats_${game.gameId}`) {
            return i.reply({ embeds: [createStatsEmbed(game.userId)] });
        }
        if (i.customId === `hl_rules_${game.gameId}`) {
            return i.reply({ embeds: [createRulesEmbed()] });
        }
        if (i.customId === `hl_quit_${game.gameId}`) {
            game.gameActive = false;
            opponentGame.gameActive = false;
            await settlePvpWinner(game, opponentGame, opponentGame.userId, 'opponent_quit');
            await i.update({ components: [] });
            collector.stop('quit');
            return;
        }

        let choice = null;
        if (i.customId === `hl_higher_${game.gameId}`) choice = 'higher';
        else if (i.customId === `hl_lower_${game.gameId}`) choice = 'lower';
        else if (i.customId === `hl_same_${game.gameId}`) choice = 'same';
        if (!choice) return;

        const won = determineWin(choice, game.firstNumber, generateNumber());
        recordRound(game.userId, won);
        if (won) playerWins++;
        else opponentWins++;

        if (playerWins >= 3 || opponentWins >= 3 || game.round >= MAX_ROUNDS) {
            game.gameActive = false;
            opponentGame.gameActive = false;
            const winner = playerWins > opponentWins ? game.userId
                : opponentWins > playerWins ? opponentGame.userId
                    : null;

            if (winner) {
                await settlePvpWinner(game, opponentGame, winner, 'completed');
            } else {
                // Tie: return both stakes. There is no house fee.
                try {
                    casino.creditWallet(game.userId, 'highlow', game.originalBet, 'refund', 'High/Low PvP tie refund');
                    casino.creditWallet(opponentGame.userId, 'highlow', opponentGame.originalBet, 'refund', 'High/Low PvP tie refund');
                } catch (error) {
                    console.error('PvP tie refund failed:', error);
                }
            }

            await i.update({
                embeds: [neonEmbed({
                    userId: game.userId,
                    title: '⚔️ HIGH/LOW // PVP RESULT',
                    color: winner === game.userId ? NEON.green : NEON.cyan,
                    lines: [
                        kv('Your score', `${playerWins}`),
                        kv('Opponent', `${opponentWins}`),
                        '',
                        winner ? `${ANSI.GREEN}🏆 WINNER: <@${winner}>${ANSI.RESET}` : `${ANSI.YELLOW}🤝 STALEMATE — stakes refunded${ANSI.RESET}`
                    ]
                })],
                components: []
            });
            games.delete(game.gameId);
            games.delete(opponentGame.gameId);
            collector.stop('complete');
            return;
        }

        game.round++;
        game.firstNumber = generateNumber();
        await i.update({
            embeds: [createRoundEmbed({ ...game, round: game.round })],
            components: createGameButtons(game)
        });
    }));

    collector.on('end', async (_collected, reason) => {
        // Only refund for an actual timeout; manual stops are intentional.
        if (reason !== 'time') return;
        if (!game.gameActive || !opponentGame.gameActive) return;
        game.gameActive = false;
        opponentGame.gameActive = false;

        const playerRefund = Math.floor(game.originalBet * 0.67);
        const opponentRefund = Math.floor(opponentGame.originalBet * 0.67);
        try {
            casino.creditWallet(game.userId, 'highlow', playerRefund, 'refund', 'High/Low PvP timeout refund');
            casino.creditWallet(opponentGame.userId, 'highlow', opponentRefund, 'refund', 'High/Low PvP timeout refund');
        } catch (error) {
            console.error('PvP timeout refund failed:', error);
        }
        games.delete(game.gameId);
        games.delete(opponentGame.gameId);
    });
}

async function settlePvpWinner(playerGame, opponentGame, winnerId, reason) {
    const totalPool = playerGame.originalBet + opponentGame.originalBet;
    const winnerBonus = Math.floor(totalPool * 0.10);
    const winnerPayout = totalPool + winnerBonus;

    try {
        casino.creditWallet(winnerId, 'highlow', winnerPayout, 'payout', 'High/Low PvP winner payout');
    } catch (error) {
        console.error('PvP winner payout failed:', error);
    }

    const winnerStats = getStats(winnerId);
    winnerStats.pvpWins++;
    winnerStats.gamesWon++;
    trackWinnings(winnerId, winnerPayout);
    addXP(winnerId, 100);
    if (reason === 'opponent_quit') addXP(winnerId, 25);
    updateAchievements(winnerId);
    saveStats(winnerId);

    games.delete(playerGame.gameId);
    games.delete(opponentGame.gameId);
}

async function startGame(interaction, bet, preset, mode) {
    const userId = interaction.user.id;
    const remaining = getRemainingTime(userId, 'highlow');
    if (remaining > 0) {
        return interaction.editReply({ content: `You can play again ${formatRemainingTime(remaining)}.` });
    }

    // Reserve the player's stake immediately.
    try {
        casino.debitWallet(userId, 'highlow', bet, 'High/Low bet');
    } catch (error) {
        return interaction.editReply({ content: error.message });
    }

    const gameId = `${userId}-${Date.now()}`;

    if (mode === 'pvp') {
        const queueKey = `${bet}:${preset}`;
        const opponentGameId = pvpQueue.get(queueKey);
        const opponentGame = opponentGameId ? games.get(opponentGameId) : null;

        if (opponentGame && opponentGame.gameActive && !opponentGame.opponentId && opponentGame.userId !== userId) {
            pvpQueue.delete(queueKey);

            const game = createGame(gameId, userId, interaction, bet, preset, 'pvp', opponentGame.userId);
            game.opponentGameId = opponentGame.gameId;
            opponentGame.opponentId = userId;
            game.messageId = (await interaction.fetchReply()).id;

            await startPvpGame(interaction, game, opponentGame);
            setCooldown(userId, 'highlow');
            return;
        }

        const game = createGame(gameId, userId, interaction, bet, preset, 'pvp');
        await startPvpQueue(interaction, game, queueKey);
        return;
    }

    const game = createGame(gameId, userId, interaction, bet, preset, 'solo');
    const embed = createRoundEmbed(game);
    const message = await interaction.editReply({ embeds: [embed], components: createGameButtons(game) });
    game.messageId = message.id;
    games.set(game.gameId, game);

    const stats = getStats(userId);
    stats.gamesPlayed++;
    saveStats(userId);
    setCooldown(userId, 'highlow');
    createCollector(message, game, interaction.client);
}

const __engineExports = {
    generateNumber,
    determineWin,
    getSameMultiplier,
    rollMultiplier,
    rollMysteryMultiplier,
    xpRequiredForLevel,
    data: new SlashCommandBuilder()
        .setName('highlow')
        .setDescription('Play the multi-round High/Low guessing game')
        .addIntegerOption(option => option.setName('bet').setDescription('Amount to wager (10-1000)')
            .setRequired(true).setMinValue(10).setMaxValue(1000))
        .addStringOption(option => option.setName('mode').setDescription('Solo or PvP')
            .addChoices({ name: 'Solo', value: 'solo' }, { name: 'PvP', value: 'pvp' }))
        .addStringOption(option => option.setName('preset').setDescription('Game preset')
            .addChoices({ name: 'Safe', value: 'safe' }, { name: 'Classic', value: 'classic' }, { name: 'Aggressive', value: 'aggressive' })),
    async execute(interaction) {
        try {
            await interaction.deferReply();
            const bet = interaction.options.getInteger('bet', true);
            const userId = interaction.user.id;
            getUser(userId);
            const mode = interaction.options.getString('mode') ?? 'solo';
            const preset = interaction.options.getString('preset') ?? 'classic';
            await startGame(interaction, bet, preset, mode);
        } catch (error) {
            console.error('Error in highlow command:', error);
            await interaction.editReply({ content: 'An error occurred while starting the game.' }).catch(() => {});
        }
    }
};

return __engineExports;
})();

// ===== merged from commands/lightsout.js (lightsoutEngine) =====
const lightsoutEngine = (() => {
const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType
} = require('discord.js');
const db = require('../database');
const casino = require('../systems/casino/casinoManager');
const {
    getRemainingTime,
    formatRemainingTime,
    setCooldown
} = require('../systems/economy/cooldownManager');
const { NEON, panel, kv, neonEmbed, progressBar, ANSI } = require('../systems/ui/style.js');

const DIFFICULTIES = {
    easy: { size: 3, baseReward: 200, maxReward: 500, label: 'Easy', emoji: '🟢' },
    normal: { size: 4, baseReward: 400, maxReward: 1000, label: 'Normal', emoji: '🟡' },
    hard: { size: 5, baseReward: 700, maxReward: 1800, label: 'Hard', emoji: '🔴' }
};

const GAME_TIMEOUT = 5 * 60 * 1000;
const MAX_HISTORY = 100;

const games = new Map();

function getStats(userId) {
    return db.prepare('SELECT * FROM lights_out_stats WHERE userId = ?').get(userId) || {
        userId, gamesPlayed: 0, wins: 0, totalMoves: 0, bestMoves: null, bestTimeMs: null,
        currentStreak: 0, bestStreak: 0, hintsUsed: 0, perfectWins: 0, dailyWins: 0,
        challengesWon: 0, battlesWon: 0
    };
}

function saveStats(userId) {
    const stats = getStats(userId);
    db.prepare(`
        INSERT INTO lights_out_stats
            (userId, gamesPlayed, wins, totalMoves, bestMoves, bestTimeMs, currentStreak,
             bestStreak, hintsUsed, perfectWins, dailyWins, challengesWon, battlesWon)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(userId) DO UPDATE SET
            gamesPlayed = excluded.gamesPlayed,
            wins = excluded.wins,
            totalMoves = excluded.totalMoves,
            bestMoves = excluded.bestMoves,
            bestTimeMs = excluded.bestTimeMs,
            currentStreak = excluded.currentStreak,
            bestStreak = excluded.bestStreak,
            hintsUsed = excluded.hintsUsed,
            perfectWins = excluded.perfectWins,
            dailyWins = excluded.dailyWins,
            challengesWon = excluded.challengesWon,
            battlesWon = excluded.battlesWon
    `).run(
        userId, stats.gamesPlayed, stats.wins, stats.totalMoves, stats.bestMoves,
        stats.bestTimeMs, stats.currentStreak, stats.bestStreak, stats.hintsUsed,
        stats.perfectWins, stats.dailyWins, stats.challengesWon, stats.battlesWon
    );
}

function cloneGrid(grid) {
    return [...grid];
}

function createEmptyGrid(size) {
    return new Array(size * size).fill(false);
}

function toggleLight(grid, index, size) {
    if (!Number.isInteger(index) || index < 0 || index >= grid.length) return;
    const row = Math.floor(index / size);
    const col = index % size;
    grid[index] = !grid[index];
    if (row > 0) grid[index - size] = !grid[index - size];
    if (row < size - 1) grid[index + size] = !grid[index + size];
    if (col > 0) grid[index - 1] = !grid[index - 1];
    if (col < size - 1) grid[index + 1] = !grid[index + 1];
}

function isSolved(grid) {
    return grid.every(light => !light);
}

function countLights(grid) {
    return grid.reduce((count, light) => count + (light ? 1 : 0), 0);
}

// Deterministic pseudo-random generator for seeded daily puzzles.
function seededRandom(seed) {
    let state = seed >>> 0;
    return () => {
        state += 0x6D2B79F5;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function randomSeed() {
    return Math.floor(Math.random() * 0xFFFFFFFF);
}

// Solvable puzzle: start empty and apply random valid moves.
function createSolvableGrid(size, seed) {
    const grid = createEmptyGrid(size);
    const random = seededRandom(seed ?? randomSeed());
    const totalCells = size * size;
    const moves = Math.max(size * 2, Math.floor(totalCells * 0.55));

    for (let i = 0; i < moves; i++) {
        toggleLight(grid, Math.floor(random() * totalCells), size);
    }
    if (isSolved(grid)) {
        toggleLight(grid, Math.floor(random() * totalCells), size);
    }
    return grid;
}

// Deterministic seed per calendar day so everyone gets the same daily puzzle.
function getDailySeed(date = new Date()) {
    const value = `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}-lightsout`;
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function getDateKey(date = new Date()) {
    return date.toISOString().slice(0, 10);
}

// Classic Lights Out solver: for each first-row press combination every
// subsequent row is forced. Works well for 3x3, 4x4, and 5x5 boards.
function solveLightsOut(initialGrid, size) {
    const board = cloneGrid(initialGrid);
    const moves = [];
    const firstRowCombinations = 1 << size;

    for (let firstMask = 0; firstMask < firstRowCombinations; firstMask++) {
        const trial = cloneGrid(initialGrid);
        const trialMoves = [];

        for (let col = 0; col < size; col++) {
            if ((firstMask & (1 << col)) !== 0) {
                toggleLight(trial, col, size);
                trialMoves.push(col);
            }
        }

        for (let row = 1; row < size; row++) {
            for (let col = 0; col < size; col++) {
                if (trial[(row - 1) * size + col]) {
                    const index = row * size + col;
                    toggleLight(trial, index, size);
                    trialMoves.push(index);
                }
            }
        }

        let solved = true;
        for (let col = 0; col < size; col++) {
            if (trial[(size - 1) * size + col]) {
                solved = false;
                break;
            }
        }

        if (solved && trial.every(light => !light) &&
            (moves.length === 0 || trialMoves.length < moves.length)) {
            moves.length = 0;
            moves.push(...trialMoves);
        }
    }

    return moves.length > 0 || isSolved(initialGrid) ? moves : null;
}

function getOptimalMoves(grid, size) {
    return solveLightsOut(grid, size)?.length ?? 0;
}

function getRecommendedMove(grid, size) {
    return solveLightsOut(grid, size)?.[0] ?? null;
}

function calculateEfficiency(attempts, optimalMoves) {
    if (attempts <= 0) return 0;
    if (optimalMoves <= 0) return 100;
    return Math.max(0, Math.min(100, Math.round((optimalMoves / attempts) * 100)));
}

function calculateReward(game) {
    const config = DIFFICULTIES[game.difficulty];
    const efficiency = calculateEfficiency(game.attempts, game.optimalMoves);
    let reward = config.baseReward;

    if (efficiency >= 100) reward += Math.floor(config.baseReward * 0.75);
    else if (efficiency >= 90) reward += Math.floor(config.baseReward * 0.5);
    else if (efficiency >= 75) reward += Math.floor(config.baseReward * 0.25);

    if (game.hintsUsed === 0) reward += 100;
    if (game.difficulty === 'hard') reward += 200;
    if (game.mode === 'challenge') reward = Math.floor(reward * 1.25);

    return Math.min(reward, config.maxReward);
}

function createGameId(userId) {
    return `${userId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createButton(game, index) {
    const isOn = game.grid[index];
    return new ButtonBuilder()
        .setCustomId(`lo_${game.gameId}_${index}`)
        .setLabel(isOn ? '💡' : '⬛')
        .setStyle(isOn ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(!game.gameActive || game.processing);
}

function createControlRows(game) {
    const controls = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`lo_hint_${game.gameId}`).setLabel('💡 Hint').setStyle(ButtonStyle.Success)
            .setDisabled(!game.gameActive || game.processing),
        new ButtonBuilder().setCustomId(`lo_undo_${game.gameId}`).setLabel('↩️ Undo').setStyle(ButtonStyle.Secondary)
            .setDisabled(!game.gameActive || game.history.length === 0 || game.undoUsed || game.processing),
        new ButtonBuilder().setCustomId(`lo_reset_${game.gameId}`).setLabel('🔄 Reset').setStyle(ButtonStyle.Secondary)
            .setDisabled(!game.gameActive || game.resetUsed || game.processing),
        new ButtonBuilder().setCustomId(`lo_quit_${game.gameId}`).setLabel('🚪 Quit').setStyle(ButtonStyle.Danger)
            .setDisabled(!game.gameActive || game.processing)
    );
    return [controls];
}

function createGameRows(game) {
    const rows = [];
    const size = game.size;

    for (let row = 0; row < size; row++) {
        const actionRow = new ActionRowBuilder();
        for (let col = 0; col < size; col++) {
            actionRow.addComponents(createButton(game, row * size + col));
        }
        rows.push(actionRow);
    }

    // Discord allows at most five ActionRows per message; sizes up to 4x4 leave room.
    if (rows.length < 5) rows.push(...createControlRows(game));

    return rows.slice(0, 5);
}

function formatTime(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    return `${minutes.toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}

function getGameTime(game) {
    return Math.max(0, Date.now() - game.startedAt);
}

function buildGameDescription(game) {
    const config = DIFFICULTIES[game.difficulty];
    const efficiency = game.attempts > 0 ? calculateEfficiency(game.attempts, game.optimalMoves) : 0;
    const remaining = countLights(game.grid);

    const modes = {
        daily: '📅 **Daily Puzzle** — everyone gets the same board today.',
        challenge: '🔥 **Challenge Mode** — higher rewards for efficient solves.',
        battle: '⚔️ **Battle Mode**'
    };

    return panel(
        `${ANSI.MAGENTA}◈ GRID STATE${ANSI.RESET}`,
        kv('Difficulty', `${config.emoji} ${config.label} ${config.size}×${config.size}`),
        kv('Lights', `${ANSI.CYAN}${remaining}${ANSI.RESET} remaining`),
        kv('Attempts', `${game.attempts}`),
        kv('Optimal', `${game.optimalMoves} moves`),
        kv('Time', formatTime(getGameTime(game))),
        game.attempts > 0 ? `${ANSI.DIM}efficiency${ANSI.RESET} ${progressBar(efficiency, 100, 8)} ${efficiency}%` : null,
        game.hintsUsed > 0 ? kv('Hints used', `${game.hintsUsed}`) : null,
        '',
        `${ANSI.DIM}click a cell to toggle it and its neighbors${ANSI.RESET}`
    ) + (modes[game.mode] ? `\n\n${modes[game.mode]}` : '');
}

function createGameEmbed(game) {
    const config = DIFFICULTIES[game.difficulty];
    const titles = {
        daily: '💡 LIGHTS OUT // DAILY PROTOCOL',
        challenge: '💡 LIGHTS OUT // CHALLENGE PROTOCOL',
        battle: '💡 LIGHTS OUT // BATTLE PROTOCOL'
    };

    return neonEmbed({
        userId: game.userId,
        title: titles[game.mode] ?? '💡 LIGHTS OUT',
        lines: null,
        description: buildGameDescription(game),
        footer: `NODE ${game.gameId.slice(-6).toUpperCase()} • ${config.label} ${config.size}×${config.size}`
    });
}

function pushHistory(game) {
    if (game.history.length >= MAX_HISTORY) game.history.shift();
    game.history.push(cloneGrid(game.grid));
}

function restorePreviousState(game) {
    const previous = game.history.pop();
    if (!previous) return false;
    game.grid = cloneGrid(previous);
    game.attempts = Math.max(0, game.attempts - 1);
    return true;
}

function resetGame(game) {
    game.grid = cloneGrid(game.initialGrid);
    game.attempts = 0;
    game.hintsUsed = 0;
    game.history = [];
    game.startedAt = Date.now();
}

function findActiveGameForUser(userId) {
    for (const game of games.values()) {
        if (game.userId === userId || game.opponentId === userId) return game;
    }
    return undefined;
}

function getAchievementLines(stats) {
    const achievements = [];
    if (stats.wins >= 1) achievements.push('💡 **First Light** — Win your first game');
    if (stats.bestMoves !== null && stats.bestMoves <= 15) achievements.push('⚡ **Speed Demon** — Solve in 15 moves or fewer');
    if (stats.perfectWins >= 1) achievements.push('🏆 **Perfect** — Solve optimally');
    if (stats.wins >= 100) achievements.push('👑 **Lights Out Master** — Win 100 games');
    if (stats.currentStreak >= 7 || stats.bestStreak >= 7) achievements.push('🔥 **Streak Keeper** — Reach a 7-game streak');
    if (stats.hintsUsed === 0 && stats.wins > 0) achievements.push('🧠 **No Help Needed** — You have never used a hint');
    return achievements;
}

function createStatsEmbed(user) {
    const stats = getStats(user.id);
    const averageMoves = stats.gamesPlayed > 0 ? (stats.totalMoves / stats.gamesPlayed).toFixed(1) : '0';
    const bestTime = stats.bestTimeMs !== null ? formatTime(stats.bestTimeMs) : '—';
    const achievements = getAchievementLines(stats);

    let description =
        `🎮 Games played: **${stats.gamesPlayed}**\n` +
        `🏆 Wins: **${stats.wins}**\n` +
        `🎯 Average moves: **${averageMoves}**\n` +
        `⭐ Best moves: **${stats.bestMoves ?? '—'}**\n` +
        `⏱️ Best time: **${bestTime}**\n` +
        `🔥 Current streak: **${stats.currentStreak}**\n` +
        `🔥 Best streak: **${stats.bestStreak}**\n` +
        `💡 Hints used: **${stats.hintsUsed}**\n` +
        `🏆 Perfect wins: **${stats.perfectWins}**\n` +
        `📅 Daily wins: **${stats.dailyWins}**\n` +
        `🔥 Challenges won: **${stats.challengesWon}**\n` +
        `⚔️ Battles won: **${stats.battlesWon}**`;

    if (achievements.length > 0) {
        description += `\n\n### Achievements\n${achievements.join('\n')}`;
    }

    return neonEmbed({
        userId: user.id,
        title: `💡 LIGHTS OUT // OPERATIVE DOSSIER — ${user.username}`,
        color: NEON.cyan,
        lines: [
            `${ANSI.MAGENTA}◈ RECORD${ANSI.RESET}`,
            kv('Games', `${stats.gamesPlayed}`),
            kv('Wins', `${stats.wins}`),
            kv('Avg moves', `${averageMoves}`),
            kv('Best moves', `${stats.bestMoves ?? '—'}`),
            kv('Best time', bestTime),
            kv('Streak', `${stats.currentStreak} (best ${stats.bestStreak})`),
            kv('Hints used', `${stats.hintsUsed}`),
            kv('Perfect solves', `${stats.perfectWins}`),
            kv('Daily wins', `${stats.dailyWins}`),
            kv('Challenges', `${stats.challengesWon}`),
            kv('Battles', `${stats.battlesWon}`),
            ...(achievements.length ? [
                '',
                `${ANSI.MAGENTA}◈ ACHIEVEMENTS${ANSI.RESET}`,
                ...achievements.map(line => `${ANSI.YELLOW}${line}${ANSI.RESET}`)
            ] : [])
        ]
    }).setThumbnail(user.displayAvatarURL());
}

async function createLeaderboardEmbed(userId) {
    const leaderboard = db.prepare(
        'SELECT * FROM lights_out_stats WHERE wins > 0 ORDER BY bestMoves IS NULL, bestMoves ASC, wins DESC LIMIT 10'
    ).all();

    if (leaderboard.length === 0) {
        return new EmbedBuilder().setColor(0xF1C40F).setTitle('🏆 Lights Out Leaderboard')
            .setDescription('No completed games yet.');
    }

    const medals = ['🥇', '🥈', '🥉'];
    const lines = leaderboard.map((entry, index) => {
        const prefix = medals[index] ?? `**${index + 1}.**`;
        const isYou = entry.userId === userId;
        return `${prefix} <@${entry.userId}>${isYou ? ' **(You)**' : ''} — **${entry.bestMoves ?? '—'} moves**`;
    });

    return neonEmbed({
        title: '🏆 LIGHTS OUT // HALL OF LIGHT',
        color: NEON.gold,
        lines: leaderboard.map((entry, index) => {
            const prefix = medals[index] ?? `**${index + 1}.**`;
            const isYou = entry.userId === userId;
            return `${prefix} <@${entry.userId}>${isYou ? ' **(You)**' : ''} ${ANSI.CYAN}»${ANSI.RESET} **${entry.bestMoves ?? '—'} moves**`;
        }),
        footer: 'Ranked by best move count'
    });
}

async function fetchGameMessage(client, game) {
    const channel = await client.channels.fetch(game.channelId).catch(() => null);
    if (!channel || !channel.messages) return null;
    return channel.messages.fetch(game.messageId).catch(() => null);
}

async function endGame(gameId, result, client) {
    const game = games.get(gameId);
    if (!game || !game.gameActive) return;
    game.gameActive = false;
    game.processing = false;

    const elapsed = getGameTime(game);
    const stats = getStats(game.userId);
    let description = '';
    let reward = 0;

    if (result === 'win') {
        reward = calculateReward(game);
        const efficiency = calculateEfficiency(game.attempts, game.optimalMoves);
        const perfect = game.attempts === game.optimalMoves;

        stats.wins++;
        stats.currentStreak++;
        stats.bestStreak = Math.max(stats.bestStreak, stats.currentStreak);
        if (stats.bestMoves === null || game.attempts < stats.bestMoves) stats.bestMoves = game.attempts;
        if (stats.bestTimeMs === null || elapsed < stats.bestTimeMs) stats.bestTimeMs = elapsed;
        if (perfect) stats.perfectWins++;

        if (game.mode === 'daily') {
            const dateKey = getDateKey();
            const existingDailyWin = db.prepare(
                'SELECT 1 FROM lights_out_daily_wins WHERE userId = ? AND dateKey = ?'
            ).get(game.userId, dateKey);
            if (!existingDailyWin) {
                stats.dailyWins++;
                db.prepare('INSERT INTO lights_out_daily_wins (userId, dateKey) VALUES (?, ?)').run(game.userId, dateKey);
            }
        } else if (game.mode === 'challenge') {
            stats.challengesWon++;
        } else if (game.mode === 'battle') {
            stats.battlesWon++;
        }

        try {
            casino.creditWallet(game.userId, 'lightsout', reward, 'payout', 'Lights Out win');
        } catch (error) {
            console.error('Lights Out payout failed:', error);
        }

        description =
            `🎉 **Puzzle solved!**\n\n` +
            `🎯 Attempts: **${game.attempts}**\n` +
            `⭐ Optimal: **${game.optimalMoves}**\n` +
            `📊 Efficiency: **${efficiency}%**\n` +
            `⏱️ Time: **${formatTime(elapsed)}**\n\n` +
            `💰 Reward: **🪙${reward.toLocaleString()}**\n`;
        if (perfect) description += '\n🏆 **Perfect solve!**';
        if (game.hintsUsed === 0) description += '\n💡 **No-hint bonus included!**';
        description += `\n🔥 Win streak: **${stats.currentStreak}**`;
    } else {
        stats.currentStreak = 0;
        description = result === 'timeout'
            ? `⏰ **Game timed out!**\n\nYou made **${game.attempts}** attempts.\nLights remaining: **${countLights(game.grid)}**`
            : `🚪 **You quit the game.**\n\nYou made **${game.attempts}** attempts.`;
    }

    stats.totalMoves += game.attempts;
    saveStats(game.userId);

    const title = result === 'win' ? '💡 LIGHTS OUT // GRID CLEARED' : result === 'timeout' ? '💡 LIGHTS OUT // LINK TIMED OUT' : '💡 LIGHTS OUT // RUN TERMINATED';
    const embed = neonEmbed({
        userId: game.userId,
        title,
        color: result === 'win' ? NEON.green : NEON.red,
        lines: null,
        description,
        footer: `NODE ${game.gameId.slice(-6).toUpperCase()}`
    });

    const message = await fetchGameMessage(client, game);
    if (message) {
        const rows = createGameRows(game);
        rows.forEach(row => row.components.forEach(component => component.setDisabled(true)));
        await message.edit({ embeds: [embed], components: rows }).catch(() => {});
    }

    games.delete(gameId);
}

async function startGame(interaction, difficulty, mode) {
    const userId = interaction.user.id;
    const config = DIFFICULTIES[difficulty];

    const existingGame = findActiveGameForUser(userId);
    if (existingGame) {
        return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff5577).setTitle('Game Already Active')
            .setDescription('You already have an active Lights Out game. Finish it before starting another.')] });
    }

    let seed;
    if (mode === 'daily') seed = getDailySeed();

    const grid = createSolvableGrid(config.size, seed);
    const optimalMoves = getOptimalMoves(grid, config.size);
    const gameId = createGameId(userId);

    const game = {
        gameId,
        userId,
        channelId: interaction.channelId,
        messageId: '',
        grid,
        initialGrid: cloneGrid(grid),
        size: config.size,
        difficulty,
        mode,
        attempts: 0,
        hintsUsed: 0,
        startedAt: Date.now(),
        gameActive: true,
        processing: false,
        history: [],
        undoUsed: false,
        resetUsed: false,
        optimalMoves,
        seed
    };

    const message = await interaction.editReply({ embeds: [createGameEmbed(game)], components: createGameRows(game) });
    game.messageId = message.id;
    games.set(gameId, game);

    const stats = getStats(userId);
    stats.gamesPlayed++;
    saveStats(userId);
    setCooldown(userId, 'lightsout');

    const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: GAME_TIMEOUT });

    collector.on('collect', async i => {
        const currentGame = games.get(gameId);
        if (!currentGame || !currentGame.gameActive) {
            return i.reply({ content: 'This game has ended.' });
        }
        if (i.user.id !== userId) return i.reply({ content: 'This is not your game!' });
        if (currentGame.processing) {
            return i.reply({ content: 'Please wait for the previous move to finish.' });
        }
        currentGame.processing = true;

        try {
            const customId = i.customId;

            if (customId === `lo_quit_${gameId}`) {
                await i.deferUpdate();
                await endGame(gameId, 'quit', i.client);
                collector.stop('quit');
                return;
            }

            if (customId === `lo_hint_${gameId}`) {
                const recommendedMove = getRecommendedMove(currentGame.grid, currentGame.size);
                if (recommendedMove === null) {
                    await i.reply({ content: 'I could not calculate a hint for this board.' });
                    return;
                }
                currentGame.hintsUsed++;
                getStats(userId).hintsUsed++;
                saveStats(userId);
                const row = Math.floor(recommendedMove / currentGame.size) + 1;
                const col = (recommendedMove % currentGame.size) + 1;
                await i.reply({ content: `💡 Try pressing **Row ${row}, Column ${col}**.` });
                return;
            }

            if (customId === `lo_undo_${gameId}`) {
                if (currentGame.undoUsed) {
                    await i.reply({ content: 'Undo can only be used once per game.' });
                    return;
                }
                if (!restorePreviousState(currentGame)) {
                    await i.reply({ content: 'There are no moves to undo.' });
                    return;
                }
                currentGame.undoUsed = true;
                currentGame.processing = false;
                await i.update({ embeds: [createGameEmbed(currentGame)], components: createGameRows(currentGame) });
                return;
            }

            if (customId === `lo_reset_${gameId}`) {
                if (currentGame.resetUsed) {
                    await i.reply({ content: 'Reset can only be used once per game.' });
                    return;
                }
                resetGame(currentGame);
                currentGame.resetUsed = true;
                currentGame.processing = false;
                await i.update({ embeds: [createGameEmbed(currentGame)], components: createGameRows(currentGame) });
                return;
            }

            const prefix = `lo_${gameId}_`;
            if (!customId.startsWith(prefix)) {
                await i.deferUpdate();
                return;
            }
            const index = Number.parseInt(customId.slice(prefix.length), 10);
            if (!Number.isInteger(index) || index < 0 || index >= currentGame.grid.length) {
                await i.reply({ content: 'Invalid move.' });
                return;
            }

            pushHistory(currentGame);
            toggleLight(currentGame.grid, index, currentGame.size);
            currentGame.attempts++;

            if (isSolved(currentGame.grid)) {
                await i.deferUpdate();
                await endGame(gameId, 'win', i.client);
                collector.stop('win');
                return;
            }

            currentGame.processing = false;
            await i.update({ embeds: [createGameEmbed(currentGame)], components: createGameRows(currentGame) });
        } catch (error) {
            console.error('Error processing Lights Out interaction:', error);
            if (!i.replied && !i.deferred) {
                await i.reply({ content: 'An error occurred while processing that move.' });
            }
        } finally {
            const game = games.get(gameId);
            if (game) game.processing = false;
        }
    });

    collector.on('end', async (_collected, reason) => {
        if (reason === 'time') {
            const currentGame = games.get(gameId);
            if (currentGame && currentGame.gameActive) {
                await endGame(gameId, 'timeout', interaction.client);
            }
        }
    });
}

async function handleStats(interaction) {
    return interaction.editReply({ embeds: [createStatsEmbed(interaction.user)] });
}

async function handleLeaderboard(interaction) {
    return interaction.editReply({ embeds: [await createLeaderboardEmbed(interaction.user.id)] });
}

async function handleDaily(interaction) {
    const existingWin = db.prepare(
        'SELECT 1 FROM lights_out_daily_wins WHERE userId = ? AND dateKey = ?'
    ).get(interaction.user.id, getDateKey());
    if (existingWin) {
        return interaction.editReply({
            embeds: [new EmbedBuilder().setColor(0x00d4ff).setTitle('Daily Puzzle Complete')
                .setDescription('You have already completed today’s Lights Out puzzle. Come back tomorrow for a new one.')]
        });
    }
    const existingGame = findActiveGameForUser(interaction.user.id);
    if (existingGame) {
        return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff5577).setTitle('Game Already Active')
            .setDescription('Finish your current Lights Out game before starting another one.')] });
    }
    await startGame(interaction, 'normal', 'daily');
}

const __engineExports = {
    createSolvableGrid,
    solveLightsOut,
    getOptimalMoves,
    getRecommendedMove,
    calculateEfficiency,
    calculateReward,
    getDailySeed,
    toggleLight,
    isSolved,
    countLights,
    data: new SlashCommandBuilder()
        .setName('lightsout')
        .setDescription('Play the classic Lights Out puzzle game')
        .addStringOption(option => option
            .setName('action')
            .setDescription('Leave empty for a normal puzzle')
            .addChoices(
                { name: '🎮 Play — puzzle with a difficulty choice', value: 'play' },
                { name: '📅 Daily — today’s seeded puzzle', value: 'daily' },
                { name: '⚡ Challenge — high-reward puzzle', value: 'challenge' },
                { name: '💡 Hint — hint for your active game', value: 'hint' },
                { name: '↩️ Undo — undo your last move', value: 'undo' },
                { name: '🔄 Reset — reset your active board', value: 'reset' },
                { name: '🚪 Quit — end your active game', value: 'quit' },
                { name: '📊 Stats — your record', value: 'stats' },
                { name: '🏆 Leaderboard — top solvers', value: 'leaderboard' }
            ))
        .addStringOption(option => option.setName('difficulty').setDescription('Play/challenge: choose your difficulty')
            .addChoices(
                { name: '🟢 Easy — 3×3', value: 'easy' },
                { name: '🟡 Normal — 4×4', value: 'normal' },
                { name: '🔴 Hard — 5×5', value: 'hard' }
            )),
    async execute(interaction) {
        try {
            await interaction.deferReply();
            const userId = interaction.user.id;
            const subcommand = interaction.options.getString('action') ?? 'play';

            if (subcommand === 'stats') return handleStats(interaction);
            if (subcommand === 'leaderboard') return handleLeaderboard(interaction);

            // Slash-command hints/undo/reset/quit operate on an active game directly.
            const activeGame = findActiveGameForUser(userId);
            if (subcommand === 'hint' || subcommand === 'undo' || subcommand === 'reset' || subcommand === 'quit') {
                if (!activeGame || activeGame.userId !== userId) {
                    return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff5577).setTitle('No Active Game')
                        .setDescription('You do not have an active Lights Out game.')] });
                }
                if (subcommand === 'quit') {
                    await endGame(activeGame.gameId, 'quit', interaction.client);
                    return interaction.editReply({
                        embeds: [new EmbedBuilder().setColor(0x00d4ff).setTitle('Game Ended')
                            .setDescription('Your Lights Out game has been ended.')]
                    });
                }
                if (subcommand === 'hint') {
                    const move = getRecommendedMove(activeGame.grid, activeGame.size);
                    if (move === null) {
                        return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff5577).setTitle('No Hint Available')
                            .setDescription('I could not calculate a hint for this board.')] });
                    }
                    activeGame.hintsUsed++;
                    getStats(userId).hintsUsed++;
                    saveStats(userId);
                    const row = Math.floor(move / activeGame.size) + 1;
                    const column = (move % activeGame.size) + 1;
                    return interaction.editReply({
                        embeds: [new EmbedBuilder().setColor(0x00d4ff).setTitle('💡 Hint')
                            .setDescription(`Try pressing **Row ${row}, Column ${column}**.`)]
                    });
                }
                if (subcommand === 'undo') {
                    if (activeGame.undoUsed) {
                        return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xffcc66).setTitle('Undo Already Used')
                            .setDescription('Undo can only be used once per game.')] });
                    }
                    if (!restorePreviousState(activeGame)) {
                        return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xffcc66).setTitle('Nothing to Undo')
                            .setDescription('There are no moves to undo.')] });
                    }
                    activeGame.undoUsed = true;
                }
                if (subcommand === 'reset') {
                    if (activeGame.resetUsed) {
                        return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xffcc66).setTitle('Reset Already Used')
                            .setDescription('Reset can only be used once per game.')] });
                    }
                    resetGame(activeGame);
                    activeGame.resetUsed = true;
                }
                const message = await fetchGameMessage(interaction.client, activeGame);
                if (message) {
                    await message.edit({ embeds: [createGameEmbed(activeGame)], components: createGameRows(activeGame) }).catch(() => {});
                }
                return interaction.editReply({
                    embeds: [new EmbedBuilder().setColor(0x00e5a8).setTitle('Lights Out Updated')
                        .setDescription(subcommand === 'undo' ? 'Your last move was undone.' : 'Your board was reset.')]
                });
            }

            if (activeGame) {
                return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff5577).setTitle('Game Already Active')
                    .setDescription('You already have an active Lights Out game. Finish it before starting another.')] });
            }

            const remaining = getRemainingTime(userId, 'lightsout');
            if (remaining > 0) {
                return interaction.editReply({ content: `You can play Lights Out again ${formatRemainingTime(remaining)}.` });
            }

            if (subcommand === 'play') {
                return startGame(interaction, interaction.options.getString('difficulty') ?? 'normal', 'classic');
            }
            if (subcommand === 'daily') return handleDaily(interaction);
            if (subcommand === 'challenge') {
                return startGame(interaction, interaction.options.getString('difficulty') ?? 'normal', 'challenge');
            }
        } catch (error) {
            console.error('Error in Lights Out command:', error);
            const embed = new EmbedBuilder().setColor(0xff5577).setTitle('Error')
                .setDescription('An error occurred while running Lights Out.');
            if (interaction.deferred || interaction.replied) {
                await interaction.editReply({ embeds: [embed], components: [] }).catch(() => {});
            } else {
                await interaction.reply({ embeds: [embed] });
            }
        }
    }
};

return __engineExports;
})();

// ===== merged from commands/mastermind.js (mastermindEngine) =====
const mastermindEngine = (() => {
const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType
} = require('discord.js');
const db = require('../database');
const casino = require('../systems/casino/casinoManager');
const { getUser } = require('../systems/economy/userManager');
const { NEON, panel, kv, neonEmbed, ANSI } = require('../systems/ui/style.js');
const {
    getRemainingTime,
    formatRemainingTime,
    setCooldown
} = require('../systems/economy/cooldownManager');

const DIFFICULTY = {
    // easy is the DEFAULT: 4 colors in 3 slots with 12 tries keeps the opening
    // friendly (24 possible codes) while normal+ stay as the step-up ladder.
    easy: { length: 3, colors: 4, attempts: 12, reward: 300 },
    normal: { length: 4, colors: 6, attempts: 8, reward: 600 },
    hard: { length: 5, colors: 8, attempts: 8, reward: 1000 },
    expert: { length: 6, colors: 8, attempts: 7, reward: 2000 }
};

const COLORS = ['🔴', '🟢', '🔵', '🟡', '🟣', '🟠', '⚫', '⚪'];
const ENTRY_FEE = 25;
const HINT_COST = 100;
const MAX_HINTS = 2;
const SPEEDRUN_TIME_MS = 2 * 60 * 1000;
const GAME_TIME_MS = 10 * 60 * 1000;

const games = new Map();
const activeByUser = new Map();

function createSecret(difficulty, allowDuplicates, seed) {
    const { length, colors } = DIFFICULTY[difficulty];
    const secret = [];
    let state = seed
        ? [...seed].reduce((hash, char) => ((hash * 31 + char.charCodeAt(0)) >>> 0), 7)
        : 0;
    while (secret.length < length) {
        state = seed
            ? ((state * 1664525 + 1013904223) >>> 0)
            : Math.floor(Math.random() * 0xffffffff);
        const color = COLORS[state % colors];
        if (allowDuplicates || !secret.includes(color)) secret.push(color);
    }
    return secret;
}

function evaluateGuess(secret, guess) {
    let correctPosition = 0;
    let correctColor = 0;

    const secretCopy = [...secret];
    const guessCopy = [...guess];

    // Correct position first.
    for (let i = 0; i < secret.length; i++) {
        if (guessCopy[i] === secretCopy[i]) {
            correctPosition++;
            secretCopy[i] = '';
            guessCopy[i] = '';
        }
    }

    // Then correct color in the wrong position.
    for (let i = 0; i < secret.length; i++) {
        if (guessCopy[i] !== '') {
            const index = secretCopy.indexOf(guessCopy[i]);
            if (index !== -1) {
                correctColor++;
                secretCopy[index] = '';
            }
        }
    }

    return { correctPosition, correctColor };
}

function getStats(userId) {
    return db.prepare('SELECT * FROM mastermind_stats WHERE userId = ?').get(userId) || {
        userId, gamesPlayed: 0, gamesWon: 0, losses: 0, timeouts: 0, quits: 0, totalAttempts: 0,
        bestAttempts: null, fastestTimeMs: null, perfectWins: 0, dailyWins: 0, speedrunWins: 0,
        totalRewards: 0, creditsSpent: 0, hintsUsed: 0, currentStreak: 0, bestStreak: 0,
        achievements: '[]'
    };
}

function parseAchievements(stats) {
    try {
        const parsed = JSON.parse(stats.achievements || '[]');
        return Array.isArray(parsed) ? new Set(parsed) : new Set();
    } catch {
        return new Set();
    }
}

function saveStats(userId, updates) {
    db.prepare(`
        INSERT INTO mastermind_stats (userId) VALUES (?)
        ON CONFLICT(userId) DO NOTHING
    `).run(userId);
    const keys = Object.keys(updates);
    if (keys.length === 0) return;
    const assignments = keys.map(key => `${key} = excluded.${key}`).join(', ');
    db.prepare(`
        INSERT INTO mastermind_stats (${['userId', ...keys].join(', ')})
        VALUES (${['?', ...keys].map(() => '?').join(', ')})
        ON CONFLICT(userId) DO UPDATE SET ${assignments}
    `).run(userId, ...keys.map(key => updates[key]));
}

function ensureStats(userId) {
    db.prepare('INSERT OR IGNORE INTO mastermind_stats (userId) VALUES (?)').run(userId);
}

function updateAchievements(userId) {
    const stats = getStats(userId);
    const achievements = parseAchievements(stats);
    if (stats.gamesWon >= 1) achievements.add('First Crack');
    if (stats.gamesWon >= 10) achievements.add('Codebreaker');
    if (stats.gamesWon >= 100) achievements.add('Mastermind');
    if (stats.bestStreak >= 10) achievements.add('Unstoppable');
    if (stats.perfectWins >= 1) achievements.add('Perfect Game');
    if (stats.dailyWins >= 5) achievements.add('Daily Devotee');
    if (stats.speedrunWins >= 1) achievements.add('Speedrunner');
    if (stats.hintsUsed === 0 && stats.gamesWon >= 1) achievements.add('Hintless');
    saveStats(userId, { achievements: JSON.stringify([...achievements]) });
    return achievements;
}

function createButtonRows(game, disabled = false) {
    const gameId = game.gameId;
    const rows = [];

    // Color buttons, five per row, routed through the mm game prefix so the
    // collector on the game message can handle them after fetchGameMessage.
    const colorCount = DIFFICULTY[game.difficulty].colors;
    for (let start = 0; start < colorCount; start += 5) {
        const colorRow = new ActionRowBuilder();
        for (let i = start; i < Math.min(start + 5, colorCount); i++) {
            colorRow.addComponents(
                new ButtonBuilder().setCustomId(`mm:${gameId}:color:${i}`).setLabel(COLORS[i])
                    .setStyle(ButtonStyle.Primary).setDisabled(disabled)
            );
        }
        rows.push(colorRow);
    }

    const actionRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mm:${gameId}:reverse`).setLabel('↩️ Undo').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`mm:${gameId}:clear`).setLabel('🧹 Clear').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`mm:${gameId}:submit`).setLabel('✅ Submit Guess').setStyle(ButtonStyle.Success).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`mm:${gameId}:hint`).setLabel(`💡 Hint (${HINT_COST})`).setStyle(ButtonStyle.Primary).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`mm:${gameId}:quit`).setLabel('🚪 Quit').setStyle(ButtonStyle.Danger).setDisabled(disabled)
    );
    rows.push(actionRow);

    return rows;
}

function buildGameDescription(game) {
    const header = panel(
        `${ANSI.MAGENTA}◈ CODE PROTOCOL${ANSI.RESET}`,
        kv('Code length', `${game.secret.length} colors`),
        kv('Attempts', `${game.attempts}/${game.maxAttempts}`),
        kv('Buffer', game.currentGuess.length ? game.currentGuess.join(' ') : `${ANSI.DIM}empty${ANSI.RESET}`),
        '',
        `${ANSI.DIM}🟢 locked position${ANSI.RESET} ${ANSI.DIM}🟡 wrong slot${ANSI.RESET}`
    );
    // The log must render inside its own ```ansi``` panel — raw ANSI outside
    // a code block shows up in Discord as literal "[0;35m" garbage.
    const logLines = game.guesses.length === 0
        ? [`${ANSI.DIM}no transmissions decoded yet${ANSI.RESET}`]
        : game.guesses.map((g, i) =>
            `${ANSI.DIM}${String(i + 1).padStart(2, '0')}.${ANSI.RESET} ${g.guess.join('')} ${ANSI.GREEN}🟢${g.correctPosition}${ANSI.RESET} ${ANSI.YELLOW}🟡${g.correctColor}${ANSI.RESET}`
        );
    const logPanel = panel(`${ANSI.MAGENTA}◈ DECRYPTION LOG${ANSI.RESET}`, ...logLines);
    const banners = [];
    if (game.daily) banners.push('📅 **Daily Puzzle** — everyone gets the same code today.');
    if (game.speedrun) banners.push('⚡ **Speedrun** — solve within 2 minutes for a bonus reward.');
    return `${banners.join('\n')}${banners.length ? '\n\n' : ''}${header}\n\n${logPanel}`;
}

async function fetchGameMessage(client, game) {
    const channel = await client.channels.fetch(game.channelId).catch(() => null);
    if (!channel || !channel.messages) return null;
    return channel.messages.fetch(game.messageId).catch(() => null);
}

async function updateGameDisplay(gameId, client) {
    const game = games.get(gameId);
    if (!game) return;
    const embed = neonEmbed({
        userId: game.userId,
        title: '🧠 MASTERMIND',
        lines: null,
        description: buildGameDescription(game),
        footer: `NODE ${gameId.slice(-6).toUpperCase()}`
    });
    const message = await fetchGameMessage(client, game);
    if (message) {
        await message.edit({ embeds: [embed], components: createButtonRows(game) }).catch(() => {});
    }
}

async function endGame(gameId, result, client) {
    const game = games.get(gameId);
    if (!game || !game.gameActive) return;
    game.gameActive = false;

    const stats = getStats(game.userId);
    let reward = 0;
    let description = '';

    if (result === 'win') {
        const efficiencyMultiplier = game.attempts <= 2 ? 1.5 : game.attempts <= 4 ? 1.25 : game.attempts >= 7 ? 0.75 : 1;
        const baseReward = Math.max(0, Math.floor(DIFFICULTY[game.difficulty].reward * efficiencyMultiplier));
        const perfectBonus = game.attempts === 1 ? 500 : 0;
        const speedrunBonus = game.speedrun && (Date.now() - game.startedAt) <= SPEEDRUN_TIME_MS ? 250 : 0;
        reward = baseReward + perfectBonus + speedrunBonus;

        const elapsed = Date.now() - game.startedAt;
        const streak = stats.currentStreak + 1;

        stats.gamesPlayed++;
        stats.gamesWon++;
        stats.totalAttempts += game.attempts;
        if (stats.bestAttempts === null || game.attempts < stats.bestAttempts) stats.bestAttempts = game.attempts;
        if (game.speedrun && (stats.fastestTimeMs === null || elapsed < stats.fastestTimeMs)) stats.fastestTimeMs = elapsed;
        if (game.attempts === 1) stats.perfectWins++;
        if (game.daily) stats.dailyWins++;
        if (game.speedrun) stats.speedrunWins++;
        stats.totalRewards += reward;
        stats.creditsSpent += game.fee + game.hintsUsed * HINT_COST;
        stats.hintsUsed += game.hintsUsed;
        stats.currentStreak = streak;
        stats.bestStreak = Math.max(stats.bestStreak, streak);
        saveStats(game.userId, {
            gamesPlayed: stats.gamesPlayed, gamesWon: stats.gamesWon, totalAttempts: stats.totalAttempts,
            bestAttempts: stats.bestAttempts, fastestTimeMs: stats.fastestTimeMs, perfectWins: stats.perfectWins,
            dailyWins: stats.dailyWins, speedrunWins: stats.speedrunWins, totalRewards: stats.totalRewards,
            creditsSpent: stats.creditsSpent, hintsUsed: stats.hintsUsed, currentStreak: stats.currentStreak,
            bestStreak: stats.bestStreak
        });
        updateAchievements(game.userId);

        try {
            casino.creditWallet(game.userId, 'mastermind', reward, 'payout', 'Mastermind win');
        } catch (error) {
            console.error('Mastermind payout failed:', error);
        }

        description = `🎉 You cracked the code! The secret was **${game.secret.join('')}**.\n\n` +
            `🎯 Attempts: **${game.attempts}**\n` +
            `💰 Reward: **🪙${reward.toLocaleString()}**\n` +
            (perfectBonus ? '🏆 **Perfect game bonus!**\n' : '') +
            (speedrunBonus ? '⚡ **Speedrun bonus included!**\n' : '') +
            `🔥 Win streak: **${stats.currentStreak}**`;
    } else {
        stats.gamesPlayed++;
        stats.totalAttempts += game.attempts;
        stats.creditsSpent += game.fee + game.hintsUsed * HINT_COST;
        stats.hintsUsed += game.hintsUsed;
        stats.currentStreak = 0;
        if (result === 'lose') stats.losses++;
        if (result === 'timeout') stats.timeouts++;
        if (result === 'quit') stats.quits++;
        saveStats(game.userId, {
            gamesPlayed: stats.gamesPlayed, totalAttempts: stats.totalAttempts,
            creditsSpent: stats.creditsSpent, hintsUsed: stats.hintsUsed, currentStreak: 0,
            losses: stats.losses, timeouts: stats.timeouts, quits: stats.quits
        });
        updateAchievements(game.userId);

        if (result === 'lose') {
            description = `😢 You ran out of attempts! The secret was **${game.secret.join('')}**. Better luck next time!`;
        } else if (result === 'timeout') {
            description = `⏰ Game timed out! The secret was **${game.secret.join('')}**.`;
        } else {
            description = `🚪 You quit the game. The secret was **${game.secret.join('')}**.`;
        }
    }

    const embed = neonEmbed({
        userId: game.userId,
        title: `🧠 MASTERMIND // ${result === 'win' ? 'CODE CRACKED' : 'RUN TERMINATED'}`,
        color: result === 'win' ? NEON.green : NEON.red,
        lines: null,
        description,
        footer: `NODE ${gameId.slice(-6).toUpperCase()}`
    });

    const message = await fetchGameMessage(client, game);
    if (message) {
        const rows = createButtonRows(game, true);
        await message.edit({ embeds: [embed], components: rows }).catch(() => {});
    }

    games.delete(gameId);
    activeByUser.delete(game.userId);
}

function runCollector(message, game, interaction) {
    const userId = game.userId;
    const collector = message.createMessageComponentCollector({
        componentType: ComponentType.Button,
        time: game.speedrun ? SPEEDRUN_TIME_MS : GAME_TIME_MS
    });

    collector.on('collect', async i => {
        if (i.user.id !== userId) {
            return i.reply({ content: 'This is not your game!' });
        }
        const currentGame = games.get(game.gameId);
        if (!currentGame || !currentGame.gameActive) {
            return i.reply({ content: 'This game has ended.' });
        }

        try {
            if (i.customId.startsWith(`mm:${game.gameId}:color:`)) {
                const colorIndex = Number.parseInt(i.customId.split(':')[3], 10);
                const color = COLORS[colorIndex];
                if (currentGame.currentGuess.length < currentGame.secret.length) {
                    currentGame.currentGuess.push(color);
                }
                await i.deferUpdate();
                await updateGameDisplay(game.gameId, i.client);
            } else if (i.customId === `mm:${game.gameId}:submit`) {
                if (currentGame.currentGuess.length !== currentGame.secret.length) {
                    await i.reply({ content: `You must select exactly ${currentGame.secret.length} colors!` });
                    return;
                }
                await i.deferUpdate();
                const result = evaluateGuess(currentGame.secret, currentGame.currentGuess);
                currentGame.guesses.push({ guess: [...currentGame.currentGuess], ...result });
                currentGame.attempts++;
                currentGame.currentGuess = [];

                if (result.correctPosition === currentGame.secret.length) {
                    await endGame(game.gameId, 'win', i.client);
                    collector.stop('win');
                } else if (currentGame.attempts >= currentGame.maxAttempts) {
                    await endGame(game.gameId, 'lose', i.client);
                    collector.stop('lose');
                } else {
                    await updateGameDisplay(game.gameId, i.client);
                }
            } else if (i.customId === `mm:${game.gameId}:clear`) {
                currentGame.currentGuess = [];
                await i.deferUpdate();
                await updateGameDisplay(game.gameId, i.client);
            } else if (i.customId === `mm:${game.gameId}:reverse`) {
                currentGame.currentGuess.pop();
                await i.deferUpdate();
                await updateGameDisplay(game.gameId, i.client);
            } else if (i.customId === `mm:${game.gameId}:hint`) {
                if (currentGame.hintsUsed >= MAX_HINTS) {
                    await i.reply({ content: `You can use at most ${MAX_HINTS} hints per game.` });
                    return;
                }
                const user = getUser(userId);
                if (user.wallet < HINT_COST) {
                    await i.reply({ content: `You need 🪙${HINT_COST} in your wallet for a hint.` });
                    return;
                }
                casino.debitWallet(userId, 'mastermind', HINT_COST, 'Mastermind hint');
                currentGame.hintsUsed++;
                const position = currentGame.hintsUsed - 1;
                const color = currentGame.secret[position];
                await i.reply({
                    content: `💡 Hint: position ${position + 1} contains ${color}. (−🪙${HINT_COST})` });
                await updateGameDisplay(game.gameId, i.client);
            } else if (i.customId === `mm:${game.gameId}:quit`) {
                await i.deferUpdate();
                await endGame(game.gameId, 'quit', i.client);
                collector.stop('quit');
            }
        } catch (error) {
            console.error('Error processing Mastermind interaction:', error);
            if (!i.replied && !i.deferred) {
                await i.reply({ content: 'Something went wrong processing that action.' });
            }
        }
    });

    collector.on('end', async (_collected, reason) => {
        if (reason === 'time') {
            const currentGame = games.get(game.gameId);
            if (currentGame && currentGame.gameActive) {
                await endGame(game.gameId, 'timeout', interaction.client);
            }
        }
    });

    return collector;
}

async function startGame(interaction, { difficulty, allowDuplicates, daily, speedrun }) {
    const userId = interaction.user.id;

    if (activeByUser.has(userId)) {
        return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff5577).setTitle('Game Already Active')
            .setDescription('Finish your current Mastermind game first.')] });
    }

    const remaining = getRemainingTime(userId, 'mastermind');
    if (remaining > 0) {
        return interaction.editReply({ content: `You can play Mastermind again ${formatRemainingTime(remaining)}.` });
    }

    const user = getUser(userId);
    if (user.wallet < ENTRY_FEE) {
        return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff5577).setTitle('Insufficient Funds')
            .setDescription(`Mastermind requires a 🪙${ENTRY_FEE} entry fee.`)] });
    }
    casino.debitWallet(userId, 'mastermind', ENTRY_FEE, 'Mastermind entry fee');

    ensureStats(userId);

    const gameId = `${userId}-${Date.now()}`;
    const game = {
        gameId,
        userId,
        channelId: interaction.channelId,
        messageId: '',
        secret: createSecret(difficulty, allowDuplicates, daily ? new Date().toISOString().slice(0, 10) : undefined),
        attempts: 0,
        maxAttempts: DIFFICULTY[difficulty].attempts,
        guesses: [],
        currentGuess: [],
        gameActive: true,
        difficulty,
        allowDuplicates,
        daily,
        speedrun,
        fee: ENTRY_FEE,
        startedAt: Date.now(),
        hintsUsed: 0
    };
    activeByUser.set(userId, gameId);

    const embed = neonEmbed({
        userId,
        title: '🧠 MASTERMIND',
        lines: null,
        description: buildGameDescription(game),
        footer: `NODE ${gameId.slice(-6).toUpperCase()}`
    });

    const message = await interaction.editReply({ embeds: [embed], components: createButtonRows(game) });
    game.messageId = message.id;
    games.set(gameId, game);
    setCooldown(userId, 'mastermind');

    runCollector(message, game, interaction);
}

async function showStats(interaction) {
    const userId = interaction.user.id;
    ensureStats(userId);
    const s = getStats(userId);
    const achievements = [...parseAchievements(s)];
    return interaction.editReply({
        embeds: [neonEmbed({
            userId,
            title: '🧠 MASTERMIND // OPERATIVE DOSSIER',
            lines: [
                `${ANSI.MAGENTA}◈ RECORD${ANSI.RESET}`,
                kv('Games', `${s.gamesPlayed}`),
                kv('Wins', `${s.gamesWon}`),
                kv('Losses', `${s.losses} • ${s.timeouts} timed out • ${s.quits} aborted`),
                kv('Best solve', `${s.bestAttempts ?? '—'} attempts`),
                kv('Streak', `${s.currentStreak} (best ${s.bestStreak})`),
                '',
                `${ANSI.MAGENTA}◈ SPECIALTIES${ANSI.RESET}`,
                kv('Perfect games', `${s.perfectWins}`),
                kv('Daily codes', `${s.dailyWins}`),
                kv('Speedruns', `${s.speedrunWins}`),
                kv('Rewards', `🪙${Number(s.totalRewards).toLocaleString()}`),
                kv('Spent', `🪙${Number(s.creditsSpent).toLocaleString()}`),
                '',
                `${ANSI.MAGENTA}◈ ACHIEVEMENTS${ANSI.RESET}`,
                achievements.length
                    ? achievements.map(a => `${ANSI.YELLOW}🏆 ${a}${ANSI.RESET}`).join('\n')
                    : `${ANSI.DIM}no codes cracked yet${ANSI.RESET}`
            ]
        })]
    });
}

async function showLeaderboard(interaction) {
    const rows = db.prepare(
        'SELECT * FROM mastermind_stats WHERE gamesWon > 0 ORDER BY gamesWon DESC, bestAttempts IS NULL, bestAttempts ASC LIMIT 10'
    ).all();
    return interaction.editReply({
        embeds: [neonEmbed({
            userId: interaction.user.id,
            title: '🏆 MASTERMIND // TOP CODEBREAKERS',
            color: NEON.gold,
            lines: rows.length
                ? rows.map((s, i) => `${ANSI.DIM}${String(i + 1).padStart(2, '0')}.${ANSI.RESET} <@${s.userId}> ${ANSI.CYAN}»${ANSI.RESET} ${s.gamesWon} wins (best ${s.bestAttempts ?? '—'})`)
                : [`${ANSI.DIM}no codes cracked yet${ANSI.RESET}`]
        })]
    });
}

async function handleComponent(interaction) {
    const parts = String(interaction.customId || '').split(':');
    if (parts[0] !== 'mm') return;
    const gameId = parts[1];
    const action = parts[2];
    const game = games.get(gameId);

    if (!game || !game.gameActive || game.userId !== interaction.user.id) {
        if (interaction.replied || interaction.deferred) {
            return interaction.editReply({ content: 'This Mastermind game is no longer active.' }).catch(() => {});
        }
        return interaction.reply({ content: 'This Mastermind game is no longer active.', ephemeral: true }).catch(() => {});
    }

    const currentGame = games.get(gameId);
    if (!currentGame) return;

    const rawColorIndex = interaction.customId.split(':')[3];
    const colorIndexRaw = rawColorIndex ? Number.parseInt(rawColorIndex, 10) : NaN;

    if (action === 'color') {
        const color = Number.isInteger(colorIndexRaw) ? COLORS[colorIndexRaw] : null;
        if (!currentGame.gameActive || currentGame.currentGuess.length >= currentGame.secret.length || !color) {
            await updateGameDisplay(gameId, interaction.client);
            return;
        }
        currentGame.currentGuess.push(color);
        await interaction.deferUpdate();
        await updateGameDisplay(gameId, interaction.client);
        return;
    }

    if (action === 'submit') {
        if (!currentGame.gameActive || currentGame.currentGuess.length !== currentGame.secret.length) {
            if (interaction.replied || interaction.deferred) {
                return interaction.editReply({ content: `You must select exactly ${currentGame.secret.length} colors!` }).catch(() => {});
            }
            return interaction.reply({ content: `You must select exactly ${currentGame.secret.length} colors!`, ephemeral: true }).catch(() => {});
        }
        await interaction.deferUpdate();
        const result = evaluateGuess(currentGame.secret, currentGame.currentGuess);
        currentGame.guesses.push({ guess: [...currentGame.currentGuess], ...result });
        currentGame.attempts++;
        currentGame.currentGuess = [];

        if (result.correctPosition === currentGame.secret.length) {
            if (currentGame.gameActive) await endGame(gameId, 'win', interaction.client);
            return;
        }
        if (currentGame.attempts >= currentGame.maxAttempts) {
            if (currentGame.gameActive) await endGame(gameId, 'lose', interaction.client);
            return;
        }
        await updateGameDisplay(gameId, interaction.client);
        return;
    }

    if (action === 'clear') {
        if (!currentGame.gameActive) {
            await updateGameDisplay(gameId, interaction.client);
            return;
        }
        currentGame.currentGuess = [];
        await interaction.deferUpdate();
        await updateGameDisplay(gameId, interaction.client);
        return;
    }

    if (action === 'reverse') {
        if (!currentGame.gameActive || currentGame.currentGuess.length === 0) {
            await updateGameDisplay(gameId, interaction.client);
            return;
        }
        currentGame.currentGuess.pop();
        await interaction.deferUpdate();
        await updateGameDisplay(gameId, interaction.client);
        return;
    }

    if (action === 'hint') {
        if (!currentGame.gameActive || currentGame.hintsUsed >= MAX_HINTS) {
            if (interaction.replied || interaction.deferred) {
                return interaction.editReply({ content: currentGame.hintsUsed >= MAX_HINTS
                    ? `You can use at most ${MAX_HINTS} hints per game.`
                    : 'This Mastermind game is no longer active.' }).catch(() => {});
            }
            return interaction.reply({ content: currentGame.hintsUsed >= MAX_HINTS
                ? `You can use at most ${MAX_HINTS} hints per game.`
                : 'This Mastermind game is no longer active.', ephemeral: true }).catch(() => {});
        }
        const userId = interaction.user.id;
        const user = getUser(userId);
        if (user.wallet < HINT_COST) {
            if (interaction.replied || interaction.deferred) {
                return interaction.editReply({ content: `You need 🪙${HINT_COST} in your wallet for a hint.` });
            }
            return interaction.reply({ content: `You need 🪙${HINT_COST} in your wallet for a hint.`, ephemeral: true }).catch(() => {});
        }
        casino.debitWallet(userId, 'mastermind', HINT_COST, 'Mastermind hint');
        currentGame.hintsUsed++;
        const position = currentGame.hintsUsed - 1;
        const color = currentGame.secret[position];
        await interaction.reply({
            content: `💡 Hint: position ${position + 1} contains ${color}. (−🪙${HINT_COST})`
        });
        await updateGameDisplay(gameId, interaction.client);
        return;
    }

    if (action === 'quit') {
        if (!currentGame.gameActive) {
            await updateGameDisplay(gameId, interaction.client);
            return;
        }
        await interaction.deferUpdate();
        await endGame(gameId, 'quit', interaction.client);
        return;
    }
}

const __engineExports = {
    createSecret,
    evaluateGuess,
    DIFFICULTY,
    COLORS,
    data: new SlashCommandBuilder()
        .setName('mastermind')
        .setDescription('Play the Mastermind code-breaking game')
        .addStringOption(o => o.setName('mode').setDescription('What to do').addChoices(
            { name: 'Play', value: 'play' },
            { name: 'Daily', value: 'daily' },
            { name: 'Speedrun', value: 'speedrun' },
            { name: 'Stats', value: 'stats' },
            { name: 'Leaderboard', value: 'leaderboard' },
            { name: 'Help', value: 'help' }
        ))
        .addStringOption(o => o.setName('difficulty').setDescription('Puzzle difficulty (Easy by default)').addChoices(
            { name: 'Easy — 3 slots, 4 colors (default)', value: 'easy' },
            { name: 'Normal', value: 'normal' },
            { name: 'Hard', value: 'hard' },
            { name: 'Expert', value: 'expert' }
        ))
        .addBooleanOption(o => o.setName('duplicates').setDescription('Allow duplicate colors')),
    handleComponent,
    async execute(interaction) {
        try {
            await interaction.deferReply();
            const mode = interaction.options.getString('mode') ?? 'play';

            if (mode === 'help') {
                return interaction.editReply({
                    embeds: [new EmbedBuilder().setColor(0x00d4ff).setTitle('Mastermind Help').setDescription(
                        'Build a code, then submit it. 🟢 means correct color in the correct position and 🟡 means correct color in the wrong position. ' +
                        'Use Undo or Clear to edit your guess. Difficulty changes code length, colors, attempts, and rewards. ' +
                        `Entry fee: 🪙${ENTRY_FEE}. Hints cost 🪙${HINT_COST} each (max ${MAX_HINTS}).`
                    )]
                });
            }
            if (mode === 'stats') return showStats(interaction);
            if (mode === 'leaderboard') return showLeaderboard(interaction);

            const daily = mode === 'daily';
            const speedrun = mode === 'speedrun';
            // Daily puzzles have a fixed ruleset so everyone solves the same challenge.
            // Daily stays locked to normal (everyone solves the same challenge);
            // casual play defaults to easy so the game opens gentle.
            const difficulty = daily ? 'normal' : interaction.options.getString('difficulty') ?? 'easy';
            const allowDuplicates = daily ? true : interaction.options.getBoolean('duplicates') ?? false;

            return startGame(interaction, { difficulty, allowDuplicates, daily, speedrun });
        } catch (error) {
            console.error('Error in mastermind command:', error);
            const embed = new EmbedBuilder().setColor(0xff5577).setTitle('Error')
                .setDescription('An error occurred while starting the game.');
            if (interaction.deferred || interaction.replied) {
                await interaction.editReply({ embeds: [embed], components: [] }).catch(() => {});
            } else {
                await interaction.reply({ embeds: [embed] });
            }
        }
    }
};

return __engineExports;
})();

// ===== merged from commands/matchpairs.js (matchpairsEngine) =====
const matchpairsEngine = (() => {
const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType
} = require('discord.js');
const db = require('../database');
const casino = require('../systems/casino/casinoManager');
const { NEON, panel, kv, neonEmbed, ANSI } = require('../systems/ui/style.js');
const {
    getRemainingTime,
    formatRemainingTime,
    setCooldown
} = require('../systems/economy/cooldownManager');

const GAME_KEY = 'matchpairs';
const COLLECTOR_TIME = 5 * 60 * 1000;
const MISS_PENALTY_MS = 1000;
// Every wrong pair costs a life; running out ends the grid.
const STARTING_LIVES = 12;
const WIN_REWARD = 500;

// A 4-row × 5-column board fits in one Discord message, leaving the fifth
// ActionRow for controls.
const COLS = 5;
const ROWS = 4;
const CELLS = COLS * ROWS;
const PAIRS = CELLS / 2;

const SYMBOLS = ['🐉', '🌙', '💎', '🔥', '⚡', '❄️', '🌟', '🍀', '🔮', '🧿'];

const games = new Map();

function shuffle(values) {
    const copy = [...values];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

// 20 cells holding 10 shuffled pairs.
function createDeck() {
    return shuffle(SYMBOLS.flatMap(symbol => [symbol, symbol]));
}

// Clearing the grid pays a flat reward regardless of how many moves it took.
function rewardForWin() {
    return WIN_REWARD;
}

function recordStats(userId, won, reward) {
    db.prepare(`
        INSERT INTO mini_game_stats (userId, game, gamesPlayed, gamesWon, creditsEarned, bestPayout)
        VALUES (?, ?, 1, ?, ?, ?)
        ON CONFLICT(userId, game) DO UPDATE SET
            gamesPlayed = gamesPlayed + 1,
            gamesWon = gamesWon + excluded.gamesWon,
            creditsEarned = creditsEarned + excluded.creditsEarned,
            bestPayout = MAX(bestPayout, excluded.bestPayout)
    `).run(userId, GAME_KEY, won ? 1 : 0, reward, reward);
}

function cellButton(state, index) {
    const revealed = state.found.includes(index) || state.open.includes(index);
    const matched = state.found.includes(index);
    return new ButtonBuilder()
        .setCustomId(`mp:${state.id}:${index}`)
        .setLabel(revealed ? state.values[index] : '❔')
        .setStyle(matched ? ButtonStyle.Success : revealed ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(matched || state.ended);
}

// Four rows of five buttons: the complete board stays together in one message.
function boardRows(state) {
    const rows = [];
    for (let row = 0; row < ROWS; row++) {
        rows.push(new ActionRowBuilder().addComponents(
            ...Array.from({ length: COLS }, (_, col) => cellButton(state, row * COLS + col))
        ));
    }
    return rows;
}

// One line per board row so the embed mirrors the four button rows.
function boardLines(state) {
    const lines = [];
    for (let row = 0; row < ROWS; row++) {
        const cells = [];
        for (let col = 0; col < COLS; col++) {
            const index = row * COLS + col;
            cells.push(state.found.includes(index) || state.open.includes(index)
                ? state.values[index]
                : '❔');
        }
        lines.push(cells.join(' '));
    }
    return lines;
}

function hudLines(state, extra = '') {
    const pairsFound = state.found.length / 2;
    return panel(
        `${ANSI.MAGENTA}◈ SECTOR SCAN${ANSI.RESET}`,
        kv('Pairs', `${pairsFound}/${PAIRS}`),
        kv('Lives', `${state.lives}/${STARTING_LIVES}`),
        '',
        `${ANSI.DIM}${'▰'.repeat(pairsFound)}${'▱'.repeat(PAIRS - pairsFound)} signal pairs${ANSI.RESET}`,
        // Win/loss/timeout banners go INSIDE the ```ansi``` panel — raw ANSI
        // in the plain description renders in Discord as "[0;31m" garbage.
        ...(extra ? ['', extra] : [])
    );
}

function gameEmbed(state, extra = '') {
    return new EmbedBuilder()
        .setColor(state.ended ? (state.won ? NEON.green : NEON.red) : NEON.cyan)
        .setTitle('◢ ═══ 🧩 MATCH PAIRS // 4×5 GRID ═══ ◣')
        .setDescription(`${boardLines(state).join('\n')}\n${hudLines(state, extra)}`)
        .setFooter({ text: `NODE ${state.id.slice(-6).toUpperCase()} • MEMORY PROTOCOL` })
        .setTimestamp();
}

function controlRow(state) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mp:${state.id}:resign`).setLabel('🚪 Quit').setStyle(ButtonStyle.Danger)
    );
}

function againRow(state) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mp:${state.id}:again`).setLabel('⟳ NEW GRID').setStyle(ButtonStyle.Primary)
    );
}

async function refresh(message, state, extra = '') {
    await message.edit({
        embeds: [gameEmbed(state, extra)],
        components: state.ended ? [againRow(state)] : [...boardRows(state), controlRow(state)]
    });
}

async function finish(message, state, won) {
    if (state.ended) return;
    state.ended = true;
    state.won = won;
    const reward = won ? rewardForWin() : 0;
    recordStats(state.userId, won, reward);
    if (reward > 0) {
        casino.creditWallet(state.userId, GAME_KEY, reward, 'payout', 'Match Pairs win');
    }
    setCooldown(state.userId, GAME_KEY);
    games.delete(state.id);

    const result = won
        ? `${ANSI.GREEN}${ANSI.BOLD}≫ GRID CLEARED — PAYOUT 🪙${reward.toLocaleString()} <<${ANSI.RESET}`
        : `${ANSI.RED}≫ OUT OF LIVES — SIGNAL LOST${ANSI.RESET}`;
    await refresh(message, state, result);
    state.collectors.forEach(collector => collector.stop('finished'));
}

async function handleCell(message, state, index, interaction) {
    // Acknowledge immediately — edits below go through message.edit.
    await interaction.deferUpdate();
    if (state.ended || state.locked) return;
    if (state.open.includes(index) || state.found.includes(index)) return;

    state.open.push(index);

    if (state.open.length < 2) {
        return refresh(message, state);
    }

    // Second card: lock the board while the pair resolves.
    state.locked = true;
    state.moves++;
    const [first, second] = state.open;
    const matched = state.values[first] === state.values[second];

    if (matched) {
        state.found.push(first, second);
        state.open = [];
        state.locked = false;

        if (state.found.length === CELLS) {
            await refresh(message, state);
            return finish(message, state, true);
        }
        return refresh(message, state);
    }

    // Miss: show both cards briefly, then flip them back.
    await refresh(message, state);
    await new Promise(resolve => setTimeout(resolve, MISS_PENALTY_MS));

    state.open = [];
    state.locked = false;
    state.lives--;
    if (state.lives <= 0) {
        await refresh(message, state);
        return finish(message, state, false);
    }
    return refresh(message, state);
}

function setupCollector(message, state, userId) {
    const collector = message.createMessageComponentCollector({
        componentType: ComponentType.Button, time: COLLECTOR_TIME
    });
    state.collectors = [collector];
    collector.on('collect', async interaction => {
        if (interaction.user.id !== userId) {
            return interaction.reply({ content: 'This is not your grid.' });
        }
        const parts = interaction.customId.split(':');
        const action = parts[2];
        if (action === 'again') {
            if (state.ended) {
                collector.stop('again');
                return startGame(interaction);
            }
            return interaction.deferUpdate();
        }
        if (action === 'resign') {
            if (state.ended) return interaction.deferUpdate();
            await interaction.deferUpdate();
            return finish(message, state, false);
        }
        const index = Number(action);
        if (!Number.isInteger(index)) return interaction.deferUpdate();
        await handleCell(message, state, index, interaction);
    });
    collector.on('end', async (_, reason) => {
        if (reason !== 'time' || state.ended) return;
        state.ended = true;
        setCooldown(state.userId, GAME_KEY);
        games.delete(state.id);
        try {
            await refresh(message, state, `${ANSI.RED}≫ LINK TIMED OUT — SIGNAL LOST${ANSI.RESET}`);
        } catch (error) {
            console.error('Match Pairs timeout render failed:', error);
        }
    });
}

async function startGame(interaction) {
    const userId = interaction.user.id;
    for (const active of games.values()) {
        if (active.userId === userId && !active.ended) {
            return interaction.reply({ content: 'You already have an active Match Pairs grid. Finish it first.' });
        }
    }
    const remaining = getRemainingTime(userId, GAME_KEY);
    if (remaining > 0) {
        return interaction.reply({ content: `You can play Match Pairs again ${formatRemainingTime(remaining)}.` });
    }

    const state = {
        id: `${userId}-${Date.now()}`,
        userId,
        values: createDeck(),
        open: [],
        found: [],
        moves: 0,
        lives: STARTING_LIVES,
        locked: false,
        ended: false,
        won: false,
        collectors: []
    };
    games.set(state.id, state);

    await interaction.reply({
        embeds: [gameEmbed(state)],
        components: [...boardRows(state), controlRow(state)]
    });
    const message = await interaction.fetchReply();

    setupCollector(message, state, userId);
    setCooldown(userId, GAME_KEY);
}

const __engineExports = {
    createDeck,
    rewardForWin,
    PAIRS,
    COLS,
    ROWS,
    boardRows,
    data: new SlashCommandBuilder()
        .setName('matchpairs')
        .setDescription('Match hidden signal pairs on a 4-row × 5-column grid')
        .addStringOption(option => option.setName('mode').setDescription('What to do').addChoices(
            { name: 'Play', value: 'play' },
            { name: 'Stats', value: 'stats' }
        )),
    async execute(interaction) {
        if (interaction.options.getString('mode') === 'stats') {
            const stats = db.prepare('SELECT * FROM mini_game_stats WHERE userId = ? AND game = ?')
                .get(interaction.user.id, GAME_KEY);
            return interaction.reply({
                embeds: [neonEmbed({
                    userId: interaction.user.id,
                    title: '🧩 MATCH PAIRS // PLAYER DOSSIER',
                    lines: stats ? [
                        kv('Games', `${stats.gamesPlayed}`),
                        kv('Wins', `${stats.gamesWon}`),
                        kv('Earned', `🪙${Number(stats.creditsEarned).toLocaleString()}`),
                        kv('Best payout', `🪙${Number(stats.bestPayout).toLocaleString()}`)
                    ] : [`${ANSI.DIM}no grids decoded yet${ANSI.RESET}`]
                })]
            });
        }
        return startGame(interaction);
    }
};

return __engineExports;
})();

// ===== merged from commands/rps.js (rpsEngine) =====
const rpsEngine = (() => {
const { SlashCommandBuilder, ButtonStyle } = require('discord.js');
const { startGame, payout, showStats } = require('../systems/games/gameHelper');
const choices = ['rock', 'paper', 'scissors'];
const __engineExports = {
    data: new SlashCommandBuilder().setName('rps').setDescription('Play rock paper scissors').addStringOption(option => option.setName('mode').setDescription('Play or view stats').addChoices({ name: 'Play', value: 'play' }, { name: 'Stats', value: 'stats' })),
    async execute(interaction) {
        if (interaction.options.getString('mode') === 'stats') return showStats(interaction, 'rps', '✊ RPS Statistics');
        const state = { choice: null, ended: false };
        return startGame(interaction, { initialState: state, key: 'rps', title: '✊ Rock Paper Scissors', description: () => 'Choose your move. Win **🪙300**.', buttons: () => choices.map(c => ({ id: `rps:${c}`, label: c[0].toUpperCase() + c.slice(1), style: ButtonStyle.Primary })), onClick: async ({ button, state: game, message, end }) => {
            const player = button.customId.split(':')[1]; const bot = choices[Math.floor(Math.random() * 3)];
            const win = (player === 'rock' && bot === 'scissors') || (player === 'paper' && bot === 'rock') || (player === 'scissors' && bot === 'paper');
            game.ended = true; end(); await payout(interaction.user.id, 'rps', player === bot ? 100 : win ? 300 : 0, message, `RPS: ${player} vs ${bot}`);
        }});
    }
};

return __engineExports;
})();

// ===== merged from commands/tictactoe.js (tictactoeEngine) =====
const tictactoeEngine = (() => {
const { SlashCommandBuilder, ButtonStyle } = require('discord.js');
const { startGame, payout, showStats } = require('../systems/games/gameHelper');
const __engineExports = { data: new SlashCommandBuilder().setName('tictactoe').setDescription('Play Tic-Tac-Toe against the bot').addStringOption(option => option.setName('mode').setDescription('Play or view stats').addChoices({ name: 'Play', value: 'play' }, { name: 'Stats', value: 'stats' })), async execute(interaction) {
    if (interaction.options.getString('mode') === 'stats') return showStats(interaction, 'tictactoe', '❌ Tic-Tac-Toe Statistics');
    const state = { board: Array(9).fill(''), ended: false };
    const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
    const winner = b => lines.find(([a,c,d]) => b[a] && b[a] === b[c] && b[a] === b[d]);
    const winningMove = b => {
        for (const index of b.map((v, i) => v ? -1 : i).filter(i => i >= 0)) {
            b[index] = 'O';
            if (winner(b)) { b[index] = ''; return index; }
            b[index] = '';
        }
        return null;
    };
    return startGame(interaction, { initialState: state, key: 'tictactoe', title: '❌ Tic-Tac-Toe', description: s => `\`${s.board.map((v, i) => v || `${i + 1}`).slice(0, 3).join(' | ')}\`\n\`${s.board.slice(3, 6).map((v, i) => v || `${i + 4}`).join(' | ')}\`\n\`${s.board.slice(6).map((v, i) => v || `${i + 7}`).join(' | ')}\``, buttons: () => state.board.map((_, i) => ({ id: `ttt:${i}`, label: state.board[i] || `${i + 1}`, style: ButtonStyle.Secondary, disabled: Boolean(state.board[i]) })), onClick: async ({ button, state: game, message, end }) => {
        const i = Number(button.customId.split(':')[1]); if (game.board[i]) return; game.board[i] = 'X';
        if (!winner(game.board) && game.board.includes('')) {
            const move = winningMove(game.board);
            if (move === null) {
                const open = game.board.map((v, n) => v ? -1 : n).filter(n => n >= 0);
                game.board[open.includes(4) ? 4 : open[Math.floor(Math.random() * open.length)]] = 'O';
            }
        }
        const win = winner(game.board); const done = win || !game.board.includes(''); if (done) { const won = win && game.board[win[0]] === 'X'; game.ended = true; end(); await payout(interaction.user.id, 'tictactoe', won ? 500 : 0, message, won ? 'Tic-Tac-Toe win!' : win ? 'Tic-Tac-Toe lost' : 'Tic-Tac-Toe draw'); }
    }});
}};

return __engineExports;
})();

/*
 * Hub engines — merged from the old hidden command files (5dice, hangman,
 * highlow, lightsout, mastermind, matchpairs, rps, tictactoe).
 */
const ENGINES = {
    '5dice': fiveDiceEngine,
    'hangman': hangmanEngine,
    'highlow': highlowEngine,
    'lightsout': lightsoutEngine,
    'mastermind': mastermindEngine,
    'matchpairs': matchpairsEngine,
    'rps': rpsEngine,
    'tictactoe': tictactoeEngine
};

/*
 * 🖥️ TWO LOOKS, ONE HUB — every /games surface reads the player's saved style
 * from /ui-style (or the toggle button in the lounge):
 *   high-tech → `◢ ═══ TITLE ═══ ◣` with a ```ansi terminal panel
 *   normal    → plain embeds with the same information, no terminal dressing
 */
function styledTitle(userId, highTech, normal) {
    return isHighTech(userId) ? neonUI.neonTitle(highTech) : normal;
}

/*
 * 🎮 /games — one slash slot for all eight minigames.
 *
 *   /games                → lounge embed with a game select menu
 *   /games game:5dice …   → power path, straight into the engine with options
 *
 * Each lounge button opens that game's SETUP PANEL embed — its own buttons
 * for every difficulty/mode/preset it supports — plus a "🚀 Custom settings"
 * dialog for the fiddly options and a "◀ Back" button. Clicking any setup
 * button starts the game instantly via the same delegation facade as before:
 *   - reply()        → followUp()      (legal after deferReply/deferUpdate)
 *   - deferReply()   → no-op           (this hub already acknowledged)
 *   - everything else passes straight through (user/options/editReply/…)
 * Engines never read interaction.commandName, so they cannot tell the
 * difference. Engines are lazy-required so the hub only loads one engine
 * per play. All component ids are restart-safe: every click routes through
 * index.js to handleComponent/handleModal — the collectors on the messages
 * only disable stale buttons on timeout.
 */

const GAME_CHOICES = [
    { name: '🎲 5 Dice — roll, keep, and reroll five dice', value: '5dice' },
    { name: '☠️ Hangman — guess the hidden word', value: 'hangman' },
    { name: '📈 High/Low — bet on the next card', value: 'highlow' },
    { name: '💡 Lights Out — switch off every light', value: 'lightsout' },
    { name: '🧠 Mastermind — crack the hidden color code', value: 'mastermind' },
    { name: '🧩 Match Pairs — find all the hidden pairs', value: 'matchpairs' },
    { name: '✊ RPS — rock paper scissors', value: 'rps' },
    { name: '⭕ Tic-Tac-Toe — beat the bot', value: 'tictactoe' },
    { name: '🏆 Tic-Tac-Toe Ladder — rated player-vs-player Elo', value: 'tttladder' }
];

const BTN = {
    primary: ButtonStyle.Primary,
    secondary: ButtonStyle.Secondary,
    success: ButtonStyle.Success,
    danger: ButtonStyle.Danger
};

/*
 * Setup-panel button data per game. `overrides` are injected through the
 * facade so engines read them exactly like slash options. Buttons are
 * grouped into rows; every panel also gets 🚀 Custom settings + ◀ Back.
 */
const GAME_DEFS = {
    '5dice': {
        engine: '5dice',
        emoji: '🎲',
        name: '5 Dice',
        tagline: 'Yahtzee-style — roll, keep what you like, reroll the rest.',
        buttons: [[
            { id: 'play', label: '▶ Play', style: BTN.primary, overrides: {} },
            { id: 'daily', label: '📅 Daily', style: BTN.secondary, overrides: { mode: 'daily' } },
            { id: 'stats', label: '📊 Stats', style: BTN.secondary, overrides: { mode: 'stats' } }
        ]]
    },
    hangman: {
        engine: 'hangman',
        emoji: '☠️',
        name: 'Hangman',
        tagline: 'Guess the hidden word one letter at a time — before the drawing finishes.',
        buttons: [
            [{ id: 'play', label: '▶ Play (medium)', style: BTN.primary, overrides: {} }],
            [
                { id: 'easy', label: '🟢 Easy', style: BTN.secondary, overrides: { difficulty: 'easy' } },
                { id: 'medium', label: '🟡 Medium', style: BTN.secondary, overrides: { difficulty: 'medium' } },
                { id: 'hard', label: '🔴 Hard', style: BTN.secondary, overrides: { difficulty: 'hard' } },
                { id: 'extreme', label: '💀 Extreme', style: BTN.secondary, overrides: { difficulty: 'extreme' } }
            ],
            [
                { id: 'animals', label: '🐾 Animals', style: BTN.secondary, overrides: { category: 'animals' } },
                { id: 'food', label: '🍕 Food', style: BTN.secondary, overrides: { category: 'food' } },
                { id: 'nature', label: '🌿 Nature', style: BTN.secondary, overrides: { category: 'nature' } },
                { id: 'hstats', label: '📊 Stats', style: BTN.secondary, overrides: { mode: 'stats' } }
            ]
        ]
    },
    highlow: {
        engine: 'highlow',
        emoji: '📈',
        name: 'High/Low',
        tagline: 'Will the next card be higher or lower? Bet and ride the streak.',
        buttons: [
            [
                { id: 'safe100', label: '🛡️ Safe · 🪙100', style: BTN.secondary, overrides: { bet: 100, preset: 'safe' } },
                { id: 'classic100', label: '⚖️ Classic · 🪙100', style: BTN.primary, overrides: { bet: 100, preset: 'classic' } },
                { id: 'aggr100', label: '🔥 Aggressive · 🪙100', style: BTN.secondary, overrides: { bet: 100, preset: 'aggressive' } }
            ],
            [
                { id: 'safe500', label: '🛡️ Safe · 🪙500', style: BTN.secondary, overrides: { bet: 500, preset: 'safe' } },
                { id: 'classic500', label: '⚖️ Classic · 🪙500', style: BTN.primary, overrides: { bet: 500, preset: 'classic' } },
                { id: 'aggr500', label: '🔥 Aggressive · 🪙500', style: BTN.secondary, overrides: { bet: 500, preset: 'aggressive' } }
            ],
            [
                { id: 'max', label: '💸 Go big — 🪙1000 aggressive', style: BTN.danger, overrides: { bet: 1000, preset: 'aggressive' } },
                { id: 'pvp', label: '👥 PvP lobby', style: BTN.secondary, overrides: { bet: 100, preset: 'classic', mode: 'pvp' } }
            ]
        ]
    },
    lightsout: {
        engine: 'lightsout',
        emoji: '💡',
        name: 'Lights Out',
        tagline: 'Flip switches until every light is off — every move toggles its neighbours too.',
        buttons: [
            [
                { id: 'play', label: '▶ Play (normal)', style: BTN.primary, overrides: {} },
                { id: 'daily', label: '📅 Daily', style: BTN.secondary, overrides: { action: 'daily' } },
                { id: 'challenge', label: '⚡ Challenge', style: BTN.secondary, overrides: { action: 'challenge' } }
            ],
            [
                { id: 'easy', label: '🟢 Easy 3×3', style: BTN.secondary, overrides: { action: 'play', difficulty: 'easy' } },
                { id: 'normal', label: '🟡 Normal 4×4', style: BTN.secondary, overrides: { action: 'play', difficulty: 'normal' } },
                { id: 'hard', label: '🔴 Hard 5×5', style: BTN.secondary, overrides: { action: 'play', difficulty: 'hard' } }
            ],
            [
                { id: 'hint', label: '💡 Hint', style: BTN.secondary, overrides: { action: 'hint' } },
                { id: 'undo', label: '↩️ Undo', style: BTN.secondary, overrides: { action: 'undo' } },
                { id: 'lstats', label: '📊 Stats', style: BTN.secondary, overrides: { action: 'stats' } },
                { id: 'lboard', label: '🏆 Leaderboard', style: BTN.secondary, overrides: { action: 'leaderboard' } }
            ]
        ]
    },    mastermind: {
        engine: 'mastermind',
        emoji: '🧠',
        name: 'Mastermind',
        tagline: 'Crack the hidden color code — 🟢 right spot, 🟡 right color wrong spot.',
        buttons: [
            [
                { id: 'play', label: '▶ Play (easy)', style: BTN.primary, overrides: {} },
                { id: 'daily', label: '📅 Daily', style: BTN.secondary, overrides: { difficulty: 'normal', mode: 'daily' } },
                { id: 'sr', label: '⚡ Speedrun', style: BTN.secondary, overrides: { difficulty: 'normal', mode: 'speedrun' } }
            ],
            [
                { id: 'easy', label: '🟢 Easy', style: BTN.secondary, overrides: { difficulty: 'easy' } },
                { id: 'normal', label: '🟡 Normal', style: BTN.secondary, overrides: { difficulty: 'normal' } },
                { id: 'hard', label: '🔴 Hard', style: BTN.secondary, overrides: { difficulty: 'hard' } },
                { id: 'expert', label: '💀 Expert', style: BTN.secondary, overrides: { difficulty: 'expert' } }
            ],
            [
                { id: 'dupes-on', label: '🎭 Duplicates ON', style: BTN.secondary, overrides: { difficulty: 'hard', duplicates: true } },
                { id: 'dupes-off', label: '🎭 Duplicates OFF', style: BTN.secondary, overrides: { difficulty: 'hard', duplicates: false } }
            ],
            [
                { id: 'mstats', label: '📊 Stats', style: BTN.secondary, overrides: { mode: 'stats' } },
                { id: 'mboard', label: '🏆 Leaderboard', style: BTN.secondary, overrides: { mode: 'leaderboard' } },
                { id: 'mhelp', label: '❓ Help', style: BTN.secondary, overrides: { mode: 'help' } }
            ]
        ]
    },
    matchpairs: {
        engine: 'matchpairs',
        emoji: '🧩',
        name: 'Match Pairs',
        tagline: 'Flip tiles on a 5×4 grid and remember where every signal hides.',
        buttons: [[
            { id: 'play', label: '▶ Play', style: BTN.primary, overrides: {} },
            { id: 'mstats', label: '📊 Stats', style: BTN.secondary, overrides: { mode: 'stats' } }
        ]]
    },
    rps: {
        engine: 'rps',
        emoji: '✊',
        name: 'RPS',
        tagline: 'Quickfire rock paper scissors against the bot.',
        buttons: [[
            { id: 'play', label: '▶ Play', style: BTN.primary, overrides: {} },
            { id: 'rstats', label: '📊 Stats', style: BTN.secondary, overrides: { mode: 'stats' } }
        ]]
    },
    tictactoe: {
        engine: 'tictactoe',
        emoji: '⭕',
        name: 'Tic-Tac-Toe',
        tagline: 'The classic three-in-a-row — outsmart the bot.',
        buttons: [[
            { id: 'play', label: '▶ Play', style: BTN.primary, overrides: {} },
            { id: 'tstats', label: '📊 Stats', style: BTN.secondary, overrides: { mode: 'stats' } }
        ]]
    }
};

const HIGHLOW_BET_MAX = 1000;

/*
 * Difficulty alias guard — the hub's shared difficulty option is a superset
 * (easy/medium/normal/hard/extreme), but the engines disagree on their
 * ladders: mastermind + lightsout use "normal" (no medium/extreme), hangman
 * uses "medium" (no normal). Crossing the ladders used to crash the engines
 * with `DIFFICULTY[...]` undefined, so remap crossed values here.
 */
const DIFFICULTY_ALIASES = {
    mastermind: { medium: 'normal', extreme: 'hard' },
    lightsout: { medium: 'normal', extreme: 'hard' },
    hangman: { normal: 'medium' }
};

function effectiveDifficulty(game, difficulty) {
    return (difficulty && DIFFICULTY_ALIASES[game]?.[difficulty]) || difficulty;
}

/*
 * Delegation facade — see the header comment. Getters for deferred/replied
 * so engine error paths observe the REAL interaction state. optionOverrides
 * let setup buttons inject defaults (High/Low quick buttons carry their bet).
 * getUser() is stubbed for engines that lazily ensure an account.
 * Modal submits (games:cfgmodal) arrive WITHOUT an `options` payload on the
 * real interaction, so every getter guards for its absence instead of
 * throwing `Cannot read properties of undefined (reading 'getString')`.
 */
const FRESH_OPTIONS_FALLBACK = {
    getString: () => null,
    getInteger: () => null,
    getBoolean: () => null,
    getUser: () => null
};

function facadeFor(interaction, optionOverrides = {}) {
    // Real slash interactions carry `.options`; modal submits may not.
    const realOptions = interaction.options || FRESH_OPTIONS_FALLBACK;
    const optionsApi = {
        getString: name => (name in optionOverrides ? optionOverrides[name] : realOptions.getString(name)),
        getInteger: name => (name in optionOverrides ? optionOverrides[name] : realOptions.getInteger(name)),
        getBoolean: name => (name in optionOverrides ? optionOverrides[name] : realOptions.getBoolean(name)),
        getUser: name => (name in optionOverrides ? optionOverrides[name] : realOptions.getUser(name))
    };
    return {
        user: interaction.user,
        member: interaction.member,
        guild: interaction.guild,
        client: interaction.client,
        channel: interaction.channel,
        channelId: interaction.channelId,
        options: optionsApi,
        customId: interaction.customId,
        get deferred() { return interaction.deferred; },
        get replied() { return interaction.replied; },
        // This hub already acknowledged before the engine runs.
        deferReply: async () => {},
        // A fresh reply is impossible after an ack — followUp instead.
        reply: (...args) => interaction.followUp(...args),
        fetchReply: (...args) => interaction.fetchReply(...args),
        editReply: (...args) => interaction.editReply(...args),
        followUp: (...args) => interaction.followUp(...args),
        deferUpdate: (...args) => interaction.deferUpdate(...args),
        update: (...args) => interaction.update(...args)
    };
}

/* ---------- Lounge + panel rendering ---------- */

function loungeEmbed(user) {
    const gamesList = Object.values(GAME_DEFS);
    const { RESET, BOLD, DIM, MAGENTA, YELLOW } = neonUI.ANSI;

    const techLines = [
        `${MAGENTA}◈ GAME LOUNGE${RESET}`,
        '',
        ...gamesList.map(g => `${g.emoji} ${BOLD}${g.name}${RESET} — ${g.tagline}`),
        '',
        `🏆 ${BOLD}TIC-TAC-TOE LADDER${RESET} — rated player-vs-player Elo.`,
        `${DIM}Select a game below to open its setup panel.${RESET}`
    ];

    const plainLines = [
        '**Pick a game from the menu below** to open its setup panel. Choose a difficulty, mode, or wager there, or open **Custom settings**.',
        '',
        ...gamesList.map(g => `${g.emoji} **${g.name}** — ${g.tagline}`),
        '',
        '🏆 **Tic-Tac-Toe Ladder** — rated player-vs-player matches with Elo ratings.',
        'Prefer slash options? `/games game:Hangman difficulty:hard` starts directly. A bare `/games` opens this menu.'
    ];

    return neonUI.neonEmbed({
        userId: user?.id,
        title: 'GAME LOUNGE',
        normalTitle: '🎮 Game Lounge',
        lines: techLines,
        normalLines: plainLines,
        color: neonUI.NEON.cyan,
        footer: `${user.tag ?? user.username ?? 'Player'} • interactive game menu`
    });
}

function buildLoungeRows(user) {
    const gameMenu = new StringSelectMenuBuilder()
        .setCustomId('games:select')
        .setPlaceholder('Choose a game to see its options…')
        .addOptions(Object.entries(GAME_DEFS).map(([id, game]) => ({
            label: game.name,
            description: game.tagline.slice(0, 100),
            value: id,
            emoji: game.emoji
        })));
    const ladderButton = new ButtonBuilder()
        .setCustomId('games:ladder')
        .setLabel('Tic-Tac-Toe Ladder')
        .setEmoji('🏆')
        .setStyle(ButtonStyle.Success);
    // One click swaps between the high-tech terminal panel and the plain
    // layout — no trip to /ui-style needed.
    const styleButton = new ButtonBuilder()
        .setCustomId('games:style')
        .setLabel(isHighTech(user?.id) ? 'Switch to normal UI' : 'Switch to high-tech UI')
        .setEmoji('🖥️')
        .setStyle(ButtonStyle.Secondary);
    return [
        new ActionRowBuilder().addComponents(gameMenu),
        new ActionRowBuilder().addComponents(ladderButton, styleButton)
    ];
}

function disabledRows(rows) {
    return rows.map(row => new ActionRowBuilder().addComponents(row.components.map(component => {
        const data = typeof component.toJSON === 'function' ? component.toJSON() : component;
        return data.type === 3
            ? StringSelectMenuBuilder.from(data).setDisabled(true)                : ButtonBuilder.from(data).setDisabled(true);

    })));
}

function disabledLoungeRows() {
    return disabledRows(buildLoungeRows());
}

function gamePanelEmbed(game, user) {
    const def = GAME_DEFS[game];
    const { RESET, BOLD, DIM, CYAN } = neonUI.ANSI;
    const tips = [
        'Setting buttons start the game instantly — anything you do not pick falls back to the game default.',
        'No slash inputs are needed — the buttons cover everything.',
        'Custom settings opens a dialog for the fiddly options.',
        'Back to lounge returns to the game list.'
    ];
    const extra = game === 'highlow'
        ? 'High/Low quick buttons start at their shown bet; open the dialog for any wager 10-1000.'
        : null;

    const techLines = [
        `${CYAN}${BOLD}${def.emoji} ${def.name.toUpperCase()}${RESET}`,
        `${DIM}${def.tagline}${RESET}`,
        '',
        ...tips.map(tip => `${CYAN}›${RESET} ${tip}`),
        ...(extra ? ['', `${DIM}${extra}${RESET}`] : [])
    ];
    const plainLines = [
        `${def.tagline}`,
        '',
        ...tips.map(tip => `• ${tip}`),
        ...(extra ? ['', `📈 ${extra}`] : [])
    ];

    return neonUI.neonEmbed({
        userId: user?.id,
        title: `${def.name.toUpperCase()} SETUP`,
        normalTitle: `${def.emoji} ${def.name} — Setup`,
        lines: techLines,
        normalLines: plainLines,
        color: neonUI.NEON.cyan,
        footer: `${user.tag ?? user.username ?? 'Player'} • panels stay live across restarts`
    });
}

function buildPanelRows(game) {
    const def = GAME_DEFS[game];
    const rows = def.buttons.map(group => new ActionRowBuilder().addComponents(group.map(btn =>
        new ButtonBuilder().setCustomId(`games:go:${game}:${btn.id}`).setLabel(btn.label).setStyle(btn.style))));
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`games:cfg:${game}`).setLabel('🚀 Custom settings').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`games:back:${game}`).setLabel('◀ Back to lounge').setStyle(ButtonStyle.Secondary)
    ));
    return rows;
}

/* ---------- Launch plumbing ---------- */

async function startGame(interaction, game, overrides = {}) {
    const def = GAME_DEFS[game];
    if (!def) return interaction.deferUpdate().catch(() => {});
    await interaction.deferUpdate().catch(() => {});
    const effective = { ...overrides };
    if (game === 'highlow' && effective.bet == null) effective.bet = 100;
    if (effective.difficulty) effective.difficulty = effectiveDifficulty(game, effective.difficulty);
    // Lazy require so the hub only loads one engine per play.
    const engine = ENGINES[game];
    await engine.execute(facadeFor(interaction, effective));
}

function showConfigModal(interaction, game) {
    const def = GAME_DEFS[game];
    const modal = new ModalBuilder()
        .setCustomId(`games:cfgmodal:${game}`)
        .setTitle(`${def.name} — settings`.slice(0, 45));
    const field = (id, label, required = false, maxLength = 32) =>
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId(id).setLabel(label)
                .setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(maxLength));

    if (game === 'highlow') modal.addComponents(field('bet', 'Bet (10-1000)', true, 4));
    if (game === 'hangman') {
        modal.addComponents(field('difficulty', 'Difficulty: easy/medium/hard/extreme', false, 12));
        modal.addComponents(field('category', 'Category: general/animals/food/nature', false, 12));
    }
    if (game === 'lightsout') modal.addComponents(field('difficulty', 'Difficulty: easy/normal/hard', false, 12));
    if (game === 'mastermind') {
        modal.addComponents(field('difficulty', 'Difficulty: easy/normal/hard/expert', false, 12));
        modal.addComponents(field('duplicates', 'Duplicates: yes / no', false, 3));
        modal.addComponents(field('mode', 'Mode: play/daily/speedrun/stats/leaderboard/help', false, 32));
        modal.addComponents(field('dailycode', 'Daily code override (optional)', false, 128));
    }
    if (game === '5dice') modal.addComponents(field('mode', 'Mode: play/daily/stats', false, 12));
    if (game === 'matchpairs' || game === 'rps' || game === 'tictactoe') {
        modal.addComponents(field('mode', 'Mode: play/stats', false, 12));
    }
    return interaction.showModal(modal);
}

async function handleModal(interaction) {
    const [, verb, game] = interaction.customId.split(':');
    if (verb !== 'cfgmodal' || !GAME_DEFS[game]) {
        return interaction.reply({ content: '❌ Unknown setup dialog.', ephemeral: true }).catch(() => {});
    }
    const overrides = {};
    const get = id => {
        try { return interaction.fields.getTextInputValue(id)?.trim() || ''; }
        catch { return ''; }
    };
    const betRaw = get('bet');
    if (betRaw) {
        const bet = Number(betRaw);
        if (Number.isFinite(bet) && bet > 0) overrides.bet = Math.max(10, Math.min(HIGHLOW_BET_MAX, Math.floor(bet)));
    }
    const difficulty = get('difficulty').toLowerCase();
    if (['easy', 'medium', 'normal', 'hard', 'extreme', 'expert'].includes(difficulty)) overrides.difficulty = difficulty;
    const category = get('category').toLowerCase();
    if (['general', 'animals', 'food', 'nature'].includes(category)) {
        overrides.category = category;
    }
    const mode = get('mode').toLowerCase();
    if (['play', 'daily', 'speedrun', 'stats', 'solo', 'pvp'].includes(mode)) overrides.mode = mode;
    const dupes = get('duplicates').toLowerCase();
    if (['yes', 'y', 'true', 'on', '1'].includes(dupes)) overrides.duplicates = true;
    if (['no', 'n', 'false', 'off', '0'].includes(dupes)) overrides.duplicates = false;
    if (overrides.difficulty) overrides.difficulty = effectiveDifficulty(game, overrides.difficulty);

    await interaction.deferReply();
    const engine = ENGINES[game];
    return engine.execute(facadeFor(interaction, overrides));
}

/* ---------- Fresh /games (no game argument) — the lounge panel ---------- */

async function runLounge(interaction) {
    const embed = loungeEmbed(interaction.user);
    const rows = buildLoungeRows(interaction.user);

    /*
     * Same pattern as the /mining hub: the collector exists ONLY to disable
     * the buttons when it expires — ALL actual clicks route through index.js
     * to handleComponent below, so the panel survives bot restarts and a
     * click can never be handled twice.
     */
    await interaction.reply({ embeds: [embed], components: rows });
    const message = await interaction.fetchReply();
    const collector = message.createMessageComponentCollector({
        componentType: ComponentType.Button,
        time: 15 * 60 * 1000
    });

    collector.on('end', async () => {
        try {
            // A menu click can replace the lounge with a setup panel. Disable
            // whichever controls are actually visible, rather than restoring a
            // stale disabled lounge over the user's current view.
            await message.edit({ components: disabledRows(message.components) });
        } catch (error) {
            if (error?.code !== 10008) console.error('Unable to close game lounge:', error);
        }
    });
}

function buildGamesData() {
    return new SlashCommandBuilder()
        .setName('games')
        .setDescription('All minigames: 5dice · hangman · highlow · lightsout · mastermind · matchpairs · rps · tictactoe')
        .addStringOption(opt => opt
            .setName('game')
            .setDescription('Which game to play (leave empty for the lounge panels)')
            .setRequired(false)
            .addChoices(...GAME_CHOICES))
        .addIntegerOption(opt => opt
            .setName('bet')
            .setDescription('High/Low only: amount to wager (10-1000)')
            .setMinValue(10)
            .setMaxValue(1000))
        .addStringOption(opt => opt
            .setName('category')
            .setDescription('Hangman only: word category')
            .addChoices(
                { name: '📚 General', value: 'general' },
                { name: '🐾 Animals', value: 'animals' },
                { name: '🍕 Food', value: 'food' },
                { name: '🌿 Nature', value: 'nature' }
            ))
        .addStringOption(opt => opt
            .setName('difficulty')
            .setDescription('Hangman/Lights Out/Mastermind: difficulty')
            .addChoices(
                { name: 'Easy', value: 'easy' },
                { name: 'Normal', value: 'normal' },
                { name: 'Medium', value: 'medium' },
                { name: 'Hard', value: 'hard' },
                { name: 'Extreme', value: 'extreme' }
            ))
        .addStringOption(opt => opt
            .setName('preset')
            .setDescription('High/Low only: game preset')
            .addChoices(
                { name: 'Safe', value: 'safe' },
                { name: 'Classic', value: 'classic' },
                { name: 'Aggressive', value: 'aggressive' }
            ))
        .addStringOption(opt => opt
            .setName('mode')
            .setDescription('Mode — per game: Play/Daily/Speedrun/Stats or Solo/PvP (High/Low)')
            .addChoices(
                { name: 'Play', value: 'play' },
                { name: 'Daily', value: 'daily' },
                { name: 'Speedrun', value: 'speedrun' },
                { name: 'Stats', value: 'stats' },
                { name: 'Solo', value: 'solo' },
                { name: 'PvP', value: 'pvp' }
            ))
        .addStringOption(opt => opt
            .setName('action')
            .setDescription('Lights Out only: what to do')
            .addChoices(
                { name: '🎮 Play — puzzle with a difficulty choice', value: 'play' },
                { name: '📅 Daily — today’s seeded puzzle', value: 'daily' },
                { name: '⚡ Challenge — high-reward puzzle', value: 'challenge' },
                { name: '💡 Hint — hint for your active game', value: 'hint' },
                { name: '↩️ Undo — undo your last move', value: 'undo' },
                { name: '🔄 Reset — reset your active board', value: 'reset' },
                { name: '🚪 Quit — end your active game', value: 'quit' },
                { name: '📊 Stats — your record', value: 'stats' },
                { name: '🏆 Leaderboard — top solvers', value: 'leaderboard' }
            ))
        .addBooleanOption(opt => opt
            .setName('duplicates')
            .setDescription('Mastermind only: allow duplicate colors'))
        .addUserOption(opt => opt
            .setName('opponent')
            .setDescription('Tic-Tac-Toe Ladder only: who to challenge to a rated match'));
}

/* ---------- 🏆 Tic-Tac-Toe Elo ladder (player vs player) ---------- */
/*
 * The vs-bot game above is untouched; this is the RANKED side of
 * Tic-Tac-Toe — two players, one board, Elo on the line.
 *
 * EVERYTHING IS DURABLE. A pending invite and a live match are rows in
 * bot_meta (ttt:challenge:<challengerId> and ttt:match:<matchKey>) instead of
 * in-memory collectors, for two reasons that both matter here:
 *   1. this bot restarts, and a collector dies with the process;
 *   2. BOTH players click the SAME message, so a collector created from one
 *      player's interaction could never serve the other player's clicks.
 * Rows are deleted as soon as they are consumed, and anything older than its
 * TTL is refused with a friendly message rather than throwing.
 */
const LADDER_GAME = 'tttladder';
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const BOARD_LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

function metaGet(key) {
    const row = db.prepare('SELECT value FROM bot_meta WHERE key = ?').get(key);
    return row ? row.value : null;
}

function metaSet(key, value) {
    db.prepare(`
        INSERT INTO bot_meta (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, String(value));
}

function metaDel(key) {
    db.prepare('DELETE FROM bot_meta WHERE key = ?').run(key);
}

/* Cosmetic titles are another slice of this batch — never let them break the ladder. */
function titleTagFor(userId) {
    try {
        const titles = require('../systems/economy/titleManager');
        if (titles && typeof titles.formatTitleTag === 'function') return titles.formatTitleTag(userId) || null;
        return null;
    } catch (error) {
        return null;
    }
}

function markCell(value) {
    if (value === 'X') return '❌';
    if (value === 'O') return '⭕';
    return '⬜';
}

function boardText(board) {
    return [board.slice(0, 3), board.slice(3, 6), board.slice(6, 9)]
        .map(row => row.map(markCell).join(' '))
        .join('\n');
}

function winnerMark(board) {
    for (const line of BOARD_LINES) {
        const [a, b, c] = line;
        if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
    }
    return null;
}

function turnPlayerId(match) {
    return match.turn === 'X' ? String(match.x) : String(match.o);
}

function matchRows(matchKey, board) {
    const cells = board.map((value, index) => new ButtonBuilder()
        .setCustomId(`ttt:move:${matchKey}:${index}`)
        .setLabel(value ? value : String(index + 1))
        .setStyle(value === 'X' ? ButtonStyle.Danger : value === 'O' ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(Boolean(value)));
    return [
        new ActionRowBuilder().addComponents(cells.slice(0, 3)),
        new ActionRowBuilder().addComponents(cells.slice(3, 6)),
        new ActionRowBuilder().addComponents(cells.slice(6, 9))
    ];
}

function ladderRows() {
    return [
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('ttt:challenge').setLabel('Challenge a player').setEmoji('⚔️').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('ttt:refresh').setLabel('Refresh').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('games:open:tictactoe').setLabel('Play the bot').setEmoji('🤖').setStyle(ButtonStyle.Primary)
        ),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('games:back:tictactoe').setLabel('Back to lounge').setEmoji('◀').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('ttt:close').setLabel('Close').setEmoji('✖').setStyle(ButtonStyle.Danger)
        )
    ];
}

function ladderPanelPayload(userId) {
    const record = tttElo.getRecord(userId) || {};
    const rank = tttElo.getRank(userId);
    const ladder = tttElo.getLadder(10);
    const history = tttElo.getMatchHistory(userId, 5);
    const promotion = tttElo.getPromotions(1)[0] || null;
    const tag = titleTagFor(userId);

    const ladderLines = ladder.length
        ? ladder.map(entry => {
            const medal = entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : '#' + entry.rank;
            const entryTag = titleTagFor(entry.userId);
            const streak = Number(entry.streak) > 1 ? ' 🔥' + entry.streak : '';
            return medal + ' <@' + entry.userId + '> — **' + entry.elo + '** Elo (' +
                entry.wins + 'W/' + entry.losses + 'L/' + entry.draws + 'D)' + streak +
                (entryTag ? ' ' + entryTag : '');
        }).join('\n')
        : '_Nobody has a rated match yet — challenge someone to open the ladder._';

    const historyLines = history.length
        ? history.map(match => {
            const isChallenger = String(match.challengerId) === String(userId);
            const opponentId = isChallenger ? match.opponentId : match.challengerId;
            const delta = Number(isChallenger ? match.challengerDelta : match.opponentDelta) || 0;
            const verdict = !match.winnerId
                ? '🤝 drew with'
                : String(match.winnerId) === String(userId) ? '✅ beat' : '❌ lost to';
            return verdict + ' <@' + opponentId + '> — ' + (delta >= 0 ? '+' : '') + delta + ' Elo';
        }).join('\n')
        : '_No rated matches played yet._';

    const promotionLine = promotion
        ? '👑 Last weekly promotion: <@' + promotion.userId + '> — **' + promotion.elo + '** Elo (week ' + promotion.weekKey + ')'
        : '👑 No weekly promotion has been awarded yet.';

    const embed = new EmbedBuilder()
        .setColor(0xa855f7)
        .setTitle(styledTitle(userId, 'TIC-TAC-TOE ELO LADDER', '🏆 Tic-Tac-Toe Ladder'))
        .setDescription([
            '**Your rating:** **' + (Number(record.elo) || tttElo.START_ELO) + '** Elo' +
                (rank ? ' · rank **#' + rank + '**' : '') + (tag ? ' · ' + tag : ''),
            '**Record:** ' + (Number(record.wins) || 0) + 'W / ' + (Number(record.losses) || 0) + 'L / ' +
                (Number(record.draws) || 0) + 'D · current streak **' + (Number(record.streak) || 0) +
                '** · best **' + (Number(record.bestStreak) || 0) + '**',
            '_Start rating ' + tttElo.START_ELO + ' · K-factor ' + tttElo.K + ' · a draw only moves each side half._',
            '',
            '**🥇 TOP 10**',
            ladderLines,
            '',
            '**📜 YOUR RECENT MATCHES**',
            historyLines,
            '',
            promotionLine
        ].join('\n').slice(0, 3900))
        .setFooter({ text: 'Challenge a player below — the board appears the moment they accept' })
        .setTimestamp();

    return { embeds: [embed], components: ladderRows() };
}

/* ---------- durable invites ---------- */
function challengeKey(challengerId) {
    return 'ttt:challenge:' + challengerId;
}

function createChallenge(challengerId, opponentId, channelId) {
    metaSet(challengeKey(challengerId), JSON.stringify({
        opponentId: String(opponentId),
        channelId: channelId || null,
        expiresAt: Date.now() + CHALLENGE_TTL_MS
    }));
}

function readChallenge(challengerId) {
    const raw = metaGet(challengeKey(challengerId));
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.opponentId) return null;
        if (Number(parsed.expiresAt) < Date.now()) {
            metaDel(challengeKey(challengerId));
            return null;
        }
        return parsed;
    } catch (error) {
        return null;
    }
}

function clearChallenge(challengerId) {
    metaDel(challengeKey(challengerId));
}

function challengePayload(challengerId, opponentId) {
    const embed = new EmbedBuilder()
        .setColor(0x00d4ff)
        .setTitle(styledTitle(challengerId, 'RANKED TIC-TAC-TOE CHALLENGE', '⚔️ Ranked Tic-Tac-Toe Challenge'))
        .setDescription([
            '<@' + challengerId + '> has challenged <@' + opponentId + '> to a **rated** match.',
            '',
            '**' + Number(tttElo.getElo(challengerId)) + '** Elo vs **' + Number(tttElo.getElo(opponentId)) + '** Elo',
            'A win moves the rating hard; a draw moves both sides only half.',
            '',
            '<@' + opponentId + '> — hit **Accept** to open the board. The invite expires in 10 minutes.'
        ].join('\n'))
        .setFooter({ text: 'NEON GRID LEAGUE' })
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ttt:accept:' + challengerId).setLabel('Accept').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('ttt:decline:' + challengerId).setLabel('Decline').setEmoji('❌').setStyle(ButtonStyle.Danger)
    );

    return { embeds: [embed], components: [row] };
}

/* ---------- durable matches ---------- */
function matchKey(matchKeyValue) {
    return 'ttt:match:' + matchKeyValue;
}

function newMatchKey() {
    return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}

function createMatch(challengerId, opponentId) {
    const key = newMatchKey();
    const match = {
        x: String(challengerId),
        o: String(opponentId),
        challengerId: String(challengerId),
        opponentId: String(opponentId),
        board: Array(9).fill(''),
        turn: 'X',
        status: 'live',
        createdAt: Date.now()
    };
    metaSet(matchKey(key), JSON.stringify(match));
    return { matchKey: key, match };
}

function readMatch(key) {
    const raw = metaGet(matchKey(key));
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.board) || parsed.board.length !== 9) return null;
        return parsed;
    } catch (error) {
        return null;
    }
}

function writeMatch(key, match) {
    metaSet(matchKey(key), JSON.stringify(match));
}

function clearMatch(key) {
    metaDel(matchKey(key));
}

function matchPayload(key, match, note) {
    const xId = String(match.x);
    const oId = String(match.o);
    const current = turnPlayerId(match);
    const embed = new EmbedBuilder()
        .setColor(0x00d4ff)
        .setTitle(styledTitle(String(match.x), 'RANKED TIC-TAC-TOE', '⭕ Ranked Tic-Tac-Toe'))
        .setDescription([
            boardText(match.board),
            '',
            '❌ <@' + xId + '> — **' + Number(tttElo.getElo(xId)) + '** Elo',
            '⭕ <@' + oId + '> — **' + Number(tttElo.getElo(oId)) + '** Elo',
            '',
            '🎯 <@' + current + '> to move — playing **' + match.turn + '**'
        ].join('\n'))
        .setFooter({ text: 'Only the player whose turn it is can move' })
        .setTimestamp();
    if (note) embed.addFields({ name: 'ℹ️ Match', value: note });
    return { embeds: [embed], components: matchRows(key, match.board) };
}

function resultPayload(match, elo) {
    const xId = String(match.x);
    const oId = String(match.o);
    const winnerId = elo.outcome === 'challenger' ? xId : elo.outcome === 'opponent' ? oId : null;
    const isDraw = !winnerId;
    const embed = new EmbedBuilder()
        .setColor(isDraw ? 0xffd166 : 0x00e5a8)
        .setTitle(isDraw ? '🤝 RANKED MATCH — DRAW' : '🏆 RANKED MATCH — VICTORY')
        .setDescription([
            boardText(match.board),
            '',
            '❌ <@' + xId + '> — **' + elo.challengerElo + '** Elo (' + (elo.challengerDelta >= 0 ? '+' : '') + elo.challengerDelta + ')',
            '⭕ <@' + oId + '> — **' + elo.opponentElo + '** Elo (' + (elo.opponentDelta >= 0 ? '+' : '') + elo.opponentDelta + ')',
            '',
            isDraw ? 'Both players keep half the move — no rating was farmed.' : '<@' + winnerId + '> takes the rating.'
        ].join('\n'))
        .setFooter({ text: 'NEON GRID LEAGUE' })
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ttt:rematch:' + xId + ':' + oId).setLabel('Rematch').setEmoji('🔁').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('games:ladder').setLabel('Back to ladder').setEmoji('🏆').setStyle(ButtonStyle.Primary)
    );
    return { embeds: [embed], components: [row] };
}

/* ---------- ladder component router ---------- */
async function handleLadderComponent(interaction) {
    const parts = String(interaction.customId || '').split(':');
    const verb = parts[0] === 'games' ? 'panel' : (parts[1] || 'panel');
    const userId = String(interaction.user.id);

    if (verb === 'panel' || verb === 'refresh' || verb === 'ladder') {
        return interaction.update(ladderPanelPayload(userId)).catch(() => {});
    }

    if (verb === 'close') {
        return interaction.update({ content: '🏆 Ladder closed.', embeds: [], components: [] }).catch(() => {});
    }

    if (verb === 'challenge') {
        const challengers = tttElo.getLadder(15)
            .filter(entry => String(entry.userId) !== userId)
            .slice(0, 24)
            .map(entry => ({
                label: (entry.elo + ' Elo — ' + entry.wins + 'W/' + entry.losses + 'L').slice(0, 100),
                description: ('Rank #' + entry.rank + ' — challenge this player').slice(0, 100),
                value: String(entry.userId)
            }));
        challengers.push({
            label: 'Someone else',
            description: 'Use /games game:Tic-Tac-Toe Ladder opponent:@user to invite anyone',
            value: 'manual'
        });

        const embed = new EmbedBuilder()
            .setColor(0x00d4ff)
            .setTitle('⚔️ PICK AN OPPONENT')
            .setDescription([
                'Pick a rated player below, or invite anyone at all with:',
                '',
                '**/games game:Tic-Tac-Toe Ladder opponent:@user**'
            ].join('\n'));

        return interaction.update({
            embeds: [embed],
            components: [
                new ActionRowBuilder().addComponents(
                    new StringSelectMenuBuilder()
                        .setCustomId('ttt:pickopponent')
                        .setPlaceholder('Choose who to challenge')
                        .addOptions(challengers)
                ),
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('ttt:refresh').setLabel('Back to ladder').setEmoji('◀').setStyle(ButtonStyle.Secondary)
                )
            ]
        }).catch(() => {});
    }

    if (verb === 'pickopponent') {
        const value = interaction.values ? interaction.values[0] : null;
        if (!value || value === 'manual') {
            return interaction.reply({
                content: 'Use **/games game:Tic-Tac-Toe Ladder opponent:@user** to invite any member to a rated match.',
                ephemeral: true
            }).catch(() => {});
        }
        if (String(value) === userId) {
            return interaction.reply({ content: 'You cannot challenge yourself.', ephemeral: true }).catch(() => {});
        }
        createChallenge(userId, value, interaction.channelId);
        return interaction.update(challengePayload(userId, value)).catch(() => {});
    }

    if (verb === 'accept') {
        const challengerId = parts[2];
        const challenge = readChallenge(challengerId);
        if (!challenge) {
            return interaction.reply({ content: '⌛ That challenge has expired — ask them to invite you again.', ephemeral: true }).catch(() => {});
        }
        if (userId === String(challengerId)) {
            return interaction.reply({ content: 'You cannot accept your own challenge.', ephemeral: true }).catch(() => {});
        }
        if (userId !== String(challenge.opponentId)) {
            return interaction.reply({ content: 'That invite is for someone else.', ephemeral: true }).catch(() => {});
        }
        clearChallenge(challengerId);
        const created = createMatch(challengerId, userId);
        return interaction.update(matchPayload(
            created.matchKey,
            created.match,
            '<@' + created.match.x + '> plays ❌ and goes first.'
        )).catch(() => {});
    }

    if (verb === 'decline') {
        const challengerId = parts[2];
        const challenge = readChallenge(challengerId);
        if (!challenge) {
            return interaction.reply({ content: '⌛ That challenge has expired.', ephemeral: true }).catch(() => {});
        }
        if (userId !== String(challenge.opponentId) && userId !== String(challengerId)) {
            return interaction.reply({ content: 'That invite is not yours to decline.', ephemeral: true }).catch(() => {});
        }
        clearChallenge(challengerId);
        return interaction.update({
            embeds: [new EmbedBuilder()
                .setColor(0xff5577)
                .setTitle('❌ CHALLENGE DECLINED')
                .setDescription('<@' + userId + '> declined the rated match.')],
            components: []
        }).catch(() => {});
    }

    if (verb === 'rematch') {
        const xId = parts[2];
        const oId = parts[3];
        if (userId !== String(xId) && userId !== String(oId)) {
            return interaction.reply({ content: 'Only the two players from that match can rematch.', ephemeral: true }).catch(() => {});
        }
        createChallenge(xId, oId, interaction.channelId);
        return interaction.update(challengePayload(xId, oId)).catch(() => {});
    }

    if (verb === 'move') {
        const key = parts[2];
        const cell = Number(parts[3]);
        const match = readMatch(key);
        if (!match || match.status !== 'live') {
            return interaction.reply({ content: '⌛ That match is already over.', ephemeral: true }).catch(() => {});
        }
        if (userId !== String(match.x) && userId !== String(match.o)) {
            return interaction.reply({ content: 'You are not in this match.', ephemeral: true }).catch(() => {});
        }
        if (userId !== turnPlayerId(match)) {
            return interaction.reply({ content: '⏳ Not your turn — wait for the other player.', ephemeral: true }).catch(() => {});
        }
        if (!Number.isInteger(cell) || cell < 0 || cell > 8 || match.board[cell]) {
            return interaction.reply({ content: 'That square is already taken.', ephemeral: true }).catch(() => {});
        }

        match.board[cell] = match.turn;
        const mark = winnerMark(match.board);
        const full = match.board.every(Boolean);

        if (!mark && !full) {
            match.turn = match.turn === 'X' ? 'O' : 'X';
            writeMatch(key, match);
            return interaction.update(matchPayload(key, match)).catch(() => {});
        }

        match.status = 'finished';
        const winnerId = mark === 'X' ? String(match.x) : mark === 'O' ? String(match.o) : null;
        let elo = null;
        try {
            elo = tttElo.applyResult({ challengerId: match.challengerId, opponentId: match.opponentId, winnerId });
        } catch (error) {
            elo = null;
        }
        if (winnerId) {
            try {
                require('../systems/economy/questManager').recordQuestEvent(winnerId, 'ttt_win', 1);
            } catch (error) {
                /* quests are optional flavour — a rating must never fail because of them */
            }
        }
        clearMatch(key);

        if (!elo) {
            return interaction.update({
                embeds: [new EmbedBuilder()
                    .setColor(0x00e5a8)
                    .setTitle('🏆 RANKED MATCH OVER')
                    .setDescription(boardText(match.board) + '\n\n_Rating could not be updated — the result stands._')],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('games:ladder').setLabel('Back to ladder').setEmoji('🏆').setStyle(ButtonStyle.Primary)
                )]
            }).catch(() => {});
        }
        return interaction.update(resultPayload(match, elo)).catch(() => {});
    }

    return interaction.deferUpdate().catch(() => {});
}

module.exports = {
    data: buildGamesData(),

    engines: ENGINES,
    GAME_CHOICES,
    GAME_DEFS,
    buildLoungeRows,
    disabledLoungeRows,
    facadeFor,
    startGame,
    effectiveDifficulty,

    async execute(interaction) {
        const game = interaction.options.getString('game');
        if (!game) {
            // Bare /games — open the lounge panel and let them pick.
            return runLounge(interaction);
        }
        if (game === LADDER_GAME) {
            // Ranked Tic-Tac-Toe lives outside GAME_DEFS: it has no bot engine.
            const opponent = interaction.options.getUser('opponent');
            if (!opponent) {
                await interaction.deferReply();
                return interaction.editReply(ladderPanelPayload(interaction.user.id));
            }
            if (opponent.bot || opponent.id === interaction.user.id) {
                return interaction.reply({ content: '🤖 Pick a real opponent — not yourself, not a bot.', ephemeral: true });
            }
            await interaction.deferReply();
            createChallenge(interaction.user.id, opponent.id, interaction.channelId);
            return interaction.editReply({
                content: '<@' + opponent.id + '>',
                ...challengePayload(interaction.user.id, opponent.id)
            });
        }
        if (!GAME_DEFS[game]) {
            return interaction.reply({ content: '❌ Unknown game — pick one from the list.' });
        }
        if (game === 'highlow' && !interaction.options.getInteger('bet')) {
            return interaction.reply({ content: '📈 High/Low needs a bet — add `bet:10-1000`, e.g. `/games game:High/Low bet:100`.' });
        }
        // Acknowledge before any engine does its DB work — several engines
        // build canvases/embeds slowly enough to hit the 3-second wall.
        await interaction.deferReply();
        // Lazy require so the hub never loads every engine on boot.
        const engine = ENGINES[game];
        // Remap crossed difficulty ladders (e.g. Mastermind has no "medium").
        const rawDifficulty = interaction.options.getString('difficulty');
        const overrides = rawDifficulty ? { difficulty: effectiveDifficulty(game, rawDifficulty) } : {};
        await engine.execute(facadeFor(interaction, overrides));
    },

    /*
     * Restart-safe lounge + panel clicks. index.js routes every games: AND
     * ttt: component here. Custom ids:
     *   games:open:<game>                → open that game's setup panel
     *   games:go:<game>:<button>         → start with that button's overrides
     *   games:cfg:<game>                 → open the custom-settings modal
     *   games:cfgmodal:<game>            → (modal submit) start with dialog values
     *   games:back:<game>                → back to the lounge embed
     *   games:ladder                     → open the ranked Tic-Tac-Toe ladder
     *   ttt:challenge | ttt:refresh | ttt:close
     *   ttt:pickopponent                 → (select) challenge a rated player
     *   ttt:accept:<challengerId> | ttt:decline:<challengerId>
     *   ttt:move:<matchKey>:<cell>       → play a square on a live rated board
     *   ttt:rematch:<xId>:<oId>          → invite the same opponent again
     */
    async handleComponent(interaction) {
        const rawId = String(interaction.customId || '');
        // Ranked Tic-Tac-Toe ladder (player vs player) — see handleLadderComponent.
        if (rawId.startsWith('mm:')) return mastermindEngine.handleComponent(interaction);
        if (rawId.startsWith('ttt:')) return handleLadderComponent(interaction);
        const [, verb, panelGame, btnId] = rawId.split(':');
        // The lounge's 🏆 button carries no game segment.
        if (verb === 'ladder') return handleLadderComponent(interaction);
        // 🖥️ UI toggle — also carries no game segment, so it is handled before
        // the game lookup below would reject the id.
        if (verb === 'style') {
            const next = isHighTech(interaction.user.id) ? 'normal' : 'hightech';
            db.prepare('INSERT INTO users (userId, uiStyle) VALUES (?, ?) ON CONFLICT(userId) DO UPDATE SET uiStyle = excluded.uiStyle')
                .run(interaction.user.id, next);
            return interaction.update({
                embeds: [loungeEmbed(interaction.user)],
                components: buildLoungeRows(interaction.user)
            }).catch(() => {});
        }
        const selectedGame = verb === 'select' ? interaction.values?.[0] : panelGame;
        if (!selectedGame || !GAME_DEFS[selectedGame]) return interaction.deferUpdate().catch(() => {});

        if (verb === 'open' || verb === 'select') {
            return interaction.update({
                embeds: [gamePanelEmbed(selectedGame, interaction.user)],
                components: buildPanelRows(selectedGame)
            }).catch(() => {});
        }
        if (verb === 'back') {
            return interaction.update({
                embeds: [loungeEmbed(interaction.user)],
                components: buildLoungeRows(interaction.user)
            }).catch(() => {});
        }
        const game = selectedGame;
        if (verb === 'cfg') return showConfigModal(interaction, game);
        if (verb === 'go') {
            const btn = GAME_DEFS[game].buttons.flat().find(b => b.id === btnId);
            if (!btn) return interaction.deferUpdate().catch(() => {});
            return startGame(interaction, game, btn.overrides);
        }
        return interaction.deferUpdate().catch(() => {});
    },

    handleModal
};
