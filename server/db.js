const { createClient } = require('@libsql/client');

if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
    throw new Error(
        'Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN environment variables.'
    );
}

const db = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
});

// Small helpers so the endpoints stay readable.
// getOne: first row or undefined. getAll: every row. run: insert/update/delete.
async function getOne(sql, args = []) {
    const result = await db.execute({ sql, args });
    return result.rows[0];
}

async function getAll(sql, args = []) {
    const result = await db.execute({ sql, args });
    return result.rows;
}

async function run(sql, args = []) {
    return db.execute({ sql, args });
}

async function initDatabase() {
    // Add avatar column to databases created before profile photos existed
    try { await db.execute('ALTER TABLE users ADD COLUMN avatar TEXT DEFAULT \'\''); } catch (e) { /* already exists */ }
    try { await db.execute('ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* already exists */ }
    try { await db.execute('ALTER TABLE movements ADD COLUMN customer TEXT DEFAULT \'\''); } catch (e) { /* already exists */ }
    try { await db.execute('ALTER TABLE users ADD COLUMN totp_secret TEXT DEFAULT \'\''); } catch (e) { /* already exists */ }
    try { await db.execute('ALTER TABLE products ADD COLUMN image TEXT DEFAULT \'\''); } catch (e) { /* already exists */ }
    await db.batch([
        `CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            username TEXT NOT NULL UNIQUE,
            email TEXT DEFAULT '',
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('admin', 'staff')),
            active INTEGER NOT NULL DEFAULT 1,
            recovery_code_hash TEXT,
            avatar TEXT DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            colour TEXT NOT NULL DEFAULT '#f26a1b'
        )`,
        `CREATE TABLE IF NOT EXISTS products (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sku TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            category_id INTEGER REFERENCES categories(id),
            cost REAL NOT NULL DEFAULT 0,
            price REAL NOT NULL DEFAULT 0,
            stock INTEGER NOT NULL DEFAULT 0,
            reorder_point INTEGER NOT NULL DEFAULT 5
        )`,
        `CREATE TABLE IF NOT EXISTS movements (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            type TEXT NOT NULL CHECK (type IN ('purchase', 'sale', 'return', 'damage')),
            product_id INTEGER NOT NULL REFERENCES products(id),
            quantity INTEGER NOT NULL,
            unit_price REAL NOT NULL DEFAULT 0,
            date TEXT NOT NULL,
            recorded_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS expenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            description TEXT NOT NULL,
            category TEXT DEFAULT '',
            amount REAL NOT NULL,
            date TEXT NOT NULL,
            recorded_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            actor TEXT NOT NULL,
            action TEXT NOT NULL,
            detail TEXT DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS customers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            phone TEXT DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS suppliers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            phone TEXT DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            business_name TEXT NOT NULL DEFAULT 'NB Enterprise',
            full_name TEXT NOT NULL DEFAULT 'Nana Boakye Enterprise',
            currency TEXT NOT NULL DEFAULT 'GH₵',
            default_reorder INTEGER NOT NULL DEFAULT 5
        )`,
        `INSERT OR IGNORE INTO settings (id) VALUES (1)`,
    ], 'write');
}

module.exports = { db, getOne, getAll, run, initDatabase };