require('dotenv').config();
const { REST, Routes } = require('discord.js');
const commandRegistry = require('./systems/discord/commandRegistry');

/*
 * Registers every slash command with Discord and refreshes the cached manifest
 * used by the bot at boot.
 *
 *   /daily /work /fish /help /commands-list → GLOBAL commands (every server)
 *   everything else                        → guild-only in GUILD_ID
 *
 * DISCORD_MAX_COMMANDS caps applications at 100 slash commands.
 */
const DISCORD_MAX_COMMANDS = 100;

const rest = new REST({ version: '10' }).setToken(process.env.BOT_TOKEN);
const clientId = process.env.CLIENT_ID;
const guildId = process.env.GUILD_ID || null;

(async () => {
    try {
        console.log('🚀 Deploying slash commands...');

        const entries = commandRegistry.writeManifest();
        const { global, guild } = commandRegistry.splitByScope(entries);
        const total = global.length + guild.length;
        if (total > DISCORD_MAX_COMMANDS) {
            console.warn(`⚠️ ${total} commands exceed Discord's ${DISCORD_MAX_COMMANDS} limit — deployment will fail.`);
        }

        if (!guildId) {
            await rest.put(
                Routes.applicationCommands(clientId),
                { body: entries.map(entry => entry.data) }
            );
            console.log(`✅ Deployed ${entries.length} commands globally`);
            return;
        }

        await rest.put(
            Routes.applicationCommands(clientId),
            { body: global.map(entry => entry.data) }
        );
        console.log(`✅ Deployed ${global.length} global commands: ${global.map(entry => `/${entry.name}`).join(', ')}`);

        await rest.put(
            Routes.applicationGuildCommands(clientId, guildId),
            { body: guild.map(entry => entry.data) }
        );
        console.log(`✅ Deployed ${guild.length} guild commands to ${guildId}`);
    } catch (err) {
        console.error(err);
    }
})();
