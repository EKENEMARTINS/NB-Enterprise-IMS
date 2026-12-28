const fs = require('fs');
const path = require('path');

// Local development: load server/.env if it exists.
// On a host there is no .env file — variables come from the host.
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath) && process.loadEnvFile) {
    process.loadEnvFile(envPath);
}

const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const cookieSession = require('cookie-session');
const { db, getOne, getAll, run, initDatabase } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '2mb' }));
if (!process.env.SESSION_SECRET && (process.env.NODE_ENV === 'production' || process.env.RENDER)) {
    console.error('SESSION_SECRET must be set in production. Refusing to start.');
    process.exit(1);
}
app.set('trust proxy', 1);
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (req.secure) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
});
app.use(cookieSession({
    name: 'nb-session',
    keys: [process.env.SESSION_SECRET || 'local-dev-only-secret'],
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER),
}));

// Serve the website files from the project root
// Never serve backend code or config as static files
app.use('/server', (req, res) => {
    res.status(404).sendFile(path.join(__dirname, '..', '404.html'));
});

app.use(express.static(path.join(__dirname, '..')));

// ---- Helpers ----
function passwordIsStrong(password) {
    return password.length >= 8 &&
        /[a-z]/.test(password) &&
        /[A-Z]/.test(password) &&
        /[0-9]/.test(password) &&
        /[^A-Za-z0-9]/.test(password);
}

function makeRecoveryCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const part = () => Array.from({ length: 4 },
        () => chars[Math.floor(Math.random() * chars.length)]).join('');
    return `NB-${part()}-${part()}-${part()}`;
}

function publicUser(user) {
    return {
        id: Number(user.id),
        name: user.name,
        username: user.username,
        email: user.email,
        role: user.role,
        active: Boolean(user.active),
        avatar: user.avatar || '',
    };
}

// Guard: only signed-in, active users pass
async function audit(req, action, detail) {
    try {
        await run('INSERT INTO audit_log (actor, action, detail) VALUES (?, ?, ?)',
            [req.user ? req.user.name : 'system', action, detail || '']);
    } catch (e) { /* audit must never break the request */ }
}

async function requireLogin(req, res, next) {
    if (!req.session.userId) {
        return res.status(401).json({ error: 'Please log in first.' });
    }
    const user = await getOne('SELECT * FROM users WHERE id = ?', [req.session.userId]);
    if (!user || !user.active ||
        Number(req.session.sessionVersion || 0) !== Number(user.session_version || 0)) {
        req.session = null;
        return res.status(401).json({ error: 'Please log in first.' });
    }
    req.user = user;
    next();
}

// Guard: only the admin passes (runs after requireLogin)
function requireAdmin(req, res, next) {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Only the admin can do this.' });
    }
    next();
}

// ---- Auth ----
// Is registration still open? Only before the first (admin) account.


// ---- Two-factor authentication (TOTP, authenticator apps) ----
function base32Encode(buf) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0, value = 0, output = '';
    for (const byte of buf) {
        value = (value << 8) | byte; bits += 8;
        while (bits >= 5) { output += chars[(value >>> (bits - 5)) & 31]; bits -= 5; }
    }
    if (bits > 0) output += chars[(value << (5 - bits)) & 31];
    return output;
}
function base32Decode(str) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0, value = 0; const bytes = [];
    for (const ch of str.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
        value = (value << 5) | chars.indexOf(ch); bits += 5;
        if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
    }
    return Buffer.from(bytes);
}
function totpCode(secret, counter) {
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(counter));
    const hash = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
    const offset = hash[hash.length - 1] & 15;
    const code = ((hash[offset] & 127) << 24) | (hash[offset + 1] << 16) |
        (hash[offset + 2] << 8) | hash[offset + 3];
    return String(code % 1000000).padStart(6, '0');
}
function totpValid(secret, code) {
    if (!secret || !/^\d{6}$/.test(String(code || ''))) return false;
    const counter = Math.floor(Date.now() / 30000);
    return [counter - 1, counter, counter + 1].some((c) => totpCode(secret, c) === String(code));
}

// ---- Login / recovery rate limiting ----
const failedAttempts = new Map();
function attemptKey(req, username) {
    return req.ip + '|' + String(username || '').trim().toLowerCase();
}
function tooManyAttempts(req, username) {
    const entry = failedAttempts.get(attemptKey(req, username));
    if (!entry) return false;
    if (Date.now() - entry.firstAt > 15 * 60 * 1000) {
        failedAttempts.delete(attemptKey(req, username));
        return false;
    }
    return entry.count >= 8;
}
function recordFailure(req, username) {
    const key = attemptKey(req, username);
    const entry = failedAttempts.get(key);
    if (!entry || Date.now() - entry.firstAt > 15 * 60 * 1000) {
        failedAttempts.set(key, { count: 1, firstAt: Date.now() });
    } else {
        entry.count++;
    }
}
function clearFailures(req, username) {
    failedAttempts.delete(attemptKey(req, username));
}

app.get('/api/registration-status', async (req, res) => {
    const row = await getOne('SELECT COUNT(*) AS n FROM users');
    res.json({ open: Number(row.n) === 0 });
});

app.post('/api/register', async (req, res) => {
    const { name, username, email, password } = req.body;
    const countRow = await getOne('SELECT COUNT(*) AS n FROM users');

    if (Number(countRow.n) > 0) {
        return res.status(403).json({
        error: 'Registration is closed. Only the admin can create accounts.',
        });
    }
    if (!name || !username || !password) {
        return res.status(400).json({ error: 'Name, username and password are required.' });
    }
    if (!passwordIsStrong(password)) {
        return res.status(400).json({ error: 'Password is too weak.' });
    }

    const recoveryCode = makeRecoveryCode();
    const info = await run(`
        INSERT INTO users (name, username, email, password_hash, role, recovery_code_hash)
        VALUES (?, ?, ?, ?, 'admin', ?)
    `, [
        name.trim(),
        username.trim(),
        (email || '').trim(),
        await bcrypt.hash(password, 12),
        await bcrypt.hash(recoveryCode, 12),
    ]);

    req.session.userId = Number(info.lastInsertRowid);
    const user = await getOne('SELECT * FROM users WHERE id = ?', [req.session.userId]);
    res.status(201).json({ user: publicUser(user), recoveryCode });
});

app.post('/api/login', async (req, res) => {
    const { username, password, totp } = req.body;
    if (tooManyAttempts(req, username)) {
        return res.status(429).json({ error: 'Too many failed attempts. Wait 15 minutes and try again.' });
    }
    const user = await getOne(
        'SELECT * FROM users WHERE username = ?',
        [(username || '').trim()]
    );

    if (!user || !user.active || !(await bcrypt.compare(password || '', user.password_hash))) {
        recordFailure(req, username);
        return res.status(401).json({
        error: 'Wrong username or password, or this account is deactivated.',
        });
    }

    if (user.totp_secret && !totpValid(user.totp_secret, totp)) {
        recordFailure(req, username);
        return res.status(401).json({ error: 'Enter the 6-digit code from your authenticator app.', needsTotp: true });
    }
    clearFailures(req, username);
    req.session.userId = Number(user.id);
    req.session.sessionVersion = Number(user.session_version || 0);
    res.json({ user: publicUser(user) });
});

app.post('/api/logout', (req, res) => {
    req.session = null;
    res.json({ ok: true });
});

app.get('/api/me', requireLogin, (req, res) => {
    res.json({ user: publicUser(req.user) });
});

app.post('/api/forgot-password', async (req, res) => {
    const { username, recoveryCode, newPassword } = req.body;
    if (tooManyAttempts(req, username)) {
        return res.status(429).json({ error: 'Too many failed attempts. Wait 15 minutes and try again.' });
    }
    const user = await getOne(
        'SELECT * FROM users WHERE username = ?',
        [(username || '').trim()]
    );

    const codeMatches = user && user.recovery_code_hash &&
        await bcrypt.compare((recoveryCode || '').trim().toUpperCase(), user.recovery_code_hash);

    if (!codeMatches) {
        recordFailure(req, username);
        return res.status(401).json({ error: 'Username or recovery code is wrong.' });
    }
    clearFailures(req, username);
    if (!passwordIsStrong(newPassword || '')) {
        return res.status(400).json({ error: 'New password is too weak.' });
    }

    const freshCode = makeRecoveryCode();
    await run(
        'UPDATE users SET password_hash = ?, recovery_code_hash = ? WHERE id = ?',
        [await bcrypt.hash(newPassword, 12), await bcrypt.hash(freshCode, 12), user.id]
    );

    res.json({ ok: true, recoveryCode: freshCode });
});

app.post('/api/change-password', requireLogin, async (req, res) => {
    const { currentPassword, newPassword } = req.body;

    if (!(await bcrypt.compare(currentPassword || '', req.user.password_hash))) {
        return res.status(401).json({ error: 'Current password is wrong.' });
    }
    if (!passwordIsStrong(newPassword || '')) {
        return res.status(400).json({ error: 'New password is too weak.' });
    }

    await run(
        'UPDATE users SET password_hash = ? WHERE id = ?',
        [await bcrypt.hash(newPassword, 12), req.user.id]
    );
    res.json({ ok: true });
});

// Profile photo: stored as a small data URL on the user row
app.post('/api/profile-avatar', requireLogin, async (req, res) => {
    const { avatar } = req.body || {};
    if (typeof avatar !== 'string' ||
        !(avatar === '' || avatar.startsWith('data:image/'))) {
        return res.status(400).json({ error: 'Please choose an image file.' });
    }
    if (avatar.length > 1500000) {
        return res.status(400).json({ error: 'Image is too large. Please choose a smaller photo.' });
    }
    await run('UPDATE users SET avatar = ? WHERE id = ?', [avatar, req.user.id]);
    const user = await getOne('SELECT * FROM users WHERE id = ?', [req.user.id]);
    res.json({ user: publicUser(user) });
});

app.post('/api/new-recovery-code', requireLogin, async (req, res) => {
    const recoveryCode = makeRecoveryCode();
    await run(
        'UPDATE users SET recovery_code_hash = ? WHERE id = ?',
        [await bcrypt.hash(recoveryCode, 12), req.user.id]
    );
    res.json({ recoveryCode });
});

// ---- Accounts management (admin only) ----
app.get('/api/users', requireLogin, requireAdmin, async (req, res) => {
    const users = await getAll('SELECT * FROM users ORDER BY role, name');
    res.json({ users: users.map(publicUser) });
});

app.post('/api/users', requireLogin, requireAdmin, async (req, res) => {
    const { name, username, password } = req.body;
    if (!name || !username || !password) {
        return res.status(400).json({ error: 'Name, username and password are required.' });
    }
    if (!passwordIsStrong(password)) {
        return res.status(400).json({ error: 'Temporary password is too weak.' });
    }
    const existing = await getOne('SELECT id FROM users WHERE username = ?', [username.trim()]);
    if (existing) {
        return res.status(409).json({ error: 'That username is already taken.' });
    }

    const recoveryCode = makeRecoveryCode();
    const info = await run(`
        INSERT INTO users (name, username, password_hash, role, recovery_code_hash)
        VALUES (?, ?, ?, 'staff', ?)
    `, [
        name.trim(),
        username.trim(),
        await bcrypt.hash(password, 12),
        await bcrypt.hash(recoveryCode, 12),
    ]);
    const user = await getOne('SELECT * FROM users WHERE id = ?', [Number(info.lastInsertRowid)]);
    res.status(201).json({ user: publicUser(user), recoveryCode });
});

app.patch('/api/users/:id/active', requireLogin, requireAdmin, async (req, res) => {
    const user = await getOne('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user || user.role === 'admin') {
        return res.status(400).json({ error: 'This account cannot be changed.' });
    }
    await run('UPDATE users SET active = ? WHERE id = ?', [req.body.active ? 1 : 0, user.id]);
    res.json({ ok: true });
});

app.post('/api/users/:id/reset-password', requireLogin, requireAdmin, async (req, res) => {
    const user = await getOne('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user || user.role === 'admin') {
        return res.status(400).json({ error: 'This account cannot be changed.' });
    }
    if (!passwordIsStrong(req.body.newPassword || '')) {
        return res.status(400).json({ error: 'New password is too weak.' });
    }
    const recoveryCode = makeRecoveryCode();
    await run(
        'UPDATE users SET password_hash = ?, recovery_code_hash = ? WHERE id = ?',
        [await bcrypt.hash(req.body.newPassword, 12), await bcrypt.hash(recoveryCode, 12), user.id]
    );
    res.json({ ok: true, recoveryCode });
});

app.delete('/api/users/:id', requireLogin, requireAdmin, async (req, res) => {
    const user = await getOne('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user || user.role === 'admin') {
        return res.status(400).json({ error: 'This account cannot be deleted.' });
    }
    await run('DELETE FROM users WHERE id = ?', [user.id]);
    res.json({ ok: true });
});

// ---- Categories ----
app.get('/api/categories', requireLogin, async (req, res) => {
    res.json({ categories: await getAll('SELECT * FROM categories ORDER BY name') });
});

app.post('/api/categories', requireLogin, requireAdmin, async (req, res) => {
    const { name, colour } = req.body;
    if (!name || !name.trim()) {
        return res.status(400).json({ error: 'Category name is required.' });
    }
    try {
        const info = await run(
        'INSERT INTO categories (name, colour) VALUES (?, ?)',
        [name.trim(), colour || '#f26a1b']
        );
        res.status(201).json({
        category: await getOne('SELECT * FROM categories WHERE id = ?', [Number(info.lastInsertRowid)]),
        });
    } catch {
        res.status(409).json({ error: 'That category already exists.' });
    }
});

app.delete('/api/categories/:id', requireLogin, requireAdmin, async (req, res) => {
    const row = await getOne(
        'SELECT COUNT(*) AS n FROM products WHERE category_id = ?',
        [req.params.id]
    );
    if (Number(row.n) > 0) {
        return res.status(409).json({
        error: 'This category still has products. Move or delete those products first.',
        });
    }
    await run('DELETE FROM categories WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
});

// ---- Products ----
app.get('/api/products', requireLogin, async (req, res) => {
    const products = await getAll(`
        SELECT p.*, c.name AS category_name, c.colour AS category_colour
        FROM products p
        LEFT JOIN categories c ON c.id = p.category_id
        ORDER BY p.name
    `);

    // Staff never receive cost prices
    if (req.user.role !== 'admin') {
        products.forEach((p) => delete p.cost);
    }
    res.json({ products });
});

app.post('/api/products', requireLogin, requireAdmin, async (req, res) => {
    const { sku, name, categoryId, cost, price, openingStock, reorderPoint } = req.body;
    if (!name || !name.trim()) {
        return res.status(400).json({ error: 'Product name is required.' });
    }
    const countRow = await getOne('SELECT COUNT(*) AS n FROM products');
    const finalSku = (sku && sku.trim()) || `NB-${String(Number(countRow.n) + 1).padStart(3, '0')}`;

    try {
        const info = await run(`
        INSERT INTO products (sku, name, category_id, cost, price, stock, reorder_point)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        `, [
            finalSku,
            name.trim(),
            categoryId || null,
            Number(cost || 0),
            Number(price || 0),
            Number(openingStock || 0),
            Number(reorderPoint ?? 5),
        ]);
        res.status(201).json({
        product: await getOne('SELECT * FROM products WHERE id = ?', [Number(info.lastInsertRowid)]),
        });
    } catch {
        res.status(409).json({ error: `SKU ${finalSku} is already used by another product.` });
    }
});

app.delete('/api/products/:id', requireLogin, requireAdmin, async (req, res) => {
    await audit(req, 'product.delete', 'id ' + req.params.id);
    await db.batch([
        { sql: 'DELETE FROM movements WHERE product_id = ?', args: [req.params.id] },
        { sql: 'DELETE FROM products WHERE id = ?', args: [req.params.id] },
    ], 'write');
    res.json({ ok: true });
});

// Load organised product list: part categories with brand-variant products.
// Safe to run twice: existing categories/products are skipped, nothing deleted.
app.post('/api/seed-parts', requireLogin, requireAdmin, async (req, res) => {
    const CATALOGUE = {"Cases": ["Ant Saw cases", "Imitation New West cases", "Imitation small cases", "Imitation STIHL cases", "Original New West cases", "Original small cases", "Original STIHL cases", "Timber Force cases"], "Side Covers": ["A1 side covers", "A2 side covers", "Imitation side covers", "Imitation STIHL side covers", "Odii side covers", "Original side covers", "Rhinomec side covers", "Side covers (original)"], "Top Covers": ["Top covers"], "Heads": ["A1 heads", "A2 heads", "Ant Saw heads", "Imitation chainsaw heads", "Original chainsaw heads", "Original STIHL heads", "Powermatic heads", "Tecomec heads"], "Pistons & Rings": ["17/19 ring spanners", "A1 pistons", "Imitation Precision pistons", "Imitation top bearings", "Original Precision pistons", "Original STIHL pistons", "Perfect pistons", "Powermatic rings", "Precision rings", "Starter springs"], "Carburettors & Kits": ["Carb mouths", "Carburettor caps", "Carburettor shafts", "Craftop Solo carburettors", "EGL carburettors", "Imitation STIHL contact sets", "Imitation Tillotson kits", "Original carb kits", "Original STIHL contact sets", "Solo carburettors", "T/W Original STIHL contact sets", "Tillotson poles"], "Shafts": ["A1 shafts", "Ant Saw shafts", "Columbus shafts", "Craftop shafts", "Demo shafts", "EGL shafts", "Imitation Precision shafts", "Imitation R-shafts", "Odii shafts", "Ojenas shafts", "Original Precision shafts", "Original R-shafts", "Tecomec shafts"], "Starters & Springs": ["A1 starters", "A2 starters", "Imitation starters", "Line ropes", "Odii starters", "Ojenas starters", "Perfect starters", "Rubber starters", "Starter handles", "Super starters", "Timber Force starters"], "Chains": ["A1 chains", "A2 chains", "Crocodile chains", "Imitation Carlton chains", "Imitation Tiger chains", "Precision chains"], "Bars & Studs": ["A1 bars", "Bar plates", "Columbus bars", "Imitation bar nuts", "Long bar studs", "Original bar nuts", "Short bar studs"], "Poles": ["Powerman poles", "Powermatic poles", "Red poles"], "Clutches & Drums": ["Cable drums", "Complete clutch plates", "Imitation drums", "Ojenas drum", "Powermatic clutch plates", "Powermatic clutches"], "Plugs": ["A1 plugs", "Imitation Bosch plugs", "Imitation STIHL plugs", "Ojenas plugs", "Original Bosch plugs", "Original plugs", "Original STIHL plugs"], "Steers": ["Imitation steers", "Original steer bolts", "Original steers", "Powermatic steers", "Timber Force steers"], "Back Handles & Supports": ["Back handle", "Back handles", "Long supports", "Odii back handles", "Odii long support", "Powermatic back handles", "Timber Force back handles"], "Forks": ["Odii forks", "Powermatic forks"], "Flywheels & Fanwheels": ["A1 flywheels", "Fanwheels", "Powermatic fanwheels"], "Magneto & Coils": ["A1 mag plates", "Mag top clips", "Ojenas coils"], "Exhaust": ["Ojenas exhaust pipes"], "Oil System": ["New West oil diaphragms", "New West oil pumps", "Odii oil diaphragms", "Oil seal covers"], "Petrol System": ["Petrol pipes", "Petrol tank covers", "Solo petrol tanks"], "Filters & Air Cleaners": ["Fufuo air cleaners", "Petrol filters"], "Screws, Bolts, Nuts & Washers": ["10 screws", "10 washers", "8 washers", "Adjustment screws"], "Tools": ["8 T spanners", "Big pliers", "Craftop files", "Imitation flat files", "Original Horse files 3-in-1", "Plug spanners", "Tape measures"], "Small Machines": ["Small machines"], "Other Parts": ["A1 rims", "New West original sets", "Rubber clips", "Solo gas wires", "Solo gum", "Stopper wires", "Throttle triggers"]};
    const palette = ['#f26a1b', '#0a2150', '#7c3aed', '#16a34a', '#dc2626', '#0891b2'];
    let categoriesAdded = 0;
    let productsAdded = 0;
    const names = Object.keys(CATALOGUE);
    for (let i = 0; i < names.length; i++) {
        const name = names[i];
        let category = await getOne('SELECT * FROM categories WHERE name = ?', [name]);
        if (!category) {
            await run('INSERT INTO categories (name, colour) VALUES (?, ?)', [name, palette[i % palette.length]]);
            category = await getOne('SELECT * FROM categories WHERE name = ?', [name]);
            categoriesAdded++;
        }
        for (const productName of CATALOGUE[name]) {
            const existing = await getOne('SELECT id FROM products WHERE name = ?', [productName]);
            if (existing) continue;
            const count = await getOne('SELECT COUNT(*) AS n FROM products');
            const sku = 'NB-' + String(Number(count.n) + 1).padStart(3, '0');
            await run(
                'INSERT INTO products (sku, name, category_id, cost, price, stock, reorder_point) VALUES (?, ?, ?, 0, 0, 0, 5)',
                [sku, productName, category.id]
            );
            productsAdded++;
        }
    }

    // Remove all old loader categories and any products under them
    const OLD_CATEGORIES = ["Case", "Crank shaft", "Head", "Flywheel", "Magneto plate", "Starter", "Fan", "Carburettor", "Side cover", "Clutch", "Star", "Sprocket drum", "Back handle", "Long support", "Top cover", "Oil pump", "Down plate", "Exhaust pipe", "Oil tank", "Fork", "Steer", "Top bearing", "Clutch / Sprocket bearing", "Bar plate", "Flywheel key", "Oil seal", "Petrol filter", "Adjustment screw", "Stopper wire", "17 stud", "Bar nut", "Cooling plate", "Oil seal cover", "Clutch plate", "Plug cup", "Short pole", "Steer clip (2)", "Petrol tank cover", "Steer bolt", "Plug cup spring", "Flywheel bushing", "Allen bolt (4)", "Left & right nut", "Carb stud (2)", "Oil filter", "Gas bar", "Head gasket", "Oil tank gasket", "Centre gasket", "Down plate gasket", "Exhaust gasket", "Carb gasket", "Exhaust bracket", "Fibre (2)", "Carb mouth", "Carb seat", "8 screws", "8 bolt & nut (4)", "10 bolt & nut (10)", "10 screw (10)", "6 screw (2)", "Petrol pipe", "Plug", "Carb shaft screws", "Bar", "Chain", "Plug spanner", "Allen spanner", "8-10 spanner", "Screwdriver", "8-10 Tee", "Spare Parts", "Chains & Bars", "Tools & Accessories"];
    let categoriesRemoved = 0;
    for (const oldName of OLD_CATEGORIES) {
        if (CATALOGUE[oldName]) continue;
        const old = await getOne('SELECT * FROM categories WHERE name = ?', [oldName]);
        if (!old) continue;
        const held = await getAll('SELECT id FROM products WHERE category_id = ?', [old.id]);
        for (const p of held) {
            await run('DELETE FROM movements WHERE product_id = ?', [p.id]);
            await run('DELETE FROM products WHERE id = ?', [p.id]);
        }
        await run('DELETE FROM categories WHERE id = ?', [old.id]);
        categoriesRemoved++;
    }
    res.json({ categoriesAdded, productsAdded, categoriesRemoved });
});


// ---- Product edit, bulk update, audit log, logout everywhere ----
app.patch('/api/products/:id', requireLogin, requireAdmin, async (req, res) => {
    const { sku, name, categoryId, cost, price, stock, reorderPoint } = req.body;
    const product = await getOne('SELECT * FROM products WHERE id = ?', [req.params.id]);
    if (!product) return res.status(404).json({ error: 'Product not found.' });
    try {
        await run(
            'UPDATE products SET sku = ?, name = ?, category_id = ?, cost = ?, price = ?, stock = ?, reorder_point = ? WHERE id = ?',
            [
                (sku || product.sku).trim(),
                (name || product.name).trim(),
                categoryId ?? product.category_id,
                Number(cost ?? product.cost),
                Number(price ?? product.price),
                Number(stock ?? product.stock),
                Number(reorderPoint ?? product.reorder_point),
                req.params.id,
            ]
        );
    } catch (e) {
        return res.status(409).json({ error: 'That SKU is already used by another product.' });
    }
    await audit(req, 'product.edit', product.name);
    res.json({ ok: true });
});

app.post('/api/products/bulk', requireLogin, requireAdmin, async (req, res) => {
    const rows = Array.isArray(req.body.rows) ? req.body.rows.slice(0, 500) : [];
    let updated = 0;
    for (const row of rows) {
        if (!row.id) continue;
        await run(
            'UPDATE products SET cost = ?, price = ?, stock = ?, reorder_point = ? WHERE id = ?',
            [Number(row.cost) || 0, Number(row.price) || 0, Number(row.stock) || 0,
             Number(row.reorderPoint) || 5, row.id]
        );
        updated++;
    }
    await audit(req, 'product.bulk', updated + ' products');
    res.json({ updated });
});

app.get('/api/audit-log', requireLogin, requireAdmin, async (req, res) => {
    const entries = await getAll('SELECT * FROM audit_log ORDER BY id DESC LIMIT 100');
    res.json({ entries });
});

app.post('/api/logout-everywhere', requireLogin, async (req, res) => {
    await run('UPDATE users SET session_version = session_version + 1 WHERE id = ?', [req.user.id]);
    req.session = null;
    res.json({ ok: true });
});


// ---- 2FA setup, customers, product images, ranged reports ----
app.post('/api/2fa/setup', requireLogin, async (req, res) => {
    if (req.user.totp_secret && !totpValid(req.user.totp_secret, req.body.code)) {
        return res.status(401).json({ error: 'Enter your current authenticator code to replace 2FA.' });
    }
    const secret = base32Encode(crypto.randomBytes(20));
    await run('UPDATE users SET totp_secret = ? WHERE id = ?', [secret, req.user.id]);
    await audit(req, '2fa.enable', req.user.username);
    res.json({ secret, otpauth: 'otpauth://totp/NB%20Enterprise:' +
        encodeURIComponent(req.user.username) + '?secret=' + secret + '&issuer=NB%20Enterprise' });
});
app.post('/api/2fa/disable', requireLogin, async (req, res) => {
    if (!totpValid(req.user.totp_secret, req.body.code)) {
        return res.status(401).json({ error: 'Wrong authenticator code.' });
    }
    await run("UPDATE users SET totp_secret = '' WHERE id = ?", [req.user.id]);
    await audit(req, '2fa.disable', req.user.username);
    res.json({ ok: true });
});
app.get('/api/customers', requireLogin, async (req, res) => {
    res.json({ customers: await getAll('SELECT * FROM customers ORDER BY name') });
});
app.post('/api/customers', requireLogin, async (req, res) => {
    const { name, phone } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Customer name is required.' });
    await run('INSERT INTO customers (name, phone) VALUES (?, ?)', [name.trim(), (phone || '').trim()]);
    res.json({ ok: true });
});
app.delete('/api/customers/:id', requireLogin, requireAdmin, async (req, res) => {
    await run('DELETE FROM customers WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
});
app.post('/api/products/:id/image', requireLogin, requireAdmin, async (req, res) => {
    const { image } = req.body;
    if (typeof image !== 'string' || (image && !image.startsWith('data:image/')) || image.length > 1500000) {
        return res.status(400).json({ error: 'Invalid image.' });
    }
    await run('UPDATE products SET image = ? WHERE id = ?', [image, req.params.id]);
    res.json({ ok: true });
});
app.get('/api/reports/range', requireLogin, requireAdmin, async (req, res) => {
    const from = req.query.from || '0000-01-01';
    const to = req.query.to || '9999-12-31';
    const revenue = await getOne(
        "SELECT COALESCE(SUM(quantity * unit_price), 0) AS total FROM movements WHERE type = 'sale' AND date BETWEEN ? AND ?", [from, to]);
    const purchases = await getOne(
        "SELECT COALESCE(SUM(quantity * unit_price), 0) AS total FROM movements WHERE type = 'purchase' AND date BETWEEN ? AND ?", [from, to]);
    const expenses = await getOne(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE date BETWEEN ? AND ?', [from, to]);
    const byProduct = await getAll(
        `SELECT p.name, SUM(m.quantity) AS units, SUM(m.quantity * m.unit_price) AS revenue,
                SUM(m.quantity * (m.unit_price - p.cost)) AS profit
         FROM movements m JOIN products p ON p.id = m.product_id
         WHERE m.type = 'sale' AND m.date BETWEEN ? AND ?
         GROUP BY p.id ORDER BY revenue DESC`, [from, to]);
    res.json({
        revenue: Number(revenue.total), purchases: Number(purchases.total),
        expenses: Number(expenses.total),
        profit: Number(revenue.total) - Number(purchases.total) - Number(expenses.total),
        byProduct: byProduct.map((r) => ({ name: r.name, units: Number(r.units),
            revenue: Number(r.revenue), profit: Number(r.profit) })),
    });
});


// ---- Suppliers ----
app.get('/api/suppliers', requireLogin, requireAdmin, async (req, res) => {
    res.json({ suppliers: await getAll('SELECT * FROM suppliers ORDER BY name') });
});
app.post('/api/suppliers', requireLogin, requireAdmin, async (req, res) => {
    const { name, phone } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Supplier name is required.' });
    await run('INSERT INTO suppliers (name, phone) VALUES (?, ?)', [name.trim(), (phone || '').trim()]);
    await audit(req, 'supplier.add', name.trim());
    res.json({ ok: true });
});
app.delete('/api/suppliers/:id', requireLogin, requireAdmin, async (req, res) => {
    await run('DELETE FROM suppliers WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
});

// ---- Movements ----
const STOCK_EFFECT = { purchase: 1, return: 1, sale: -1, damage: -1 };

app.get('/api/movements', requireLogin, async (req, res) => {
    let movements = await getAll(`
        SELECT m.*, p.name AS product_name
        FROM movements m
        JOIN products p ON p.id = m.product_id
        ORDER BY m.date DESC, m.id DESC
    `);
    if (req.user.role !== 'admin') {
        movements = movements.filter((m) => m.recorded_by === req.user.name);
    }
    res.json({ movements });
});

app.post('/api/movements', requireLogin, async (req, res) => {
    const { type, productId, quantity, date } = req.body;

    if (!STOCK_EFFECT[type]) {
        return res.status(400).json({ error: 'Invalid movement type.' });
    }
    if (req.user.role !== 'admin' && type !== 'sale') {
        return res.status(403).json({ error: 'Staff can only record sales.' });
    }

    const product = await getOne('SELECT * FROM products WHERE id = ?', [productId]);
    if (!product) {
        return res.status(404).json({ error: 'Product not found.' });
    }

    const qty = Number(quantity);
    if (!qty || qty < 1) {
        return res.status(400).json({ error: 'Quantity must be at least 1.' });
    }

    const newStock = Number(product.stock) + STOCK_EFFECT[type] * qty;
    if (newStock < 0) {
        return res.status(400).json({
        error: `Not enough stock: ${product.name} has ${product.stock}, you tried to remove ${qty}.`,
        });
    }

    const unitPrice = type === 'purchase' ? product.cost : product.price;

    // Stock update + movement record succeed or fail together
    const results = await db.batch([
        { sql: 'UPDATE products SET stock = ? WHERE id = ?', args: [newStock, product.id] },
        {
        sql: `INSERT INTO movements (type, product_id, quantity, unit_price, date, recorded_by)
                VALUES (?, ?, ?, ?, ?, ?)`,
        args: [type, product.id, qty, unitPrice, date, req.user.name],
        },
    ], 'write');

    const movement = await getOne(
        'SELECT * FROM movements WHERE id = ?',
        [Number(results[1].lastInsertRowid)]
    );

    res.status(201).json({ movement, stockRemaining: newStock });
});

// ---- Expenses ----
app.get('/api/expenses', requireLogin, async (req, res) => {
    let expenses = await getAll('SELECT * FROM expenses ORDER BY date DESC, id DESC');
    if (req.user.role !== 'admin') {
        expenses = expenses.filter((e) => e.recorded_by === req.user.name);
    }
    res.json({ expenses });
});

app.post('/api/expenses', requireLogin, async (req, res) => {
    const { description, category, amount, date } = req.body;
    if (!description || !description.trim() || !date) {
        return res.status(400).json({ error: 'Description and date are required.' });
    }
    const info = await run(
        'INSERT INTO expenses (description, category, amount, date, recorded_by) VALUES (?, ?, ?, ?, ?)',
        [description.trim(), (category || '').trim(), Number(amount || 0), date, req.user.name]
    );
    res.status(201).json({
        expense: await getOne('SELECT * FROM expenses WHERE id = ?', [Number(info.lastInsertRowid)]),
    });
});

// ---- Reports and settings (admin) ----
app.get('/api/reports', requireLogin, requireAdmin, async (req, res) => {
    const stockValue = await getOne(
        'SELECT COALESCE(SUM(stock * cost), 0) AS total FROM products'
    );
    const revenue = await getOne(
        "SELECT COALESCE(SUM(quantity * unit_price), 0) AS total FROM movements WHERE type = 'sale'"
    );
    const purchaseCost = await getOne(
        "SELECT COALESCE(SUM(quantity * unit_price), 0) AS total FROM movements WHERE type = 'purchase'"
    );
    const totalExpenses = await getOne(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM expenses'
    );

    res.json({
        stockValue: Number(stockValue.total),
        revenue: Number(revenue.total),
        purchaseCost: Number(purchaseCost.total),
        totalExpenses: Number(totalExpenses.total),
    });
});

app.get('/api/settings', requireLogin, async (req, res) => {
    res.json({ settings: await getOne('SELECT * FROM settings WHERE id = 1') });
});

app.put('/api/settings', requireLogin, requireAdmin, async (req, res) => {
    const { businessName, fullName, currency, defaultReorder } = req.body;
    await run(`
        UPDATE settings
        SET business_name = ?, full_name = ?, currency = ?, default_reorder = ?
        WHERE id = 1
    `, [
        (businessName || 'NB Enterprise').trim(),
        (fullName || 'Nana Boakye Enterprise').trim(),
        (currency || 'GH₵').trim(),
        Number(defaultReorder ?? 5),
    ]);
    res.json({ settings: await getOne('SELECT * FROM settings WHERE id = 1') });
});

// ---- 404: unknown API calls get JSON, unknown pages get the 404 page ----
app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found.' });
});

app.use((req, res) => {
    res.status(404).sendFile(path.join(__dirname, '..', '404.html'));
});

// ---- Start: create tables first, then listen ----
initDatabase()
    .then(() => {
        app.listen(PORT, () => {
        console.log(`NB Enterprise running at http://localhost:${PORT}`);
        });
    })
    .catch((error) => {
        console.error('Could not connect to the Turso database:', error.message);
        process.exit(1);
    });