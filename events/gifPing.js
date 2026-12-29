/*
 * Klipy GIF detector — when someone posts the "Fall Guys Dance" GIF
 * (https://klipy.com/gifs/fall-guys-dance, including slug variants such as
 * fall-guys-dance-123 and links surfaced through Discord's GIF embed), ping
 * the owner automatically.
 *
 * One message triggers at most one ping: the message id is remembered so a
 * repeated handler call for the same message cannot double-ping.
 */
const { Events } = require('discord.js');
const { logEvent } = require('../systems/discord/eventLog');

const OWNER_USER_ID = '1466461677783351447';
const FALL_GUYS_DANCE_RE = /(?:https?:\/\/)?(?:[\w-]+\.)*klipy\.com\/[^\s<>"']*fall-guys-dance(?![\w])/i;

const recentlyPinged = new Set();
const MAX_SEEN = 500;

function markSeen(messageId) {
    if (!messageId) return true;
    if (recentlyPinged.has(messageId)) return false;
    recentlyPinged.add(messageId);
    if (recentlyPinged.size > MAX_SEEN) {
        const oldest = recentlyPinged.values().next().value;
        recentlyPinged.delete(oldest);
    }
    return true;
}

function collectStrings(value, out, depth = 0) {
    if (value === null || value === undefined || depth > 5) return;
    if (typeof value === 'string') {
        out.push(value);
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) collectStrings(item, out, depth + 1);
        return;
    }
    if (typeof value === 'object') {
        let source = value;
        try {
            if (typeof value.toJSON === 'function') source = value.toJSON();
        } catch { /* plain object */ }
        for (const nested of Object.values(source)) collectStrings(nested, out, depth + 1);
    }
}

/* True when message content, embeds, components or attachments reference the GIF. */
function isFallGuysDanceGif(message) {
    if (!message) return false;
    const parts = [];
    if (message.content) parts.push(String(message.content));
    try {
        if (message.embeds?.length) collectStrings(message.embeds, parts);
    } catch { /* ignore malformed embed payloads */ }
    try {
        if (message.components?.length) collectStrings(message.components, parts);
    } catch { /* ignore */ }
    try {
        if (message.attachments?.size || Array.isArray(message.attachments)) {
            for (const attachment of message.attachments.values()) {
                parts.push(String(attachment.url || ''), String(attachment.name || ''));
            }
        }
    } catch { /* ignore */ }
    return FALL_GUYS_DANCE_RE.test(parts.join('\n'));
}

module.exports = {
    name: Events.MessageCreate,
    OWNER_USER_ID,
    FALL_GUYS_DANCE_RE,
    isFallGuysDanceGif,
    async execute(message) {
        try {
            if (!message || message.author?.bot) return;
            if (!isFallGuysDanceGif(message)) return;
            if (message.id && !markSeen(message.id)) return;

            const payload = {
                content: `🕺 **FALL GUYS DANCE DETECTED** — <@${OWNER_USER_ID}>`,
                allowedMentions: { users: [OWNER_USER_ID], parse: [] }
            };
            if (typeof message.reply === 'function') {
                await message.reply(payload).catch(() => {});
            } else if (typeof message.channel?.send === 'function') {
                await message.channel.send(payload).catch(() => {});
            }
        } catch (error) {
            await logEvent(message, `GIF ping error: ${error.message}`, { level: 'error', title: '🕺 GIF PING' });
        }
    }
};
