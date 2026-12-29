/*
 * /swear — swear jar actions.
 *
 *   /swear action:leaderboard
 *   /swear action:check     user:@user
 *   /swear action:add       user:@user amount:<number>   (admin/mod only)
 *   /swear action:remove    user:@user amount:<number>   (admin/mod only)
 *
 * Counts live in the existing `swear_jar` table (lifetime totals preserved).
 * Admins/moderators can add or remove counts; invalid amounts are rejected and
 * totals never go below zero.
 */
const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { isAdminUser, hideFromMembers } = require('../systems/admin/adminVisibility');
const {
    SWEAR_JAR_CHANNEL_ID,
    getSwearCount,
    addSwearsAdmin,
    removeSwears,
    getSwearLeaderboard,
    getSwearTotal,
    buildSwearLeaderboardEmbed
} = require('../systems/economy/swearJar');

const MAX_ADJUSTMENT = 1_000_000;

function canManageSwears(interaction) {
    if (isAdminUser(interaction)) return true;
    const perms = interaction.member?.permissions;
    if (!perms || typeof perms.has !== 'function') return false;
    return [
        PermissionFlagsBits.ModerateMembers,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ManageGuild,
        PermissionFlagsBits.KickMembers,
        PermissionFlagsBits.BanMembers
    ].some(flag => perms.has(flag));
}

function validateAdjustment(amount) {
    if (!Number.isInteger(amount) || amount < 1 || amount > MAX_ADJUSTMENT) {
        return `❌ Amount must be a whole number between 1 and ${MAX_ADJUSTMENT.toLocaleString()}.`;
    }
    return null;
}

function buildAdjustEmbed({ action, targetUser, adminUser, result, amount }) {
    const isAdd = action === 'add';
    const embed = new EmbedBuilder()
        .setColor(isAdd ? 0x57f287 : 0xff8a00)
        .setTitle(isAdd ? '🫙 SWEAR JAR — COUNTS ADDED' : '🫙 SWEAR JAR — COUNTS REMOVED')
        .setDescription([
            `**Member:** <@${targetUser.id}> (${targetUser.username || targetUser.id})`,
            `**Moderator:** <@${adminUser.id}>`,
            `**Requested:** ${isAdd ? '+' : '−'}${Number(amount).toLocaleString()} swears`,
            `**Applied:** ${result.applied > 0 ? '+' : ''}${Number(result.applied).toLocaleString()}`,
            '',
            `**Before:** ${Number(result.previous).toLocaleString()} → **After:** ${Number(result.current).toLocaleString()}`
        ].join('\n'))
        .setFooter({ text: 'Swear Jar • lifetime counts • adjustments logged to the jar channel' })
        .setTimestamp();
    if (!isAdd && result.applied === 0) {
        embed.addFields({ name: 'ℹ️ Note', value: 'The count was already 0 — it cannot go below zero.' });
    }
    return embed;
}

module.exports = {
    canManageSwears,
    validateAdjustment,
    buildAdjustEmbed,
    // Staff-only visibility: Discord hides it from members without
    // Administrator (server admins can still re-share it with role overrides).
    data: hideFromMembers(new SlashCommandBuilder())
        .setName('swear')
        .setDescription('[STAFF ONLY] Swear jar: view the leaderboard or add/remove swear counts')
        .addStringOption(option => option
            .setName('action')
            .setDescription('What to do')
            .setRequired(true)
            .addChoices(
                { name: 'Leaderboard — top swear counts', value: 'leaderboard' },
                { name: 'Check — a user\'s swear count', value: 'check' },
                { name: 'Add — add swear counts (admin/mod)', value: 'add' },
                { name: 'Remove — remove swear counts (admin/mod)', value: 'remove' }
            ))
        .addUserOption(option => option
            .setName('user')
            .setDescription('Target user (required for check/add/remove)')
            .setRequired(false))
        .addIntegerOption(option => option
            .setName('amount')
            .setDescription('Number of swear counts to add or remove (admin/mod)')
            .setMinValue(1)
            .setMaxValue(MAX_ADJUSTMENT)
            .setRequired(false)),

    async execute(interaction) {
        const action = String(interaction.options.getString('action') || 'leaderboard').toLowerCase();
        const targetUser = interaction.options.getUser('user') || null;
        const amount = interaction.options.getInteger('amount');

        if (action === 'leaderboard') {
            const rows = getSwearLeaderboard(12);
            const embed = buildSwearLeaderboardEmbed(rows, { total: getSwearTotal() });
            return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
        }

        if (action === 'check') {
            if (!targetUser) {
                return interaction.reply({ content: '❌ Choose a user to check: `/swear action:check user:@user`.', ephemeral: true });
            }
            const count = Number(getSwearCount(targetUser.id)) || 0;
            const embed = new EmbedBuilder()
                .setColor(0xffd166)
                .setTitle('🫙 SWEAR JAR — MEMBER TOTAL')
                .setDescription(`<@${targetUser.id}> has **${count.toLocaleString()}** lifetime swear${count === 1 ? '' : 's'} in the jar.`)
                .setFooter({ text: 'Swear Jar • lifetime counts' })
                .setTimestamp();
            return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
        }

        if (action === 'add' || action === 'remove') {
            if (!canManageSwears(interaction)) {
                return interaction.reply({
                    content: '❌ Only administrators and moderators can add or remove swear counts.',
                    ephemeral: true
                });
            }
            if (!targetUser) {
                return interaction.reply({ content: `❌ Choose a user: \`/swear action:${action} user:@user amount:<number>\`.`, ephemeral: true });
            }
            if (targetUser.bot) {
                return interaction.reply({ content: '❌ Bots cannot be added to the swear jar.', ephemeral: true });
            }
            const invalid = validateAdjustment(amount);
            if (invalid) {
                return interaction.reply({ content: invalid, ephemeral: true });
            }

            const result = action === 'add'
                ? addSwearsAdmin(targetUser.id, amount)
                : removeSwears(targetUser.id, amount);
            if (!result.ok) {
                return interaction.reply({ content: `❌ ${result.message}`, ephemeral: true });
            }

            // Mirror the adjustment into the swear-jar report channel.
            try {
                const logChannel = await interaction.client?.channels?.fetch?.(SWEAR_JAR_CHANNEL_ID).catch(() => null);
                if (logChannel?.isTextBased?.()) {
                    await logChannel.send({
                        content: `🫙 **Swear jar adjusted** — <@${targetUser.id}> ${result.applied >= 0 ? '+' : ''}${result.applied.toLocaleString()} by <@${interaction.user.id}>. Total: **${Number(result.current).toLocaleString()}**`,
                        allowedMentions: { parse: [] }
                    }).catch(() => {});
                }
            } catch { /* jar channel unavailable — the command still succeeds */ }

            const embed = buildAdjustEmbed({
                action,
                targetUser,
                adminUser: interaction.user,
                result,
                amount
            });
            return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
        }

        return interaction.reply({ content: '❌ Unknown swear-jar action.', ephemeral: true });
    }
};
