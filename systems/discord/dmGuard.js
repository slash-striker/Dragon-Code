/*
 * DM guard.
 *
 * Discord bots cannot leave a DM channel once the user opens it. To make the
 * bot silent after a user leaves the server, every proactive DM first checks
 * a small blocklist stored in bot_meta (`dm:blocked:<userId>`).
 *
 *   • guildMemberRemove → blockUser(member.id)
 *   • guildMemberAdd    → unblockUser(member.id) so returning members get DMs again
 *   • send()/sendUser() → refuse to deliver while the block is active
 */
const db = require('../../database');

const KEY_PREFIX = 'dm:blocked:';

function keyFor(userId) {
    return `${KEY_PREFIX}${userId}`;
}

function isBlocked(userId) {
    if (!userId) return false;
    try {
        return Boolean(db.prepare('SELECT 1 FROM bot_meta WHERE key = ?').get(keyFor(userId)));
    } catch {
        return false;
    }
}

function setBlocked(userId, blocked, reason = 'left the server') {
    if (!userId) return false;
    try {
        if (blocked) {
            db.prepare(`INSERT INTO bot_meta (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
                .run(keyFor(userId), JSON.stringify({ at: Date.now(), reason }));
        } else {
            db.prepare('DELETE FROM bot_meta WHERE key = ?').run(keyFor(userId));
        }
        return true;
    } catch (error) {
        console.error('DM guard update failed:', error.message);
        return false;
    }
}

function blockUser(userId, reason) {
    return setBlocked(userId, true, reason);
}

function unblockUser(userId) {
    return setBlocked(userId, false);
}

// Only the main server (GUILD_ID when set) controls DM delivery.
function isMainGuild(guildId) {
    const mainGuild = process.env.GUILD_ID;
    if (!mainGuild) return true;
    return String(guildId || '') === String(mainGuild);
}

function handleMemberRemove(member) {
    if (!member?.id) return false;
    if (member.guild?.id && !isMainGuild(member.guild.id)) return false;
    return blockUser(member.id, 'left the server');
}

function handleMemberAdd(member) {
    if (!member?.id) return false;
    if (member.guild?.id && !isMainGuild(member.guild.id)) return false;
    return unblockUser(member.id);
}

// Send a DM by user id. Returns { sent, blocked, error? }.
async function send(client, userId, payload) {
    if (!userId) return { sent: false, blocked: false };
    if (isBlocked(userId)) return { sent: false, blocked: true };
    try {
        const user = await client.users.fetch(userId);
        if (!user) return { sent: false, blocked: false, error: 'User unavailable' };
        await user.send(payload);
        return { sent: true, blocked: false };
    } catch (error) {
        return { sent: false, blocked: false, error };
    }
}

// Send a DM to a user object that was already fetched.
async function sendUser(user, payload) {
    if (!user || typeof user.send !== 'function') {
        return { sent: false, blocked: false, error: 'User cannot receive DMs' };
    }
    if (isBlocked(user.id)) return { sent: false, blocked: true };
    try {
        await user.send(payload);
        return { sent: true, blocked: false };
    } catch (error) {
        return { sent: false, blocked: false, error };
    }
}

module.exports = {
    isBlocked,
    blockUser,
    unblockUser,
    handleMemberRemove,
    handleMemberAdd,
    send,
    sendUser
};
