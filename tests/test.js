'use strict';
/* Node tests for pure POS logic. Run: node tests/test.js */
const assert = require('assert');
const L = require('../app.js');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

// 1. Totals + VAT inclusive extraction
test('calcTotals VAT inclusive', () => {
  const r = L.calcTotals([{ price: 115, qty: 2, vatRate: 15 }, { price: 100, qty: 1, vatRate: 0 }], 0);
  assert.strictEqual(r.subtotal, 330);
  assert.strictEqual(r.total, 330);
  assert.strictEqual(r.vat, 30); // 230 * 15/115
  assert.strictEqual(r.netExVat, 300);
});
test('calcTotals with 10% discount', () => {
  const r = L.calcTotals([{ price: 115, qty: 1, vatRate: 15 }], 10);
  assert.strictEqual(r.discount, 11.5);
  assert.strictEqual(r.total, 103.5);
  assert.strictEqual(r.vat, 13.5); // 103.5 * 15/115
});

// 2. FEFO allocation — earliest expiry first
test('FEFO allocation order', () => {
  const batches = [
    { id: 'B-late', qty: 10, expiry: '2027-06-01' },
    { id: 'B-early', qty: 3, expiry: '2027-01-10' },
    { id: 'B-mid', qty: 5, expiry: '2027-03-01' },
  ];
  const r = L.fefoAllocate(batches, 6);
  assert.deepStrictEqual(r.allocations.map(a => [a.batchId, a.qty]),
    [['B-early', 3], ['B-mid', 3]]);
  assert.strictEqual(r.shortage, 0);
  const applied = L.applyFefoToBatches(batches, 6);
  assert.strictEqual(applied.batches.find(b => b.id === 'B-early').qty, 0);
  assert.strictEqual(applied.batches.find(b => b.id === 'B-mid').qty, 2);
  assert.strictEqual(applied.batches.find(b => b.id === 'B-late').qty, 10);
});
test('FEFO shortage reported', () => {
  const r = L.fefoAllocate([{ id: 'B1', qty: 2, expiry: '2027-01-01' }], 5);
  assert.strictEqual(r.shortage, 3);
  assert.strictEqual(r.fulfilled, false);
});

// 3. Split payment balance + change
test('split balance exact and change', () => {
  const exact = L.splitBalance(500, [{ method: 'cash', amount: 200 }, { method: 'bkash', amount: 300, txnId: 'X1' }]);
  assert.strictEqual(exact.balanced, true);
  assert.strictEqual(exact.remaining, 0);
  const over = L.splitBalance(500, [{ method: 'cash', amount: 1000 }]);
  assert.strictEqual(over.change, 500);
  const short = L.splitBalance(500, [{ method: 'cash', amount: 400 }]);
  assert.strictEqual(short.remaining, 100);
  assert.strictEqual(short.balanced, false);
});

// 4. Duplicate txn + required txn ID
test('duplicate txn detection (case-insensitive, vs history)', () => {
  assert.strictEqual(L.checkDuplicateTxn([{ method: 'bkash', amount: 10, txnId: 'ABC1' }], ['abc1']).duplicate, true);
  assert.strictEqual(L.checkDuplicateTxn(
    [{ method: 'bkash', amount: 10, txnId: 'T1' }, { method: 'nagad', amount: 10, txnId: 't1' }], []).duplicate, true);
  assert.strictEqual(L.checkDuplicateTxn([{ method: 'bkash', amount: 10, txnId: 'NEW9' }], ['OLD1']).duplicate, false);
});
test('validatePayments requires txn ID for bKash/Nagad/card', () => {
  const bad = L.validatePayments(100, [{ method: 'bkash', amount: 100 }], []);
  assert.strictEqual(bad.ok, false);
  const good = L.validatePayments(100, [{ method: 'bkash', amount: 100, txnId: 'BK123' }], []);
  assert.strictEqual(good.ok, true);
  const dup = L.validatePayments(100, [{ method: 'nagad', amount: 100, txnId: 'BK123' }], ['BK123']);
  assert.strictEqual(dup.ok, false);
});

// 5. Baki limit
test('baki limit check', () => {
  const cust = { balance: 3200, limit: 4000 };
  assert.strictEqual(L.checkBakiLimit(cust, 500).allowed, true);
  const over = L.checkBakiLimit(cust, 1000);
  assert.strictEqual(over.allowed, false);
  assert.strictEqual(over.requiresPin, true);
  assert.strictEqual(over.overBy, 200);
  assert.strictEqual(over.newBalance, 4200);
});

// 6. Quotation does not change stock
test('quotation no stock change', () => {
  const products = [{ id: 'P1', stock: 10, batches: [{ id: 'B1', qty: 10, expiry: '2027-01-01' }] }];
  const after = L.quotationStockEffect(products, [{ productId: 'P1', qty: 4 }]);
  assert.strictEqual(after[0].stock, 10);
  assert.strictEqual(after[0].batches[0].qty, 10);
  after[0].stock = 0;
  assert.strictEqual(products[0].stock, 10); // deep copy, original untouched
});

// 7. Offline queue idempotent enqueue + sync
test('offline queue idempotent', () => {
  let q = [];
  q = L.enqueueSale(q, { uuid: 'u-1', total: 100 });
  q = L.enqueueSale(q, { uuid: 'u-1', total: 100 }); // duplicate enqueue ignored
  q = L.enqueueSale(q, { uuid: 'u-2', total: 200 });
  assert.strictEqual(q.length, 2);
  const first = L.syncQueue(q, ['u-1', 'u-2']);
  assert.strictEqual(first.queue.length, 0);
  assert.deepStrictEqual(first.cleared.sort(), ['u-1', 'u-2']);
  const second = L.syncQueue(first.queue, ['u-1', 'u-2']); // re-sync clears nothing twice
  assert.strictEqual(second.queue.length, 0);
  assert.strictEqual(second.cleared.length, 0);
  const partial = L.syncQueue(q, ['u-1']);
  assert.strictEqual(partial.queue.length, 1);
  assert.strictEqual(partial.queue[0].uuid, 'u-2');
});

// 8. Amount in words BN + EN (receipt / Mushak)
test('amount in words English', () => {
  assert.strictEqual(L.amountInWordsEn(0), 'Zero Taka Only');
  assert.strictEqual(L.amountInWordsEn(1250), 'One Thousand Two Hundred Fifty Taka Only');
  assert.strictEqual(L.amountInWordsEn(100000), 'One Lakh Taka Only');
});
test('amount in words Bangla', () => {
  assert.strictEqual(L.amountInWordsBn(0), 'শূন্য টাকা মাত্র');
  assert.ok(L.amountInWordsBn(1250).includes('এক হাজার'));
  assert.ok(L.amountInWordsBn(1250).endsWith('টাকা মাত্র'));
  assert.ok(L.amountInWordsBn(100000).includes('লক্ষ'));
});

// 9. Sales return against original invoice
test('calcReturn refunds price actually paid (after discount), VAT split', () => {
  const sale = { invoice: 'INV-1', discountPct: 10, items: [
    { productId: 'P1', nameEn: 'Soap', nameBn: 'সাবান', price: 115, qty: 3, vatRate: 15 },
    { productId: 'P2', nameEn: 'Rice', nameBn: 'চাল', price: 100, qty: 2, vatRate: 0 }] };
  const r = L.calcReturn(sale, [{ productId: 'P1', qty: 2, restock: true }], []);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.refundTotal, 207); // 115*2*0.9
  assert.strictEqual(r.vatTotal, 27); // 207*15/115
  assert.strictEqual(r.lines[0].restock, true);
});
test('calcReturn caps qty at sold minus already returned; restock choice kept', () => {
  const sale = { invoice: 'INV-1', discountPct: 0, items: [
    { productId: 'P1', nameEn: 'Soap', nameBn: 'সাবান', price: 50, qty: 3, vatRate: 0 }] };
  const prior = [{ invoice: 'INV-1', items: [{ productId: 'P1', qty: 2 }] },
                 { invoice: 'INV-OTHER', items: [{ productId: 'P1', qty: 3 }] }];
  const over = L.calcReturn(sale, [{ productId: 'P1', qty: 2 }], prior);
  assert.strictEqual(over.ok, false); // only 1 left returnable
  const damaged = L.calcReturn(sale, [{ productId: 'P1', qty: 1, restock: false }], prior);
  assert.strictEqual(damaged.ok, true);
  assert.strictEqual(damaged.refundTotal, 50);
  assert.strictEqual(damaged.lines[0].restock, false); // refund without restock
  assert.strictEqual(L.calcReturn(sale, [{ productId: 'P9', qty: 1 }], []).ok, false);
  assert.strictEqual(L.calcReturn(sale, [], []).ok, false);
  assert.strictEqual(L.calcReturn(null, [{ productId: 'P1', qty: 1 }], []).ok, false);
});

// 10. Petty cash / drawer expected cash
test('drawerExpected counts float, cash sales, refunds, baki cash and petty in/out', () => {
  const d = L.drawerExpected({ float: 2000, cashSales: 5000, cashRefunds: 300, bakiCash: 500,
    movements: [{ type: 'in', amount: 100 }, { type: 'out', amount: 200 }, { type: 'out', amount: 50.5 }] });
  assert.strictEqual(d.pettyIn, 100); assert.strictEqual(d.pettyOut, 250.5);
  assert.strictEqual(d.expected, 7049.5);
  assert.strictEqual(L.drawerExpected({}).expected, 0);
});
test('validateCashMovement requires type, positive amount and reason', () => {
  assert.strictEqual(L.validateCashMovement({ type: 'out', amount: 200, reason: 'rickshaw fare' }).ok, true);
  assert.strictEqual(L.validateCashMovement({ type: 'out', amount: 200, reason: '  ' }).ok, false);
  assert.strictEqual(L.validateCashMovement({ type: 'out', amount: 0, reason: 'x' }).ok, false);
  assert.strictEqual(L.validateCashMovement({ type: 'sideways', amount: 10, reason: 'x' }).ok, false);
});


// 11. Multi-branch event sync (BranchLedger)
test('branch invoice numbers cannot collide across branches', () => {
  assert.strictEqual(L.branchInvoice('MIRPUR-01', 7), 'INV-MIRPUR-01-000007');
  assert.notStrictEqual(L.branchInvoice('MIRPUR-01', 7), L.branchInvoice('UTTARA-01', 7));
  assert.strictEqual(L.sanitizeBranchId(' mirpur 01! '), 'MIRPUR01');
  assert.strictEqual(L.sanitizeBranchId(''), 'MAIN');
});
test('event envelope checksum detects tampering', () => {
  const ev = L.makeEvent({ branchId: 'MIRPUR-01', deviceId: 'DEV-1', deviceSeq: 3,
    type: 'SALE_CREATED', entityId: 'INV-MIRPUR-01-000003', payload: { total: 500 } });
  assert.strictEqual(L.verifyEvent(ev).ok, true);
  const tampered = JSON.parse(JSON.stringify(ev)); tampered.payload.total = 5;
  assert.strictEqual(L.verifyEvent(tampered).ok, false);
});
test('outbox enqueue + ack handling: partial ack, duplicate, conflict dead-letter', () => {
  const mk = n => L.makeEvent({ eventId: 'e' + n, branchId: 'MAIN', deviceId: 'D', deviceSeq: n, type: 'CASH_MOVEMENT', payload: {} });
  let q = []; q = L.enqueueEvent(q, mk(1)); q = L.enqueueEvent(q, mk(1)); // dup ignored
  q = L.enqueueEvent(q, mk(2)); q = L.enqueueEvent(q, mk(3)); q = L.enqueueEvent(q, mk(4));
  assert.strictEqual(q.length, 4);
  const res = L.applyAcks(q, [
    { eventId: 'e1', status: 'inserted', serverSeq: 10 },
    { eventId: 'e2', status: 'duplicate' },
    { eventId: 'e3', status: 'conflict', reason: 'stale baseVersion' }]);
  assert.deepStrictEqual(res.cleared, ['e1', 'e2']);
  assert.strictEqual(res.deadLetter.length, 1);
  assert.strictEqual(res.deadLetter[0].reason, 'stale baseVersion');
  assert.deepStrictEqual(res.queue.map(e => e.eventId), ['e4']); // un-acked stays
});
test('master-data version decision: stale writer conflicts, never overwrites', () => {
  assert.strictEqual(L.decideMasterUpdate(5, 5).accept, true);
  assert.strictEqual(L.decideMasterUpdate(5, 4).conflict, true);
  assert.strictEqual(L.decideMasterUpdate(undefined, 0).accept, true);
  assert.strictEqual(L.nextBackoffMs(0), 1000);
  assert.strictEqual(L.nextBackoffMs(10), 60000);
});
test('replay: two branches, idempotent re-replay, stock/baki/transfer derived', () => {
  const ev = (id, br, type, payload) => L.makeEvent({ eventId: id, branchId: br, deviceId: 'D', deviceSeq: 1, type, payload });
  const events = [
    ev('a1', 'MIRPUR-01', 'PURCHASE_RECEIVED', { productId: 'P1', qty: 100 }),
    ev('a2', 'MIRPUR-01', 'SALE_CREATED', { total: 500, customerId: 'C1',
      items: [{ productId: 'P1', qty: 3 }], payments: [{ method: 'baki', amount: 200 }, { method: 'cash', amount: 300 }] }),
    ev('b1', 'UTTARA-01', 'SALE_CREATED', { total: 300, customerId: 'C1',
      items: [{ productId: 'P1', qty: 2 }], payments: [{ method: 'cash', amount: 300 }] }),
    ev('a3', 'MIRPUR-01', 'TRANSFER_OUT', { transferId: 'TR1', toBranch: 'UTTARA-01', items: [{ productId: 'P1', qty: 10 }] }),
    ev('b2', 'UTTARA-01', 'TRANSFER_IN', { transferId: 'TR1', fromBranch: 'MIRPUR-01', items: [{ productId: 'P1', qty: 10 }] }),
    ev('b3', 'UTTARA-01', 'TRANSFER_IN', { transferId: 'TR1', fromBranch: 'MIRPUR-01', items: [{ productId: 'P1', qty: 10 }] }), // duplicate leg
    ev('a4', 'MIRPUR-01', 'BAKI_RECEIVED', { customerId: 'C1', amount: 50 }),
    ev('a5', 'MIRPUR-01', 'SALE_RETURNED', { refundTotal: 100, method: 'cash', items: [{ productId: 'P1', qty: 1, restock: true }] }),
  ];
  const r = L.replayEvents(events.concat(events)); // full duplicate re-sync
  assert.strictEqual(r.duplicatesSkipped, events.length);
  assert.strictEqual(r.stock['MIRPUR-01'].P1, 100 - 3 - 10 + 1);
  assert.strictEqual(r.stock['UTTARA-01'].P1, -2 + 10); // duplicate leg ignored
  assert.strictEqual(r.baki.C1, 150);
  assert.strictEqual(r.salesByBranch['MIRPUR-01'], 500);
  assert.strictEqual(r.transfers.TR1.status, 'received');
  assert.ok(r.flags.some(f => f.kind === 'duplicate_transfer_leg'));
  assert.ok(!r.flags.some(f => f.kind === 'negative_stock'));
});
test('replay flags negative stock and in-transit/orphan transfers instead of rejecting sales', () => {
  const ev = (id, br, type, payload) => L.makeEvent({ eventId: id, branchId: br, deviceId: 'D', deviceSeq: 1, type, payload });
  const r = L.replayEvents([
    ev('x1', 'MAIN', 'SALE_CREATED', { total: 10, items: [{ productId: 'P9', qty: 5 }], payments: [] }),
    ev('x2', 'MAIN', 'TRANSFER_OUT', { transferId: 'TR2', toBranch: 'UTTARA-01', items: [{ productId: 'P9', qty: 1 }] }),
    ev('x3', 'UTTARA-01', 'TRANSFER_IN', { transferId: 'TR3', fromBranch: 'MAIN', items: [{ productId: 'P9', qty: 1 }] }),
  ]);
  assert.strictEqual(r.stock.MAIN.P9, -6);
  assert.ok(r.flags.some(f => f.kind === 'negative_stock'));
  assert.strictEqual(r.transfers.TR2.status, 'in_transit');
  assert.strictEqual(r.transfers.TR3.status, 'orphan_in');
});


// Sales List + Quotation List logic
test('quotation numbers never collide with sale invoices', () => {
  assert.strictEqual(L.quotationNumber('MIRPUR-01', 1), 'QTN-MIRPUR-01-000001');
  assert.strictEqual(L.quotationNumber('main', 42), 'QTN-MAIN-000042');
  assert.notStrictEqual(L.quotationNumber('MAIN', 1), L.branchInvoice('MAIN', 1));
});
test('docPaymentSummary paid / partial / full baki', () => {
  assert.strictEqual(L.docPaymentSummary({ total: 500, payments: [{ method: 'cash', amount: 500 }] }).status, 'paid');
  const part = L.docPaymentSummary({ total: 500, payments: [{ method: 'cash', amount: 300 }, { method: 'baki', amount: 200 }] });
  assert.deepStrictEqual([part.status, part.paidNow, part.baki], ['partial', 300, 200]);
  assert.strictEqual(L.docPaymentSummary({ total: 500, payments: [{ method: 'baki', amount: 500 }] }).status, 'baki');
});
test('quotationStatus open/expired/converted/cancelled', () => {
  assert.strictEqual(L.quotationStatus({ status: 'open', validUntil: '2026-12-30' }, '2026-12-26'), 'open');
  assert.strictEqual(L.quotationStatus({ status: 'open', validUntil: '2026-12-25' }, '2026-12-26'), 'expired');
  assert.strictEqual(L.quotationStatus({ status: 'converted', validUntil: '2026-12-25' }, '2026-12-26'), 'converted');
  assert.strictEqual(L.quotationStatus({ status: 'cancelled' }, '2026-12-26'), 'cancelled');
});
test('searchDocuments text/date/status/method filters, newest first', () => {
  const docs = [
    { invoice: 'MAIN-000001', date: '2026-12-20', at: '2026-12-20T10:00:00Z', customerName: 'রহিম উদ্দিন', customerPhone: '01711000001', total: 500, payments: [{ method: 'bkash', amount: 300, txnId: 'BKX9' }, { method: 'baki', amount: 200 }], items: [{ nameBn: 'মিনিকেট চাল', nameEn: 'Rice' }] },
    { invoice: 'MAIN-000002', date: '2026-12-26', at: '2026-12-26T10:00:00Z', customerName: 'Walk-in', total: 100, payments: [{ method: 'cash', amount: 100 }], items: [{ nameBn: 'লবণ', nameEn: 'Salt' }] },
  ];
  assert.strictEqual(L.searchDocuments(docs, {})[0].invoice, 'MAIN-000002');
  assert.strictEqual(L.searchDocuments(docs, { query: 'রহিম bkash' }).length, 1);
  assert.strictEqual(L.searchDocuments(docs, { query: '01711000001' }).length, 1);
  assert.strictEqual(L.searchDocuments(docs, { query: 'BKX9' }).length, 1);
  assert.strictEqual(L.searchDocuments(docs, { from: '2026-12-21' }).length, 1);
  assert.strictEqual(L.searchDocuments(docs, { status: 'partial' }).length, 1);
  assert.strictEqual(L.searchDocuments(docs, { method: 'cash' }).length, 1);
  assert.strictEqual(L.searchDocuments(docs, { query: 'nonexistent' }).length, 0);
});
test('summarizeDocuments totals', () => {
  const s = L.summarizeDocuments([
    { total: 500, vat: 20, discount: 10, profit: 80, payments: [{ method: 'cash', amount: 300 }, { method: 'baki', amount: 200 }] },
    { total: 100, vat: 5, discount: 0, profit: 15, payments: [{ method: 'cash', amount: 100 }] }]);
  assert.deepStrictEqual([s.count, s.total, s.paidNow, s.baki, s.vat], [2, 600, 400, 200, 25]);
});
test('quotationConversionCheck shortage + price drift', () => {
  const q = { items: [{ productId: 'P1', nameEn: 'Rice', qty: 10, price: 100 }, { productId: 'P2', nameEn: 'Oil', qty: 2, price: 50 }] };
  const bad = L.quotationConversionCheck(q, [{ id: 'P1', stock: 4, price: 110 }, { id: 'P2', stock: 9, price: 50 }]);
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.shortages[0].shortage, 6);
  assert.strictEqual(bad.priceChanges.length, 1);
  assert.strictEqual(L.quotationConversionCheck(q, [{ id: 'P1', stock: 10, price: 100 }, { id: 'P2', stock: 2, price: 50 }]).ok, true);
});

console.log('\nAll ' + passed + ' tests passed.');
