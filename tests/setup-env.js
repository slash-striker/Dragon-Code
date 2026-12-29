/*
 * Test preload: point the bot at throwaway files in the system temp folder so
 * a test run can never open, change or delete real player data (economy.db,
 * lottery.json).
 *
 * Loaded with `node --require ./tests/setup-env.js --test ...` (see the
 * package.json test script). If a test is started without the preload while
 * Node's test runner is active, database.js has the same guard built in.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.env.DRAGON_DB_PATH) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dragon-code-test-'));
    const dbPath = path.join(dir, 'economy.db');
    process.env.DRAGON_DB_PATH = dbPath;
    process.on('exit', () => {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    });
}

if (!process.env.DRAGON_LOTTERY_PATH) {
    process.env.DRAGON_LOTTERY_PATH = path.join(
        path.dirname(process.env.DRAGON_DB_PATH),
        'lottery.json'
    );
}
