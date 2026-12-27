const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { isAdminUser } = require('../systems/admin/adminVisibility');
const { getSwearLeaderboard, getSwearTotal, buildSwearLeaderboardEmbed } = require('../systems/economy/swearJar');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('swear-leaderboard')
        .setDescription('[ADMIN ONLY] Who has the most swear-jar entries')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        if (!isAdminUser(interaction)) {
            return interaction.reply({ content: '❌ This command is restricted to administrators.', ephemeral: true });
        }

        const rows = getSwearLeaderboard(12);
        const embed = buildSwearLeaderboardEmbed(rows, { total: getSwearTotal() });
        return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
    }
};
