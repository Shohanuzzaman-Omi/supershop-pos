# Super Shop POS (Bangladesh)

A single-page point-of-sale web app for a Bangladeshi super shop — Bangla/English,
baki (credit) ledger, bKash/Nagad/card/cash split payments, VAT-inclusive pricing,
batch/expiry (FEFO) stock, offline sales queue, and 80mm + A4 Mushak 6.3-style printing.

> **System of record:** this browser's `localStorage` (demo). The Google Sheet sync
> is an **optional mirror** only — see `SETUP-SHEET.md`.
>
> ⚠ **Compliance warning:** the A4 invoice is Mushak 6.3-*style* layout for demo
> purposes. Verify current NBR EFD (Electronic Fiscal Device) / VAT / Mushak
> requirements before any legal or commercial use. This is not a certified EFD system.

## Run it

No build step, no server required:

1. Open `index.html` in a browser (double-click), **or** serve the folder:
   `python3 -m http.server 8000` then visit `http://localhost:8000`.
2. Demo data (26 products, customers, suppliers) seeds automatically on first load.
3. **Manager PIN (demo): `1234`** — required to void a cart line, give discount
   over 10%, or allow baki over a customer's limit. All PIN use is audit-logged.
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
  chip; hold & recall carts; **quotation mode (stock does not change)**; discount %;
  VAT-inclusive totals; split-payment modal (cash / bKash / Nagad / card / baki)
  with transaction ID required for bKash/Nagad/card and duplicate-Txn-ID blocking,
  change calculation, manager-PIN gates, audit log.
- **Inventory** — dense table (cost/price/wholesale, VAT %, stock, nearest FEFO
  batch), add product, +1/−1 stock adjust (FEFO on removal), low-stock & expiry filters.
- **Purchase** — supplier + product + qty/cost/expiry; updates stock, adds a batch,
  increases supplier due by the unpaid amount; supplier due table.
- **Customers / Baki** — balance vs limit, recent ledger, receive baki payment.
- **Reports** — sales by payment method & category, profit estimate, low/expiry,
  baki ageing buckets (0–7d / 8–30d / 31d+), shift Z report (expected drawer cash
  incl. cash refunds, baki cash and petty in/out), audit log, CSV export.
- **Settings** — shop name/address/BIN, default VAT, Bangla/English language,
  shift open (float) / close (counted cash → variance), **petty-cash drawer
  movements** (in/out with required reason, audit-logged, manager PIN for
  cash-out over ৳1,000, live expected-drawer-cash breakdown), offline queue
  status + sync, Google Sheet sync URL.

## Offline behaviour

- Toggle **Online mode** in the sidebar (also respects `navigator.onLine`).
  The status chip always shows Online/Offline and the queued-sale count.
- Sales completed offline are queued with a **UUID**. **Sync** (Settings) sends
  the queue to the Sheet URL if configured, then clears it **idempotently** —
  re-syncing never duplicates a sale (UUID dedupe on both client and Apps Script).

## Printing

After checkout: **Print 80mm Receipt** (thermal) or **Print A4 Mushak 6.3-style**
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
| `apps-script/Code.gs` | Optional Google Sheet sync endpoint (`doGet`/`doPost`, LockService, UUID idempotency) |
| `SETUP-SHEET.md` | Step-by-step Sheet sync setup |
| `tests/test.js` | Node tests for the pure logic |

## Tests

```bash
node tests/test.js
```

Covers VAT-inclusive totals/discount, FEFO allocation & shortage, split-payment
balance/change, duplicate & required transaction IDs, baki limit, quotation
no-stock-change, offline-queue idempotency, Bangla/English amount-in-words,
sales-return refund/cap/restock-choice, and petty-cash drawer-expected maths.

## Changelog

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

- Data lives in one browser's localStorage — clearing site data erases it.
  Export CSV from Reports for records; use Sheet sync as a mirror.
- Product photos load from Unsplash; offline they fall back to initial tiles.
- Prices/VAT rates in seed data are realistic examples, not live market data.
