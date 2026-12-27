# POS Membership Production — schema, setup, integration contract

Status: **backend deployed live in Omi's Google account** (run84,
2026-12-26): Sheet "Super Shop POS — Membership" + bound Apps Script
"Super Shop POS Membership", Web app v1 (execute as owner, access Anyone,
auth in code), daily 03:00 backup trigger. Script Properties
ADMIN_KEY_HASH + ADMIN_SIGNING_SECRET are set (values never in this repo;
the admin key itself is kept only in Omi's private records). The /exec URL
is deliberately not published here — the admin page remembers it in Omi's
browser (URL only, never the key) and each real shop's POS Settings holds
its own copy. Test shops TEST-01 (active) and GRACE-01 (read-only grace)
exist for verification. Live-found run84: Sheets coerces yyyy-MM-dd into
Date cells, so Membership.gs normalises dates on read and writes date
columns as text. Files: `membership-admin.html` (separate, Omi only),
`membership.js` (pure rules), `apps-script/Membership.gs` (separate Sheet +
script), client login/settings/export wiring in `index.html` + `app.js`.
Demo stays separate (shop code `DEMO`, auto-sync toggle default OFF); a real
shop is switched on in Settings → Membership (Owner PIN) with its shop code
+ membership Apps Script URL. No secret value is in this repo: the admin key
hash + signing secret live only in Apps Script Properties, set by Omi.

## 1) Separate management page (Omi only)
- `admin.html` — standalone page, **not** inside the client POS, `noindex`.
- Sign-in: membership Apps Script URL + admin key → 30-minute signed token
  kept only in tab memory. The key is never stored, never in GitHub.
- List shops/subscriptions with live status; add/update shop (shop code,
  name, owner, phone, address, first Owner PIN); add subscription or extend
  (plan 1/3/6/12/24 months, start date, amount, method, txn id); record a
  payment only; activate/suspend per subscription; full export JSON + CSV.
- BN/EN toggle; phone-width layout (44px touch targets, compact table).

## 2) Backend (`membership-apps-script.gs`, separate Sheet + script)
Sheets: `Shops`, `Subscriptions`, `Payments`, `Staff`, `AdminAudit`.
Script Properties (set by Omi, never committed):
- `ADMIN_KEY_HASH` = SHA-256 hex of a long admin key
- `ADMIN_SIGNING_SECRET` = long random string
- `BACKUP_FOLDER_ID` = Drive folder for daily backups (optional)
Run `setupMembership()` once, `installDailyBackup()` once, deploy as Web app
(execute as owner; auth is enforced in code). Admin login: 5 wrong tries →
15-minute lock. Every admin mutation is audit-logged.
Actions: `verifyShop`, `verifyPin`, `addStaff` (client/owner),
`adminLogin`, `adminList`, `adminUpsertShop`, `adminAddSubscription`,
`adminExtend`, `adminRecordPayment`, `adminSetStatus`, `adminExport`.

## 3) Client login flow (to wire into the POS login modal)
1. Enter **shop code** → **Verify** (`verifyShop`).
2. Dropdown appears: **Owner / Manager / Salesman** (active staff of that
   shop only; salesman = existing cashier permission set).
3. Enter **PIN** → `verifyPin` (server-side salted iterated SHA-256; the
   hash never leaves the Sheet; 5 wrong PINs → 15-minute lock).
4. **First login:** the dropdown contains only Owner (created by Omi in the
   admin page with a one-time PIN). The Owner then adds Manager/Salesman
   from inside the POS (`addStaff`, owner PIN re-verified per call).
5. Subscription state returned at verify drives the banner + write gate.

## 4) Expiry + grace
Expiry day is still active. Days 1–7 after expiry: **read-only grace**
(can view/print/export; new sales/entries blocked, BN+EN banner). After
grace, or when suspended: login blocked with a renew/contact message.
Early renewal extends from the old expiry (paid days kept); late renewal
starts from today.

## 5) Sync policy
Demo build: separate, auto-sync toggle **default OFF**, manual switch-on.
Real (paid) shop: **always auto-sync**, no toggle shown. (`syncPolicy()`)

## 6) EXIT POINT — full export (no-loss database transfer)
`exportAll()` (client) + `adminExport` (membership) produce one versioned
JSON (`schemaVersion: 1`) plus one CSV per table:
`shops, subscriptions, payments, products, customers, sales, quotations,
purchases, returns, suppliers, expenses, stock, staff` — and every other
POS collection is preserved under `extra`, plus `settings`. Staff rows are
metadata only (id, shopCode, name, role, active, createdAt): **no PIN, hash
or salt anywhere** (recursive secret stripping, unit-tested). Nested values
(sale items, payments) stay as JSON in JSON export and JSON-in-cell in CSV,
so a future database import loses nothing. Regular backup: client prompts
when the last backup is ≥24h old (`backupDue()`); the membership Sheet is
copied to Drive daily at 03:00 by trigger (`dailyBackup()`).

### Table keys (join columns for a future database)
- shops: `shopCode` (PK)
- subscriptions: `id` (PK), `shopCode` (FK), planMonths, startsAt, expiresAt, amount, method, txnId, status
- payments: `id` (PK), `shopCode`, `subscriptionId` (FK), amount, method, txnId, paidAt
- staff: `id` (PK), `shopCode` (FK), name, role, active — PINs are re-issued on migration, never exported
- products: `id` (PK), barcode, prices, stock; stock table: productId + branchId + qty
- customers/sales/quotations/purchases/returns/suppliers/expenses: existing POS record ids preserved verbatim

## 7) Integration checklist (done in run82; kept as the contract)
- Copy `membership.js` logic into the POS pure-logic section + exports;
  keep hubs/cart/10-page structure and every existing feature (nothing removed).
- Login modal: shop-code step before the existing staff dropdown + PIN;
  demo build keeps demo PINs and skips server verify.
- Read-only gate: central write guard using `subscriptionStatus().canWrite`
  + BN+EN grace banner; export buttons in Settings (JSON + CSV bundle).
- Settings sync: demo toggle default OFF (already), real mode hides toggle.
- BN+EN strings for every new label; run full Node + Apps Script tests,
  jsdom E2E (login flow, grace gate, export), phone-width check, then
  publish and verify live desktop + mobile in both languages.
- Manuals: USER-MANUAL-BN (shop-code login, grace), BACKEND-MANUAL
  (membership script properties, backup trigger, export schema).

## Renewal centre (run101)
`membership-admin.html` (Omi only, separate from client POS) now summarises
total/urgent/expiring/grace/expired shops, filters to urgent renewals, offers
a per-shop WhatsApp renewal reminder (BD mobile normalised, message prefilled,
sending stays in Omi's hands), and lists recent payments with a copyable
BN/EN receipt. Pure logic: `renewalCentre` / `renewalWhatsAppText` /
`paymentReceiptText` in `membership.js`.

## Admin organisation (2026-12-27, runs 1–4)
Urgent-first shop list with search/status/plan filter; today's follow-up
queue (expired → grace → none → suspended → expiring ≤7d → soon 8–14d)
with one-tap Renew + WhatsApp; duplicate-payment warning (same Txn ID =
strong, same shop+amount+day = soft; server blocks a duplicate Txn unless
Omi confirms); filtered shops/payments CSV; last-6-months collection
chips; audit view; backup-due status; payment receipt copy + WhatsApp send.
Run 4 adds a 🩺 data-health check (orphan subscription/payment/staff,
shop with no Owner, duplicate shop code/phone/Txn, bad dates/plan,
missing Txn, unpaid active, suspended-latest) and pre-save entry guards:
a typo'd shop code cannot create an orphan subscription/payment, an
invalid Owner PIN fails loudly instead of silently creating no Owner,
and free/future-start/missing-Txn entries ask Omi to confirm first.
Pure logic: `adminShopView` / `adminFollowUpQueue` /
`adminMonthlyPayments` / `adminDataHealth` / `adminEntryCheck` in
`membership.js`. The matching server guards in `apps-script/Membership.gs`
(unknown-shop, bad PIN, negative amount, bad start date) take effect on
the next Membership.gs redeploy; the admin page guards work immediately.
Admin key/token are never stored; client POS is untouched by admin runs.

## Admin organisation run 5 (2026-12-27)
Per-shop 👁 Detail view (shop/owner/phone/address, status, money collected,
full subscription + payment history, staff name/role only — PINs never
shown, this shop's audit, one-tap Renew + WhatsApp) and a 📅 expiry
calendar bucketing every shop by ended/none, next 7 days, 8–30 days,
31–60 days, later — so renewals can be planned ahead. Pure logic:
`adminShopDetail` / `adminExpiryCalendar` in `membership.js` (admin page
loads `membership.js?v=7`; client POS unchanged).
