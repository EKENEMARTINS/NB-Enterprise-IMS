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
const cookieSession = require('cookie-session');
const { db, getOne, getAll, run, initDatabase } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '2mb' }));
app.use(cookieSession({
    name: 'nb-session',
    keys: [process.env.SESSION_SECRET || 'change-this-secret-before-hosting'],
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    httpOnly: true,
    sameSite: 'lax',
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
async function requireLogin(req, res, next) {
    if (!req.session.userId) {
        return res.status(401).json({ error: 'Please log in first.' });
    }
    const user = await getOne('SELECT * FROM users WHERE id = ?', [req.session.userId]);
    if (!user || !user.active) {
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
    const { username, password } = req.body;
    const user = await getOne(
        'SELECT * FROM users WHERE username = ?',
        [(username || '').trim()]
    );

    if (!user || !user.active || !(await bcrypt.compare(password || '', user.password_hash))) {
        return res.status(401).json({
        error: 'Wrong username or password, or this account is deactivated.',
        });
    }

    req.session.userId = Number(user.id);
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
    const user = await getOne(
        'SELECT * FROM users WHERE username = ?',
        [(username || '').trim()]
    );

    const codeMatches = user && user.recovery_code_hash &&
        await bcrypt.compare((recoveryCode || '').trim().toUpperCase(), user.recovery_code_hash);

    if (!codeMatches) {
        return res.status(401).json({ error: 'Username or recovery code is wrong.' });
    }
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
    await db.batch([
        { sql: 'DELETE FROM movements WHERE product_id = ?', args: [req.params.id] },
        { sql: 'DELETE FROM products WHERE id = ?', args: [req.params.id] },
    ], 'write');
    res.json({ ok: true });
});

// Load the standard chainsaw parts list (admin only, safe to run twice)
app.post('/api/seed-parts', requireLogin, requireAdmin, async (req, res) => {
    const PARTS = [{"name": "Case", "category": "Spare Parts"}, {"name": "Crank shaft", "category": "Spare Parts"}, {"name": "Head", "category": "Spare Parts"}, {"name": "Flywheel", "category": "Spare Parts"}, {"name": "Magneto plate", "category": "Spare Parts"}, {"name": "Starter", "category": "Spare Parts"}, {"name": "Fan", "category": "Spare Parts"}, {"name": "Carburettor", "category": "Spare Parts"}, {"name": "Side cover", "category": "Spare Parts"}, {"name": "Clutch", "category": "Spare Parts"}, {"name": "Star", "category": "Spare Parts"}, {"name": "Sprocket drum", "category": "Spare Parts"}, {"name": "Back handle", "category": "Spare Parts"}, {"name": "Long support", "category": "Spare Parts"}, {"name": "Top cover", "category": "Spare Parts"}, {"name": "Oil pump", "category": "Spare Parts"}, {"name": "Down plate", "category": "Spare Parts"}, {"name": "Exhaust pipe", "category": "Spare Parts"}, {"name": "Oil tank", "category": "Spare Parts"}, {"name": "Fork", "category": "Spare Parts"}, {"name": "Steer", "category": "Spare Parts"}, {"name": "Top bearing", "category": "Spare Parts"}, {"name": "Clutch / Sprocket bearing", "category": "Spare Parts"}, {"name": "Bar plate", "category": "Spare Parts"}, {"name": "Flywheel key", "category": "Spare Parts"}, {"name": "Oil seal", "category": "Spare Parts"}, {"name": "Petrol filter", "category": "Spare Parts"}, {"name": "Adjustment screw", "category": "Spare Parts"}, {"name": "Stopper wire", "category": "Spare Parts"}, {"name": "17 stud", "category": "Spare Parts"}, {"name": "Bar nut", "category": "Spare Parts"}, {"name": "Cooling plate", "category": "Spare Parts"}, {"name": "Oil seal cover", "category": "Spare Parts"}, {"name": "Clutch plate", "category": "Spare Parts"}, {"name": "Plug cup", "category": "Spare Parts"}, {"name": "Short pole", "category": "Spare Parts"}, {"name": "Steer clip (2)", "category": "Spare Parts"}, {"name": "Petrol tank cover", "category": "Spare Parts"}, {"name": "Steer bolt", "category": "Spare Parts"}, {"name": "Plug cup spring", "category": "Spare Parts"}, {"name": "Flywheel bushing", "category": "Spare Parts"}, {"name": "Allen bolt (4)", "category": "Spare Parts"}, {"name": "Left & right nut", "category": "Spare Parts"}, {"name": "Carb stud (2)", "category": "Spare Parts"}, {"name": "Oil filter", "category": "Spare Parts"}, {"name": "Gas bar", "category": "Chains & Bars"}, {"name": "Head gasket", "category": "Spare Parts"}, {"name": "Oil tank gasket", "category": "Spare Parts"}, {"name": "Centre gasket", "category": "Spare Parts"}, {"name": "Down plate gasket", "category": "Spare Parts"}, {"name": "Exhaust gasket", "category": "Spare Parts"}, {"name": "Carb gasket", "category": "Spare Parts"}, {"name": "Exhaust bracket", "category": "Spare Parts"}, {"name": "Fibre (2)", "category": "Spare Parts"}, {"name": "Carb mouth", "category": "Spare Parts"}, {"name": "Carb seat", "category": "Spare Parts"}, {"name": "8 screws", "category": "Spare Parts"}, {"name": "8 bolt & nut (4)", "category": "Spare Parts"}, {"name": "10 bolt & nut (10)", "category": "Spare Parts"}, {"name": "10 screw (10)", "category": "Spare Parts"}, {"name": "6 screw (2)", "category": "Spare Parts"}, {"name": "Petrol pipe", "category": "Spare Parts"}, {"name": "Plug", "category": "Spare Parts"}, {"name": "Carb shaft screws", "category": "Spare Parts"}, {"name": "Bar", "category": "Chains & Bars"}, {"name": "Chain", "category": "Chains & Bars"}, {"name": "Plug spanner", "category": "Tools & Accessories"}, {"name": "Allen spanner", "category": "Tools & Accessories"}, {"name": "8-10 spanner", "category": "Tools & Accessories"}, {"name": "Screwdriver", "category": "Tools & Accessories"}, {"name": "8-10 Tee", "category": "Tools & Accessories"}];
    const colours = { 'Spare Parts': '#f26a1b', 'Chains & Bars': '#0a2150', 'Tools & Accessories': '#7c3aed' };
    let added = 0;
    for (const part of PARTS) {
        let category = await getOne('SELECT * FROM categories WHERE name = ?', [part.category]);
        if (!category) {
            await run('INSERT INTO categories (name, colour) VALUES (?, ?)', [part.category, colours[part.category]]);
            category = await getOne('SELECT * FROM categories WHERE name = ?', [part.category]);
        }
        const existing = await getOne('SELECT id FROM products WHERE name = ?', [part.name]);
        if (existing) continue;
        const count = await getOne('SELECT COUNT(*) AS n FROM products');
        const sku = 'NB-' + String(Number(count.n) + 1).padStart(3, '0');
        await run(
            'INSERT INTO products (sku, name, category_id, cost, price, stock, reorder_point) VALUES (?, ?, ?, 0, 0, 0, 5)',
            [sku, part.name, category.id]
        );
        added++;
    }
    res.json({ added, total: PARTS.length });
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