# NB Enterprise — Inventory Dashboard

A full web app for **NB Enterprise (Nana Boakye Enterprise)**, a chainsaw and
spare-parts business. It has a public landing homepage, a flip-card
login/registration form, an admin dashboard and a staff dashboard, backed by a
Node.js server and an online Turso (SQLite/libSQL) database.

**Contact:** Call or WhatsApp +233 59 566 5611

**Live Link:** https://nb-enterprise-ims.onrender.com

## Features

### Public site

- Landing homepage with hero, feature cards, zigzag product sections
  (Chainsaws, Spare Parts, Trusted Service), About section and a
  multi-column footer with call/WhatsApp links
- Glassy button hovers, click ripple effect and a mouse-follow hero glow
  (both respect `prefers-reduced-motion`)
- Custom 404 page for unknown addresses
- Responsive, mobile-first layout for phones, tablets and desktop, with
  scroll-reveal homepage sections; wide dashboard tables scroll sideways
  inside their panel on small screens
- Back-to-top button on the homepage and both dashboards

### Accounts and security

- Flip-card login page: one neumorphic card flips between Login and
  Registration, with floating labels and an electric border glow on
  the focused input, in NB navy and orange
- The **first account registered becomes the admin**; after that,
  registration locks automatically — the Registration screen and every
  "Create account" link disappear, and the server refuses new registrations
- Only the admin can create staff accounts
- Staff sign in with the username and password the admin gives them
- Password visibility eye toggle on every password box
- Live password strength check wherever a password is created or reset;
  weak passwords are rejected in the browser and on the server
- One-time recovery code with a "Copied!" confirmation; Forgot Password
  works by recovery code (no reset email is sent)
- Passwords and recovery codes are hashed with bcrypt; sessions are
  httpOnly cookies; role checks are enforced on the server
- Deactivating a staff account blocks sign-in while keeping their sales
  and expense history; deleting removes the account permanently
- Profile menu with per-user profile photo upload and My Account profile
  details; logging out asks for confirmation first
- Backend files under `/server` are never served as static files

### Admin dashboard

- Dashboard with stat cards (total products, in stock, low stock,
  out of stock), Stock In vs Stock Out chart (last 6 months), Inventory
  by Category donut, Recent Transactions, Stock Status bars and
  Top Selling Products
- Categories: add, colour and delete your own
- Products: SKU, name, category, cost price, selling price, opening
  stock and per-product reorder point; low stock is flagged automatically
- Opening stock is stored as stock on hand, not as a purchase, so
  purchase totals are never inflated
- Purchases, sales, returns and damage movements, each recording who
  recorded it and the price at the time of the movement
- Expenses, Suppliers, Reports (stock value, sales revenue, purchase
  cost, total expenses) and Settings (business name, currency, default
  reorder point)
- Account management: create staff, activate/deactivate, reset
  passwords, delete accounts
- Bell notifications panel listing low-stock and out-of-stock products
- One-click organised product list: 26 part categories with 149
  brand-variant products (original/imitation lines included), ready for
  prices and stock; safe to run twice, duplicates are skipped
- Sticky topbar keeps the hamburger, search, bell and profile reachable
  while scrolling; on mobile the sidebar collapses on selection, the
  ✕ button or tapping outside, and the hamburger becomes ✕ while open

### Staff dashboard

- Record sales and expenses, view stock remaining and own recent activity
- Staff never see cost prices — the server removes them before responding

## Tech stack

- **Frontend:** HTML, CSS, JavaScript (no framework)
- **Backend:** Node.js + Express
- **Database:** Turso (online SQLite / libSQL) via `@libsql/client`
- **Auth:** bcrypt password hashing, cookie sessions, server-side role checks

## Project structure

```text
nb-enterprise/
├── index.html          Landing homepage
├── login.html          Flip-card login / registration form
├── dashboard.html      Admin dashboard
├── staff.html          Staff dashboard
├── 404.html            Custom not-found page
├── README.md
├── assets/
│   ├── styles.css
│   ├── script.js
│   ├── logo.png        Transparent 3D logo
│   └── favicon.png     Chainsaw favicon
└── server/
    ├── package.json
    ├── db.js           Turso connection and table creation
    ├── server.js       Express server and API
    ├── .env            Secret variables (never commit this)
    └── .env.example    Variable names only (safe to commit)
```

## Running locally

You need [Node.js](https://nodejs.org) 20.6 or newer and a free
[Turso](https://turso.tech) database named `nb-enterprise`.

1. Create the Turso database and copy its database URL and auth token.
2. In the `server/` folder, copy `.env.example` to `.env` and fill in:

   ```text
   PORT=3000
   SESSION_SECRET=a-long-random-secret
   TURSO_DATABASE_URL=libsql://nb-enterprise-yourname.turso.io
   TURSO_AUTH_TOKEN=your-turso-auth-token
   ```

3. Install and start:

   ```bash
   cd server
   npm install
   npm start
   ```

4. Open <http://localhost:3000>. Tables are created automatically on
   first start.
5. Click **Create account** and register — the first account becomes the
   admin. Save the recovery code shown; registration then locks.
6. Sign in as admin and create staff accounts from the Accounts section.

To view the site on your phone while testing, connect the phone to the
same Wi-Fi and open `http://<your-computer-IP>:3000`.

## Environment variables

| Variable             | Purpose                                             |
| -------------------- | --------------------------------------------------- |
| `PORT`               | Port the server listens on (default `3000`)         |
| `SESSION_SECRET`     | Secret used to sign session cookies                 |
| `TURSO_DATABASE_URL` | Turso database URL, starts with `libsql://`         |
| `TURSO_AUTH_TOKEN`   | Turso auth token for that database                  |

Secrets live only in `.env` locally and in the host's environment
settings when deployed — never in code, chat or GitHub. `.env` is listed
in `.gitignore`.

## Deployment

The database lives on Turso, so the app server needs no persistent disk
and can run on any Node.js host, including free tiers.

- Install command: `npm install` (run inside `server/`)
- Start command: `npm start` (run inside `server/`)
- Set `SESSION_SECRET`, `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in
  the host's environment settings; the host provides `PORT`
- Serve over HTTPS so session cookies and passwords travel encrypted
- Redeploying or moving hosts does not touch the data — it stays in Turso

## Starting afresh

There is no delete-admin button in the app, by design. To reset the
shop, clear the tables in the Turso SQL console (children first), then
restart the server and register again — the first account becomes the
new admin:

```sql
DELETE FROM movements;
DELETE FROM expenses;
DELETE FROM products;
DELETE FROM categories;
DELETE FROM users;
```

Export a backup first; deleting rows cannot be undone. For a different
shop, use a second Turso database instead of wiping the live one.

Deploying does not affect existing accounts: data lives in Turso, so
pointing the host at the same database keeps the same admin, staff and
stock on the live site.

## Backups

Turso replicates the database automatically. For extra safety, export a
copy from the Turso dashboard from time to time and keep it somewhere
safe, and test that you can read it.

## Security notes

- Never commit `.env`, `node_modules/` or real tokens to GitHub
- Registration closes permanently after the admin account is created;
  only the admin creates staff accounts
- Staff access is limited on the server, not just by hiding menu items:
  staff can record sales and expenses and view stock remaining, and
  cost prices are never sent to their browser
- Deactivate staff who leave instead of deleting them, so sales and
  expense history stays complete

---

Designed with ❤️ by Ekene Martins Okoro
