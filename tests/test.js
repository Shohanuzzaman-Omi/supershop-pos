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

console.log('\nAll ' + passed + ' tests passed.');
