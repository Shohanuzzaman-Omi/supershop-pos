# Super Shop POS — Backend / Developer Manual

> Last updated: 2026-12-26 (Backup & Restore + DataLayer boundary).
> Updated every upgrade run, together with `USER-MANUAL-BN.md` (customer,
> Bangla) and the README changelog. Frontend screens stay as-is; all
> storage/server changes happen behind the data layer below.

## 1. Architecture today

```
Screens (index.html + app.js UI)          <- unchanged when backend changes
  |  state object, save(), emitEvent()
DataLayer adapter (app.js)                <- THE boundary: load/save/clear/
  |                                          exportBackup/importBackup
  +-- localStorage (branch till, system of record for live billing)
  +-- Event outbox -> Google Apps Script -> HQ Sheet (BranchLedger v2)
  +-- Backup JSON file (versioned, checksummed, secret-stripped)
```

- **Pure logic** (`app.js` top, exported as `POSLogic` / Node `module.exports`)
  has no DOM/storage access and is unit-tested (`tests/test.js`, 50 tests).
- **Browser UI** (same file, guarded by `typeof document`) owns rendering,
  cart, session. It must never touch `localStorage` directly — only via
  `DataLayer` / `save()`. (One documented exception: the initial state load
  before `DataLayer` is defined; all writes go through the adapter.)
- **Apps Script** (`apps-script/Code.gs`) is the current "server": append-only
  per-branch event partitions, UUID idempotency under `LockService`,
  per-event acks, conflict dead-letter, two-leg transfer ledger, derived
  stock snapshot, HQ rollup, branch tokens. Design: `ARCHITECTURE.md`;
  setup: `SETUP-SHEET.md`; mocked tests: `tests/apps-script.test.js` (6).

## 2. Data model (branch state)

Single JSON document per branch till (`localStorage` key `supershop_pos_v1`):

| Key | Contents |
|---|---|
| `products[]` | id, nameBn/En, barcode, category, cost/price/wholesale, vatRate, stock, lowAt, image, `batches[]` (FEFO: id, qty, expiry, cost) |
| `customers[]` | id, name, phone (canonical `01…`), balance, limit, walkIn, `ledger[]` |
| `suppliers[]` | id, name, phone, due |
| `sales[]` / `quotations[]` | invoice `INV-<BRANCH>-<seq>` / `QTN-<BRANCH>-<seq>`, items, payments (method, amount, txnId), discountPct, totals, soldBy |
| `purchases[]`, `returns[]`, `cashMovements[]` | stock-in + supplier due; returns vs original invoice; petty in/out with reason |
| `users[]` | id, name, role (owner/manager/cashier), salt, pinHash (never plain PIN), active, fails, lockedUntil |
| `outbox[]` / `deadLetter[]` | unsynced events / sync conflicts for HQ review |
| `audit[]` (≤200) | at, action, detail, by (name + role) |
| `settings` | shop name/address/BIN, vatDefault, logo (raster data URL ≤512px), branchId/name/token, deviceId, sheetUrl, lastBackupAt |
| `shift`, `holds[]`, `lang`, `deviceSeq`, `quoteSeq` | till session state |

Migrations run on load (missing arrays defaulted, legacy queue → outbox,
invalid logo cleared, users seeded from legacy manager PIN). Any new field
must ship with a load-time default so old tills upgrade in place.

## 3. Backup format (schema v1)

`makeBackup(state)` → `{app:'supershop-pos', schemaVersion:1, exportedAt,
branchId, shopName, counts, checksum, data}` where
`checksum = fnv1a(JSON.stringify(data))`.

- **Stripped on export:** `settings.branchToken`, legacy `settings.managerPin`.
  Staff PINs travel only as salted hashes, so login survives a restore.
- `validateBackup()` rejects: wrong app, schema > current, missing/empty
  products/customers/users, bad product/customer/staff rows, invalid logo,
  checksum mismatch (corrupt/edited file).
- `restoreBackup()` deep-clones, defaults newer collections, forces
  `queue:[]`, clears `branchToken` (re-enter from HQ), validates logo.
- UI: Settings → Backup & Restore. Export and restore both require
  manager/owner (supervisor PIN for cashier), are audit-logged
  (`backup_export` / `backup_restore`), restore confirms counts first,
  caps file size at 20MB, then reloads to the login screen.
- FNV-1a is a corruption check, **not** a signature — a backup is trusted
  only as far as the person restoring it. Do not treat it as tamper-proof.

## 4. Event sync contract (current server)

Event envelope: `{schemaVersion:2, eventId (UUID), branchId, deviceId,
deviceSeq, type, entityId, baseVersion, actor, occurredAt, payload,
checksum}`. Types: `SALE_CREATED`, `SALE_RETURNED`, `PURCHASE_RECEIVED`,
`STOCK_ADJUSTED`, `BAKI_RECEIVED`, `CASH_MOVEMENT`, `CUSTOMER_CREATED`,
quotation create/convert/cancel, `TRANSFER_OUT/IN`, `PRODUCT_UPSERT`,
`PRICE_CHANGED`.

Rules that must survive any backend swap: append-only, idempotent by
eventId, per-event ack (`inserted`/`duplicate` clear; `conflict` →
dead-letter, never silent drop), stock/baki derived from deltas (branches
never overwrite each other), branch-prefixed document numbers, stale
`baseVersion` master-data writes conflict instead of overwriting.
Full detail + limits (Sheet quotas, no real-time guarantee): `ARCHITECTURE.md`.

## 5. Future server / database / membership (planned path)

Frontend stays; replace the `DataLayer` adapter + Apps Script endpoint:

1. **API** mirroring today's contracts: `POST /events` (same envelope +
   per-event acks), `GET /catalog?since=`, `GET /pull?branchId=` (inbound
   transfers), `POST /auth/login` (membership: shop → branches → staff),
   `GET/POST /backup` (same schema-v1 envelope).
2. **Database**: relational tables per §2 with `shop_id` + `branch_id` on
   every row; events table append-only with unique `event_id`; stock as
   derived view or delta-applied projection — never last-write-wins.
3. **Auth**: server-side role enforcement (today's RBAC is a client gate),
   hashed passwords/PINs (argon2/bcrypt server-side), branch/device tokens
   issued per till, audit table append-only.
4. **Migration**: export backup JSON from the till → import server-side
   (same validator) → point `DataLayer` at the API → outbox drains through
   `POST /events`. No screen changes.
5. **Compliance**: before commercial use, verify NBR EFD/VAT/Mushak rules;
   the A4 print is Mushak 6.3-style only, not a certified EFD.

## 6. Security notes

- No secrets in the repo or backup files; branch tokens live only in till
  settings + Apps Script `BRANCH_TOKENS`.
- Logo: raster data URLs only (no SVG/HTML/remote), size-capped — safe in
  `<img src>` and print.
- Free/open-source code is adopted only after a security review; none was
  added in this run (backup/restore is original code).
- Client-side RBAC/lockout/auto-lock deter casual misuse; they are not a
  substitute for server-side enforcement (§5.3).

## 7. Run / test / publish

```bash
node tests/test.js && node tests/apps-script.test.js   # 50 + 6 tests
python3 -m http.server 8000                            # or open index.html
```

Publish = push repo root to GitHub Pages
(https://shohanuzzaman-omi.github.io/supershop-pos/); bump `app.js?v=N` in
`index.html` whenever `app.js` changes so tills don't run stale code.
Verify the live URL renders (login modal) at phone + desktop widths after
every publish; report live vs built-not-live honestly.


## Branch transfers

`state.transfers[]` records each leg locally: `{transferId, direction:
out|in, fromBranch, toBranch, items:[{productId,nameBn,nameEn,qty,cost}],
status: in_transit|received, note, by, at}`; `state.transferSeq` numbers
outgoing IDs as `TRF-<branch>-<seq>`. Sending deducts FEFO batches + stock
and emits `TRANSFER_OUT`; receiving adds stock + a dated batch and emits
`TRANSFER_IN` carrying the sender's ID. Pure guards live in
`validateTransfer`/`makeTransfer` (own-branch, over-stock, missing ID and
duplicate-receive all refused before mutation). HQ `replayEvents` pairs
legs by `transferId` (`received` / `in_transit` / `orphan_in` flag).
Transfers are part of the backup envelope (`counts.transfers`) and restore
defaults fill `transfers`/`transferSeq` for older backups. A future server
keeps the same two-leg contract: `POST /transfers` (out) and
`POST /transfers/:id/receive` (in), idempotent on `transferId`.

## Catalog pull (HQ -> branch)

`pullNow()` (Settings) GETs `<sheetUrl>?action=pull&branchId=<branch>`
(Apps Script `doGet` pull: `Catalog` rows + unreceived inbound transfers
for that branch). Pure `mergeCatalog(products, catalog)` applies a row
only when `row.version > product.catalogVersion` (stale/equal skipped,
counted); matches by `productId`, falling back to barcode; updates
name/barcode/category/cost/price/wholesale/vatRate + `catalogVersion`
only — **stock and batches are never touched by pull**. Unknown products
are created with `stock:0, batches:[], lowAt:5`. Rows with missing id or
negative/non-numeric price/cost are rejected and counted. Pure
`pendingInbound(inbound, transfers)` drops transfers already received
locally; the Settings inbound list prefills the Inventory receive form
(transfer ID/product/qty/from-branch) but receiving still goes through
the guarded `makeTransfer` path. `settings.lastPullAt` + audit
`catalog_pulled` record each pull. `state.inboundTransfers` is transient
HQ state and intentionally excluded from backups. Future server keeps
the contract: `GET /catalog?since=<version>` + `GET /transfers/inbound`,
same version guard client-side.

## Loyalty points

Customer record gains `points` (int) + `loyaltyLedger[]`
(`{date,type:earn|redeem,points,note:invoice}`); older state/backups
migrate to `0`/`[]`. Settings config: `loyaltyEarnPer100` (default 1),
`loyaltyPointValue` (৳ per point, default 1), `loyaltyMinRedeem`
(default 50), `loyaltyMaxPct` (default 20, clamped 0–100) — all read
through pure `loyaltyCfg()`. Earn = `floor((total − redeemedAmount)/100 ×
earnPer100)` via `loyaltyEarn()`; redeem is a split-payment method
`{method:'loyalty',amount,points}` guard-checked by
`loyaltyRedeemCheck()` (named customer only, min, balance, % cap, ≤ bill)
before any mutation, then applied by pure `applyLoyalty()` (redeem first,
never negative). Sale record carries `loyalty:{earn,redeem,redeemAmount}`;
each movement emits a `LOYALTY_MOVEMENT` sync event
(`{customerId,invoice,earn,redeem,balance}`) + audit `loyalty`, so a future
server/membership backend can replay points per customer idempotently on
invoice. Reports show outstanding-points liability
(`Σpoints × pointValue`). Frontend screens unchanged apart from the
checkout redeem field, points chip and Settings config fields; all data
still flows through the DataLayer boundary.

## Coupon / promotion engine

`state.coupons[]`: `{id,code,type:'percent'|'flat',value,minBill,
maxDiscount,startDate,endDate,usageLimit,perCustomerLimit,active,
usedCount,usage:[{invoice,customerId,date,amount}]}` — older
state/backups migrate to `[]`; coupons are included in backup counts
and restore defaults. Pure logic: `normalizeCouponCode()` (trim,
uppercase, no spaces), `validateCouponInput()`/`makeCoupon()` (code
3–24 chars `[A-Z0-9_-]`, unique, percent ≤100, sane dates),
`couponCheck(coupon, baseAfterManualDiscount, date, customerId)`
(active, validity window, min bill, total + per-customer limits —
per-customer requires a named customer — cap, never over the bill),
`applyCouponUsage()` (immutable increment + ledger row) and
`totalsWithCoupon()` (total reduced, VAT scaled proportionally, floor
0). POS holds only `appliedCouponCode`; `cartTotals()` re-checks the
coupon against the live cart on every render, so shrinking the cart
below `minBill` drops the discount and checkout refuses with the
reason instead of silently charging full price. Usage is consumed in
`confirmCheckout()` for sales only (quotations carry the quoted
coupon but do not consume it; conversion re-checks). Sale record:
`coupon:{code,amount}|null`, profit reduced by the coupon amount;
events `COUPON_CREATED` (full coupon) and `COUPON_REDEEMED`
(`{code,amount,customerId,usedCount}` on the invoice) + audit
`coupon_created`/`coupon_redeemed`/`coupon_activated`/
`coupon_deactivated`, so a future server/membership backend can enforce
limits centrally and replay redemptions idempotently per invoice.
Settings create/toggle is manager/owner-screen only (cashier has no
Settings access); applying a code at POS needs no PIN because every
guard is in `couponCheck()`. Frontend otherwise unchanged; all data
still flows through the DataLayer boundary.

## Purchase orders + supplier payments

`state.purchaseOrders[]`: `{id:'PO-<BRANCH>-<seq>',supplierId,
supplierName,items:[{productId,nameBn,nameEn,qty,cost,receivedQty}],
total,receivedValue,status:open|partial|received|cancelled,date,
expectedDate,note,receipts:[{date,productId,qty,cost,value,expiry}]}`;
`state.poSeq` counter; `state.supplierPayments[]`:
`{date,supplierId,supplierName,amount,method,txnId,note,dueAfter}`;
supplier record gains `ledger[]` payment rows. Older state/backups
migrate to `[]`/`0`; both collections are in backup counts + restore
defaults. Pure logic: `poNumber()`, `makePurchaseOrder()` (supplier +
≥1 line, no duplicate product lines, qty>0, cost≥0; creating a PO
moves neither stock nor supplier due), `poStatus()` (derived from
received vs ordered, cancelled sticky), `receivePurchaseOrder()`
(immutable; partial receipts allowed, over-receipt / cancelled /
fully-received / zero-qty refused; returns `stockAdds` +
`receivedValue`), `cancelPurchaseOrder()` (only before any receipt),
`supplierPaymentCheck()`/`applySupplierPayment()` (amount>0 and ≤ due,
txn ID required for bKash/Nagad/card/bank, duplicate txn refused
against supplier payments + POS sale txn IDs). UI (Purchase screen):
multi-line PO builder, per-line receive quantities + batch expiry —
receiving adds stock/batch, writes a linked `purchases[]` row
(`poId`, paid 0) and increases supplier due by `receivedValue` only
then; overdue open/partial POs are flagged. Events `PO_CREATED`
(full PO), `PO_RECEIVED` (`{supplierId,receivedValue,status,
receipts}`), `PO_CANCELLED`, `SUPPLIER_PAYMENT` (full payment) plus
the existing per-batch `PURCHASE_RECEIVED`, and audit
`po_created`/`po_received`/`po_cancelled`/`supplier_payment` — a
future server/membership backend can enforce PO approval and replay
receipts/payments idempotently per PO id / txn ID. Reports show
open/partial PO count, outstanding PO value, total supplier due and
total supplier payments. Also fixed: demo coupons now seed when
`state.coupons` is absent (pre-coupon saved state), not only on fresh
install; an owner-emptied coupon list stays empty. Frontend
otherwise unchanged; all data still flows through the DataLayer
boundary.

## Inventory hub + label wizard (run73)
Inventory screen: 7 task buttons (`data-invpanel`) toggle one panel at
a time (`showInvPanel`, bodies `data-invpanel-body`: stock/label/add/
count/price/reorder/transfer); all panels and logic kept. Label wizard
steps reuse the existing ids (`lbl-product/qty/size/shop/price/print/
add/clear/generate/queue`) plus `lbl-search` tap-list, qty stepper +
quick chips, size cards mirroring the hidden `lbl-size` select, and a
`lbl-summary` line. Pure helpers `labelSearch(products,q,limit)` and
`clampLabelQty(v)` are exported for tests; generate button shows only
when the barcode is missing/duplicated. No data/event changes.

## Barcode labels

No new collections. Pure logic in `app.js`: `encodeCode128()` (own
Code 128 encoder, subset B/C switching for digit runs, mod-103
checksum, stop pattern; 1-48 printable ASCII), `barcodeSvg()`
(inline SVG bars with 10-module quiet zones — no external library,
works offline), `ean13CheckDigit()` / `isValidEan13()`,
`makeInternalBarcode(existingCodes, startSeq)` (unique internal
13-digit code, `880` + 9-digit sequence + EAN-13 check digit — an
in-store code, not a GS1-registered GTIN), `LABEL_SIZES`
(roll50 50x25mm, roll38 38x25mm, roll60 60x40mm, a4 3x7 sheet),
`labelPlan(items, sizeKey)` (qty 1-500 per product, max 1000 labels
per print, page count), `duplicateBarcodes(products)`. UI
(Inventory): label panel with product/qty/size, shop-name and price
toggles, live preview, multi-product queue, print window with
`@page` size per label stock; per-row 🏷 Label button pre-fills qty
from stock. Generating a code for a product without one (or fixing
a duplicate) assigns an internal barcode, emits
`PRODUCT_BARCODE_GENERATED` `{productId,barcode,previousBarcode}`
and audits `barcode_generated`; printing emits `LABELS_PRINTED`
`{size,total,items:[{productId,barcode,qty}]}` and audits
`labels_printed`. Add-product now refuses a duplicate barcode and
auto-generates a valid internal EAN-13 when the field is blank
(previously a timestamp code with an unchecked final digit).
Printing moves no stock or money. A future server can enforce
barcode uniqueness per tenant and sync `PRODUCT_BARCODE_GENERATED`
like other master-data events. Frontend otherwise unchanged; data
still flows through the DataLayer boundary.

## Accounts day-book

No new collections. Pure logic in `app.js`: `buildDayBook(data, from, to)`
(reads `sales` payments split by method, `returns`, customer `ledger`
`payment` rows, `purchases` paid/due split, `supplierPayments`,
`cashMovements`; range inclusive, swapped bounds normalised, quotations
excluded) and `dayBookCsv(book)`. Money-in/out/net count only real
payment methods; non-cash legs (`baki_given`, `loyalty_redeemed`,
`baki_adjust`, `supplier_due_added`) carry `nonCash:true` and are excluded
from `byMethod` and the money totals, so each method row reconciles
against the physical drawer / mobile-banking balance. Legacy rows
without a method: baki-collection ledger rows default to `cash`
(pre-method UI was cash-only), purchase `paid` without `paidMethod`
reports under method `paid` — never silently reclassified as cash.
Schema additions: customer ledger payment rows may carry
`method`/`at`; `purchases[]` rows may carry `paidMethod`/`at`. New sync
event `BAKI_PAYMENT` `{customerId,amount,method,balance}` (baki
collection previously emitted no event — a future server/HQ rollup
should apply it as a receivable decrement keyed by customer, idempotent
per event UUID like every BranchLedger event) and audit
`daybook_export`. Drawer expected-cash now counts only cash-method baki
collections. A server/membership backend should compute the identical
book from its event log (same classification rules) rather than storing
a second ledger; the frontend panel only renders `buildDayBook` output.

## Stock count & write-off

New collection `stockAdjustments[]` + counter `adjSeq` (seeded/migrated,
carried in backup counts/restore). Pure logic in `app.js`:
`stockAdjustmentNumber(branchId, seq)` → `ADJ-<BRANCH>-000001`;
`makeStockAdjustment(input, product, branchId, seq, dateStr)` — never
mutates the input product, returns `{ok, errors, adjustment, product}`
for the caller to swap in via DataLayer. Modes: `writeoff`
(reason `expired|damaged|lost`, qty > 0 and ≤ stock, note mandatory for
`lost`, FEFO batch deduction with `allocations` + `batchShortage` if
batches sum below stock) and `count` (countedQty ≥ 0; variance < 0 →
`count_short` FEFO out, > 0 → `count_over` into a new batch
`<ADJ-id>-B` dated by the given expiry or the latest existing batch —
refused if neither exists, = 0 → `verified` no-move record; note
mandatory on any variance). Adjustment record: `id, date, at, by, mode,
reason, productId, nameBn/En, systemQty, countedQty, writeOffQty, delta,
stockAfter, unitCost, valueDelta, loss, gain, note, allocations,
batchAdded, batchShortage` — valued at product cost.
`summarizeStockAdjustments(list, from, to)` aggregates write-off loss,
count-short loss, count-over gain, verified counts and per-reason
totals. Sync: emits the pre-existing `STOCK_ADJUSTED` event
`{productId, delta, reason, mode, adjustmentId, systemQty, stockAfter,
unitCost, valueDelta, note}` — already applied by `replayEvents` and the
Apps Script stock derivation, so no server change was needed; the +1/−1
manual adjust buttons now emit the same event (previously silent).
Day-book: `buildDayBook` adds `stock_loss`/`stock_gain` non-cash entries
and `totals.stockLoss/stockGain` (excluded from money in/out and
by-method, included in CSV totals). Audit actions `stock_<reason>`.
Manager/owner only (Inventory screen RBAC + `requirePin`). A future
server should enforce the same reason/note rules and treat
`STOCK_ADJUSTED` as the stock-delta source of truth, keyed idempotent
per event UUID; cycle-count scheduling/reminders are a server-side
addition, the adjustment contract does not change.

## Units & weighing

Product field `unit` ∈ `pcs|kg|litre|dozen|packet|box|metre`
(`UNITS` registry in `app.js`; `normalizeUnit` maps aliases
`l/liter→litre`, `dz→dozen`, `pkt→packet`, unknown→`pcs`). Price,
wholesale, cost, stock, batch qty and `lowAt` are all **per unit**;
fractional units (`kg`, `litre`, `dozen`, `metre`) accept quantities
to 3 decimals (gram/ml precision), whole units (`pcs`, `packet`,
`box`) reject fractions. Pure helpers: `validateQtyForUnit(qty, unit)`,
`qtyForAmount(pricePerUnit, amount)` (taka → weight, qty rounded to
3dp, total re-derived from the rounded qty so bill and stock agree),
`fmtQty(qty, unit, lang)` (`0.5 কেজি (500 গ্রাম)`), `quickWeights(unit)`
(cart chips), `lineSync(line, field, value, unit)` — for fractional
units the line-total field edits **quantity** at a fixed rate, for
packed goods it edits price as before. Cart lines and therefore sale/
quotation items carry `unit`; checkout re-validates every line against
its unit and stock before saving, so `SALE_CREATED` payloads are
self-describing for HQ/server replay (no schema change — quantities
were already numeric; FEFO, transfers, PO receiving, stock adjustments
and returns all operate on the same fractional numbers). Catalog pull
carries `unit` (version-guarded like price; local stock untouched).
Migration: saved products without `unit` become `pcs`, stock rounded
to 3dp. Backup/restore carry `unit` inside product rows unchanged.
Server migration: store `unit` on the product row and validate
quantities with the same `validateQtyForUnit` rules server-side;
membership/branch pricing stays per-unit.

## Expense heads (খরচের খাত)

Collections: `expenses[]`, `recurringExpenses[]`, `expenseSeq`,
`settings.expenseBudgets{head: amount}`. Voucher id
`EXP-<branch>-<seq>` (`expenseNumber`). Heads registry
`EXPENSE_HEADS`: `rent|salary|utilities|internet|transport|repair|
marketing|licence|other`. Pure helpers: `makeExpense(input, branchId,
seq, date, existingTxnIds)` — payee required, amount > 0, method
`cash|bkash|nagad|bank|card`, txn ID required + duplicate-blocked
(case-insensitive, checked against sale/supplier/expense txns) for
non-cash, note required for `other`, valid `YYYY-MM-DD` date;
`voidExpense(expense, reason, date)` — soft void with reason, never
delete, double-void refused, input untouched;
`summarizeExpenses(expenses, from, to, budgets)` — per-head totals,
budget/remaining/usedPct/overBudget, voided excluded but reported;
`makeRecurringExpense(input, id)` — dueDay clamped 1–28 so every
month has that date; `recurringDue(templates, expenses, month,
today)` — paid when a non-void expense carries `recurringId` in that
month, else overdue/due/upcoming. UI gates: amount > ৳5,000 and void
need `requirePin` (manager/owner). Integration: cash expenses feed
`drawerExpected({cashExpenses})` (expected drawer cash and Z report);
`buildDayBook` adds `expense` entries + `totals.expenses` (voided
excluded) and the CSV totals row carries `expenses`. Petty cash stays
separate — recording the same taka in both double-counts, the UI and
user manual say so. Sync events: `EXPENSE_RECORDED` (full voucher),
`EXPENSE_VOIDED {id, amount, head, reason}`,
`RECURRING_EXPENSE_CREATED` (template) — append-only like every other
event, idempotent per UUID, so HQ rollup can sum expenses per
branch/head/month from the event log. Backup counts/restore carry
`expenses` + `recurringExpenses` + `expenseSeq` + budgets. Server
migration: `expenses` table keyed by voucher id + branch, same
validation server-side; recurring templates become a scheduler that
creates due reminders (and optionally draft vouchers) — the voucher
contract does not change. Salary/rent are operating expenses, not
VAT/Mushak sales documents; keep paper vouchers for audit.

## Customer / supplier statements (হিসাব বিবরণী)

Read-only reporting over existing records — no new collections, no
sync events (printing moves no money; UI writes only an audit entry
`statement_printed` / `statement_csv`). Pure builders in `app.js`:
`buildCustomerStatement(customer, sales, from, to)` — entries from
`customer.ledger` (`baki` = debit, `payment`/`return` = credit),
plus period sales summary (invoices, total, paid non-baki/loyalty,
baki) from `sales[]`; `buildSupplierStatement(supplier, purchases,
supplierPayments, from, to)` — debit = purchase due-added
(`qty×cost − paid`, matched by `supplierName`, PO receipts included
via their purchase records), paid-at-once purchases appear as info
lines, credit = `supplierPayments` by `supplierId` with txn ID.
Reconciliation contract: `opening = currentBalance/due − net(debit−
credit from `from` onward)`, so pre-system opening baki/due lands in
the opening line and `closing` always equals the live balance when
`to` is today/empty — the paper can never disagree with the screen.
Ranges are inclusive, swapped from/to is normalised, empty = all
history. `statementCsv(stmt)` emits opening/entries/totals/closing
with RFC-style quoting. Print is an A4 window (shop header + logo,
running balance, amount in Bangla words, signature lines) reusing
the receipt print path. Server migration: same builders run over
`ledger_entries` / `purchases` / `supplier_payments` tables, or the
server returns the identical statement shape from
`GET /customers/:id/statement?from&to` — frontend print/CSV unchanged.
Note: purchase rows match suppliers by name (legacy shape); a server
schema should carry `supplierId` on purchases and the builder then
matches on id.

## Reorder planning (velocity-based replenishment)

Pure, deterministic planning over existing collections — no new
collections, no sync schema change. Product master gains optional
fields `supplierId` (preferred supplier), `parLevel` (target stock),
`leadDays`, `packSize` (order multiple); defaults when absent:
`parLevel = lowAt*3`, `leadDays = 2`, `packSize = 1` (`reorderCfg`).
Saved products are migrated to explicit values on load; HQ catalog
pull carries the four fields when present (stock still untouched);
backup already carries whole products, so they ride along.

Contract (`app.js` pure layer, all inputs untouched):
`salesVelocity(sales, returns, windowDays, today)` — net sold qty
per product inside the inclusive window ending `today`, returns
subtracted, quotations excluded, clamped at 0, `perDay = net/window`.
`onOrderQty(purchaseOrders)` — remaining qty (`qty − receivedQty`)
on non-cancelled POs. `reorderPlan(products, sales, returns, pos,
{windowDays, coverDays, today})` per product:
`reorderPoint = max(lowAt, perDay×leadDays)`,
`target = max(parLevel, perDay×coverDays)`,
`suggested = ceil((target − onHand − onOrder)/packSize)×packSize`
(never negative), `daysCover = onHand/perDay` (null when no sales),
status `out|critical|low|dead|overstock|ok` (critical = shelf
empties within lead time; dead = stock above target with zero
velocity — never suggested), rows sorted urgent-first.
`reorderGroups(rows, suppliers)` groups suggested lines by preferred
supplier with estimated cost; `reorderCsv(rows)` exports the plan.

UI (Purchase screen): window/cover selectors, editable suggested
qty, one-tap PO per supplier via the existing `makePurchaseOrder`
(expected date = today + max lead days, note marks reorder origin,
`PO_CREATED` event + `reorder_po_created` audit). Stock and supplier
due still move only on PO receive — the plan itself writes nothing.
Server migration: same pure functions run over `products` / `sales`
/ `returns` / `purchase_orders` tables, or the server returns the
identical row shape from `GET /reorder-plan?window&cover` — frontend
unchanged. A server can also schedule the plan (e.g. nightly draft
POs) because it is side-effect free.
Existing products are edited in Inventory → Reorder Settings
(`PRODUCT_REORDER_UPDATED` event + audit); without a preferred
supplier a suggested line groups under "No supplier set" and no PO
button is offered, by design.

## Named hold / park contract (2026-12-26)

Device-local working state, deliberately **not** a sync event:
parking moves no stock or money, and syncing a draft cart to HQ
would double-count when the sale later syncs as `SALE_CREATED`.
Holds live in `state.holds[]` (+ `state.holdSeq`), ride along in
backup/restore (counted in `backupCounts`), and are audit-logged
locally (`hold_parked` / `hold_recalled` / `hold_merged` /
`hold_deleted`, actor from RBAC session).

Shape: `{id: HOLD-<branch>-<seq4>, name (unique among active
holds, case-insensitive), note, customerId/Name/Phone, cart[]
(deep copy), discount %, couponCode, quotation, total snapshot,
itemCount, lineCount, heldBy, branchId, deviceId, heldAt}`.
Legacy holds (`{cart, discount}` only) migrate via `migrateHold`
on load and on restore; unknown age shows as such, never faked.

Pure contract (`app.js`, inputs untouched): `makeHold(input,
existing, seq, at)` validates non-empty cart / name length /
duplicate active name and defaults the name to the customer;
`holdAge` → fresh <4h, stale ≥4h, expired ≥24h; `holdSummary`
count/value/stale/expired; `searchHolds` oldest-first over
id/name/note/customer/phone/heldBy; `mergeCartLines` merges same
product+price+unit only (price overrides stay separate lines);
`holdRecallCheck(hold, products)` warns on missing product,
stock below held qty (skipped for quotation holds) and price
drift — recall keeps held prices, checkout guards still apply.

UI: POS hold name/note fields, search, card list with Recall
(swap: a non-empty current cart auto-parks as "<customer>
(swap)" — recall never destroys work), Merge into current cart
(current customer/discount/coupon win), PIN-gated delete;
dashboard Held carts card. Server migration: the same shape maps
to a `holds` table keyed by id with branch/device columns —
`POST /holds`, `GET /holds?branch=`, `DELETE /holds/:id` behind
membership auth lets counters share parked carts; screens and
pure functions stay unchanged, only the DataLayer adapter moves.

## Baki aging + reminder drafts (2026-12-26)

Read-mostly analytics over the existing customer ledger — no new
collection, no sync event, no money movement. Customer records gain
one optional field: `reminders[]` (`{date, at, channel:
whatsapp_opened|sms_copied, amount, by}`), migrated to `[]` on load
and carried inside whole-customer backup. The channel names are
deliberately honest: the app opens a `wa.me` link / copies SMS text,
it never sends, so nothing is ever logged as "sent".

Pure contract (`app.js`, inputs untouched, `today` injected):
`bakiAging(customer, today)` FIFO-allocates payment/return credits
against oldest `baki` tranches, buckets remaining into
`d0_7|d8_30|d31_60|d61_90|d90p|unknown`, and always reconciles to
the live balance (balance above ledger → undated unknown tranche;
ledger above balance → oldest trimmed as assumed paid). Returns
oldest date/days, last payment, over-limit + utilisation, status
`none|recent|due|overdue|critical` (critical = >60d or over limit),
canonical phone, last reminder + `reminderTooSoon` (<3 days, a
warning, never a block). `bakiAgingSummary(customers, today)` totals
+ buckets, rows oldest-first, balance>0 only.
`bakiReminder(customer, shopName, today)` guards balance>0 and a
valid BD mobile (`normalizeBdPhone`), then returns polite Bangla
WhatsApp text, a shorter SMS text, and
`https://wa.me/8801XXXXXXXXX?text=…` — no shop payment number is
invented in the message. `bakiAgingCsv(customers, today)` exports
the aging table.

UI: Customers screen summary panel (bucket chips, status filter,
CSV), per-row oldest-baki badge / last payment / last reminder,
WhatsApp anchor (`target=_blank rel=noopener`) + SMS copy +
message preview `<details>`; dashboard overdue (30d+) card.
Reminder open/copy writes `reminders[]` + audit
(`baki_reminder_whatsapp_opened` / `baki_reminder_sms_copied`)
through the normal `save()`/DataLayer path.

Server migration: same pure functions over `customers` +
`customer_ledger` tables, or `GET /baki-aging` returning the
identical row shape; a future server-side WhatsApp/SMS gateway
would add a real `sent` channel with provider message IDs and
consent/opt-out handling — until then drafts stay human-sent.

## ABC / dead-stock analysis (2026-12-26)

Read-only analytics over existing `products` / `sales` / `returns` —
no new collection, no sync event, no stock/money movement.

Pure contract (`app.js`, inputs untouched, `today` + window injected):
`abcAnalysis(products, sales, returns, {windowDays=90 (1–365),
deadDays=60, today})` aggregates per product over the window:
net revenue = Σ line price×qty × (1 − discountPct) − coupon allocated
pro-rata by line value − returns refunded in window (`refund` field,
fallback `unitPrice×qty`); quotations excluded; `lastSaleDate` scans
all history (not just the window) so dead detection is honest.
Rows sort revenue-desc; class by cumulative share **before** the row
(A <80%, B <95%, else C; zero revenue always C — so a single product
earning >80% is still A). Status: `dead` (stock>0 and never sold or
≥deadDays since last sale), `slow` (daysCover>90 at window velocity),
`out` (stock≤0 with sales), `empty`, else `ok`. Each row carries
soldQty, revenue, share/cumulative %, est. profit + margin % (line
cost), stock, `capitalLocked` (stock×cost), perDay, daysCover,
daysSinceSale, sellThrough % and an `action`
(`protect|watch|review|clearance|stop-reorder|restock-now`).
Summary: class counts/revenue/share, dead/slow rows (dead sorted by
capital locked desc), dead capital + its % of total stock value.
`abcCsv(analysis)` exports the full table.

UI: Reports panel (window 30/60/90/180, class/status filter, top-60
table, CSV button, audit `abc_csv`) + dashboard dead-stock card.

Server migration: same pure function over `products` + `sale_lines` +
`return_lines`, or `GET /reports/abc?windowDays=90` returning the
identical shape; class thresholds (80/95) and deadDays become shop
settings server-side. Note the honest limit: margin uses recorded
line cost, and revenue is VAT-inclusive like the rest of the app.

## Gift cards / store credit (2026-12-26)

New collection `giftCards` + `giftSeq` (seed: one demo card
`GC-MAIN-000001-DEMO`, balance ৳650; existing saved state migrates to
`[]` so no fake liability appears). Backup counts/restore carry both.

Pure contract (`app.js`): `makeGiftCard(input, cards, seq, branchId,
date, existingTxnIds)` — amount ৳50–1,00,000, method
cash/bkash/nagad/card/store-credit (Txn ID required + duplicate-checked
for bkash/nagad/card, exempt for cash/store-credit), expiry 1–36
months (month-end clamped by `giftExpiryDate`); code
`GC-<BRANCH>-<seq6>-<check4>` where check4 is FNV-1a of
code|amount|date, so codes are branch-unique and guess-resistant
enough for a counter (server must still rate-limit lookups).
`giftCardStatus` → active/partial/exhausted/expired/void (expiry is
end-of-day inclusive). `giftRedeemCheck(card, amount, total, today)`
refuses unknown/void/expired/exhausted, amount > balance and
amount > bill (no cash back). `applyGiftRedeem` / `voidGiftCard`
(reason mandatory) are immutable and append to `card.ledger`
(issue/redeem/void). `giftSummary` = outstanding liability
(active+partial balances), issued, redeemed (amount − balance),
expired/voided unspent, expiring-within-30-days. `giftCsv` exports.

Accounting: issuing a purchased card is a **liability, never
revenue** — day-book books money-in under `gift_issued` by method
(sales total untouched), redemption is a non-cash leg
(`gift_redeemed`, sale payment method `giftcard`, code in `txnId`),
store-credit returns book once on the return leg
(`store_credit_issued`, method `store-credit` on the card is skipped
in the issue loop), voids are non-cash `gift_voided`. Cash-issued
cards add to expected drawer cash (`drawerExpected.giftCash`, shift
close + Z). Checkout enforces exact-balance payment when a gift card
is used (change must be 0) and `existingTxnIds` excludes
giftcard/loyalty/baki legs (a card code legitimately repeats across
sales) while including gift-issue and expense Txn IDs.

Events: `GIFT_CARD_ISSUED` (full card), `GIFT_CARD_REDEEMED`
(code/invoice/amount/balanceAfter), `GIFT_CARD_VOIDED`
(code/balance/reason); audit `gift_issued/gift_redeemed/gift_void/
gift_printed/gift_csv`. Return flow: refund method `store-credit`
issues a 12-month card linked by `sourceInvoice`, code stored on the
return record as `giftCode`.

Server migration: `gift_cards` table (code PK, branch, amount,
balance, method, txn_id unique where present, buyer/recipient/phone,
issued/expiry, void fields) + `gift_card_ledger`; redeem must be a
single conditional UPDATE (`balance >= amount AND expiry >= today
AND NOT voided`) inside the sale transaction to stop double-spend
across counters — the local-first client cannot guarantee that
across devices, which is the main reason to move this collection
server-side first. Breakage (expired unspent) recognition is a
shop-policy/accounting decision; the app only reports it.

## Supplier purchase return / debit note (2026-12-26)

New collection `purchaseReturns` + `prtSeq` (seed `[]`/`0`; existing
saved state migrates to both, so no fake debit notes or credit
appear). Suppliers gain `creditBalance` (default `0`, migrated on
load and on backup restore). Backup counts/restore carry
`purchaseReturns`/`prtSeq`; a non-array `purchaseReturns` in a backup
fails validation.

Pure contract (`app.js`): `purchaseReturnNumber(branchId, seq)` →
`PRT-<BRANCH>-000001`. `PURCHASE_RETURN_REASONS` =
damaged/expired/wrong_item/short_delivery/quality/other with Bangla +
English labels (`purchaseReturnReasonLabel`). `makePurchaseReturn(
input, supplier, product, branchId, seq, date)` validates supplier +
product present, `0 < qty <= product.stock`, unit cost `>= 0`
(default `product.cost` when omitted), reason in the list, settlement
in `due_adjust|cash|bkash|nagad|bank`, Txn ID required for
bkash/nagad/bank refunds; returns `{ok, errors, record, stockOut,
dueReduced, creditAdded, refundAmount}`. Settlement maths, value =
qty × unit cost: `due_adjust` → `dueReduced = min(value, supplier.
due)`, `creditAdded = value - dueReduced`, refund 0; cash/bkash/
nagad/bank → `refundAmount = value`, due/credit untouched. The record
carries supplier/product ids + names, qty/unit, unitCost, value,
reason, settlement, txnId, note and due/credit before-after.
`applyPurchaseReturnToSupplier(supplier, record)` is immutable: due
falls by `dueReduced`, `creditBalance` rises by `creditAdded`, a
`purchase_return` ledger entry (ref = PRT id) is appended.
`summarizePurchaseReturns` totals count/qty/value/dueReduced/
creditAdded/refundAmount by reason and settlement;
`purchaseReturnCsv` exports.

Credit semantics: `creditBalance` is money the supplier owes the
shop, spendable only against future purchases from that same
supplier — never cash, never transferable. `applySupplierCredit(
supplier, amountDue, date)` is pure and returns `{supplier,
creditUsed, dueAdded, creditAfter, dueAfter}`: credit is consumed
first (`creditUsed = min(creditBalance, amountDue)`), due grows only
by the remainder, a `credit_applied` ledger entry is appended when
credit is used. Both due-adding paths call it — direct purchase and
PO receive — and stamp `creditUsed` on each purchase record (PO:
allocated across receipt lines in order) so day-book and statement
can show the true due added. UI: Purchase-screen debit-note panel,
FEFO batch deduction with empty batches removed, supervisor PIN when
value > ৳5,000, supplier credit shown in the due table.

Accounting: day-book books `due_adjust` as a non-cash
`purchase_return_due` leg (out = value, mirroring `baki_adjust`),
refunds as money-in `purchase_return_refund` by settlement method
with Txn ID, and credit consumption as non-cash
`supplier_credit_used`; totals `purchaseReturns`,
`purchaseReturnCredit`, `purchaseReturnRefund`, `supplierCreditUsed`
(also in the CSV totals row). Cash refunds add to expected drawer
cash (`drawerExpected.purchaseReturnCash`). `buildSupplierStatement(
..., purchaseReturns)` takes the returns as an optional last
parameter (omitted = old behaviour): due_adjust rows credit the
balance by `dueReduced` with the credit note in label/info, refund
rows are info-only and never cut due; purchase rows debit due net of
`creditUsed`; the statement also returns `creditBalance` and still
reconciles opening → closing to live due.

Event: `PURCHASE_RETURNED` (entity id = PRT id, payload = full
record); audit `purchase_return` / `purchase_return_csv`. Server
migration: `purchase_returns` table (PRT id PK, branch, supplier,
product, qty, unit_cost, value, reason, settlement, txn_id,
due_reduced, credit_added, refund_amount) + `suppliers.
credit_balance`. The server must **re-validate stock and supplier
due at apply time** (the client's qty/due snapshot may be stale
across counters), apply stock-out + due/credit/refund in one
transaction, and treat the **PRT id as the idempotency key** — a
replayed `PURCHASE_RETURNED` with an existing PRT id is acked, never
applied twice. Credit consumption likewise must be a conditional
update (`credit_balance >= creditUsed`) inside the purchase
transaction so two counters cannot spend the same credit.

## Price control + backup health contract (2026-12-26)

Collections: `priceChanges[]`, `priceSeq`. Pure API: `makePriceChange(
input, product, branchId, seq, date, by)` → `{ok, errors, record,
requiresPin}`; `applyPriceChange(product, record)` returns a copy
(original untouched) and stamps `lastPriceChangeAt/Id`;
`bulkPricePlan(products, {category, pct, roundTo})` is preview-only
(never mutates; pct −50…+100, roundTo ∈ {0,1,5,10});
`summarizePriceChanges`, `priceHistoryCsv`, `marginPct`,
`backupHealth(lastBackupAt, nowMs)`.

Rules: reason required (`supplier_cost|market|promotion|clearance|
correction|other`, note mandatory for `other`); no-change refused;
explicit wholesale > retail refused, but an implicit wholesale left
above a clearance retail price is capped to the new retail and the
cap is visible in the record (`oldWholesale → newWholesale`);
`requiresPin` when below cost, |price Δ| ≥ 10% or |cost Δ| ≥ 20%;
bulk apply always requires supervisor authorisation and writes one
PRC record per product sharing a `bulkId`. Record carries old/new
price/cost/wholesale, change %, margin before/after, stock at
change and retail/stock-cost value impact, so HQ can revalue
inventory without guessing. Event: `PRICE_CHANGED` (entity = PRC id,
payload = full record, one per product even in bulk); audit
`price_change` / `price_bulk` / `price_csv`. Backup counts/restore
carry `priceChanges`/`priceSeq`; pre-existing state migrates to an
empty history (never invented).

Server migration: `price_changes` table (PRC id PK, branch, product,
old/new price/cost/wholesale, reason, bulk_id, by, created_at) +
`products.last_price_change_id`. The server must re-validate against
its product master with an optimistic version check (a stale counter
must conflict, never overwrite a newer HQ price — same rule as
catalog sync), apply product update + PRC insert in one transaction,
and treat the PRC id as the idempotency key. Membership/role check:
only owner/manager roles may POST price changes; below-cost or
≥10% moves additionally require a supervisor credential server-side,
not just the client PIN prompt.

Backup health: `backupHealth` returns `never|ok|due (>24h)|overdue
(>72h)` with `ageHours`; dashboard card + Settings status render it,
export stamps `settings.lastBackupAt`. Server equivalent: a nightly
job alerting branches whose last successful backup/sync ack is
>24h old — the client rule and server rule intentionally match.

## Cashier / staff performance contract (2026-12-26)

Pure API: `parseStaffLabel(label)` → `{name, role, label, known}`
(parses the legacy `Name (owner|manager|cashier)` stamp; empty/`—`
is unknown and never attributed), `cashierPerformance(sales,
returns, audit, quotations, from, to)` → `{from, to, rows, totals}`
(range inclusive, reversed range swapped), `cashierCsv(report)`.
Read-only: no collection, event or money movement; audit
`cashier_csv` on export only.

Row per staff member (keyed by normalised name+role so legacy sales
without an id merge with new ones): invoices, gross, share %,
avg basket, active days, lines/invoice, discount + coupon discount
and discount rate % (of subtotal), baki given + share %, payment
split (cash/bKash/Nagad/card/baki/loyalty/giftcard/other),
cash vs digital collected, returns count/refunds/refund rate %,
net after returns, profit estimate + margin %, quotations +
conversion %, and audit counters `voidLines` / `priceOverrides` /
`pinFails` / `pinOks` / `loginFails`. Flags (`high-discount` >8%,
`high-baki` >35%, `high-returns` >5%, `many-voids`,
`price-overrides`, `pin-fails` ≥3) are review signals, not proof;
sales-based flags require ≥5 invoices. Unattributed audit rows
(`by` unknown) create no phantom staff row.

Attribution going forward: sales/quotations stamp `soldById`
alongside `soldBy`; returns stamp `processedBy`/`processedById`.
Legacy returns without `processedBy` are attributed to the original
invoice's seller and counted in `returnsAttributedToSeller` so a
consumer can tell recorded from inferred. Server migration: sales
and returns tables gain `sold_by_id` / `processed_by_id` FKs to
`users` (membership), the report becomes a grouped query over
`sales`/`returns`/`audit_log` with the same flag thresholds, and
role gating stays owner/manager (cashiers never see other staff's
numbers — the Reports screen is already manager/owner only).

## Day-end closing contract (2026-12-26)

Collections: `dayClosings[]`, `closingSeq`. Pure API:
`closingNumber(branchId, seq)` (`CLS-<BRANCH>-000001`),
`drawerForDate(data, date)` (date-scoped version of the shift
drawer formula — float + cash sales − cash refunds + baki cash
± petty − cash expenses + gift cash + supplier-return cash),
`dayEndSummary(data, date)` (day-book totals for one date +
drawer), `dayEndChecklist(data, date, nowMs)` →
`{date, items[], blockers[], warnings[], ready, summary}` where
each item is `{id, level: ok|warn|block, labelBn, detail, count,
amount, action}`, `makeDayEndClosing(data, input)` →
`{ok, errors, record, requiresPin, checklist, variance}`,
`dayClosingsCsv(records)`.

Checklist rules: blockers = expired batches with qty > 0,
held carts older than 1 day, sync dead-letters. Warnings =
shift still open (closing the day closes it), any held cart,
batches expiring ≤ 7 days, unsynced outbox, backup not fresh
(`backupHealth`), low stock, baki > 30 days or over limit,
recurring bills due/overdue, open/partial POs, date already
closed. Gift-card liability is reported as an `ok` info line.

Closing rules: date required and not in the future; counted
cash required (explicit 0 allowed, blank refused); warnings
must be acknowledged; blockers refuse unless
`overrideBlockers` + note; `requiresPin` when overriding
blockers, re-closing a date, or |variance| > ৳500 (note
mandatory in all three). The record snapshots summary, drawer,
checklist, counted/expected/variance, overridden blocker ids,
acknowledged warning ids, `pinReasons`, `supersedes` (previous
closing id for the same date, never edited/deleted),
`shiftWasOpen`, `closedBy`/`closedAt`. UI: Reports panel,
manager/owner only (Reports screen gating), supervisor PIN via
the existing `requirePin` flow when `requiresPin`; on success
the open shift is closed, event `DAY_CLOSED` (entity = CLS id,
payload = full record) is emitted and audit `day_closed` (CSV
export audits `day_closing_csv`). Backup counts/restore carry
`dayClosings`/`closingSeq`; pre-existing state migrates to an
empty history (never invented).

Server migration: `day_closings` table (CLS id PK = idempotency
key, branch, date, summary/checklist JSONB snapshot, counted,
expected, variance, overridden/acknowledged arrays,
supersedes FK, closed_by FK to users, closed_at) with a unique
partial index on the latest closing per (branch, date) — a
re-close inserts a new row, never updates. The server must
recompute the checklist/summary from its own tables at close
time and reject a client snapshot that disagrees beyond
rounding, enforce owner/manager role + supervisor credential
for override/re-close/large-variance server-side, and lock
sales dated on/before a closed date to manager-only backdating
(the client currently only records, it does not lock).

## Supplier price-list import contract (2026-12-26)

Purchase screen panel (`#spl-panel`): supplier select, CSV file
input + paste textarea, template download, Preview, Apply
(disabled until a valid preview). No new collection and no new
sync event type — the import rides the existing price-control
machinery. Frontend otherwise as-is; all logic is pure functions
in the data layer, exported via `Pure` for Node tests and a future
server.

CSV format: header row required, case-insensitive, normalised by
stripping non-alphanumerics and mapped through
`SUPPLIER_PRICE_ALIASES` (`barcode|ean|sku|code`,
`name|product|productname|nameen|namebn|item`,
`cost|unitcost|purchaseprice|buyingprice|rate|supplierprice`,
`price|retail|retailprice|sellingprice|mrp|saleprice`,
`wholesale|wholesaleprice|tradeprice`,
`packsize|pack|packqty|cartonsize|caseqty`). Extra columns are
ignored; quoted fields (embedded commas/quotes/newlines), BOM,
CRLF and blank lines are tolerated by `parseCsvRecords`.
`cost` is required > 0; `price`/`wholesale`/`packSize` optional
> 0 when present; each row needs a barcode or a name. Numbers may
carry `৳`/thousand separators. `parseSupplierPriceList(text)`
returns `{ok, errors, rows:[{line,barcode,name,cost,price,
wholesale,packSize,errors}]}` — `ok:false` only for structural
problems (empty file, missing cost column, missing barcode+name
columns); row-level problems stay on the row.

`planSupplierPriceImport(rows, products)` matches barcode first
(exact trimmed), then exact trimmed case-insensitive name against
`nameEn`/`nameBn`. Row statuses: `ready`, `unmatched`,
`duplicate` (same product already claimed by an earlier ready row
— later row never applies), `ambiguous` (name hits 2+ products),
`invalid` (parse errors, non-positive numbers, wholesale above
the effective retail price). Ready rows carry `oldCost/newCost/
costChangePct`, `effectivePrice` (row price or current price),
`marginWarning` (new cost ≥ effective price), `unchanged`, and
`requiresPin` (margin warning, ≥10% price move or ≥20% cost
move — same thresholds as single price changes). Summary counts
plus `summary.requiresPin` drive the UI; preview HTML escapes
all CSV text via `esc()`.

`applySupplierPriceImport(plan, products, opts)` is pure (inputs
never mutated) and applies only `ready` rows: updates `cost`,
optional `price`/`wholesale`/`packSize`, and the preferred
supplier field `supplierId` when `opts.supplierId` is given.
Stock, batches, supplier due and credit are never touched. A row
whose price/cost/wholesale actually changes goes through
`makePriceChange` + `applyPriceChange`, producing a
`PRC-<branch>-<seq>` record with reason `supplier_price_list`
(added to `PRICE_CHANGE_REASONS`), `bulkId` = the import id
(`SPL-YYYYMMDD-<firstSeq>`), and a note naming the supplier and
CSV line; pack/supplier-only changes apply without a PRC record,
fully unchanged rows are skipped. Returns `{products, records,
applied, appliedCount, skipped, warnings, importId, nextSeq}`.
The UI then emits one `PRICE_CHANGED` event per record (entity =
PRC id, payload = record — already replayed by client + Apps
Script, no server change), audits `supplier_price_import`, and
requires the supervisor PIN once when `summary.requiresPin`.
The preview is bound to the exact supplier + CSV text previewed;
editing either invalidates it (`splPlanKey`), so a stale preview
cannot apply.

Server migration: `POST /supplier-price-lists` accepting the raw
CSV + supplier id; the server runs the same parse/plan, returns
the plan for confirmation, then applies in one transaction
writing `price_changes` rows (reason `supplier_price_list`,
import id as batch key = idempotency key) and updating
`products.cost/price/wholesale/pack_size/supplier_id`. Reject
apply if the product set changed since preview (plan hash /
row versions), enforce manager role for `requiresPin` batches
server-side, and never let the import touch stock or payable
ledgers.


## Customer insights / top customers + purchase history

Read-only aggregation over `sales` + `returns` (quotations
excluded); no new collection, no sync event, nothing to back up.
Pure functions in `app.js`, exported via `POSLogic`:

- `customerInsights(customers, sales, returns, opts)` with
  `opts = {from, to, today, sort, segment, query, limit}`.
  Returns `{from, to, today, rows, allRows, totals}`. One row per
  named customer (including zero-purchase customers) plus a single
  walk-in bucket (`customerId: '__walkin__'`, `walkIn: true`) that
  also absorbs sales whose `customerId` matches no customer —
  unknown sales are never credited to a named customer. Returns
  attribute by `customerId`, falling back to the original sale's
  customer via invoice. Row fields: `invoices, gross, discount,
  couponDiscount, profit, lines, qty, activeDayCount, firstDate,
  lastDate, daysSinceLast, payments{cash,bkash,nagad,card,baki,
  loyalty,giftcard,other}, bakiInvoices, bakiSharePct,
  returnsCount, refunds, refundRatePct, netAfterReturns,
  avgBasket, linesPerInvoice, sharePct` (of total net),
  `currentDue, limit, points` (live customer fields, not windowed),
  `topProducts` (top 5 by line revenue: productId, name, qty,
  revenue, times), `segment`, `segmentLabel`.
  `totals = {invoices, gross, refunds, netAfterReturns, namedNet,
  walkInNet, customers, buyers, segments{...counts}}`.
  Sorts: `net` (default), `invoices`, `basket`, `recent`.
- Segments (`customerSegment(row, today)`, thresholds are product
  rules, keep server identical): `champion` ≥10 invoices +
  net ≥ ৳50,000 + last ≤30d; `loyal` ≥5 + last ≤60d; `at-risk`
  ≥3 + last >60d; `dormant` last >90d; `new` ≤2 invoices + first
  ≤30d ago; `regular` otherwise; `no-purchase` 0 invoices;
  `walk-in` for the bucket. Labels in `CUSTOMER_SEGMENTS`.
- `customerHistory(customerId, sales, returns, {from,to,limit})`
  → `{entries, summary}`; entries newest-first, sales positive
  with items + payment split, returns negative with method;
  summary `{invoices, gross, refunds, netAfterReturns, avgBasket}`.
- `customerInsightsCsv(report)` — quoted CSV of `report.rows`.

Server migration: `GET /customers/insights?from&to&sort&segment`
and `GET /customers/:id/history` running the same aggregation in
SQL (`GROUP BY customer_id`, returns netted, walk-in = NULL
customer). Segment thresholds belong in one shared config so
client and server never disagree; if thresholds become
shop-configurable, store them in settings and pass through `opts`.

## Period lock / backdating guard (2026-12-26, run 33)

Pure functions in `app.js` (exported via `Pure`):

- `latestClosedDate(closings)` → `{date, closingId}` — max closed
  date; on tie (re-close) the record with the latest `closedAt`
  wins. Invalid dates ignored; empty → `{date:'',closingId:''}`.
- `closedDateLock(closings, date)` → `{locked, date,
  latestClosedDate, closingId, requiresPin, requiresReason,
  labelBn, labelEn}`. Locked iff a valid entry date is
  `<= latestClosedDate`. No closings → everything open.
- `makeLockOverride(closings, {date, action, reason, by,
  branchId, nowMs})` → `{ok, errors, record, lock}`; record
  `{id:'LKO-<BRANCH>-<base36 time>', date, closingId, action,
  reason, by, at}`. Reason must be ≥4 chars; open dates refuse
  an override (no paper trail needed where there is no lock).
- `pendingReclose(closings, overrides)` → per-date
  `{date, overrides, actions[], lastAt, closingId}` for
  overrides not yet superseded by a closing with a later
  `closedAt` for that date.
- `lockOverridesCsv(records)` — quoted CSV export.

UI enforcement: `guardClosedDate(date, action, {pinAlready})`
in the browser layer — prompt for reason, supervisor PIN via
`requirePin` (manager/owner role auto-authorised, cashier needs
typed PIN), then unshift into `state.lockOverrides`, emit
`LOCK_OVERRIDE` sync event, audit `lock_override`. Wired into
checkout (sale only, quotation exempt), sales return, expense
create/void (voucher date), purchase, supplier payment,
purchase return, baki receive, petty cash, gift-card issue and
stock adjustment — always after other validation, before any
mutation, so a cancelled override changes nothing.
`state.lockOverrides` seeds/migrates to `[]` (never invented).

Server migration: enforce server-side on every ledger write —
reject `entry_date <= (SELECT MAX(date) FROM day_closings)`
unless the request carries an override reason + manager
credential; store the override row in `lock_overrides` and flag
the closing `needs_reclose` until superseded. Client guard is
UX only; the database rule is the real lock. Membership plans
can gate who may override (owner-only on higher tiers).

## Membership / plan scaffold contract (2026-12-26 mega)

Frontend unchanged in shape; this is the data contract the future
server/database + bKash/Nagad billing enforces. Prices are
PROPOSED demo figures (owner has not finalised): basic ৳500/mo,
pro ৳1,200/mo, enterprise ৳2,500/mo, yearly = 10× monthly
(2 months free). Enforcement defaults OFF — nothing is blocked
in the demo; existing shops migrate to enterprise/trial.

State: `state.plan = {tier, status: trial|active|past_due|cancelled,
billingCycle: monthly|yearly, startedAt, renewsAt, enforcement}`.
Seeded enterprise/trial +30d renew; carried in backup (validated:
tier must be known), never invented for existing shops beyond the
default.

Pure functions in `app.js` (exported via `Pure`):

- `PLANS` / `PLAN_TIERS` / `PLAN_FEATURES` — tier limits
  (products/customers/staff/branches/invoicesPerMonth, 0 =
  unlimited) and feature→minimum-tier matrix (basic: POS,
  inventory, baki, quotation, reports; pro: loyalty/coupon,
  gift cards, price control, day-end, RBAC, ABC, supplier
  import; enterprise: multi-branch, period lock, cashier
  performance, customer insights).
- `normalizePlan(plan)` — junk-safe defaults.
- `planCheck(plan, feature)` → `{allowed, included, requiredTier,
  enforcement, reasonBn/En}`; `allowed = included || !enforcement`
  (soft preview), unknown feature refused.
- `planUsage(data, today)` — products, named customers (walk-in
  excluded), active staff, distinct branches (settings + sales +
  transfers), non-quotation invoices in today's month.
- `planLimitStatus` (ok/warn ≥80%/over/unlimited),
  `recommendedPlan` (smallest tier fitting usage),
  `planSummary` (price, expiry none/active/expiring ≤7d/expired,
  over/warn limits, feature matrix), `validatePlanChange`,
  `planCsv`.

UI: Settings 💎 panel (tier/status/cycle/renews/enforcement,
PIN-gated save, audit `plan_changed`, CSV) + dashboard plan card
with renew/over-limit warnings. No payment is taken or faked.

Server migration: `subscriptions(shop_id, tier, status, cycle,
renews_at)` + `payments(txn_id UNIQUE, method bkash/nagad, amount,
period)`; enforce `planCheck` + limit counts server-side on
writes (client check is UX only), grace period on `past_due`
before read-only, never delete shop data on downgrade — over-limit
resources become read-only until upgraded or trimmed.


## Branch comparison contract (2026-12-26 mega)

Read-only HQ aggregate over records already present (local +
synced ledger); no new collection, no sync event, frontend and
DataLayer boundary unchanged. Pure functions in `app.js`
(exported via `Pure`):

- `branchOfRecord(rec, fallback)` — branch attribution order:
  `rec.branchId` → branch-coded number
  (`INV-/QTN-/EXP-/CLS-/PRC-/PO-/PRT-/ADJ-/GC-/HOLD-<BRANCH>-<seq>`,
  hyphenated branch ids supported) → caller fallback (current
  branch, for legacy sales/returns/expenses/purchases) →
  `'UNKNOWN'` (never silently merged into a real branch).
- `branchComparison(data, {from, to, branchNames})` — per-branch
  invoices, gross, discount + coupon discount + discount rate,
  profit est. + margin %, VAT, payment split
  (cash/bkash/nagad/card/baki/loyalty/giftcard/other) with
  cash vs digital rollups, baki share %, returns count/refunds/
  refund rate, net after returns + share %, avg basket, active
  days, avg daily net, first/last sale, expenses (voided
  excluded) + expense ratio vs net, purchase value/paid/
  supplier-due added (value = qty×cost or `value`, due net of
  `creditUsed`), day-closings + variance total, transfers in/out
  at cost (`transferValue`). Quotations excluded from sales.
  Previous period = same-length window immediately before
  `from` (only when both dates given): `prevNet` +
  `netChangePct` (null when no previous net — never a fake %).
  Rows sorted by net desc; current branch always present even
  with zero sales (honest empty state). Inputs never mutated.
- `branchComparisonCsv(report)` — one row per branch, quoted.

Attribution going forward: sales already stamped `branchId`;
this run also stamps `branchId` on sales returns and on
purchases (direct + PO receive). Expenses/closings/price
changes already carry branch-coded ids.

UI: Reports 🏪 panel + `branch-from`/`branch-to` date controls
(default last 30 days) + `branch-csv` button (audit
`branch_csv`). Mobile: existing form-grid 1-col ≤900px +
table-wrap horizontal scroll; no new CSS.

Server migration: same aggregate as
`SELECT branch_id, ... GROUP BY branch_id` over the ledger
tables (sales/returns/expenses/purchases/closings/transfers)
with the same attribution + previous-period rules; branch names
from a `branches` table. Client-side figures only cover records
synced to this browser — the UI says so plainly.


## Profit & Loss + VAT summary contract (2026-12-26 mega)

Read-only aggregate over existing records; no new collection,
no sync event, DataLayer/frontend screens unchanged.

- `buildProfitLoss(data, {from, to})` — revenue is
  **VAT-exclusive**: gross subtotal − discount − coupon =
  sales total (VAT incl.); − refunds = net sales incl. VAT;
  − (VAT collected − return VAT) = net revenue ex-VAT.
  COGS = Σ sale-line `cost × qty` (cost frozen at sale time);
  restocked returns reverse COGS at the **original invoice**
  line cost (fallback: current product cost), non-restock
  returns keep the cost and surface `nonRestockRefund`.
  Lines with no frozen cost count in `cogsUnknownLines`
  (UI warns COGS may read low). Gross profit = net revenue
  ex-VAT − net COGS. Operating expenses via
  `summarizeExpenses` (voided excluded, by head); stock
  write-off `loss` / count-over `gain` are non-cash lines.
  Net profit = gross − expenses − stockLoss + stockGain.
  Margins are % of net revenue ex-VAT (null when zero —
  never a fake %). Purchases, supplier payments, petty cash
  and baki collection are balance-sheet/cash movements:
  memo only (`purchaseValue`, `purchaseReturns`), never in
  profit. Quotations excluded. Previous period = same-length
  window before `from`, with ▲/▼ deltas (null on zero base).
  `breakEvenRevenueExVat = fixedCosts / grossMargin`
  (fixed = expenses + stockLoss − stockGain), plus per-day.
  Inputs never mutated; swapped dates normalised.
- VAT: `vatSummary {outputVat, returnVat, inputVat,
  purchaseReturnVat, netVatPayable, vatPayableDue,
  vatCarryForward, byRate[], inputVatTracked,
  inputVatCoveragePct, purchaseCount, purchasesWithVat}`.
  Per-rate base/VAT is allocated per line after discount %
  and coupon factor, so rate rows sum to the invoice VAT.
  Input VAT: see the input-VAT contract below (run 37).
  Net VAT remains an accountant estimate, explicitly not a
  Mushak return.
- Note: legacy per-sale `profit` (and branch/cashier
  "profit est.") is VAT-inclusive; P&L gross profit reads
  lower by the net VAT. That is intentional and documented
  in the user manual — do not "fix" one to match the other
  without migrating every report.
- `profitLossCsv(pl)` — sectioned statement (Revenue / COGS /
  Profit / Expenses by head / Stock / Memo / VAT by rate /
  previous period), quoted.

UI: Reports 🧮 panel first + `pnl-from`/`pnl-to` (default
month-to-date) + `pnl-csv` (audit `pnl_csv`). KPI cards +
statement table (right-aligned tabular amounts, subtotal/
total hierarchy, loss in red) + VAT-by-rate table; honest
empty state. UI/UX increment this run: global
`font-variant-numeric: tabular-nums`, `:focus-visible`
amber ring, sticky table headers, press-scale on buttons,
`prefers-reduced-motion` respect, `.num` right-align class.

Server migration: same statement as SQL over
sales/sale_lines/returns/expenses/stock_adjustments grouped
by period; the frozen line cost is what makes historical
COGS stable after price changes — keep it on the server too.

## Input VAT contract (2026-12-26 mega, run 37)

- Convention: purchase `cost` is **VAT-inclusive** (amount
  payable to supplier). Input VAT is extracted, never added:
  `inputVatCalc(totalIncl, rate)` → `vat = total*rate/(100+rate)`,
  rate clamped 0–100, `baseExVat = total - vat`. Paid/due/
  supplier-credit flows are untouched.
- Purchase record gains `vatRate, vatAmount, vatBase,
  supplierInvoice, supplierId, productId`; `PURCHASE_RECEIVED`
  event payload carries `vatRate/vatAmount/supplierInvoice`.
  Direct purchase: rate from form (product default, editable,
  validated 0–100 before any stock mutation). PO receive:
  product `vatRate`. Legacy purchases have none of these —
  `purchaseInputVat(x)` returns `tracked:false` and they
  contribute **no** credit (never inferred from product rate
  retroactively, that would fabricate evidence).
- Purchase return (`makePurchaseReturn`): `vatRate` from
  input else product, validated 0–100; `vatAmount` extracted
  from return value = credit reversed. Summary + CSV carry it.
- P&L: `vatPayable = outputVat - returnVat - inputVat +
  purchaseReturnVat`; `vatPayableDue = max(0, payable)`,
  `vatCarryForward = max(0, -payable)`. `netVat` (output −
  return) still drives VAT-exclusive revenue — input VAT
  never touches revenue/profit. Coverage:
  `purchasesWithVat/purchaseCount` + pct, surfaced in UI/CSV.
- Server migration: `purchases.vat_rate/vat_amount/vat_base/
  supplier_invoice` columns; same extraction at write time,
  `SUM(vat_amount)` per period for the VAT return worksheet.
  Membership: VAT worksheet is a Pro+ reporting feature
  candidate; recording stays in every tier.
- UI/UX increment: 44px inputs/buttons, `.field-hint` helper
  panel, table row hover, right-aligned purchase amounts.

## Cash denomination contract (2026-12-26 mega, run 38)

- Pure `BD_DENOMINATIONS=[1000,500,200,100,50,20,10,5,2,1]`,
  `denominationCount(counts)` accepts a `{denom: count}` map
  or `[{denom,count}]` rows → `{ok, errors, rows[{denom,
  count, amount}], total, pieces, hasAny}`; negative,
  fractional, >99999 or unknown denominations are errors,
  blank counts are ignored. `denominationText(rows)` →
  `৳1000×1=1000; ৳100×2=200` (CSV/audit/history display).
- `makeDayEndClosing(data, input.denominations)`: when notes
  are given and `countedCash` is blank, counted cash is
  derived from the note total; when both are given they must
  agree within ৳0.01 or closing is refused with both figures.
  Record gains `denominations[]` + `denominationPieces`
  (empty/0 for plain-total closings — legacy records and
  backup/restore need no migration). `DAY_CLOSED` payload,
  audit `day_closed` and `dayClosingsCsv` (appended
  `Denominations`, `Pieces` columns) carry the breakdown.
- Server migration: `day_closings.denominations` JSONB +
  `denomination_pieces` int; server re-sums rows and rejects
  a counted total that disagrees, same rule as the client.
  Membership: denomination proof is a core closing feature,
  every tier.
- UI/UX increment: collapsible denomination card grid,
  48px tabular right-aligned inputs, live subtotals/total,
  2-col mobile — panel stays uncluttered when closed.

## Mushak-style VAT register contract (2026-12-26 mega, run 39)

- Pure `vatRegisters(data, {from, to})` → `{from, to,
  purchaseRows[], salesRows[], purchaseTotals, salesTotals,
  untrackedPurchases, untrackedValue, netVatPayable,
  vatPayableDue, vatCarryForward}`. Purchase rows (Mushak
  6.1-style): date, type `purchase|debit_note`, party
  (supplier), ref (supplier invoice/batch or PRT id),
  product, qty (negative on debit note), rate, baseExVat,
  vat, totalInclVat, tracked. Sales rows (6.2-style): date,
  type `sale|credit_note`, party (customer), ref (invoice /
  return id), items count, baseExVat, vat, totalInclVat;
  quotations excluded. Rows sorted by date; swapped range
  tolerated, same as P&L.
- Invariant (tested): `netVatPayable` here equals
  `buildProfitLoss(...).vatPayable` for the same period —
  sales-register VAT (credit notes negative) minus
  purchase-register VAT (debit notes negative). Untracked
  legacy purchases carry `rate/baseExVat/vat = null` and are
  counted in `untrackedPurchases/Value`; no credit is ever
  invented. `vatRegisterCsv(reg)` emits both registers with
  serials, totals, payable/carry-forward and the
  not-an-official-NBR-register disclaimer.
- No new stored fields, events or migration: registers are
  derived from purchases/purchaseReturns/sales/returns.
  Server computes the identical registers from the same
  tables; official Mushak 6.1/6.2/9.1 filing formats are a
  separate compliance step (verify current NBR/EFD rules),
  not promised by this working register. Membership: core
  reporting, every tier.
- UI/UX increment: register tables with muted serials,
  red-tinted negative credit/debit-note rows, tabular
  right-aligned money, summary chips (credit / output /
  payable / untracked warning), 50-row cap with CSV for the
  full register, Bangla empty states.

## Cheque register contract (2026-12-26 mega, run 40)

- `state.cheques[]` + `state.chequeSeq` (seed/migration:
  empty, never invented; included in backup counts/restore).
  Record: `id CHQ-<BRANCH>-<seq6>`, `direction in|out`,
  `party`, `bank`, `chequeNo` (spaces stripped), `amount`,
  `issueDate`, `chequeDate`, `note`, `status
  pending|cleared|bounced|cancelled`, `settledDate`,
  `bounceReason`, `by/settledBy`, `createdAt`.
- Pure `makeCheque(input, existing, seq, branchId)` —
  party/bank/number required, amount > 0, real calendar
  dates, cheque date ≥ issue date, duplicate
  bank+number+direction (non-cancelled) refused.
  `chequeDueState(c, today)` derives
  overdue/due-today/due-soon(≤7d)/pending for pending
  cheques. `transitionCheque` settles pending only;
  bounce/cancel require a reason. `summarizeCheques` /
  `chequeCsv` for chips and export.
- **Accounting boundary:** register-only. Clearing does
  not move baki, supplier due, drawer or day-book — the
  matching baki collection / supplier payment is recorded
  in its own flow, so money is never double-counted. A
  server maps this 1:1 to a `cheques` table with the same
  status machine; auto-posting on clear is a future
  server-side option, not frontend behaviour.
- UI: Reports panel (form + summary chips + due-state
  row tints + 50-row cap + CSV); settle actions are
  manager-PIN gated and audit-logged
  (`cheque_added/cleared/bounced/cancelled/csv`).
  Membership: core reporting, every tier.

## Payroll & staff advance contract (2026-12-26)

- `state.payrolls[]` + `state.payrollSeq`, `state.staffAdvances[]`
  + `state.advanceSeq` (seed empty, migration, backup counts).
  IDs `PAY-<branch>-<seq>` / `ADV-<branch>-<seq>`.
- Pure `makeAdvance` / `advanceBalance` / `openAdvanceFor` /
  `applyAdvanceRecovery` (FIFO by date) /
  `reverseAdvanceRecovery` (LIFO) / `makePayroll` (basic +
  overtime + bonus − absence basic/30·days − advance − other
  = net; duplicate employee+month refused; advance deduction
  capped at open advance; net < 0 refused) / `voidPayroll` /
  `summarizePayroll` / `payrollCsv` / `advanceCsv`.
- **Accounting boundary:** cash advance writes a petty-cash
  `out` movement (drawer agrees) but is not an expense. Paying
  payroll writes salary expense vouchers: net pay in the pay
  method (real money out) plus, when advance is recovered, a
  non-cash `method:'advance'` voucher for the recovered part.
  Total salary expense = gross − absence − other; day-book
  counts `advance` expenses in totals but `nonCash` for
  money-out; drawer only sees the cash net. Voiding payroll
  voids both vouchers and reverses recovery. Server maps 1:1
  to `payrolls` + `staff_advances` tables; events
  `STAFF_ADVANCE` / `PAYROLL_PAID`.
- UI: Reports panel (advance form + payroll form + chips +
  tables + A5 payslip print + CSVs); pay/void PIN-gated,
  audit-logged. Membership: core reporting, every tier.

## Bank & MFS accounts contract (2026-12-26)

- `state.moneyAccounts[]` + `accountSeq`, `state.accountTxns[]`
  + `accountTxnSeq` (seed empty, migration, backup counts).
  IDs `ACC-<branch>-<seq>` / `ATX-<branch>-<seq>`. Account
  types `bank|bkash|nagad|card`; account number stored as
  entered, displayed masked (`maskAccountNo`, last 4).
- Pure `makeMoneyAccount` (duplicate name+type refused) /
  `makeAccountTxn` (deposit/withdraw/transfer/interest; fee
  rules; duplicate slip/Txn ref refused; withdraw/transfer
  capped at book balance incl. fee) / `accountTxnEffect` /
  `accountBalances` / `voidAccountTxn` / `reconcileAccount` /
  `summarizeAccounts` / `moneyAccountsCsv` / `accountTxnsCsv`.
- **Balance derivation:** opening + manual txn effects +
  derived day-book method flows (sales, refunds, baki
  collected, purchases, supplier payments, expenses, gift
  cards) + non-cash staff advances — only on/after
  `openingDate` and only when the account is the single active
  account of its type (`autoAllocated`); otherwise derived is
  0 and the UI warns instead of guessing which wallet a sale
  hit. Deposit/withdraw write the matching drawer
  `cashMovements` leg (void writes the reverse), so drawer,
  day-book and account balance agree; transfers are neither
  income nor expense. Fees/interest move the account balance
  only, not P&L, until a server posts them to the ledger.
- Statement reconciliation stores `lastStatement`
  {date, statementBalance, bookBalance, diff, status} on the
  account; it never adjusts the book balance by itself.
- UI: Reports panel (account form + txn form + reconcile form
  + balance table + txn table + CSVs); add-account PIN-gated,
  txn > ৳5,000 PIN-gated, void PIN + reason, audit-logged
  (`money_account_added/account_txn/account_txn_void/
  account_reconciled/*_csv`), events `MONEY_ACCOUNT_ADDED` /
  `ACCOUNT_TXN`. Server maps 1:1 to `money_accounts` +
  `account_txns` tables; per-payment account allocation is
  the server-era replacement for the single-type derivation.
  Membership: core reporting, every tier.

## Fixed assets & depreciation contract (2026-12-26)

- State: `state.fixedAssets[]` + `state.assetSeq` (seed: 3 demo
  assets; existing shops migrate to empty — never invented;
  included in backup via whole-state export). Asset:
  {id `AST-<branch>-<seq>`, name, category, cost, salvage,
  lifeMonths, purchaseDate, location, serial, status
  active/disposed, disposedDate, disposalProceeds,
  bookValueAtDisposal, gainLoss, by, createdAt}.
- Pure: `makeFixedAsset` / `assetMonthlyDepreciation` /
  `assetBookValue` / `depreciationPlan` / `disposeAsset` /
  `summarizeAssets` / `fixedAssetsCsv`. Straight-line:
  monthly = (cost − salvage) / lifeMonths; purchase month
  accrues 0, book value floors at salvage.
- Posting: one expense voucher per asset-month, head +
  method `depreciation`, `recurringId = DEP-<assetId>-<YYYY-MM>`
  (idempotent — plan flags already-posted), dated month-28.
  `buildDayBook` treats method depreciation as non-cash (like
  advance), so drawer/money-out never moves; P&L expenses
  carry it via `summarizeExpenses`. Manager-PIN gated,
  closed-date guarded, audit `depreciation_posted`, events
  `ASSET_ADDED` / `ASSET_DISPOSED` / `EXPENSE_RECORDED`.
- Disposal is register-only for proceeds/gain-loss (cash is
  recorded in its own flow — no double-count, same rule as
  cheques). Server maps 1:1 to `fixed_assets` +
  `depreciation_postings`; membership: core reporting.

## Sales heatmap & peak hours contract (2026-12-26)

- Read-only report; no new collection, no sync event, no state
  change. Pure `salesHeatmap(data,{from,to,tzOffsetMinutes})` +
  `salesHeatmapCsv` + `HEAT_WEEKDAYS` (Sat-first BD week) +
  `heatHourLabel`.
- Sale/return `at` is stored UTC; the UI passes the browser's
  local offset (`-getTimezoneOffset()`), pure default +360
  (Dhaka). Weekday/hour and the range date all come from the
  shop-local datetime. Records without a usable `at` fall into
  an explicit unknown-time bucket (weekday from `date` is not
  guessed into an hour); quotations excluded; returns subtract
  in the processed hour.
- Fairness: each weekday's occurrence count in the range is
  computed, so `avgPerDay` / `avgPerOccurrence` compare a
  5-occurrence weekday against a 4-occurrence one honestly.
  Peak cell/hour/weekday, top-5 slots and top-3 share derive
  from net (gross − refunds).
- Server path: same aggregation over `sales`/`returns` with the
  shop timezone stored per branch; frontend unchanged.
  Membership: core reporting, every tier.

## Balance sheet snapshot contract (2026-12-26)

- Read-only report; no new collection, no sync event, no state
  change. Pure `buildBalanceSheet(data,{asOf,drawerCash})` +
  `balanceSheetCsv`. The UI passes today's date and
  `todayDrawer().expected`; pure default derives the drawer via
  `drawerForDate(data,asOf)`.
- Assets: inventory at cost (positive stock only; negative
  stock counted in warnings, never valued), baki receivable
  (balance > 0), positive bank/MFS balances via
  `accountBalances`, drawer cash (today only), supplier
  `creditBalance`, unrecovered non-voided staff advances,
  fixed-asset book value via `summarizeAssets`.
- Liabilities: supplier due, gift-card outstanding via
  `giftSummary`, loyalty points × `loyaltyCfg.pointValue`,
  customer advances (negative baki), overdraft (negative
  account balances reclassify; never netted against positives).
- Equity = assets − liabilities (residual; `balanced` asserts
  liabilities + equity === assets to the paisa). Current
  assets exclude fixed assets; working capital and current
  ratio derive from that. Share % per line, debt/equity ratios.
- Memo only (excluded from totals to prevent double-counting):
  inventory at retail + potential margin, pending cheques
  in/out (underlying baki/due already counted), open-PO
  outstanding commitment, all-time VAT-payable estimate from
  `vatRegisters` (NBR payments are not a recorded flow yet —
  when a VAT-payment record exists, move the unpaid remainder
  into liabilities), expired gift balance.
- Warnings surface data gaps instead of hiding them: no money
  account, unallocated account types, negative stock, negative
  drawer, negative equity.
- Server path: same snapshot computed from server tables per
  branch/company; frontend unchanged. Membership: core
  reporting, every tier.

## Cash flow statement contract (2026-12-26)

- Read-only report; no new collection, no sync event, no state
  change. Pure `buildCashFlow(data,{from,to})` + `cashFlowCsv`.
  The UI reuses the P&L period inputs so P&L, Mushak registers
  and cash flow always cover the same window.
- Direct method from recorded cash legs: `buildDayBook`
  entries (non-cash legs skipped), non-voided staff advances
  (operating out; the payroll net already rides its salary
  expense voucher, the advance-deduction voucher is method
  `advance` = non-cash in the day-book), account interest
  (other in) and account fees (other out, typed by the source
  account).
- Internal principal: a deposit/withdraw writes a matching
  petty movement of the same amount/date; `buildCashFlow`
  consumes those petty legs per date before aggregating, so
  gross in/out, daily bars, per-method rows and net all
  exclude the internal move while the fee remains. Transfer
  principal never enters the day-book and is likewise absent.
- Memo only (excluded from net): baki given, supplier due
  added, gift redeemed, internal principal total, fixed-asset
  purchases/disposal proceeds in period (the register has no
  payment leg — cash recorded in petty/account is what enters
  the net), voided advances (with warning).
- Outputs: signed lines by section, operating/other/net,
  total in/out, per-method rows, daily in/out/net/cumulative,
  best/worst day, positive/negative day counts, warnings
  (negative operating, voided advances, asset memo present).
- Server path: same aggregation over the ledger tables per
  branch/company; frontend unchanged. Membership: core
  reporting, every tier.


## Financial ratios contract (2026-12-26)

- Read-only derivation, no new collection and no sync event.
  Pure `buildFinancialRatios(data,{from,to,asOf,drawerCash})` +
  `financialRatiosCsv`. It calls `buildProfitLoss`,
  `buildBalanceSheet` and `buildCashFlow` internally — ratios
  therefore always agree with the three statement panels, and a
  server port computes the identical ratios from the same three
  aggregates (no schema change).
- Ratio set: gross/net margin, expense ratio, period ROA
  (net profit / total assets), current ratio, quick ratio
  ((current assets − inventory at cost) / liabilities), cash
  ratio ((bank/MFS + drawer) / liabilities), debt ratio,
  inventory days (inventory / (net COGS/span)), receivable days
  (baki / (net sales incl. VAT/span)), payable days (supplier
  due / (purchase value/span)), cash conversion cycle
  (inv + rec − pay), operating cash margin (operating cash flow
  / net sales), cash conversion of profit (operating cash flow
  / net profit, only when profit > 0).
- Honesty rules: days ratios are `null` without a dated period
  (span from the P&L), never estimated; balance-sheet inputs are
  today's snapshot while flows are period figures (labelled in
  the UI); benchmarks are documented rules of thumb in the
  ratio objects (`benchmark`/`advice`), status good/watch/risk/
  na, health score = points/(2×scored) as a percentage.
  Warnings cover missing/short period, negative equity and
  positive profit with negative operating cash.


## Product & category profitability contract (2026-12-26)

- Read-only derivation, no new collection and no sync event.
  Pure `productProfitability(data,{from,to})` +
  `productProfitabilityCsv`. Line revenue allocation mirrors
  `profitLossCore` exactly: `price*qty*(1-discountPct/100)*
  couponFactor` where `couponFactor = clamp(total/(subtotal-
  discount))`, VAT extracted per line rate; returns subtract
  refund ex-VAT and reverse COGS only when `restock!==false`
  at the original line cost (fallback current product cost).
  Totals therefore equal P&L `netRevenueExVat`, `netCogs`
  and `grossProfit` for the period (asserted in tests).
- Rows sorted by gross profit desc; category rollup from the
  same rows. Status: loss (<0), thin (margin <10%), watch
  (<18%), healthy (≥18%), na (no net revenue). Unknown-cost
  sale lines counted per row and in totals with a warning —
  profit is never silently inflated. Shares are null when
  the denominator is not positive.
- Server path: same aggregation over order/return lines per
  branch/company; frontend unchanged. Membership: core
  reporting, every tier.

## Language toggle, POS layout & expense sections contract (2026-12-26)

- **i18n architecture:** `TR_PAIRS` (pure, exported) rows are
  `[originalMixed, pureBangla, pureEnglish]`; `translateString(s,
  lang)` exact-matches trimmed text both ways. The UI walker
  (`translateDom` + MutationObserver) translates every rendered
  text node and `placeholder`/`title`/`aria-label` attribute, so
  static HTML and dynamically rendered panels switch together.
  Elements with `data-bn`/`data-en` translate themselves; new
  render code must use `LB(bn,en)` or add a `TR_PAIRS` row — new
  features ship fully bilingual. Proper nouns, product/shop
  names, ৳ and IDs are exempt. Automated scan test asserts every
  static HTML string has a pair, no Bangla script in English
  values, no non-allowlisted English words in Bangla values.
  Remaining work: composed dynamic strings in older panels
  (prompts/toasts/reports) are being converted to `LB()` panel by
  panel; dashboard, POS/cart and expenses are converted.
- **POS layout:** desktop grid `380px 1fr`, cart `order:1` (left),
  product grid `order:2` (right), cart sticky; ≤900px single
  column, grid first, cart after, checkout row sticky above the
  bottom nav. Structure/ids unchanged (server-ready DataLayer).
- **Expense page:** colour+icon section identity — green add,
  blue month summary cards, purple budget-by-head, amber recurring
  due + add form (collapsible), grey recent list + budget form
  (collapsible). All ids/forms/handlers preserved; rendered
  sections come from `renderExpenses` with `LB()` strings and
  `expenseHeadLabelLang(head,lang)`.

## Reports grouping & i18n hardening contract (2026-12-26)

- **Reports groups:** `section#screen-reports` is five
  `.rep-group` sections (`rep-group-money|profit|sales|expense|
  dayend`), each with icon + `data-bn`/`data-en` title and plain
  purpose line, a collapse toggle (`data-rep-toggle`, hides the
  body only — content/ids stay in the DOM) and a sticky
  `.rep-nav` chip bar (`data-rep-jump`, smooth scroll, active
  chip via click + IntersectionObserver, 44px targets, mobile
  horizontal scroll). Static panels (bank/cheque → money,
  expenses/payroll → expense, day-end/assets → dayend) live in
  `index.html` inside their group; date/CSV controls moved into
  a `.rep-toolbar` at the top of their group (cash-flow CSV with
  money). Dynamic panels render into group slots
  (`rep-slot-money` = day-book + cash flow; `rep-slot-profit` =
  P&L + Mushak registers + balance sheet + ratios + product
  profitability + profit/loyalty; `rep-slot-sales` = heatmap +
  branch + ABC + cashier + by-payment/category + returns +
  coupons; `rep-slot-dayend` = low-stock/expiry + baki ageing +
  shift Z + PO/supplier due + stock count + audit). The old
  `#report-body` is gone; every other pre-existing id is
  preserved (structure test asserts the full id list, chips,
  toggles, slots, sticky nav, mobile scroll, group accents).
  `initReportsNav()` binds once at startup; `setRepGroupOpen`
  keeps `aria-expanded` + bilingual toggle label in sync.
- **i18n hardening:** `translateString` phrase fallback is now
  word-boundary guarded (a fragment never replaces inside a
  longer same-script word — the old fallback produced অUsed,
  বিCost, Salesতে). Order: exact `TR_MAP` → boundary-guarded
  `TR_PHRASE` → boundary-guarded `TR_PHRASE_EXTRA` (explicit
  [bangla, english] composed-string fragments incl. inflected
  forms; domain nouns only, no generic verbs) → units (incl.
  `/টি`→`/pcs`). Corrupt dictionary rows fixed (কোথায়→Where,
  দোকানের→the shop's, কর্মীকে→to the employee). Reports panels,
  day-end checklist (`labelEn`/`detailEn` on every pure item),
  cheque/payroll/accounts/assets chips+empty states, plan
  matrix, baki buckets (`BAKI_BUCKETS` third element = English),
  welcome toast/user chip/login options (`pickName` shows one
  language side of seeded "Owner / মালিক" names, `roleLabel`)
  converted to `LB()`. Pure statements gained English fields:
  balance-sheet `noteEn`/`warningsEn`, cash-flow `warningsEn`,
  ratios `benchmarkEn`/`adviceEn`/`gradeEn`/`warningsEn` —
  renders pick by `state.lang`, CSVs unchanged. Rendered scan
  (jsdom, active screen only, product/customer names exempt):
  EN-mode Bangla leftovers 132 → 15 unique (all outside
  Reports: inventory/purchase/settings/transfer composed
  strings), BN-mode English-only 52 → 37 (mostly codes/proper
  nouns). Lists: `i18n/en_leftovers_after_run50.json`.
- **Quotation (DHM pattern):** POS cart header carries
  `#pos-mode-chip` (sale/quotation, `updatePosMode()` on toggle
  + every `renderCart`); checkout button relabels to Save
  quotation in quotation mode. Pay modal: `#pay-title` switches
  Split payment/Quotation, `#quote-terms` (validity 7 days, no
  payment, no stock change) shows and `#pay-grid`/`#pay-fill-row`/
  balance line hide in quotation mode; confirm button bilingual.
  Product cards already show price + stock; empty-cart hint
  already present; cart LEFT / grid RIGHT unchanged.

## POS sections, totals strip & i18n completion contract (2026-12-26)

- **No data/API change.** Run 51 is presentation + rendering
  only: POS cart markup gains section wrappers
  (`.pos-sec-customer/-items/-charges/-actions/-returns`,
  `.pos-products-head`) around the same ids/handlers; section
  headers are static `data-bn`/`data-en` spans (self-translating,
  walker-exempt). A future server frontend must keep the same
  ids or update the wiring in one place (`init()` bindings).
- **Totals strip is derived, never stored:** `renderCart()`
  prepends `.totals-strip` (qty = Σ line qty, gross =
  `tot.subtotal`, discount = `tot.discount + tot.couponDiscount`,
  net = `tot.total`) from the existing `cartTotals()` result —
  the same numbers the breakdown, checkout modal and saved
  invoice use. No new persisted field; server re-validation of
  totals is unchanged.
- **i18n source rule (enforced by scan + tests):** composed
  dynamic strings must render through `LB(bn,en)` and static
  help text through `data-bn`/`data-en`; mixed-language source
  strings are a defect. Reason dropdowns render one language
  (`LB(r.bn,r.en)`); stored `reasonLabel` on price-change
  records is unchanged (historical records keep their label).
  Rendered scan after run 51: EN-mode Bangla leftovers 0,
  BN-mode English-only 37 (codes/proper nouns exempt).
  No compliance behaviour changed or promised.

## POS workspace redesign contract (2026-12-26, run 52)

- **No data/API change.** Presentation + rendering only: new
  static ids `pos-mode-sale`, `pos-mode-quote`, `pos-date`,
  `pos-online-pill`, `pos-held-pill`, `pos-cart-pill`,
  `pos-barcode-btn`, `pos-product-count`, `pos-cart-total-mini`
  are display-only (derived in `renderPOS`/`renderCart`/
  `renderStatus` from existing state; nothing persisted). All
  pre-existing POS/modal ids and handlers are preserved; Returns
  is now a `<details>` wrapper around the same ids.
- **Mode single entry point:** `setPosMode(quote, announce)` is
  the only writer of `isQuotation` from UI (segmented switch,
  `#quotation-toggle`, F8/F9/F2 key handler). It re-renders POS
  so chip, segmented `aria-pressed`, workspace class, tile
  disabled state (out-of-stock non-actionable in sale mode,
  quotable in quotation mode), checkout label (carries live
  `cartTotals().total`, derived, never stored) and modal
  terms/payment-grid visibility always agree. Server checkout
  must still re-validate stock/prices; tile disabling is a UX
  guard, not a security boundary.
- **Shortcuts:** F2/F9/F8 are bound once in `init()`, active only
  while `#screen-pos` is the active screen and no `.modal.open`
  exists; they call the same `parkCart()`/`openCheckout()` as
  the buttons, so PIN/audit/sync behaviour is identical.
- **i18n:** new static strings use `data-bn`/`data-en`; composed
  strings use `LB(bn,en)`; the seven new payment/aria labels
  have TR_PAIRS rows (static-string scan test enforces this).
  Rendered scan after run 52: EN-mode Bangla leftovers 0
  (remaining Bangla glyphs are ৳ and user data), BN-mode
  English-only 55 (tile barcode/VAT code lines). No compliance
  behaviour changed or promised.

- **Run 52b i18n hardening:** data-dependent report renders
  (cheques, payroll, accounts, P&L/VAT/registers, heatmap,
  branch, cashier, ABC, customer insights, gift, reorder) must
  use `LB(bn,en)`/`pickName()` — BN literals relying on
  TR_PAIRS exact match are a defect because composed rows never
  match. `holdAge` carries `labelEn`. The baki reminder preview
  (`.baki-preview small`) is customer message content, exempt
  from the DOM walker. Verification must include a rich-data
  rendered scan, not only fresh-seed.

- **Run 53 layout contract:** POS desktop is a fixed-height
  workspace — `#screen-pos.active` is `100dvh`-bound, `.pos-layout`
  is `1fr/1fr` (cart left, products right), cart sections are
  `flex:none` except `.pos-sec-items`, and only `#cart-lines` and
  `#product-grid` scroll (`overscroll-behavior:contain`). This is
  presentation only: cart state, `parkCart()`/`openCheckout()`,
  holds, PIN/audit/sync and the DataLayer shape are unchanged.
  Hold inputs live in `details.pos-hold-details`; ids unchanged,
  `#pos-held-count` is display-only. Sidebar collapse is a UI
  preference in `localStorage` key `pos-sidebar-collapsed`
  (never in shop state/backup/sync); a server build should treat
  it as a per-device UI pref, not account data. Reports panel
  system is CSS tokens (`--rep-c`/`--rep-tint` per group) over
  existing `.panel` markup — no report query, collection or
  export changed. New strings follow the run-52 i18n rule
  (`data-bn`/`data-en` or TR_PAIRS); static scan enforces it.

## Run 54 contract (logo / dashboard / POS layout)
- Static brand assets in repo root: `logo.svg`, `logo.png` (512),
  `og-image.png` (1200×630), `favicon.png`, `apple-touch-icon.png`.
  OG/Twitter meta in `index.html` point at the absolute GitHub Pages
  `og-image.png`. A shop-uploaded logo (`settings.logo`) still
  overrides the default in sidebar/mobile headers and prints.
- `exportExcel()` writes an HTML-table `.xls` (logo image URL +
  shop name + sales rows); CSV export unchanged. No data model,
  sync event or DataLayer change in this run.
- Dashboard grouping is render-only (`dash-group-head` rows inside
  `#dash-cards`); quick actions reuse `data-nav` role gating.


## Run 55 UI contract
Login card carries #login-lang wired to the same toggleLang() as the sidebar #lang-toggle; applyLang() syncs both labels. No data/schema/sync change. Sidebar active/focus styling and mobile Reports chip scroll are CSS-only (styles.css?v=40, app.js?v=56).

## Run 57 UI contract
Product tile renders `<img>` only when `p.image` is non-empty (empty src no longer covers the initial placeholder); initial follows UI language. CSS-only placeholder/pill z-index. No data/schema/sync change (app.js?v=57, styles.css?v=42).

## Run 58 UI contract
CSS-only category-rail containment + one-line brand text (title attr carries full shop name). toggleLang() captures/restores the active `.rep-chip` (class + aria-current) across re-render. No data/schema/sync change (app.js?v=58, styles.css?v=43).

## Run 59 UI contract
CSS-only (styles.css?v=44) + static `favicon.ico` (from logo.png). Wide short
windows (≥1150px, ≤900px tall): charges grid discount|coupon one row, VAT
beside grand total, `.pos-sec-items` min-height 205px. Dashboard cards 4-col
desktop with first two groups' cards spanning 2. No data/schema/sync change.


## Run 60 UI contract
Login presentation only: `#login-modal` backdrop blur, `.login-lock-medal`, secure badges (`data-bn`/`data-en`), `#login-identity`/`#login-avatar`/`#login-id-name`/`#login-id-role` rendered by `updateLoginIdentity()` (role access text via LB, locked state from existing `lockedUntil`), `#login-pin-dots` filled by `updatePinDots()` from PIN length only (never the digits; input remains `type=password`, `maxlength=6` matching the existing 4–6 rule). Wrong PIN adds `.login-shake`; animations honour `prefers-reduced-motion`. `loginAttempt`/lockout/idle/audit/DataLayer unchanged; no data/schema/sync change (app.js?v=59, styles.css?v=46).


## Run 60b UI contract
`lockApp(reasonBn, reasonEn)` stores `lastLockReason`; applyLang re-renders it. Wrong-PIN display text mapped from `loginAttempt` result at UI layer only (logic/audit unchanged). `#login-error` reserves min-height; short-window login CSS compacted. No data/schema/sync change (app.js?v=60, styles.css?v=47).


## Run 60c UI contract
`showScreen` re-lock passes `lastLockReason` through, so toggling BN/EN on the locked card translates rather than clears the reason. app.js?v=61.

## Run 61 UI contract
Login gating only, auth unchanged: `updateLoginGate()` disables `#login-pin` while the selected user is locked (live `#login-countdown` mm:ss, BN digits in BN mode, 500ms tick only while modal open + locked) and disables `#login-btn` until PIN length >= 4 (existing 4-6 rule; empty submits no longer consume attempts, `doLogin` guards the same). Staff switch calls `clearLoginPin()`; wrong PIN sets `.is-error` dots + `aria-invalid`, cleared on next input. `#login-pin-count` is an aria-live digit count (never the digits). Focus trap on `#login-modal` (Tab cycles lang/user/pin/button, Escape is a no-op) + focusin guard pulls stray focus back. Identity line adds branch name. `loginAttempt`/lockout(5->5min)/idle(15min)/audit/DataLayer unchanged; no data/schema/sync change (app.js?v=62, styles.css?v=48).

## Run 61b UI contract
`translateDom` walker exempts `#login-identity,#login-error,#login-pin-count,#login-countdown` (LB-rendered; prevents branch-name mangling). app.js?v=63.

## Run 62 UI contract
Login presentation/hardening only: `updatePinDots()` toggles `.is-ready` on `#login-pin-dots`/`#login-pin-status`/`#login-btn` at PIN length >=4 (status text via LB, walker-exempt like identity; length only, never digits). PIN input handler strips non-digits and caps at 6 before gating; `autocomplete="off"` on the shared till. `.login-trust` strip states own-PIN + audit logging (backed by existing `login_ok`/`login_fail` audit calls). Staff/intro/demo strings moved to `data-bn`/`data-en` for pure BN/EN. `loginAttempt`/lockout(5->5min)/idle(15min)/audit/DataLayer unchanged; no data/schema/sync change (app.js?v=64, styles.css?v=49).

## Run 62b UI contract
`.login-box` max-height `calc(100dvh - 24px)` + internal thin scroll safety net; ≤820px-height compaction so the full card (incl. trust strip + demo line) fits 743px windows. styles.css?v=50.

## Run 63 UI contract
`setLoginShield(true/false)` called from `lockApp`/`doLogin`: toggles `body.login-locked` (CSS blur 14px + pointer-events none on `.layout,.bottom-nav`) and sets `inert` + `aria-hidden` on those roots while locked; modal is outside `.layout` so the card stays interactive. Wrong-PIN text adds attempts-left (derived from existing `loginAttempt` fails count, BN digits via `bnDigits`); lockout/audit/DataLayer unchanged, no schema/sync change (app.js?v=65, styles.css?v=51).

## Run 64 UI contract

Pure `loginAttemptsLeft(user,nowMs)` exported (display only; `loginAttempt` remains lockout authority): 0 when inactive/locked, else clamp(5−fails,0,5). `updateLoginShieldRow(user)` renders attempts text + 5 pips + live clock (`loginClockTimer` 15s, started while modal open, cleared on sign-in/close), called from `updateLoginIdentity` (staff switch, wrong PIN, countdown tick, language toggle); `#login-shield-row` walker-exempt for pure BN/EN. No schema/sync/DataLayer change (app.js?v=66, styles.css?v=52).

## Run 65 UI contract

Pure `lastLoginFor(auditLog,user)` exported (display only): newest `login_ok` audit entry whose detail starts with `user.name + ' ('`, returns its ISO `at` or null. `updateLoginIdentity` renders `#login-last` (inside walker-exempt `#login-identity`, pure BN/EN, BN digits via `bnDigits`); clock pill adds DD/MM. `visibilitychange` handler: when `document.hidden` and login modal open, `clearLoginPin()` wipes a half-typed PIN. No schema/sync/DataLayer/auth change (app.js?v=67, styles.css?v=53).

## Run 66 UI contract

Pure `pinClearDue(lastTypedMs,nowMs,timeoutMs)` + `PIN_CLEAR_MS=30000` exported. `armLoginPinClear()` (re)arms a 30s timer on every PIN input; on fire, if the modal is still open and a PIN is present, sets `loginPinClearedNotice` and `clearLoginPin()` (status pill then renders the BN/EN cleared notice until next typing; language toggle re-renders it via `updatePinDots`). `window blur` wipes a typed PIN the same way; `clearLoginPin`/`lockApp` cancel the timer. CSS-only crest rings/hologram/dot-pop, reduced-motion respected. No schema/sync/DataLayer/auth change (app.js?v=68, styles.css?v=54).

## Run 66b UI contract

≤820px-height compaction deepened (crest 40px + 14px ring clearance, tighter badges/identity/shield/inputs/notices/trust/demo) after live 1536×743 showed ring clipping + demo below fold; BN attempts label shortened to avoid ellipsis truncation. CSS/copy only (app.js?v=69, styles.css?v=55).

## Run 66c UI contract

≤760px-height extra compaction (crest 36px, tighter badges/identity/inputs/notices/trust/demo) so the full card fits 743px windows. `toggleLang` preserves a typed PIN across the re-lock in `showScreen` and re-arms the 30s wipe. CSS/UX only (app.js?v=70, styles.css?v=56).

## Run 67 UI contract

PIN field blocks `paste`/`copy`/`cut` (preventDefault + `loginPinBlockNotice`, BN/EN status pill via walker-exempt `#login-pin-status`, cleared on next typing/language re-render keeps it until typing); `pagehide` wipes a typed PIN like `visibilitychange`/`blur`/30s timer. `updatePinDots` also toggles `#login-pin.is-ready` (gold field at ≥4 digits, length only). CSS-only guilloche watermark + identity corner brackets, no extra card height. No schema/sync/DataLayer/auth change (app.js?v=71, styles.css?v=57).

## Run 68 session contract

`makeCashierSession(user,now)` / `validateCashierSession(sess,users,now)` / `idleAutoLockDue(role,lastActive,now)` / `CASHIER_SESSION_MS=12h` (pure, exported). Cashier: absolute 12h from sign-in, stored as minimal `{v:1,userId,role,issuedAt,expiresAt}` in localStorage `supershop_pos_cashier_session_v1` — never PIN/hash/salt/name; restored on load only after validation (version, cashier role, finite times, duration ≤12h, not future-issued beyond 60s skew, not expired, user still active + still cashier), otherwise cleared. Activity never extends expiry; manual lock, backup restore and demo reset clear the record; `checkSessionExpiry` runs every 30s, on activity and on tab-visible, auto-locking at expiry with BN/EN notice + `auto_lock` audit. Manager/owner: nothing persisted or restored (legacy `supershop_pos_session` sessionStorage record discarded on load), 15-min idle auto-lock unchanged. Client-side gate only — production must replace with a server-issued, revocable session token (httpOnly cookie) and server-side role checks. No schema/sync/DataLayer change (app.js?v=72, styles.css?v=57).

## Run 69 session hardening

Stored cashier record adds `fp=sessionFp(user)=pinHash(user.pinHash,'sess|'+salt)` (hash-of-hash; never PIN/hash/salt). `validateCashierSession` requires exact fp match, so owner PIN reset (new salt+hash) revokes stored sessions and pre-run69 records without fp are rejected once. `storage` listener on `supershop_pos_cashier_session_v1`: if a signed-in cashier tab sees the record removed/replaced/invalid, it audits `auto_lock` and locks with BN/EN notice (lock-only sync; sign-in elsewhere never unlocks). `applyRoleUI` appends session-until to user/mobile chips for cashiers; `applyLang` re-runs it. No schema/sync/DataLayer change (app.js?v=73, styles.css?v=57).

## Run 70 POS flow + pagination

Pure `paginateList(list,page,perPage)` / `pageWindow(page,pages)` / `POS_PAGE_SIZE=10` (exported, unit-tested): page clamps into range, window is Google-style with `…` gaps. `renderPOS` slices the category+search-filtered list to 10, resets to page 1 when category/search key changes, renders `#pos-pager` (Prev/numbers/Next + range, BN digits via `bnDigits`). CSS Run-70 block (last in styles.css) overrides all earlier fixed-height/sticky/internal-scroll POS rules: `.pos-cart` static, `#cart-lines`/`#product-grid`/charges/hold/returns natural height, page scrolls normally desktop + mobile. No schema/sync/DataLayer/auth change (app.js?v=74, styles.css?v=58).

## Run 74 inventory search + product photo

Every Inventory product selector (`adj/prc/rp/trf/ph-product`, label already had search) is dropdown PLUS type-to-search: `filteredProductsFor(selectId)` reads the paired `[data-prod-search]` box and filters via pure `labelSearch(products,query,99999)` (name BN/EN + barcode, exact barcode first); no match renders a disabled BN/EN option. Product photo: `validateProductImageDataUrl`/`PRODUCT_IMAGE_MAX_CHARS=220000` (raster data URL only, no SVG), upload downscaled to max 512px JPEG in browser (`readProductPhotoFile`), stored in existing `product.image`; add-product uses `pendingProductPhoto`, edit panel (`photo` inv panel / stock-row 📷) saves at once via `saveProductPhoto` with storage-full rollback, `PRODUCT_PHOTO_SET/REMOVED` events + audit. Photo renders on POS tile, inventory table (`prod-thumb`) and printed memo (`memo-prod-img`, looked up by sale item productId). No schema change (app.js?v=76, styles.css?v=61).


## Run 75 (2026-12-26) — Reports hub

Frontend only: `showRepGroup()` shows one `.rep-group` at a time;
`decorateReports()` (called at end of `renderReports()`) builds the
per-group report sub-nav, shows one `.panel` at a time (selection in
`repPanelSel`, `-1` = show all) and inserts a BN/EN `.rep-purpose`
line from `REP_PURPOSES` matched on the panel title. Hidden panels
stay in the DOM; no data, ids, events or Sheet schema changed.

## Run 76 (2026-12-26) — compact login redesign
Presentation only (`index.html` login markup + `styles.css?v=64`
run-76 block): header row, two badges, side-by-side staff/PIN,
shortened BN/EN notices, ≤640px-height compaction. No auth,
lockout, session, storage or sync change; all login element ids kept.

## Run 77 (2026-12-26) — online sync core fixes + login logo

Sync gaps closed before the first real Sheet deployment: add-product now
emits `PRODUCT_UPSERT` with pure `catalogPayload(product)` (previously new
products never reached the HQ Catalog, so pull/second branch never saw
them); Apps Script `CUSTOMER_CREATED` now upserts the `Customers` tab
(previously event-partition only); `PRICE_CHANGED` ingest maps
`newPrice/newCost/newWholesale` and preserves barcode/VAT from the existing
Catalog row (previously it would have zeroed the catalog price);
`GET ?action=pull` also returns `customers`, and POS `pullNow()` merges them
via pure `mergeCustomers` (new customers added; an existing local customer's
baki balance is never overwritten by a pull). Login card logo/name now
follow the Settings shop logo/name (`#login-logo`, `#login-shop-name` set in
`applyBranding()`), falling back to the default `logo.svg` only when no shop
logo is set. app.js?v=79. Endpoint URL + branch tokens are private test
config, never committed to this public repo.

## Run 78 (2026-12-26) — daily/monthly printable report + sync smoke

Pure `periodRange(kind,value,today)` / `buildPeriodReport(data,kind,value)`
/ `periodReportCsv(rep)` (exported): day or month report — invoices,
sales total, discount, VAT, payment split cash/bKash/Nagad/card/baki
(+loyalty/giftcard/other), returns/refunds by method, net sales,
purchases + stock-in qty (net of purchase returns), sold/stock-out qty
(net of restocked returns), expenses by head, gross/net profit (via
`buildProfitLoss`, so it always agrees with P&L), top-10 products,
closing stock qty/value at cost (stock on hand at print time, labelled),
per-day sales for a month. UI: two big hub buttons (Daily/Monthly,
`data-rep-panel` selects the panel) opening new `rep-group-period` with
date/month pickers, live BN/EN preview, A4 print window (Settings logo +
BN/EN shop name header, signatures; browser print → PDF) and CSV.
Read-only: no money/stock/sync change, audit entry on print/CSV.
app.js?v=80, styles.css?v=66. Real Sheet sync re-smoked read-only this
run (ping v2, sales rows, TEST-02 pull, wrong-token rejected); endpoint
+ tokens stay private, never in this repo.

## Run 79 (2026-12-26) — auto-sync + offline retry (demo toggle, default OFF)

`settings.autoSync` (seed + normalize: only literal `true` persists, so
fresh/existing demo state defaults OFF; the user switches it ON manually
in Settings → Multi-branch sync outbox. The real/paid build will always
auto-sync with no toggle) and `settings.lastSyncAt`. Pure, exported:
`autoSyncDecision({enabled,online,outboxLength,hasUrl,inFlight,now,
nextRetryAt})` → `{sync,reason: off|in-flight|no-url|empty|offline|
backoff|ready}`, `autoSyncRetryMs(attempt)` = 5s/10s/20s/40s/60s cap,
`autoSyncStatus(...)` → `{code,labelBn,labelEn}` for off/syncing/no-url/
offline/retry/pending/synced. Engine: `emitEvent` → `queueAutoSync()`
(1.5s debounce, no-op while OFF); `online` event and Online-mode toggle
retry immediately (backoff cleared); 60s periodic check; startup attempt
only if the user had left it ON. `syncNow({auto})` shares the manual path
(200-event batches, ack/dead-letter rules unchanged) with an in-flight
guard (no double-send), silent toasts in auto mode, `lastSyncAt` on ack,
next-batch continuation, and backoff retry scheduling on network failure
or Sheet rejection (first failure audit-logged only, no audit spam).
Manual Sync Now / Pull unchanged. Clear status: ON/OFF pill + BN/EN
status line in Settings and `Auto-sync ON/OFF` in the net chip.
app.js?v=83, styles.css?v=67. No endpoint/token in repo; sync contract
with Apps Script unchanged (no Code.gs change this run).

## Run 80 (2026-12-26) — View Stock search

Inventory → View stock (`#inv-table-panel`) gains a search box
(`#inv-stock-search`), clear button, category select
(`#inv-stock-category`, built from live product categories), sort
select (`#inv-stock-sort`: match|name|stock-low|stock-high|expiry|
value) and a BN/EN summary line (`#inv-stock-summary`). Filter chips
keep all/low/expiry and add `out` (stock ≤ 0); the active chip is
highlighted (`is-active`, `aria-pressed`). Pure, exported:
`stockSearchNorm(v)` (Bangla digits → ASCII, trim, lower-case),
`searchStock(products,query,{filter,category,sort,today})` — every
whitespace token must match nameBn/nameEn/barcode/category/id,
exact barcode ranks first (then barcode prefix, then name prefix),
filters all/low (`stock<=lowAt`)/out (`stock<=0`)/expiry (a batch
with qty>0 expiring within 30 days of `today`), stable order
otherwise; `stockSearchSummary(list)` → `{count,stockQty,costValue,
retailValue,lowCount,outCount}` (out counted separately from low).
Exact-barcode row gets `tr.inv-exact`; empty result renders one
`inv-no-result` row. Read-only: no stock/money/sync/audit change,
no new state. app.js?v=84, styles.css?v=68. Auto-sync toggle still
visible and default OFF in the demo; hubs/login/cart-not-sticky/
10-per-page/cashier-12h unchanged, nothing removed.

## Run 81 (2026-12-26) — Product Excel/CSV import

Inventory hub gains an `import` panel (`#product-import-panel`,
`INV_PANELS` + `import`). Pure, exported: `parseProductImport(text)`
(CSV, TSV/semicolon Excel paste, Excel .xls HTML tables; header
aliases EN+BN, Bangla digits, expiry YYYY-MM-DD / DD/MM/YYYY / Excel
serial, max 2000 rows, name+price required, wholesale<=price,
VAT 0-100, fractional-unit stock check, cost>=price margin warning),
`parseProductImportXlsx(sharedStringsXml, sheetXml)` (shared/inline
strings, sparse cells), `productImportTemplate()` /
`productImportTemplateXls()`, `planProductImport(rows,products,
{mode})` (mode update|addstock|skip; barcode match = update/exists,
no-barcode exact-name match = exists-skip, in-file duplicates
skipped), `applyProductImport(plan,products,{today,importId,idSeq})`
(new ids `PI#####`, internal barcode when blank, opening stock one
batch, expiry default today+90d; update mode never touches stock,
addstock appends one FEFO batch; inputs never mutated). UI:
`.xlsx` unzipped locally (central-directory parse +
`DecompressionStream('deflate-raw')`, first worksheet, no library,
nothing uploaded); preview bound to exact text+mode, Apply disabled
until preview, first 200 preview rows rendered, all file text
escaped. Apply emits `PRODUCT_UPSERT` per created/updated product
(existing sync contract, no Code.gs change) + `product_import`
audit. app.js?v=85, styles.css?v=68. Auto-sync toggle still visible
and default OFF in the demo; hubs/login/cart-not-sticky/10-per-page/
cashier-12h unchanged, nothing removed, no secrets in repo.

## Membership (run82, 2026-12-26)
- Separate provider page `membership-admin.html` (noindex, admin key never stored; 30-min signed token in tab memory). Backend `apps-script/Membership.gs` on its own Sheet; `ADMIN_KEY_HASH` + `ADMIN_SIGNING_SECRET` only in Script Properties — never in GitHub. Run `setupMembership()` + `installDailyBackup()` once; daily Drive backup at 03:00.
- Client login: shop code -> Verify -> Owner/Manager/Salesman dropdown -> PIN (server-verified, salesman = cashier permissions). First login Owner only; Owner adds staff via `addStaff` (owner PIN re-verified).
- Plans 1/3/6/12/24 months; early renewal keeps paid days. Expiry day active, then 7-day read-only grace, then blocked; suspended blocks immediately.
- Sync: demo separate, toggle default OFF; real shop always auto-sync, toggle hidden.
- EXIT POINT: Settings full exit export JSON + per-table CSV (schemaVersion 1, see MEMBERSHIP.md) plus admin export; staff metadata only, no PIN/hash/salt/token anywhere. Regular backup prompted when >=24h old.

## Backend admin organised (2026-12-27)
- membership-admin.html: one row per shop (latest subscription), shops with
  no subscription shown, urgent first (expired > none > grace > suspended >
  expiring > active). Search code/shop/owner/mobile (Bangla digits ok),
  status + plan (1/3/6/12/24/none) filters, clickable summary chips with
  total + this-month collected, days-left, total/last payment, staff count.
- One-tap Renew (fills subscription form, plan kept, expiry preview) and
  Edit (fills shop form, PIN blank); suspend asks confirm; WhatsApp renewal
  per shop; payments list follows search; logout + 30-min countdown auto-lock.
- Admin key/token still never stored (URL only); BN/EN; mobile table scrolls.
  Client POS untouched (membership.js only gained a pure admin function).

## Backend-only setup/plan + expired blank page (run106, 2026-12-27)
- Client Settings no longer shows: Google Sheet/Apps Script sync URL,
  branch sync token, membership setup (mode/shop code/Membership Apps
  Script URL), or membership plan selection. Plan per shop is selected
  backend-side in membership-admin.html; device setup values
  (settings.sheetUrl/branchToken/membershipMode/shopCode/
  membershipApiUrl) are configured by us at install time in state and
  are preserved untouched by client Settings saves.
- Subscription ended (expired after 7-day grace, none, or suspended):
  login becomes a blank page — "আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে।
  রিনিউ করুন" + WhatsApp renew button to 01323579979
  (wa.me/8801323579979, prefilled with shop name + shop code).
  Grace period unchanged: 7 read-only days first.

## Backend admin: duplicate guard, filtered CSV, audit, backup (2026-12-27)
- Duplicate payment warning: typing a Txn ID already recorded shows a red
  warning with the old shop/amount/date; same shop + same amount today
  shows an amber warning. Saving asks confirm first; only then is
  `allowDuplicate:true` sent. Membership.gs also blocks a duplicate Txn
  server-side (before writing any subscription/payment row) — this part
  needs Membership.gs redeployed; the page warning works with the old
  backend too.
- Payments: month + method filter on top of search, filtered count/total,
  up to 100 rows shown. Filtered shops CSV and filtered payments CSV
  download exactly what the current filters show (no PIN/hash/token).
- Audit view: newest 50 AdminAudit entries (action/shop/detail), follows
  the search box. Needs Membership.gs redeployed (adminList now returns
  the last 200 audit rows; adminExport includes the audit table) —
  until then the page says so plainly and everything else works.
- Backup status: page remembers only the last export date in this
  browser and warns when it is 24h+ old / never. Admin key/token still
  never stored. CSP + no-referrer added; lock/logout clears lists,
  search, PIN and payment fields from the screen.
- Client POS untouched (index/app/styles unchanged; membership.js?v=4).

## Backend admin: follow-up queue + monthly summary (2026-12-27)
- "🎯 আজকের ফলো-আপ" at the top of the shop list: every shop needing
  action today, most urgent first (expired → grace → no subscription →
  suspended → expiring ≤7d → expiring in 8–14d "soon"), each with one
  plain BN/EN action line, expiry/days-left, one-tap Renew and WhatsApp
  reminder. Shops without a valid BD mobile are flagged (no WhatsApp
  button) so the number can be fixed in Edit. Empty queue = all fine.
- Payments: last-6-months collection chips (month · ৳total · count,
  empty months shown as 0); tapping a chip filters payments to that
  month. Works with the existing search/method filter + filtered CSV.
- Pure PosMembership.adminFollowUpQueue / adminMonthlyPayments — no
  Membership.gs change or redeploy needed. Admin key/token still never
  stored; lock/logout clears the new sections too. BN/EN, mobile
  table scroll. Client POS untouched (membership.js?v=5 in admin only).

## Backend admin: saved-shop dropdown + full mobile (2026-12-27, Omi 13:37)
- Subscription / renew / payment form (one form serves all three) and the
  Add/update shop form: the Shop code field now has a dropdown of saved
  shops under it (urgent first, "DHK-001 — Shop name (Owner) · expiry").
  Picking one fills the code (renew form also sets that shop's current
  plan; shop form fills name/owner/mobile/address, PIN stays blank).
  Typing a code by hand still works, with saved-shop suggestions while
  typing and a hint line: selected shop + status/expiry, or a warning
  when the typed code has no saved shop. Options come from the last
  adminList after sign-in; lock/logout clears codes, dropdowns and hints.
- Fully mobile responsive for phone-only use: forms and toolbars stack
  in one column, inputs/buttons are 50px tap targets (16px input text,
  no zoom jump), action buttons grow/wrap instead of squeezing, chips
  are thumb-sized, and tables scroll sideways at a readable width with
  the shop column stuck on the left — nothing is horizontally squeezed.
- Pure PosMembership.adminShopOptions — no Membership.gs change or
  redeploy needed. Admin key/token still never stored. BN/EN. Client
  POS untouched (membership.js?v=8 in admin only).

## Backend admin: organised sections, side menu, mobile bottom nav (2026-12-27)
- After sign-in the page is split into separate sections in this order:
  Dashboard/Follow-up (follow-up queue + expiry calendar), Shops (search/
  filter/list/detail + add/update shop form), Membership/Renew (subscription/
  renew/payment form with saved-shop dropdown), Payments, Audit,
  Export/Backup, Data check.
- Desktop: sticky side menu on the left; tapping jumps to the section and
  the current section stays highlighted while scrolling.
- Mobile (≤860px): the same menu becomes an app-like bottom navigation bar
  (fixed, icon + short BN/EN label, 58px tap targets, safe-area padding,
  sideways scroll if needed); forms still stack in one column with big
  tap targets. Nav and sections stay hidden until sign-in and hide again
  on lock/logout. No Membership.gs change or redeploy; admin key/token
  never stored; client POS untouched.
