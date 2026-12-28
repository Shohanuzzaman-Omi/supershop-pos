# Super Shop POS (Bangladesh)

A single-page point-of-sale web app for a Bangladeshi super shop — Bangla/English,
baki (credit) ledger, bKash/Nagad/card/cash split payments, VAT-inclusive pricing,
batch/expiry (FEFO) stock, multi-branch event sync to a Google Sheet
(BranchLedger — see `ARCHITECTURE.md`), and 80mm + A4 Mushak 6.3-style printing.

> **System of record:** each branch browser's `localStorage` for live
> billing; the HQ Google Sheet is the **multi-branch event ledger** every
> branch syncs into (append-only `Events_<BRANCH>` partitions, derived
> stock/baki/HQ rollup) — see `ARCHITECTURE.md` + `SETUP-SHEET.md`.
>
> ⚠ **Compliance warning:** the A4 invoice is Mushak 6.3-*style* layout for demo
> purposes. Verify current NBR EFD (Electronic Fiscal Device) / VAT / Mushak
> requirements before any legal or commercial use. This is not a certified EFD system.

## Run it

No build step, no server required:

1. Open `index.html` in a browser (double-click), **or** serve the folder:
   `python3 -m http.server 8000` then visit `http://localhost:8000`.
2. Demo data (26 products, customers, suppliers) seeds automatically on first load.
3. **Staff login (RBAC)** — pick a staff member and enter their PIN.
   Demo PINs: **Owner `1234` · Manager `2222` · Cashier `1111`** (change them
   in Settings → Staff). Cashier sees only POS / Sales-Quotations /
   Customers-Baki; manager sees every screen except staff management; only
   the owner adds staff, resets PINs and deactivates accounts. Void,
   discount over 10%, baki over limit and returns need a manager/owner —
   a cashier is asked for a supervisor PIN. PINs are stored salted+hashed,
   5 wrong PINs lock the account for 5 minutes; a cashier signs in once for an absolute 12-hour session (no idle auto-lock inside it, manual lock still works, minimal localStorage record with no PIN/hash, re-validated on load), while manager/owner sign in every time and auto-lock after 15 minutes idle,
   and every audit entry and sale records who did it. (Client-side gate for
   this local-first demo; production must enforce roles server-side.)
4. Reset demo data anytime from Settings.

## Screens

- **Dashboard** — today's sales, stock value, low-stock & expiring (≤7d) lists,
  baki receivable, offline queue, 7-day sales bar chart.
- **POS** — **sales return / refund** against the original invoice (refund at the
  price actually paid after discount, quantity capped at sold minus already
  returned, per-line **restock yes/no** for damaged items, refund by cash /
  bKash / Nagad / baki-adjust, manager-PIN gated and audit-logged; returns
  listed in Reports); search by Bangla/English name; type/scan a barcode and press **Enter**
  for exact match; category rail; product tiles with photos (initial-tile fallback
  if an image fails); cart quantity controls; customer picker with live baki/limit
  chip and **quick-add customer** (+ নতুন কাস্টমার beside the picker, also on
  Customers screen: name/BD-mobile/address/baki-limit/opening-baki, phone
  canonicalised +880→01…, duplicate phone blocked with one-tap select-existing,
  opening baki manager-PIN gated, cart preserved, new customer auto-selected,
  `CUSTOMER_CREATED` sync event + audit); **named hold/park carts** (customer/discount/coupon kept, swap-recall, merge, stale flags); **quotation mode (stock does not change)**; discount %;
  VAT-inclusive totals; split-payment modal (cash / bKash / Nagad / card / baki)
  with transaction ID required for bKash/Nagad/card and duplicate-Txn-ID blocking,
  change calculation, manager-PIN gates, audit log.
- **Inventory** — dense table (cost/price/wholesale, VAT %, stock, nearest FEFO
  batch), add product, +1/−1 stock adjust (FEFO on removal, now also a
  `STOCK_ADJUSTED` sync event), low-stock & expiry filters, and
  **🧮 Stock Count & Write-off**: expired/damaged/lost write-offs with a
  required reason (note mandatory for lost), physical count reconciling
  system stock to the shelf (short = FEFO out, over = dated batch in,
  exact = verified record), every adjustment valued at cost, manager/
  owner gated, audit + `STOCK_ADJUSTED` event, month shrinkage summary
  in Inventory and Reports, and the loss shown as a non-cash line in the
  Accounts Day-Book.
- **Purchase** — **🔁 Reorder Plan** (velocity-based order suggestions
  grouped by preferred supplier, pack-size rounding, on-order deducted,
  one-tap PO, CSV; dead/overstock flagged, never suggested);
  supplier + product + qty/cost/expiry; updates stock, adds a batch,
  increases supplier due by the unpaid amount; supplier due table.
  **Purchase Orders** (multi-line `PO-<branch>-<seq>`, expected date/overdue
  flag; creating a PO moves neither stock nor due — partial/full receiving
  adds stock/batch, a linked purchase record and supplier due, over-receipt
  refused, cancel only before any receipt) and **supplier payments**
  (cash/bKash/Nagad/bank/card, txn ID required + duplicate-blocked for
  non-cash, overpay refused, due-after ledger; Reports PO/due panel).
  **🏷️ Supplier price list import (CSV)** — upload/paste a supplier's
  `barcode,name,cost,price,wholesale,packSize` sheet (template download,
  header aliases, quoted commas/BOM/CRLF tolerated), mandatory preview
  (barcode-first then exact-name matching, unmatched/duplicate/invalid
  flagged, old→new cost + % change, margin warning when new cost ≥
  selling price), then apply: updates cost/optional price/wholesale/
  packSize + preferred supplier only — never stock or supplier due —
  one PRC price-history record + `PRICE_CHANGED` event per change
  (reason `supplier_price_list`), manager PIN for large/margin-risk
  batches, stale previews cannot apply.
- **Sales / Quotations** — saved **Sales List + Quotation List**: search by
  invoice/quote number, customer name/phone, item or transaction ID; date-range,
  status (paid / partial-baki / full baki; open / converted / expired / cancelled)
  and payment-method filters; filtered totals (received vs baki due, open-quote
  value); view detail, reprint 58mm/80mm/A4, jump to Return; quotations get their own
  `QTN-<branch>-<seq>` number with 7-day validity, can be duplicated, cancelled
  (manager PIN) or **converted to a sale** (stock-shortage check, quoted prices
  honoured, price drift reported, quote marked converted with the sale invoice).
- **Customers / Baki** — add customer (same quick-add form), balance vs limit,
  address, recent ledger, receive baki payment; **⏰ baki aging**
  (FIFO buckets 0–7/8–30/31–60/61–90/90+/unknown, status filter,
  aging CSV, dashboard overdue card) with **WhatsApp/SMS reminder
  drafts** (polite Bangla, wa.me link / copy — the app never sends,
  logs opened/copied only, 3-day cooldown warning).
- **Reports** — **💧 Cash Flow statement** (direct method on the
  P&L period: sales receipts, baki collected, gift-card issues and
  supplier-return refunds against refunds, purchase/supplier
  payments, expenses incl. salary vouchers and staff advances;
  petty/owner, account interest and fees as other; baki given,
  supplier due, depreciation and drawer↔account principal excluded
  as non-cash/internal, asset purchases/disposals memo only;
  in/out bar, per-method chips, daily net bars with cumulative,
  CSV), **⚖️ Balance Sheet snapshot** (assets = liabilities +
  owner equity, live from existing collections: inventory at cost,
  baki receivable, bank/MFS + drawer cash, supplier credit, staff
  advances, fixed-asset book value vs supplier due, gift-card and
  loyalty liability, customer advances, overdraft; working capital
  + current ratio, asset-composition bar, memo lines for pending
  cheques / open POs / VAT estimate so nothing double-counts, CSV),
  **🧮 Profit & Loss + VAT summary** (VAT-exclusive
  revenue, COGS with restock/damaged-return handling, expenses by
  head, stock loss/gain, net profit + margins, break-even,
  previous-period deltas, VAT by rate, input-VAT credit from purchases, net VAT payable /
  carry-forward, CSV) and **📒 Accounts Day-Book (হিসাব খাতা)**: pick a date range and
  see every money movement in one ledger — sale payments by method, baki
  given vs collected, refunds, purchase paid-at-once vs supplier due added,
  supplier payments, petty cash — with money-in / money-out / net and a
  per-method (cash/bKash/Nagad/card/bank) reconciliation table; non-cash
  legs (baki given, loyalty redeemed, baki-adjust, supplier due) are shown
  separately and never counted as money, and the book exports to CSV.
  Baki collection now records its method (cash/bKash/Nagad/card) and a
  purchase records how the paid part was paid. Also: sales by payment
  method & category, profit estimate, low/expiry,
  baki ageing buckets (0–7d / 8–30d / 31d+), shift Z report (expected drawer cash
  incl. cash refunds, baki cash and petty in/out), audit log, CSV export.
- **Settings** — **staff login & roles (RBAC)** panel (owner-only add staff /
  reset PIN / activate-deactivate, last-owner and self-deactivate guards),
  **shop logo upload + remove** (PNG/JPG/WebP/GIF, auto-resized
  to max 512px, preview before saving; Save applies it to the sidebar header,
  mobile header and both 80mm/A4 memo-receipt prints, Remove + Save clears it
  everywhere back to name-only; audit-logged), branch ID/name + sync token +
  device ID, shop name/address/BIN, default VAT, Bangla/English language,
  **backup & restore** (versioned checksummed JSON export/import, branch
  token + plain PIN stripped, manager/owner gated, audit-logged — see
  `USER-MANUAL-BN.md` §৯ / `BACKEND-MANUAL.md` §3), shift open (float) /
  close (counted cash → variance), **petty-cash drawer
  movements** (in/out with required reason, audit-logged, manager PIN for
  cash-out over ৳1,000, live expected-drawer-cash breakdown), sync outbox
  + conflict dead-letter, Google Sheet sync URL, **HQ catalog pull**
  (version-guarded price/product merge, stock untouched) with inbound
  transfer alerts.

## Multi-branch sync & offline behaviour

- Every sale, return, purchase and cash movement becomes an append-only
  **event** in the branch outbox (online or offline); billing never waits
  for the network. Invoice numbers are branch-prefixed
  (`INV-MIRPUR-01-000123`) so branches/tills offline cannot collide.
- **Sync** (Settings) posts event batches to the branch's own Sheet
  partition. Events clear only when acked (`inserted`/`duplicate`);
  conflicts land in a visible dead-letter + the Sheet's `Conflicts` tab.
  Re-syncing never duplicates (UUID idempotency under `LockService`).
- Stock/baki/HQ totals are derived from event deltas — branches can never
  overwrite each other. Full design, conflict rules, transfer ledger and
  limits: `ARCHITECTURE.md`; setup: `SETUP-SHEET.md`.

## Printing

Camera barcode: POS top **📷 Camera scan** opens the phone/tablet camera (browser BarcodeDetector, Android Chrome; video never leaves the device), scans continuously into the cart with a duplicate cooldown and torch where supported; unsupported browsers/denied permission fall back to typing/USB scanner (F2).

After checkout: **Print 80mm Receipt** or **Print 58mm Receipt** (thermal, narrower paper/font/logo) or **Print A4 Mushak 6.3-style**
invoice. Both show identical totals, BIN, VAT split (net ex-VAT + VAT), amount in
words in **Bangla and English**, split payments with transaction IDs, and (A4)
buyer/seller signature lines. Allow popups for the print window.

## Language

বাংলা / English toggle (sidebar button or Settings), persisted in localStorage.
Key labels, navigation and POS terms are translated; product names carry both.

## Files

| File | Purpose |
|---|---|
| `index.html` | App shell, all screens, split-payment modal |
| `styles.css` | Flat design: dark-green sidebar `#0A4F2B`, primary `#0E6B3A`, amber `#E8A020`, bg `#F4F6F3`, Hind Siliguri + Inter, mobile bottom nav |
| `app.js` | Pure logic (exported for Node tests) + browser UI + seed data |
| `apps-script/Code.gs` | Multi-branch Sheet sync v2 (branch partitions, per-event acks, transfer ledger, HQ rollup, branch tokens) |
| `ARCHITECTURE.md` | BranchLedger design: event log, partitioning, conflict rules, limits |
| `SETUP-SHEET.md` | Step-by-step Sheet sync setup |
| `USER-MANUAL-BN.md` | Customer user manual (Bangla) — updated every run |
| `BACKEND-MANUAL.md` | Backend/developer manual: data layer, backup format, sync contract, server/membership path — updated every run |
| `tests/test.js` | Node tests for the pure logic |
| `tests/apps-script.test.js` | `Code.gs` run in Node against a mocked SpreadsheetApp |

## Tests

```bash
node tests/test.js && node tests/apps-script.test.js
```

Covers VAT-inclusive totals/discount, FEFO allocation & shortage, split-payment
balance/change, duplicate & required transaction IDs, baki limit, quotation
no-stock-change, offline-queue idempotency, Bangla/English amount-in-words,
sales-return refund/cap/restock-choice, petty-cash drawer maths, and
backup/restore (secret stripping, checksum tamper-block, round-trip),
multi-branch sync (branch invoices, checksum, ack/dead-letter, replay
idempotency, transfer legs, negative-stock flags) plus mocked-Apps-Script
ingest (two-branch partitions, duplicate re-sync, tokens, stale-price
conflict, rollup, legacy v1 payload).

## Changelog

### 2026-12-29 — v153 dark-theme contrast pass
- Completed the Dark Mode colour pass across the whole shop POS:
  reports, dashboard groups, payment methods, login rows, table
  zebra/hover/state rows, badges, sync pills, scrollbars and focus
  states now use layered dark surfaces with readable text (WCAG AA
  target) instead of leftover light-theme surfaces. Light theme is
  unchanged and print/memo output stays light.

### 2026-12-29 — v152 mega update: theme, English default, Salesman Settings
- **Light / Dark / System theme** across the shop POS, persisted per
  device/user; print/memo output stays light and print-safe.
- **Default language English** for new/no-preference users; Bangla/English
  conversion remains and an existing saved language is never reset.
- **Salesman/Cashier Settings** with personal preferences only: language,
  theme, font size, product grid/list, suggested-products open/closed,
  add-to-cart sound, voice bill total, default payment method, barcode
  search focus, and own-PIN change on local/demo accounts (real-shop PIN
  stays server-side; Owner reset required). Price rules, discount limit,
  VAT, stock edit/delete, shop info, staff, profit reports, backup, sync,
  subscription and backend machinery stay Manager/Owner-only.
- v151 mobile cart stability, simple AI Assistant, horizontal suggested
  chips and per-reply voice preserved.

### 2026-12-26 (81) — Product Excel/CSV import
- **📥 Inventory → Excel/CSV থেকে পণ্য তুলুন / Import products:** upload
  Excel (.xlsx/.xls) or CSV, or paste (copying from Excel works).
  Columns nameBn, nameEn, barcode, category, cost, price, wholesale,
  vatRate, unit, stock, lowAt, expiry, packSize — name + price
  required, Bangla digits and DD/MM/YYYY or Excel serial expiry
  accepted, template CSV + template Excel downloads.
- **Preview is mandatory:** every row shows new / update / exists /
  duplicate / invalid with reasons and margin warnings; nothing
  changes until Apply, and editing the text or mode invalidates the
  preview. Barcode match updates info/prices with stock untouched by
  default; optional modes add stock as a new FEFO batch or skip.
  Same-name without barcode is skipped, never guessed. New products
  get opening stock as one batch; audit + PRODUCT_UPSERT sync events.
- Hubs, login + logo, cart not sticky, 10/page, cashier 12h,
  auto-sync toggle visible and OFF by default unchanged; nothing removed.

### 2026-12-26 (80) — View Stock search
- **🔎 Inventory → স্টক দেখুন / View stock now has a big search box:**
  type a Bangla/English name, barcode (Bangla digits work too),
  category or product id — every word must match, exact barcode ranks
  first and is highlighted. Category dropdown, sort (best match /
  name / stock low↔high / expiry soonest / stock value), filter chips
  All / Low stock / Expiry ≤30 days / **Out of stock** (new), clear
  button, plain BN/EN summary line (showing X of Y, stock qty, value
  at cost and at selling price, low/out counts) and a clear
  no-result message. Read-only — no stock, money or sync change.
- Hubs, short login + shop logo, cart not sticky, 10 products/page,
  cashier 12h, manager/owner every login, auto-sync toggle visible
  and OFF by default in the demo unchanged; nothing removed.

### 2026-12-26 (79) — Auto-sync + offline retry (demo toggle, default OFF)
- **🔄 Auto-sync switch in Settings → Multi-branch sync outbox, OFF by
  default in the demo — switch it ON manually.** While OFF, only the
  Sync Now button sends (unchanged). When ON: sends by itself after
  every sale/event (1.5s debounce), the moment internet returns, and
  retries with backoff (5s/10s/20s/40s/60s) after a failure; events
  stay in the outbox until the Sheet acks them, no duplicates, billing
  never blocks. Clear BN/EN status (ON/OFF pill, waiting count,
  offline/retry countdown, last sync) in Settings and the net chip.
  The real/paid build will always auto-sync with no toggle.
- Hubs, short login + shop logo, cart not sticky, 10 products/page,
  cashier 12h, manager/owner every login unchanged; nothing removed.

### 2026-12-26 (75) — Reports hub for new users
- **📊 Reports reorganised like the Inventory hub:** five big task
  buttons (Money & accounts, Profit, Sales analysis, Expenses &
  payroll, Day-end & assets) with a plain purpose line each; only ONE
  group opens at a time, and inside it report buttons open ONE report
  panel at a time ("show all" reveals the whole group). Every report
  panel carries a plain BN/EN purpose line — what it shows, when to
  use it. Nothing removed; all forms/ids/CSV kept.
- **🏦 Bank/MFS accounts in 3 numbered steps:** 1 add account (name,
  type, today's balance; big primary button), 2 deposit/withdraw/
  transfer, 3 month-end statement reconcile.
- Inventory hub/barcode wizard/photo/search, cart not sticky,
  10 products/page, cashier 12h, manager/owner every login, blurred
  login and dashboard/logo unchanged.

### 2026-12-26 (54) — POS photo fix, dashboard organised, simple logo + share preview

- **🛒 POS photo fix:** cart items area taller (lines ≥206px desktop,
  ≥168px short windows), totals strip + grand total smaller, cart
  sticky/fixed column, products scroll independently, product cards
  fixed image box with clamped name/ellipsis meta and pills kept
  inside the image — no overlap, no hover lift. Mobile: checkout
  actions sticky above the bottom nav.
- **📊 Dashboard organised:** logo header with date + quick actions
  (sale/stock/baki/reports, role-gated like the sidebar); all 12
  existing cards kept, grouped Today & money / Stock alerts / Baki &
  customers / System & plan.
- **🎨 Simple logo:** new basket logo (`logo.svg`/`logo.png`) in
  sidebar, mobile header, POS topbar, dashboard and login (shop's own
  uploaded logo still overrides in headers/prints). Link-share
  preview: Open Graph + Twitter card meta with `og-image.png`
  (1200×630 logo card), SVG/PNG favicon + Apple touch icon.
  Excel export (`.xls`, beside CSV) carries the logo + shop name.
- **✨ Premium sidebar/login:** gradient sidebar, pill language
  toggle, centred logo login card. BN+EN for all new strings;
  nothing removed. `app.js?v=55`, `styles.css?v=38`.

### 2026-12-26 (53) — POS 50/50 fixed cart, collapsible sidebar, Reports deep panels

- **🛒 POS 50/50 fixed cart (Omi 13:05):** desktop cart LEFT half /
  products RIGHT half exactly (`1fr / 1fr`, no 1/3–2/3), both columns
  full page height. Cart is fixed — customer, charges, totals and
  Hold/Checkout always visible; only cart lines scroll inside the cart.
  Product panel scrolls independently (`overscroll-behavior:contain`),
  so scrolling products never moves the cart or page. Hold name/note/
  search/held list moved into a collapsible strip with a held-count
  chip (Hold + Checkout stay visible); short windows tighten, tiny
  heights fall back to cart scroll so checkout is never clipped.
  Mobile stacked: products first, cart below, lines scroll in place.
- **◀ Collapsible sidebar:** toggle in the brand row switches expanded
  ↔ icon-only (74px, nav labels become tooltips, language/lock/offline
  stay usable); preference persists in `localStorage`
  (`pos-sidebar-collapsed`), apart from shop data. BN+EN titles.
- **📊 Reports deep upgrade (panel system):** every report panel now
  shares one system per group colour — header band, purpose strip,
  dashed controls toolbar vs results, KPI cards (tabular, clamped),
  sticky table headers, zebra/hover rows, right-aligned money,
  44–48px buttons, dividers, focus rings. Panel-by-panel purpose
  text continues in later runs; no report removed.
- **🌐 Language:** new strings pure BN/EN (`data-bn`/`data-en`,
  TR_PAIRS row for the sidebar aria-label); static scan guard green.
- Tests: 224 Node (3 new) + 6 Apps Script + jsdom E2E 30 checks
  (sidebar toggle/persist/tooltips, hold details + recall, EN labels,
  reports panels, all 8 screens, no JS errors). `app.js?v=54`,
  `styles.css?v=37` (53e: totals own fixed
  section, never clipped inside charges) (53d: bounded grid row,
  hold/returns 2-col grid, compact lines for 2–3 visible) (53c: cart-lines hard
  minimum 140px section / 96px lines, charges shrinkable, hold+returns
  share one row, POS page never scrolls — live 743px re-check pending) (53b short-window tightening:
  live check at 1536×743 found checkout below the fold and cart lines
  squeezed to zero; fixed sections now compact under 900px height so
  lines keep ≥64px and Hold/Checkout stay visible).

### 2026-12-26 (52) — All-over POS / quotation redesign (workspace till)

- **🧾 Full workspace POS (Omi priority 4, DHM-inspired, own
  styling):** the POS screen is now one workspace — dark-green
  topbar with shop till title, a big **🧾 Sale / 📋 Quotation
  segmented switch** (quotation turns the whole workspace amber),
  and status pills (date, online/offline, held carts + value, cart
  lines + total, 📷 Barcode). Cart LEFT widened to 450px, products
  RIGHT; mobile stacks with a full-width mode switch, scrolling
  pills and sticky checkout above the bottom nav.
- **🛍️ Product cards:** price badge on the photo, stock pill
  (green in stock / amber ⚠️ low / red out), category label,
  barcode + VAT meta, hover lift. Out-of-stock cards are greyed
  with a "স্টক শেষ / Out of stock" ribbon and cannot be tapped in
  sale mode (still addable in quotation mode). Product count and a
  proper no-results state added.
- **🛒 Cart:** colour-banded sections kept, now with icon circles
  and left accents; each cart line is a card with its line total
  as the hero number, bigger qty steppers and a round void button;
  actionable empty-cart state; discount/coupon/quotation controls
  grouped as charges with a dashed coupon ticket; totals strip +
  dark grand-total band (26px); checkout is a big gradient button
  carrying the live total ("🧾 চেকআউট · ৳…"), Hold a distinct
  amber button; Returns folds away until tapped. No feature or
  id removed.
- **⌨️ Real shortcuts:** F2 barcode search focus, F9 hold, F8
  checkout / save quotation (POS screen only, disabled while a
  modal is open) — hinted on the buttons because they now exist.
  Sale/quotation mode has one entry point (`setPosMode`) so the
  segmented switch, checkbox, chip, tiles and checkout label can
  never disagree; quotation still hides payment fields and shows
  7-day validity/terms in the modal.
- **💳 Payment modal:** dark header with hero total, colour-coded
  method cards (cash green, bKash pink, Nagad orange, card blue,
  baki amber, loyalty purple, gift rose), tendered/change balance
  band, big gradient confirm.
- **🌐 Language:** all new strings bilingual at source
  (`LB(bn,en)` / `data-bn`/`data-en` / TR_PAIRS rows for the new
  payment labels). Rendered scan: EN-mode Bangla leftovers 0
  again (deep Reports panels included — remaining Bangla glyphs
  are the ৳ sign and user data such as product/expense names);
  BN-mode English-only 55, the increase being tile barcode/VAT
  code lines.
- **🌐 Language, data-dependent panels (52b, live-found):** the
  fresh-seed scan missed panels that only render with real data
  (cheque register, payroll/advances, money accounts, P&L rows,
  VAT summary, Mushak registers, heatmap cards, branch comparison,
  cashier table, ABC, customer insights, gift cards, reorder).
  Those BN/mixed literals now render via `LB(bn,en)` /
  `pickName()` at source; the baki reminder preview is customer
  message content and is walker-exempt (stays pure Bangla, no
  longer mangled). Rich-data jsdom scan (seeded sale/cheque/
  payroll/account/purchase/expense): EN-mode Bangla leftovers
  44 → 0; fresh scan leftovers are only the two Bangla customer
  reminder messages.
- Tests: 221 Node + 6 Apps Script, jsdom E2E 44 checks + rich
  scan; app.js?v=53, styles.css?v=32.

### 2026-12-26 (51) — English-mode leftovers finished, dynamic POS/quotation sections

- **🌐 Language complete:** the last 15 EN-mode Bangla leftovers
  (inventory bulk/queue/price-history, purchase empty states +
  input-VAT hint, settings sync paragraphs, transfer status,
  stock-adjust summary, reorder summary, reason dropdowns) now
  render via `LB(bn,en)` / `data-bn`/`data-en` at source instead
  of mixed strings. Rendered scan (jsdom, active screen,
  product/customer names exempt): EN-mode Bangla leftovers
  15 → 0 unique, BN-mode English-only unchanged at 37 (codes /
  proper nouns / coupon names).
- **🧾 Dynamic POS (DHM-inspired, own styling):** cart panel
  split into clear colour-banded sections with icon + bilingual
  headers — 👤 Customer, 🧺 Items, 🧾 Charges & payment,
  ⚡ Actions, ↩️ Returns — with dividers; product panel gets its
  own header card (search + category rail, real "Enter = barcode"
  hint). Highlighted totals strip (Qty / Gross / Discount / Net,
  tabular numbers, net cell dark) above the breakdown, grand
  total largest (24px). Checkout is a big primary button, Hold a
  distinct amber-outline button, hover/active/focus-visible
  states throughout; only real Enter shortcuts are hinted (no
  invented F-keys). Cart LEFT 380px / products RIGHT on desktop,
  grid-first + sticky actions on mobile; quotation mode chip,
  terms and hidden payment grid unchanged. No feature or id
  removed.
- Tests: 218 Node + 6 Apps Script; app.js?v=51, styles.css?v=31.

### 2026-12-26 (50) — Reports tab organised into five groups, language leftovers cut, quotation mode clarity

- **📊 Reports tab organised (priority fix):** the long panel
  stack is now five colour-coded groups with icon, bilingual
  title and plain purpose line — 💰 Money & accounts (bank/MFS,
  cheque, day-book, cash flow), 📈 Profit & financial
  statements (P&L, Mushak registers, balance sheet, ratios,
  product profitability, loyalty), 📊 Sales analysis (heatmap,
  branch, ABC/dead-stock, cashier, by-payment/category, returns,
  coupons), 🧾 Expenses & payroll, 🌙 Day-end, stock & assets.
  Sticky jump chips (44px, active state, mobile horizontal
  scroll), collapsible groups (content stays in DOM), date/CSV
  controls in a toolbar inside their group. No report, button
  or id removed (`#report-body` replaced by four group slots).
- **🌐 Language leftovers:** phrase fallback is word-boundary
  guarded (no more অUsed / বিCost partial-translation
  corruption) with an explicit fragment dictionary; Reports
  panels, day-end checklist, cheque/payroll/accounts/assets,
  plan matrix, baki buckets and the welcome toast converted to
  bilingual rendering. Rendered scan (jsdom, active screen,
  product/customer names exempt): EN-mode Bangla leftovers
  132 → 15 unique (none in Reports), BN-mode English-only
  52 → 37 (mostly codes/proper nouns).
- **📋 Quotation clarity (DHM pattern):** POS mode chip
  (sale/quotation), checkout button relabels to Save quotation,
  pay modal shows validity/terms (7 days, no payment, no stock
  change) and hides payment fields in quotation mode.
- Tests: 216 Node + 6 Apps Script; app.js?v=50, styles.css?v=30.

### 2026-12-26 (49) — Full language toggle, POS layout swap, expense page organised

- **🌐 Language toggle (priority fix):** Bangla mode = whole site
  Bangla, English mode = whole site English. `TR_PAIRS` dictionary
  (1,146 rows) covers every static HTML string plus rendered dynamic panels (menus, labels,
  buttons, placeholders, help text) with pure Bangla + pure
  English; a DOM walker + MutationObserver translates rendered
  text/attributes live, `data-bn`/`data-en` and `LB(bn,en)` cover
  new/dynamic UI. Dashboard, POS/cart and expense panels converted
  to `LB()` composed strings. Automated scan test: static coverage
  + no Bangla in English values + no stray English in Bangla
  values. Rendered-scan (jsdom, all 8 screens): English-mode non-product
  Bangla leftovers 438 → 103 unique, Bangla-mode English-only
  87 → 27 (mostly proper nouns/codes); remaining composed
  strings continue panel by panel in following runs.
- **🛒 POS layout swap (priority fix):** desktop cart LEFT (380px,
  sticky), product grid RIGHT; mobile grid first, cart below,
  checkout row sticky above bottom nav. No ids/structure change.
- **🧾 Expense page organised (priority fix):** colour+icon
  sections — green add expense, blue month summary cards, purple
  budget by head, amber recurring bills due, grey recent list;
  recurring-add and budget-set forms collapsible with plain
  purpose text in both languages. No feature removed.
- Tests: 212 Node + 6 Apps Script; app.js?v=49, styles.css?v=29.

### 2026-12-26 (48) — Product & category profitability (mega upgrade)

- **🏷️ পণ্য ও ক্যাটাগরি লাভ / Product & Category Profitability
  (Reports)**: which products and categories actually earn, on
  the same P&L period. Pure `productProfitability` allocates
  each sale line exactly as `profitLossCore` does (discount %,
  then coupon factor, VAT extracted per line rate), subtracts
  return refunds ex-VAT and reverses COGS only on restocked
  returns (original line cost) — so row/category totals agree
  with the P&L gross profit, net revenue and net COGS.
- Per product and per category: sold/return/net qty, net
  revenue ex-VAT, net COGS, gross profit, margin %, revenue
  and profit share, status (✅ healthy ≥18% / মোটামুটি /
  ⚠️ thin <10% / 🔴 loss). Cards for gross profit + margin,
  top product, top category, loss/thin counts; category table
  plus top-15 products by profit; warnings name loss products,
  thin margins and unknown-cost lines (flagged, never treated
  as free stock). CSV export (`productProfitabilityCsv`,
  🏷️ button) carries every product. Read-only, no new
  collection or sync event; frontend/DataLayer unchanged — a
  server computes the same from order lines.
- Design increment: margin value + signed mini-bar (never
  colour alone), tabular money, status pills shared with the
  ratios panel; category column folds away on phone.

### 2026-12-26 (47) — Financial health ratios (mega upgrade)

- **🩺 আর্থিক স্বাস্থ্য / Financial Ratios (Reports)**: the three
  statements read together — pure `buildFinancialRatios` derives
  every ratio from `buildProfitLoss` + `buildBalanceSheet` +
  `buildCashFlow`, so the panels can never disagree. Profitability
  (gross/net margin, expense ratio, period return on assets),
  liquidity (current, quick = current assets minus inventory,
  cash ratio), leverage (debt ratio), working-capital cycle in
  days (inventory days on net COGS, baki receivable days on net
  sales, supplier payable days on purchases, cash conversion
  cycle = inv + rec − pay), and cash quality (operating cash
  margin, cash conversion of profit).
- Each ratio carries a plain super-shop rule-of-thumb benchmark
  and ✅/⚠️/🔴 status with a Bangla next step; a 0–100 health
  score (good 2 / watch 1 / risk 0 over scored ratios) with
  grade. Days ratios need a dated period — without one they stay
  null with a warning, never guessed; short periods, negative
  equity and profit-with-negative-operating-cash all warn.
  CSV export (`financialRatiosCsv`, 🩺 button). Read-only, no new
  collection or sync event; frontend/DataLayer unchanged — a
  server computes the same ratios from the same aggregates.
- Design increment: score bar, status pills (icon + text, never
  colour alone), tabular values, grouped ratio tables; advice
  column folds away on phone, reduced-motion respected.

### 2026-12-26 (46) — Cash Flow statement (mega upgrade)

- **💧 নগদ প্রবাহ / Cash Flow (Reports)**: the third statement
  beside P&L and Balance Sheet — direct method on the same
  P&L period, from recorded cash legs only (day-book entries,
  staff advances, account interest/fees). Operating: sales
  receipts, baki collected, gift-card issues (liability, not
  revenue), supplier-return refunds, less customer refunds,
  paid-at-purchase, supplier payments, expenses including
  salary vouchers, staff advances paid. Other: petty/owner
  in-out, account interest, account fees.
- **No double-counting**: baki given, supplier due added,
  gift/loyalty redemption, depreciation and stock loss are
  non-cash and excluded; drawer↔account deposit/withdraw
  principal is internal — the matching petty leg is consumed
  so gross in/out and net both stay honest, only the fee
  counts. Fixed-asset purchases/disposal proceeds have no
  payment leg in the register, so they are memo lines with a
  warning (record the cash in petty/account to include it).
  Per-method net, daily net + cumulative, best/worst day,
  positive/negative day counts, CSV. Pure `buildCashFlow` /
  `cashFlowCsv`; read-only, no new collection or sync event.
  Frontend/DataLayer unchanged — server aggregates the same
  ledger legs.
- UI/UX increment: in/out proportion bar with labelled legend
  (never colour alone), diverging daily net bars with date +
  cumulative in the title, per-method chips, tabular
  right-aligned money, Bangla empty state with next action.
- Manuals: USER-MANUAL-BN.md §৪৫, BACKEND-MANUAL.md cash-flow
  contract. `app.js?v=48`, `styles.css?v=28`.
  Tests: 206 Node + 6 Apps Script + jsdom E2E + mobile/desktop audit.

### 2026-12-26 (45) — Balance Sheet snapshot (mega upgrade)

- **⚖️ ব্যালান্স শিট / Balance Sheet (Reports)**: সম্পদ = দায় +
  মালিকানা, live from the collections already kept — inventory
  at **cost** (retail + potential margin as memo), baki
  receivable, bank/bKash/Nagad/card balances, today's expected
  drawer cash, supplier credit, unrecovered staff advances,
  fixed-asset book value; against supplier due, gift-card
  liability, loyalty liability, customer advances (negative
  baki) and account overdraft (negative balances reclassify,
  never netted away). Equity is the honest residual (capital +
  retained profit), with a ✅ balanced check.
- **No double-counting**: pending cheques in/out, open-PO
  commitment and the all-time VAT-payable estimate are **memo
  lines only** — the baki/supplier due behind a cheque is
  already counted, and NBR VAT payments are not a recorded flow
  yet. Working capital, current ratio (with plain-Bangla health
  label), debt/equity ratios, warnings (no money account,
  unallocated account type, negative stock/drawer/equity), CSV.
  Pure `buildBalanceSheet` / `balanceSheetCsv`; read-only, no
  new collection or sync event. Frontend/DataLayer unchanged —
  server computes the same snapshot from its tables.
- UI/UX increment: asset-composition stacked bar with labelled
  legend (never colour alone), two quiet side-by-side tables
  (stacked on phone), tabular right-aligned money with share %,
  tinted warning rows.
- Manuals: USER-MANUAL-BN.md §৪৪, BACKEND-MANUAL.md balance-sheet
  contract. `app.js?v=47`, `styles.css?v=27`.
  Tests: 204 Node + 6 Apps Script + jsdom E2E + mobile/desktop audit.

### 2026-12-26 (44) — Sales heatmap & peak hours (mega upgrade)

- **🔥 বিক্রির ভিড় / Sales Heatmap (Reports)**: weekday
  (Sat-first BD week) × hour-of-day net sales grid, default
  last 28 days so every weekday gets equal occurrences.
  UTC `at` timestamps convert to shop-local time (browser
  offset; pure default Dhaka +360); records without a usable
  timestamp sit in an honest unknown-time bucket, never
  guessed into an hour. Quotations excluded, returns subtract
  in the processed hour.
- **Peak insight**: peak cell (🔥 + gold ring), best weekday
  by per-day average (occurrence-fair), best hour, top-3
  slots' share of net, plain-Bangla staffing suggestion,
  CSV export. Pure `salesHeatmap` / `salesHeatmapCsv`;
  read-only, no new collection or sync event. Frontend
  structure/DataLayer unchanged — server aggregates the same
  sales/returns with per-branch timezone.
- UI/UX increment: intensity + printed value in every cell
  (never colour alone), sticky day column for phone
  scrolling, tabular numbers, quiet legend, Bangla empty
  state with next action, 48px mobile cells.
- Manuals: USER-MANUAL-BN.md §৪৩, BACKEND-MANUAL.md heatmap
  contract. `app.js?v=46`, `styles.css?v=26`.
  Tests: 201 Node + 6 Apps Script + jsdom E2E + mobile/desktop audit.

### 2026-12-26 (43) — Fixed assets & depreciation (mega upgrade)

- **🗄️ সম্পদ ও অবচয় (Reports)**: capital items (fridge, shelf,
  POS terminal, generator) as a proper asset register —
  cost, salvage, useful life in months, location, serial
  (duplicate serial refused), straight-line monthly
  depreciation, derived book value floored at salvage,
  life-progress bar, category/book-value/monthly chips.
- **Monthly depreciation posting**: one non-cash expense
  voucher per asset-month (head/method `depreciation`,
  idempotent `DEP-<asset>-<month>` key) — P&L carries the
  cost, drawer/day-book money never moves (tested invariant).
  Manager-PIN + closed-date guarded, audit-logged.
- **Disposal**: proceeds vs book value = gain/loss in the
  register; cash received is recorded in its own flow, never
  double-counted. Asset CSV for the accountant.
- Pure `makeFixedAsset` / `assetBookValue` /
  `depreciationPlan` / `disposeAsset` / `summarizeAssets` /
  CSV; `state.fixedAssets` seed (3 demo) / migration / backup.
  Frontend/DataLayer unchanged — server maps 1:1 to
  `fixed_assets` + `depreciation_postings`.
- UI/UX increment: book value as hero tabular number, quiet
  life bar, disposed rows recede, Bangla empty state with
  next action, 44px mobile actions.
- Manuals: USER-MANUAL-BN.md §৪২, BACKEND-MANUAL.md asset
  contract. `app.js?v=45`, `styles.css?v=25`.
  Tests: 197 Node + 6 Apps Script + mobile/desktop audit.

### 2026-12-26 (42) — Bank & MFS accounts + reconciliation (mega upgrade)

- **🏦 ব্যাংক ও মোবাইল ব্যাংকিং (Reports)**: named bank / bKash /
  Nagad / card-settlement accounts with opening balance/date
  (account number shown masked, last 4). Book balance =
  opening + manual transactions + derived day-book method
  flows (sales, refunds, baki collected, purchases, supplier
  payments, expenses, gift cards) and non-cash staff advances
  — only from the opening date and only when it is the single
  active account of its type; with two bKash accounts the app
  refuses to guess and warns instead of misallocating.
- **Cash deposit / withdrawal / transfer / interest** with
  fees: deposit writes the drawer cash-out leg, withdrawal
  the cash-in leg (void reverses it), so drawer, day-book
  and account balance agree; transfers are neither income
  nor expense. Insufficient balance, same-account transfer,
  duplicate slip/Txn ref and fee ≥ deposit are refused;
  > ৳5,000 and void are manager-PIN gated, audit-logged.
- **Statement reconciliation**: enter the bank/MFS statement
  balance, get matched / ±diff status stored on the account
  (never auto-adjusts the book). Account + Txn CSV export.
- Pure `makeMoneyAccount` / `makeAccountTxn` /
  `accountBalances` / `reconcileAccount` / CSVs;
  `state.moneyAccounts` + `state.accountTxns`
  seed/migration/backup. Frontend/DataLayer unchanged —
  server maps 1:1 to `money_accounts` + `account_txns`.
- UI/UX increment: balance as hero tabular number, labelled
  type pills (bank/bKash/Nagad/card), negative-balance and
  unallocated warnings, Bangla empty state with next action,
  44px mobile actions.
- Manuals: USER-MANUAL-BN.md §৪১, BACKEND-MANUAL.md
  accounts contract. `app.js?v=44`, `styles.css?v=24`.
  Tests: 194 Node + 6 Apps Script + mobile/desktop CSS audit.

### 2026-12-26 (41) — Payroll & staff advance (mega upgrade)

- **👥 বেতন ও অগ্রিম (Reports)**: staff advances (cash
  advance auto-leaves the drawer via petty-cash movement,
  PIN over ৳5,000) and monthly salary runs — basic +
  overtime (hours × rate) + bonus − absence (basic/30 ×
  days) − advance recovery (FIFO, capped at open advance)
  − other = net pay. Duplicate employee+month refused,
  manager PIN to pay/void, A5 payslip print with signature
  lines, Payroll/Advance CSV, month summary chips.
- **Accounting:** paying writes salary expense vouchers —
  net in the pay method (real money out) plus a non-cash
  `advance`-method voucher for recovered advance — so P&L
  salary = gross − absence − other while drawer/day-book
  money-out only sees cash actually paid. Void reverses
  vouchers + recovery. No double-count with recurring
  salary (UI warns).
- Pure `makeAdvance` / `makePayroll` / recovery FIFO+LIFO /
  `voidPayroll` / `summarizePayroll` / CSVs;
  `state.payrolls` + `state.staffAdvances` seed/migration/
  backup. Frontend/DataLayer unchanged — server maps 1:1
  to `payrolls` + `staff_advances` tables.
- UI/UX increment: net pay as hero number, quiet deduction
  breakdown, voided rows recede with strikethrough,
  tabular nowrap amounts, 44px mobile actions, Bangla
  empty state, staff-name datalist.
- Manuals: USER-MANUAL-BN.md §৪০, BACKEND-MANUAL.md
  payroll contract. `app.js?v=43`, `styles.css?v=23`.
  Tests: 191 Node + 6 Apps Script + live DOM check
  + mobile/desktop CSS audit.

### 2026-12-26 (40) — Cheque register / PDC tracking (mega upgrade)

- **🏦 চেক রেজিস্টার (Reports)**: post-dated cheques
  received from customers against baki and issued to
  suppliers — party, bank, cheque number (duplicate
  bank+number+direction refused), amount, issue/cheque
  dates, `CHQ-<branch>-<seq>` IDs. Summary chips
  (pending receivable/payable, due ≤7 days, overdue,
  bounced), due-state row tints, clear/bounce/cancel
  with manager PIN (bounce/cancel reason mandatory,
  settled cheques immutable), audit log, Cheque CSV.
  **Register-only by design:** clearing never moves
  baki/supplier due/drawer — the matching payment is
  recorded in its own flow, so no double-counting.
- Pure `makeCheque` / `chequeDueState` /
  `transitionCheque` / `summarizeCheques` / `chequeCsv`;
  `state.cheques` + `chequeSeq` seed/migration/backup.
  Frontend/DataLayer unchanged — server maps 1:1 to a
  `cheques` table.
- UI/UX increment: state chips + row tints (amber due
  soon, red overdue/bounced), tabular right-aligned
  amounts, Bangla empty state, 44px mobile actions.
- Manuals: USER-MANUAL-BN.md §৩৯, BACKEND-MANUAL.md
  cheque contract. `app.js?v=42`, `styles.css?v=22`.
  Tests: 189 Node + 6 Apps Script + headless DOM E2E
  + mobile/desktop CSS audit.

### 2026-12-26 (39) — Mushak 6.1/6.2-style VAT registers (mega upgrade)

- **📚 মূসক রেজিস্টার (Reports, under P&L, same date range)**:
  Mushak **6.1-style purchase register** (date, supplier,
  product, supplier invoice/challan ref, qty, VAT rate,
  base ex-VAT, input VAT, total; supplier returns as red
  negative debit-note lines) and **6.2-style sales register**
  (invoice-by-invoice customer, base, output VAT, total;
  sales returns as red negative credit-note lines,
  quotations excluded). Summary chips: input credit, output
  VAT, payable/carry-forward, untracked-purchase warning.
  **Invariant (tested): register net payable = P&L VAT
  payable** for the same period — the accountant can trace
  every taka of the VAT summary to a register line.
  Untracked legacy purchases show VAT blank, never an
  invented credit. One CSV (`mushak-registers-*.csv`, audit
  `mushak_csv`) carries both registers + totals. Labelled an
  accountant's working register, **not** the official NBR
  Mushak register/9.1 return.
- Pure `vatRegisters` / `vatRegisterCsv`; no new stored
  fields/events/migration — derived from existing records,
  frontend/DataLayer unchanged; a server derives the same
  registers from the same tables.
- UI/UX increment: muted serial column, red-tinted negative
  rows, tabular right-aligned money, state chips, 50-row
  cap + CSV, Bangla empty states.
- Manuals: USER-MANUAL-BN.md §৩৮, BACKEND-MANUAL.md register
  contract. `app.js?v=41`, `styles.css?v=21`. Tests:
  187 Node + 6 Apps Script + live-browser E2E (login →
  Reports → register panel/chips/CSV button, mobile+desktop
  CSS audit).

### 2026-12-26 (38) — Cash denomination count at day-end (mega upgrade)

- **💵 নোট অনুযায়ী গণনা (Reports → Day-End Closing)**:
  collapsible note-by-note drawer count for Bangladeshi
  denominations ৳1000/500/200/100/50/20/10/5/2/1 — each
  cell shows its subtotal live, the grand total + piece
  count auto-fills **Counted cash**, and the breakdown is
  stored on the CLS record (`denominations[]`,
  `denominationPieces`), shown in past-closings history,
  written to the audit log and the day-closing CSV. A
  typed total that disagrees with the note count is
  refused with both figures shown — a single invented
  number can no longer pass as a counted drawer.
  Optional: closing with a plain counted total still works
  exactly as before (legacy records unchanged).
- Pure `denominationCount` / `denominationText` /
  `BD_DENOMINATIONS`; `makeDayEndClosing` derives counted
  cash from notes when blank and validates mismatch,
  negative/fractional/unknown denominations. Frontend
  structure/DataLayer unchanged — a server re-sums the
  stored rows (`day_closings.denominations` JSONB).
- UI/UX increment: denomination card grid (5-col desktop,
  2-col mobile), 48px right-aligned tabular inputs with
  `inputmode=numeric`, per-note subtotals, large total
  bar, clear button, collapsible so the panel stays
  uncluttered.
- Manuals: USER-MANUAL-BN.md §৩৭, BACKEND-MANUAL.md
  denomination contract. `app.js?v=40`, `styles.css?v=20`.
  Tests: 185 Node + 6 Apps Script + headless DOM E2E
  (13 checks: login → Reports → note count auto-fills
  counted ৳1,260 → subtotal/variance → clear, screens)
  + mobile/desktop CSS audit.

### 2026-12-26 (37) — Input VAT on purchases + net VAT payable (mega upgrade)

- **🧾 Input VAT (Purchase)**: unit cost is entered
  **VAT-inclusive** (what the supplier is actually paid);
  the form now takes **VAT rate %** (defaults from the
  product, editable) + **supplier invoice/challan number**,
  with a live hint splitting total = base ex-VAT + input
  VAT. Purchase records stamp `vatRate/vatAmount/vatBase/
  supplierInvoice` (+ `supplierId/productId`), the
  `PURCHASE_RECEIVED` event carries them, PO receiving stamps
  input VAT from the product rate, and the Purchases table
  shows it. Paid/due/credit money flow is unchanged.
- **↩️ Purchase return** stamps the reversed input VAT
  (product rate default, 0–100 validated) — summary + debit
  note CSV carry it.
- **VAT summary completed (Reports P&L)**: output VAT −
  sales-return VAT − **input VAT credit** + purchase-return
  VAT reversed = **net VAT payable**, or **carry-forward
  credit** when input exceeds output. Coverage is honest:
  "x/y purchases tracked" + a warning under 100%, legacy
  purchases without VAT info never invent a credit. CSV
  carries the same rows. Still an accountant estimate, not
  a Mushak return.
- Pure `inputVatCalc` / `purchaseInputVat`; frontend/
  DataLayer otherwise unchanged — a server stores the same
  fields on `purchases` and sums them per period.
- UI/UX increment: 44px input/button touch targets,
  form helper-text panel, table row hover, right-aligned
  purchase money columns, Bangla empty state.
- Manuals: USER-MANUAL-BN.md §৩৬, BACKEND-MANUAL.md input
  VAT contract. `app.js?v=39`, `styles.css?v=19`. Tests:
  183 Node + 6 Apps Script + headless DOM E2E (16 checks:
  login → purchase with VAT hint/invoice → table → reports
  VAT carry-forward, all 8 screens) + mobile/desktop CSS
  audit (helper panel full-width, form 1-col ≤900px).

### 2026-12-26 (36) — Profit & Loss + VAT summary (mega upgrade)

- **🧮 Profit & Loss (Reports panel, first, date range default
  month-to-date)**: the owner's statement — gross sales −
  discount − coupon − returns − **VAT** (VAT is not income;
  the older per-sale "profit est." is VAT-inclusive and reads
  higher) = net revenue ex-VAT; − COGS (cost frozen on sale
  lines; restocked returns reverse COGS at original invoice
  cost, damaged non-restock returns keep the cost) = gross
  profit + margin %; − operating expenses by head − stock
  write-off + count-over = **net profit** + net margin %.
  KPI cards (net sales / gross / net / avg daily + break-even
  daily ex-VAT), previous same-length period ▲/▼ deltas,
  statement table, CSV export. Purchases / supplier payments
  / petty cash / baki collection are memo only — never
  double-counted as profit or expense. Quotations excluded;
  cost-less legacy lines flagged.
- **🧾 VAT summary**: output VAT by rate (base ex-VAT + VAT,
  allocated after discount/coupon), return VAT, net VAT
  payable estimate. Input VAT on purchases is not tracked
  yet — labelled an accountant estimate, not a Mushak return.
- Pure `buildProfitLoss` / `profitLossCsv` — the same
  statement a future server runs over the ledger tables;
  frontend/DataLayer otherwise unchanged. Read-only: no new
  collection or sync event.
- UI/UX increment: tabular numbers globally, visible
  `:focus-visible` ring, sticky table headers, right-aligned
  amount columns, statement subtotal/total hierarchy,
  press-scale micro-interaction, `prefers-reduced-motion`.
- Manuals: USER-MANUAL-BN.md §৩৫, BACKEND-MANUAL.md P&L +
  VAT contract. `app.js?v=38`, `styles.css?v=18`. Tests:
  180 Node + 6 Apps Script + headless DOM E2E (login → P&L
  panel first, gross-profit maths, defaults, empty state,
  all 8 screens) + mobile/desktop CSS audit (P&L cards
  2-col ≤900px, statement table in scroll wrap, form-grid
  1-col).

### 2026-12-26 (35) — Branch comparison report (mega upgrade)

- **🏪 Branch Comparison (Reports panel, date range default last
  30 days)**: per-branch invoices, gross/refunds/net after
  returns + share %, avg basket, active days, avg daily net,
  previous same-length period net + ▲/▼ change %, discount +
  coupon rate, profit est./margin, VAT, cash vs digital
  (bKash/Nagad/card), baki given + share, returns/refund rate,
  expenses + expense ratio, purchase value/paid/supplier-due
  added, transfer in/out at cost, day-closings + variance total,
  first/last sale; sorted by net, CSV export. Read-only — no new
  collection or sync event. Branch attribution: record
  `branchId`, else branch-coded number (INV-/EXP-/CLS-…), else
  current branch for legacy records, else an honest `UNKNOWN`
  bucket; quotations excluded. Returns and purchases now stamp
  `branchId` going forward.
- Pure `branchOfRecord` / `branchComparison` /
  `branchComparisonCsv` — the same aggregate a future server
  runs as `GROUP BY branch_id`; frontend/DataLayer otherwise
  unchanged.
- Manuals: USER-MANUAL-BN.md §৩৪, BACKEND-MANUAL.md branch
  comparison contract. `app.js?v=37`. Tests: 178 Node +
  6 Apps Script.

### 2026-12-26 (34) — Membership / plan scaffold (mega upgrade)

- **💎 Membership plan (Settings panel + dashboard card)**:
  proposed tiers Basic ৳500 / Pro ৳1,200 / Enterprise ৳2,500
  per month (yearly = 10 months, 2 free; prices not finalised
  by owner), live usage vs limits (products, named customers,
  active staff, branches, invoices this month) with warn/over
  states, smallest-fitting-plan recommendation, 16-feature
  tier matrix, renew-date warnings (≤7 days / expired), PIN-gated
  plan change + audit + CSV. Enforcement defaults OFF (preview
  only — no existing feature blocked); existing shops migrate
  to enterprise/trial, plan carried+validated in backup.
- Pure `normalizePlan` / `planCheck` / `planUsage` /
  `planLimitStatus` / `recommendedPlan` / `planSummary` /
  `validatePlanChange` / `planCsv` — the exact contract a future
  server/database + bKash/Nagad billing enforces; frontend and
  DataLayer boundary otherwise unchanged.
- Manuals: USER-MANUAL-BN.md §৩৩, BACKEND-MANUAL.md membership
  contract. `app.js?v=36`. Tests: 174 Node + 6 Apps Script.

### 2026-12-26 (33) — Backdating / period lock after day close (mega upgrade)

- **🔒 Period lock**: once a day is closed (CLS record), any
  money/stock entry dated on or before the latest closed date is
  blocked by default — sale, sales return, expense (user-entered
  date, the main backdating vector), expense void, purchase,
  supplier payment, purchase return, baki payment, petty cash,
  gift-card issue and stock adjustment. Quotations stay exempt
  (no money/stock moves).
- **Override with a paper trail**: a manager/owner may override
  only with a written reason (≥4 chars) + supervisor PIN; the
  override is stored (`state.lockOverrides`, `LKO-<branch>-…`),
  audit-logged and queued as a `LOCK_OVERRIDE` sync event. The
  date then sits on the **🔴 Re-close বাকি** list in Reports →
  Day-End until a newer closing supersedes it, with override
  history table + CSV export. Pure `latestClosedDate` /
  `closedDateLock` / `makeLockOverride` / `pendingReclose` /
  `lockOverridesCsv` so a future server enforces the same rule
  on its ledger; frontend otherwise unchanged.
- Manuals: USER-MANUAL-BN.md §৩২, BACKEND-MANUAL.md period-lock
  contract. `app.js?v=35`. Tests: 169 Node + 6 Apps Script
  + 20 jsdom E2E checks (cancel blocks backdated expense,
  reason+owner override saves + queues event + pending re-close,
  open-date expense needs no override, all 8 screens).

### 2026-12-26 (32) — Top customers & purchase history (mega upgrade)

- **Customers → 🏆 Top Customers & Purchase History**: date range
  (default last 90 days), sort (net spend / invoice count / avg
  basket / most recent), segment filter and name/phone search.
  Per named customer: invoices + active days, net spend after
  returns with share % and avg basket, first/last purchase and
  days since last, baki given + share + current due, loyalty
  points, top-5 products by revenue. Walk-in and unknown-customer
  sales stay in their own honest bucket — never credited to a
  named customer; quotations excluded.
- **Segments with plain thresholds**: 🏆 Champion (10+ invoices,
  ৳50,000+ net, bought within 30 days), ⭐ Loyal (5+, within 60
  days), 🆕 New (first bought within 30 days, ≤2 invoices),
  ⚠️ At-risk (3+ invoices but 60+ days away), 💤 Dormant (90+
  days away), No purchase. Protect champions, win back at-risk.
- **🕘 History** per customer: every invoice + return in the
  window (newest first, items, payment split, returns negative),
  with gross/refunds/net/avg-basket summary. CSV export of the
  filtered ranking. Read-only — no new collection or sync event;
  pure `customerInsights` / `customerHistory` /
  `customerInsightsCsv` so a future server aggregates identically.
- Manuals: USER-MANUAL-BN.md §৩১, BACKEND-MANUAL.md customer
  insights contract. `app.js?v=34`. Tests: 164 Node + 6 Apps Script
  + 19 jsdom E2E checks.

### 2026-12-26 (31) — Supplier price-list CSV import (mega upgrade)

- **Purchase → 🏷️ Supplier price list import**: supplier select,
  CSV file upload or paste, template CSV download, mandatory
  preview, then apply. Columns
  `barcode,name,cost,price,wholesale,packSize` (header required,
  case-insensitive with common aliases — unit cost/MRP/trade
  price/pack size — extra columns ignored, quoted commas, BOM,
  CRLF and blank lines tolerated). Cost required > 0;
  price/wholesale/packSize optional > 0 when given.
- **Preview with teeth**: barcode matches first, then exact
  trimmed case-insensitive name; unmatched, duplicate (later row
  skipped), ambiguous-name and invalid rows flagged with reasons;
  old→new cost with % change; 🔴 margin warning when the new cost
  reaches the selling price. Editing the CSV or supplier after
  previewing invalidates the preview — a stale preview can never
  apply, and Apply stays disabled until a valid preview exists.
- **Apply is surgical**: only matched valid non-duplicate rows;
  updates cost + optional price/wholesale/packSize and sets the
  preferred supplier (`supplierId`); stock, batches, supplier due
  and credit never move. Each price/cost/wholesale change writes a
  `PRC-<branch>-<seq>` record (reason `supplier_price_list`,
  shared `SPL-…` import id) + `PRICE_CHANGED` sync event + audit;
  large jumps (≥20% cost / ≥10% price) or margin-risk rows need a
  manager PIN. Pure `parseSupplierPriceList` /
  `planSupplierPriceImport` / `applySupplierPriceImport` so a
  future server runs the same import.
- Manuals: USER-MANUAL-BN.md §৩০, BACKEND-MANUAL.md supplier
  price-list contract. `app.js?v=33`. Tests: 158 Node + 6 Apps
  Script + 27 jsdom E2E checks.

### 2026-12-26 (30) — Day-end closing checklist + counted-cash sign-off (mega upgrade)

- **Reports → 🌙 Day-End Closing**: count the drawer, see expected
  cash (float + cash sales − refunds + baki cash ± petty − cash
  expenses + gift cash) and the variance live, then close the day
  into a signed `CLS-<branch>-000001` snapshot (sales/refunds/
  baki/expenses/net, checklist state, who closed it). Closing
  also closes an open shift; CSV export of all closings.
- **Checklist with teeth**: 🔴 blockers (expired batches, held
  carts > 1 day, sync dead-letters) refuse closing unless
  overridden with a note + manager PIN (override stays on the
  record); 🟠 warnings (open shift, expiring ≤ 7d, unsynced
  outbox, stale backup, low stock, old/over-limit baki, due
  recurring bills, open POs) must be acknowledged. Variance
  over ৳500 or re-closing a date needs note + PIN; a re-close
  supersedes, never edits, the earlier record.
- Manuals: USER-MANUAL-BN.md §২৯, BACKEND-MANUAL.md day-end
  closing contract. `app.js?v=32`. Tests: 152 Node + 6 Apps
  Script.


### 2026-12-26 (29) — Cashier / staff performance report (mega upgrade)

- **Reports → 👥 Staff Performance** (date range, default last 30
  days): per-staff invoices, gross + share %, avg basket, active
  days, lines/bill, discount (incl. coupon) rate, baki given +
  share, cash vs digital collected, returns/refunds, net after
  returns, profit estimate + margin, quotation conversion — plus
  the leakage counters owners watch: cart void lines, price
  overrides and supervisor-PIN failures, with a CSV export.
- **⚠️ Signals, not proof**: high-discount (>8%), high-baki (>35%),
  high-returns (>5%), many-voids, price-overrides and pin-fails
  flags only fire on a 5+ invoice sample, so one odd bill cannot
  brand a cashier. Attribution is honest — returns now stamp
  `processedBy`/`processedById` and sales stamp `soldById`; legacy
  returns without a processor are attributed to the original seller
  and counted as inferred (`returnsAttributedToSeller`);
  unattributed audit rows create no phantom staff.
- Manuals: USER-MANUAL-BN.md §২৮, BACKEND-MANUAL.md cashier
  performance contract. `app.js?v=31`. Tests: 146 Node + 6 Apps
  Script.


### 2026-12-26 (28) — Price control + backup health (mega upgrade)

- **Inventory → 💲 Price Control**: every price/cost/wholesale change is
  a reason-coded `PRC-<branch>-000001` record (old → new, % change,
  margin before/after, stock value impact, who/when) with history table
  and CSV — no more silent price edits. Below-cost pricing or a ≥10%
  jump (≥20% cost jump) requires supervisor PIN; no-change and
  wholesale-above-retail are refused; clearance below old wholesale
  caps wholesale and records it.
- **Bulk % update** by category (or all products) with ৳1/৳5/৳10
  rounding and a live preview (products affected, below-cost count,
  stock value impact) — nothing moves until Apply, which always needs
  PIN + reason and writes one PRC record per product under a shared
  bulk id. Event `PRICE_CHANGED` per product; backup carries
  `priceChanges`/`priceSeq`; existing shops migrate to empty history.
- **💾 Backup health**: dashboard card + Settings status warn when no
  backup was ever taken, is >24h old (due) or >72h old (overdue), so
  day-end export becomes a habit before a browser/computer failure.
  `app.js?v=30`.
- Manuals: USER-MANUAL-BN.md §২৭, BACKEND-MANUAL.md price-control +
  backup-health contract. Tests: 142 Node + 6 Apps Script.

### 2026-12-26 (27) — Supplier purchase return / debit note (mega upgrade)

- **Purchase screen → ↩️ Supplier return / Debit note**: send damaged /
  expired / wrong / short-delivered / poor-quality goods back to a
  supplier with a branch-prefixed `PRT-<branch>-000001` debit note;
  stock leaves FEFO (empty batches removed), reason mandatory,
  manager PIN over ৳5,000, CSV export, recent-notes list with totals.
- **Two settlements**: *due_adjust* cuts supplier due first and banks
  any excess as supplier **credit** (`creditBalance`, shown in the
  supplier-due table) — the next direct purchase or PO receive spends
  that credit before due grows (`applySupplierCredit`, `creditUsed`
  stamped on the purchase record); or an immediate cash / bKash /
  Nagad / bank **refund** (Txn ID required for bKash/Nagad/bank) that
  leaves due untouched and, in cash, counts in expected drawer cash.
- **Accounting**: day-book `purchase_return_due` non-cash leg,
  `purchase_return_refund` money-in by method, `supplier_credit_used`
  non-cash leg, totals `purchaseReturns` / `purchaseReturnCredit` /
  `purchaseReturnRefund` / `supplierCreditUsed` (+ CSV totals row);
  supplier statement shows the debit note, credit note and refund and
  still reconciles to live due. Event `PURCHASE_RETURNED`; backup
  carries `purchaseReturns` / `prtSeq` / `creditBalance`; existing
  shops migrate to no notes and zero credit. `app.js?v=29`.
- Manuals: USER-MANUAL-BN.md §২৬, BACKEND-MANUAL.md purchase-return
  contract. Tests: 137 Node + 6 Apps Script.

### 2026-12-26 (26) — Gift cards / store credit (mega upgrade)

- **Issue** gift cards (Customers 🎁 panel): ৳50–1,00,000, cash/bKash/
  Nagad/card with Txn-ID discipline, buyer/recipient/phone, 6/12/24-month
  expiry, branch-prefixed check code `GC-MAIN-000002-XXXX`, 80mm card
  print, CSV export, PIN-gated void with reason.
- **Redeem** at checkout as a split-payment leg: live balance hint,
  partial redemption keeps the remainder, over-balance / over-bill /
  expired / void refused, no cash back (exact-balance payment enforced).
- **Store credit**: sales return can refund as a 12-month gift card
  instead of cash, linked to the original invoice.
- **Accounting**: issuing is a liability, never revenue — day-book
  `gift_issued` money-in by method, `gift_redeemed` non-cash leg,
  store credit booked once, voids non-cash; cash-issued cards count in
  expected drawer cash / Z report; dashboard gift-liability card with
  30-day expiry warning. Events `GIFT_CARD_ISSUED/REDEEMED/VOIDED`;
  backup carries `giftCards`/`giftSeq`; existing shops migrate to no
  cards (fresh demo seeds one ৳650-balance card to test with).
- Manuals: USER-MANUAL-BN.md §২৫, BACKEND-MANUAL.md gift-card contract.
  Tests: 127 Node + 6 Apps Script + headless DOM E2E (27 checks).

### 2026-12-26 (25) — ABC / Dead-stock analysis (mega upgrade)
- **Reports → 📊 ABC / Dead-stock**: Pareto class by **net revenue**
  share over 30/60/90/180 days (A = first ~80%, B = next ~15%,
  C = rest incl. zero-sale), net of % discount, coupon allocated
  pro-rata and returns refunded; quotations never count.
  **🧊 Dead** = stock on hand but no sale for 60+ days (or never
  sold) with **capital locked** (stock × cost) and its share of
  total stock value; **🐢 Slow** = 90+ days of cover. Per product:
  sold qty, net revenue + share/cumulative, est. profit + margin,
  stock, locked taka, last-sale age, sell-through and a plain
  action (protect / watch / clearance / stop-reorder / restock-now).
  Class/status filter + ABC CSV; dashboard dead-stock card.
- Pure `abcAnalysis` / `abcCsv`; read-only analytics, no new
  collection or sync event, DataLayer boundary kept. Manuals:
  USER-MANUAL-BN.md §২৪, BACKEND-MANUAL.md ABC contract.
  `app.js?v=27`, `styles.css?v=16`.

### 2026-12-26 (24) — Baki Aging + WhatsApp/SMS Reminder drafts (mega upgrade)
- **Customers → ⏰ বাকি বয়স ও Reminder**: FIFO aging — payments
  clear the oldest baki tranche first, so buckets
  (0–7 / 8–30 / 31–60 / 61–90 / 90+ / unknown-date) show the true
  age and always reconcile to the live balance. Status
  recent/due/overdue/critical (>60d or over limit), filter
  (incl. no-phone), oldest-first, aging CSV, per-row oldest-baki
  badge, last payment, limit utilisation; dashboard overdue
  (30d+) card.
- **Reminder drafts, never auto-sent**: 💬 WhatsApp opens
  `wa.me/8801…` with a polite Bangla message prefilled (shop,
  balance, oldest-baki age, "ভুল মনে হলে জানাবেন"), 📋 SMS copy
  copies a shorter text, message preview before either. Guards:
  no balance / no valid BD mobile → no button, reason shown.
  Open/copy is logged on the customer + audit as
  `whatsapp_opened`/`sms_copied` (never "sent") with a 3-day
  cooldown warning.
- Pure `bakiAging` / `bakiAgingSummary` / `bakiReminder` /
  `bakiAgingCsv`; no new collection or sync event, `reminders[]`
  rides in backup; frontend otherwise as-is, DataLayer boundary
  kept. Manuals: USER-MANUAL-BN.md §২৩, BACKEND-MANUAL.md baki
  aging contract. `app.js?v=26`, `styles.css?v=15`.

### 2026-12-26 (23) — Named Hold / Park carts (mega upgrade)
- **POS → ⏸ Hold with a name**: park a cart under a customer /
  counter / phone-order name (+ note); customer, discount, coupon
  and quotation mode are kept, not just lines. Duplicate active
  hold names are blocked. Held-cart cards show total, age, who
  parked it; search by name/phone/`HOLD-<branch>-<seq>` id.
- **Recall never destroys work**: recalling while another cart is
  on screen auto-parks that cart as "(swap)"; **Merge** folds a
  held cart into the current one (same product+price+unit merges,
  price overrides stay separate); delete is PIN-gated. Stale
  (>4h, amber) and expired (>24h, red) holds are flagged, with a
  dashboard Held carts card. Stock/price drift since parking is
  warned on recall, held prices kept.
- Holds are device-local (no stock/money move, no sync event —
  the eventual sale syncs once), audit-logged, in backup/restore,
  legacy holds migrated. Pure `makeHold` / `holdAge` /
  `holdSummary` / `searchHolds` / `mergeCartLines` /
  `holdRecallCheck` / `migrateHold`; frontend otherwise as-is,
  DataLayer boundary kept (server-ready hold shape for shared
  multi-counter holds later). Manuals: USER-MANUAL-BN.md §২২,
  BACKEND-MANUAL.md hold contract. `app.js?v=25`, `styles.css?v=14`.

### 2026-12-26 (22) — Reorder Plan / বিক্রির গতি দেখে অর্ডার (mega upgrade)
- **Purchase → 🔁 Reorder Plan**: suggested order quantities from
  real sales velocity (net of returns, quotations excluded) instead
  of guesswork — per product: on hand, on order (open PO remaining,
  cancelled ignored), sold/day, days of cover, reorder point
  (`max(lowAt, velocity × leadDays)`), target
  (`max(parLevel, velocity × coverDays)`), suggestion rounded up to
  the supplier **pack size**, estimated cost, and status
  out/critical/low/ok/overstock/dead (dead stock is never
  suggested). Window (7/14/30/60d) and cover (7/14/30d) selectors,
  editable suggested qty, CSV export.
- **One-tap PO per supplier**: lines group by the product's
  preferred supplier; creating the PO uses the existing PO flow
  (expected date from lead days, `PO_CREATED` event, audit) — stock
  and supplier due still move only on receive, and on-order qty is
  deducted so the same goods are never suggested twice.
- Product master gains `supplierId` / `parLevel` / `leadDays` /
  `packSize` (add-product form, seed values by category, migration
  defaults for saved products, HQ catalog pull carries them).
  Pure `salesVelocity` / `onOrderQty` / `reorderPlan` /
  `reorderGroups` / `reorderCsv`; frontend otherwise as-is,
  DataLayer boundary kept. Manuals: USER-MANUAL-BN.md §২১,
  BACKEND-MANUAL.md reorder contract. `app.js?v=24` (incl. Inventory reorder-settings editor for existing products).

### 2026-12-26 (21) — Customer & Supplier Statements / হিসাব বিবরণী (mega upgrade)
- **Customers screen → 🧾 Statement** per customer and **Purchase →
  Supplier due → 🧾 Statement** per supplier, with optional date
  range (empty = all history): A4 print with shop header/logo,
  opening balance, every baki taken / payment / return (invoice,
  method, txn ID), running balance per line, period purchase
  summary for customers, paid-at-once purchases shown for suppliers,
  closing balance in figures + Bangla words, and signature lines for
  both sides. **CSV** button beside each exports the same statement.
- Reconciliation guarantee: opening is derived from the live
  balance/due minus net movement in range, so pre-system opening
  baki shows in the opening line and the paper always matches the
  screen. Read-only — no money moves, no sync event, audit entry
  only. Pure `buildCustomerStatement` / `buildSupplierStatement` /
  `statementCsv` so a future server returns the same shape.
- Fix: demo recurring-expense templates now seed when
  `state.recurringExpenses` is absent (pre-expense saved state), like
  coupons; an owner-emptied list stays empty. Frontend otherwise
  as-is; DataLayer boundary kept. Manuals: USER-MANUAL-BN.md §২০,
  BACKEND-MANUAL.md statement contract. `app.js?v=22`.

### 2026-12-26 (20) — Expense Heads / খরচের খাত (mega upgrade)
- Reports → 🧾 **খরচের খাত / Expenses**: rent, salary, utilities,
  internet/mobile, transport, repair, marketing, licence/tax and
  other running costs as proper vouchers (`EXP-<branch>-<seq>`) with
  payee, method (cash/bKash/Nagad/bank/card), txn ID required and
  duplicate-blocked for non-cash, note mandatory for Other, manager
  PIN above ৳5,000, and **void-not-delete** with reason + PIN so the
  audit trail survives mistakes.
- **Monthly budget per head** with used-% and over-budget warning;
  **recurring monthly templates** (demo: rent day 1, salary day 5,
  electricity day 10) showing paid ✅ / overdue 🔴 / due today /
  upcoming, one-tap prefill to pay. Panel header shows this month's
  total expense and gross profit minus expenses.
- Money reconciles: cash expenses reduce expected drawer cash + Z
  report, every expense lands in the day-book (`totals.expenses`,
  CSV included), voided excluded everywhere. Petty cash stays for
  small till movements — the UI warns never to record the same taka
  in both. Sync events `EXPENSE_RECORDED` / `EXPENSE_VOIDED` /
  `RECURRING_EXPENSE_CREATED`; backup carries expenses, templates,
  sequence and budgets. Frontend otherwise as-is; DataLayer boundary
  kept. Manuals: USER-MANUAL-BN.md §১৯, BACKEND-MANUAL.md expense
  contract. `app.js?v=21`.


### 2026-12-26 (19) — Units & Weighing / ওজন ও একক (mega upgrade)
- Every product now has a **unit**: টি/pcs, কেজি/kg, লিটার/litre,
  ডজন/dozen, প্যাকেট/packet, বক্স/box, মিটার/metre. Price, cost and
  stock are per unit, so loose rice/sugar/oil sell by weight: cart
  quick-weight chips (২৫০ গ্রাম / ৫০০ গ্রাম / ১ কেজি / ২ কেজি, ml and
  half-dozen variants), fractional quantities to gram/ml precision
  (3 decimals), and **amount-based selling** — type ৳100 in the line
  total and the weight (1.087 kg at ৳92/kg) is worked out. Packed
  goods refuse fractions (no 1.5 packets); checkout re-validates
  every line's quantity against its unit and stock.
- Unit shown everywhere it matters: POS tiles (৳92/কেজি, stock
  250.5 কেজি), cart, receipt/Mushak rows (`0.5 কেজি (500 গ্রাম)`),
  inventory, purchase/PO/transfer/stock-count quantities (all accept
  fractions now), returns. Sale items carry `unit`, so sync/HQ replay
  needs no schema change; catalog pull carries `unit` too. Demo seed
  adds loose Miniket rice + sugar (kg) and loose soybean oil (litre);
  older saved products migrate to pcs automatically.
- Manuals: USER-MANUAL-BN.md §১৮, BACKEND-MANUAL.md units contract.
  `app.js?v=20`, `styles.css?v=12`.

### 2026-12-26 (18) — Stock Count & Write-off / স্টক গণনা ও বাদ (mega upgrade)
- Inventory → 🧮 **Stock Count & Write-off**: expired/damaged/lost
  write-offs (reason-coded, note mandatory for lost/stolen, over-stock
  refused) and physical stock counts (counted qty vs system stock —
  short comes out FEFO, over goes into a dated batch, exact match is a
  `verified` record). Every adjustment gets an `ADJ-<branch>-<seq>` id,
  is valued at cost (shrinkage in taka, not just pieces), is manager/
  owner gated and audit-logged, and emits the existing `STOCK_ADJUSTED`
  sync event so HQ stock derived from the event log matches the branch.
  Month shrinkage summary in Inventory + Reports; the day-book shows
  stock loss/gain as non-cash lines (never money in/out) and in its CSV.
  Also fixed: the +1/−1 manual stock buttons changed stock silently —
  they now emit `STOCK_ADJUSTED` too. Pure `makeStockAdjustment()` /
  `summarizeStockAdjustments()`; backup carries `stockAdjustments`.
  Frontend otherwise unchanged; DataLayer boundary kept.
  Tests: 86 Node + 6 mocked-Apps-Script + headless DOM E2E + mobile/
  desktop CSS audit.

### 2026-12-26 (17) — Accounts Day-Book / হিসাব খাতা (mega upgrade)
- Reports → 📒 Day-Book with date-range picker (defaults today): one
  ledger over sale payments by method, baki given vs collected, refunds
  (incl. baki-adjust), purchase paid-at-once vs supplier due added,
  supplier payments and petty cash; money-in / money-out / net totals,
  per-method reconciliation table (cash drawer and bKash/Nagad balances
  check against their rows), entry list (last 100 on screen) and CSV
  export with totals. Non-cash legs (baki given, loyalty redeemed,
  baki-adjust refunds, supplier due added) are labelled and never
  counted as money in/out; quotations excluded. Pure `buildDayBook()` /
  `dayBookCsv()` — a future server computes the same book from its event
  log. Baki collection now asks the method (cash/bKash/Nagad/card,
  stored in the customer ledger + `BAKI_PAYMENT` sync event — previously
  no event and the drawer assumed cash, so a bKash baki collection
  inflated expected drawer cash; fixed) and a purchase records
  `paidMethod` for the paid part (legacy rows show as `paid`, never
  faked as cash). Frontend otherwise unchanged; DataLayer boundary kept.
  Tests: 80 Node + 6 mocked-Apps-Script + headless DOM E2E + mobile/
  desktop CSS audit.

### 2026-12-26 (74) — Inventory product search everywhere + product photo

- Every Inventory selector (count, price, reorder, transfer, photo, label) now has a type-to-search box (name/barcode, live filter) beside its dropdown.
- Product photo upload + preview + change/remove on Add Product and in a new Edit Photo panel (or 📷 on a stock row); shows on POS card, stock list and printed memo. BN+EN, mobile+desktop, nothing removed. app.js?v=76, styles.css?v=61.

### 2026-12-26 (73) — Easy Inventory hub + 5-step label wizard
- Inventory opens with 7 big task buttons (stock/FEFO table, barcode
  labels, add product, stock count/write-off, price control, reorder
  settings, branch transfer); only one panel opens at a time, nothing
  removed. Barcode Label Print is now a 5-step wizard: 1 search/tap a
  product (or full list; create-barcode button only when missing or
  duplicated), 2 quantity stepper + 5/10/20/50/100 quick chips,
  3 label-size cards (50×25 / 38×25 / 60×40 roll, A4) + shop-name/price
  toggles, 4 live preview with a plain "will print" summary, 5 one big
  Print button (queue add/clear kept for multi-product runs). Pure
  Bangla/English, big touch targets, mobile + desktop. Pure
  `labelSearch`/`clampLabelQty`; print/queue/barcode logic unchanged.

### 2026-12-26 (16) — Barcode label print (mega upgrade)
- Inventory → 🏷 Barcode Label Print: own offline Code 128 encoder
  (subset B/C switching, checksum — no external library), label sizes
  50×25 / 38×25 / 60×40 mm roll + A4 sheet (3×7), shop-name/price
  toggles, live preview, multi-product queue (qty 1–500 per product,
  max 1000 per print), per-row 🏷 Label button pre-fills qty from
  stock. Products without a barcode get a unique internal EAN-13
  (valid check digit) via **Barcode তৈরি করুন** or automatically on
  add-product; duplicate barcodes are now refused (scan would raise
  the wrong product). `PRODUCT_BARCODE_GENERATED` / `LABELS_PRINTED`
  sync events + audit; printing moves no stock or money. 76 Node
  tests + 6 Apps Script tests; jsdom E2E 28 checks (queue merge,
  over-qty block, roll/A4 print HTML, internal barcode, duplicate
  block, all screens). User manual (Bangla) §১৫ + backend manual
  updated. Frontend otherwise as-is; data still flows through
  DataLayer.

### 2026-12-26 (15) — Purchase Orders + supplier payments (mega upgrade)
- Multi-line purchase orders (`PO-<branch>-<seq>`) with expected-date/
  overdue flag: creating a PO moves neither stock nor supplier due;
  partial or full receiving adds stock + batch + linked purchase record
  and increases supplier due by the received value only; over-receipt
  refused, cancel only before any receipt, status open/partial/received.
- Supplier payments (cash/bKash/Nagad/bank/card): txn ID required and
  duplicate-blocked for non-cash, paying more than the due refused,
  due-after ledger + Reports PO/supplier-due panel.
  `PO_CREATED`/`PO_RECEIVED`/`PO_CANCELLED`/`SUPPLIER_PAYMENT` sync
  events + audit. Fix: demo coupons now seed into pre-coupon saved
  state (field absent), while an owner-emptied list stays empty.
  71 Node tests + 6 Apps Script tests; jsdom E2E PO receive/payment
  flow. User manual (Bangla) §১৪ + backend manual updated. Frontend
  otherwise as-is; data still flows through DataLayer.

### 2026-12-26 (14) — Coupon / promotion engine (mega upgrade)
- Percent or flat-৳ coupon codes with minimum bill, max-discount cap,
  validity window, total + per-customer usage limits and active toggle.
  Create/manage in Settings → 🎟 Coupons (demo `WELCOME10`, `FLAT50`);
  apply/remove in POS cart — discount shows as its own totals line,
  receipt (80mm/A4) prints the code, Reports shows usage + amount given.
  Usage is consumed only by a completed sale (never a quotation),
  invalid/expired/over-limit coupons block checkout with the reason,
  `COUPON_CREATED`/`COUPON_REDEEMED` sync events + audit. Also fixed
  `DataLayer.clear()` infinite recursion. 66 Node tests + 6 Apps Script
  tests; jsdom E2E 25 checks. User manual (Bangla) §১৩ + backend manual
  updated. Frontend otherwise as-is; data still flows through DataLayer.

### 2026-12-26 (13) — Loyalty points (mega upgrade)
- Named customers earn points per sale (default 1 pt / ৳100, redeemed
  amount excluded) and redeem at checkout as a capped split-payment
  method (1 pt = ৳1, min 50 pts, max 20% of bill, walk-in excluded).
  Points chip in POS, points in Customers, liability panel in Reports,
  rates configurable in Settings, `LOYALTY_MOVEMENT` sync event + audit,
  per-customer loyalty ledger. 61 Node tests + 6 Apps Script tests;
  jsdom E2E checkout redeem/earn/over-redeem-block. User manual (Bangla)
  §১২ + backend manual updated.

### 2026-12-26 (12) — HQ Catalog Pull + inbound transfer alerts
- Settings: **HQ থেকে Catalog Pull করুন** fetches the HQ Sheet catalog
  (`?action=pull&branchId=`) and merges it version-guarded — newer HQ
  prices/names apply, stale rows never overwrite, new products arrive
  with stock 0, and **local stock/batches are never touched by pull**.
  Barcode fallback matching; bad rows rejected and counted; audit
  `catalog_pulled` + last-pull time shown.
- Inbound transfers waiting for this branch list in Settings with a
  one-tap prefill of the Inventory receive form (still guard-checked).
- Also publishes the previous run's Branch Transfer UI (was local-only).
  57 Node tests + 6 Apps Script tests; headless jsdom E2E 19 checks.
  User manual (Bangla) §১১ + backend manual updated.

### 2026-12-26 (11) — Branch Transfer UI
- Inventory screen: send stock to another branch (FEFO deduction, own-branch
  and over-stock refused, `TRF-<branch>-<seq>` ID, `TRANSFER_OUT` sync event)
  and receive from another branch by transfer ID (stock + batch added,
  duplicate receive refused, `TRANSFER_IN` event) so HQ replay pairs legs
  and flags orphans. Transfer list with in-transit count; transfers included
  in backup/restore. User manual (Bangla) + backend manual updated.

- **2026-12-26 (10)** — **Backup & Restore + data-layer boundary + manuals**:
  Settings gains Backup export (versioned, checksummed JSON of the whole
  shop; branch sync token and plain PIN stripped, staff PINs only as salted
  hashes) and Restore (validates app/schema/rows/checksum before touching
  data, confirms counts, manager/owner gated, audit-logged, reloads to
  login). All storage access now goes through a `DataLayer` adapter
  (load/save/clear/export/import) so a future server/database/membership
  backend swaps in without changing any screen. New `USER-MANUAL-BN.md`
  (Bangla customer manual) and `BACKEND-MANUAL.md` (data model, backup
  format, sync contract, server migration path), both maintained every run.
  50 Node tests + 6 Apps Script tests.

- **2026-12-26 (9)** — Bug fix: the Staff / কর্মী — login & roles (RBAC)
  panel was rendered inside the Purchase screen instead of Settings, so
  owners could not find staff management where the docs said it was. Moved
  to Settings (below shop details/logo, above Shift); Purchase screen is
  back to purchases + supplier due only. Verified live after publishing
  the RBAC build: staff login modal on load, owner PIN login, logo
  upload/Remove in Settings, staff panel in Settings. 46 Node tests +
  6 Apps Script tests.

- **2026-12-26 (8)** — **Security: staff login + RBAC** (enterprise order
  step 2): owner/manager/cashier PIN login on load (demo 1234/2222/1111,
  existing manager PIN becomes the owner PIN on upgrade), role-gated
  screens and nav (cashier = POS, sales/quotations, customers/baki only),
  supervisor-PIN override for cashiers (void/discount/baki/return),
  salted+hashed PIN storage, 5-strike 5-minute lockout, 15-minute idle
  auto-lock, lock button (sidebar + mobile header), owner-only staff
  management in Settings (add/reset PIN/deactivate with last-owner guard),
  sales stamped `soldBy`, audit log shows who did what. 46 Node tests +
  6 Apps Script tests; headless jsdom E2E 30 checks.

- **2026-12-26 (7)** — **Shop branding logo** (enterprise order step 3):
  Settings now has logo upload (PNG/JPG/WebP/GIF, max 5MB input, auto-resized
  to ≤512px in-browser with JPEG fallback so localStorage stays light) with
  live preview and a **Remove logo** option. Nothing changes until **Save
  settings** — then the logo shows in the sidebar header, a new mobile header
  bar (sidebar is hidden on phones) and centred on both the 80mm receipt and
  A4 Mushak-style memo; Remove + Save clears it from all of them, back to
  shop-name-only with the fallback cart icon. Only raster data URLs are
  accepted/stored (SVG/HTML/remote URLs rejected, oversize rejected, invalid
  stored values migrated away), set/remove are audit-logged, and a full
  browser storage now reports instead of silently losing the save. Tests: 41
  Node + 6 mocked-Apps-Script + headless DOM E2E (30 checks: upload→preview→
  pending→Save→header/mobile/80mm/A4, Remove→Save→gone everywhere incl.
  reprint, all 8 screens) + mobile/desktop CSS audit (logo row stacks
  full-width ≤900px, mobile brand bar). No pixel screenshots (no headless
  Chrome in VM).
- **2026-12-26 (6)** — **Auto-connected fields** (step 1 of the enterprise
  order completed): every money field now edits from any side and the rest
  follow — cart line দাম × পরিমাণ = মোট (all three editable; line-total edit
  derives unit price, below-cost price needs manager PIN + audit, stock guard
  still applies), discount % ↔ discount ৳ ↔ দেয় মোট (payable) three-way sync,
  split payment "বাকি → Cash/bKash/Nagad/Card/বাকি খাতা" one-tap fill of the
  unpaid remainder, customer-tendered cash ↔ cash amount with live
  ফেরত (change) / বাকি আছে / ✓ মিলেছে balance line, and purchase
  qty × unit cost = total with paid ↔ supplier-due sync. Bug fix: purchase
  paid could exceed the purchase total silently. Tests: 38 Node + 6
  mocked-Apps-Script + headless DOM E2E (28 checks incl. quick-add customer
  from the previous run, walk-in baki block, all 8 screens) + mobile/desktop
  CSS audit (discount row 3-col, line fields wrap, fill buttons wrap).

- **2026-12-26 (5)** — **Quick-add customer** (step 1 of the enterprise order):
  "+ নতুন কাস্টমার" beside the POS customer picker and on the Customers screen —
  name, BD mobile (canonicalised, `+880…`/`01…` both accepted), address, baki
  limit and opening baki (manager PIN, ledger entry, cannot exceed limit).
  Duplicate phone is blocked and offers one-tap "select existing" instead of a
  second baki account for the same person. Cart is preserved, the new customer
  is auto-selected with the baki/limit chip live, and a `CUSTOMER_CREATED`
  event joins the sync outbox with an audit entry. Bug fix: baki checkout no
  longer hardcodes the demo walk-in ID (`walkIn` flag, migrated). Tests: 32 Node
  + 6 mocked-Apps-Script + headless DOM E2E (30 checks: duplicate→select
  existing, invalid phone, opening-baki PIN flow, auto-select, cart preserved,
  part-baki sale → balance, all screens) + mobile/desktop CSS audit
  (customer row stacks full-width ≤900px, modal form single-column).

- **2026-12-26 (4)** — **Sales List + Quotation List** (new screen): quotations
  are now actually saved with their own `QTN-<branch>-<seq>` numbers, 7-day
  validity and open/converted/expired/cancelled status; both lists are
  searchable (invoice, customer, phone, item, txn ID) with date/status/method
  filters, filtered totals, detail view, reprint, return shortcut, quotation
  duplicate/cancel (PIN) and convert-to-sale with stock + price-drift checks.
  Bug fixes: quotations previously vanished after printing, reused the next
  sale's invoice number, and wrongly demanded full split payment. Quotation
  create/convert/cancel emit sync events. Tests: 28 Node + 6 mocked-Apps-Script
  + headless DOM E2E (35 checks: quote→list→search→duplicate→cancel→convert→
  partial-baki sale→return shortcut, all screens) + mobile/desktop CSS audit.

- **2026-12-26 (3)** — **Multi-branch Google Sheet sync (BranchLedger v2)**:
  append-only event log partitioned per branch (`Events_<BRANCH>`), UUID
  idempotency + per-event acks + conflict dead-letter, branch-prefixed
  invoice numbers, version-checked master data (stale price = conflict,
  never overwrite), two-leg stock-transfer ledger, derived stock snapshot,
  HQ rollup with SUM formulas, per-branch sync tokens, audit/conflict tabs.
  Client emits events for sale/return/purchase/cash (online too) and never
  clears un-acked events. Bug fixes: online sales previously never reached
  the Sheet; Sync with no URL fake-cleared the queue; timestamp invoices
  could collide across branches. Design in `ARCHITECTURE.md`, setup in
  `SETUP-SHEET.md`. Tests: 22 Node + 6 mocked-Apps-Script + headless DOM
  E2E + mobile/desktop CSS audit. Live Google smoke test still pending a
  real deployment (mock proves logic, not Google quotas).

- **2026-12-26 (2)** — Petty-cash / drawer movements added (Settings → Shift:
  in/out, reason required, PIN over ৳1,000 out, audit log, live expected-cash
  breakdown; Z report shows the same). Bug fix: expected drawer cash and
  shift-close variance now count cash refunds, baki cash received and petty
  movements — before, only float + cash sales counted, so those showed as
  unexplained shortage. Tests: 16 Node tests + headless DOM end-to-end
  (17 checks incl. shift variance ৳0 with petty counted) + mobile/desktop
  CSS audit (new form is full-width labels, single-column under 900px).

- **2026-12-26** — Sales return / refund added (original-invoice lookup,
  restock choice, baki-adjust, PIN + audit, Reports list). Bug fix: cart can
  no longer exceed available stock in sale mode (oversell guard; quotation
  mode still allows it). Tests: 14 Node tests + headless DOM end-to-end
  (sale → return → restock → over-return blocked) + mobile/desktop CSS audit.
- **2026-12-25** — Initial release: dashboard, POS split payments, FEFO
  inventory, purchase/supplier due, baki ledger, reports/Z, shift, offline
  queue with UUID sync, 80mm + A4 Mushak 6.3-style printing, Bangla/English.

## Notes / limits (demo)

- Branch data lives in that browser's localStorage — clearing site data
  erases un-synced events. Sync to the HQ Sheet regularly; export CSV too.
- Product photos load from Unsplash; offline they fall back to initial tiles.
- Prices/VAT rates in seed data are realistic examples, not live market data.

- Run 55: premium sidebar gold active bar + focus rings, language toggle on the login card itself (works while locked, BN/EN), Reports jump chips scroll horizontally on phones. Nothing removed. app.js?v=56, styles.css?v=40.
- Run 56: short-window sidebar fix — lock button + foot notes no longer clipped below the fold (sidebar scrolls internally, compact nav/foot ≤840px height). Nothing removed. styles.css?v=41.
- Run 57: no-photo products show a designed initial-letter placeholder (empty `<img src="">` no longer covers it with a blank box); price/stock pills always above image. Urgent POS/dashboard/logo/OG items re-verified. Nothing removed. app.js?v=57, styles.css?v=42.
- Run 58: category rail scrolls inside its box (never off the edge), sidebar shop name stays on one line (full name on hover), Reports active group chip + aria-current survive BN/EN toggle. Urgent POS/dashboard/logo/OG items re-verified. Nothing removed. app.js?v=58, styles.css?v=43.
- Run 59: live-found at 1536×743 — cart items area was only ~110–150px. Discount + coupon now share one row on wide short windows, VAT sits beside the grand total, items min-height 205px / lines 168px (totals stay compact). Dashboard 2-card groups span the full row (no empty right half), category rail shows a visible scrollbar, sidebar shop name wraps in full instead of truncating, `favicon.ico` added beside PNG/SVG favicons. Nothing removed, BN+EN unchanged. styles.css?v=44.
- Run 59b: Hold/Checkout were clipped at the bottom edge at 1536×743 after the taller-items change; items minimum trimmed (188px/152px, still taller than run58) and actions row compacted so both buttons sit fully in view. styles.css?v=45.

- Run 60: premium secure login popup — blurred shop behind the card (backdrop blur + dark-green/gold gradient), gold lock medallion on the logo with a soft pulse, secure-login + PIN-hashed badges, staff identity card (initial avatar, name, role and access; turns red with minutes left while locked), masked PIN dots that fill as you type (input stays password-masked, max 6), lockout/idle notice chips, gentle rise-in and wrong-PIN shake (reduced-motion respected). BN+EN pure, auth/lockout/idle logic unchanged, nothing removed. app.js?v=59, styles.css?v=46.

- Run 60b: live-found — re-lock reason mixed English into the Bangla card and pushed notice chips below the fold at 743px. Lock/auto-lock/wrong-PIN messages now pure BN or EN (and follow the language pill), error line space reserved, short-window login compacted so the whole card fits. app.js?v=60, styles.css?v=47.

- Run 60c: language toggle while locked no longer clears the lock-reason line (showScreen re-lock preserves it, translated). app.js?v=61.

- Run 61: secure-login hardening — live mm:ss lock countdown pill on the identity card (BN digits in Bangla mode), PIN field + Sign-in button disabled while the selected account is locked, Sign-in disabled until a 4-digit PIN is typed (empty submits no longer burn attempts), typed PIN auto-clears when switching staff, wrong PIN turns the masked dots red with aria-invalid, aria-live digit count, branch name on the identity card, focus trapped inside the blurred login card (Tab cycles card controls, Escape cannot dismiss), pure BN/EN Sign-in label, gold top sheen. Auth/lockout/idle logic unchanged, nothing removed. app.js?v=62, styles.css?v=48.
- Run 61b: live-found — language walker re-translated the LB-rendered login identity and turned branch name "Main Branch" into "Main দিক" in Bangla mode. Login identity/error/PIN-count/countdown now walker-exempt (applyLang re-renders them pure). app.js?v=63.
- Run 62: secure-login premium finish — PIN-ready state (masked dots turn gold with a ring, status pill counts "more digits" then "✓ PIN ready", Sign-in button gold glow; length only, digits never shown), PIN field accepts digits only (pasted/typed letters stripped, max 6) with autocomplete off for the shared till, audit trust strip ("Use only your own PIN — every sign-in attempt is audit-logged", true: login_ok/login_fail audited), remaining login labels/intro/demo line now pure BN/EN. Blurred background, lock medallion, badges, identity, countdown, focus trap all kept; auth/lockout(5→5min)/idle(15min) unchanged, nothing removed. app.js?v=64, styles.css?v=49.
- Run 62b: live-found at 1536×743 — trust strip pushed the demo line below the fold, unreachable. Login card now caps at viewport height with its own thin scroll as a safety net and short windows compact further (smaller crest/identity/inputs/notices) so the whole card fits. styles.css?v=50.
- Run 64: attempts shield pips (gold = attempts left before lock, red hollow = burned, all-red when locked) + live secure-session clock (BN digits in Bangla) in a sheen strip under the identity card; trust line adds "PIN is never shown"; locked-minutes now Bangla digits in BN mode. Display only — auth/lockout(5→5min)/idle(15min)/audit/privacy-shield unchanged, nothing removed. app.js?v=66, styles.css?v=52.
- Run 63: privacy shield while locked — shop layout + bottom nav blurred (14px), inert and aria-hidden behind the login card (on top of the 16px backdrop blur), removed on sign-in; third badge "Shop data hidden while locked"; wrong-PIN message now says attempts left before lock, pure BN (Bangla digits) / EN. Auth/lockout(5→5min)/idle(15min)/audit unchanged, nothing removed. app.js?v=65, styles.css?v=51.
- Run 65: verified-staff seal (green ✓ on identity avatar), last successful sign-in line on the identity card (from audit log, today/yesterday/date + time, BN digits in Bangla; "no previous record" when none), secure clock now shows date + time, half-typed PIN auto-clears if the tab/screen is hidden while locked, PIN field gold focus glow. Display/hardening only — auth/lockout(5→5min)/idle(15min)/audit/privacy-shield/blur unchanged, nothing removed. app.js?v=67, styles.css?v=53.
- Run 66: half-typed PIN now auto-wipes after 30 seconds without typing and when the till window loses focus (on top of tab-hide wipe), with an amber "PIN cleared — enter again" pill (BN/EN); premium finish — rotating dashed security ring + halo round the crest, hologram sheen on the staff identity card, pop animation on the newest masked dot. No extra card height; auth/lockout(5→5min)/idle(15min)/audit/privacy-shield/blur unchanged, nothing removed. app.js?v=68, styles.css?v=54.
- Run 66b: live-found at 1536×743 — security ring clipped at the card top and demo line below the fold; short-window compaction + ring clearance so the whole secure card fits without scrolling, attempts label shortened so it no longer truncates beside the pips/clock. app.js?v=69, styles.css?v=55.
- Run 66c: live 1536×743 demo line still a sliver below the fold — extra compaction at ≤760px height only; half-typed PIN now survives a language switch on the locked card (30s wipe re-arms). app.js?v=70, styles.css?v=56.
- Run 67: PIN typed by hand only — copy/cut/paste into the PIN field blocked with a BN/EN "PIN copy/paste blocked — type it yourself" pill (typing clears it), half-typed PIN also wipes on pagehide (back/forward-cache/tab close) on top of hide/blur/30s wipes; premium finish with no extra height — guilloche watermark layers on the card, gold corner brackets on the identity card, PIN field turns gold when ready. Blurred background, medallion, badges, identity+seal+last sign-in, masked dots, attempts pips, clock, countdown, focus trap all kept; auth/lockout(5→5min)/idle(15min)/audit unchanged, nothing removed. app.js?v=71, styles.css?v=57.
- Run 68: cashier 12-hour session — one sign-in lasts an absolute 12 hours (restored across refresh/tab close, no idle auto-lock inside it, activity never extends it, manual Lock clears it instantly, expiry auto-locks with BN/EN notice); manager/owner sign in every time (nothing stored/restored) and keep 15-minute idle auto-lock. Secure minimal storage: localStorage record holds only userId/role/issuedAt/expiresAt (never PIN/hash), re-validated against the live staff list on load — tampered expiry, deactivated account or role change kills it; legacy sessionStorage record discarded; backup-restore/demo-reset clear it. BN+EN notice on the login card, staff settings and welcome toast (session-until time). Blurred premium login, POS/dashboard/logo, lockout(5→5min) and audit all kept, nothing removed. app.js?v=72, styles.css?v=57.
- Run 69: cashier-session hardening — stored record now carries a session fingerprint (hash of PIN hash+salt, never PIN/hash itself), so an owner PIN reset revokes any live 12-hour cashier session on next load (pre-run69 records force one fresh sign-in); manual lock/expiry in another tab locks this tab too via storage-event sync (lock-only, never auto-unlocks); user chip shows session-until time BN+EN (🕐 HH:MM পর্যন্ত / until HH:MM) and follows language toggle. Manager/owner every-time login + 15-min idle, blurred premium login, POS/dashboard/logo, lockout and audit kept, nothing removed. app.js?v=73, styles.css?v=57.
- Run 70: POS normal page flow + product pagination — sticky cart/cash removed and all small-area internal scrolling (cart lines, product grid, charges, hold/returns) removed on desktop and mobile; the whole page scrolls normally and every section takes its natural height. All Products now shows at most 10 products at a time with numbered Google-style pages below the grid (‹ Prev 1 2 3 4 … Next ›, BN digits in Bangla, "১–১০ / ২৫টি পণ্য" range), working with category + search (either change restarts at page 1), touch-sized buttons, mobile + desktop. Cashier 12h session, manager/owner every-time login, blurred premium login, dashboard/logo kept, nothing removed. app.js?v=74, styles.css?v=58.

## Run 76 (2026-12-26) — compact login redesign
Login card is prettier and much shorter: header row (logo + gold lock,
title, language pill), two short secure badges, compact staff identity
+ attempts row, staff/PIN side by side, one-line lockout/session
notices — fits desktop and mobile without scrolling, with less text.
Blurred shop behind, masked PIN dots, staff identity and the
5-wrong-PIN lockout notice are kept; auth/lockout/cashier-12h/idle
logic unchanged. `styles.css?v=64`.

## Run 77 (2026-12-26) — online sync core + login logo
Add-product now emits `PRODUCT_UPSERT` (new products reach the HQ Catalog
and other branches on Pull); `CUSTOMER_CREATED` upserts the Sheet
`Customers` tab and Pull merges new customers without overwriting local
baki; `PRICE_CHANGED` sync maps new price/cost/wholesale into Catalog
preserving barcode/VAT. Login card shows the Settings shop logo/name
(default logo only as fallback). `app.js?v=79`.

## Run 78 (2026-12-26) — daily/monthly A4 report
Reports hub now starts with two big buttons: **Daily Report** and
**Monthly Report**. Pick a date/month and see/print one A4 page
(logo + BN/EN shop header, print or save as PDF): sales + invoices,
cash/bKash/Nagad/card/baki split, returns, purchases/stock-in,
sold qty, expenses by head, gross/net profit, top-10 products,
closing stock value; monthly adds sales by day. CSV included.
`app.js?v=80`, `styles.css?v=66`.

## Membership (run82, 2026-12-26)
- Separate provider page `membership-admin.html` (noindex, admin key never stored; 30-min signed token in tab memory). Backend `apps-script/Membership.gs` on its own Sheet; `ADMIN_KEY_HASH` + `ADMIN_SIGNING_SECRET` only in Script Properties — never in GitHub. Run `setupMembership()` + `installDailyBackup()` once; daily Drive backup at 03:00.
- Client login: shop code -> Verify -> Owner/Manager/Salesman dropdown -> PIN (server-verified, salesman = cashier permissions). First login Owner only; Owner adds staff via `addStaff` (owner PIN re-verified).
- Plans 1/3/6/12/24 months; early renewal keeps paid days. Expiry day active, then 7-day read-only grace, then blocked; suspended blocks immediately.
- Sync: demo separate, toggle default OFF; real shop always auto-sync, toggle hidden.
- EXIT POINT: Settings full exit export JSON + per-table CSV (schemaVersion 1, see MEMBERSHIP.md) plus admin export; staff metadata only, no PIN/hash/salt/token anywhere. Regular backup prompted when >=24h old.

## Run86 — PWA (installable, offline shell)
- `manifest.webmanifest` + `icon-192.png`/`icon-512.png` (from the basket logo), standalone display, theme #063d22.
- `sw.js` caches only the app shell (index/styles/app/membership/icons): HTML/JS/CSS network-first with offline fallback, images cache-first. Cross-origin (Apps Script sync/membership) and non-GET are never intercepted — no shop data or token in the cache.
- Settings → 📲 Install as app (PWA) panel (BN/EN): one-tap install when Chrome offers it, otherwise Add-to-Home-screen guidance; installed state shown.

## Run87 — Easy user manual (PDF) + in-app Help
- `USER-MANUAL-BN.pdf` (14 pages): plain-Bangla step-by-step manual with
  icons and flow diagrams — shop-code login, sale, barcode/camera,
  product add + Excel/CSV import, stock, baki, reports explained
  (every group, balance sheet/VAT/audit in plain words), day-end, sync,
  membership expiry/grace, memo/label printing, backup + install.
- In-app **❓ Help / সাহায্য** screen (side + bottom nav, all roles
  including cashier): searchable topic cards, one open at a time,
  "Open it now" jumps to the real screen, PDF manual button on top.
  BN+EN pure; language switch re-renders.
- Single source of truth: `HELP_TOPICS` + `helpSearch` in app.js feed
  both the Help screen and `tools/build-manual-pdf.py` (WeasyPrint),
  so PDF and app never drift. `app.js?v=94`, `styles.css?v=71`.

## Run88 — Setup wizard (new shop)
- Settings → 🧭 Shop setup wizard: live checklist + % progress (shop
  name/address, branch & VAT, printer size 58/80/A4, products, staff,
  sync, first backup; pure `setupChecklist`/`validateSetup`).
- 5-step modal (identity → branch/VAT → printer/language → products &
  staff jumps → finish & backup), validated, audit-logged, re-runnable
  anytime, nothing erased. Dashboard banner while setup is incomplete
  (owner/manager only). BN+EN pure. Help topic + PDF manual updated
  (14 topics). Demo auto-sync stays default OFF; real always auto.
  `app.js?v=95`, `styles.css?v=72`.

## Run89 — Daily auto-backup snapshots
- First login each day the app saves a backup snapshot by itself
  (day-end closing refreshes today's; Settings → Backup →
  📸 Save today's backup now forces one). Last 7 days kept on this
  device (IndexedDB, localStorage fallback), older pruned
  automatically (pure `dailyBackupDecision`/`pruneSnapshotDates`/
  `snapshotMeta`, `SNAPSHOT_KEEP=7`).
- Settings → Backup lists each day (products/sales/size) with
  Download (same checksummed JSON as Export, token/plain PIN never
  inside) and Restore (confirm + membership guard + manager/owner
  PIN, then re-login). Audit-logged. BN+EN pure; Help backup topic
  + PDF manual updated. Demo auto-sync stays default OFF; real
  always auto. `app.js?v=96`, `styles.css?v=73`.

## Run90 — Data health check
- Settings → 🩺 Data health check: one read-only scan of the whole shop
  (pure `dataHealth(state, now)`, input never mutated) with a 0–100
  score and issue rows (🔴 urgent / 🟠 warning / 🔵 awareness, count,
  plain BN+EN fix hint, ➡ jump button to the right screen).
- Checks: duplicate barcodes, negative stock, expired stock, stock vs
  batch-sum mismatch, no price, cost above price, expiring within
  30 days, duplicate customer phones, baki over limit, duplicate
  invoice numbers, sync dead-letter, outbox ≥50 waiting, stale backup
  (export or daily snapshot counts as fresh), no active owner,
  low stock, products without barcode.
- 🔍 Check again re-runs after fixing. Help topic `data-health` added
  (15 topics) + PDF manual rebuilt with flow diagram. Nothing removed;
  demo auto-sync stays default OFF, real always auto.
  `app.js?v=97`, `styles.css?v=74`.

## Run91 — Shift handover
- Settings → Shift → 🤝 Shift handover: summary cards (today's sales,
  expected drawer cash, pending holds/sync/low-stock), counted cash +
  next person name, note required when variance > ৳500. The shift does
  NOT close — counted cash becomes the new float, so the shop keeps
  running; the next person taps ✅ Accept to complete the record
  (who/when/how much kept, audit + sync event, CSV export).
- Help topic `handover` added (16 topics) + PDF manual rebuilt with
  flow diagram. Nothing removed; demo auto-sync stays default OFF,
  real always auto. `app.js?v=98`, `styles.css?v=75`.

## Run92 — Login declutter
- Clean premium short login (no-scroll), shop logo from Settings,
  BN shop-code labels; nothing removed. `app.js?v=100`, `styles.css?v=76`.

## Run93 — Owner daily summary (dashboard + WhatsApp)
- Dashboard top 👑 Owner daily summary: today's sales/invoices,
  cash/bKash/Nagad/card/baki split, estimated profit, expenses,
  returns, baki receivable + 30+ day overdue, top product, alerts
  (out/low stock, expired/expiring batches, held carts, sync pending).
- 💬 Send on WhatsApp (wa.me share, user picks recipient and sends)
  + 📋 Copy summary, BN/EN pure. Pure `ownerDailySummary`, read-only.
- Help topic `owner` added (17 topics) + PDF manual rebuilt.
  Nothing removed; membership/admin separate, demo auto-sync default
  OFF, real always auto, hubs/cart/10-per-page kept.
  `app.js?v=101`, `styles.css?v=77`.

## Run94 — Clean login + WhatsApp memo per invoice
- Login: shop-code field starts blank (blank placeholder, no DEMO
  prefill/hint) and the demo PIN numbers line is removed — demo
  details are provided directly by Omi. Neutral verify/status text;
  real shops still prefill their own code. Demo PIN reminder remains
  only inside Settings (post-login).
- 💬 WhatsApp memo per invoice: after checkout, in the Sales/
  Quotations list row and in the invoice detail. Memo text (BN/EN):
  shop, invoice, customer, item lines, subtotal/discount/VAT/total,
  payments, baki still due, change. Customer BD mobile → straight
  to that chat; no usable number → wa.me share picker. Sending
  stays in the user's hands. Pure `invoiceWhatsAppMemo`.
- Help print topic gained the WhatsApp memo step; PDF manual
  rebuilt. Nothing removed; membership/admin separate, demo
  auto-sync default OFF, real always auto, hubs/cart/10-per-page
  kept. `app.js?v=102`, `styles.css?v=77`, sw v103.

## Run95 — Alerts centre (dashboard)
- Dashboard, under the owner summary: 🔔 Alerts centre groups
  everything needing attention — 🔴 urgent (out of stock, expired
  batches, sync dead-letter, baki 90+ days / over limit, plan
  renewal passed), 🟠 warning (low stock, expiring ≤7 days, baki
  30+ days, held carts >1 day, sync pending, backup due, plan
  renewing ≤7 days), 🔵 info (expiring ≤30 days, held carts >4h,
  gift cards expiring in 30 days).
- Severity filter chips (All/Urgent/Warning/Info, BN/EN pure),
  each row shows count + first names and a ➡ Go fix it jump to the
  right screen. Pure/read-only `alertsCentre`; alerts clear
  themselves once fixed. Help topic `alerts` added (18 topics) +
  PDF manual rebuilt.
- Login stays clean (blank shop code, no demo PIN line — run94).
  Nothing removed; membership/admin separate, demo auto-sync
  default OFF, real always auto, hubs/cart/10-per-page kept.
  `app.js?v=103`, `styles.css?v=78`, sw v104.

## Run 96 — Ecommerce API (online shop bridge)
Settings → 🛒 Online shop / Ecommerce API: download or copy a public product feed JSON (name BN/EN, category, selling price, unit, stock, in-stock flag; http(s) image only — cost/wholesale/PIN/customer data never included) for a website or Facebook Page shop. Paste an online order JSON (`{orderRef, customer:{name,phone,address}, items:[{sku|id|name, qty, price?}]}`) to preview matched lines, unmatched items, low-stock and price-difference warnings — prices always come from the POS, never the payload. Load into POS cart, then check out normally. Help topic 19; app.js?v=104, styles.css?v=79, sw v105.

## Run 97 — Saree/cloth variants (colour/size stock)
Inventory → Add product: optional variant box, one colour/size per
line `labelBn | labelEn | barcode | stock | price` (blank price =
product price). Product stock becomes the variant total. POS tile
shows variant count; tapping opens a colour picker (out-of-stock
colours disabled), cart/memo lines carry the colour name, variant
barcode scan/typing adds that exact colour, checkout decrements
only that variant (and the total). Inventory stock list shows
per-colour stock; POS search matches variant labels/barcodes.
Help topic 20; app.js?v=106, styles.css?v=80, sw v107. Nothing
removed; membership/admin separate, demo sync OFF, real auto.

## Run 98 — Bangla voice (speak totals, search by speaking)
Settings → 🔊 Bangla voice: optional checkout announcement
(default OFF) speaks total / change / baki in Bangla (English UI
speaks English) via the device's speechSynthesis, preferring a
bn-BD voice; 🔊 Hear a sample tests it and the panel reports what
this device supports. POS cart 🔊 Hear total speaks the cart total
any time. POS search 🎤 Speak uses SpeechRecognition (bn-BD) to
fill the search box; unsupported browsers get a plain BN/EN
fallback to typing/scanning. Nothing is recorded or sent by the
POS. Help topic 21; app.js?v=107, styles.css?v=81, sw v108.
Nothing removed; membership/admin separate, demo sync OFF, real auto.

## Run 99 — Owner remote view link (24-hour snapshot)
Dashboard owner summary → 🔗 Remote view link creates a link carrying
only that moment's summary (sales, profit, baki, cash split, top
product, alerts) inside the link itself — no server. Opening it shows
a view-only card above the locked login; it never opens the POS and
holds no PINs, cost prices or customer numbers. Link expires in 24
hours (checked in the viewer); send it only to the owner, because
whoever holds the link can see that snapshot. Copy + WhatsApp share
buttons beside it. Help topic 22; app.js?v=108, styles.css?v=82,
sw v109. Nothing removed; membership/admin separate, demo sync OFF,
real auto.

## Run 100 — Device check (printer/camera/voice installation checklist)
- Settings → 🧪 Device check: pure `deviceCheckSummary` over gathered
  device facts (online, standalone/PWA, camera, Bangla voice, mic,
  storage %, screen width) → ✅/ℹ️/⚠️ lines BN+EN, ready flag.
- 🖨 Printer test slip: pure `printerTestHtml` at the shop's real memo
  size (58/80/A4), clearly marked TEST, Bangla+English sample lines,
  escaped shop name/address, no sale created, audit-logged.
- 📷 Camera test: getUserMedia then immediate track stop — records
  nothing, proves barcode scanning will work. Help topic 23, PDF rebuilt.
- Nothing removed; clean login (blank shop code, no demo PIN line),
  membership/admin separate, demo sync OFF, real auto, hubs/cart/10-page kept.

## v152 mega update (local, not published)
- Light / Dark / System theme per device-user, print stays light;
  English default for new/no-preference users, saved language kept.
- Salesman limited personal Settings only (language, theme, font,
  grid/list, suggested open/closed, add sound, voice bill total,
  default payment, barcode focus, own PIN on demo/local only).
- Help moved inside AI Assistant as two tabs (AI Assistant | Help);
  no separate Help nav/screen. Manager/Owner: all 43 topics + PDF
  manual. Cashier: allow-list of 9 cashier-job topics only
  (`helpTopicsForRole`, fail-closed), no PDF link.
- Voice product-add/search button removed; 📷 Camera Scan now sits
  in that search-row slot (same `pos-barcode-btn`/`openCameraScan`).
  AI reply voice and bill-total voice unchanged.
- Mobile POS: no shop/role/lock header row on Sell screen; POS
  banner full-bleed from the top (safe-area aware), discreet lock
  in the banner corner, desktop unchanged.
- Cart duplicate quotation checkbox removed; top Sale/Quotation
  switch is the only mode control (quotation: no stock, no payment).

## v154 — Sales More filters collapsible
- Sales/Quotations basic filters stay visible as before; the
  "More filters" group (Category, Status, Payment method,
  Customer type, Sold by) is now collapsed by default behind a
  "More filters / আরও ফিল্টার" toggle and expands below on click.
- Active-count badge on the toggle while any More filter is set,
  so a hidden applied filter is never forgotten; Reset clears it.
- Cashier keeps full filters incl. the toggle; summary/detail/
  watch/Print stay Manager/Owner only. Light+dark contrast kept.
  app.js?v=154, styles.css?v=103, sw supershop-pos-v158.

## v155 — AI Assistant understanding engine (run 1/10)
- Same store question understood in Bangla, English and Banglish,
  with synonyms (আয়/মুনাফা/পাওনা/ফুরিয়ে যাবে), indirect phrasing
  and latin typos (profitt, expnese, stok). Intents are scored,
  not first-keyword-wins.
- Periods: গত সপ্তাহ/গত বছর/গত পরশু, শেষ N সপ্তাহ/মাস added.
- Follow-ups inherit context: "আজকের বিক্রি কত?" then "আর গতকাল?"
  or "লাভটা?" answers correctly. Comparisons: "আজ গতকালের চেয়ে
  বিক্রি বাড়লো কিনা?" with diff + % (profit/expense compare stays
  Manager/Owner only).
- Chat feel: typing dots, follow-up question chips in one line
  under the latest reply, gradient orb/bubbles, dark + reduced
  motion covered. Suggested chips above the typing box unchanged.
  Still free/rule-based over shop data, no external AI/API.
  app.js?v=155, styles.css?v=104, sw supershop-pos-v159.

## v156 — mobile navigation (অমি, 2026-12-29)
- Bottom nav stays floating/sticky; shop header no longer sticky on
  mobile (it overlapped scrolled content).
- Owner/Manager bottom nav: 5 primary items — Home, POS, Stock,
  Sales, More. "More" opens a bottom sheet with Purchase,
  Customers/Due, Reports, AI Assistant, Settings (full BN/EN labels,
  close on select/backdrop/✕/Esc; More highlights when the current
  page lives inside it). Cashier nav unchanged (POS, Sales, Due, AI,
  Settings already fit).
- Dark POS section headings readable; extra bottom padding under
  floating nav; Held pill row fade hint; shorter Sales filter
  defaults (All Products/All Customers, QTN / INV No.).
  app.js?v=156, styles.css?v=105, sw supershop-pos-v160.
