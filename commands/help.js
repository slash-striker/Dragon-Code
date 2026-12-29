/*
 * /help — the help hub.
 *
 * One embed with buttons: a short guided tour (6 steps) plus quick topic
 * pages (Economy, Games, Mining, Dragons, All commands). Every button is
 * stateless (`help:<verb>:<arg>`), so the panel keeps working after a bot
 * restart — index.js routes every `help:` component here.
 */
const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle
} = require('discord.js');

const COLOR = 0x00d4ff;

const TOUR_STEPS = [
    {
        emoji: '👋',
        title: 'WELCOME TO DRAGON CODE',
        lines: [
            'Dragon Code is an economy and pet game inside Discord.',
            '',
            'You earn credits, open boxes, raise dragons, play minigames and climb the leaderboards.',
            '',
            'This short tour takes about 30 seconds. Use **Next** to continue, or **Home** to leave the tour.'
        ]
    },
    {
        emoji: '💰',
        title: 'STEP 1 — EARN CREDITS',
        lines: [
            '**`/daily`** — claim your streak reward once a day.',
            '**`/work`** — clock in for a randomized shift. Click the button to finish it.',
            '**`/fish`** — open the fishing hub and cast your line.',
            '**`/mine`** — one mining run per cooldown. Rare ores and dragon eggs drop here.',
            '**`/beg`** and **`/crime`** — quick solo jobs with a risk.',
            '',
            'Your cooldowns are shown by **`/ec-cooldowns`**.'
        ]
    },
    {
        emoji: '🏦',
        title: 'STEP 2 — SAVE AND SPEND',
        lines: [
            '**`/bank`** — move credits between your wallet and bank, or check your vault.',
            '**`/balance`** — view your wallet and bank.',
            '**`/shop`** — buy boosts, boxes and egg crates.',
            '**`/inventory`** — see your items and ores.',
            '**`/market`** — check live ore prices. **`/sell`** sells your stock.',
            '**`/trade`** — swap items and credits with another player.',
            '',
            'Your bank earns 1% interest every day.'
        ]
    },
    {
        emoji: '🎮',
        title: 'STEP 3 — PLAY GAMES',
        lines: [
            '**`/games`** — the game lounge: 5 Dice, Hangman, High/Low, Lights Out, Mastermind, Match Pairs, RPS, Tic-Tac-Toe and the ranked ladder.',
            '**`/activities`** — QOTD plus party games: Bomb Defusal, Math Duel, Mafia and Spy Hunters.',
            '**`/blackjack`** and **`/roulette`** — casino tables in their own threads.',
            '**`/uno-play`** and **`/play-cards`** — multiplayer card tables.',
            '',
            'Most games start with a setup panel. Pick a preset button and play.'
        ]
    },
    {
        emoji: '🐉',
        title: 'STEP 4 — RAISE DRAGONS',
        lines: [
            '**`/profile`** opens your card and the Dragon Hatchery.',
            '',
            '🥚 Eggs drop from `/mine`, `/fish`, heists and `/shop` crates.',
            '🌡️ Put an egg in an incubator. It hatches after 24–48 hours.',
            '🐣 Press **Hatch** to watch the egg crack open.',
            '🍖 Feed, train and play with your dragon to level it up.',
            '',
            'There are two dragon types: **Light side** and **Dark side**. Every dragon you hatch is one of a kind.'
        ]
    },
    {
        emoji: '🌐',
        title: 'STEP 5 — EXPLORE MORE',
        lines: [
            '**`/commands-list`** — the full command directory with buttons.',
            '**`/rank`**, **`/level-leaderboard`**, **`/ec-leaderboard`** — your level and the top players.',
            '**`/birthday`** — set your birthday and get announced on the day.',
            '**`/remind`** — set a private reminder.',
            '**`/ui-style`** — switch between high-tech and normal panels.',
            '',
            'That is the tour. Run **`/help`** any time to open this hub again.'
        ]
    }
];

const TOPICS = {
    economy: {
        title: '⚡ ECONOMY',
        lines: [
            '**`/daily`** — daily streak reward',
            '**`/work`** — interactive career shift',
            '**`/fish`** — fishing hub',
            '**`/beg`** · **`/crime`** · **`/rob`** — risky side jobs',
            '**`/bank`** · **`/balance`** · **`/transfer`** — manage credits',
            '**`/shop`** · **`/inventory`** · **`/open-box`** — items and boxes',
            '**`/market`** · **`/sell`** · **`/trade`** · **`/invest`** — trading',
            '**`/bounty`** · **`/lottery`** · **`/remind`** — extras'
        ]
    },
    games: {
        title: '🎮 GAMES',
        lines: [
            '**`/games`** — 5 Dice, Hangman, High/Low, Lights Out, Mastermind, Match Pairs, RPS, Tic-Tac-Toe, ranked ladder',
            '**`/activities`** — QOTD, Bomb Defusal, Math Duel, Mafia, Spy Hunters',
            '**`/blackjack`** · **`/roulette`** · **`/scratchcard`** — casino',
            '**`/uno-play`** · **`/play-cards`** — multiplayer card tables',
            '**`/game-night`** · **`/game-pings`** — game night overview and pings',
            '',
            'Start with **`/games`** — it opens a menu of every minigame.'
        ]
    },
    mining: {
        title: '⛏️ MINING',
        lines: [
            '**`/mine`** — run one extraction (ores, XP, credits, egg chance)',
            '**`/mining`** — the hub: drills, locations, drones, refine, boosts, crew, contracts, property, stats',
            '**`/mining-inventory`** — your ores, refined goods and fleet',
            '**`/sell`** — sell ores at live market prices',
            '**`/main-hub`** — balances and mining overview',
            '',
            'Mining-bank credits pay for drills, sites and upgrades. Move them to your bank with **`/transfer`**.'
        ]
    },
    dragons: {
        title: '🐉 DRAGON HATCHERY',
        lines: [
            '**`/profile`** — your card and the whole hatchery',
            '',
            '**Two dragon types:** Light side and Dark side.',
            '**Eggs** drop from mining, fishing, heists and shop crates.',
            '**Incubate** an egg (24–48h), then **Hatch** it into a dragon.',
            '**Feed**, **Train** and **Play** to raise its level and stats.',
            'Your **active** dragon gives a passive bonus to mining, fishing, robbing and heists.',
            '**Dragon Racing** runs every week from the profile panel.'
        ]
    }
};

const ALL_TOPICS = {
    title: '📚 ALL COMMANDS',
    lines: [
        'The full, button-driven directory is **`/commands-list`**.',
        '',
        'It lists every command by section: Economy, Shop, Casino, Career, Profile, Social, Admin, Utility and Counting.',
        '',
        'Useful starting points:',
        '**`/help`** · **`/daily`** · **`/work`** · **`/fish`** · **`/mine`** · **`/games`** · **`/activities`** · **`/profile`** · **`/commands-list`**'
    ]
};

function buildEmbed({ title, lines, color = COLOR, footer = 'Dragon Code • Help Hub' }) {
    return new EmbedBuilder()
        .setColor(color)
        .setTitle(title)
        .setDescription(lines.join('\n').slice(0, 4000))
        .setFooter({ text: footer })
        .setTimestamp();
}

function hubPayload() {
    const embed = buildEmbed({
        title: '📖 HELP HUB',
        lines: [
            'Welcome to **Dragon Code** — the economy, games and dragon pet bot.',
            '',
            '**New here?** Press **Start tour** for a 30-second walk through the bot.',
            '**Looking for something?** Pick a topic below.',
            '',
            '`/daily` · `/work` · `/fish` · `/mine` → earn credits',
            '`/games` · `/activities` → play with friends',
            '`/profile` → raise dragons',
            '`/commands-list` → every command'
        ]
    });
    const row1 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('help:tour:0').setLabel('Start tour').setEmoji('🧭').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('help:cat:economy').setLabel('Economy').setEmoji('⚡').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('help:cat:games').setLabel('Games').setEmoji('🎮').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('help:cat:dragons').setLabel('Dragons').setEmoji('🐉').setStyle(ButtonStyle.Primary)
    );
    const row2 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('help:cat:mining').setLabel('Mining').setEmoji('⛏️').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('help:cat:all').setLabel('All commands').setEmoji('📚').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('help:home').setLabel('Home').setEmoji('🏠').setStyle(ButtonStyle.Secondary)
    );
    return { embeds: [embed], components: [row1, row2] };
}

function topicPayload(key) {
    const topic = TOPICS[key] || ALL_TOPICS;
    const embed = buildEmbed({ title: topic.title, lines: topic.lines });
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('help:home').setLabel('Home').setEmoji('🏠').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('help:tour:0').setLabel('Start tour').setEmoji('🧭').setStyle(ButtonStyle.Success)
    );
    return { embeds: [embed], components: [row] };
}

function tourPayload(index) {
    const safeIndex = Math.max(0, Math.min(TOUR_STEPS.length - 1, Number(index) || 0));
    const step = TOUR_STEPS[safeIndex];
    const last = safeIndex === TOUR_STEPS.length - 1;
    const embed = buildEmbed({
        title: `${step.emoji} ${step.title}`,
        lines: step.lines,
        footer: `Dragon Code • Tour ${safeIndex + 1}/${TOUR_STEPS.length}`
    });
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`help:tour:${Math.max(0, safeIndex - 1)}`).setLabel('Back').setEmoji('◀').setStyle(ButtonStyle.Secondary).setDisabled(safeIndex === 0),
        new ButtonBuilder().setCustomId(last ? 'help:home' : `help:tour:${safeIndex + 1}`).setLabel(last ? 'Finish' : 'Next').setEmoji(last ? '✅' : '▶').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('help:cat:all').setLabel('All commands').setEmoji('📚').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('help:home').setLabel('Home').setEmoji('🏠').setStyle(ButtonStyle.Secondary)
    );
    return { embeds: [embed], components: [row] };
}

module.exports = {
    TOUR_STEPS,
    TOPICS,

    data: new SlashCommandBuilder()
        .setName('help')
        .setDescription('Open the help hub and take a short tour'),

    async execute(interaction) {
        return interaction.reply(hubPayload());
    },

    // index.js routes every `help:` button/select here.
    async handleComponent(interaction) {
        const parts = String(interaction.customId || '').split(':');
        const verb = parts[1];
        const arg = parts.slice(2).join(':');
        let payload;
        if (verb === 'tour') payload = tourPayload(arg);
        else if (verb === 'cat') payload = topicPayload(arg);
        else payload = hubPayload();
        return interaction.update(payload).catch(() => {});
    }
};
