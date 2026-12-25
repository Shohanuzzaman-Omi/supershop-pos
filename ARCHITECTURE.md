# Multi-Branch Architecture — "BranchLedger" on Google Sheets

Goal: several branches (and several tills per branch) run one POS on a
**Google Sheet database** — no MySQL, no paid server — without duplicate
sales, overwritten stock, or lost offline work. This document is the design;
`apps-script/Code.gs` (server) and the sync layer in `app.js` (client)
implement it. Setup steps: `SETUP-SHEET.md`.

## The one idea

**Never overwrite. Append events, derive everything else.**

A spreadsheet is a terrible database for absolute values (`stock = 48`):
two branches writing the same cell race, and the loser silently wins.
But a spreadsheet is an excellent **append-only log**. So:

- Every mutation is an **event**: `SALE_CREATED`, `SALE_RETURNED`,
  `PURCHASE_RECEIVED`, `STOCK_ADJUSTED`, `BAKI_RECEIVED`, `CASH_MOVEMENT`,
  `TRANSFER_OUT`, `TRANSFER_IN`, `PRODUCT_UPSERT`, `PRICE_CHANGED`.
- Stock, baki balances and HQ totals are **derived by replaying events**
  (sum of deltas). Two tills selling the same product both append `-1`;
  the sum is right regardless of order. Nothing can be overwritten.
- Corrections are **compensating events** (a return, a stock adjustment),
  never edits to history. The log is the audit trail.

## Branch partitioning (single-writer per partition)

One HQ workbook. Each branch owns exactly one partition tab and is the
only writer to it (via the Apps Script, the single routing writer):

| Tab | Writer | Contents |
|---|---|---|
| `Events_<BRANCH>` (e.g. `Events_MIRPUR-01`) | that branch only | append-only event log, `serverSeq` order |
| `_Idempotency` | script | `eventId → partition, serverSeq, status` index |
| `Catalog` | HQ / version-checked updates | products + `version` per product |
| `Transfers` | script | two-leg transfer ledger (out / in) |
| `StockSnapshot` | script (derived cache) | branch×product qty, rebuildable from events |
| `Sales` / `SaleItems` / `Payments` | script (derived) | flat reporting views of `SALE_CREATED` |
| `Branches` | script | registry + last-sync heartbeat |
| `Audit` / `Conflicts` | script | sensitive events / rejected-or-stale writes |
| `HQ_Rollup` | script + `SUM` formulas | per branch/day sales, returns, cash, baki |

Partitioning buys: no cross-branch write contention, per-branch tab
protection, a corrupt partition never blocks other branches, and each
partition can be archived/rotated independently (see Limits).

## Event envelope

```json
{ "schemaVersion": 2, "eventId": "<uuid>", "branchId": "MIRPUR-01",
  "deviceId": "DEV-AB12CD34", "deviceSeq": 123, "type": "SALE_CREATED",
  "entityId": "INV-MIRPUR-01-000123", "baseVersion": null, "actor": "",
  "occurredAt": "2026-12-26T10:15:00.000Z", "payload": { … },
  "checksum": "fnv1a-hex" }
```

- `eventId` (UUID) is the **idempotency key**. The script checks
  `_Idempotency` under `LockService` before appending; a retried batch
  (lost response, double-tap Sync, offline replay) acks `duplicate` and
  changes nothing. Verified by test: full batch re-sync = 0 new rows.
- `deviceSeq` is a per-device monotonic counter; invoice numbers are
  `INV-<BRANCH>-<seq6>` so two branches/tills offline can never mint the
  same invoice (the old timestamp invoice could collide).
- `serverSeq` is assigned by the script on ingest = the partition's total
  order. Client clocks are never trusted for ordering (`occurredAt` is
  display/audit only).
- `checksum` (FNV-1a over the envelope + payload) catches truncated or
  tampered payloads → `rejected` + a `Conflicts` row, never half-applied.

## Client outbox & ack protocol

- The POS appends every event to a local **outbox** first (online or
  offline — billing never blocks on the network), then syncs in batches.
- The script acks **per event**: `inserted` / `duplicate` clear the
  outbox; `conflict` / `rejected` move the event to a visible
  **dead-letter** in Settings for HQ review (never silently dropped);
  un-acked events stay queued. Retry backoff: 1s→2s→…→60s cap.
- An event is **never cleared without an ack**. (Bug fixed in v2: online
  sales were never queued, so they never reached the Sheet; and Sync with
  no URL used to clear the queue pretending success.)

## Conflict rules (deterministic, by data kind)

| Kind | Rule |
|---|---|
| Facts: sale, return, purchase, cash, baki payment | Never conflict, never rejected for stock. A sale that drives derived stock negative is accepted and flagged `negative_stock` for HQ (lost sale ≫ wrong stock count). |
| Master data: product/price/customer | Version-checked. Update carries `baseVersion`; if the server version moved, the write becomes a `Conflicts` row + `conflict` ack — rebase from `Catalog`, never silent overwrite. Sale payloads snapshot the price actually charged, so a later price change never rewrites history ("server wins future price, snapshot wins past"). |
| Stock transfer | Two-leg ledger keyed by `transferId`: `TRANSFER_OUT` at source (−stock, in-transit), `TRANSFER_IN` at destination (+stock), matched by `transferId`, each leg idempotent. A second leg of the same kind = conflict. Unmatched OUT = in-transit report (`?action=pull` lists inbound for the destination); IN without OUT = `orphan_in` flag. |
| Baki balance | Derived sum (given − received − returns-adjusted). Limit is checked locally at sale time (possibly stale) and re-derivable at HQ; over-limit after merge is an HQ flag, not a rejected sale. |

## HQ rollup & pull

- `rebuildRollup()` (manual, time-trigger, or `GET ?action=rollup`)
  replays every `Events_*` partition into `HQ_Rollup` per branch/day with
  live `SUM` totals. Derived views (`StockSnapshot`, `Sales`, …) can be
  deleted and rebuilt from the partitions at any time — partitions are
  the truth.
- `GET ?action=pull&branchId=X` returns the versioned `Catalog` and
  inbound in-transit transfers for branch X. `?action=stock&branchId=X`
  returns derived branch stock. `?action=ping` is the health check.

## Security

- Script Property `BRANCH_TOKENS` = `{"MIRPUR-01":"…","UTTARA-01":"…"}`.
  A token can only write **its own** partition; an event naming another
  branch is rejected. Tokens live in POS Settings per branch.
- The Web App is deployed "Anyone" (POS posts without Google login), so
  tokens + keeping the `/exec` URL private are the access control. Unset
  tokens = demo mode only.
- Protect the workbook: only HQ edits `Catalog`/core tabs by hand;
  partition tabs are append-only by convention + tab protection.

## Limits & scaling (honest)

- Sheets caps (~10M cells/workbook, Apps Script quotas, ~30s lock waits)
  suit a handful of branches × hundreds of sales/day, not a national chain.
- Rotate yearly: new workbook per year, or archive `Events_<BRANCH>` to
  `Events_<BRANCH>_2026` and start fresh with a `StockSnapshot` checkpoint
  (opening balances as `STOCK_ADJUSTED` events). Keep `_Idempotency` with
  the archive so old retries still dedupe.
- Batch size is capped client-side (200 events/post); bulk `setValues`
  appends keep each ingest to a handful of Sheet calls.
- This is not a certified EFD/accounting system; verify NBR Mushak/EFD
  requirements before commercial use (see README warning).

## Verification

- `node tests/test.js` — pure logic incl. replay idempotency, duplicate
  transfer leg, negative-stock/in-transit flags, ack/dead-letter handling.
- `node tests/apps-script.test.js` — `Code.gs` executed in Node against a
  mocked SpreadsheetApp: two-branch partitions, duplicate re-sync, token
  enforcement, stale-price conflict, transfer legs, checksum rejection,
  HQ rollup, legacy v1 payload compatibility.
- Live Google deployment still needs one real-account smoke test
  (`SETUP-SHEET.md` §Test) — the mock proves logic, not Google quotas.
