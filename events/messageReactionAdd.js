const { Events, EmbedBuilder } = require("discord.js");
const quoteLogger = require("../systems/games/quoteLogger");
const { logEvent } = require("../systems/discord/eventLog");

// Embedded config to avoid disk space issues
const config = {
    CHANNEL_ID: "1504576508231024770",
    MESSAGE_ID: "1520516438551691406",
    EMOJI_NAME: "Sassy_Slashy",
    // Every verification reaction is mirrored here for the audit trail.
    VERIFY_LOG_CHANNEL_ID: "1504365033637806134",
    ROLES: {
        SLASHLING: "1504377329521262653",
        UNVERIFIED: "1520308932130639923"
    }
};

function buildVerifyEmbed({ user, member, message, reaction, emojiText, status, color }) {
    const verifiedAt = Math.floor(Date.now() / 1000);
    const avatar = (member ?? user)?.displayAvatarURL?.({ extension: 'png', size: 128 }) || null;
    const embed = new EmbedBuilder()
        .setColor(color)
        .setAuthor({ name: 'SLASH SECURITY NETWORK' })
        .setTitle('✅ MEMBER VERIFIED')
        .setDescription(`**${user.tag}** reacted ${emojiText} in <#${config.CHANNEL_ID}> to get verified.`)
        .addFields(
            { name: '👤 Member', value: `**${user.tag}**\n\`${user.id}\``, inline: true },
            { name: '📍 Location', value: `<#${config.CHANNEL_ID}>\n\`#${message.channel?.name || 'verify-here'}\``, inline: true },
            { name: '🎯 Reaction', value: `${emojiText}\nMessage \`${message.id}\``, inline: true },
            { name: '🛡️ Role Sync', value: `+ <@&${config.ROLES.SLASHLING}>  ·  − <@&${config.ROLES.UNVERIFIED}>`, inline: false },
            { name: '📋 Result', value: status, inline: false },
            { name: '🕒 Verified', value: `<t:${verifiedAt}:F> · <t:${verifiedAt}:R>`, inline: false }
        )
        .setFooter({ text: "Slash Security Network • Verification Audit" })
        .setTimestamp();
    if (avatar) embed.setThumbnail(avatar);
    return embed;
}

async function sendVerifyLog(message, embed) {
    const logChannel = message.guild.channels.cache.get(config.VERIFY_LOG_CHANNEL_ID) ||
        await message.guild.channels.fetch(config.VERIFY_LOG_CHANNEL_ID).catch(() => null);
    if (!logChannel) return;
    await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

module.exports = {
    name: Events.MessageReactionAdd,

    async execute(reaction, user) {
        try {
            if (user.bot) return;

            // 📼 Quote logging: reacting with the watch emoji archives the
            // message for QOTD. Runs before the verification-channel gate.
            if (reaction.partial) {
                await reaction.fetch().catch(() => null);
            }
            if (quoteLogger.isWatchReaction(reaction) && reaction.message?.author) {
                const saved = await quoteLogger.logQuote(reaction.message, reaction.client);
                if (saved) {
                    await quoteLogger.confirmLog(reaction.message.channel, reaction.message, user.id);
                }
            }

            // Handle partial reactions safely
            if (reaction.partial) {
                await reaction.fetch();
            }

            const message = reaction.message;

            if (!message.guild) return;

            if (message.channel.id !== config.CHANNEL_ID) return;
            const member = await message.guild.members.fetch(user.id);
            await logEvent(message, `Verification reaction from ${user.tag} (${user.id}) in #${message.channel.name || config.CHANNEL_ID} on message ${message.id}.`, {
                title: '📡 VERIFICATION REACTION'
            });

            const emojiText = reaction.emoji?.name
                ? `:${reaction.emoji.name}:`
                : (reaction.emoji?.toString() || 'the verification emoji');

            const slashlingRole = await message.guild.roles.fetch(config.ROLES.SLASHLING);
            const unverifiedRole = await message.guild.roles.fetch(config.ROLES.UNVERIFIED);
            const botMember = message.guild.members.me;

            let status = '✅ Slashling role assigned and Unverified role removed.';
            let color = 0x22c55e;

            if (!slashlingRole || slashlingRole.managed) {
                status = '⚠️ Slashling role is missing or managed — role not assigned.';
                color = 0xffb300;
                await logEvent(message, `Slashling role ${config.ROLES.SLASHLING} is missing or managed and cannot be assigned.`, { level: 'error', title: '🛡️ VERIFICATION' });
            } else if (!botMember?.permissions.has('ManageRoles') || !slashlingRole.editable || !member.manageable) {
                status = '⚠️ Bot cannot edit roles — check Manage Roles and the role position.';
                color = 0xffb300;
                await logEvent(message, `Cannot assign Slashling role: ManageRoles=${Boolean(botMember?.permissions.has('ManageRoles'))}, editable=${slashlingRole.editable}, memberManageable=${member.manageable}. Move the role below the bot's highest role.`, { level: 'error', title: '🛡️ VERIFICATION' });
            } else {
                const results = await Promise.allSettled([
                    member.roles.add(slashlingRole),
                    unverifiedRole ? member.roles.remove(unverifiedRole) : Promise.resolve()
                ]);
                const failed = results.filter(result => result.status === 'rejected');
                if (failed.length > 0) {
                    status = '⚠️ One or more role changes failed — see the bot console.';
                    color = 0xffb300;
                    for (const result of failed) {
                        await logEvent(message, `Verification role update failed for ${user.id}: ${result.reason?.message || result.reason}`, { level: 'error', title: '🛡️ VERIFICATION' });
                    }
                }
            }

            try {
                await sendVerifyLog(message, buildVerifyEmbed({ user, member, message, reaction, emojiText, status, color }));
            } catch (logErr) {
                await logEvent(message, `Verification log send failed: ${logErr?.message || logErr}`, { level: 'error', title: '🛡️ VERIFICATION' });
            }
        } catch (err) {
            await logEvent(reaction?.message, `MessageReactionAdd error: ${err?.message || err}`, { level: 'error', title: '🛡️ VERIFICATION' });
        }
    }
};
