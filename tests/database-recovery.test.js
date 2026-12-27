/*
 * Tests for the self-healing database wrapper. Uses throwaway databases in
 * the system temp folder, never the real economy.db.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createResilientDatabase } = require('../systems/util/resilientDatabase');

function makeTempDb() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dragon-db-recovery-'));
    const file = path.join(dir, 'economy.db');
    const seed = new Database(file);
    seed.exec(`
        CREATE TABLE users (userId TEXT PRIMARY KEY, xp INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, amount INTEGER NOT NULL DEFAULT 0);
    `);
    seed.prepare('INSERT INTO users (userId, xp) VALUES (?, ?)').run('u1', 1);
    seed.close();
    return { dir, file };
}

function replaceFile(file, source) {
    const staging = path.join(path.dirname(file), `staging-${Date.now()}-${Math.random()}.db`);
    fs.writeFileSync(staging, source);
    fs.renameSync(staging, file);
}

test('database recovery: cached transaction, statement and exec recover after the DB file is replaced', () => {
    const { dir, file } = makeTempDb();
    const logs = [];
    const errors = [];
    const db = createResilientDatabase(Database, file, {
        log: message => logs.push(message),
        errorLog: message => errors.push(message)
    });
    try {
        const insert = db.prepare('INSERT INTO users (userId, xp) VALUES (?, ?)');
        const bump = db.transaction(id => {
            db.prepare('UPDATE users SET xp = xp + 1 WHERE userId = ?').run(id);
            db.prepare('INSERT INTO users (userId, xp) VALUES (?, ?)').run('u5', 5);
        });

        insert.run('u2', 2);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);

        // A backup restore / panel upload replaces economy.db under the open handle.
        replaceFile(file, fs.readFileSync(file));

        // The cached transaction must recover as one unit and apply exactly once.
        assert.equal(bump('u1'), undefined);
        assert.equal(db.prepare("SELECT xp FROM users WHERE userId = 'u1'").get().xp, 2, 'update applied once');
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE userId = 'u5'").get().n, 1, 'insert applied once');
        assert.equal(logs.filter(line => /reconnected/.test(line)).length, 1);
        assert.equal(errors.length, 0);

        // Cached statement and fresh prepare use the healed connection.
        insert.run('u3', 3);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 4);

        // A second replacement must also heal, this time from db.exec().
        replaceFile(file, fs.readFileSync(file));
        assert.doesNotThrow(() => db.exec("INSERT INTO users (userId, xp) VALUES ('u4', 4)"));
        assert.equal(logs.filter(line => /reconnected/.test(line)).length, 2);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 5);

        const check = new Database(file, { readonly: true });
        assert.equal(check.prepare('SELECT COUNT(*) AS n FROM users').get().n, 5);
        check.close();
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('database recovery: missing and older-schema files are refused, and a restored file heals', () => {
    const { dir, file } = makeTempDb();
    const logs = [];
    const errors = [];
    const db = createResilientDatabase(Database, file, {
        log: message => logs.push(message),
        errorLog: message => errors.push(message),
        requiredSchema: {
            users: ['userId', 'xp'],
            ledger: ['id', 'amount']
        }
    });
    try {
        const snapshot = fs.readFileSync(file);

        // Missing file: refused, original DBMOVED error is kept.
        const movedAway = path.join(dir, 'moved.db');
        fs.renameSync(file, movedAway);
        assert.throws(
            () => db.prepare('INSERT INTO users (userId, xp) VALUES (?, ?)').run('u9', 9),
            error => error.code === 'SQLITE_READONLY_DBMOVED'
        );
        assert.match(errors.at(-1), /database file is missing/);
        assert.equal(logs.length, 0);

        // Renaming the same file back restores the original path, so writes work again.
        fs.renameSync(movedAway, file);
        assert.doesNotThrow(() => db.prepare('INSERT INTO users (userId, xp) VALUES (?, ?)').run('u9', 9));
        assert.equal(logs.length, 0);

        // Older backup: users exists but a newer column is missing → refused.
        const oldPath = path.join(dir, 'old.db');
        const old = new Database(oldPath);
        old.exec('CREATE TABLE users (userId TEXT PRIMARY KEY)');
        old.close();
        replaceFile(file, fs.readFileSync(oldPath));
        assert.throws(
            () => db.prepare('INSERT INTO users (userId, xp) VALUES (?, ?)').run('u10', 10),
            error => error.code === 'SQLITE_READONLY_DBMOVED'
        );
        assert.match(errors.at(-1), /missing column users\.xp/);

        // All columns present but a required table is missing → refused too.
        const noLedgerPath = path.join(dir, 'noledger.db');
        const noLedger = new Database(noLedgerPath);
        noLedger.exec('CREATE TABLE users (userId TEXT PRIMARY KEY, xp INTEGER)');
        noLedger.close();
        replaceFile(file, fs.readFileSync(noLedgerPath));
        assert.throws(
            () => db.prepare('INSERT INTO users (userId, xp) VALUES (?, ?)').run('u11', 11),
            error => error.code === 'SQLITE_READONLY_DBMOVED'
        );
        assert.match(errors.at(-1), /missing table ledger/);
        assert.equal(logs.length, 0, 'invalid files never reconnect');

        // Restoring the real file lets the very next call heal.
        replaceFile(file, snapshot);
        db.prepare('INSERT INTO users (userId, xp) VALUES (?, ?)').run('u12', 12);
        assert.equal(logs.filter(line => /reconnected/.test(line)).length, 1);
        assert.equal(errors.length, 3);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
