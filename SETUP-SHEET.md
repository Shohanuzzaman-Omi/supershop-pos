# Google Sheet Multi-Branch Sync Setup (BranchLedger v2)

One HQ Google Sheet becomes the multi-branch database: each branch appends
events to its own partition tab (`Events_<BRANCH>`); stock, baki and HQ
totals are derived from the event log. Design: `ARCHITECTURE.md`.
The POS still works fully offline without this — events wait in the
branch outbox until the Sheet acks them.

## 1. Create the HQ workbook
[sheets.google.com](https://sheets.google.com) → Blank spreadsheet →
name it e.g. `Super Shop POS — HQ`.

## 2. Add the Apps Script
Extensions → Apps Script → delete the default `Code.gs` → paste the full
contents of `apps-script/Code.gs` from this project → Save.

## 3. Run setup once
Select the `setup` function → Run → approve access (this spreadsheet only).
Creates: `Branches`, `Catalog`, `Sales`, `SaleItems`, `Customers`,
`Payments`, `Transfers`, `StockSnapshot`, `Audit`, `Conflicts`,
`_Idempotency`, `HQ_Rollup`. Branch partitions (`Events_MIRPUR-01`, …)
are created automatically on each branch's first sync. Re-running is safe.

## 4. Set branch tokens (do this before real use)
Apps Script → Project Settings → Script Properties → add:
- Property: `BRANCH_TOKENS`
- Value: `{"MIRPUR-01":"choose-a-secret","UTTARA-01":"another-secret"}`

Each branch gets only its own token; it can write only its own partition.
Without this property anyone with the Web App URL can post (demo only).

## 5. Deploy as a Web App
Deploy → New deployment → Web app → Execute as **Me** → Who has access
**Anyone** → Deploy → copy the `/exec` URL. Keep it private.
After editing `Code.gs` later: Deploy → Manage deployments → edit →
new version (the URL stays the same).

## 6. Connect each branch POS
POS → Settings → set **Branch ID** (e.g. `MIRPUR-01`), branch name,
**branch sync token**, and the Sheet sync URL → Save settings.
Every till in the same branch uses the same Branch ID; each device gets
its own Device ID automatically. Invoice numbers become
`INV-MIRPUR-01-000123` — unique across branches even offline.

## 7. Test (two branches, idempotency, conflict)
1. Branch A: make a sale (online or offline) → Settings → **Sync Now**.
   Outbox clears; `Events_MIRPUR-01`, `Sales`, `StockSnapshot` gain rows.
2. Press **Sync Now** again / re-send: nothing duplicates (UUID dedupe).
3. Branch B (another browser, Branch ID `UTTARA-01` + its token): sale →
   Sync → its own `Events_UTTARA-01` partition appears; A's tab untouched.
4. HQ view: open `HQ_Rollup`, or visit `<exec-url>?action=rollup`, then
   `?action=stock&branchId=MIRPUR-01` and
   `?action=pull&branchId=UTTARA-01` (catalog + inbound transfers).
5. Optional: add a time trigger for `rebuildRollup` (Apps Script →
   Triggers → hourly) so HQ totals stay fresh without manual runs.

## How sync behaves
- Sale/return/purchase/cash events enter the outbox immediately, online
  or offline. Sync posts batches (≤200) and clears only acked events.
- `duplicate` acks clear safely; `conflict`/`rejected` events move to the
  Settings dead-letter and a `Conflicts` row — HQ reviews, billing never
  blocks. No URL configured = events stay queued (never fake-cleared).
- Stock is derived from event deltas; a sale beyond stock is accepted
  and flagged `negative_stock` rather than lost.
- Legacy v1 deployments still mirror sales (the POS sends a legacy
  `sales` array alongside events; the v2 script ignores it).

## Troubleshooting
- **Queue not clearing:** URL must end `/exec` (not `/dev`), access
  "Anyone", re-deploy after editing `Code.gs`.
- **Invalid branch token:** token in POS Settings must match
  `BRANCH_TOKENS` for that exact Branch ID.
- **Conflicts appearing:** stale price/product update or duplicate
  transfer leg — see `Conflicts` tab reason; rebase from `Catalog`.
- **Duplicates:** should not happen; never delete rows from
  `_Idempotency` or partition tabs by hand.
- **Compliance:** this Sheet is an operational ledger, not a certified
  EFD/accounting record — verify NBR EFD/Mushak rules before commercial use.
