const fs = require('fs');

/*
 * SQLite refuses every write with SQLITE_READONLY_DBMOVED once the database
 * file has been moved, deleted or replaced under an open handle (host backup
 * restore, panel file upload, node move). The only cure is to close the stale
 * handle and open the file again.
 *
 * This wrapper keeps the normal better-sqlite3 API but transparently reopens
 * the file and retries the call once on that error. Prepared statements and
 * transaction functions cached by modules stay valid because they refresh
 * themselves whenever the connection generation changes.
 *
 * Recovery is owned by the outermost call: inside a transaction, statements
 * rethrow DBMOVED without reopening (reopening there would autocommit half the
 * work on the new connection); the outermost transaction wrapper reopens and
 * retries the whole callback once, so a transaction is still all-or-nothing.
 */
function isDbMovedError(error) {
    return Boolean(error) && error.code === 'SQLITE_READONLY_DBMOVED';
}

function createResilientDatabase(Database, dbPath, options = {}) {
    const log = options.log ?? console.log;
    const errorLog = options.errorLog ?? console.error;
    let connection = options.connection ?? new Database(dbPath);
    let generation = 0;
    let transactionDepth = 0;

    function validateSchema(candidate) {
        if (!options.requiredSchema) {
            const hasUsers = candidate.prepare(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'"
            ).get();
            if (!hasUsers) throw new Error('replacement file has no users table');
            return;
        }
        const columnsByTable = new Map();
        for (const row of candidate.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
            const columns = candidate.prepare(`PRAGMA table_info("${row.name.replace(/"/g, '""')}")`).all()
                .map(column => column.name);
            columnsByTable.set(row.name, new Set(columns));
        }
        for (const [table, columns] of Object.entries(options.requiredSchema)) {
            const actual = columnsByTable.get(table);
            if (!actual) throw new Error(`replacement file is missing table ${table}`);
            for (const column of columns) {
                if (!actual.has(column)) throw new Error(`replacement file is missing column ${table}.${column}`);
            }
        }
    }

    function reopen() {
        let next = null;
        try {
            if (!fs.existsSync(dbPath)) throw new Error('database file is missing');
            next = new Database(dbPath);
            validateSchema(next);
        } catch (error) {
            try { next?.close(); } catch { /* never opened */ }
            errorLog(`[database] Unable to reopen ${dbPath} after it moved: ${error.message}`);
            return false;
        }
        try { connection.close(); } catch { /* stale handle */ }
        connection = next;
        generation += 1;
        log(`[database] ${dbPath} was moved or replaced — reconnected.`);
        return true;
    }

    function retryOnMoved(operation, { allowInTransaction = false } = {}) {
        try {
            return operation();
        } catch (error) {
            if (!isDbMovedError(error)) throw error;
            if (!allowInTransaction && (connection.inTransaction || transactionDepth > 0)) throw error;
            if (!reopen()) throw error;
            return operation();
        }
    }

    function prepare(sql) {
        let statement = null;
        let statementGeneration = -1;
        let proxy;

        const refresh = () => {
            if (statementGeneration !== generation) {
                statement = connection.prepare(sql);
                statementGeneration = generation;
            }
        };
        refresh();

        proxy = new Proxy({}, {
            get(_target, prop) {
                refresh();
                const value = Reflect.get(statement, prop, statement);
                if (typeof value !== 'function') return value;
                return (...args) => retryOnMoved(() => {
                    refresh();
                    const method = statement[prop];
                    const result = Reflect.apply(method, statement, args);
                    return result === statement ? proxy : result;
                });
            }
        });
        return proxy;
    }

    function exec(sql) {
        return retryOnMoved(() => connection.exec(sql));
    }

    function runTransactionNow(fn, variant, args) {
        const runner = connection.transaction(fn);
        return variant ? runner[variant](...args) : runner(...args);
    }

    function transaction(fn) {
        const call = (variant, args) => {
            transactionDepth += 1;
            try {
                if (transactionDepth > 1) {
                    // Nested: the outermost transaction retries the whole unit.
                    return runTransactionNow(fn, variant, args);
                }
                return retryOnMoved(
                    () => runTransactionNow(fn, variant, args),
                    { allowInTransaction: true }
                );
            } finally {
                transactionDepth -= 1;
            }
        };
        const wrapped = (...args) => call(null, args);
        for (const variant of ['deferred', 'immediate', 'exclusive']) {
            wrapped[variant] = (...args) => call(variant, args);
        }
        return wrapped;
    }

    return new Proxy({}, {
        get(_target, prop) {
            if (prop === 'prepare') return prepare;
            if (prop === 'exec') return exec;
            if (prop === 'transaction') return transaction;
            const value = connection[prop];
            if (typeof value !== 'function') return value;
            return (...args) => retryOnMoved(() => connection[prop](...args));
        }
    });
}

module.exports = { createResilientDatabase };
