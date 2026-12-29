/*
 * Single source of truth for the slash command list.
 *
 *  • buildManifest()  — loads every commands/*.js file once and collects its
 *                       slash definition (name + JSON).
 *  • writeManifest()  — saves that list to systems/discord/slash-manifest.json
 *                       so the bot can register/refresh commands at boot
 *                       WITHOUT loading every command file.
 *  • readManifest()   — reads the cached list; returns null when it is missing
 *                       or stale (a command file was added, removed or edited),
 *                       so the caller rebuilds it.
 *  • splitByScope()   — separates GLOBAL commands (usable in every server) from
 *                       the guild-only commands.
 */
const fs = require('fs');
const path = require('path');

const COMMANDS_DIR = path.join(__dirname, '..', '..', 'commands');
const MANIFEST_PATH = path.join(__dirname, 'slash-manifest.json');

/*
 * These commands are registered globally (Routes.applicationCommands) so they
 * work in every server the bot joins. Everything else stays guild-only in
 * GUILD_ID.
 */
const GLOBAL_COMMAND_NAMES = new Set(['daily', 'work', 'fish', 'help', 'commands-list']);

function listCommandFiles() {
    return fs.readdirSync(COMMANDS_DIR).filter(file => file.endsWith('.js')).sort();
}

function loadCommandFile(file) {
    const command = require(path.join(COMMANDS_DIR, file));
    if (!command?.data) return null;
    const name = String(command.data.name || '').trim().toLowerCase();
    if (!name) return null;
    const data = typeof command.data.toJSON === 'function' ? command.data.toJSON() : command.data;
    return { file, name, data };
}

function buildManifest() {
    const entries = [];
    const seenNames = new Map();
    for (const file of listCommandFiles()) {
        try {
            const entry = loadCommandFile(file);
            if (!entry) {
                console.warn(`Skipping ${file}: command has no name.`);
                continue;
            }
            if (seenNames.has(entry.name)) {
                console.warn(
                    `Skipping duplicate slash command "${entry.name}" from ${file}; ` +
                    `already provided by ${seenNames.get(entry.name)}.`
                );
                continue;
            }
            seenNames.set(entry.name, file);
            entries.push(entry);
        } catch (error) {
            console.error(`Failed to load command ${file}:`, error.message);
        }
    }
    return entries;
}

function writeManifest() {
    const entries = buildManifest();
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify({
        generatedAt: Date.now(),
        commands: entries
    }, null, 2));
    return entries;
}

function readManifest() {
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    } catch {
        return null;
    }
    if (!Array.isArray(parsed?.commands)) return null;
    const files = listCommandFiles();
    if (files.length !== parsed.commands.length) return null;
    const fileSet = new Set(files);
    for (const entry of parsed.commands) {
        if (!entry?.file || !entry?.name || !entry?.data || !fileSet.has(entry.file)) return null;
        try {
            const mtime = fs.statSync(path.join(COMMANDS_DIR, entry.file)).mtimeMs;
            if (mtime > Number(parsed.generatedAt || 0)) return null;
        } catch {
            return null;
        }
    }
    // A file that compiles to no command (no data) keeps the counts equal only
    // if it was in the manifest too, so also compare the joined file list.
    const manifestFiles = parsed.commands.map(entry => entry.file).sort().join('|');
    const diskFiles = [...files].sort().join('|');
    if (manifestFiles !== diskFiles) {
        // Allow a file with no data to be skipped only when it is still listed
        // on disk and the counts differ — that means the manifest is stale.
        return null;
    }
    return parsed.commands;
}

function splitByScope(entries) {
    const global = [];
    const guild = [];
    for (const entry of entries) {
        (GLOBAL_COMMAND_NAMES.has(entry.name) ? global : guild).push(entry);
    }
    return { global, guild };
}

module.exports = {
    COMMANDS_DIR,
    MANIFEST_PATH,
    GLOBAL_COMMAND_NAMES,
    listCommandFiles,
    loadCommandFile,
    buildManifest,
    writeManifest,
    readManifest,
    splitByScope
};
