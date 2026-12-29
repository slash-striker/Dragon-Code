const fs = require('fs');

/*
 * SQLite refuses every write with SQLITE_READONLY_DBMOVED once the database
 * file has been moved, deleted or replaced under an open handle (host backup
 * restore, panel file upload, node move). The only cure is to close the stale
 * handle and open the file again.
 *
 * This wrapper keeps the normal better-sqlite3 API and has ONE recovery path:
 * run the call; on SQLITE_READONLY_DBMOVED reopen the file and run the same
 * call once more. Prepared statements are looked up by SQL text per
 * connection, so a cached wrapper keeps working after the reopen.
 *
 * Inside a transaction the statements rethrow the error; the outermost
 * transaction wrapper reopens and retries the whole callback once, so a
 * transaction stays all-or-nothing.
 */
function isDbMovedError(error) {
    return Boolean(error) && error.code === 'SQLITE_READONLY_DBMOVED';
}

function createResilientDatabase(Database, dbPath, options = {}) {
    const log = options.log ?? console.log;
    const errorLog = options.errorLog ?? console.error;
    let connection = options.connection ?? new Database(dbPath);
    let transactionDepth = 0;
    const statements = new Map();

    function reopen() {
        let next;
        try {
            if (!fs.existsSync(dbPath)) throw new Error('database file is missing');
            next = new Database(dbPath);
        } catch (error) {
            try { next?.close(); } catch { /* never opened */ }
            errorLog(`[database] Unable to reopen ${dbPath}: ${error.message}`);
            return false;
        }
        try { connection.close(); } catch { /* stale handle */ }
        connection = next;
        statements.clear();
        log(`[database] ${dbPath} was moved or replaced — reopened.`);
        return true;
    }

    function reopenAndRetry(operation, { wholeTransaction = false } = {}) {
        try {
            return operation();
        } catch (error) {
            if (!isDbMovedError(error)) throw error;
            if (!wholeTransaction && (transactionDepth > 0 || connection.inTransaction)) throw error;
            if (!reopen()) throw error;
            return operation();
        }
    }

    function statementFor(sql) {
        let statement = statements.get(sql);
        if (!statement) {
            statement = connection.prepare(sql);
            statements.set(sql, statement);
        }
        return statement;
    }

    function prepare(sql) {
        reopenAndRetry(() => { statementFor(sql); });
        let proxy;
        proxy = new Proxy({}, {
            get(_target, prop) {
                return reopenAndRetry(() => {
                    const statement = statementFor(sql);
                    const value = statement[prop];
                    if (typeof value !== 'function') return value;
                    return (...args) => reopenAndRetry(() => {
                        const current = statementFor(sql);
                        const result = current[prop](...args);
                        return result === current ? proxy : result;
                    });
                });
            }
        });
        return proxy;
    }

    function exec(sql) {
        return reopenAndRetry(() => connection.exec(sql));
    }

    function transaction(fn) {
        const runNow = (variant, args) => {
            const runner = connection.transaction(fn);
            return variant ? runner[variant](...args) : runner(...args);
        };
        const call = (variant, args) => {
            if (transactionDepth > 0) {
                transactionDepth += 1;
                try {
                    return runNow(variant, args);
                } finally {
                    transactionDepth -= 1;
                }
            }
            transactionDepth = 1;
            try {
                return reopenAndRetry(() => runNow(variant, args), { wholeTransaction: true });
            } finally {
                transactionDepth = 0;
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
            return (...args) => reopenAndRetry(() => connection[prop](...args));
        }
    });
}

module.exports = { createResilientDatabase };
