/*
 * Event log channel.
 *
 * Per-event bot messages (verification reactions, muted pings, welcome and
 * departure warnings) are mirrored into EVENT_LOG_CHANNEL_ID as compact
 * embeds, so the host console is not the only place to see them.
 * The original console line is still written.
 */
const { EmbedBuilder } = require('discord.js');

const EVENT_LOG_CHANNEL_ID = '1582966904971075624';

const COLORS = {
    info: 0x00d4ff,
    success: 0x22c55e,
    warn: 0xffb300,
    error: 0xed4245
};

const TITLES = {
    info: '📡 EVENT LOG',
    success: '✅ EVENT LOG',
    warn: '⚠️ EVENT WARNING',
    error: '⛔ EVENT ERROR'
};

function resolveClient(source) {
    if (!source) return null;
    if (source.channels?.cache) return source;
    return source.client || null;
}

async function resolveChannel(client) {
    if (!client?.channels) return null;
    try {
        const cached = client.channels.cache?.get?.(EVENT_LOG_CHANNEL_ID);
        if (cached) return cached;
        if (typeof client.channels.fetch === 'function') {
            return await client.channels.fetch(EVENT_LOG_CHANNEL_ID);
        }
    } catch {
        /* channel not reachable — console output still happened */
    }
    return null;
}

/*
 * logEvent(source, message, { level, title })
 *   source = client, message, member, reaction, interaction, …
 * Writes the line to the console and posts an embed in the event log channel.
 * Returns true when the embed was posted.
 */
async function logEvent(source, message, { level = 'info', title = null } = {}) {
    const text = String(message ?? '').trim();
    if (!text) return false;

    const log = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
    log(text);

    const client = resolveClient(source);
    if (!client) return false;
    const channel = await resolveChannel(client);
    if (!channel?.isTextBased?.()) return false;

    try {
        const embed = new EmbedBuilder()
            .setColor(COLORS[level] || COLORS.info)
            .setTitle(title || TITLES[level] || TITLES.info)
            .setDescription(text.slice(0, 4000))
            .setTimestamp();
        await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
        return true;
    } catch {
        return false;
    }
}

module.exports = { EVENT_LOG_CHANNEL_ID, logEvent };
