const serverConfig = require('./serverConfig');

function configuredChannelId(guildId, setting, fallback) {
    return serverConfig.getChannelId(guildId, setting, fallback);
}

function isConfiguredChannel(interaction, fallback, setting = 'economy') {
    return interaction.channelId === configuredChannelId(interaction.guildId, setting, fallback);
}

const HOME_GUILD_ID = '1504365030877954158';

/*
 * Global commands (/daily, /work, /commands-list) stay locked to their
 * economy channel inside the main server only. In every other server they
 * work normally; no guild context (old tests / DMs) counts as home.
 */
function isHomeGuildInteraction(interaction) {
    const homeGuild = process.env.GUILD_ID || HOME_GUILD_ID;
    const guildId = interaction?.guildId || interaction?.guild?.id || null;
    return !guildId || guildId === homeGuild;
}

module.exports = { configuredChannelId, isConfiguredChannel, isHomeGuildInteraction, HOME_GUILD_ID };
