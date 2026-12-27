/*
 * /yearly-recap — admin control for the annual recap feature.
 *
 *   /yearly-recap action:preview   [year] [user]  → show one recap here (no DM)
 *   /yearly-recap action:send      [year] [user]  → DM recap(s), duplicates skipped
 *   /yearly-recap action:status    [year]         → delivery counts + configured year
 *   /yearly-recap action:set-year  [year]         → choose the reporting year
 */
const {
    SlashCommandBuilder,
    EmbedBuilder,
    PermissionFlagsBits,
    AttachmentBuilder
} = require('discord.js');
const { isAdminUser, hideFromMembers } = require('../systems/admin/adminVisibility');
const yearlyRecap = require('../systems/leveling/yearlyRecap');

const COLOR = 0x00d4ff;

function summaryEmbed(title, lines) {
    return new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(title)
        .setDescription(lines.filter(Boolean).join('\n').slice(0, 4000))
        .setFooter({ text: 'Dragon Code • Yearly Recap' })
        .setTimestamp();
}

module.exports = {
    data: hideFromMembers(new SlashCommandBuilder())
        .setName('yearly-recap')
        .setDescription('[ADMIN] Preview, DM, or configure the annual member recap')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addStringOption(option => option
            .setName('action')
            .setDescription('What to do')
            .setRequired(true)
            .addChoices(
                { name: 'Preview — show a recap here', value: 'preview' },
                { name: 'Send — DM recap(s) to eligible members', value: 'send' },
                { name: 'Status — delivery counts and configured year', value: 'status' },
                { name: 'Set year — configure the reporting year', value: 'set-year' }
            ))
        .addIntegerOption(option => option
            .setName('year')
            .setDescription('Reporting year (2000–2100); defaults to the configured/current year')
            .setMinValue(2000)
            .setMaxValue(2100)
            .setRequired(false))
        .addUserOption(option => option
            .setName('user')
            .setDescription('Preview or send for one member only')
            .setRequired(false)),

    async execute(interaction) {
        if (!isAdminUser(interaction)) {
            return interaction.reply({ content: '❌ This command is restricted to administrators.', flags: 64 });
        }
        await interaction.deferReply({ flags: 64 });

        const action = interaction.options.getString('action', true);
        const pickedYear = interaction.options.getInteger('year');
        const target = interaction.options.getUser('user');

        if (action === 'set-year') {
            if (!pickedYear) {
                return interaction.editReply({ embeds: [summaryEmbed('🎊 Recap year', ['❌ Provide a year: `/yearly-recap action:set-year year:2026`.'])] });
            }
            yearlyRecap.setRecapYear(pickedYear);
            return interaction.editReply({
                embeds: [summaryEmbed('🎊 Recap year saved', [`The configured reporting year is now **${pickedYear}**.`])]
            });
        }

        const year = pickedYear ?? yearlyRecap.resolveRecapYear();

        if (action === 'status') {
            const status = yearlyRecap.getRecapStatus(year);
            const configured = yearlyRecap.getConfiguredRecapYear();
            return interaction.editReply({
                embeds: [summaryEmbed(`📊 Yearly recap status — ${year}`, [
                    `**Sent:** ${status.sent}`,
                    `**Failed (DMs closed/unreachable):** ${status.failed}`,
                    `**Users with tracked stats:** ${status.tracked}`,
                    `**Configured reporting year:** ${configured ?? `not set (defaults to current year; ${year})`}`,
                    '',
                    'Automatic DMs run during the first 7 days of January for the configured year (or the previous year when no year is configured).'
                ])]
            });
        }

        if (action === 'preview') {
            const user = target || interaction.user;
            const recap = yearlyRecap.getAnnualRecap(user.id, year);
            if (!recap.eligible) {
                return interaction.editReply({
                    embeds: [summaryEmbed('🎊 Recap preview', [`No tracked activity for **${user.username}** in **${year}**.`])]
                });
            }
            let member = null;
            try {
                member = await interaction.guild?.members?.fetch?.(user.id);
            } catch { member = null; }
            const username = member?.displayName || user.globalName || user.username || user.id;
            const avatarBuffer = await yearlyRecap.fetchAvatarBuffer(user);
            let png = null;
            try {
                png = await yearlyRecap.renderRecapCard(recap, username, avatarBuffer);
            } catch { png = null; }
            const embed = yearlyRecap.buildRecapEmbed(recap, { username, withImage: Boolean(png) });
            return interaction.editReply({
                embeds: [embed],
                files: png ? [new AttachmentBuilder(png, { name: 'yearly-recap.png' })] : []
            });
        }

        if (action === 'send') {
            const summary = await yearlyRecap.sendYearlyRecaps(interaction.client, {
                year,
                onlyUserId: target?.id || null
            });
            return interaction.editReply({
                embeds: [summaryEmbed(`📨 Yearly recap DMs — ${year}`, [
                    target ? `**Target:** <@${target.id}>` : '**Target:** all eligible server members',
                    '',
                    `✅ **Sent:** ${summary.sent}`,
                    `📭 **Failed (DM closed/unreachable):** ${summary.failed}`,
                    `⏭️ **Skipped (ineligible or already sent):** ${summary.skipped}`,
                    `👥 **Checked members:** ${summary.total}`
                ])]
            });
        }

        return interaction.editReply({ embeds: [summaryEmbed('🎊 Yearly recap', ['❌ Unknown action.'])] });
    }
};
