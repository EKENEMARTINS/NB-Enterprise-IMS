
// Escape user-entered text before putting it into innerHTML
function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
}
// ============================================================
// NB Enterprise — frontend logic
// The pages never store business data themselves. They ask the
// server through api(), keep the answer in `state`, and render
// from state. After any change: reload state, re-render all.
// ============================================================

// ---- API helper: one place for every server call ----
async function api(path, options = {}) {
    const response = await fetch(path, {
        method: options.method || 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        // The server's own error message is what the user sees.
        throw new Error(data.error || 'Something went wrong. Please try again.');
    }
    return data;
}

// ---- App state, loaded from the server ----
const state = {
    categories: [],
    products: [],
    movements: [],
    expenses: [],
    users: [],
    reports: null,
    settings: null,
};

async function loadState() {
    const [categories, products, movements, expenses, settings] = await Promise.all([
        api('/api/categories'),
        api('/api/products'),
        api('/api/movements'),
        api('/api/expenses'),
        api('/api/settings'),
    ]);
    state.categories = categories.categories;
    state.products = products.products;
    state.movements = movements.movements;
    state.expenses = expenses.expenses;
    state.settings = settings.settings;

    // Accounts and reports are admin-only endpoints.
    if (signedInUser && signedInUser.role === 'admin') {
        const [users, reports] = await Promise.all([
        api('/api/users'),
        api('/api/reports'),
        ]);
        state.users = users.users;
        state.reports = reports;
    }
}

function fillSettingsForm() {
    const form = document.getElementById('settingsForm');
    if (!form || !state.settings) return;
    document.getElementById('settingBusinessName').value = state.settings.business_name;
    document.getElementById('settingFullName').value = state.settings.full_name;
    document.getElementById('settingCurrency').value = state.settings.currency;
    document.getElementById('settingDefaultReorder').value = state.settings.default_reorder;
}

// Redraw everything from state. Each render function checks its
// own elements exist, so admin renders are safe on the staff
// page and staff renders are safe on the admin page.
async function refreshAll() {
    await loadState();
    renderCategories();
    renderProducts();
    renderMovements();
    renderExpenses();
    renderDashboardStats();
    drawStockChart();
    drawCategoryChart();
    renderTopSellers();
    renderReports();
    renderAccounts();
    renderStaffPage();
    fillSettingsForm();
}

// ---- Flip-card login page: flip between Login and Registration ----
const authCard = document.getElementById('authCard');

function flipCard(toRegister) {
    if (!authCard) return;
    authCard.classList.toggle('flipped', Boolean(toRegister));
}

if (authCard) {
    const toRegisterBtn = document.getElementById('toRegisterBtn');
    const toLoginBtn = document.getElementById('toLoginBtn');

    if (toRegisterBtn) {
        toRegisterBtn.addEventListener('click', () => flipCard(true));
    }
    if (toLoginBtn) {
        toLoginBtn.addEventListener('click', () => flipCard(false));
    }

    // Homepage "Create account" arrives as login.html?mode=register
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'register') {
        flipCard(true);
    }
}

// ---- Lock registration once the admin account exists ----
async function lockRegistrationIfClosed() {
    const createLinks = document.querySelectorAll(
        'a[href="login.html?mode=register"]'
    );

    // Nothing to lock on this page (e.g. the dashboard).
    if (!authCard && createLinks.length === 0) return;

    try {
        const status = await api('/api/registration-status');
        if (status.open) return; // no admin yet, registration stays open

        // Homepage header, hero and footer: no more "Create account".
        createLinks.forEach((link) => {
            link.style.display = 'none';
        });

        if (!authCard) return; // homepage done; login page continues below

        // Force the Login side and hide the way to Registration.
        flipCard(false);
        const toRegisterArea = document.getElementById('toRegisterArea');
        if (toRegisterArea) toRegisterArea.style.display = 'none';

        const note = document.getElementById('registrationClosed');
        if (note) note.hidden = false;
    } catch {
        // Server unreachable: leave the page as it is.
        // The server still refuses a second registration.
    }
}

lockRegistrationIfClosed();

// ---- Password eye toggles (every password box) ----
document.querySelectorAll('.eye-toggle').forEach((button) => {
    button.addEventListener('click', () => {
        const input = document.getElementById(button.dataset.target);
        const icon = button.querySelector('i');
        const showing = input.type === 'text';

        input.type = showing ? 'password' : 'text';
        icon.className = showing ? 'bx bx-show' : 'bx bx-hide';
        button.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
        input.focus();
    });
});

// ---- Password strength check (reused wherever a password is set) ----
function checkPasswordStrength(password) {
    const rules = {
        length: password.length >= 8,
        lower: /[a-z]/.test(password),
        upper: /[A-Z]/.test(password),
        number: /[0-9]/.test(password),
        symbol: /[^A-Za-z0-9]/.test(password),
    };
    const score = Object.values(rules).filter(Boolean).length;
    return { rules, score, strong: score === 5 };
}

const registerPassword = document.getElementById('registerPassword');

if (registerPassword) {
    const box = document.getElementById('registerStrength');
    const fill = document.getElementById('strengthFill');
    const label = document.getElementById('strengthLabel');
    const labels = ['Weak', 'Weak', 'Fair', 'Good', 'Good', 'Strong'];
    const colours = ['#d32f2f', '#d32f2f', '#f59e0b', '#7cb342', '#43a047', '#1e8e3e'];

    registerPassword.addEventListener('input', () => {
        const { rules, score } = checkPasswordStrength(registerPassword.value);
        box.hidden = registerPassword.value.length === 0;
        fill.style.width = (score / 5 * 100) + '%';
        fill.style.background = colours[score];
        label.textContent = labels[score];
        label.style.color = colours[score];

        box.querySelectorAll('li').forEach((item) => {
        item.classList.toggle('ok', rules[item.dataset.rule]);
        });
    });
}

// ---- Register: first account becomes admin, then registration closes ----
const registerForm = document.getElementById('registerForm');

if (registerForm) {
    registerForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('registerError');
        error.hidden = true;

        const password = document.getElementById('registerPassword').value;
        if (!checkPasswordStrength(password).strong) {
            error.textContent = 'Password is too weak — satisfy all five checklist items.';
            error.hidden = false;
            return;
        }

        try {
        const { recoveryCode } = await api('/api/register', {
            method: 'POST',
            body: {
            name: document.getElementById('registerName').value,
            username: document.getElementById('registerUsername').value,
            email: document.getElementById('registerEmail').value,
            password,
            },
        });
        document.getElementById('recoveryCodeText').textContent = recoveryCode;
        document.getElementById('recoveryModal').hidden = false;
        } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
            const group = document.getElementById('totpGroup');
            if (group && /authenticator/i.test(err.message)) group.hidden = false;
        }
    });
}

// ---- Copy recovery code, with clear confirmation ----
const copyBtn = document.getElementById('copyRecoveryBtn');

if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
        const codeEl = document.getElementById('recoveryCodeText');
        const success = document.getElementById('copySuccess');
        const fail = document.getElementById('copyFail');
        success.hidden = true;
        fail.hidden = true;

        try {
        await navigator.clipboard.writeText(codeEl.textContent);
        copyBtn.textContent = '✓ Copied!';
        copyBtn.classList.add('copied');
        codeEl.classList.add('copied');
        success.hidden = false;
        setTimeout(() => {
            copyBtn.textContent = 'Copy';
            copyBtn.classList.remove('copied');
            codeEl.classList.remove('copied');
        }, 4000);
        } catch {
            // Never claim success when copying was blocked:
            // select the code so the user can copy it manually.
            fail.hidden = false;
            const range = document.createRange();
            range.selectNodeContents(codeEl);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        }
    });

    document.getElementById('recoveryDoneBtn').addEventListener('click', () => {
        window.location.href = 'dashboard.html';
    });
}

// ---- Login: one form, role decides the door ----
const loginForm = document.getElementById('loginForm');

if (loginForm) {
    loginForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('loginError');
        error.hidden = true;

        try {
        const { user } = await api('/api/login', {
            method: 'POST',
            body: {
            username: document.getElementById('loginUsername').value,
            password: document.getElementById('loginPassword').value,
            totp: (document.getElementById('loginTotp') || {}).value || '',
            },
        });
        window.location.href = user.role === 'admin' ? 'dashboard.html' : 'staff.html';
        } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
        }
    });
}

// ---- Signed-in pages: guard, user chip, menu, logout ----
let signedInUser = null;

async function loadCurrentUser() {
    try {
        const { user } = await api('/api/me');
        signedInUser = user;
        return user;
    } catch {
        signedInUser = null;
        return null;
    }
}

function currentUser() {
    return signedInUser;
}

const isDashboard = window.location.pathname.endsWith('dashboard.html');
const isStaffPage = window.location.pathname.endsWith('staff.html');

if (isDashboard || isStaffPage) {
    loadCurrentUser().then(async (user) => {
        if (!user) {
            window.location.href = 'login.html';
        } else if (isDashboard && user.role !== 'admin') {
            window.location.href = 'staff.html';
        } else if (isStaffPage && user.role === 'admin') {
            window.location.href = 'dashboard.html';
        } else {
            const nameEl = document.getElementById('userName');
            const roleEl = document.getElementById('userRole');
            const avatarEl = document.getElementById('userAvatar');
            if (nameEl) nameEl.textContent = user.name;
            if (roleEl) roleEl.textContent = user.role === 'admin' ? 'Administrator' : 'Staff';
            if (avatarEl) avatarEl.textContent = user.name.charAt(0).toUpperCase();
            await refreshAll();
        }
    });
}

const menuBtn = document.getElementById('menuBtn');
if (menuBtn) {
    menuBtn.addEventListener('click', () => {
        document.getElementById('sidebar').classList.toggle('open');
    });
}

const logoutLink = document.getElementById('logoutLink');
if (logoutLink) {
    logoutLink.addEventListener('click', async (event) => {
        event.preventDefault();
        await api('/api/logout', { method: 'POST' });
        window.location.href = 'login.html';
    });
}

// ---- Categories and products ----
function productStatus(product) {
    if (product.stock <= 0) return { label: 'Out of stock', pill: 'pill-out' };
    if (product.stock <= product.reorder_point) return { label: 'Low stock', pill: 'pill-out' };
    return { label: 'In stock', pill: 'pill-in' };
}

function renderCategories() {
    const categories = state.categories;
    const chips = document.getElementById('categoryChips');
    const select = document.getElementById('productCategory');
    if (!chips || !select) return;

    document.getElementById('categoriesEmpty').hidden = categories.length > 0;

    chips.innerHTML = categories.map((category) => `
        <span class="category-chip">
        <span class="dot" style="background:${/^#[0-9a-fA-F]{3,8}$/.test(category.colour||'') ? category.colour : '#f26a1b'}"></span>
        ${escapeHtml(category.name)}
        <button type="button" data-delete-category="${category.id}" aria-label="Delete ${escapeHtml(category.name)}">×</button>
        </span>
    `).join('');

    select.innerHTML = '<option value="">Choose category</option>' +
        categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');

    chips.querySelectorAll('[data-delete-category]').forEach((button) => {
        button.addEventListener('click', async () => {
        try {
            await api(`/api/categories/${button.dataset.deleteCategory}`, { method: 'DELETE' });
            await refreshAll();
        } catch (err) {
            // e.g. category still has products — server explains why.
            alert(err.message);
        }
        });
    });
}

function renderProducts() {
    const products = state.products;
    const categories = state.categories;
    const rows = document.getElementById('productRows');
    if (!rows) return;

    document.getElementById('productsEmpty').hidden = products.length > 0;

    rows.innerHTML = products.map((product) => {
        const category = categories.find((c) => c.id === product.category_id);
        const status = productStatus(product);
        return `
        <tr>
            <td>${escapeHtml(product.sku)}</td>
                <td>${escapeHtml(product.name)}</td>
                <td>${category ? escapeHtml(category.name) : '—'}</td>
                <td>GH₵ ${Number(product.cost).toFixed(2)}</td>
                <td>GH₵ ${Number(product.price).toFixed(2)}</td>
                <td>${product.stock}</td>
                <td><span class="pill ${status.pill}">${status.label}</span></td>
                <td>
                <button type="button" data-delete-product="${product.id}" aria-label="Delete ${escapeHtml(product.name)}">×</button>
            </td>
        </tr>
        `;
    }).join('');

    rows.querySelectorAll('[data-delete-product]').forEach((button) => {
        button.addEventListener('click', async () => {
        if (!confirm('Delete this product and its movement history?')) return;
            await api(`/api/products/${button.dataset.deleteProduct}`, { method: 'DELETE' });
            await refreshAll();
        });
    });
}

function renderDashboardStats() {
    const products = state.products;
    const totalEl = document.getElementById('statTotal');
    if (!totalEl) return;

    const inStock = products.filter((p) => p.stock > p.reorder_point).length;
    const low = products.filter((p) => p.stock > 0 && p.stock <= p.reorder_point).length;
    const out = products.filter((p) => p.stock <= 0).length;
    const total = products.length;

    totalEl.textContent = total;
    document.getElementById('statInStock').textContent = inStock;
    document.getElementById('statLow').textContent = low;
    document.getElementById('statOut').textContent = out;

    const pct = (n) => total === 0 ? 0 : Math.round(n / total * 100);
    document.getElementById('statusInPct').textContent = pct(inStock) + '%';
    document.getElementById('statusLowPct').textContent = pct(low) + '%';
    document.getElementById('statusOutPct').textContent = pct(out) + '%';
    document.getElementById('statusInBar').style.width = pct(inStock) + '%';
    document.getElementById('statusLowBar').style.width = pct(low) + '%';
    document.getElementById('statusOutBar').style.width = pct(out) + '%';

    document.getElementById('alertDot').hidden = (low + out) === 0;
}

const categoryForm = document.getElementById('categoryForm');
if (categoryForm) {
    categoryForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const nameInput = document.getElementById('categoryName');
        try {
        await api('/api/categories', {
            method: 'POST',
            body: {
            name: nameInput.value,
            colour: document.getElementById('categoryColour').value,
            },
        });
        nameInput.value = '';
        await refreshAll();
        } catch (err) {
        alert(err.message);
        }
    });
}

const productForm = document.getElementById('productForm');
if (productForm) {
    productForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('productError');
        error.hidden = true;
        try {
            await api('/api/products', {
                method: 'POST',
                body: {
                    sku: document.getElementById('productSku').value,
                    name: document.getElementById('productName').value,
                    categoryId: Number(document.getElementById('productCategory').value) || null,
                    cost: Number(document.getElementById('productCost').value || 0),
                    price: Number(document.getElementById('productPrice').value || 0),
                    // Opening stock is stock on hand, not a purchase,
                    // so it never inflates purchase totals.
                    openingStock: Number(document.getElementById('productOpeningStock').value || 0),
                    reorderPoint: Number(document.getElementById('productReorder').value || 5),
                },
            });
                productForm.reset();
                document.getElementById('productReorder').value = 5;
                await refreshAll();
            } catch (err) {
                error.textContent = err.message;
                error.hidden = false;
            }
    });
}

// ---- Movements and expenses ----
const STOCK_EFFECT = { purchase: 1, return: 1, sale: -1, damage: -1 };

function todayISO() {
    return new Date().toISOString().slice(0, 10);
}

function fillProductSelect(selectId) {
    const select = document.getElementById(selectId);
    if (!select) return;
    const products = state.products;
    select.innerHTML = '<option value="">Choose product</option>' +
        products.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${p.stock} in stock)</option>`).join('');
}

function renderMovements() {
    const movements = state.movements;
    const tbody = document.getElementById('recentTransactions');
    if (!tbody) return;

    document.getElementById('transactionsEmpty').hidden = movements.length > 0;

    // Server sends newest first, with product_name included.
    tbody.innerHTML = movements.slice(0, 5).map((movement, index) => {
        const isIn = STOCK_EFFECT[movement.type] > 0;
        return `
        <tr>
            <td>${index + 1}</td>
            <td>${escapeHtml(movement.product_name || 'Deleted product')}</td>
            <td><span class="pill ${isIn ? 'pill-in' : 'pill-out'}">${isIn ? 'In' : 'Out'}</span></td>
            <td>${movement.quantity}</td>
            <td>${movement.date}</td>
        </tr>
        `;
    }).join('');

    fillProductSelect('movementProduct');
}

function renderExpenses() {
    const expenses = state.expenses;
    const rows = document.getElementById('expenseRows');
    if (!rows) return;

    document.getElementById('expensesEmpty').hidden = expenses.length > 0;

    rows.innerHTML = expenses.map((expense) => `
        <tr>
            <td>${expense.date}</td>
            <td>${escapeHtml(expense.description)}</td>
            <td>${escapeHtml(expense.category || '—')}</td>
            <td>GH₵ ${Number(expense.amount).toFixed(2)}</td>
            <td>${escapeHtml(expense.recorded_by)}</td>
        </tr>
    `).join('');

    const total = expenses.reduce((sum, e) => sum + Number(e.amount), 0);
    document.getElementById('expenseTotal').textContent = `GH₵ ${total.toFixed(2)}`;
}

const movementForm = document.getElementById('movementForm');
if (movementForm) {
    document.getElementById('movementDate').value = todayISO();

    movementForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('movementError');
        error.hidden = true;
        try {
            await api('/api/movements', {
                method: 'POST',
                body: {
                type: document.getElementById('movementType').value,
                productId: Number(document.getElementById('movementProduct').value),
                quantity: Number(document.getElementById('movementQty').value),
                date: document.getElementById('movementDate').value,
                },
            });
            movementForm.reset();
            document.getElementById('movementDate').value = todayISO();
            await refreshAll();
            } catch (err) {
                error.textContent = err.message;
                error.hidden = false;
            }
    });
}

const expenseForm = document.getElementById('expenseForm');
if (expenseForm) {
    document.getElementById('expenseDate').value = todayISO();

    expenseForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        await api('/api/expenses', {
        method: 'POST',
        body: {
            description: document.getElementById('expenseDescription').value,
            category: document.getElementById('expenseCategory').value,
            amount: Number(document.getElementById('expenseAmount').value || 0),
            date: document.getElementById('expenseDate').value,
        },
        });
        expenseForm.reset();
        document.getElementById('expenseDate').value = todayISO();
        await refreshAll();
    });
}

// ---- Charts (drawn by hand on canvas, from state) ----
function lastSixMonths() {
    const months = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        months.push({
        key: d.toISOString().slice(0, 7), // "2026-12"
        label: d.toLocaleDateString('en-GB', { month: 'short' }),
        stockIn: 0,
        stockOut: 0,
        });
    }
    return months;
}

function drawStockChart() {
    const canvas = document.getElementById('stockChart');
    if (!canvas) return;

    const movements = state.movements;
    document.getElementById('stockChartEmpty').hidden = movements.length > 0;
    canvas.hidden = movements.length === 0;
    if (movements.length === 0) return;

    const months = lastSixMonths();
    movements.forEach((movement) => {
        const month = months.find((m) => m.key === movement.date.slice(0, 7));
        if (!month) return;
        if (STOCK_EFFECT[movement.type] > 0) month.stockIn += Number(movement.quantity);
        else month.stockOut += Number(movement.quantity);
    });

    const ctx = canvas.getContext('2d');
    const width = canvas.width = canvas.offsetWidth;
    const height = canvas.height;
    const padding = 36;
    const maxValue = Math.max(10, ...months.map((m) => Math.max(m.stockIn, m.stockOut)));

    ctx.clearRect(0, 0, width, height);

    const xFor = (i) => padding + i * (width - padding * 2) / (months.length - 1);
    const yFor = (value) => height - padding - (value / maxValue) * (height - padding * 2);

    // Grid lines + month labels
    ctx.strokeStyle = '#e6ecfa';
    ctx.fillStyle = '#5b6b8c';
    ctx.font = '12px Poppins, sans-serif';
    ctx.textAlign = 'center';
    months.forEach((month, i) => {
        ctx.beginPath();
        ctx.moveTo(xFor(i), padding);
        ctx.lineTo(xFor(i), height - padding);
        ctx.stroke();
        ctx.fillText(month.label, xFor(i), height - 12);
    });

    function drawLine(key, colour) {
        ctx.beginPath();
        months.forEach((month, i) => {
            const x = xFor(i);
            const y = yFor(month[key]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = colour;
        ctx.lineWidth = 3;
        ctx.stroke();

        months.forEach((month, i) => {
            ctx.beginPath();
            ctx.arc(xFor(i), yFor(month[key]), 4, 0, Math.PI * 2);
            ctx.fillStyle = colour;
            ctx.fill();
        });
    }

    drawLine('stockIn', '#7c5cff');  // purple
    drawLine('stockOut', '#2f7df6'); // blue

    ctx.textAlign = 'left';
    ctx.fillStyle = '#7c5cff';
    ctx.fillText('● Stock In', padding, 18);
    ctx.fillStyle = '#2f7df6';
    ctx.fillText('● Stock Out', padding + 90, 18);
}

function drawCategoryChart() {
    const canvas = document.getElementById('categoryChart');
    if (!canvas) return;

    const categories = state.categories;
    const products = state.products;
    const legend = document.getElementById('categoryLegend');

    const slices = categories
        .map((category) => ({
        name: category.name,
        colour: category.colour,
        units: products
            .filter((p) => p.category_id === category.id)
            .reduce((sum, p) => sum + Number(p.stock), 0),
        }))
        .filter((slice) => slice.units > 0);

    const total = slices.reduce((sum, s) => sum + s.units, 0);
    document.getElementById('categoryEmpty').hidden = total > 0;
    canvas.hidden = total === 0;
    legend.innerHTML = '';
    if (total === 0) return;

    const ctx = canvas.getContext('2d');
    const size = canvas.width = canvas.offsetWidth;
    const height = canvas.height;
    const centreX = size / 2;
    const centreY = height / 2;
    const radius = Math.min(size, height) / 2 - 14;

    let startAngle = -Math.PI / 2; // start at the top
    slices.forEach((slice) => {
        const sweep = (slice.units / total) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(centreX, centreY);
        ctx.arc(centreX, centreY, radius, startAngle, startAngle + sweep);
        ctx.closePath();
        ctx.fillStyle = slice.colour;
        ctx.fill();
        startAngle += sweep;
    });

    // Punch the donut hole
    ctx.beginPath();
    ctx.arc(centreX, centreY, radius * 0.58, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    ctx.fillStyle = '#17233f';
    ctx.textAlign = 'center';
    ctx.font = '700 26px Poppins, sans-serif';
    ctx.fillText(total.toLocaleString(), centreX, centreY + 2);
    ctx.font = '13px Poppins, sans-serif';
    ctx.fillStyle = '#5b6b8c';
    ctx.fillText('Units', centreX, centreY + 22);

    legend.innerHTML = slices.map((slice) => `
        <li>
        <span><span class="dot" style="display:inline-block;width:12px;height:12px;border-radius:50%;background:${/^#[0-9a-fA-F]{3,8}$/.test(slice.colour||'') ? slice.colour : '#f26a1b'}"></span>
        ${escapeHtml(slice.name)}</span>
        <strong>${Math.round(slice.units / total * 100)}%</strong>
        </li>
    `).join('');
}

function renderTopSellers() {
    const container = document.getElementById('topSellers');
    if (!container) return;

    const movements = state.movements;
    const products = state.products;

    const soldByProduct = {};
    movements
        .filter((m) => m.type === 'sale')
        .forEach((m) => {
            soldByProduct[m.product_id] = (soldByProduct[m.product_id] || 0) + Number(m.quantity);
        });

    const top = Object.entries(soldByProduct)
        .map(([productId, sold]) => ({
            product: products.find((p) => p.id === Number(productId)),
            sold,
        }))
        .filter((entry) => entry.product)
        .sort((a, b) => b.sold - a.sold)
        .slice(0, 4);

    document.getElementById('topSellersEmpty').hidden = top.length > 0;

    container.innerHTML = top.map((entry) => `
        <article class="top-seller-card">
            <h4>${escapeHtml(entry.product.name)}</h4>
            <p>Sold: ${entry.sold}</p>
            <p>GH₵ ${(entry.sold * Number(entry.product.price)).toFixed(2)} revenue</p>
        </article>
    `).join('');
}

window.addEventListener('resize', () => {
    drawStockChart();
    drawCategoryChart();
});

// ---- Account management (admin) ----
function renderAccounts() {
    const rows = document.getElementById('accountRows');
    if (!rows) return;

    rows.innerHTML = state.users.map((user) => `
        <tr>
        <td>${escapeHtml(user.name)}</td>
        <td>${escapeHtml(user.username)}</td>
        <td>${user.role === 'admin' ? 'Admin' : 'Staff'}</td>
        <td>
            <span class="pill ${user.active ? 'pill-in' : 'pill-out'}">
            ${user.active ? 'Active' : 'Deactivated'}
            </span>
        </td>
        <td>
            ${user.role === 'staff' ? `
            <button type="button" data-toggle-user="${user.id}">
                ${user.active ? 'Deactivate' : 'Activate'}
            </button>
            <button type="button" data-reset-user="${user.id}">Reset password</button>
            <button type="button" data-delete-user="${user.id}">Delete</button>
            ` : '—'}
        </td>
        </tr>
    `).join('');

    rows.querySelectorAll('[data-toggle-user]').forEach((button) => {
        button.addEventListener('click', async () => {
        const user = state.users.find((u) => u.id === Number(button.dataset.toggleUser));
        await api(`/api/users/${user.id}/active`, {
            method: 'PATCH',
            body: { active: !user.active },
        });
        await refreshAll();
        });
    });

    rows.querySelectorAll('[data-reset-user]').forEach((button) => {
        button.addEventListener('click', async () => {
        const user = state.users.find((u) => u.id === Number(button.dataset.resetUser));
        const newPassword = prompt(`New temporary password for ${user.name}:`);
        if (!newPassword) return;
        if (!checkPasswordStrength(newPassword).strong) {
            alert('Too weak — it needs 8+ characters, upper and lower case, a number and a symbol.');
            return;
        }
        const { recoveryCode } = await api(`/api/users/${user.id}/reset-password`, {
            method: 'POST',
            body: { newPassword },
        });
        alert(`Password reset. Give ${user.name} the new password, and this recovery code: ${recoveryCode}`);
        });
    });

    rows.querySelectorAll('[data-delete-user]').forEach((button) => {
        button.addEventListener('click', async () => {
        const user = state.users.find((u) => u.id === Number(button.dataset.deleteUser));
        if (!confirm(`Delete staff account for ${user.name}? Their past sales and expenses stay recorded.`)) return;
        await api(`/api/users/${user.id}`, { method: 'DELETE' });
        await refreshAll();
        });
    });
}

const staffForm = document.getElementById('staffForm');
if (staffForm) {
    staffForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('staffError');
        error.hidden = true;

        const password = document.getElementById('staffPassword').value;
        if (!checkPasswordStrength(password).strong) {
        error.textContent = 'Temporary password is too weak — satisfy all five checklist rules.';
        error.hidden = false;
        return;
        }

        try {
            const { recoveryCode } = await api('/api/users', {
                method: 'POST',
                body: {
                name: document.getElementById('staffName').value,
                username: document.getElementById('staffUsername').value,
                password,
                },
            });
            staffForm.reset();
            await refreshAll();
            alert(`Staff account created. Give them their username, temporary password, and this recovery code: ${recoveryCode}`);
        } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
        }
    });
}

// ---- Staff dashboard ----
function renderStaffPage() {
    const stockRows = document.getElementById('staffStockRows');
    if (!stockRows) return;

    const user = currentUser();
    if (!user) return;
    const products = state.products;
    const categories = state.categories;
    const movements = state.movements;
    const expenses = state.expenses;
    const search = (document.getElementById('staffSearch').value || '').toLowerCase();

    const visible = products.filter((p) =>
        p.name.toLowerCase().includes(search) || p.sku.toLowerCase().includes(search)
    );

    document.getElementById('staffStockEmpty').hidden = visible.length > 0;
    stockRows.innerHTML = visible.map((product) => {
        const category = categories.find((c) => c.id === product.category_id);
        const status = productStatus(product);
        return `
        <tr>
            <td>${escapeHtml(product.name)}</td>
            <td>${category ? escapeHtml(category.name) : '—'}</td>
            <td>GH₵ ${Number(product.price).toFixed(2)}</td>
            <td><strong>${product.stock}</strong></td>
            <td><span class="pill ${status.pill}">${status.label}</span></td>
        </tr>
        `;
    }).join('');

    fillProductSelect('staffSaleProduct');

    const today = todayISO();
    const mySales = movements.filter(
        (m) => m.type === 'sale' && m.recorded_by === user.name && m.date === today
    );
    const myExpenses = expenses.filter(
        (e) => e.recorded_by === user.name && e.date === today
    );

    document.getElementById('mySalesToday').textContent =
        mySales.reduce((sum, m) => sum + Number(m.quantity), 0);
    document.getElementById('myExpensesToday').textContent =
        `GH₵ ${myExpenses.reduce((sum, e) => sum + Number(e.amount), 0).toFixed(2)}`;
    document.getElementById('unitsInStock').textContent =
        products.reduce((sum, p) => sum + Number(p.stock), 0);
    document.getElementById('lowOutCount').textContent =
        products.filter((p) => p.stock <= p.reorder_point).length;

    const activity = [
        ...movements
        .filter((m) => m.recorded_by === user.name)
        .map((m) => {
            const product = products.find((p) => p.id === m.product_id);
            return { date: m.date, text: `Sale — ${product ? product.name : 'product'} × ${m.quantity}` };
        }),
        ...expenses
        .filter((e) => e.recorded_by === user.name)
        .map((e) => ({ date: e.date, text: `Expense — ${e.description}: GH₵ ${Number(e.amount).toFixed(2)}` })),
    ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);

    document.getElementById('myActivityEmpty').hidden = activity.length > 0;
    document.getElementById('myActivityList').innerHTML =
        activity.map((item) => `<li><span>${item.text}</span><strong>${item.date}</strong></li>`).join('');
}

const staffSaleForm = document.getElementById('staffSaleForm');
if (staffSaleForm) {
    document.getElementById('staffSaleDate').value = todayISO();

    staffSaleForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('staffSaleError');
        const success = document.getElementById('staffSaleSuccess');
        error.hidden = true;
        success.hidden = true;

        const productId = Number(document.getElementById('staffSaleProduct').value);
        const quantity = Number(document.getElementById('staffSaleQty').value);
        const product = state.products.find((p) => p.id === productId);

        try {
        // Staff can only record sales — the server enforces this too.
            const { stockRemaining } = await api('/api/movements', {
                method: 'POST',
                body: {
                type: 'sale',
                productId,
                quantity,
                date: document.getElementById('staffSaleDate').value,
                },
            });
            success.textContent =
                `✓ Sale recorded: ${product ? product.name : 'product'} × ${quantity}. Stock remaining: ${stockRemaining}.`;
            success.hidden = false;
            staffSaleForm.reset();
            document.getElementById('staffSaleDate').value = todayISO();
            await refreshAll();
        } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
        }
    });
}

const staffExpenseForm = document.getElementById('staffExpenseForm');
if (staffExpenseForm) {
    document.getElementById('staffExpenseDate').value = todayISO();

    staffExpenseForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        await api('/api/expenses', {
        method: 'POST',
        body: {
            description: document.getElementById('staffExpenseDescription').value,
            category: document.getElementById('staffExpenseCategory').value,
            amount: Number(document.getElementById('staffExpenseAmount').value || 0),
            date: document.getElementById('staffExpenseDate').value,
        },
        });
        staffExpenseForm.reset();
        document.getElementById('staffExpenseDate').value = todayISO();
        await refreshAll();
    });
}

const staffSearch = document.getElementById('staffSearch');
if (staffSearch) staffSearch.addEventListener('input', renderStaffPage);

// ---- Reports (totals calculated by the server) ----
function renderReports() {
    const rows = document.getElementById('reportRows');
    if (!rows) return;

    const products = state.products;
    const movements = state.movements;
    const reports = state.reports || {
        stockValue: 0, revenue: 0, purchaseCost: 0, totalExpenses: 0,
    };

    const soldByProduct = {};
    movements
        .filter((m) => m.type === 'sale')
        .forEach((m) => {
        soldByProduct[m.product_id] = (soldByProduct[m.product_id] || 0) + Number(m.quantity);
        });

    const money = (n) => `GH₵ ${Number(n).toFixed(2)}`;
    document.getElementById('reportStockValue').textContent = money(reports.stockValue);
    document.getElementById('reportRevenue').textContent = money(reports.revenue);
    document.getElementById('reportPurchases').textContent = money(reports.purchaseCost);
    document.getElementById('reportExpenses').textContent = money(reports.totalExpenses);

    document.getElementById('reportEmpty').hidden = products.length > 0;
    rows.innerHTML = products.map((product) => {
        const sold = soldByProduct[product.id] || 0;
        return `
        <tr>
            <td>${escapeHtml(product.name)}</td>
            <td>${product.stock}</td>
            <td>${money(product.cost)}</td>
            <td>${money(product.price)}</td>
            <td>${sold}</td>
            <td>${money(sold * Number(product.price))}</td>
        </tr>
        `;
    }).join('');
}

// ---- Settings ----
const settingsForm = document.getElementById('settingsForm');
if (settingsForm) {
    settingsForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        await api('/api/settings', {
        method: 'PUT',
        body: {
            businessName: document.getElementById('settingBusinessName').value,
            fullName: document.getElementById('settingFullName').value,
            currency: document.getElementById('settingCurrency').value,
            defaultReorder: Number(document.getElementById('settingDefaultReorder').value || 5),
        },
        });
        document.getElementById('settingsSaved').hidden = false;
        await refreshAll();
    });
}

// ---- My Account: change password + new recovery code ----
const changePasswordForm = document.getElementById('changePasswordForm');
if (changePasswordForm) {
    changePasswordForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('changePasswordError');
        const success = document.getElementById('changePasswordSuccess');
        error.hidden = true;
        success.hidden = true;

        const newPassword = document.getElementById('newPassword').value;
        if (!checkPasswordStrength(newPassword).strong) {
            error.textContent = 'New password is too weak — satisfy all five checklist rules.';
            error.hidden = false;
            return;
        }
        if (newPassword !== document.getElementById('confirmPassword').value) {
            error.textContent = 'New password and confirmation do not match.';
            error.hidden = false;
            return;
        }

        try {
            await api('/api/change-password', {
                method: 'POST',
                body: {
                currentPassword: document.getElementById('currentPassword').value,
                newPassword,
                },
            });
            changePasswordForm.reset();
            success.hidden = false;
        } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
        }
    });
}

const newRecoveryBtn = document.getElementById('newRecoveryBtn');
if (newRecoveryBtn) {
    newRecoveryBtn.addEventListener('click', async () => {
        // Server generates the code and stores only its hash;
        // the old code stops working immediately.
        const { recoveryCode } = await api('/api/new-recovery-code', { method: 'POST' });
        document.getElementById('newRecoveryCodeText').textContent = recoveryCode;
        document.getElementById('newRecoveryRow').hidden = false;
    });
}

// Copy button with honest confirmation, reusable for any code box.
function wireCopyButton(buttonId, codeId, successId, failId) {
    const button = document.getElementById(buttonId);
    if (!button) return;
    button.addEventListener('click', async () => {
        const codeEl = document.getElementById(codeId);
        const success = document.getElementById(successId);
        const fail = document.getElementById(failId);
        success.hidden = true;
        fail.hidden = true;
        try {
            await navigator.clipboard.writeText(codeEl.textContent);
            button.textContent = '✓ Copied!';
            button.classList.add('copied');
            codeEl.classList.add('copied');
            success.hidden = false;
            setTimeout(() => {
                button.textContent = 'Copy';
                button.classList.remove('copied');
                codeEl.classList.remove('copied');
            }, 4000);
        } catch {
            fail.hidden = false;
            const range = document.createRange();
            range.selectNodeContents(codeEl);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        }
    });
}

wireCopyButton('copyNewRecoveryBtn', 'newRecoveryCodeText', 'newCopySuccess', 'newCopyFail');

// ---- Forgot Password (recovery code, no reset email) ----
const forgotLink = document.getElementById('forgotLink');
if (forgotLink) {
    const modal = document.getElementById('forgotModal');
    forgotLink.addEventListener('click', (event) => {
        event.preventDefault();
        modal.hidden = false;
    });
    document.getElementById('forgotCloseBtn').addEventListener('click', () => {
        modal.hidden = true;
    });
}

const forgotForm = document.getElementById('forgotForm');
if (forgotForm) {
    forgotForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('forgotError');
        const success = document.getElementById('forgotSuccess');
        error.hidden = true;
        success.hidden = true;

        const newPassword = document.getElementById('forgotNewPassword').value;
        if (!checkPasswordStrength(newPassword).strong) {
            error.textContent = 'New password is too weak — satisfy all five checklist rules.';
            error.hidden = false;
            return;
        }

        try {
            const { recoveryCode } = await api('/api/forgot-password', {
                method: 'POST',
                body: {
                username: document.getElementById('forgotUsername').value,
                recoveryCode: document.getElementById('forgotCode').value,
                newPassword,
                },
            });
            forgotForm.reset();
            // The old code is used up; show the fresh one to save.
            success.textContent =
                `✓ Password reset. Your new recovery code is ${recoveryCode} — save it now.`;
            success.hidden = false;
        } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
        }
    });
}

// Footer year, always current
const footerYear = document.getElementById('footerYear');
if (footerYear) footerYear.textContent = new Date().getFullYear();

// ---- Button ripple: a circle grows from where you clicked ----
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

if (!reduceMotion) {
    document.querySelectorAll('.btn, .footer-contact a').forEach((button) => {
        button.addEventListener('click', (event) => {
        const rect = button.getBoundingClientRect();
        const size = Math.max(rect.width, rect.height);
        const ripple = document.createElement('span');
        ripple.className = 'ripple';
        ripple.style.width = ripple.style.height = `${size}px`;
        ripple.style.left = `${event.clientX - rect.left - size / 2}px`;
        ripple.style.top = `${event.clientY - rect.top - size / 2}px`;
        button.appendChild(ripple);
        setTimeout(() => ripple.remove(), 650);
        });
    });

    // ---- Hero glow follows the mouse ----
    const hero = document.querySelector('.hero');
    if (hero) {
        hero.addEventListener('mousemove', (event) => {
        const rect = hero.getBoundingClientRect();
        hero.style.setProperty('--mx', `${event.clientX - rect.left}px`);
        hero.style.setProperty('--my', `${event.clientY - rect.top}px`);
        });
    }
}

// ---- Scroll reveal: homepage content appears as you scroll to it ----
(function () {
    const items = document.querySelectorAll('.reveal');
    if (!items.length) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || !('IntersectionObserver' in window)) {
        items.forEach((item) => item.classList.add('revealed'));
        return;
    }

    const observer = new IntersectionObserver(
        (entries) => {
            entries.forEach((entry) => {
                if (entry.isIntersecting) {
                    entry.target.classList.add('revealed');
                    observer.unobserve(entry.target);
                }
            });
        },
        { threshold: 0.15, rootMargin: '0px 0px -40px 0px' }
    );

    items.forEach((item) => observer.observe(item));
})();

// ---- Topbar: notifications, profile menu, mobile sidebar ----
(function () {
    const sidebar = document.getElementById('sidebar');
    const closeSidebar = () => sidebar && sidebar.classList.remove('open');

    const closeBtn = document.getElementById('sidebarClose');
    if (closeBtn) closeBtn.addEventListener('click', closeSidebar);

    // Selecting any menu item collapses the sidebar on mobile
    document.querySelectorAll('.sidebar-nav a').forEach((link) => {
        link.addEventListener('click', closeSidebar);
    });

    const alertsBtn = document.getElementById('alertsBtn');
    const alertsPanel = document.getElementById('alertsPanel');
    const profileBtn = document.getElementById('profileBtn');
    const profilePanel = document.getElementById('profilePanel');

    function renderAlerts() {
        const list = document.getElementById('alertsList');
        if (!list) return;
        const items = (state.products || []).filter(
            (p) => Number(p.stock) <= Number(p.reorder_point)
        );
        if (!items.length) {
            list.innerHTML = '<p class="alert-empty">No notifications. Stock levels are fine.</p>';
            return;
        }
        list.innerHTML = items.map((p) => {
            const out = Number(p.stock) === 0;
            return '<div class="alert-item"><strong>' +
                (out ? 'Out of stock' : 'Low stock') + ': ' + p.name + '</strong>' +
                Number(p.stock) + ' remaining (reorder point ' + Number(p.reorder_point) + ')</div>';
        }).join('');
    }

    function toggle(panel, other) {
        if (!panel) return;
        const opening = panel.hidden;
        if (other) other.hidden = true;
        panel.hidden = !opening;
        return opening;
    }

    if (alertsBtn) {
        alertsBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (toggle(alertsPanel, profilePanel)) renderAlerts();
        });
    }

    if (profileBtn) {
        const openProfile = (e) => {
            e.stopPropagation();
            if (toggle(profilePanel, alertsPanel)) {
                const user = currentUser();
                if (user) {
                    document.getElementById('profileName').textContent = user.name;
                    document.getElementById('profileMeta').textContent =
                        '@' + user.username + ' · ' +
                        (user.role === 'admin' ? 'Administrator' : 'Staff');
                }
            }
        };
        profileBtn.addEventListener('click', openProfile);
        profileBtn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') openProfile(e);
        });
    }

    const profileLogout = document.getElementById('profileLogout');
    if (profileLogout) {
        profileLogout.addEventListener('click', (e) => {
            e.preventDefault();
            document.getElementById('logoutLink').click();
        });
    }

    // Clicking anywhere else closes the dropdowns and the sidebar
    document.addEventListener('click', (e) => {
        const menuBtn = document.getElementById('menuBtn');
        if (sidebar && sidebar.classList.contains('open') &&
            !sidebar.contains(e.target) &&
            !(menuBtn && menuBtn.contains(e.target))) {
            closeSidebar();
        }
        [alertsPanel, profilePanel].forEach((panel) => {
            if (panel && !panel.hidden && !panel.contains(e.target)) panel.hidden = true;
        });
    });
})();

// ---- Profile photo upload ----
(function () {
    const input = document.getElementById('avatarInput');
    const avatarEl = document.getElementById('userAvatar');

    function showAvatar(user) {
        if (!avatarEl || !user) return;
        if (user.avatar) {
            avatarEl.innerHTML = '<img src="' + user.avatar + '" alt="Profile photo">';
        }
    }
    // Show saved photo once the signed-in user loads
    const wait = setInterval(() => {
        const user = typeof currentUser === 'function' ? currentUser() : null;
        if (user) { showAvatar(user); clearInterval(wait); }
    }, 300);
    setTimeout(() => clearInterval(wait), 10000);

    if (!input) return;
    input.addEventListener('change', () => {
        const file = input.files[0];
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            alert('Please choose an image file.');
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            // Resize to max 256px so the database stays light
            const img = new Image();
            img.onload = async () => {
                const size = Math.min(256, Math.max(img.width, img.height));
                const scale = size / Math.max(img.width, img.height);
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
                try {
                    const data = await api('/api/profile-avatar', {
                        method: 'POST',
                        body: { avatar: dataUrl },
                    });
                    signedInUser = data.user;
                    showAvatar(data.user);
                    alert('Profile photo updated.');
                } catch (err) {
                    alert(err.message || 'Could not upload the photo. Please try again.');
                }
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
        input.value = '';
    });
})();

// ---- Profile details in My Account ----
(function () {
    function fillProfileDetails() {
        const user = typeof currentUser === 'function' ? currentUser() : null;
        const box = document.getElementById('profileDetails');
        if (!user || !box) return false;
        document.getElementById('profileDetailsName').textContent = user.name;
        document.getElementById('profileDetailsMeta').textContent =
            '@' + user.username + ' · ' +
            (user.role === 'admin' ? 'Administrator' : 'Staff');
        document.getElementById('profileDetailsEmail').textContent =
            user.email ? user.email : 'No email on file';
        document.getElementById('profileDetailsStatus').textContent =
            user.active ? 'Active' : 'Deactivated';
        const avatar = document.getElementById('profileDetailsAvatar');
        if (user.avatar) {
            avatar.innerHTML = '<img src="' + user.avatar + '" alt="Profile photo">';
        } else {
            avatar.textContent = (user.name || 'U').trim().charAt(0).toUpperCase();
        }
        return true;
    }
    const wait = setInterval(() => { if (fillProfileDetails()) clearInterval(wait); }, 300);
    setTimeout(() => clearInterval(wait), 10000);
    // Refresh details each time My Account is opened from the profile menu
    document.querySelectorAll('a[href="#myAccount"]').forEach((link) => {
        link.addEventListener('click', fillProfileDetails);
    });
})();

// ---- Back to top ----
(function () {
    const btn = document.getElementById('backToTop');
    if (!btn) return;
    window.addEventListener('scroll', () => {
        btn.classList.toggle('show', window.scrollY > 400);
    }, { passive: true });
    btn.addEventListener('click', () => {
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    });
})();

// ---- Profile menu collapses on selection + logout confirmation ----
(function () {
    const profilePanel = document.getElementById('profilePanel');
    const alertsPanel = document.getElementById('alertsPanel');
    const overlay = document.getElementById('logoutConfirm');

    // Selecting any profile menu item collapses the menu
    if (profilePanel) {
        profilePanel.querySelectorAll('a, label').forEach((item) => {
            item.addEventListener('click', () => { profilePanel.hidden = true; });
        });
    }
    if (alertsPanel) {
        alertsPanel.addEventListener('click', () => { alertsPanel.hidden = true; });
    }

    function askLogout(event) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (profilePanel) profilePanel.hidden = true;
        if (overlay) overlay.hidden = false;
    }
    // Capture phase runs before the original logout handler
    ['logoutLink', 'profileLogout'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('click', askLogout, true);
    });

    const cancel = document.getElementById('logoutCancel');
    if (cancel) cancel.addEventListener('click', () => { overlay.hidden = true; });
    if (overlay) {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.hidden = true;
        });
    }
    const yes = document.getElementById('logoutYes');
    if (yes) {
        yes.addEventListener('click', async () => {
            yes.disabled = true;
            yes.textContent = 'Logging out...';
            try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* still leave */ }
            window.location.href = 'login.html';
        });
    }
})();

// ---- Load standard parts list ----
(function () {
    const btn = document.getElementById('seedPartsBtn');
    if (!btn) return;
    btn.addEventListener('click', async () => {
        if (!confirm('Load the organised product list (26 part categories, 149 products)? Existing items are kept, duplicates skipped.')) return;
        btn.disabled = true;
        btn.textContent = 'Loading parts...';
        try {
            const data = await api('/api/seed-parts', { method: 'POST' });
            const note = document.getElementById('seedPartsNote');
            note.hidden = false;
            note.textContent = data.productsAdded > 0 || data.categoriesRemoved > 0
                ? '✓ ' + data.productsAdded + ' products loaded in ' + data.categoriesAdded + ' new categories. Now add prices and stock.'
                : '✓ Done — old empty categories cleaned up.';
            await refreshAll();
        } catch (err) {
            alert(err.message || 'Could not load the parts list.');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Load organised product list';
        }
    });
})();

// ---- Hamburger icon becomes X while the mobile menu is open ----
(function () {
    const menuBtn = document.getElementById('menuBtn');
    const sidebar = document.querySelector('.sidebar');
    if (!menuBtn || !sidebar) return;
    const icon = menuBtn.querySelector('i');
    function syncIcon() {
        const open = sidebar.classList.contains('open');
        if (icon) icon.className = open ? 'bx bx-x' : 'bx bx-menu';
        menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
        menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    new MutationObserver(syncIcon).observe(sidebar, { attributes: true, attributeFilter: ['class'] });
    syncIcon();
})();

// ---- Product search, filter, sort, pagination, edit, bulk, CSV, dark mode, audit ----
let productPage = 1;
const PRODUCTS_PER_PAGE = 25;
function productSearchTerm() {
    const el = document.getElementById('globalSearch');
    return el ? el.value.trim().toLowerCase() : '';
}
const originalRenderProducts = renderProducts;
renderProducts = function () {
    const rows = document.getElementById('productRows');
    if (!rows) return;
    const term = productSearchTerm();
    const catFilter = document.getElementById('productCategoryFilter');
    const sortSel = document.getElementById('productSort');
    if (catFilter && catFilter.options.length <= 1 && state.categories.length) {
        catFilter.innerHTML = '<option value="">All categories</option>' +
            state.categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    }
    let list = state.products.filter((p) => {
        const cat = state.categories.find((c) => c.id === p.category_id);
        const hay = (p.name + ' ' + p.sku + ' ' + (cat ? cat.name : '')).toLowerCase();
        return (!term || hay.includes(term)) &&
            (!catFilter || !catFilter.value || String(p.category_id) === catFilter.value);
    });
    const sortBy = sortSel ? sortSel.value : 'name';
    list.sort((a, b) => sortBy === 'stock' ? a.stock - b.stock
        : sortBy === 'price' ? a.price - b.price
        : a.name.localeCompare(b.name));
    const pages = Math.max(1, Math.ceil(list.length / PRODUCTS_PER_PAGE));
    if (productPage > pages) productPage = pages;
    const pageItems = list.slice((productPage - 1) * PRODUCTS_PER_PAGE, productPage * PRODUCTS_PER_PAGE);
    document.getElementById('productsEmpty').hidden = list.length > 0;
    const info = document.getElementById('productsPageInfo');
    if (info) info.textContent = 'Page ' + productPage + ' of ' + pages + ' (' + list.length + ' products)';
    rows.innerHTML = pageItems.map((product) => {
        const category = state.categories.find((c) => c.id === product.category_id);
        const status = productStatus(product);
        return `<tr>
            <td>${escapeHtml(product.sku)}</td>
            <td>${escapeHtml(product.name)}</td>
            <td>${category ? escapeHtml(category.name) : '—'}</td>
            <td><input class="inline-edit" type="number" min="0" step="0.01" value="${Number(product.cost)}" data-bulk="cost" data-id="${product.id}"></td>
            <td><input class="inline-edit" type="number" min="0" step="0.01" value="${Number(product.price)}" data-bulk="price" data-id="${product.id}"></td>
            <td><input class="inline-edit" type="number" min="0" step="1" value="${product.stock}" data-bulk="stock" data-id="${product.id}"></td>
            <td><span class="pill ${status.pill}">${status.label}</span></td>
            <td>
                <button type="button" data-edit-product="${product.id}">Edit</button>
                <button type="button" data-delete-product="${product.id}" aria-label="Delete ${escapeHtml(product.name)}">×</button>
            </td>
        </tr>`;
    }).join('');
    rows.querySelectorAll('[data-delete-product]').forEach((button) => {
        button.addEventListener('click', async () => {
            if (!confirm('Delete this product and its movement history?')) return;
            await api(`/api/products/${button.dataset.deleteProduct}`, { method: 'DELETE' });
            await refreshAll();
        });
    });
    rows.querySelectorAll('[data-edit-product]').forEach((button) => {
        button.addEventListener('click', async () => {
            const p = state.products.find((x) => String(x.id) === button.dataset.editProduct);
            if (!p) return;
            const name = prompt('Product name:', p.name); if (name === null) return;
            const sku = prompt('SKU:', p.sku); if (sku === null) return;
            const price = prompt('Selling price (GH₵):', p.price); if (price === null) return;
            const cost = prompt('Cost price (GH₵):', p.cost); if (cost === null) return;
            const stock = prompt('Quantity in stock:', p.stock); if (stock === null) return;
            const reorder = prompt('Reorder point:', p.reorder_point); if (reorder === null) return;
            try {
                await api(`/api/products/${p.id}`, { method: 'PATCH',
                    body: { name, sku, reorderPoint: Number(reorder) } });
                await refreshAll();
            } catch (err) { alert(err.message); }
        });
    });
};
(function () {
    const search = document.getElementById('globalSearch');
    if (search) search.addEventListener('input', () => {
        productPage = 1;
        renderProducts();
        const panel = document.getElementById('products');
        if (panel && search.value.trim()) {
            panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    });
    ['productCategoryFilter', 'productSort'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', () => { productPage = 1; renderProducts(); });
    });
    const prev = document.getElementById('productsPrev');
    const next = document.getElementById('productsNext');
    if (prev) prev.addEventListener('click', () => { if (productPage > 1) { productPage--; renderProducts(); } });
    if (next) next.addEventListener('click', () => { productPage++; renderProducts(); });

    const bulkBtn = document.getElementById('bulkSaveBtn');
    if (bulkBtn) bulkBtn.addEventListener('click', async () => {
        const byId = {};
        document.querySelectorAll('[data-bulk]').forEach((input) => {
            byId[input.dataset.id] = byId[input.dataset.id] || { id: Number(input.dataset.id) };
            byId[input.dataset.id][input.dataset.bulk] = Number(input.value) || 0;
        });
        const rows = Object.values(byId).map((r) => {
            const p = state.products.find((x) => x.id === r.id);
            return { ...r, reorderPoint: p ? p.reorder_point : 5 };
        });
        bulkBtn.disabled = true;
        try {
            const data = await api('/api/products/bulk', { method: 'POST', body: { rows } });
            alert('Saved ' + data.updated + ' products on this page.');
            await refreshAll();
        } catch (err) { alert(err.message); }
        bulkBtn.disabled = false;
    });

    const exportBtn = document.getElementById('exportCsvBtn');
    if (exportBtn) exportBtn.addEventListener('click', () => {
        const lines = ['sku,name,category,cost,price,stock,reorder_point'];
        state.products.forEach((p) => {
            const cat = state.categories.find((c) => c.id === p.category_id);
            lines.push([p.sku, '"' + p.name.replace(/"/g, '""') + '"',
                cat ? '"' + cat.name.replace(/"/g, '""') + '"' : '',
                p.cost, p.price, p.stock, p.reorder_point].join(','));
        });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
        a.download = 'nb-enterprise-products.csv';
        a.click();
    });

    const importInput = document.getElementById('importCsvInput');
    if (importInput) importInput.addEventListener('change', async () => {
        const file = importInput.files[0];
        if (!file) return;
        const text = await file.text();
        const rows = [];
        text.split(/\r?\n/).slice(1).forEach((line) => {
            const parts = line.match(/(".*?"|[^,]+)(?=,|$)/g);
            if (!parts || parts.length < 6) return;
            const sku = parts[0].replace(/"/g, '').trim();
            const p = state.products.find((x) => x.sku === sku);
            if (p) rows.push({ id: p.id, cost: Number(parts[3]) || 0,
                price: Number(parts[4]) || 0, stock: Number(parts[5]) || 0,
                reorderPoint: Number(parts[6]) || p.reorder_point });
        });
        if (!rows.length) { alert('No matching SKUs found in that CSV.'); return; }
        const data = await api('/api/products/bulk', { method: 'POST', body: { rows } });
        alert('Imported prices/stock for ' + data.updated + ' products.');
        await refreshAll();
    });

    // Dark mode (remembered)
    const toggle = document.getElementById('themeToggle');
    function syncThemeIcon() {
        if (!toggle) return;
        const dark = document.body.classList.contains('dark-mode');
        toggle.innerHTML = dark ? '<i class="bx bx-sun"></i>' : '<i class="bx bx-moon"></i>';
        toggle.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    }
    if (localStorage.getItem('nb-theme') === 'dark') document.body.classList.add('dark-mode');
    syncThemeIcon();
    if (toggle) toggle.addEventListener('click', () => {
        const dark = document.body.classList.toggle('dark-mode');
        localStorage.setItem('nb-theme', dark ? 'dark' : 'light');
        syncThemeIcon();
    });

    // Audit log
    const auditList = document.getElementById('auditList');
    if (auditList) {
        setTimeout(async () => {
            try {
                const data = await api('/api/audit-log');
                if (data.entries.length) {
                    auditList.innerHTML = data.entries.map((e) =>
                        `<p class="panel-note">${escapeHtml(e.created_at)} — <strong>${escapeHtml(e.actor)}</strong> ${escapeHtml(e.action)} ${escapeHtml(e.detail)}</p>`
                    ).join('');
                }
            } catch (err) { /* admin only */ }
        }, 800);
    }
})();

// ---- Customers, invoices, 2FA, ranged profit report, low-stock WhatsApp, product images ----
(function () {
    async function loadCustomers() {
        const list = document.getElementById('customerList');
        if (!list) return;
        try {
            const data = await api('/api/customers');
            list.innerHTML = data.customers.length
                ? data.customers.map((c) => `<p class="panel-note"><strong>${escapeHtml(c.name)}</strong> ${escapeHtml(c.phone || '')}
                    <button type="button" data-invoice-customer="${escapeHtml(c.name)}">Print invoice</button>
                    <button type="button" data-delete-customer="${c.id}">×</button></p>`).join('')
                : '<p class="empty-state">No customers yet.</p>';
            list.querySelectorAll('[data-delete-customer]').forEach((b) =>
                b.addEventListener('click', async () => {
                    if (!confirm('Delete this customer?')) return;
                    await api(`/api/customers/${b.dataset.deleteCustomer}`, { method: 'DELETE' });
                    loadCustomers();
                }));
            list.querySelectorAll('[data-invoice-customer]').forEach((b) =>
                b.addEventListener('click', () => printInvoice(b.dataset.invoiceCustomer)));
        } catch (err) { /* not signed in */ }
    }
    function printInvoice(customer) {
        const sales = (state.movements || []).filter((m) => m.type === 'sale').slice(0, 20);
        const total = sales.reduce((s, m) => s + m.quantity * m.unit_price, 0);
        const win = window.open('', '_blank');
        win.document.write(`<html><head><title>NB Enterprise Invoice</title>
            <style>body{font-family:Arial;padding:40px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #ccc;padding:8px;text-align:left}</style></head>
            <body><h1>NB Enterprise</h1><p>Nana Boakye Enterprise · +233 59 566 5611</p>
            <h2>Invoice — ${escapeHtml(customer)}</h2><p>${new Date().toLocaleDateString()}</p>
            <table><tr><th>Date</th><th>Item</th><th>Qty</th><th>Amount</th></tr>
            ${sales.map((m) => `<tr><td>${escapeHtml(m.date)}</td><td>${escapeHtml(m.product_name || '')}</td><td>${m.quantity}</td><td>GH₵ ${(m.quantity * m.unit_price).toFixed(2)}</td></tr>`).join('')}
            </table><h3>Total: GH₵ ${total.toFixed(2)}</h3>
            <script>window.print()<\/script></body></html>`);
        win.document.close();
    }
    const form = document.getElementById('customerForm');
    if (form) {
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            await api('/api/customers', { method: 'POST', body: {
                name: document.getElementById('customerName').value,
                phone: document.getElementById('customerPhone').value } });
            form.reset(); loadCustomers();
        });
        setTimeout(loadCustomers, 800);
    }
    const setup = document.getElementById('setup2faBtn');
    if (setup) setup.addEventListener('click', async () => {
        if (!confirm('Enable 2FA? You will need an authenticator app code at every login.')) return;
        const data = await api('/api/2fa/setup', { method: 'POST' });
        const note = document.getElementById('twoFactorNote');
        note.hidden = false;
        note.textContent = 'Add this secret to your authenticator app now (shown once): ' + data.secret;
    });
    const disable = document.getElementById('disable2faBtn');
    if (disable) disable.addEventListener('click', async () => {
        const code = prompt('Enter current authenticator code to disable 2FA:');
        if (!code) return;
        try { await api('/api/2fa/disable', { method: 'POST', body: { code } }); alert('2FA disabled.'); }
        catch (err) { alert(err.message); }
    });
    const everywhere = document.getElementById('logoutEverywhereBtn');
    if (everywhere) everywhere.addEventListener('click', async () => {
        if (!confirm('Log out on all devices, including this one?')) return;
        await api('/api/logout-everywhere', { method: 'POST' });
        window.location.href = 'login.html';
    });
    const rangeBtn = document.getElementById('reportRangeBtn');
    if (rangeBtn) rangeBtn.addEventListener('click', async () => {
        const from = document.getElementById('reportFrom').value;
        const to = document.getElementById('reportTo').value;
        const data = await api(`/api/reports/range?from=${from}&to=${to}`);
        document.getElementById('reportRangeResult').innerHTML =
            `<p class="panel-note">Revenue GH₵ ${data.revenue.toFixed(2)} · Purchases GH₵ ${data.purchases.toFixed(2)} · Expenses GH₵ ${data.expenses.toFixed(2)} · <strong>Profit GH₵ ${data.profit.toFixed(2)}</strong></p>` +
            data.byProduct.map((r) => `<p class="panel-note">${escapeHtml(r.name)} — ${r.units} sold, revenue GH₵ ${r.revenue.toFixed(2)}, profit GH₵ ${r.profit.toFixed(2)}</p>`).join('');
    });
    setTimeout(() => {
        const link = document.getElementById('lowStockWhatsApp');
        if (link && state.products) {
            const low = state.products.filter((p) => p.stock <= p.reorder_point);
            const text = 'NB Enterprise low stock:\n' + low.map((p) => `- ${p.name}: ${p.stock} left`).join('\n');
            link.href = 'https://wa.me/233595665611?text=' + encodeURIComponent(text);
        }
    }, 1200);
})();

// ---- Inventory, Purchases, Sales, Suppliers sections ----
(function () {
    function movementRows(type) {
        const list = (state.movements || []).filter((m) => m.type === type);
        if (!list.length) return '<p class="empty-state">Nothing recorded yet.</p>';
        return list.slice(0, 50).map((m) =>
            `<p class="panel-note">${escapeHtml(m.date)} — <strong>${escapeHtml(m.product_name || '')}</strong> × ${m.quantity} · GH₵ ${(m.quantity * m.unit_price).toFixed(2)} · by ${escapeHtml(m.recorded_by)}</p>`
        ).join('');
    }
    async function loadSuppliers() {
        const list = document.getElementById('supplierList');
        if (!list) return;
        try {
            const data = await api('/api/suppliers');
            list.innerHTML = data.suppliers.length
                ? data.suppliers.map((s) => `<p class="panel-note"><strong>${escapeHtml(s.name)}</strong> ${escapeHtml(s.phone || '')}
                    <button type="button" data-delete-supplier="${s.id}">×</button></p>`).join('')
                : '<p class="empty-state">No suppliers yet. Add your first supplier above.</p>';
            list.querySelectorAll('[data-delete-supplier]').forEach((b) =>
                b.addEventListener('click', async () => {
                    if (!confirm('Delete this supplier?')) return;
                    await api(`/api/suppliers/${b.dataset.deleteSupplier}`, { method: 'DELETE' });
                    loadSuppliers();
                }));
        } catch (err) { /* admin only */ }
    }
    function fillSections() {
        const inv = document.getElementById('inventoryList');
        if (inv && state.products) {
            inv.innerHTML = state.products.length
                ? state.products.map((p) => {
                    const status = productStatus(p);
                    return `<p class="panel-note"><strong>${escapeHtml(p.name)}</strong> — ${p.stock} in stock · <span class="pill ${status.pill}">${status.label}</span></p>`;
                }).join('')
                : '<p class="empty-state">No products yet.</p>';
        }
        const pur = document.getElementById('purchaseList');
        if (pur) pur.innerHTML = movementRows('purchase');
        const sal = document.getElementById('salesList');
        if (sal) sal.innerHTML = movementRows('sale');
    }
    const form = document.getElementById('supplierForm');
    if (form) form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await api('/api/suppliers', { method: 'POST', body: {
            name: document.getElementById('supplierName').value,
            phone: document.getElementById('supplierPhone').value } });
        form.reset(); loadSuppliers();
    });
    setTimeout(() => { fillSections(); loadSuppliers(); }, 1000);
    document.querySelectorAll('.sidebar-nav a').forEach((a) =>
        a.addEventListener('click', () => setTimeout(fillSections, 100)));
})();
