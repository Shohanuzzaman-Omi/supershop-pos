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

test('normalizeBdPhone canonicalises +880 / spaces / dashes, rejects bad', () => {
  assert.strictEqual(L.normalizeBdPhone('01711-000001'), '01711000001');
  assert.strictEqual(L.normalizeBdPhone('+880 1812 345678'), '01812345678');
  assert.strictEqual(L.normalizeBdPhone('8801912345678'), '01912345678');
  assert.strictEqual(L.normalizeBdPhone('01212345678'), ''); // 012 not a mobile prefix
  assert.strictEqual(L.normalizeBdPhone('0171100001'), '');  // too short
  assert.strictEqual(L.normalizeBdPhone(''), '');
});
test('quick-add customer: valid create with opening baki ledger', () => {
  const r = L.makeCustomer({ name: ' আব্দুল হক ', phone: '+8801712345678', address: 'Mirpur', limit: 5000, openingBalance: 1200 }, [], 'CNEW1', '2026-12-26');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.customer.phone, '01712345678');
  assert.strictEqual(r.customer.balance, 1200);
  assert.strictEqual(r.customer.walkIn, false);
  assert.deepStrictEqual(r.customer.ledger, [{ date: '2026-12-26', type: 'baki', amount: 1200, note: 'Opening due (quick add)' }]);
});
test('quick-add customer: duplicate phone blocked, existing returned', () => {
  const existing = [{ id: 'C01', name: 'রহিম উদ্দিন', phone: '01711000001', balance: 1450, limit: 5000 }];
  const r = L.makeCustomer({ name: 'Rahim Again', phone: '+8801711000001', limit: 1000 }, existing, 'CNEW2');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.duplicate.id, 'C01');
});
test('quick-add customer: name/phone/limit/opening validation', () => {
  assert.strictEqual(L.validateCustomer({ name: '', phone: '01712345678' }, []).ok, false);
  assert.strictEqual(L.validateCustomer({ name: 'Abul', phone: '12345' }, []).ok, false);
  assert.strictEqual(L.validateCustomer({ name: 'Abul', phone: '01712345678', limit: -5 }, []).ok, false);
  assert.strictEqual(L.validateCustomer({ name: 'Abul', phone: '01712345678', limit: 1000, openingBalance: 1500 }, []).ok, false);
  assert.strictEqual(L.validateCustomer({ name: 'Abul', phone: '01712345678', limit: 0, openingBalance: 0 }, []).ok, true);
});

// Auto-connected fields (discount / line / payment / purchase, both ways)
test('discountSync pct -> amount -> total', () => {
  const r = L.discountSync(1000, 'pct', 10);
  assert.deepStrictEqual([r.discount, r.total], [100, 900]);
});
test('discountSync amount -> pct + total, clamped to subtotal', () => {
  const r = L.discountSync(800, 'amount', 200);
  assert.deepStrictEqual([r.discountPct, r.total], [25, 600]);
  assert.strictEqual(L.discountSync(800, 'amount', 9999).total, 0);
  assert.strictEqual(L.discountSync(0, 'amount', 50).discountPct, 0);
});
test('discountSync payable total -> discount amount + pct (round-trip)', () => {
  const r = L.discountSync(333, 'total', 300);
  assert.strictEqual(r.discount, 33);
  assert.strictEqual(L.discountSync(333, 'pct', r.discountPct).total, 300);
});
test('lineSync qty/price/total each drive the others', () => {
  assert.deepStrictEqual([L.lineSync({qty:2,price:50},'qty',3).total], [150]);
  assert.strictEqual(L.lineSync({qty:2,price:50},'price',60).total, 120);
  const byTotal = L.lineSync({qty:4,price:50},'total',180);
  assert.deepStrictEqual([byTotal.price, byTotal.total], [45, 180]);
  assert.strictEqual(L.lineSync({qty:0,price:50},'total',100).ok, false);
  assert.strictEqual(L.lineSync({qty:2,price:50},'price',-5).ok, false);
});
test('fillRemaining puts unpaid balance into chosen method only', () => {
  const r = L.fillRemaining(500, [{method:'cash',amount:300}], 'bkash');
  assert.deepStrictEqual(r.map(p=>[p.method,p.amount]), [['cash',300],['bkash',200]]);
  const r2 = L.fillRemaining(500, [{method:'cash',amount:300},{method:'baki',amount:50}], 'baki');
  assert.strictEqual(r2.find(p=>p.method==='baki').amount, 200);
  assert.strictEqual(L.splitBalance(500, r).balanced, true);
});
test('purchaseSync total/paid/due both ways, paid capped at total', () => {
  let r = L.purchaseSync(10, 80, 0, 'paid', 500);
  assert.deepStrictEqual([r.total, r.due], [800, 300]);
  r = L.purchaseSync(10, 80, 500, 'due', 100);
  assert.strictEqual(r.paid, 700);
  r = L.purchaseSync(10, 80, 0, 'total', 900);
  assert.deepStrictEqual([r.unitCost, r.total], [90, 900]);
  assert.strictEqual(L.purchaseSync(10, 80, 0, 'paid', 9999).paid, 800);
});

// Shop branding logo (upload/remove; header + memo/receipt)
const LOGO_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
test('validateLogoDataUrl: empty = no logo, raster data URLs ok', () => {
  assert.deepStrictEqual([L.validateLogoDataUrl('').ok, L.validateLogoDataUrl('').empty], [true, true]);
  assert.strictEqual(L.validateLogoDataUrl(LOGO_PNG).ok, true);
  assert.strictEqual(L.validateLogoDataUrl('data:image/jpeg;base64,/9j/4AAQSkZJRg==').ok, true);
  assert.strictEqual(L.validateLogoDataUrl('data:image/webp;base64,UklGRg==').ok, true);
});
test('validateLogoDataUrl: SVG/HTML/remote/oversize rejected', () => {
  assert.strictEqual(L.validateLogoDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').ok, false);
  assert.strictEqual(L.validateLogoDataUrl('https://example.com/logo.png').ok, false);
  assert.strictEqual(L.validateLogoDataUrl('javascript:alert(1)').ok, false);
  assert.strictEqual(L.validateLogoDataUrl('data:image/png;base64,' + 'A'.repeat(400000)).ok, false);
  assert.strictEqual(L.validateLogoDataUrl('data:image/png;base64,not base64!!').ok, false);
});
test('logoImgHtml: img only when a valid logo is set, alt escaped', () => {
  assert.strictEqual(L.logoImgHtml('', 'shop-logo-print', 'Shop'), '');
  assert.strictEqual(L.logoImgHtml('data:image/svg+xml;base64,PHN2Zz4=', 'x', 'Shop'), '');
  const html = L.logoImgHtml(LOGO_PNG, 'shop-logo-print', 'A "quoted" <shop>');
  assert.ok(html.startsWith('<img class="shop-logo-print" src="data:image/png;base64,'));
  assert.ok(html.includes('alt="A &quot;quoted&quot; &lt;shop&gt;"'));
});


// Security / RBAC: roles, hashed PINs, lockout, session expiry
test('RBAC screens: cashier sells only, manager/owner full, unknown none', () => {
  assert.deepStrictEqual(['pos','history','customers'].map(x=>L.canAccess('cashier',x)), [true,true,true]);
  assert.deepStrictEqual(['dashboard','inventory','purchase','reports','settings'].map(x=>L.canAccess('cashier',x)),
    [false,false,false,false,false]);
  assert.strictEqual(L.canAccess('manager','reports'), true);
  assert.strictEqual(L.canAccess('owner','settings'), true);
  assert.strictEqual(L.canAccess('nobody','pos'), false);
  assert.strictEqual(L.defaultScreenFor('cashier'), 'pos');
  assert.strictEqual(L.defaultScreenFor('owner'), 'dashboard');
});
test('RBAC actions: only owner manages users, cashier cannot override', () => {
  assert.strictEqual(L.canDo('owner','users'), true);
  assert.strictEqual(L.canDo('manager','users'), false);
  assert.strictEqual(L.canDo('manager','override'), true);
  assert.strictEqual(L.canDo('cashier','override'), false);
  assert.strictEqual(L.canDo('cashier','sell'), true);
});
test('PINs hashed with salt, never stored plain; verify + supervisor', () => {
  const users = L.defaultUsers('1234');
  assert.strictEqual(JSON.stringify(users).includes('"1234"'), false);
  assert.notStrictEqual(L.pinHash('1234','salt-a'), L.pinHash('1234','salt-b'));
  assert.strictEqual(L.verifyPin(users[0],'1234'), true);   // owner
  assert.strictEqual(L.verifyPin(users[1],'2222'), true);   // manager
  assert.strictEqual(L.verifyPin(users[2],'1111'), true);   // cashier
  assert.strictEqual(L.verifyPin(users[2],'1234'), false);
  assert.strictEqual(L.supervisorPinOk(users,'2222'), true);
  assert.strictEqual(L.supervisorPinOk(users,'1111'), false); // cashier PIN is not a supervisor override
  users[1].active=false;
  assert.strictEqual(L.supervisorPinOk(users,'2222'), false); // deactivated manager cannot override
});
test('loginAttempt: 5 wrong PINs lock 5 minutes, correct PIN resets', () => {
  let u = L.makeUser('U9','Test','cashier','1111'); const t0 = 1000000;
  for (let i=1;i<=4;i++){ const r=L.loginAttempt(u,'9999',t0); assert.strictEqual(r.ok,false); u.fails=r.fails; }
  const r5 = L.loginAttempt(u,'9999',t0);
  assert.strictEqual(r5.lockedUntil, t0+5*60000);
  u.fails=r5.fails; u.lockedUntil=r5.lockedUntil;
  assert.strictEqual(L.loginAttempt(u,'1111',t0+60000).ok, false); // still locked even with right PIN
  const ok = L.loginAttempt(u,'1111',t0+5*60000+1);
  assert.deepStrictEqual([ok.ok,ok.fails,ok.lockedUntil], [true,0,0]);
  u.active=false;
  assert.strictEqual(L.loginAttempt(u,'1111',t0).ok, false);
});
test('validateUserInput + session expiry', () => {
  const users = L.defaultUsers('1234');
  assert.strictEqual(L.validateUserInput('সাকিব','cashier','4321',users).ok, true);
  assert.strictEqual(L.validateUserInput('সাকিব','cashier','12',users).ok, false);
  assert.strictEqual(L.validateUserInput('সাকিব','boss','4321',users).ok, false);
  assert.strictEqual(L.validateUserInput(users[0].name,'cashier','4321',users).ok, false); // duplicate name
  assert.strictEqual(L.sessionExpired(0, 14*60000, 15), false);
  assert.strictEqual(L.sessionExpired(0, 16*60000, 15), true);
});

// Backup / restore + data-layer envelope
function demoState(){
  return {products:[{id:'P01',nameBn:'চাল',price:495,stock:10,batches:[]}],
    customers:[{id:'C01',name:'রহিম',phone:'01711000001',balance:100,limit:5000,ledger:[]}],
    suppliers:[],sales:[{invoice:'INV-MAIN-000001',total:495,items:[],payments:[]}],
    quotations:[],purchases:[],returns:[],users:L.defaultUsers('1234'),outbox:[],
    settings:{shopName:'টেস্ট শপ',branchId:'MIRPUR-01',branchToken:'SECRET-TOKEN',managerPin:'1234',logo:''},
    shift:{open:false,float:0},lang:'bn',deviceSeq:3,quoteSeq:0};
}
test('makeBackup strips branch token + plain PIN, carries counts/checksum', () => {
  const bk = L.makeBackup(demoState(), {exportedAt:'2026-12-26T00:00:00.000Z'});
  const text = JSON.stringify(bk);
  assert.strictEqual(text.includes('SECRET-TOKEN'), false);
  assert.strictEqual(text.includes('"managerPin"'), false);
  assert.strictEqual(bk.app, 'supershop-pos');
  assert.deepStrictEqual([bk.counts.products,bk.counts.sales,bk.counts.users],[1,1,3]);
  assert.strictEqual(L.validateBackup(bk).ok, true);
});
test('validateBackup blocks tampered / wrong-app / future-schema files', () => {
  const bk = L.makeBackup(demoState());
  const tampered = JSON.parse(JSON.stringify(bk)); tampered.data.sales[0].total = 999999;
  assert.strictEqual(L.validateBackup(tampered).ok, false);
  assert.ok(L.validateBackup(tampered).errors.join(' ').includes('Checksum'));
  const wrong = JSON.parse(JSON.stringify(bk)); wrong.app = 'other-pos';
  assert.strictEqual(L.validateBackup(wrong).ok, false);
  const future = JSON.parse(JSON.stringify(bk)); future.schemaVersion = 99;
  assert.strictEqual(L.validateBackup(future).ok, false);
  assert.strictEqual(L.validateBackup(null).ok, false);
  assert.strictEqual(L.validateBackup({app:'supershop-pos',schemaVersion:1,data:{}}).ok, false);
});
test('restoreBackup round-trips data, clears token, fills defaults', () => {
  const bk = L.makeBackup(demoState());
  delete bk.data.cashMovements; // older backup without newer collections
  bk.checksum = L.fnv1a(JSON.stringify(bk.data));
  const r = L.restoreBackup(bk);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.state.settings.branchToken, '');
  assert.strictEqual(r.state.sales[0].invoice, 'INV-MAIN-000001');
  assert.deepStrictEqual(r.state.cashMovements, []);
  assert.deepStrictEqual(r.state.queue, []);
  assert.strictEqual(L.verifyPin(r.state.users[0],'1234'), true); // staff login survives restore
});
test('restoreBackup refuses invalid staff/product rows', () => {
  const bk = L.makeBackup(demoState());
  bk.data.users[0].role = 'superadmin'; bk.data.products[0].price = -5;
  bk.checksum = L.fnv1a(JSON.stringify(bk.data));
  const r = L.restoreBackup(bk);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.state, null);
});


// Branch transfer legs
const trfProducts=[{id:'P01',nameBn:'চাল',nameEn:'Rice',stock:10,cost:420,price:495}];
test('transfer out: id, in_transit, value; own-branch and over-stock refused', () => {
  const r=L.makeTransfer({direction:'out',productId:'P01',qty:4,toBranch:'mirpur-02'},trfProducts,'MAIN',[],1,'2026-12-26T00:00:00Z');
  assert.strictEqual(r.ok,true);
  assert.deepStrictEqual([r.transfer.transferId,r.transfer.status,r.transfer.toBranch],['TRF-MAIN-000001','in_transit','MIRPUR-02']);
  assert.strictEqual(L.transferValue(r.transfer),1680);
  assert.strictEqual(L.makeTransfer({direction:'out',productId:'P01',qty:1,toBranch:'MAIN'},trfProducts,'MAIN',[],2).ok,false);
  assert.strictEqual(L.makeTransfer({direction:'out',productId:'P01',qty:11,toBranch:'MIRPUR-02'},trfProducts,'MAIN',[],2).ok,false);
  assert.strictEqual(L.makeTransfer({direction:'out',productId:'PX',qty:1,toBranch:'MIRPUR-02'},trfProducts,'MAIN',[],2).ok,false);
});
test('transfer in: needs sender ID, duplicate receive refused', () => {
  const noId=L.makeTransfer({direction:'in',productId:'P01',qty:4,fromBranch:'MAIN'},trfProducts,'MIRPUR-02',[],0);
  assert.strictEqual(noId.ok,false);
  const ok=L.makeTransfer({direction:'in',productId:'P01',qty:4,fromBranch:'MAIN',transferId:'TRF-MAIN-000001'},trfProducts,'MIRPUR-02',[],0);
  assert.deepStrictEqual([ok.ok,ok.transfer.status,ok.transfer.toBranch],[true,'received','MIRPUR-02']);
  const dup=L.makeTransfer({direction:'in',productId:'P01',qty:4,fromBranch:'MAIN',transferId:'TRF-MAIN-000001'},trfProducts,'MIRPUR-02',[ok.transfer],0);
  assert.strictEqual(dup.ok,false);
});
test('transfer legs pair in HQ replay; orphan in flagged', () => {
  const out=L.makeEvent({branchId:'MAIN',deviceId:'D1',deviceSeq:1,type:'TRANSFER_OUT',entityId:'TRF-MAIN-000001',
    payload:{transferId:'TRF-MAIN-000001',items:[{productId:'P01',qty:4}]}});
  const inn=L.makeEvent({branchId:'MIRPUR-02',deviceId:'D2',deviceSeq:1,type:'TRANSFER_IN',entityId:'TRF-MAIN-000001',
    payload:{transferId:'TRF-MAIN-000001',items:[{productId:'P01',qty:4}]}});
  const rep=L.replayEvents([out,inn]);
  assert.strictEqual(rep.transfers['TRF-MAIN-000001'].status,'received');
  assert.deepStrictEqual([rep.stock.MAIN.P01,rep.stock['MIRPUR-02'].P01],[-4,4]);
  const orphan=L.replayEvents([inn]);
  assert.ok(orphan.flags.some(f=>f.kind==='orphan_transfer_in'));
});

// HQ catalog pull merge
test('catalog pull: newer version updates price, stock/batches untouched', () => {
  const local=[{id:'P01',nameBn:'চাল',nameEn:'Rice',barcode:'111',cost:420,price:495,wholesale:470,vatRate:0,stock:48,batches:[{id:'B1',qty:48}],catalogVersion:2}];
  const r=L.mergeCatalog(local,[{productId:'P01',nameBn:'চাল',nameEn:'Rice',barcode:'111',category:'চাল ও ডাল',cost:430,price:510,wholesale:485,vatRate:0,version:3}]);
  assert.deepStrictEqual([r.added,r.updated,r.skipped,r.rejected],[0,1,0,0]);
  assert.deepStrictEqual([r.products[0].price,r.products[0].cost,r.products[0].stock,r.products[0].catalogVersion],[510,430,48,3]);
  assert.strictEqual(r.products[0].batches.length,1);
  assert.strictEqual(local[0].price,495); // input not mutated
});
test('catalog pull: stale/equal version skipped, new product stock 0, bad rows rejected', () => {
  const local=[{id:'P01',price:495,cost:420,stock:5,catalogVersion:3}];
  const r=L.mergeCatalog(local,[
    {productId:'P01',price:100,cost:90,version:3},
    {productId:'P99',nameBn:'নতুন',nameEn:'New',barcode:'999',cost:10,price:15,version:1},
    {productId:'',price:10,cost:5,version:1},
    {productId:'P98',price:-5,cost:5,version:1}]);
  assert.deepStrictEqual([r.added,r.updated,r.skipped,r.rejected],[1,0,1,2]);
  assert.strictEqual(r.products[0].price,495);
  assert.deepStrictEqual([r.products[1].stock,r.products[1].batches.length],[0,0]);
});
test('catalog pull: match by barcode when HQ id differs', () => {
  const local=[{id:'LOCAL1',barcode:'8801',price:50,cost:40,stock:7,catalogVersion:0}];
  const r=L.mergeCatalog(local,[{productId:'HQ1',barcode:'8801',price:55,cost:42,version:1}]);
  assert.deepStrictEqual([r.added,r.updated,r.products[0].id,r.products[0].price,r.products[0].stock],[0,1,'LOCAL1',55,7]);
});
test('pending inbound: already-received transfers filtered out', () => {
  const inbound=[{transferId:'TRF-MAIN-000001',fromBranch:'MAIN',items:[{productId:'P01',qty:4}]},
                 {transferId:'TRF-MAIN-000002',fromBranch:'MAIN',items:[]}];
  const existing=[{transferId:'TRF-MAIN-000001',direction:'in',status:'received'}];
  const r=L.pendingInbound(inbound,existing);
  assert.deepStrictEqual(r.map(t=>t.transferId),['TRF-MAIN-000002']);
  assert.deepStrictEqual(L.pendingInbound(null,null),[]);
});


// Loyalty points (mega upgrade)
test('loyalty earn: 1pt/100 default, redeemed amount excluded', () => {
  assert.strictEqual(L.loyaltyEarn(1050,0,{}),10);
  assert.strictEqual(L.loyaltyEarn(1050,100,{}),9);
  assert.strictEqual(L.loyaltyEarn(99,0,{}),0);
  assert.strictEqual(L.loyaltyEarn(1000,0,{loyaltyEarnPer100:2}),20);
});
test('loyalty redeem: min, balance, walk-in and 20% cap guards', () => {
  const cust={name:'Rahim',points:260,walkIn:false};
  assert.deepStrictEqual([L.loyaltyRedeemCheck(cust,1000,100,{}).ok,L.loyaltyRedeemCheck(cust,1000,100,{}).amount],[true,100]);
  assert.strictEqual(L.loyaltyRedeemCheck(cust,1000,40,{}).ok,false); // below min 50
  assert.strictEqual(L.loyaltyRedeemCheck(cust,1000,300,{}).ok,false); // over balance+cap
  assert.strictEqual(L.loyaltyRedeemCheck(cust,400,100,{}).ok,false); // 100 > 20% of 400
  assert.strictEqual(L.loyaltyRedeemCheck({walkIn:true,points:500},1000,100,{}).ok,false);
  assert.strictEqual(L.loyaltyRedeemCheck(cust,1000,0,{}).ok,true);
});
test('loyalty apply: redeem then earn, ledger kept, never negative', () => {
  const c=L.applyLoyalty({points:120,loyaltyLedger:[]},9,100,'INV-1','2026-12-26');
  assert.strictEqual(c.points,29);
  assert.deepStrictEqual(c.loyaltyLedger.map(x=>[x.type,x.points]),[['redeem',-100],['earn',9]]);
  assert.strictEqual(L.applyLoyalty({points:10},0,999,'INV-2','2026-12-26').points,0);
});
test('loyalty config clamps unsafe settings', () => {
  const cfg=L.loyaltyCfg({loyaltyMaxPct:500,loyaltyPointValue:0,loyaltyMinRedeem:-5});
  assert.deepStrictEqual([cfg.maxPct,cfg.pointValue,cfg.minRedeem],[100,1,0]);
});


test('coupon create: code normalised, duplicate and bad value refused', () => {
  const r=L.makeCoupon({code:' eid15 ',type:'percent',value:15,minBill:1000,maxDiscount:300},[],'CPN-1');
  assert.strictEqual(r.ok,true); assert.strictEqual(r.coupon.code,'EID15');
  assert.strictEqual(L.makeCoupon({code:'EID15',type:'flat',value:50},[r.coupon]).ok,false);
  assert.strictEqual(L.makeCoupon({code:'X',type:'flat',value:50},[]).ok,false);
  assert.strictEqual(L.makeCoupon({code:'BIG',type:'percent',value:150},[]).ok,false);
  assert.strictEqual(L.makeCoupon({code:'DATE1',type:'flat',value:10,startDate:'2026-12-10',endDate:'2026-12-01'},[]).ok,false);
});
test('coupon check: percent cap, flat, min bill, expiry, inactive', () => {
  const pct=L.makeCoupon({code:'WELCOME10',type:'percent',value:10,minBill:500,maxDiscount:200},[]).coupon;
  assert.strictEqual(L.couponCheck(pct,1500,'2026-12-26','C01').amount,150);
  assert.strictEqual(L.couponCheck(pct,5000,'2026-12-26','C01').amount,200); // cap
  assert.strictEqual(L.couponCheck(pct,400,'2026-12-26','C01').ok,false); // min bill
  const flat=L.makeCoupon({code:'FLAT50',type:'flat',value:50,minBill:1000,endDate:'2026-12-25'},[]).coupon;
  assert.strictEqual(L.couponCheck(flat,1200,'2026-12-26','C01').ok,false); // expired
  assert.strictEqual(L.couponCheck(flat,1200,'2026-12-25','C01').amount,50);
  assert.strictEqual(L.couponCheck(Object.assign({},flat,{active:false,endDate:''}),1200,'2026-12-26','C01').ok,false);
  assert.strictEqual(L.couponCheck(null,1200,'2026-12-26','C01').ok,false);
});
test('coupon usage: total + per-customer limits, ledger consumed once per sale', () => {
  let c=L.makeCoupon({code:'FLAT50',type:'flat',value:50,minBill:0,usageLimit:2,perCustomerLimit:1},[]).coupon;
  assert.strictEqual(L.couponCheck(c,500,'2026-12-26','').ok,false); // named customer needed
  c=L.applyCouponUsage(c,'INV-1','C01','2026-12-26',50);
  assert.strictEqual(c.usedCount,1);
  assert.strictEqual(L.couponCheck(c,500,'2026-12-26','C01').ok,false); // per-customer
  assert.strictEqual(L.couponCheck(c,500,'2026-12-26','C02').ok,true);
  c=L.applyCouponUsage(c,'INV-2','C02','2026-12-26',50);
  assert.strictEqual(L.couponCheck(c,500,'2026-12-26','C03').ok,false); // total limit
});
test('totals with coupon: total and VAT scale, never below zero', () => {
  const tot=L.calcTotals([{price:1000,qty:1,vatRate:5}],0);
  const t2=L.totalsWithCoupon(tot,100);
  assert.strictEqual(t2.total,900); assert.strictEqual(t2.couponDiscount,100);
  assert.ok(t2.vat<tot.vat && Math.abs(t2.netExVat+t2.vat-900)<0.02);
  assert.strictEqual(L.totalsWithCoupon(tot,99999).total,0);
});
test('backup counts include coupons', () => {
  assert.strictEqual(L.backupCounts({coupons:[{},{}]}).coupons,2);
});

test('purchase order: create totals, duplicate/empty lines refused, stock untouched', () => {
  const r=L.makePurchaseOrder({supplierId:'S01',supplierName:'Dhaka Wholesale',expectedDate:'2026-12-30',
    items:[{productId:'P01',nameEn:'Rice',qty:10,cost:420},{productId:'P06',nameEn:'Sugar',qty:5,cost:108}]},
    'MIRPUR-01',7,'2026-12-26');
  assert.strictEqual(r.ok,true); assert.strictEqual(r.po.id,'PO-MIRPUR-01-000007');
  assert.strictEqual(r.po.total,4740); assert.strictEqual(r.po.status,'open');
  assert.strictEqual(L.makePurchaseOrder({supplierId:'S01',items:[]},'MAIN',1).ok,false);
  assert.strictEqual(L.makePurchaseOrder({supplierId:'S01',items:[{productId:'P01',qty:1,cost:1},{productId:'P01',qty:2,cost:1}]},'MAIN',1).ok,false);
  assert.strictEqual(L.makePurchaseOrder({items:[{productId:'P01',qty:1,cost:1}]},'MAIN',1).ok,false);
});
test('purchase order: partial then full receive, over-receive refused', () => {
  let po=L.makePurchaseOrder({supplierId:'S01',items:[{productId:'P01',nameEn:'Rice',qty:10,cost:420}]},'MAIN',1,'2026-12-26').po;
  let r=L.receivePurchaseOrder(po,[{productId:'P01',qty:4,expiry:'2027-03-01'}],'2026-12-27');
  assert.strictEqual(r.ok,true); assert.strictEqual(r.receivedValue,1680);
  assert.strictEqual(r.po.status,'partial'); assert.strictEqual(r.stockAdds[0].qty,4);
  assert.strictEqual(po.items[0].receivedQty,0); // original untouched
  assert.strictEqual(L.receivePurchaseOrder(r.po,[{productId:'P01',qty:7}],'2026-12-28').ok,false);
  assert.strictEqual(L.receivePurchaseOrder(r.po,[{productId:'P01',qty:0}],'2026-12-28').ok,false);
  r=L.receivePurchaseOrder(r.po,[{productId:'P01',qty:6,expiry:'2027-03-01'}],'2026-12-28');
  assert.strictEqual(r.po.status,'received'); assert.strictEqual(r.po.receivedValue,4200);
  assert.strictEqual(L.receivePurchaseOrder(r.po,[{productId:'P01',qty:1}],'2026-12-29').ok,false);
});
test('purchase order: cancel only before any receipt', () => {
  const po=L.makePurchaseOrder({supplierId:'S01',items:[{productId:'P01',qty:2,cost:10}]},'MAIN',2).po;
  assert.strictEqual(L.cancelPurchaseOrder(po).po.status,'cancelled');
  const part=L.receivePurchaseOrder(po,[{productId:'P01',qty:1}],'2026-12-27').po;
  assert.strictEqual(L.cancelPurchaseOrder(part).ok,false);
  assert.strictEqual(L.receivePurchaseOrder(L.cancelPurchaseOrder(po).po,[{productId:'P01',qty:1}]).ok,false);
});
test('supplier payment: due down, txn required, duplicate + overpay refused', () => {
  const sup={id:'S01',name:'Dhaka Wholesale',due:24500,ledger:[]};
  let r=L.applySupplierPayment(sup,{amount:4500,method:'bkash',txnId:'TXN123'},'2026-12-26',[]);
  assert.strictEqual(r.ok,true); assert.strictEqual(r.supplier.due,20000);
  assert.strictEqual(r.payment.dueAfter,20000); assert.strictEqual(sup.due,24500);
  assert.strictEqual(L.applySupplierPayment(sup,{amount:100,method:'bkash'},'2026-12-26',[]).ok,false);
  assert.strictEqual(L.applySupplierPayment(sup,{amount:100,method:'bank',txnId:'txn123'},'2026-12-26',['TXN123']).ok,false);
  assert.strictEqual(L.applySupplierPayment(sup,{amount:99999,method:'cash'},'2026-12-26',[]).ok,false);
  assert.strictEqual(L.applySupplierPayment(sup,{amount:0,method:'cash'},'2026-12-26',[]).ok,false);
  assert.strictEqual(L.applySupplierPayment({id:'S03',name:'Fresh',due:0},{amount:10,method:'cash'},'2026-12-26',[]).ok,false);
});
test('backup counts include purchase orders + supplier payments', () => {
  const c=L.backupCounts({purchaseOrders:[{}],supplierPayments:[{},{}]});
  assert.strictEqual(c.purchaseOrders,1); assert.strictEqual(c.supplierPayments,2);
});

// Barcode labels: Code 128 encoder, EAN-13, internal codes, label plan
test('code128 numeric uses subset C with known checksum', () => {
  const e = L.encodeCode128('123456');
  assert.deepStrictEqual(e.codes, [105, 12, 34, 56, 44, 106]);
  assert.strictEqual(e.modules.length, 11 * 5 + 13);
  assert.strictEqual(e.modules.slice(0, 11), '11010011100'); // Start C 211232
  assert.strictEqual(e.modules.slice(-13), '1100011101011'); // Stop 2331112
});
test('code128 mixed text switches B->C for digit runs, rejects bad input', () => {
  const e = L.encodeCode128('ABC-1234');
  assert.strictEqual(e.ok, true);
  assert.strictEqual(e.codes[0], 104);
  assert.ok(e.codes.includes(99));
  assert.strictEqual(e.codes[e.codes.length - 1], 106);
  const sum = e.codes[0] + e.codes.slice(1, -2).reduce((a, c, i) => a + c * (i + 1), 0);
  assert.strictEqual(e.checksum, sum % 103);
  assert.strictEqual(L.encodeCode128('').ok, false);
  assert.strictEqual(L.encodeCode128('বাংলা').ok, false);
  assert.strictEqual(L.encodeCode128('x'.repeat(49)).ok, false);
  const odd = L.encodeCode128('8801001000011');
  assert.strictEqual(odd.codes[0], 105);
  assert.ok(odd.codes.includes(100)); // trailing odd digit back in subset B
});
test('ean13 check digit + internal barcode generation is unique', () => {
  assert.strictEqual(L.ean13CheckDigit('590123412345'), '7');
  assert.strictEqual(L.isValidEan13('5901234123457'), true);
  assert.strictEqual(L.isValidEan13('5901234123458'), false);
  assert.strictEqual(L.isValidEan13('123'), false);
  const first = L.makeInternalBarcode([], 1);
  assert.strictEqual(L.isValidEan13(first), true);
  const second = L.makeInternalBarcode([first], 1);
  assert.notStrictEqual(second, first);
  assert.strictEqual(L.isValidEan13(second), true);
});
test('barcode svg has quiet zones and bars; label plan guards quantities', () => {
  const svg = L.barcodeSvg('123456', 40);
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes('<rect x="10"'));
  assert.strictEqual(L.barcodeSvg('বাংলা'), '');
  const plan = L.labelPlan([{ productId: 'P01', qty: 30 }, { productId: 'P02', qty: 12 }], 'a4');
  assert.strictEqual(plan.ok, true); assert.strictEqual(plan.total, 42); assert.strictEqual(plan.pages, 2);
  assert.strictEqual(L.labelPlan([{ productId: 'P01', qty: 0 }], 'roll50').ok, false);
  assert.strictEqual(L.labelPlan([{ productId: 'P01', qty: 501 }], 'roll50').ok, false);
  assert.strictEqual(L.labelPlan([{ productId: 'P01', qty: 500 }, { productId: 'P02', qty: 500 }, { productId: 'P03', qty: 1 }], 'roll50').ok, false);
  assert.strictEqual(L.labelPlan([], 'roll50').ok, false);
  assert.strictEqual(L.labelPlan([{ productId: 'P01', qty: 5 }], 'nope').size.key, 'roll50');
});
test('duplicate barcodes detected, blanks ignored', () => {
  assert.deepStrictEqual(
    L.duplicateBarcodes([{ barcode: '111' }, { barcode: '222' }, { barcode: '111' }, { barcode: '' }, { barcode: '' }]),
    ['111']);
});



// Accounts day-book: money in/out by method, non-cash legs separated
function dayBookFixture(){
  return {
    sales:[
      {invoice:'INV-1',date:'2026-12-26',customerName:'Rahim',total:1000,vat:40,discount:50,profit:200,
       coupon:{code:'X',amount:50},
       payments:[{method:'cash',amount:400},{method:'bkash',amount:300,txnId:'T1'},
                 {method:'baki',amount:200},{method:'loyalty',amount:100}]},
      {invoice:'INV-OLD',date:'2026-12-20',customerName:'Old',total:999,vat:0,discount:0,profit:9,
       payments:[{method:'cash',amount:999}]},
      {invoice:'QTN-1',date:'2026-12-26',quotation:true,total:5000,payments:[]}
    ],
    returns:[
      {id:'RET-1',invoice:'INV-1',date:'2026-12-26',customerName:'Rahim',refundTotal:100,method:'cash'},
      {id:'RET-2',invoice:'INV-1',date:'2026-12-26',customerName:'Rahim',refundTotal:50,method:'baki-adjust'}
    ],
    customers:[{id:'C01',name:'Rahim',ledger:[
      {date:'2026-12-26',type:'payment',amount:250,method:'bkash'},
      {date:'2026-12-26',type:'baki',amount:200,note:'INV-1'},
      {date:'2026-12-01',type:'payment',amount:700,method:'cash'}]}],
    purchases:[{date:'2026-12-26',supplierName:'Dhaka Wholesale',qty:10,cost:100,paid:600,paidMethod:'bank',batchId:'B1'}],
    supplierPayments:[{date:'2026-12-26',supplierName:'Dhaka Wholesale',amount:1000,method:'bkash',txnId:'T2'}],
    cashMovements:[
      {date:'2026-12-26',type:'in',amount:500,reason:'change top-up'},
      {date:'2026-12-26',type:'out',amount:120,reason:'rickshaw'}]
  };
}
test('day-book: money in/out/net and by-method reconcile', () => {
  const b=L.buildDayBook(dayBookFixture(),'2026-12-26','2026-12-26');
  // in: cash400+bkash300+baki bkash250+petty500 = 1450
  assert.strictEqual(b.totals.moneyIn,1450);
  // out: refund100+purchase600+supplier1000+petty120 = 1820
  assert.strictEqual(b.totals.moneyOut,1820);
  assert.strictEqual(b.totals.net,-370);
  const cash=b.byMethod.find(m=>m.method==='cash');
  assert.deepStrictEqual([cash.in,cash.out,cash.net],[900,220,680]);
  const bkash=b.byMethod.find(m=>m.method==='bkash');
  assert.deepStrictEqual([bkash.in,bkash.out,bkash.net],[550,1000,-450]);
  assert.strictEqual(b.byMethod.reduce((a,m)=>a+m.net,0),b.totals.net);
});
test('day-book: non-cash legs never counted as money', () => {
  const b=L.buildDayBook(dayBookFixture(),'2026-12-26','2026-12-26');
  assert.strictEqual(b.totals.bakiGiven,200);
  assert.strictEqual(b.totals.bakiCollected,250);
  assert.strictEqual(b.totals.bakiAdjust,50);
  assert.strictEqual(b.totals.loyaltyRedeemed,100);
  assert.strictEqual(b.totals.supplierDueAdded,400);
  assert.strictEqual(b.totals.purchaseValue,1000);
  assert.strictEqual(b.totals.purchasePaid,600);
  assert.strictEqual(b.totals.salesTotal,1000); // quotation + old sale excluded
  assert.strictEqual(b.totals.invoices,1);
  assert.strictEqual(b.totals.salesDiscount,100); // 50 discount + 50 coupon
  assert.ok(b.entries.filter(e=>e.nonCash).length>=4);
  assert.ok(!b.byMethod.some(m=>m.method==='baki'||m.method==='loyalty'||m.method==='due'));
});
test('day-book: range swap, empty range, legacy rows without method', () => {
  const swapped=L.buildDayBook(dayBookFixture(),'2026-12-26','2026-12-20');
  assert.strictEqual(swapped.from,'2026-12-20'); assert.strictEqual(swapped.to,'2026-12-26');
  assert.strictEqual(swapped.totals.invoices,2);
  const empty=L.buildDayBook({},'2026-12-26','2026-12-26');
  assert.strictEqual(empty.entries.length,0); assert.strictEqual(empty.totals.net,0);
  const legacy=L.buildDayBook({customers:[{name:'A',ledger:[{date:'2026-12-26',type:'payment',amount:80}]}],
    purchases:[{date:'2026-12-26',supplierName:'S',qty:1,cost:100,paid:100}]},'2026-12-26','2026-12-26');
  assert.strictEqual(legacy.byMethod.find(m=>m.method==='cash').in,80); // old baki payment = cash
  assert.strictEqual(legacy.byMethod.find(m=>m.method==='paid').out,100); // method unknown, not faked as cash
});
test('day-book CSV: header, entries, totals, quoting', () => {
  const csv=L.dayBookCsv(L.buildDayBook(dayBookFixture(),'2026-12-26','2026-12-26'));
  assert.ok(csv.startsWith('"date","type","label"'));
  assert.ok(csv.includes('"INV-1"')); assert.ok(csv.includes('"TOTALS"'));
  assert.ok(csv.includes('"net","-370"')||csv.includes('-370'));
});



// Stock count & write-off: reason-coded shrinkage, FEFO, valued at cost
function adjProduct(){
  return {id:'P09',nameBn:'দুধ',nameEn:'Milk',cost:82,price:95,stock:28,
    batches:[{id:'B1',qty:10,expiry:'2026-12-28',cost:82},
             {id:'B2',qty:18,expiry:'2027-01-20',cost:82}]};
}
test('write-off: FEFO batches, stock, loss at cost, input untouched', () => {
  const prod=adjProduct();
  const r=L.makeStockAdjustment({mode:'writeoff',qty:12,reason:'expired',note:'date over'},
    prod,'MIRPUR-01',7,'2026-12-26');
  assert.strictEqual(r.ok,true);
  assert.strictEqual(r.adjustment.id,'ADJ-MIRPUR-01-000007');
  assert.strictEqual(r.adjustment.delta,-12);
  assert.strictEqual(r.adjustment.stockAfter,16);
  assert.strictEqual(r.adjustment.loss,984); // 12 x 82
  assert.deepStrictEqual(r.adjustment.allocations.map(a=>[a.batchId,a.qty]),
    [['B1',10],['B2',2]]); // oldest expiry first
  assert.strictEqual(r.product.batches[0].qty,0);
  assert.strictEqual(prod.stock,28); // pure: caller swaps product in
  assert.strictEqual(prod.batches[0].qty,10);
});
test('write-off guards: over-stock, bad reason, lost needs note', () => {
  const prod=adjProduct();
  assert.strictEqual(L.makeStockAdjustment({mode:'writeoff',qty:29,reason:'damaged'},prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makeStockAdjustment({mode:'writeoff',qty:0,reason:'damaged'},prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makeStockAdjustment({mode:'writeoff',qty:1,reason:'whatever'},prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makeStockAdjustment({mode:'writeoff',qty:1,reason:'lost'},prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makeStockAdjustment({mode:'writeoff',qty:1,reason:'lost',note:'shelf empty'},prod,'MAIN',1,'2026-12-26').ok,true);
  assert.strictEqual(L.makeStockAdjustment({mode:'writeoff',qty:1,reason:'expired'},null,'MAIN',1,'2026-12-26').ok,false);
});
test('stock count: short, over (dated batch), verified zero-variance', () => {
  const prod=adjProduct();
  const short=L.makeStockAdjustment({mode:'count',countedQty:25,note:'3 missing'},prod,'MAIN',2,'2026-12-26');
  assert.strictEqual(short.ok,true);
  assert.strictEqual(short.adjustment.reason,'count_short');
  assert.strictEqual(short.adjustment.delta,-3);
  assert.strictEqual(short.adjustment.loss,246);
  assert.strictEqual(short.product.stock,25);
  const over=L.makeStockAdjustment({mode:'count',countedQty:30,note:'found in store room'},prod,'MAIN',3,'2026-12-26');
  assert.strictEqual(over.ok,true);
  assert.strictEqual(over.adjustment.reason,'count_over');
  assert.strictEqual(over.adjustment.gain,164);
  assert.strictEqual(over.adjustment.batchAdded.qty,2);
  assert.strictEqual(over.adjustment.batchAdded.expiry,'2027-01-20'); // latest existing batch
  const overDated=L.makeStockAdjustment({mode:'count',countedQty:29,note:'x',expiry:'2027-03-01'},prod,'MAIN',4,'2026-12-26');
  assert.strictEqual(overDated.adjustment.batchAdded.expiry,'2027-03-01');
  const ok=L.makeStockAdjustment({mode:'count',countedQty:28},prod,'MAIN',5,'2026-12-26');
  assert.strictEqual(ok.ok,true);
  assert.strictEqual(ok.adjustment.reason,'verified');
  assert.strictEqual(ok.adjustment.delta,0);
  assert.strictEqual(ok.adjustment.loss,0);
  // variance without a note, negative count, blank count all refused
  assert.strictEqual(L.makeStockAdjustment({mode:'count',countedQty:20},prod,'MAIN',6,'2026-12-26').ok,false);
  assert.strictEqual(L.makeStockAdjustment({mode:'count',countedQty:-1,note:'x'},prod,'MAIN',6,'2026-12-26').ok,false);
  assert.strictEqual(L.makeStockAdjustment({mode:'count',countedQty:'',note:'x'},prod,'MAIN',6,'2026-12-26').ok,false);
  // count-over with no batches and no expiry cannot invent a date
  const bare={id:'PX',nameEn:'X',cost:10,stock:0,batches:[]};
  assert.strictEqual(L.makeStockAdjustment({mode:'count',countedQty:5,note:'x'},bare,'MAIN',6,'2026-12-26').ok,false);
  assert.strictEqual(L.makeStockAdjustment({mode:'count',countedQty:5,note:'x',expiry:'2027-06-01'},bare,'MAIN',6,'2026-12-26').ok,true);
});
test('stock adjustment summary by month and reason', () => {
  const list=[
    {date:'2026-12-26',mode:'writeoff',reason:'expired',writeOffQty:12,loss:984,gain:0,valueDelta:-984},
    {date:'2026-12-26',mode:'count',reason:'count_short',loss:246,gain:0,valueDelta:-246},
    {date:'2026-12-20',mode:'count',reason:'count_over',loss:0,gain:164,valueDelta:164},
    {date:'2026-12-20',mode:'count',reason:'verified',loss:0,gain:0,valueDelta:0},
    {date:'2026-11-30',mode:'writeoff',reason:'damaged',writeOffQty:2,loss:100,gain:0,valueDelta:-100}];
  const dec=L.summarizeStockAdjustments(list,'2026-12-01','2026-12-31');
  assert.strictEqual(dec.count,4);
  assert.strictEqual(dec.writeOffLoss,984);
  assert.strictEqual(dec.countShortLoss,246);
  assert.strictEqual(dec.totalLoss,1230);
  assert.strictEqual(dec.countOverGain,164);
  assert.strictEqual(dec.verified,1);
  assert.strictEqual(dec.byReason.expired.loss,984);
  assert.strictEqual(L.summarizeStockAdjustments(list).totalLoss,1330);
});
test('day-book: stock loss/gain are non-cash, never money out/in', () => {
  const data=dayBookFixture();
  data.stockAdjustments=[
    {id:'ADJ-1',date:'2026-12-26',reason:'expired',nameBn:'দুধ',loss:984,gain:0},
    {id:'ADJ-2',date:'2026-12-26',reason:'count_over',nameBn:'চাল',loss:0,gain:164},
    {id:'ADJ-3',date:'2026-12-26',reason:'verified',nameBn:'ডিম',loss:0,gain:0}];
  const b=L.buildDayBook(data,'2026-12-26','2026-12-26');
  assert.strictEqual(b.totals.stockLoss,984);
  assert.strictEqual(b.totals.stockGain,164);
  assert.strictEqual(b.totals.moneyIn,1450);  // unchanged by stock entries
  assert.strictEqual(b.totals.moneyOut,1820);
  assert.ok(!b.byMethod.some(m=>m.method==='stock'));
  assert.strictEqual(b.entries.filter(e=>e.type==='stock_loss').length,1);
  assert.ok(L.dayBookCsv(b).includes('stock_loss'));
});
test('backup carries stock adjustments and adjSeq', () => {
  const state={products:[{id:'P1',price:10}],customers:[{id:'C1'}],
    users:[L.makeUser('U1','Owner','owner','1234')],settings:{branchId:'MAIN'},
    stockAdjustments:[{id:'ADJ-MAIN-000001',date:'2026-12-26',reason:'expired',loss:50}],adjSeq:1};
  const bk=L.makeBackup(state,{});
  assert.strictEqual(bk.counts.stockAdjustments,1);
  const restored=L.restoreBackup(bk);
  assert.strictEqual(restored.ok,true);
  assert.strictEqual(restored.state.stockAdjustments.length,1);
  assert.strictEqual(restored.state.adjSeq,1);
});

// Units & weighing: loose kg/litre/dozen fractions, whole pcs, taka->weight
test('normalizeUnit aliases and fallback', () => {
  assert.strictEqual(L.normalizeUnit('KG'),'kg');
  assert.strictEqual(L.normalizeUnit('l'),'litre');
  assert.strictEqual(L.normalizeUnit('dz'),'dozen');
  assert.strictEqual(L.normalizeUnit('nonsense'),'pcs');
  assert.strictEqual(L.normalizeUnit(undefined),'pcs');
  assert.strictEqual(L.isFractionalUnit('kg'),true);
  assert.strictEqual(L.isFractionalUnit('pcs'),false);
});
test('fmtQty shows grams/ml under one unit', () => {
  assert.strictEqual(L.fmtQty(0.5,'kg'),'0.5 কেজি (500 গ্রাম)');
  assert.strictEqual(L.fmtQty(2.25,'kg'),'2.25 কেজি');
  assert.strictEqual(L.fmtQty(0.25,'litre','en'),'0.25 litre (250 ml)');
  assert.strictEqual(L.fmtQty(3,'pcs'),'3 টি');
  assert.strictEqual(L.fmtQty(0.5,'dozen'),'0.5 ডজন');
});
test('validateQtyForUnit: fractions only where weighed', () => {
  assert.strictEqual(L.validateQtyForUnit(0.5,'kg').ok,true);
  assert.strictEqual(L.validateQtyForUnit(1.5,'pcs').ok,false);
  assert.strictEqual(L.validateQtyForUnit(2,'pcs').ok,true);
  assert.strictEqual(L.validateQtyForUnit(0,'kg').ok,false);
  assert.strictEqual(L.validateQtyForUnit(0.1234,'kg').ok,false); // beyond gram precision
  assert.strictEqual(L.validateQtyForUnit(0.714,'kg').qty,0.714);
});
test('qtyForAmount: 100 takar chal at 92/kg', () => {
  const r=L.qtyForAmount(92,100);
  assert.strictEqual(r.ok,true);
  assert.strictEqual(r.qty,1.087);
  assert.strictEqual(r.total,100.0); // 1.087*92 = 100.004 -> 100.00
  assert.strictEqual(L.qtyForAmount(0,100).ok,false);
  assert.strictEqual(L.qtyForAmount(92,0).ok,false);
});
test('lineSync weighed total changes weight, packed total changes price', () => {
  const w=L.lineSync({qty:1,price:92},'total',46,'kg');
  assert.strictEqual(w.qty,0.5); assert.strictEqual(w.price,92); assert.strictEqual(w.total,46);
  const p=L.lineSync({qty:2,price:50},'total',90,'pcs');
  assert.strictEqual(p.qty,2); assert.strictEqual(p.price,45);
  const q=L.lineSync({qty:1,price:92},'qty',0.3333,'kg');
  assert.strictEqual(q.qty,0.333);
});
test('quickWeights chips per unit', () => {
  assert.deepStrictEqual(L.quickWeights('kg').map(w=>w.qty),[0.25,0.5,1,2]);
  assert.deepStrictEqual(L.quickWeights('dozen').map(w=>w.qty),[0.5,1]);
  assert.deepStrictEqual(L.quickWeights('pcs'),[]);
});
test('mergeCatalog carries unit, stock untouched', () => {
  const local=[{id:'P1',nameBn:'চাল',price:90,cost:78,stock:250.5,unit:'kg',catalogVersion:1,batches:[]}];
  const r=L.mergeCatalog(local,[{id:'P1',price:95,cost:80,unit:'kg',version:2},
    {id:'P2',nameBn:'তেল',price:185,cost:165,unit:'l',version:1}]);
  assert.strictEqual(r.products[0].price,95);
  assert.strictEqual(r.products[0].stock,250.5);
  assert.strictEqual(r.products[1].unit,'litre');
  assert.strictEqual(r.products[1].stock,0);
});
test('fractional FEFO + totals for weighed sale', () => {
  const batches=[{id:'B1',qty:10.5,expiry:'2027-01-01'},{id:'B2',qty:20,expiry:'2027-02-01'}];
  const applied=L.applyFefoToBatches(batches,12.25);
  assert.strictEqual(applied.batches[0].qty,0);
  assert.strictEqual(applied.batches[1].qty,18.25);
  const t=L.calcTotals([{price:92,qty:0.5,vatRate:0},{price:185,qty:0.25,vatRate:5}],0);
  assert.strictEqual(t.subtotal,92.25);
});


test('makeExpense voucher: head/payee/method rules', () => {
  const r=L.makeExpense({head:'rent',payee:'Owner',amount:15000,method:'bank',txnId:'BNK1'},'MAIN',1,'2026-12-01',[]);
  assert.strictEqual(r.ok,true); assert.strictEqual(r.expense.id,'EXP-MAIN-0001');
  assert.strictEqual(L.makeExpense({head:'rent',payee:'',amount:10,method:'cash'},'MAIN',2,'2026-12-01',[]).ok,false);
  assert.strictEqual(L.makeExpense({head:'bogus',payee:'x',amount:10,method:'cash'},'MAIN',2,'2026-12-01',[]).ok,false);
  assert.strictEqual(L.makeExpense({head:'other',payee:'x',amount:10,method:'cash'},'MAIN',2,'2026-12-01',[]).ok,false); // note required
  assert.strictEqual(L.makeExpense({head:'utilities',payee:'DPDC',amount:3500,method:'bkash'},'MAIN',2,'2026-12-01',[]).ok,false); // txn required
  assert.strictEqual(L.makeExpense({head:'utilities',payee:'DPDC',amount:3500,method:'bkash',txnId:'T1'},'MAIN',2,'2026-12-01',['t1']).ok,false); // duplicate
});
test('summarizeExpenses by head + budget + void excluded', () => {
  const ex=[{head:'rent',amount:15000,date:'2026-12-01',voided:false},
    {head:'utilities',amount:6000,date:'2026-12-10',voided:false},
    {head:'salary',amount:18000,date:'2026-12-05',voided:true},
    {head:'rent',amount:15000,date:'2026-11-01',voided:false}];
  const s=L.summarizeExpenses(ex,'2026-12-01','2026-12-31',{rent:15000,utilities:5000});
  assert.strictEqual(s.total,21000); assert.strictEqual(s.count,2);
  assert.strictEqual(s.voidedTotal,18000);
  const u=s.byHead.find(r=>r.head==='utilities');
  assert.strictEqual(u.overBudget,true); assert.strictEqual(u.remaining,-1000); assert.strictEqual(u.usedPct,120);
  const rent=s.byHead.find(r=>r.head==='rent');
  assert.strictEqual(rent.overBudget,false); assert.strictEqual(rent.remaining,0);
});
test('voidExpense needs reason, no double void', () => {
  const x=L.makeExpense({head:'transport',payee:'Rickshaw',amount:200,method:'cash'},'MAIN',3,'2026-12-02',[]).expense;
  assert.strictEqual(L.voidExpense(x,'').ok,false);
  const v=L.voidExpense(x,'ভুল এন্ট্রি','2026-12-02');
  assert.strictEqual(v.ok,true); assert.strictEqual(v.expense.voided,true);
  assert.strictEqual(L.voidExpense(v.expense,'again').ok,false);
  assert.strictEqual(x.voided,false); // original untouched
});
test('recurringDue paid/overdue/due/upcoming', () => {
  const tpl=[{id:'R1',head:'rent',amount:15000,payee:'Owner',dueDay:1,active:true},
    {id:'R2',head:'salary',amount:18000,payee:'Staff',dueDay:5,active:true},
    {id:'R3',head:'utilities',amount:3500,payee:'DPDC',dueDay:10,active:true},
    {id:'R4',head:'internet',amount:1200,payee:'ISP',dueDay:20,active:true}];
  const ex=[{id:'EXP-MAIN-0001',recurringId:'R1',amount:15000,date:'2026-12-01',voided:false}];
  const d=L.recurringDue(tpl,ex,'2026-12','2026-12-10');
  assert.deepStrictEqual(d.map(x=>x.status),['paid','overdue','due','upcoming']);
  assert.strictEqual(L.makeRecurringExpense({head:'rent',payee:'O',amount:1,dueDay:29},'Rx').ok,false);
  assert.strictEqual(L.makeRecurringExpense({head:'rent',payee:'O',amount:1,dueDay:28},'Rx').ok,true);
});
test('day-book + drawer include expenses, void excluded', () => {
  const book=L.buildDayBook({expenses:[
    {id:'EXP-MAIN-0001',head:'rent',payee:'Owner',amount:15000,method:'bank',txnId:'B1',date:'2026-12-01',voided:false},
    {id:'EXP-MAIN-0002',head:'transport',payee:'Van',amount:500,method:'cash',date:'2026-12-01',voided:false},
    {id:'EXP-MAIN-0003',head:'salary',payee:'Staff',amount:9999,method:'cash',date:'2026-12-01',voided:true}]},
    '2026-12-01','2026-12-01');
  assert.strictEqual(book.totals.expenses,15500);
  assert.strictEqual(book.totals.moneyOut,15500);
  assert.ok(L.dayBookCsv(book).includes('"expenses","15500"'));
  const dr=L.drawerExpected({float:1000,cashSales:5000,cashExpenses:500,movements:[]});
  assert.strictEqual(dr.expected,5500); assert.strictEqual(dr.cashExpenses,500);
});
test('backup carries expenses + recurring', () => {
  const st={products:[{id:'P1',price:10}],customers:[{id:'C1'}],users:[{id:'U1',role:'owner',pinHash:'x'}],
    settings:{branchId:'MAIN'},expenses:[{id:'EXP-MAIN-0001'}],recurringExpenses:[{id:'R1'}],expenseSeq:1};
  const bk=L.makeBackup(st);
  assert.strictEqual(bk.counts.expenses,1); assert.strictEqual(bk.counts.recurringExpenses,1);
  const rs=L.restoreBackup(bk);
  assert.strictEqual(rs.ok,true); assert.strictEqual(rs.state.expenseSeq,1);
});


// Customer / supplier statements
test('customer statement reconciles to live balance', () => {
  const cust={id:'C1',name:'রহিম',phone:'0171',balance:1450,limit:5000,points:120,
    ledger:[{date:'2026-12-01',type:'baki',amount:2000,note:'INV-1'},
            {date:'2026-12-05',type:'payment',amount:700,method:'bkash',note:'Baki payment'},
            {date:'2026-12-10',type:'baki',amount:150,note:'INV-2'}]};
  const st=L.buildCustomerStatement(cust,[],'','');
  assert.strictEqual(st.opening,0); assert.strictEqual(st.closing,1450);
  assert.strictEqual(st.totalDebit,2150); assert.strictEqual(st.totalCredit,700);
  assert.deepStrictEqual(st.entries.map(e=>e.balance),[2000,1300,1450]);
});
test('customer statement period opening + sales summary', () => {
  const cust={id:'C1',name:'R',balance:1450,limit:5000,points:0,
    ledger:[{date:'2026-12-01',type:'baki',amount:2000,note:'INV-1'},
            {date:'2026-12-05',type:'payment',amount:700,method:'cash'},
            {date:'2026-12-10',type:'baki',amount:150,note:'INV-2'}]};
  const sales=[{customerId:'C1',date:'2026-12-10',total:500,payments:[{method:'cash',amount:350},{method:'baki',amount:150}]},
               {customerId:'C2',date:'2026-12-10',total:999,payments:[{method:'cash',amount:999}]}];
  const st=L.buildCustomerStatement(cust,sales,'2026-12-05','2026-12-31');
  assert.strictEqual(st.opening,2000); assert.strictEqual(st.closing,1450);
  assert.strictEqual(st.entries.length,2);
  assert.deepStrictEqual(st.sales,{invoices:1,total:500,paid:350,baki:150});
  const rev=L.buildCustomerStatement(cust,sales,'2026-12-31','2026-12-05'); // swapped range
  assert.strictEqual(rev.from,'2026-12-05'); assert.strictEqual(rev.closing,1450);
});
test('customer statement pre-system opening baki in opening line', () => {
  const cust={id:'C1',name:'R',balance:1000,limit:5000,ledger:[{date:'2026-12-02',type:'payment',amount:200,method:'cash'}]};
  const st=L.buildCustomerStatement(cust,[],'','');
  assert.strictEqual(st.opening,1200); assert.strictEqual(st.closing,1000);
  assert.strictEqual(L.buildCustomerStatement(null,[],'','').ok,false);
});
test('supplier statement due-added minus payments reconciles', () => {
  const sup={id:'S1',name:'ঢাকা হোলসেল',phone:'0175',due:24500};
  const purchases=[{date:'2026-12-02',supplierName:'ঢাকা হোলসেল',productName:'চাল',qty:10,cost:1000,paid:4000},
                   {date:'2026-12-03',supplierName:'অন্য',productName:'তেল',qty:5,cost:200,paid:0},
                   {date:'2026-12-04',supplierName:'ঢাকা হোলসেল',productName:'ডাল',qty:2,cost:500,paid:1000,paidMethod:'cash'}];
  const pays=[{date:'2026-12-06',supplierId:'S1',amount:1500,method:'bkash',txnId:'TX9'}];
  const st=L.buildSupplierStatement(sup,purchases,pays,'','');
  assert.strictEqual(st.totalDebit,6000); assert.strictEqual(st.totalCredit,1500);
  assert.strictEqual(st.opening,20000); assert.strictEqual(st.closing,24500);
  assert.strictEqual(st.entries.length,3); // due-added, paid-at-once info, payment
  assert.strictEqual(st.entries[1].info,1000); assert.strictEqual(st.entries[1].balance,26000);
});
test('supplier statement period + csv escaping', () => {
  const sup={id:'S1',name:'A, "B" Traders',phone:'',due:500};
  const purchases=[{date:'2026-11-01',supplierName:'A, "B" Traders',productName:'X',qty:1,cost:800,paid:0}];
  const pays=[{date:'2026-12-06',supplierId:'S1',amount:300,method:'cash'}];
  const st=L.buildSupplierStatement(sup,purchases,pays,'2026-12-01','2026-12-31');
  assert.strictEqual(st.opening,800); assert.strictEqual(st.closing,500);
  assert.strictEqual(st.entries.length,1);
  const csv=L.statementCsv(st);
  assert.ok(csv.includes('"A, ""B"" Traders"'));
  assert.ok(csv.includes('Closing balance')); assert.ok(csv.includes(',500'));
  assert.strictEqual(L.statementCsv(null),'');
});
test('customer statement return credit + empty period', () => {
  const cust={id:'C1',name:'R',balance:300,limit:1000,
    ledger:[{date:'2026-12-01',type:'baki',amount:500,note:'INV-1'},
            {date:'2026-12-02',type:'return',amount:200,note:'INV-1'}]};
  const st=L.buildCustomerStatement(cust,[],'2027-01-01','2027-01-31');
  assert.strictEqual(st.entries.length,0); assert.strictEqual(st.opening,300);
  assert.strictEqual(st.closing,300);
  const all=L.buildCustomerStatement(cust,[],'','');
  assert.strictEqual(all.totalCredit,200); assert.strictEqual(all.closing,300);
});


test('reorder velocity: window, returns netted, quotation ignored', () => {
  const sales=[
    {date:'2026-12-20',items:[{productId:'P1',qty:30},{productId:'P2',qty:10}]},
    {date:'2026-11-01',items:[{productId:'P1',qty:99}]},           // outside 30d window
    {date:'2026-12-25',quotation:true,items:[{productId:'P1',qty:50}]}]; // quotation not a sale
  const returns=[{date:'2026-12-22',items:[{productId:'P1',qty:6}]}];
  const v=L.salesVelocity(sales,returns,30,'2026-12-26');
  assert.strictEqual(v.P1.soldQty,24); assert.strictEqual(v.P1.perDay,0.8);
  assert.strictEqual(v.P2.perDay,0.333);
});
test('reorder plan: pack rounding, on-order deducted, target from velocity', () => {
  const products=[{id:'P1',nameEn:'Rice',nameBn:'চাল',unit:'pcs',cost:100,stock:5,lowAt:10,
    supplierId:'S1',parLevel:20,leadDays:2,packSize:12}];
  const sales=[{date:'2026-12-20',items:[{productId:'P1',qty:60}]}]; // 2/day over 30d
  const pos=[{id:'PO-1',status:'partial',items:[{productId:'P1',qty:10,receivedQty:4}]},
             {id:'PO-2',status:'cancelled',items:[{productId:'P1',qty:50,receivedQty:0}]}];
  const rows=L.reorderPlan(products,sales,[],pos,{windowDays:30,coverDays:14,today:'2026-12-26'});
  const r=rows[0];
  assert.strictEqual(r.onOrder,6);                 // cancelled PO ignored
  assert.strictEqual(r.target,28);                 // max(par 20, 2/day x 14)
  assert.strictEqual(r.reorderPoint,10);           // max(lowAt 10, 2 x lead 2)
  assert.strictEqual(r.suggested,24);              // need 28-5-6=17 -> 2 packs of 12
  assert.strictEqual(r.estCost,2400); assert.strictEqual(r.daysCover,2.5);
  assert.strictEqual(r.status,'low');              // 5 <= reorder point, > lead demand 4
});
test('reorder statuses: out, critical, dead, overstock, ok + sort order', () => {
  const mk=(id,stock,extra)=>Object.assign({id,nameEn:id,nameBn:id,unit:'pcs',cost:10,stock,lowAt:5,supplierId:'S1'},extra||{});
  const products=[mk('OK',50,{parLevel:60}),mk('OUT',0),mk('CRIT',3,{leadDays:2}),
    mk('DEAD',100,{parLevel:15}),mk('OVER',200,{parLevel:20})];
  const sales=[{date:'2026-12-20',items:[{productId:'OK',qty:30},{productId:'CRIT',qty:60},
    {productId:'OVER',qty:30}]}]; // OK/OVER 1/day, CRIT 2/day, DEAD/OUT none
  const rows=L.reorderPlan(products,sales,[],[],{windowDays:30,coverDays:14,today:'2026-12-26'});
  const by={}; rows.forEach(r=>by[r.productId]=r.status);
  assert.deepStrictEqual(by,{OK:'ok',OUT:'out',CRIT:'critical',DEAD:'dead',OVER:'overstock'});
  assert.strictEqual(rows[0].productId,'OUT'); assert.strictEqual(rows[1].productId,'CRIT');
  assert.strictEqual(rows.find(r=>r.productId==='DEAD').suggested,0); // never order dead stock
  assert.strictEqual(rows.find(r=>r.productId==='OVER').suggested,0);
});
test('reorder defaults + weighed product fractional pack', () => {
  assert.deepStrictEqual(L.reorderCfg({lowAt:10}),
    {supplierId:'',lowAt:10,parLevel:30,leadDays:2,packSize:1});
  const products=[{id:'P9',nameEn:'Loose rice',nameBn:'খোলা চাল',unit:'kg',cost:78,stock:8.5,
    lowAt:30,supplierId:'S1',parLevel:90,leadDays:2,packSize:5}];
  const rows=L.reorderPlan(products,[],[],[],{windowDays:30,coverDays:14,today:'2026-12-26'});
  assert.strictEqual(rows[0].suggested,85); // need 81.5 -> 17 x 5kg packs
  assert.strictEqual(rows[0].status,'low'); // no sales yet but below reorder point: order to par
});
test('reorder groups by supplier + csv', () => {
  const rows=L.reorderPlan([
    {id:'A',nameEn:'A, "x"',nameBn:'ক',unit:'pcs',cost:10,stock:0,lowAt:5,supplierId:'S1',parLevel:10,packSize:1},
    {id:'B',nameEn:'B',nameBn:'খ',unit:'pcs',cost:20,stock:0,lowAt:5,supplierId:'S2',parLevel:10,packSize:1},
    {id:'C',nameEn:'C',nameBn:'গ',unit:'pcs',cost:5,stock:0,lowAt:5,parLevel:10,packSize:1},
    {id:'D',nameEn:'D',nameBn:'ঘ',unit:'pcs',cost:5,stock:99,lowAt:5,supplierId:'S1',parLevel:10,packSize:1}],
    [],[],[],{windowDays:30,coverDays:14,today:'2026-12-26'});
  const groups=L.reorderGroups(rows,[{id:'S1',name:'One'},{id:'S2',name:'Two'}]);
  assert.strictEqual(groups.length,3); // D needs nothing
  assert.strictEqual(groups[0].supplierName,'Two'); // highest est cost first (200)
  assert.strictEqual(groups.find(g=>g.supplierId==='').supplierName,'No supplier set');
  const csv=L.reorderCsv(rows);
  assert.ok(csv.startsWith('Product,Supplier ID,Status'));
  assert.ok(csv.includes('"A, ""x"""'));
});
test('reorder plan does not mutate inputs', () => {
  const products=[{id:'P1',nameEn:'Rice',nameBn:'চাল',unit:'pcs',cost:100,stock:5,lowAt:10,supplierId:'S1'}];
  const before=JSON.stringify(products);
  L.reorderPlan(products,[{date:'2026-12-20',items:[{productId:'P1',qty:30}]}],[],[],
    {windowDays:30,coverDays:14,today:'2026-12-26'});
  assert.strictEqual(JSON.stringify(products),before);
});



test('named hold: keeps customer/discount/coupon/quotation, duplicate name blocked', () => {
  const cart=[{productId:'P1',nameBn:'চাল',nameEn:'Rice',price:100,qty:2,unit:'pcs'},
              {productId:'P2',nameBn:'তেল',nameEn:'Oil',price:50,qty:1,unit:'pcs'}];
  const r=L.makeHold({name:'রহিম ভাই',note:'টাকা আনতে গেছেন',cart,customerId:'C01',
    customerName:'রহিম উদ্দিন',customerPhone:'01711000001',discount:10,
    couponCode:'welcome10',quotation:false,total:200,heldBy:'Owner (owner)',
    branchId:'MIRPUR-01',deviceId:'DEV-1'},[],3,'2026-12-26T01:00:00.000Z');
  assert.ok(r.ok); assert.strictEqual(r.hold.id,'HOLD-MIRPUR-01-0003');
  assert.strictEqual(r.hold.couponCode,'WELCOME10');
  assert.strictEqual(r.hold.total,200); assert.strictEqual(r.hold.lineCount,2);
  assert.strictEqual(r.hold.itemCount,3);
  cart[0].qty=99; assert.strictEqual(r.hold.cart[0].qty,2); // deep copy
  const dup=L.makeHold({name:' রহিম ভাই ',cart:r.hold.cart},[r.hold],4);
  assert.ok(!dup.ok && /already exists/.test(dup.errors.join(' ')));
  assert.ok(!L.makeHold({name:'x',cart:[]},[],1).ok);
  const auto=L.makeHold({cart:r.hold.cart,customerName:'ফাতেমা বেগম'},[],5);
  assert.strictEqual(auto.hold.name,'ফাতেমা বেগম'); // defaults to customer
});
test('hold age/summary/search: stale >4h, expired >24h, oldest first', () => {
  const now=Date.parse('2026-12-26T12:00:00.000Z');
  const holds=[
    {id:'HOLD-MAIN-0002',name:'New',total:100,heldAt:'2026-12-26T11:30:00.000Z',cart:[]},
    {id:'HOLD-MAIN-0001',name:'রহিম',customerPhone:'01711000001',total:250,heldAt:'2026-12-25T10:00:00.000Z',cart:[]},
    {id:'HOLD-MAIN-0003',name:'Stale',total:50,heldAt:'2026-12-26T06:00:00.000Z',cart:[]}];
  assert.strictEqual(L.holdAge(holds[0],now).status,'fresh');
  assert.strictEqual(L.holdAge(holds[2],now).status,'stale');
  assert.strictEqual(L.holdAge(holds[1],now).status,'expired');
  assert.strictEqual(L.holdAge({},now).status,'unknown');
  const s=L.holdSummary(holds,now);
  assert.deepStrictEqual([s.count,s.value,s.stale,s.expired],[3,400,1,1]);
  assert.strictEqual(L.searchHolds(holds,'')[0].name,'রহিম'); // oldest first
  assert.strictEqual(L.searchHolds(holds,'01711').length,1);
  assert.strictEqual(L.searchHolds(holds,'hold-main-0003')[0].name,'Stale');
});
test('hold merge + recall check: same price merges, drift/stock flagged', () => {
  const current=[{productId:'P1',price:100,qty:1,unit:'pcs'}];
  const merged=L.mergeCartLines(current,[
    {productId:'P1',price:100,qty:2,unit:'pcs'},
    {productId:'P1',price:90,qty:1,unit:'pcs'},   // override price stays separate
    {productId:'P2',price:50,qty:0.5,unit:'kg'}]);
  assert.strictEqual(merged.length,3);
  assert.strictEqual(merged[0].qty,3); assert.strictEqual(current[0].qty,1);
  const hold={quotation:false,cart:[
    {productId:'P1',nameBn:'চাল',price:100,qty:5,unit:'pcs'},
    {productId:'P9',nameBn:'নেই',price:10,qty:1,unit:'pcs'}]};
  const chk=L.holdRecallCheck(hold,[{id:'P1',nameBn:'চাল',price:110,stock:3,unit:'pcs'}]);
  assert.ok(!chk.ok); assert.strictEqual(chk.warnings.length,3); // stock, price, missing
  const q=L.holdRecallCheck({quotation:true,cart:hold.cart.slice(0,1)},
    [{id:'P1',nameBn:'চাল',price:100,stock:3,unit:'pcs'}]);
  assert.ok(q.ok); // quotation holds ignore stock
});
test('legacy hold migration + backup carries holds/holdSeq', () => {
  const m=L.migrateHold({cart:[{productId:'P1',price:100,qty:2}],discount:10},0,'MAIN');
  assert.strictEqual(m.id,'HOLD-MAIN-0001'); assert.strictEqual(m.name,'Hold #1');
  assert.strictEqual(m.total,180); assert.strictEqual(m.heldAt,'');
  const state={products:[{id:'P1',price:100}],customers:[{id:'C1'}],
    users:L.defaultUsers('1234'),settings:{branchId:'MAIN'},holds:[m],holdSeq:7};
  const b=L.makeBackup(state);
  assert.strictEqual(b.counts.holds,1);
  const restored=L.restoreBackup(b);
  assert.ok(restored.ok); assert.strictEqual(restored.state.holdSeq,7);
  assert.strictEqual(restored.state.holds[0].name,'Hold #1');
});

test('baki aging FIFO: payments clear oldest tranche first, buckets reconcile', () => {
  const c={id:'C1',name:'রহিম',phone:'01711000001',balance:700,limit:5000,ledger:[
    {date:'2026-10-01',type:'baki',amount:1000},
    {date:'2026-12-20',type:'baki',amount:500},
    {date:'2026-12-22',type:'payment',amount:800,method:'cash'}]};
  const a=L.bakiAging(c,'2026-12-26');
  // 800 payment clears 1000-old tranche down to 200 (86 days), 500 is 6 days
  assert.strictEqual(a.buckets.d61_90,200);
  assert.strictEqual(a.buckets.d0_7,500);
  assert.strictEqual(a.oldestDays,86); assert.strictEqual(a.status,'critical');
  assert.strictEqual(a.lastPaymentDate,'2026-12-22'); assert.strictEqual(a.daysSincePayment,4);
  const sum=Object.values(a.buckets).reduce((s,x)=>s+x,0);
  assert.strictEqual(Math.round(sum*100)/100,700); // reconciles to balance
  assert.strictEqual(c.ledger.length,3); // inputs untouched
});
test('baki aging: undated opening -> unknown, over-limit critical, no balance none', () => {
  const a=L.bakiAging({id:'C2',name:'x',phone:'',balance:1500,limit:1000,ledger:[]},'2026-12-26');
  assert.strictEqual(a.buckets.unknown,1500); assert.strictEqual(a.oldestDays,null);
  assert.ok(a.overLimit); assert.strictEqual(a.status,'critical');
  assert.strictEqual(a.utilisationPct,150);
  assert.strictEqual(L.bakiAging({id:'C3',balance:0,limit:1000,ledger:[]},'2026-12-26').status,'none');
  // ledger above live balance: oldest trimmed as assumed paid
  const b=L.bakiAging({id:'C4',balance:100,limit:0,ledger:[
    {date:'2026-11-01',type:'baki',amount:900},
    {date:'2026-12-24',type:'baki',amount:100}]},'2026-12-26');
  assert.strictEqual(b.buckets.d0_7,100); assert.strictEqual(b.oldestDays,2);
});
test('baki reminder draft: wa.me link, polite Bangla, guards, cooldown flag', () => {
  const c={id:'C1',name:'রহিম উদ্দিন',phone:'+8801711000001',balance:1450,limit:5000,
    ledger:[{date:'2026-12-01',type:'baki',amount:1450}],
    reminders:[{date:'2026-12-25',channel:'whatsapp_opened',amount:1450}]};
  const r=L.bakiReminder(c,'আল-মদিনা সুপার শপ','2026-12-26');
  assert.ok(r.ok); assert.strictEqual(r.phone,'01711000001');
  assert.ok(r.whatsappUrl.startsWith('https://wa.me/8801711000001?text='));
  assert.ok(decodeURIComponent(r.whatsappUrl).includes('৳1,450.00'));
  assert.ok(r.message.includes('ভুল মনে হলে জানাবেন'));
  assert.ok(r.sms.length<r.message.length);
  assert.ok(r.aging.reminderTooSoon); // yesterday -> warn, not block
  assert.ok(!L.bakiReminder({id:'C9',name:'x',phone:'01711000009',balance:0,ledger:[]},'Shop','2026-12-26').ok);
  assert.ok(!L.bakiReminder({id:'C8',name:'x',phone:'123',balance:100,ledger:[]},'Shop','2026-12-26').ok);
});
test('baki aging summary + csv: oldest first, totals, quoting', () => {
  const customers=[
    {id:'C1',name:'New, A',phone:'01711000001',balance:300,limit:1000,ledger:[{date:'2026-12-24',type:'baki',amount:300}]},
    {id:'C2',name:'Old B',phone:'',balance:2000,limit:1000,ledger:[{date:'2026-09-01',type:'baki',amount:2000}]},
    {id:'C3',name:'Clear',phone:'01822000002',balance:0,limit:1000,ledger:[]}];
  const s=L.bakiAgingSummary(customers,'2026-12-26');
  assert.strictEqual(s.total,2300); assert.strictEqual(s.customers,2);
  assert.strictEqual(s.critical,1); assert.strictEqual(s.noPhone,1);
  assert.strictEqual(s.rows[0].name,'Old B'); // oldest first
  assert.strictEqual(s.buckets.d90p,2000);
  const csv=L.bakiAgingCsv(customers,'2026-12-26');
  assert.ok(csv.includes('"New, A"')); assert.ok(csv.startsWith('Customer,Phone,Balance'));
});


test('abc: Pareto A/B/C by net revenue share, discount+coupon+returns netted', () => {
  const P=[1,2,3,4].map(i=>({id:'P'+i,nameBn:'প'+i,nameEn:'Prod'+i,category:'x',
    cost:50,price:100,stock:10,unit:'pcs'}));
  // revenues before netting: 800 / 100 / 60 / 40 -> A=800 (80%), B=100+60, C=40
  const S=[{date:'2026-12-20',items:[
    {productId:'P1',price:100,cost:50,qty:8},{productId:'P2',price:100,cost:50,qty:1},
    {productId:'P3',price:60,cost:50,qty:1},{productId:'P4',price:40,cost:50,qty:1}]}];
  const a=L.abcAnalysis(P,S,[],{windowDays:90,today:'2026-12-26'});
  assert.strictEqual(a.totalRevenue,1000);
  assert.deepStrictEqual(a.rows.map(r=>r.abcClass),['A','B','B','C']);
  assert.strictEqual(a.classes.A.sharePct,80);
  assert.strictEqual(a.rows[0].cumulativePct,80);
  // discount + coupon pro-rata + return refund net out
  const b=L.abcAnalysis(P.slice(0,2),[{date:'2026-12-20',discountPct:10,
    coupon:{amount:90},items:[{productId:'P1',price:100,cost:50,qty:10},
    {productId:'P2',price:100,cost:50,qty:10}]}],
    [{date:'2026-12-22',items:[{productId:'P1',qty:1,refund:90,cost:50}]}],
    {windowDays:90,today:'2026-12-26'});
  // each line: 1000*0.9 - 45 coupon = 855; P1 minus 90 refund = 765
  assert.strictEqual(b.rows.find(r=>r.productId==='P1').revenue,765);
  assert.strictEqual(b.rows.find(r=>r.productId==='P1').soldQty,9);
  assert.strictEqual(b.rows.find(r=>r.productId==='P2').revenue,855);
});
test('abc: dead = stock + 60d no sale (or never), slow = 90d+ cover, capital locked', () => {
  const P=[{id:'P1',nameBn:'চাল',nameEn:'Rice',cost:80,price:100,stock:10,unit:'pcs'},
    {id:'P2',nameBn:'পুরনো',nameEn:'Old',cost:200,price:250,stock:5,unit:'pcs'},
    {id:'P3',nameBn:'নতুন',nameEn:'New',cost:30,price:40,stock:20,unit:'pcs'},
    {id:'P4',nameBn:'শেষ',nameEn:'Gone',cost:10,price:15,stock:0,unit:'pcs'}];
  const S=[{date:'2026-12-25',items:[{productId:'P1',price:100,cost:80,qty:90},
      {productId:'P4',price:15,cost:10,qty:50}]},
    {date:'2026-09-01',items:[{productId:'P2',price:250,cost:200,qty:2}]},
    {date:'2026-12-25',quotation:true,items:[{productId:'P3',price:40,cost:30,qty:99}]}];
  const a=L.abcAnalysis(P,S,[],{windowDays:90,today:'2026-12-26'});
  const by=id=>a.rows.find(r=>r.productId===id);
  assert.strictEqual(by('P2').status,'dead'); // 116 days since sale
  assert.strictEqual(by('P2').capitalLocked,1000);
  assert.strictEqual(by('P3').status,'dead'); // never sold; quotation does not count
  assert.strictEqual(by('P3').lastSaleDate,'');
  assert.strictEqual(by('P4').status,'out');
  assert.strictEqual(by('P1').status,'ok'); // 90 sold/90d = 1/day, 10 days cover
  assert.strictEqual(a.deadCount,2); assert.strictEqual(a.deadCapital,1600);
  assert.strictEqual(a.deadRows[0].productId,'P2'); // biggest locked taka first
  assert.ok(a.deadShareOfStockPct>0);
  // slow: sold recently but cover > 90 days
  const s=L.abcAnalysis([{id:'P9',nameEn:'Slow',cost:10,price:12,stock:500,unit:'pcs'}],
    [{date:'2026-12-25',items:[{productId:'P9',price:12,cost:10,qty:9}]}],
    [],{windowDays:90,today:'2026-12-26'});
  assert.strictEqual(s.rows[0].status,'slow'); assert.strictEqual(s.slowCount,1);
  assert.strictEqual(s.rows[0].action,'stop-reorder');
});
test('abc: window excludes old sales, empty shop is honest, csv quoting', () => {
  const P=[{id:'P1',nameBn:'চাল',nameEn:'Rice, Miniket',category:'চাল',cost:80,price:100,stock:3,unit:'pcs'}];
  const S=[{date:'2026-01-01',items:[{productId:'P1',price:100,cost:80,qty:10}]}];
  const a=L.abcAnalysis(P,S,[],{windowDays:30,today:'2026-12-26'});
  assert.strictEqual(a.totalRevenue,0); assert.strictEqual(a.rows[0].abcClass,'C');
  assert.strictEqual(a.rows[0].status,'dead'); assert.strictEqual(a.rows[0].daysSinceSale,359);
  const csv=L.abcCsv(a);
  assert.ok(csv.startsWith('Product,Category,ABC class'));
  assert.ok(csv.includes('"Rice, Miniket"')); assert.ok(csv.includes('dead'));
  assert.strictEqual(P[0].stock,3); // inputs untouched
});

test('gift: issue validates amount/method/txn/expiry, code is branch-prefixed', () => {
  const r=L.makeGiftCard({amount:1000,method:'bkash',txnId:'BK1',buyer:'A',recipient:'B',expiryMonths:12},[],7,'MAIN','2026-12-26',[]);
  assert.strictEqual(r.ok,true);
  assert.ok(r.card.code.startsWith('GC-MAIN-000007-'));
  assert.strictEqual(r.card.balance,1000);
  assert.strictEqual(r.card.expiryDate,'2027-12-26');
  assert.strictEqual(L.makeGiftCard({amount:20,method:'cash'},[],8,'MAIN','2026-12-26',[]).ok,false); // under 50
  assert.strictEqual(L.makeGiftCard({amount:500,method:'bkash'},[],8,'MAIN','2026-12-26',[]).ok,false); // txn required
  assert.strictEqual(L.makeGiftCard({amount:500,method:'bkash',txnId:'BK1'},[],8,'MAIN','2026-12-26',['bk1']).ok,false); // duplicate txn
  assert.strictEqual(L.makeGiftCard({amount:500,method:'cash',expiryMonths:99},[],8,'MAIN','2026-12-26',[]).ok,false);
  assert.strictEqual(L.giftExpiryDate('2026-01-31',1),'2026-02-28'); // month-end clamp
  const sc=L.makeGiftCard({amount:350,method:'store-credit',sourceInvoice:'MAIN-000001'},[],9,'MAIN','2026-12-26',[]);
  assert.strictEqual(sc.ok,true); // store credit needs no txn
});
test('gift: partial redeem keeps remainder, over-balance/over-bill/expired/void blocked', () => {
  const c=L.makeGiftCard({amount:1000,method:'cash'},[],1,'MAIN','2026-01-01',[]).card;
  assert.strictEqual(L.giftRedeemCheck(c,400,900,'2026-06-01').ok,true);
  const after=L.applyGiftRedeem(c,400,'MAIN-000010','2026-06-01');
  assert.strictEqual(after.balance,600);
  assert.strictEqual(L.giftCardStatus(after,'2026-06-01'),'partial');
  assert.strictEqual(c.balance,1000); // input untouched
  assert.strictEqual(L.giftRedeemCheck(after,700,900,'2026-06-01').ok,false); // over balance
  assert.strictEqual(L.giftRedeemCheck(after,600,500,'2026-06-01').ok,false); // over bill, no cash back
  assert.strictEqual(L.giftRedeemCheck(after,100,500,'2027-01-02').ok,false); // expired (expiry 2027-01-01)
  assert.strictEqual(L.giftCardStatus(after,'2027-01-02'),'expired');
  const v=L.voidGiftCard(after,'lost card','2026-06-02T10:00:00Z');
  assert.strictEqual(v.ok,true);
  assert.strictEqual(L.giftRedeemCheck(v.card,100,500,'2026-06-03').ok,false);
  assert.strictEqual(L.voidGiftCard(after,'','2026-06-02').ok,false); // reason required
  assert.strictEqual(L.findGiftCard([after],' '+after.code.toLowerCase()+' ').code,after.code);
});
test('gift: summary liability, expiring soon, redeemed after partial void, csv', () => {
  const a=L.makeGiftCard({amount:1000,method:'cash',buyer:'Rahim, Sr'},[],1,'MAIN','2026-12-01',[]).card;
  const b=L.applyGiftRedeem(L.makeGiftCard({amount:500,method:'cash'},[],2,'MAIN','2026-01-10',[]).card,200,'INV1','2026-02-01');
  const vd=L.voidGiftCard(b,'refunded','2026-03-01T00:00:00Z').card; // 300 unspent voided, 200 was redeemed
  const sum=L.giftSummary([a,vd],'2026-12-26');
  assert.strictEqual(sum.outstanding,1000);
  assert.strictEqual(sum.redeemed,200);
  assert.strictEqual(sum.voidedBalance,300);
  assert.strictEqual(sum.issued,1500);
  const soon=L.makeGiftCard({amount:200,method:'cash',expiryMonths:1},[],3,'MAIN','2026-12-10',[]).card;
  assert.strictEqual(L.giftSummary([soon],'2026-12-26').expiring30,1);
  const csv=L.giftCsv([a],'2026-12-26');
  assert.ok(csv.includes('"Code","Status"')); assert.ok(csv.includes('"Rahim, Sr"'));
});
test('gift: day-book books issue as liability money-in, redeem non-cash, store credit once', () => {
  const card=L.makeGiftCard({amount:1000,method:'cash',buyer:'A'},[],1,'MAIN','2026-12-26',[]).card;
  const sc=L.makeGiftCard({amount:350,method:'store-credit',sourceInvoice:'MAIN-000001'},[],2,'MAIN','2026-12-26',[]).card;
  const book=L.buildDayBook({sales:[{invoice:'MAIN-000002',date:'2026-12-26',total:400,profit:100,
      items:[],payments:[{method:'giftcard',amount:400,txnId:card.code}]}],
    returns:[{invoice:'MAIN-000001',date:'2026-12-26',refundTotal:350,method:'store-credit',giftCode:sc.code,customerName:'A'}],
    giftCards:[card,sc],customers:[],purchases:[],supplierPayments:[],cashMovements:[],expenses:[],stockAdjustments:[]},
    '2026-12-26','2026-12-26');
  assert.strictEqual(book.totals.giftIssued,1000);
  assert.strictEqual(book.totals.giftRedeemed,400);
  assert.strictEqual(book.totals.storeCreditIssued,350);
  assert.strictEqual(book.totals.moneyIn,1000); // cash for card in; redeem is non-cash
  assert.strictEqual(book.totals.moneyOut,0); // store credit is not cash out
  assert.strictEqual(book.totals.salesTotal,400); // issue never inflates sales
  const d=L.drawerExpected({float:500,cashSales:0,cashRefunds:0,bakiCash:0,movements:[],cashExpenses:0,giftCash:1000});
  assert.strictEqual(d.expected,1500);
});


test('prt: debit-note number is branch-prefixed and zero-padded', () => {
  assert.strictEqual(L.purchaseReturnNumber('MAIN',1),'PRT-MAIN-000001');
  assert.strictEqual(L.purchaseReturnNumber('mirpur 2',42),'PRT-MIRPUR2-000042');
  assert.deepStrictEqual(L.PURCHASE_RETURN_REASONS.map(r=>r.id),
    ['damaged','expired','wrong_item','short_delivery','quality','other']);
  assert.ok(L.PURCHASE_RETURN_REASONS.every(r=>r.bn&&r.en));
});
test('prt: validation — qty over stock, no reason, bkash without txn, bad settlement/cost', () => {
  const sup={id:'S1',name:'Sup',due:1000,creditBalance:0};
  const prod={id:'P1',nameBn:'চাল',nameEn:'Rice',stock:5,cost:100,unit:'pcs'};
  assert.strictEqual(L.makePurchaseReturn({qty:6,reason:'damaged'},sup,prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePurchaseReturn({qty:0,reason:'damaged'},sup,prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePurchaseReturn({qty:1},sup,prod,'MAIN',1,'2026-12-26').ok,false); // reason required
  assert.strictEqual(L.makePurchaseReturn({qty:1,reason:'nope'},sup,prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePurchaseReturn({qty:1,reason:'expired',settlement:'bkash'},sup,prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePurchaseReturn({qty:1,reason:'expired',settlement:'bank',txnId:'B1'},sup,prod,'MAIN',1,'2026-12-26').ok,true);
  assert.strictEqual(L.makePurchaseReturn({qty:1,reason:'damaged',settlement:'card'},sup,prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePurchaseReturn({qty:1,reason:'damaged',unitCost:-5},sup,prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePurchaseReturn({qty:1,reason:'damaged'},null,prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePurchaseReturn({qty:1,reason:'damaged'},sup,null,'MAIN',1,'2026-12-26').ok,false);
});
test('prt: due_adjust splits value into due reduced + credit added, cost defaults to product cost', () => {
  const sup={id:'S1',name:'Sup',due:300,creditBalance:50};
  const prod={id:'P1',nameBn:'তেল',nameEn:'Oil',stock:10,cost:100,unit:'pcs'};
  const r=L.makePurchaseReturn({qty:5,reason:'damaged'},sup,prod,'MAIN',3,'2026-12-26');
  assert.strictEqual(r.ok,true);
  assert.strictEqual(r.record.id,'PRT-MAIN-000003');
  assert.strictEqual(r.record.value,500); // default unit cost = product.cost
  assert.strictEqual(r.dueReduced,300); assert.strictEqual(r.creditAdded,200);
  assert.strictEqual(r.refundAmount,0); assert.strictEqual(r.stockOut,5);
  assert.strictEqual(r.record.dueAfter,0); assert.strictEqual(r.record.creditAfter,250);
});
test('prt: cash/bkash refund leaves due and credit untouched', () => {
  const sup={id:'S1',name:'Sup',due:300,creditBalance:50};
  const prod={id:'P1',nameBn:'তেল',nameEn:'Oil',stock:10,cost:100,unit:'pcs'};
  const r=L.makePurchaseReturn({qty:2,unitCost:90,reason:'quality',settlement:'bkash',txnId:'BK9'},sup,prod,'MAIN',4,'2026-12-26');
  assert.strictEqual(r.ok,true);
  assert.strictEqual(r.refundAmount,180); assert.strictEqual(r.dueReduced,0); assert.strictEqual(r.creditAdded,0);
  assert.strictEqual(r.record.dueAfter,300); assert.strictEqual(r.record.creditAfter,50);
  assert.strictEqual(r.record.txnId,'BK9');
});
test('prt: applyPurchaseReturnToSupplier is immutable and writes a ledger entry', () => {
  const sup={id:'S1',name:'Sup',due:300,creditBalance:50,ledger:[]};
  const prod={id:'P1',nameBn:'তেল',nameEn:'Oil',stock:10,cost:100,unit:'pcs'};
  const rec=L.makePurchaseReturn({qty:5,reason:'expired'},sup,prod,'MAIN',5,'2026-12-26').record;
  const next=L.applyPurchaseReturnToSupplier(sup,rec);
  assert.strictEqual(next.due,0); assert.strictEqual(next.creditBalance,250);
  assert.strictEqual(sup.due,300); assert.strictEqual(sup.creditBalance,50); // input untouched
  assert.strictEqual(next.ledger.length,1);
  assert.strictEqual(next.ledger[0].type,'purchase_return');
  assert.strictEqual(next.ledger[0].ref,'PRT-MAIN-000005');
  assert.strictEqual(next.ledger[0].creditAdded,200);
});
test('prt: applySupplierCredit consumes credit before due grows', () => {
  const sup={id:'S1',name:'Sup',due:100,creditBalance:250,ledger:[]};
  const a=L.applySupplierCredit(sup,400,'2026-12-26');
  assert.strictEqual(a.creditUsed,250); assert.strictEqual(a.dueAdded,150);
  assert.strictEqual(a.supplier.due,250); assert.strictEqual(a.supplier.creditBalance,0);
  assert.strictEqual(sup.due,100); assert.strictEqual(sup.creditBalance,250); // input untouched
  assert.strictEqual(a.supplier.ledger[0].type,'credit_applied');
  const b=L.applySupplierCredit({id:'S2',name:'X',due:0,creditBalance:900},300);
  assert.strictEqual(b.creditUsed,300); assert.strictEqual(b.dueAdded,0);
  assert.strictEqual(b.supplier.due,0); assert.strictEqual(b.supplier.creditBalance,600);
  const c=L.applySupplierCredit({id:'S3',name:'Y',due:50},200); // no creditBalance field yet
  assert.strictEqual(c.creditUsed,0); assert.strictEqual(c.supplier.due,250);
  assert.strictEqual(c.supplier.creditBalance,0);
});
test('prt: summary by reason/settlement and csv quoting', () => {
  const sup={id:'S1',name:'Sup, Ltd',due:10000,creditBalance:0};
  const prod={id:'P1',nameBn:'চাল',nameEn:'Rice',stock:50,cost:100,unit:'pcs'};
  const a=L.makePurchaseReturn({qty:2,reason:'damaged'},sup,prod,'MAIN',1,'2026-12-26').record;
  const b=L.makePurchaseReturn({qty:3,reason:'damaged',settlement:'cash'},sup,prod,'MAIN',2,'2026-12-26').record;
  const c=L.makePurchaseReturn({qty:1,reason:'expired'},sup,prod,'MAIN',3,'2026-12-26').record;
  const sum=L.summarizePurchaseReturns([a,b,c]);
  assert.strictEqual(sum.count,3); assert.strictEqual(sum.totalValue,600);
  assert.strictEqual(sum.dueReduced,300); assert.strictEqual(sum.refundAmount,300);
  assert.strictEqual(sum.byReason.damaged.count,2); assert.strictEqual(sum.byReason.damaged.value,500);
  assert.strictEqual(sum.byReason.expired.value,100);
  assert.strictEqual(sum.bySettlement.cash.value,300);
  const csv=L.purchaseReturnCsv([a]);
  assert.ok(csv.includes('"Debit note","Date","Supplier"'));
  assert.ok(csv.includes('"PRT-MAIN-000001"')); assert.ok(csv.includes('"Sup, Ltd"'));
  assert.strictEqual(L.summarizePurchaseReturns([]).totalValue,0);
});
test('prt: day-book — due_adjust non-cash, refund money-in, credit used on next purchase', () => {
  const sup={id:'S1',name:'Sup',due:300,creditBalance:0};
  const prod={id:'P1',nameBn:'তেল',nameEn:'Oil',stock:20,cost:100,unit:'pcs'};
  const debit=L.makePurchaseReturn({qty:5,reason:'damaged'},sup,prod,'MAIN',1,'2026-12-26').record; // 500: due 300 + credit 200
  const refund=L.makePurchaseReturn({qty:2,reason:'quality',settlement:'bkash',txnId:'BK1'},sup,prod,'MAIN',2,'2026-12-26').record; // 200 in
  const book=L.buildDayBook({purchaseReturns:[debit,refund],
    purchases:[{date:'2026-12-26',supplierName:'Sup',productName:'তেল',qty:10,cost:100,paid:0,creditUsed:200,batchId:'B9'}],
    sales:[],returns:[],customers:[],supplierPayments:[],cashMovements:[],expenses:[],stockAdjustments:[],giftCards:[]},
    '2026-12-26','2026-12-26');
  assert.strictEqual(book.totals.purchaseReturns,700);
  assert.strictEqual(book.totals.purchaseReturnCredit,200);
  assert.strictEqual(book.totals.purchaseReturnRefund,200);
  assert.strictEqual(book.totals.supplierCreditUsed,200);
  assert.strictEqual(book.totals.supplierDueAdded,800); // 1000 purchase - 200 credit
  assert.strictEqual(book.totals.moneyIn,200); // bkash refund in; debit note is non-cash
  assert.strictEqual(book.totals.moneyOut,0);
  assert.ok(book.entries.some(e=>e.type==='purchase_return_due'&&e.nonCash&&e.out===500));
  assert.ok(book.entries.some(e=>e.type==='purchase_return_refund'&&e.in===200&&e.method==='bkash'&&e.txnId==='BK1'));
  assert.ok(L.dayBookCsv(book).includes('"purchase_returns","700"'));
  const d=L.drawerExpected({float:500,cashSales:0,cashRefunds:0,bakiCash:0,movements:[],purchaseReturnCash:200});
  assert.strictEqual(d.expected,700); // cash supplier refund sits in the drawer
});
test('prt: supplier statement shows debit note, credit note and refund; reconciles', () => {
  const sup={id:'S1',name:'Sup',phone:'01',due:0,creditBalance:200};
  const prod={id:'P1',nameBn:'তেল',nameEn:'Oil',stock:20,cost:100,unit:'pcs'};
  const debit=L.makePurchaseReturn({qty:5,reason:'damaged'},
    {id:'S1',name:'Sup',due:300,creditBalance:0},prod,'MAIN',1,'2026-12-20').record;
  const refund=L.makePurchaseReturn({qty:1,reason:'quality',settlement:'cash'},
    sup,prod,'MAIN',2,'2026-12-21').record;
  const purchases=[{date:'2026-12-10',supplierName:'Sup',productName:'তেল',qty:3,cost:100,paid:0,batchId:'B1'}];
  const st=L.buildSupplierStatement(sup,purchases,[],'','',[debit,refund]);
  assert.strictEqual(st.ok,true);
  assert.strictEqual(st.closing,0); assert.strictEqual(st.currentBalance,0);
  assert.strictEqual(st.creditBalance,200);
  const row=st.entries.find(e=>e.type==='purchase_return');
  assert.ok(row); assert.strictEqual(row.credit,300); assert.strictEqual(row.info,200);
  assert.ok(row.label.includes('credit note 200'));
  const rrow=st.entries.find(e=>e.type==='purchase_return_refund');
  assert.ok(rrow); assert.strictEqual(rrow.credit,0); assert.strictEqual(rrow.info,100); // refund never cuts due
  const legacy=L.buildSupplierStatement({id:'S1',name:'Sup',due:300},purchases,[],'','');
  assert.strictEqual(legacy.closing,300); // omitted param = old behaviour
});
test('prt: backup carries purchaseReturns/prtSeq and supplier creditBalance', () => {
  const state={products:[{id:'P1',price:10}],customers:[{id:'C1'}],
    users:[{id:'U1',role:'owner',pinHash:'x'}],settings:{branchId:'MAIN'},
    suppliers:[{id:'S1',name:'Sup',due:0,creditBalance:200,ledger:[]}],
    purchaseReturns:[{id:'PRT-MAIN-000001',value:500}],prtSeq:1};
  const bk=L.makeBackup(state);
  assert.strictEqual(bk.counts.purchaseReturns,1);
  const rs=L.restoreBackup(JSON.parse(JSON.stringify(bk)));
  assert.strictEqual(rs.ok,true);
  assert.strictEqual(rs.state.purchaseReturns.length,1);
  assert.strictEqual(rs.state.prtSeq,1);
  assert.strictEqual(rs.state.suppliers[0].creditBalance,200);
  const old=JSON.parse(JSON.stringify(state)); delete old.purchaseReturns; delete old.prtSeq;
  delete old.suppliers[0].creditBalance;
  const rs2=L.restoreBackup(L.makeBackup(old));
  assert.deepStrictEqual(rs2.state.purchaseReturns,[]);
  assert.strictEqual(rs2.state.prtSeq,0);
  assert.strictEqual(rs2.state.suppliers[0].creditBalance,0);
});



// --- Price control + backup health ---
test('price: single change records margin, impact, PIN flag', () => {
  const prod={id:'P1',nameBn:'চাল',nameEn:'Rice',category:'চাল',unit:'pcs',price:100,cost:80,wholesale:90,stock:10};
  const r=L.makePriceChange({newPrice:110,reason:'market'},prod,'MAIN',1,'2026-12-26','Owner');
  assert.strictEqual(r.ok,true); assert.strictEqual(r.record.id,'PRC-MAIN-000001');
  assert.strictEqual(r.record.changePct,10); assert.strictEqual(r.requiresPin,true); // 10% jump
  assert.strictEqual(r.record.marginAfterPct,27.27);
  assert.strictEqual(r.record.retailValueImpact,100);
  const small=L.makePriceChange({newPrice:105,reason:'market'},prod,'MAIN',2,'2026-12-26');
  assert.strictEqual(small.requiresPin,false);
  const applied=L.applyPriceChange(prod,r.record);
  assert.strictEqual(applied.price,110); assert.strictEqual(prod.price,100); // original untouched
  assert.strictEqual(applied.lastPriceChangeId,'PRC-MAIN-000001');
});
test('price: guards — no-change, no reason, wholesale>retail, other needs note, below cost PIN', () => {
  const prod={id:'P1',nameBn:'তেল',price:100,cost:80,wholesale:90,stock:5};
  assert.strictEqual(L.makePriceChange({newPrice:100,reason:'market'},prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePriceChange({newPrice:110},prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePriceChange({newPrice:95,newWholesale:96,reason:'market'},prod,'MAIN',1,'2026-12-26').ok,false);
  assert.strictEqual(L.makePriceChange({newPrice:95,reason:'other'},prod,'MAIN',1,'2026-12-26').ok,false);
  const bc=L.makePriceChange({newPrice:75,reason:'clearance'},prod,'MAIN',1,'2026-12-26');
  assert.strictEqual(bc.ok,true); assert.strictEqual(bc.record.belowCost,true);
  assert.strictEqual(bc.requiresPin,true); assert.strictEqual(bc.record.marginAfterPct,-6.67);
  assert.strictEqual(L.marginPct(0,10),null);
});
test('price: bulk plan preview with rounding, category filter, below-cost count', () => {
  const prods=[
    {id:'A',nameBn:'a',category:'স্ন্যাকস',price:102,cost:90,wholesale:95,stock:10},
    {id:'B',nameBn:'b',category:'স্ন্যাকস',price:50,cost:48,wholesale:49,stock:4},
    {id:'C',nameBn:'c',category:'পানীয়',price:200,cost:100,wholesale:150,stock:2}];
  const plan=L.bulkPricePlan(prods,{category:'স্ন্যাকস',pct:-10,roundTo:5});
  assert.strictEqual(plan.ok,true); assert.strictEqual(plan.count,2);
  assert.strictEqual(plan.rows[0].newPrice,90); // 91.8 -> 90
  assert.strictEqual(plan.rows[1].newPrice,45); assert.strictEqual(plan.belowCostCount,1);
  assert.strictEqual(L.bulkPricePlan(prods,{pct:0}).ok,false);
  assert.strictEqual(L.bulkPricePlan(prods,{pct:101}).ok,false);
  assert.strictEqual(prods[0].price,102); // preview never mutates
});
test('price: summary + CSV + backup carry priceChanges', () => {
  const prod={id:'P1',nameBn:'চাল, দেশি',category:'চাল',price:100,cost:80,wholesale:90,stock:10};
  const a=L.makePriceChange({newPrice:110,reason:'market'},prod,'MAIN',1,'2026-12-26','Owner').record;
  const b=L.makePriceChange({newPrice:70,reason:'clearance',bulkId:'BULK-1'},prod,'MAIN',2,'2026-12-26').record;
  const sum=L.summarizePriceChanges([a,b]);
  assert.strictEqual(sum.count,2); assert.strictEqual(sum.up,1); assert.strictEqual(sum.down,1);
  assert.strictEqual(sum.belowCost,1); assert.strictEqual(sum.bulk,1);
  assert.ok(L.priceHistoryCsv([a]).includes('"PRC-MAIN-000001"'));
  assert.ok(L.priceHistoryCsv([a]).includes('"চাল, দেশি"'));
  const state={products:[{id:'P1',price:110}],customers:[{id:'C1'}],
    users:[{id:'U1',role:'owner',pinHash:'x'}],settings:{branchId:'MAIN'},
    priceChanges:[a],priceSeq:1};
  const bk=L.makeBackup(state); assert.strictEqual(bk.counts.priceChanges,1);
  const rs=L.restoreBackup(JSON.parse(JSON.stringify(bk)));
  assert.strictEqual(rs.ok,true); assert.strictEqual(rs.state.priceSeq,1);
  const old=JSON.parse(JSON.stringify(state)); delete old.priceChanges; delete old.priceSeq;
  const rs2=L.restoreBackup(L.makeBackup(old));
  assert.deepStrictEqual(rs2.state.priceChanges,[]); assert.strictEqual(rs2.state.priceSeq,0);
});
test('backup health: never / ok / due / overdue', () => {
  const now=Date.parse('2026-12-26T12:00:00Z');
  assert.strictEqual(L.backupHealth('',now).status,'never');
  assert.strictEqual(L.backupHealth('garbage',now).due,true);
  assert.strictEqual(L.backupHealth('2026-12-26T06:00:00Z',now).status,'ok');
  assert.strictEqual(L.backupHealth('2026-12-25T06:00:00Z',now).status,'due'); // 30h
  const od=L.backupHealth('2026-12-20T12:00:00Z',now);
  assert.strictEqual(od.status,'overdue'); assert.strictEqual(od.ageHours,144);
});


// --- Cashier / staff performance ---
function saleFixture(by,total,extra){
  return Object.assign({invoice:'INV-'+Math.random(),date:'2026-12-20',soldBy:by,
    subtotal:total,discount:0,total:total,profit:total*0.2,
    items:[{qty:2},{qty:1}],payments:[{method:'cash',amount:total}]},extra||{});}
test('cashier: aggregates sales, payments, discount, baki, share', () => {
  const sales=[
    saleFixture('Rahim (cashier)',1000,{soldById:'U03',discount:100,subtotal:1100,
      coupon:{code:'X',amount:50},payments:[{method:'cash',amount:600},{method:'bkash',amount:400,txnId:'T1'}]}),
    saleFixture('Rahim (cashier)',500,{date:'2026-12-21',
      payments:[{method:'baki',amount:500}]}),
    saleFixture('Owner / মালিক (owner)',1500,{date:'2026-12-21'}),
    saleFixture('Rahim (cashier)',9999,{date:'2026-11-01'})]; // out of range
  const rep=L.cashierPerformance(sales,[],[],[],'2026-12-01','2026-12-31');
  assert.strictEqual(rep.rows.length,2);
  const rahim=rep.rows.find(r=>r.name==='Rahim');
  assert.strictEqual(rahim.role,'cashier'); assert.strictEqual(rahim.userId,'U03');
  assert.strictEqual(rahim.invoices,2); assert.strictEqual(rahim.gross,1500);
  assert.strictEqual(rahim.avgBasket,750); assert.strictEqual(rahim.activeDayCount,2);
  assert.strictEqual(rahim.cashCollected,600); assert.strictEqual(rahim.digitalCollected,400);
  assert.strictEqual(rahim.payments.baki,500); assert.strictEqual(rahim.bakiSharePct,33.33);
  assert.strictEqual(rahim.discountRatePct,9.38); // 150 / 1600
  assert.strictEqual(rahim.sharePct,50);
  assert.strictEqual(rep.totals.gross,3000); assert.strictEqual(rep.totals.invoices,3);
  // reversed range is swapped, not empty
  assert.strictEqual(L.cashierPerformance(sales,[],[],[],'2026-12-31','2026-12-01').totals.gross,3000);
});
test('cashier: returns attributed to processor, old returns inferred to seller', () => {
  const sales=[saleFixture('Rahim (cashier)',1000,{invoice:'INV-1'})];
  const returns=[
    {invoice:'INV-1',date:'2026-12-22',refundTotal:200,processedBy:'Karim (manager)',processedById:'U02'},
    {invoice:'INV-1',date:'2026-12-23',refundTotal:100}]; // legacy, no processor
  const rep=L.cashierPerformance(sales,returns,[],[],'2026-12-01','2026-12-31');
  const karim=rep.rows.find(r=>r.name==='Karim');
  const rahim=rep.rows.find(r=>r.name==='Rahim');
  assert.strictEqual(karim.refunds,200); assert.strictEqual(karim.returnsAttributedToSeller,0);
  assert.strictEqual(rahim.refunds,100); assert.strictEqual(rahim.returnsAttributedToSeller,1);
  assert.strictEqual(rahim.netAfterReturns,900);
  assert.strictEqual(rep.totals.netAfterReturns,700);
});
test('cashier: audit signals + flags need 5-invoice sample, unattributed ignored', () => {
  const sales=[]; for(let i=0;i<5;i++)sales.push(saleFixture('Rahim (cashier)',1000,
    {discount:200,subtotal:1200,payments:[{method:'baki',amount:1000}]}));
  const audit=[
    {at:'2026-12-20T10:00:00Z',action:'void_line',by:'Rahim (cashier)'},
    {at:'2026-12-20T10:01:00Z',action:'void_line',by:'Rahim (cashier)'},
    {at:'2026-12-20T10:02:00Z',action:'manager_pin_fail',by:'Rahim (cashier)'},
    {at:'2026-12-20T10:03:00Z',action:'manager_pin_fail',by:'Rahim (cashier)'},
    {at:'2026-12-20T10:04:00Z',action:'manager_pin_fail',by:'Rahim (cashier)'},
    {at:'2026-12-20T10:05:00Z',action:'void_line',by:'—'}];
  const rep=L.cashierPerformance(sales,[],audit,
    [{date:'2026-12-20',soldBy:'Rahim (cashier)',total:2000,status:'converted'},
     {date:'2026-12-20',soldBy:'Rahim (cashier)',total:1000,status:'open'}],
    '2026-12-01','2026-12-31');
  const r=rep.rows[0];
  assert.strictEqual(rep.rows.length,1); // '—' audit created no phantom staff
  assert.strictEqual(r.voidLines,2); assert.strictEqual(r.pinFails,3);
  assert.ok(r.flags.includes('high-discount')); assert.ok(r.flags.includes('high-due'));
  assert.ok(r.flags.includes('pin-fails')); assert.ok(!r.flags.includes('many-voids'));
  assert.strictEqual(r.quotations,2); assert.strictEqual(r.quotationConversionPct,50);
  // one invoice only: no discount/baki flag branding
  const small=L.cashierPerformance([sales[0]],[],[],[],'2026-12-01','2026-12-31');
  assert.deepStrictEqual(small.rows[0].flags,[]);
  assert.strictEqual(L.parseStaffLabel('').known,false);
  assert.strictEqual(L.parseStaffLabel('A (B) (manager)').name,'A (B)');
});
test('cashier: CSV escapes names and carries signals', () => {
  const rep=L.cashierPerformance([saleFixture('Rahim, Jr (cashier)',1000)],[],[],[],
    '2026-12-01','2026-12-31');
  const csv=L.cashierCsv(rep);
  assert.ok(csv.includes('"Rahim, Jr"')); assert.ok(csv.includes('"cashier"'));
  assert.ok(csv.split('\n')[0].includes('Signals'));
  assert.strictEqual(L.cashierCsv(null).split('\n').length,1);
});



// Day-end closing
function dayEndFixture(extra){
  return Object.assign({
    settings:{branchId:'MAIN',lastBackupAt:'2026-12-26T01:00:00.000Z'},
    shift:{open:true,float:500,openedAt:'2026-12-26T02:00:00.000Z'},
    sales:[{invoice:'INV-1',date:'2026-12-26',total:1000,vat:0,discount:0,profit:200,
      payments:[{method:'cash',amount:700},{method:'bkash',amount:300,txnId:'T1'}],items:[]}],
    returns:[{id:'RET-1',invoice:'INV-0',date:'2026-12-26',refundTotal:100,method:'cash',items:[]}],
    customers:[{id:'C1',name:'Rahim',balance:2000,limit:5000,
      ledger:[{date:'2026-11-01',type:'baki',amount:2200},
              {date:'2026-12-26',type:'payment',amount:200,method:'cash'}]}],
    products:[{id:'P1',nameBn:'Chal',stock:50,lowAt:5,cost:60,
      batches:[{id:'B1',qty:50,expiry:'2027-06-01',cost:60}]}],
    expenses:[{id:'EXP-1',date:'2026-12-26',amount:150,method:'cash',head:'transport'}],
    recurringExpenses:[],purchaseOrders:[],suppliers:[{id:'S1',name:'Sup',due:1000}],
    giftCards:[{id:'G1',balance:300,voided:false,issuedDate:'2026-12-20',method:'cash',amount:500}],
    holds:[],outbox:[],deadLetter:[],cashMovements:[],purchases:[],
    supplierPayments:[],purchaseReturns:[],dayClosings:[]
  },extra||{});}
const DAY_NOW=Date.parse('2026-12-26T16:00:00.000Z');
test('day-end: summary + drawer expected reconciles', () => {
  const sum=L.dayEndSummary(dayEndFixture(),'2026-12-26');
  assert.strictEqual(sum.invoices,1); assert.strictEqual(sum.salesTotal,1000);
  assert.strictEqual(sum.refunds,100); assert.strictEqual(sum.bakiCollected,200);
  // float 500 + cash 700 - refund 100 + baki cash 200 - cash expense 150
  assert.strictEqual(sum.drawer.expected,1150);
  assert.strictEqual(L.closingNumber('main branch',7),'CLS-MAINBRANCH-000007');
});
test('day-end: checklist warns shift/old baki, ready when no blockers', () => {
  const c=L.dayEndChecklist(dayEndFixture(),'2026-12-26',DAY_NOW);
  assert.strictEqual(c.ready,true); assert.strictEqual(c.blockers.length,0);
  const ids=c.warnings.map(w=>w.id);
  assert.ok(ids.includes('shift')); assert.ok(ids.includes('baki'));
  assert.strictEqual(c.items.find(i=>i.id==='gift-liability').amount,300);
});
test('day-end: expired batch + dead-letter + stale hold are blockers', () => {
  const d=dayEndFixture({deadLetter:[{id:'E1'}],
    products:[{id:'P1',stock:5,lowAt:1,cost:60,
      batches:[{id:'B1',qty:5,expiry:'2026-12-20',cost:60}]}],
    holds:[{id:'H1',total:400,heldAt:'2026-12-24T00:00:00.000Z',cart:[]}]});
  const c=L.dayEndChecklist(d,'2026-12-26',DAY_NOW);
  assert.strictEqual(c.ready,false);
  assert.deepStrictEqual(c.blockers.map(b=>b.id).sort(),['expiry','holds','sync']);
  const blocked=L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:1150,
    acknowledgeWarnings:true,nowMs:DAY_NOW,seq:1});
  assert.strictEqual(blocked.ok,false);
  const noNote=L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:1150,
    acknowledgeWarnings:true,overrideBlockers:true,nowMs:DAY_NOW,seq:1});
  assert.strictEqual(noNote.ok,false); // override needs a note
  const over=L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:1150,
    acknowledgeWarnings:true,overrideBlockers:true,note:'write-off kalke',
    nowMs:DAY_NOW,seq:1,by:'Owner (owner)'});
  assert.strictEqual(over.ok,true); assert.strictEqual(over.requiresPin,true);
  assert.deepStrictEqual(over.record.overriddenBlockers.sort(),['expiry','holds','sync']);
});
test('day-end: closing validates counted cash, future date, warning ack, variance', () => {
  const d=dayEndFixture();
  assert.strictEqual(L.makeDayEndClosing(d,{date:'2026-12-27',countedCash:1,
    acknowledgeWarnings:true,nowMs:DAY_NOW}).ok,false);
  assert.strictEqual(L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:'',
    acknowledgeWarnings:true,nowMs:DAY_NOW}).ok,false);
  assert.strictEqual(L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:1150,
    nowMs:DAY_NOW}).ok,false); // warnings not acknowledged
  const short=L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:400,
    acknowledgeWarnings:true,nowMs:DAY_NOW,seq:2});
  assert.strictEqual(short.ok,false); // variance -750 needs note
  const ok=L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:1100,
    acknowledgeWarnings:true,nowMs:DAY_NOW,seq:2,by:'Manager (manager)'});
  assert.strictEqual(ok.ok,true); assert.strictEqual(ok.variance,-50);
  assert.strictEqual(ok.requiresPin,false);
  assert.strictEqual(ok.record.id,'CLS-MAIN-000002');
  assert.strictEqual(ok.record.shiftWasOpen,true);
  assert.strictEqual(ok.record.summary.salesTotal,1000);
});
test('day-end: re-close supersedes and needs PIN + note; CSV escapes', () => {
  const first=L.makeDayEndClosing(dayEndFixture(),{date:'2026-12-26',
    countedCash:1150,acknowledgeWarnings:true,nowMs:DAY_NOW,seq:1}).record;
  const d=dayEndFixture({dayClosings:[first]});
  assert.strictEqual(L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:1150,
    acknowledgeWarnings:true,nowMs:DAY_NOW,seq:2}).ok,false);
  const re=L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:1150,
    acknowledgeWarnings:true,note:'late sale, "quoted"',nowMs:DAY_NOW,seq:2});
  assert.strictEqual(re.ok,true); assert.strictEqual(re.requiresPin,true);
  assert.strictEqual(re.record.supersedes,first.id);
  const csv=L.dayClosingsCsv([re.record]);
  assert.ok(csv.includes('"CLS-MAIN-000002"'));
  assert.ok(csv.includes('""quoted""'));
  assert.strictEqual(L.dayClosingsCsv(null).split('\n').length,1);
});
test('denominations: note-by-note total, pieces, validation', () => {
  const r=L.denominationCount({1000:2,500:1,100:3,20:'',5:2});
  assert.strictEqual(r.ok,true); assert.strictEqual(r.total,2810);
  assert.strictEqual(r.pieces,8); assert.strictEqual(r.hasAny,true);
  assert.deepStrictEqual(r.rows.map(x=>[x.denom,x.count,x.amount]),
    [[1000,2,2000],[500,1,500],[100,3,300],[5,2,10]]);
  assert.strictEqual(L.denominationText(r.rows),'৳1000×2=2000; ৳500×1=500; ৳100×3=300; ৳5×2=10');
  assert.strictEqual(L.denominationCount(null).hasAny,false);
  assert.strictEqual(L.denominationCount({}).total,0);
  assert.strictEqual(L.denominationCount([{denom:200,count:2}]).total,400);
  assert.strictEqual(L.denominationCount({1000:-1}).ok,false);
  assert.strictEqual(L.denominationCount({1000:1.5}).ok,false);
  assert.strictEqual(L.denominationCount({300:1}).ok,false); // no ৳300 note
  assert.strictEqual(L.denominationCount({1000:'abc'}).ok,false);
});
test('day-end: denomination count derives counted cash, mismatch blocked', () => {
  const d=dayEndFixture(); // expected drawer 1150
  const ok=L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:'',
    denominations:{1000:1,100:1,50:1},acknowledgeWarnings:true,
    nowMs:DAY_NOW,seq:3,by:'Manager (manager)'});
  assert.strictEqual(ok.ok,true); assert.strictEqual(ok.record.countedCash,1150);
  assert.strictEqual(ok.variance,0); assert.strictEqual(ok.record.denominationPieces,3);
  assert.deepStrictEqual(ok.record.denominations.map(x=>x.denom),[1000,100,50]);
  const mismatch=L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:1200,
    denominations:{1000:1,100:1,50:1},acknowledgeWarnings:true,nowMs:DAY_NOW,seq:3});
  assert.strictEqual(mismatch.ok,false);
  assert.ok(mismatch.errors.join(' ').includes('মিলছে না'));
  const bad=L.makeDayEndClosing(d,{date:'2026-12-26',countedCash:1150,
    denominations:{1000:-2},acknowledgeWarnings:true,nowMs:DAY_NOW,seq:3});
  assert.strictEqual(bad.ok,false);
  const csv=L.dayClosingsCsv([ok.record]);
  assert.ok(csv.split('\n')[0].includes('Denominations'));
  assert.ok(csv.includes('৳1000×1=1000'));
});
test('day-end: backup carries dayClosings/closingSeq', () => {
  const rec=L.makeDayEndClosing(dayEndFixture(),{date:'2026-12-26',
    countedCash:1150,acknowledgeWarnings:true,nowMs:DAY_NOW,seq:1}).record;
  const state={products:[{id:'P1',price:10}],customers:[{id:'C1'}],
    users:[{id:'U1',role:'owner',pinHash:'x'}],settings:{branchId:'MAIN'},
    dayClosings:[rec],closingSeq:1};
  const bk=L.makeBackup(state);
  assert.strictEqual(bk.counts.dayClosings,1);
  const restored=L.restoreBackup(bk);
  assert.strictEqual(restored.ok,true);
  assert.strictEqual(restored.state.dayClosings[0].id,rec.id);
  assert.strictEqual(restored.state.closingSeq,1);
});


// Supplier price-list import (CSV)
const SPL_PRODUCTS=[
  {id:'P1',nameBn:'মিনিকেট চাল',nameEn:'Miniket Rice',barcode:'111',category:'চাল',
   cost:400,price:495,wholesale:470,stock:25,packSize:1,supplierId:'S01',unit:'pcs',
   batches:[{id:'B1',qty:25,expiry:'2027-01-01',cost:400}]},
  {id:'P2',nameBn:'চা',nameEn:'Tea',barcode:'222',category:'পানীয়',
   cost:70,price:100,wholesale:90,stock:10,packSize:6,supplierId:'',unit:'pcs',batches:[]},
  {id:'P3',nameBn:'চিনি',nameEn:'Sugar',barcode:'333',category:'মুদি',
   cost:90,price:110,wholesale:100,stock:5,packSize:1,supplierId:'S01',unit:'kg',batches:[]}];
test('supplier price list: parser handles BOM/CRLF/quotes/extra cols/aliases', () => {
  const r=L.parseSupplierPriceList('\ufeffBarcode,Product Name,Unit Cost,MRP,Trade Price,Pack Size,Supplier Note\r\n'+
    '111,"Rice, Miniket","৳450",520,490,12,call me\r\n\r\n,Tea,80,,,,\r\n');
  assert.strictEqual(r.ok,true); assert.strictEqual(r.rows.length,2);
  assert.strictEqual(r.rows[0].name,'Rice, Miniket');
  assert.strictEqual(r.rows[0].cost,450); assert.strictEqual(r.rows[0].price,520);
  assert.strictEqual(r.rows[0].wholesale,490); assert.strictEqual(r.rows[0].packSize,12);
  assert.strictEqual(r.rows[0].line,2); assert.strictEqual(r.rows[1].line,4);
  assert.deepStrictEqual(r.rows[1].errors,[]);
  assert.ok(L.supplierPriceListTemplate().startsWith('barcode,name,cost,price,wholesale,packSize'));
});
test('supplier price list: header required, cost required >0, optional >0', () => {
  assert.strictEqual(L.parseSupplierPriceList('').ok,false);
  assert.strictEqual(L.parseSupplierPriceList('barcode,name\n111,Rice').ok,false); // no cost col
  assert.strictEqual(L.parseSupplierPriceList('cost\n450').ok,false); // no barcode/name col
  const r=L.parseSupplierPriceList('barcode,name,cost,price,packSize\n111,Rice,,,\n222,Tea,-5,,\n333,Sugar,95,0,-1\n,,50,,');
  assert.strictEqual(r.ok,true);
  assert.ok(r.rows.every(x=>x.errors.length>0));
});
test('supplier price list: barcode beats name, exact name fallback, unmatched/duplicate', () => {
  const parsed=L.parseSupplierPriceList(
    'barcode,name,cost\n111,Tea,450\n, tea ,75\n999,Nope,10\n111,Miniket Rice,460\n,Sugar,95');
  const plan=L.planSupplierPriceImport(parsed.rows,SPL_PRODUCTS);
  assert.strictEqual(plan.rows[0].productId,'P1'); // barcode wins over Tea name
  assert.strictEqual(plan.rows[0].matchedBy,'barcode');
  assert.strictEqual(plan.rows[1].productId,'P2'); assert.strictEqual(plan.rows[1].matchedBy,'name');
  assert.strictEqual(plan.rows[2].status,'unmatched');
  assert.strictEqual(plan.rows[3].status,'duplicate');
  assert.strictEqual(plan.rows[4].status,'ready');
  assert.strictEqual(plan.summary.ready,3); assert.strictEqual(plan.summary.duplicate,1);
  assert.strictEqual(plan.rows[0].oldCost,400); assert.strictEqual(plan.rows[0].costChangePct,12.5);
});
test('supplier price list: margin warning, wholesale>retail invalid, ambiguous name', () => {
  const plan=L.planSupplierPriceImport(L.parseSupplierPriceList(
    'barcode,name,cost,price,wholesale\n222,Tea,105,,\n333,Sugar,95,100,120').rows,SPL_PRODUCTS);
  assert.strictEqual(plan.rows[0].status,'ready');
  assert.strictEqual(plan.rows[0].marginWarning,true); // 105 >= price 100
  assert.strictEqual(plan.summary.marginWarnings,1);
  assert.strictEqual(plan.summary.requiresPin,true);
  assert.strictEqual(plan.rows[1].status,'invalid'); // wholesale 120 > price 100
  const dup=[{id:'A',nameEn:'Soap',nameBn:'',barcode:'1',cost:10,price:20,stock:1},
             {id:'B',nameEn:'soap',nameBn:'',barcode:'2',cost:10,price:20,stock:1}];
  const amb=L.planSupplierPriceImport([{line:2,barcode:'',name:'SOAP',cost:12,errors:[]}],dup);
  assert.strictEqual(amb.rows[0].status,'ambiguous');
});
test('supplier price list: apply updates fields + supplier, PRC records, no stock change, no mutation', () => {
  const before=JSON.stringify(SPL_PRODUCTS);
  const plan=L.planSupplierPriceImport(L.parseSupplierPriceList(
    'barcode,name,cost,price,wholesale,packSize\n111,,450,520,490,12\n,Tea,75,,,\n999,Nope,10,,,').rows,SPL_PRODUCTS);
  const r=L.applySupplierPriceImport(plan,SPL_PRODUCTS,{supplierId:'S09',
    supplierName:'New Supplier',branchId:'MAIN',seqStart:5,date:'2026-12-26',
    importId:'SPL-20261226-5',by:'Owner (owner)'});
  assert.strictEqual(JSON.stringify(SPL_PRODUCTS),before); // inputs untouched
  assert.strictEqual(r.appliedCount,2); assert.strictEqual(r.skipped,1);
  const p1=r.products.find(p=>p.id==='P1'),p2=r.products.find(p=>p.id==='P2');
  assert.strictEqual(p1.cost,450); assert.strictEqual(p1.price,520);
  assert.strictEqual(p1.wholesale,490); assert.strictEqual(p1.packSize,12);
  assert.strictEqual(p1.supplierId,'S09'); assert.strictEqual(p1.stock,25);
  assert.deepStrictEqual(p1.batches,SPL_PRODUCTS[0].batches);
  assert.strictEqual(p2.cost,75); assert.strictEqual(p2.price,100); // price untouched
  assert.strictEqual(p2.supplierId,'S09'); assert.strictEqual(p2.stock,10);
  assert.strictEqual(r.records.length,2);
  assert.strictEqual(r.records[0].id,'PRC-MAIN-000005');
  assert.strictEqual(r.records[0].reason,'supplier_price_list');
  assert.strictEqual(r.records[0].bulkId,'SPL-20261226-5');
  assert.strictEqual(r.records[0].oldCost,400); assert.strictEqual(r.records[0].newCost,450);
  assert.strictEqual(r.nextSeq,7);
});
test('supplier price list: unchanged rows skipped, pack/supplier-only change applies without PRC', () => {
  const plan=L.planSupplierPriceImport(L.parseSupplierPriceList(
    'barcode,name,cost,packSize\n333,,90,1\n222,,70,24').rows,SPL_PRODUCTS);
  assert.strictEqual(plan.rows[0].unchanged,true);
  const r=L.applySupplierPriceImport(plan,SPL_PRODUCTS,{supplierId:'S01',
    branchId:'MAIN',seqStart:1,date:'2026-12-26'});
  // P3 fully unchanged (supplier already S01) skipped; P2 pack 6->24 applied, no PRC
  assert.strictEqual(r.appliedCount,1); assert.strictEqual(r.skipped,1);
  assert.strictEqual(r.records.length,0);
  assert.strictEqual(r.products.find(p=>p.id==='P2').packSize,24);
  assert.strictEqual(r.products.find(p=>p.id==='P2').supplierId,'S01');
});



// --- customer insights / top customers + history ---
const CI_CUST=[{id:'C1',name:'Rahim',phone:'01711000001',balance:500,limit:5000,points:120},
  {id:'C2',name:'Karim',phone:'01711000002',balance:0,limit:2000,points:0},
  {id:'C3',name:'Never Bought',phone:'',balance:0,limit:1000,points:0}];
function ciSale(id,cust,date,total,items,payments){
  return {invoice:id,customerId:cust,customerName:cust,date:date,total:total,
    discount:0,profit:total*0.1,items:items||[],payments:payments||[{method:'cash',amount:total}]};}
test('customer insights: named vs walk-in, net of returns, top products', () => {
  const sales=[ciSale('I1','C1','2026-12-20',1000,
      [{productId:'P1',nameBn:'চাল',nameEn:'Rice',qty:2,price:400},
       {productId:'P2',nameBn:'তেল',nameEn:'Oil',qty:1,price:200}],
      [{method:'cash',amount:600},{method:'baki',amount:400}]),
    ciSale('I2','C1','2026-12-24',500,[{productId:'P1',nameBn:'চাল',nameEn:'Rice',qty:1,price:500}]),
    ciSale('I3','','2026-12-24',300,[]),
    ciSale('I4','C2','2026-12-01',200,[]),
    Object.assign(ciSale('Q1','C1','2026-12-25',9999,[]),{quotation:true})];
  const rets=[{invoice:'I1',customerId:'C1',date:'2026-12-21',refundTotal:200,method:'cash',items:[]}];
  const r=L.customerInsights(CI_CUST,sales,rets,{from:'2026-12-01',to:'2026-12-26',today:'2026-12-26'});
  const c1=r.rows.find(x=>x.customerId==='C1');
  assert.strictEqual(c1.invoices,2); assert.strictEqual(c1.gross,1500);
  assert.strictEqual(c1.netAfterReturns,1300); assert.strictEqual(c1.avgBasket,750);
  assert.strictEqual(c1.payments.baki,400); assert.strictEqual(c1.currentDue,500);
  assert.strictEqual(c1.topProducts[0].productId,'P1');
  assert.strictEqual(c1.topProducts[0].qty,3); assert.strictEqual(c1.topProducts[0].revenue,1300);
  assert.strictEqual(r.totals.walkInNet,300); assert.strictEqual(r.totals.namedNet,1500);
  assert.strictEqual(r.totals.netAfterReturns,1800);
  assert.strictEqual(r.rows[0].customerId,'C1'); // sorted by net
  assert.strictEqual(r.rows.find(x=>x.customerId==='C3').segment,'no-purchase');
});
test('customer insights: segments champion/loyal/at-risk/dormant/new', () => {
  const mk=(cust,n,last,total)=>Array.from({length:n},(_,i)=>
    ciSale(cust+'-'+i,cust,last,total,[]));
  const cust=[{id:'CH',name:'Champ'},{id:'LO',name:'Loyal'},{id:'AR',name:'Risk'},
    {id:'DO',name:'Dormant'},{id:'NE',name:'New'}];
  const sales=[...mk('CH',10,'2026-12-25',6000),...mk('LO',5,'2026-12-20',1000),
    ...mk('AR',3,'2026-10-01',1000),...mk('DO',2,'2026-08-01',1000),
    ...mk('NE',1,'2026-12-25',500)];
  const r=L.customerInsights(cust,sales,[],{today:'2026-12-26'});
  const seg=id=>r.allRows.find(x=>x.customerId===id).segment;
  assert.strictEqual(seg('CH'),'champion'); assert.strictEqual(seg('LO'),'loyal');
  assert.strictEqual(seg('AR'),'at-risk'); assert.strictEqual(seg('DO'),'dormant');
  assert.strictEqual(seg('NE'),'new');
  assert.strictEqual(L.customerInsights(cust,sales,[],{today:'2026-12-26',segment:'at-risk'}).rows.length,1);
});
test('customer insights: date range, sort, search, unknown customer bucket', () => {
  const sales=[ciSale('A','C1','2026-11-01',5000,[]),ciSale('B','C2','2026-12-20',100,[]),
    ciSale('C','GHOST','2026-12-20',700,[])];
  const r=L.customerInsights(CI_CUST,sales,[],{from:'2026-12-01',to:'2026-12-26',today:'2026-12-26'});
  assert.strictEqual(r.allRows.find(x=>x.customerId==='C1').invoices,0); // out of range
  assert.strictEqual(r.totals.walkInNet,700); // ghost never credited to named
  const byRecent=L.customerInsights(CI_CUST,sales,[],{today:'2026-12-26',sort:'recent'});
  assert.strictEqual(byRecent.rows[0].lastDate,'2026-12-20');
  const found=L.customerInsights(CI_CUST,sales,[],{today:'2026-12-26',query:'rahim'});
  assert.strictEqual(found.rows.length,1); assert.strictEqual(found.rows[0].customerId,'C1');
});
test('customer history: timeline desc, returns negative, summary, limit', () => {
  const sales=[ciSale('I1','C1','2026-12-20',1000,
      [{productId:'P1',nameBn:'চাল',nameEn:'Rice',qty:2,price:500}]),
    ciSale('I2','C1','2026-12-24',500,[]),ciSale('I3','C2','2026-12-24',900,[])];
  const rets=[{invoice:'I1',customerId:'C1',date:'2026-12-21',refundTotal:200,
    method:'cash',items:[{productId:'P1',nameBn:'চাল',qty:1}]}];
  const h=L.customerHistory('C1',sales,rets,{});
  assert.strictEqual(h.entries.length,3);
  assert.strictEqual(h.entries[0].invoice,'I2');
  assert.strictEqual(h.entries[1].type,'return'); assert.strictEqual(h.entries[1].total,-200);
  assert.strictEqual(h.summary.invoices,2); assert.strictEqual(h.summary.netAfterReturns,1300);
  assert.strictEqual(h.summary.avgBasket,750);
  assert.strictEqual(L.customerHistory('C1',sales,rets,{limit:1}).entries.length,1);
});
test('customer insights CSV: header, quoting, segment + top products', () => {
  const r=L.customerInsights([{id:'C9',name:'A, "B"',phone:'01',balance:0,limit:0,points:5}],
    [ciSale('I1','C9','2026-12-25',1000,[{productId:'P1',nameBn:'চাল',qty:2,price:500}])],[],
    {today:'2026-12-26'});
  const csv=L.customerInsightsCsv(r);
  assert.ok(csv.startsWith('"Customer ID","Name"'));
  assert.ok(csv.includes('"A, ""B"""')); assert.ok(csv.includes('চাল x2'));
});
test('customer insights: empty inputs honest, no mutation', () => {
  const before=JSON.stringify(CI_CUST);
  const r=L.customerInsights(CI_CUST,[],[],{today:'2026-12-26'});
  assert.strictEqual(r.totals.netAfterReturns,0); assert.strictEqual(r.totals.buyers,0);
  assert.strictEqual(JSON.stringify(CI_CUST),before);
  assert.strictEqual(L.customerHistory('C1',[],[],{}).entries.length,0);
});


/* ---- backdating / period lock ---- */
const CLOSINGS=[{id:'CLS-MAIN-000001',date:'2026-12-24',closedAt:'2026-12-24T16:00:00Z'},
  {id:'CLS-MAIN-000002',date:'2026-12-25',closedAt:'2026-12-25T16:00:00Z'},
  {id:'CLS-MAIN-000003',date:'2026-12-25',closedAt:'2026-12-26T05:00:00Z',supersedes:'CLS-MAIN-000002'}];
test('period lock: latest closed date wins, re-close id shown', () => {
  assert.deepStrictEqual(L.latestClosedDate(CLOSINGS),
    {date:'2026-12-25',closingId:'CLS-MAIN-000003'});
  assert.deepStrictEqual(L.latestClosedDate([]),{date:'',closingId:''});
  assert.strictEqual(L.latestClosedDate([{date:'junk'}]).date,'');
});
test('period lock: on/before closed date locked, after open, no closings open', () => {
  assert.strictEqual(L.closedDateLock(CLOSINGS,'2026-12-25').locked,true);
  assert.strictEqual(L.closedDateLock(CLOSINGS,'2026-12-20').locked,true);
  assert.strictEqual(L.closedDateLock(CLOSINGS,'2026-12-26').locked,false);
  assert.strictEqual(L.closedDateLock([],'2026-12-20').locked,false);
  assert.strictEqual(L.closedDateLock(CLOSINGS,'').locked,false);
  const l=L.closedDateLock(CLOSINGS,'2026-12-25');
  assert.strictEqual(l.requiresPin,true); assert.strictEqual(l.requiresReason,true);
  assert.ok(l.labelBn.includes('CLS-MAIN-000003'));
});
test('period lock: override needs reason, record shape for server', () => {
  assert.strictEqual(L.makeLockOverride(CLOSINGS,{date:'2026-12-25',reason:'  '}).ok,false);
  assert.strictEqual(L.makeLockOverride(CLOSINGS,{date:'2026-12-26',reason:'late entry'}).ok,false);
  const r=L.makeLockOverride(CLOSINGS,{date:'2026-12-25',action:'expense EXP-1',
    reason:'বিদ্যুৎ বিল দেরিতে এসেছে',by:'Owner (owner)',branchId:'MAIN',
    nowMs:Date.parse('2026-12-26T06:00:00Z')});
  assert.strictEqual(r.ok,true);
  assert.ok(r.record.id.startsWith('LKO-MAIN-'));
  assert.strictEqual(r.record.closingId,'CLS-MAIN-000003');
  assert.strictEqual(r.record.at,'2026-12-26T06:00:00.000Z');
});
test('period lock: pending re-close until a newer closing supersedes', () => {
  const ov=[{date:'2026-12-25',action:'expense',at:'2026-12-26T06:00:00Z',closingId:'CLS-MAIN-000003'},
    {date:'2026-12-25',action:'sale',at:'2026-12-26T07:00:00Z',closingId:'CLS-MAIN-000003'}];
  const pend=L.pendingReclose(CLOSINGS,ov);
  assert.strictEqual(pend.length,1); assert.strictEqual(pend[0].overrides,2);
  assert.deepStrictEqual(pend[0].actions.sort(),['expense','sale']);
  const reclosed=CLOSINGS.concat([{id:'CLS-MAIN-000004',date:'2026-12-25',
    closedAt:'2026-12-26T09:00:00Z'}]);
  assert.strictEqual(L.pendingReclose(reclosed,ov).length,0);
  assert.strictEqual(L.pendingReclose(CLOSINGS,[]).length,0);
});
test('period lock: override CSV quoting, inputs not mutated', () => {
  const before=JSON.stringify(CLOSINGS);
  const csv=L.lockOverridesCsv([{id:'LKO-1',date:'2026-12-25',closingId:'CLS-1',
    action:'expense',reason:'bill, "late"',by:'Owner',at:'2026-12-26T06:00:00Z'}]);
  assert.ok(csv.startsWith('"Override ID","Entry date"'));
  assert.ok(csv.includes('"bill, ""late"""'));
  assert.strictEqual(JSON.stringify(CLOSINGS),before);
});


/* ---- membership / plan scaffold ---- */
test('plan: defaults enterprise trial, enforcement off, junk normalised', () => {
  assert.deepStrictEqual(L.normalizePlan(null),
    {tier:'enterprise',status:'trial',billingCycle:'monthly',startedAt:'',renewsAt:'',enforcement:false});
  assert.strictEqual(L.normalizePlan({tier:'gold',status:'x',renewsAt:'junk'}).tier,'enterprise');
  assert.strictEqual(L.planDef('pro').monthly,1200);
  assert.strictEqual(L.planDef('basic').limits.branches,1);
});
test('plan: feature check included vs required, soft when enforcement off', () => {
  assert.strictEqual(L.planCheck({tier:'basic'},'pos_billing').included,true);
  const soft=L.planCheck({tier:'basic',enforcement:false},'gift_cards');
  assert.strictEqual(soft.included,false); assert.strictEqual(soft.allowed,true);
  assert.strictEqual(soft.requiredTier,'pro');
  const hard=L.planCheck({tier:'basic',enforcement:true},'multi_branch');
  assert.strictEqual(hard.allowed,false); assert.strictEqual(hard.requiredTier,'enterprise');
  assert.strictEqual(L.planCheck({tier:'enterprise',enforcement:true},'period_lock').allowed,true);
  assert.strictEqual(L.planCheck({tier:'pro'},'nope').unknownFeature,true);
});
test('plan: usage counts named customers, active staff, branches, month invoices', () => {
  const data={settings:{branchId:'MAIN'},
    products:[{},{},{}],customers:[{walkIn:false},{walkIn:true},{}],
    users:[{active:true},{active:false},{}],
    sales:[{date:'2026-12-02',branchId:'MAIN'},{date:'2026-12-03',branchId:'MIRPUR',quotation:true},
      {date:'2026-11-30',branchId:'MAIN'}],
    transfers:[{fromBranch:'MAIN',toBranch:'UTTARA'}]};
  const u=L.planUsage(data,'2026-12-26');
  assert.deepStrictEqual([u.products,u.customers,u.staff,u.branches,u.invoicesPerMonth],[3,2,2,3,1]);
});
test('plan: limit status warn/over/unlimited + recommendation by usage', () => {
  const many={plan:{tier:'basic'},settings:{branchId:'MAIN'},
    products:Array.from({length:501},()=>({})),customers:[],users:[],sales:[],transfers:[]};
  const rows=L.planLimitStatus(many,'2026-12-26');
  assert.strictEqual(rows.find(r=>r.resource==='products').status,'over');
  assert.strictEqual(L.recommendedPlan(many,'2026-12-26'),'pro');
  const huge={settings:{branchId:'MAIN'},products:Array.from({length:6000},()=>({})),
    customers:[],users:[],sales:[],transfers:[]};
  assert.strictEqual(L.recommendedPlan(huge,'2026-12-26'),'enterprise');
  const ent=L.planLimitStatus({plan:{tier:'enterprise'},products:[{}]},'2026-12-26');
  assert.ok(ent.every(r=>r.status==='unlimited'));
});
test('plan: summary expiry, yearly price = 10 months, CSV, validation', () => {
  const data={plan:{tier:'pro',status:'active',billingCycle:'yearly',renewsAt:'2026-12-20'},
    settings:{branchId:'MAIN'},products:[{}],customers:[],users:[],sales:[],transfers:[]};
  const before=JSON.stringify(data);
  const ps=L.planSummary(data,'2026-12-26');
  assert.strictEqual(ps.price,12000); assert.strictEqual(ps.expiryStatus,'expired');
  assert.strictEqual(ps.daysLeft,-6);
  assert.strictEqual(L.planSummary({plan:{tier:'basic',renewsAt:'2027-01-01'}},'2026-12-26').expiryStatus,'expiring');
  const csv=L.planCsv(ps);
  assert.ok(csv.includes('"pro","active","yearly","12000"'));
  assert.ok(csv.includes('Gift cards'));
  assert.strictEqual(L.validatePlanChange({tier:'pro',status:'active',billingCycle:'monthly',renewsAt:'2027-01-26'}).ok,true);
  assert.strictEqual(L.validatePlanChange({tier:'gold',status:'active',billingCycle:'monthly'}).ok,false);
  assert.strictEqual(JSON.stringify(data),before);
});



test('branch: branchOfRecord from branchId, coded number, fallback, UNKNOWN', () => {
  assert.strictEqual(L.branchOfRecord({branchId:'mirpur'},'MAIN'),'MIRPUR');
  assert.strictEqual(L.branchOfRecord({invoice:'INV-UTTARA-000123'},'MAIN'),'UTTARA');
  assert.strictEqual(L.branchOfRecord({id:'EXP-MIRPUR-10-0007'},'MAIN'),'MIRPUR-10');
  assert.strictEqual(L.branchOfRecord({invoice:'INV-123'},'MAIN'),'MAIN');
  assert.strictEqual(L.branchOfRecord({},''),'UNKNOWN');
});
test('branch: comparison aggregates per branch, quotations excluded, share/net', () => {
  const data={settings:{branchId:'MAIN',branchName:'Main Branch'},
    sales:[
      {branchId:'MAIN',date:'2026-12-20',total:1000,discount:50,vat:48,profit:200,
        coupon:{amount:20},payments:[{method:'cash',amount:600},{method:'baki',amount:400}]},
      {branchId:'MIRPUR',date:'2026-12-21',total:3000,discount:0,vat:143,profit:900,
        payments:[{method:'bkash',amount:3000}]},
      {branchId:'MIRPUR',date:'2026-12-21',total:9999,quotation:true,payments:[]}],
    returns:[{branchId:'MAIN',date:'2026-12-22',refundTotal:100}],
    expenses:[{id:'EXP-MIRPUR-0001',date:'2026-12-21',amount:300},
      {id:'EXP-MAIN-0002',date:'2026-12-21',amount:999,voided:true}],
    purchases:[{branchId:'MIRPUR',date:'2026-12-21',qty:10,cost:50,paid:200,creditUsed:50}],
    dayClosings:[{branchId:'MAIN',date:'2026-12-20',variance:-40}],
    transfers:[{fromBranch:'MAIN',toBranch:'MIRPUR',at:'2026-12-21T10:00:00',
      items:[{qty:2,cost:100}]}]};
  const before=JSON.stringify(data);
  const rep=L.branchComparison(data,{from:'2026-12-01',to:'2026-12-31'});
  const main=rep.rows.find(r=>r.branchId==='MAIN');
  const mir=rep.rows.find(r=>r.branchId==='MIRPUR');
  assert.strictEqual(rep.rows[0].branchId,'MIRPUR'); // sorted by net desc
  assert.deepStrictEqual([main.invoices,main.gross,main.netAfterReturns,main.sharePct],[1,1000,900,23.08]);
  assert.deepStrictEqual([mir.invoices,mir.netAfterReturns,mir.sharePct,mir.avgBasket],[1,3000,76.92,3000]);
  assert.strictEqual(main.payments.baki,400); assert.strictEqual(main.bakiSharePct,40);
  assert.strictEqual(mir.digitalCollected,3000); assert.strictEqual(mir.expenses,300);
  assert.strictEqual(main.expenses,0); // voided excluded
  assert.deepStrictEqual([mir.purchaseValue,mir.purchaseDueAdded],[500,250]);
  assert.deepStrictEqual([main.transfersOut,mir.transfersIn],[200,200]);
  assert.deepStrictEqual([main.closings,main.closingVariance],[1,-40]);
  assert.strictEqual(rep.totals.netAfterReturns,3900);
  assert.strictEqual(JSON.stringify(data),before); // pure
});
test('branch: previous-period net change + legacy records fall back honestly', () => {
  const data={settings:{branchId:'MAIN'},
    sales:[{date:'2026-12-10',total:500,payments:[{method:'cash',amount:500}]}, // no branchId -> MAIN
      {branchId:'MAIN',date:'2026-11-15',total:250,payments:[]}],
    returns:[{date:'2026-11-16',invoice:'INV-MAIN-000001',refundTotal:50}]};
  const rep=L.branchComparison(data,{from:'2026-12-01',to:'2026-12-30'});
  assert.strictEqual(rep.prevFrom,'2026-11-01'); assert.strictEqual(rep.prevTo,'2026-11-30');
  const main=rep.rows[0];
  assert.deepStrictEqual([main.netAfterReturns,main.prevNet,main.netChangePct],[500,200,150]);
  const empty=L.branchComparison({settings:{branchId:'MAIN'},sales:[]},{from:'2026-12-01',to:'2026-12-31'});
  assert.deepStrictEqual([empty.rows.length,empty.totals.invoices,empty.totals.netChangePct],[1,0,null]);
});
test('branch: CSV header, rows, quoting', () => {
  const rep=L.branchComparison({settings:{branchId:'MAIN',branchName:'Main "HQ"'},
    sales:[{branchId:'MAIN',date:'2026-12-20',total:100,payments:[{method:'cash',amount:100}]}]},
    {from:'2026-12-01',to:'2026-12-31'});
  const csv=L.branchComparisonCsv(rep);
  assert.ok(csv.startsWith('"Branch ID","Branch name"'));
  assert.ok(csv.includes('"MAIN","Main ""HQ""","yes"'));
  assert.ok(csv.includes('"100"'));
});



test('pnl: VAT-exclusive revenue, COGS, restock vs damaged return, expenses', () => {
  const data={
    sales:[
      {invoice:'INV-MAIN-000001',date:'2026-12-05',subtotal:1150,discount:0,discountPct:0,
        total:1150,vat:150,items:[{productId:'P1',price:115,qty:10,cost:70,vatRate:15}]},
      {invoice:'INV-MAIN-000002',date:'2026-12-06',subtotal:500,discount:50,discountPct:10,
        coupon:{code:'X',amount:25},total:425,vat:0,
        items:[{productId:'P2',price:100,qty:5,cost:60,vatRate:0}]},
      {invoice:'QTN-MAIN-000001',date:'2026-12-06',quotation:true,total:9999,items:[]},
      {invoice:'INV-MAIN-000000',date:'2026-11-10',subtotal:1000,discount:0,total:1000,vat:0,
        items:[{productId:'P3',price:1000,qty:1,cost:600,vatRate:0}]}],
    returns:[
      {invoice:'INV-MAIN-000001',date:'2026-12-07',refundTotal:230,vatTotal:30,
        items:[{productId:'P1',qty:2,restock:true,refund:230,vat:30}]},
      {invoice:'INV-MAIN-000002',date:'2026-12-08',refundTotal:100,vatTotal:0,
        items:[{productId:'P2',qty:1,restock:false,refund:100,vat:0}]}],
    expenses:[{date:'2026-12-01',head:'rent',amount:200},
      {date:'2026-12-02',head:'salary',amount:100},
      {date:'2026-12-02',head:'rent',amount:999,voided:true}],
    stockAdjustments:[{date:'2026-12-09',loss:40,gain:10}],
    purchases:[{date:'2026-12-03',qty:10,cost:50,paid:500}],
    purchaseReturns:[{date:'2026-12-04',value:80}]};
  const before=JSON.stringify(data);
  const pl=L.buildProfitLoss(data,{from:'2026-12-01',to:'2026-12-31'});
  assert.deepStrictEqual([pl.invoices,pl.grossSubtotal,pl.discount,pl.couponDiscount,pl.salesTotal],
    [2,1650,50,25,1575]);
  assert.deepStrictEqual([pl.refunds,pl.netSalesInclVat,pl.netVat,pl.netRevenueExVat],
    [330,1245,120,1125]);
  assert.deepStrictEqual([pl.cogsGross,pl.restockCogs,pl.netCogs,pl.nonRestockRefund],
    [1000,140,860,100]); // damaged return keeps its cost, restocked reverses
  assert.deepStrictEqual([pl.grossProfit,pl.grossMarginPct,pl.expenses,pl.netProfit,pl.netMarginPct],
    [265,23.56,300,-65,-5.78]);
  assert.strictEqual(pl.expensesByHead[0].head,'rent');
  assert.strictEqual(pl.purchaseValue,500); // memo only, not in profit
  assert.strictEqual(pl.avgDailyNetSales,40.16);
  assert.strictEqual(pl.breakEvenRevenueExVat,1400.68);
  assert.strictEqual(pl.breakEvenDailyExVat,45.18);
  assert.deepStrictEqual(pl.vatRates.map(v=>[v.rate,v.baseExVat,v.vat]),
    [[15,1000,150],[0,425,0]]);
  assert.strictEqual(pl.vatSummary.netVatPayable,120);
  assert.strictEqual(pl.vatSummary.inputVatTracked,false);
  assert.deepStrictEqual([pl.prev.from,pl.prev.to,pl.prev.netSalesChangePct,
    pl.prev.grossProfitChangePct,pl.prev.netProfitChangePct],
    ['2026-10-31','2026-11-30',24.5,-33.75,-116.25]);
  assert.strictEqual(JSON.stringify(data),before); // pure
  const swapped=L.buildProfitLoss(data,{from:'2026-12-31',to:'2026-12-01'});
  assert.strictEqual(swapped.netProfit,-65);
});
test('pnl: empty period is honest zeros, CSV carries statement + VAT note', () => {
  const pl=L.buildProfitLoss({sales:[],returns:[],expenses:[]},
    {from:'2026-12-01',to:'2026-12-31'});
  assert.deepStrictEqual([pl.invoices,pl.netProfit,pl.grossMarginPct,pl.breakEvenRevenueExVat],
    [0,0,null,null]);
  const csv=L.profitLossCsv(L.buildProfitLoss({sales:[
    {invoice:'INV-1',date:'2026-12-05',subtotal:115,discount:0,total:115,vat:15,
     items:[{productId:'P1',price:115,qty:1,cost:70,vatRate:15}]}]},
    {from:'2026-12-01',to:'2026-12-31'}));
  assert.ok(csv.includes('"Net profit","30"')); // 100 ex-VAT - 70 COGS
  assert.ok(csv.includes('not a Mushak return'));
  assert.ok(csv.includes('"Rate 15% — base excl. VAT","100"'));
});


test('input VAT: extracted from VAT-inclusive purchase cost, legacy untracked', () => {
  assert.deepStrictEqual(L.inputVatCalc(1150,15),
    {rate:15,totalInclVat:1150,vatAmount:150,baseExVat:1000});
  assert.deepStrictEqual(L.inputVatCalc(500,0).vatAmount,0);
  assert.strictEqual(L.inputVatCalc(500,999).rate,100); // clamped
  assert.strictEqual(L.purchaseInputVat({qty:10,cost:115,vatRate:15}).vatAmount,150);
  assert.strictEqual(L.purchaseInputVat({qty:10,cost:115,vatRate:15,vatAmount:140}).vatAmount,140);
  assert.strictEqual(L.purchaseInputVat({qty:10,cost:115}).tracked,false);
});
test('pnl VAT: input credit, purchase-return reversal, carry-forward, coverage', () => {
  const data={sales:[{invoice:'INV-1',date:'2026-12-05',subtotal:1150,discount:0,
      total:1150,vat:150,items:[{productId:'P1',price:115,qty:10,cost:70,vatRate:15}]}],
    returns:[],expenses:[],
    purchases:[{date:'2026-12-03',qty:10,cost:115,vatRate:15,vatAmount:150,supplierInvoice:'S-9'},
      {date:'2026-12-04',qty:5,cost:100}], // legacy: no VAT info
    purchaseReturns:[{date:'2026-12-06',value:230,vatRate:15,vatAmount:30}]};
  const pl=L.buildProfitLoss(data,{from:'2026-12-01',to:'2026-12-31'});
  assert.deepStrictEqual([pl.inputVat,pl.purchaseReturnVat,pl.vatPayable,pl.vatPayableDue],
    [150,30,30,30]); // 150 output -150 input +30 reversed
  assert.deepStrictEqual([pl.inputVatTracked,pl.inputVatCoveragePct,pl.purchasesWithVat],
    [true,50,1]);
  assert.strictEqual(pl.vatSummary.netVatPayable,30);
  const csv=L.profitLossCsv(pl);
  assert.ok(csv.includes('Input VAT on purchases (credit)'));
  assert.ok(csv.includes('1 of 2 purchases tracked'));
  // input exceeds output -> carry-forward, due 0
  const pl2=L.buildProfitLoss({sales:[],returns:[],expenses:[],
    purchases:[{date:'2026-12-03',qty:10,cost:115,vatRate:15}]},
    {from:'2026-12-01',to:'2026-12-31'});
  assert.deepStrictEqual([pl2.vatPayable,pl2.vatPayableDue,pl2.vatCarryForward],[-150,0,150]);
});
test('purchase return: input VAT reversal stamped from product rate', () => {
  const sup={id:'S1',name:'Sup',due:1000,creditBalance:0,ledger:[]};
  const prod={id:'P1',nameBn:'চাল',nameEn:'Rice',stock:20,cost:115,vatRate:15,unit:'pcs'};
  const r=L.makePurchaseReturn({qty:2,reason:'damaged',settlement:'due_adjust'},
    sup,prod,'MAIN',1,'2026-12-10');
  assert.strictEqual(r.ok,true);
  assert.deepStrictEqual([r.record.value,r.record.vatRate,r.record.vatAmount],[230,15,30]);
  assert.strictEqual(L.summarizePurchaseReturns([r.record]).vatAmount,30);
  assert.ok(L.purchaseReturnCsv([r.record]).includes('Input VAT reversed'));
  const bad=L.makePurchaseReturn({qty:1,reason:'damaged',vatRate:150},
    sup,prod,'MAIN',2,'2026-12-10');
  assert.strictEqual(bad.ok,false);
});


test('mushak registers: 6.1/6.2 rows, debit/credit notes negative, payable agrees with P&L', () => {
  const data={sales:[{invoice:'INV-1',date:'2026-12-05',customerName:'Rahim',
      subtotal:1150,discount:0,total:1150,vat:150,
      items:[{productId:'P1',price:115,qty:10,cost:70,vatRate:15}]},
    {invoice:'QTN-1',date:'2026-12-05',quotation:true,total:999,vat:99,items:[]}],
    returns:[{id:'RET-1',invoice:'INV-1',date:'2026-12-07',refundTotal:230,
      vatTotal:30,items:[{productId:'P1',qty:2,refund:230,vat:30,restock:true}]}],
    expenses:[],
    purchases:[{date:'2026-12-03',supplierName:'Sup A',productName:'Rice',
        qty:10,cost:115,vatRate:15,vatAmount:150,supplierInvoice:'S-9'},
      {date:'2026-12-04',supplierName:'Sup B',productName:'Oil',qty:5,cost:100}],
    purchaseReturns:[{id:'PRT-1',date:'2026-12-06',supplierName:'Sup A',
      productName:'Rice',qty:2,value:230,vatRate:15,vatAmount:30}]};
  const reg=L.vatRegisters(data,{from:'2026-12-01',to:'2026-12-31'});
  // purchase register: 1150 tracked + 500 untracked - 230 debit note
  assert.deepStrictEqual([reg.purchaseTotals.count,reg.purchaseTotals.vat,
    reg.purchaseTotals.totalInclVat],[3,120,1420]);
  assert.deepStrictEqual([reg.untrackedPurchases,reg.untrackedValue],[1,500]);
  const untracked=reg.purchaseRows.find(r=>!r.tracked);
  assert.strictEqual(untracked.vat,null); // no invented credit
  assert.strictEqual(reg.purchaseRows.find(r=>r.type==='debit_note').vat,-30);
  // sales register: quotation excluded, credit note negative
  assert.deepStrictEqual([reg.salesTotals.count,reg.salesTotals.vat,
    reg.salesTotals.totalInclVat],[2,120,920]);
  assert.strictEqual(reg.netVatPayable,0); // 120 output - 120 input
  const pl=L.buildProfitLoss(data,{from:'2026-12-01',to:'2026-12-31'});
  assert.strictEqual(reg.netVatPayable,pl.vatPayable); // registers == P&L
  const csv=L.vatRegisterCsv(reg);
  assert.ok(csv.includes('Mushak 6.1-style purchase'));
  assert.ok(csv.includes('Mushak 6.2-style sales'));
  assert.ok(csv.includes('VAT not tracked - no credit claimed'));
  assert.ok(csv.includes('not an official NBR register'));
});
test('mushak registers: date filter, carry-forward, empty period', () => {
  const reg=L.vatRegisters({sales:[],returns:[],purchases:[
    {date:'2026-11-30',qty:10,cost:115,vatRate:15},
    {date:'2026-12-03',qty:10,cost:115,vatRate:15}],purchaseReturns:[]},
    {from:'2026-12-01',to:'2026-12-31'});
  assert.deepStrictEqual([reg.purchaseTotals.count,reg.netVatPayable,
    reg.vatPayableDue,reg.vatCarryForward],[1,-150,0,150]);
  const empty=L.vatRegisters({},{from:'2026-12-01',to:'2026-12-31'});
  assert.deepStrictEqual([empty.purchaseTotals.count,empty.salesTotals.count,
    empty.netVatPayable],[0,0,0]);
  // swapped range tolerated like P&L
  assert.strictEqual(L.vatRegisters({},{from:'2026-12-31',to:'2026-12-01'}).from,
    '2026-12-01');
});

test('cheques: make, duplicate guard, validation', () => {
  const r=L.makeCheque({direction:'in',party:'রহিম',bank:'DBBL',chequeNo:' 123 456 ',
    amount:5000,issueDate:'2026-12-26',chequeDate:'2027-01-15'},[],1,'MAIN');
  assert.strictEqual(r.ok,true);
  assert.strictEqual(r.cheque.id,'CHQ-MAIN-000001');
  assert.strictEqual(r.cheque.chequeNo,'123456'); // spaces stripped
  assert.strictEqual(r.cheque.status,'pending');
  const dup=L.makeCheque({direction:'in',party:'করিম',bank:'dbbl',chequeNo:'123456',
    amount:100,issueDate:'2026-12-26',chequeDate:'2027-01-20'},[r.cheque],2,'MAIN');
  assert.strictEqual(dup.ok,false); // same bank+number+direction
  const otherDir=L.makeCheque({direction:'out',party:'সাপ্লায়ার',bank:'DBBL',
    chequeNo:'123456',amount:100,issueDate:'2026-12-26',chequeDate:'2027-01-20'},
    [r.cheque],2,'MAIN');
  assert.strictEqual(otherDir.ok,true); // issued cheque may share number space
  assert.strictEqual(L.makeCheque({party:'',bank:'B',chequeNo:'1',amount:0,
    issueDate:'2026-12-26',chequeDate:'2026-12-01'},[],1,'MAIN').ok,false);
  assert.strictEqual(L.makeCheque({party:'A',bank:'B',chequeNo:'1',amount:10,
    issueDate:'2026-02-30',chequeDate:'2026-03-01'},[],1,'MAIN').ok,false);
});
test('cheques: due states, transitions, summary, csv', () => {
  const mk=(date,dir,amt)=>L.makeCheque({direction:dir,party:'P',bank:'B',
    chequeNo:date+dir,amount:amt,issueDate:'2026-12-01',chequeDate:date},
    [],1,'MAIN').cheque;
  const today='2026-12-26';
  assert.strictEqual(L.chequeDueState(mk('2026-12-20','in',1),today),'overdue');
  assert.strictEqual(L.chequeDueState(mk('2026-12-26','in',1),today),'due-today');
  assert.strictEqual(L.chequeDueState(mk('2027-01-02','in',1),today),'due-soon');
  assert.strictEqual(L.chequeDueState(mk('2027-02-01','in',1),today),'pending');
  const c=mk('2027-01-10','in',8000);
  assert.strictEqual(L.transitionCheque(c,'bounced',{}).ok,false); // reason required
  const b=L.transitionCheque(c,'bounced',{reason:'insufficient fund',date:today});
  assert.strictEqual(b.cheque.status,'bounced');
  assert.strictEqual(L.transitionCheque(b.cheque,'cleared',{}).ok,false); // settled
  const list=[mk('2026-12-20','in',3000),mk('2027-01-01','out',2000),
    L.transitionCheque(mk('2026-12-10','in',5000),'cleared',{date:today}).cheque,b.cheque];
  const s=L.summarizeCheques(list,today);
  assert.deepStrictEqual([s.pendingIn,s.pendingOut,s.overdue,s.dueSoon,
    s.clearedIn,s.bounced,s.bouncedAmount],[3000,2000,1,1,5000,1,8000]);
  const csv=L.chequeCsv(list,today);
  assert.ok(csv.includes('Cheque No')&&csv.includes('overdue')&&
    csv.includes('insufficient fund'));
});

test('payroll: advance + salary math, duplicate month, recovery FIFO', () => {
  const a1=L.makeAdvance({employee:'Karim',amount:3000,date:'2026-12-05',method:'cash'},1,'MAIN');
  assert.strictEqual(a1.ok,true); assert.strictEqual(a1.advance.id,'ADV-MAIN-000001');
  assert.strictEqual(L.makeAdvance({employee:'Karim',amount:100,date:'2026-12-05',method:'bkash'},2,'MAIN').ok,false); // txn required
  const a2=L.makeAdvance({employee:'Karim',amount:2000,date:'2026-12-15',method:'cash'},2,'MAIN').advance;
  const advs=[a2,a1.advance];
  assert.strictEqual(L.openAdvanceFor(advs,'karim'),5000);
  const pay=L.makePayroll({employee:'Karim',month:'2026-12',basic:15000,
    overtimeHours:10,overtimeRate:100,bonus:1000,absentDays:2,
    advanceDeduct:4000,otherDeduct:200,payDate:'2026-12-31',method:'cash'},
    [],advs,1,'MAIN');
  assert.strictEqual(pay.ok,true);
  assert.deepStrictEqual([pay.payroll.gross,pay.payroll.absenceDeduct,
    pay.payroll.deductions,pay.payroll.net,pay.payroll.expenseAmount],
    [17000,1000,5200,11800,15800]);
  assert.strictEqual(pay.payroll.net+pay.payroll.advanceDeduct,pay.payroll.expenseAmount);
  const rec=L.applyAdvanceRecovery(advs,'Karim',4000);
  assert.strictEqual(rec.unrecovered,0);
  const byId=id=>rec.advances.find(a=>a.id===id);
  assert.strictEqual(byId('ADV-MAIN-000001').recovered,3000); // oldest first
  assert.strictEqual(byId('ADV-MAIN-000002').recovered,1000);
  assert.strictEqual(L.openAdvanceFor(rec.advances,'Karim'),1000);
  const rev=L.reverseAdvanceRecovery(rec.advances,'Karim',4000);
  assert.strictEqual(L.openAdvanceFor(rev.advances,'Karim'),5000);
  // duplicate month + over-deduction guards
  assert.strictEqual(L.makePayroll({employee:'karim',month:'2026-12',basic:15000,
    payDate:'2026-12-31',method:'cash'},[pay.payroll],advs,2,'MAIN').ok,false);
  assert.strictEqual(L.makePayroll({employee:'Karim',month:'2027-01',basic:15000,
    advanceDeduct:6000,payDate:'2027-01-31',method:'cash'},[],advs,2,'MAIN').ok,false);
  assert.strictEqual(L.makePayroll({employee:'Karim',month:'2027-13',basic:15000,
    payDate:'2027-01-31',method:'cash'},[],advs,2,'MAIN').ok,false);
  assert.strictEqual(L.makePayroll({employee:'Karim',month:'2027-01',basic:1000,
    absentDays:31,payDate:'2027-01-31',method:'cash'},[],advs,2,'MAIN').ok,false); // net < 0
});
test('payroll: void, summary, csv, advance-method expense is non-cash', () => {
  const pay=L.makePayroll({employee:'Rahim',month:'2026-12',basic:12000,
    advanceDeduct:1000,payDate:'2026-12-31',method:'bkash',txnId:'TXN9'},
    [],[L.makeAdvance({employee:'Rahim',amount:1000,date:'2026-12-01',method:'cash'},1,'MAIN').advance],
    1,'MAIN').payroll;
  assert.strictEqual(L.voidPayroll(pay,'').ok,false);
  const v=L.voidPayroll(pay,'wrong amount').payroll;
  assert.strictEqual(v.voided,true);
  assert.strictEqual(L.voidPayroll(v,'again').ok,false);
  const s=L.summarizePayroll([pay,v],
    [L.makeAdvance({employee:'Rahim',amount:1000,date:'2026-12-01',method:'cash'},1,'MAIN').advance],
    '2026-12');
  assert.deepStrictEqual([s.count,s.net,s.openAdvance],[1,11000,1000]);
  assert.ok(L.payrollCsv([pay]).includes('Net Pay'));
  assert.ok(L.advanceCsv([{id:'ADV-1',employee:'Rahim',amount:1000,recovered:1000,
    date:'2026-12-01',method:'cash'}]).includes('recovered'));
  const exp=L.makeExpense({head:'salary',payee:'Rahim',amount:1000,
    method:'advance',date:'2026-12-31',note:'advance recovery'},'MAIN',1,'2026-12-31',[]);
  assert.strictEqual(exp.ok,true);
  const book=L.buildDayBook({expenses:[exp.expense]},'2026-12-01','2026-12-31');
  assert.strictEqual(book.totals.expenses,1000);
  assert.strictEqual(book.totals.moneyOut,0); // non-cash: no drawer/bank movement
});


test('accounts: create, mask, duplicate refused', () => {
  const a=L.makeMoneyAccount({name:'Shop bKash',type:'bkash',accountNo:'01711000001',
    openingBalance:5000,openingDate:'2026-12-01'},[],1,'MAIN');
  assert.strictEqual(a.ok,true);
  assert.strictEqual(a.account.id,'ACC-MAIN-000001');
  assert.strictEqual(L.maskAccountNo('01711000001'),'••0001');
  assert.strictEqual(L.makeMoneyAccount({name:'shop bkash',type:'bkash',
    openingBalance:0,openingDate:'2026-12-01'},[a.account],2,'MAIN').ok,false);
  assert.strictEqual(L.makeMoneyAccount({name:'X',type:'cash',
    openingBalance:0,openingDate:'2026-12-01'},[],2,'MAIN').ok,false);
  assert.strictEqual(L.makeMoneyAccount({name:'X',type:'bank',
    openingBalance:-5,openingDate:'2026-12-01'},[],2,'MAIN').ok,false);
});
test('accounts: balance = opening + manual + derived from opening date, single-type only', () => {
  const bk=L.makeMoneyAccount({name:'bKash',type:'bkash',openingBalance:5000,
    openingDate:'2026-12-10'},[],1,'MAIN').account;
  const bank=L.makeMoneyAccount({name:'DBBL',type:'bank',openingBalance:20000,
    openingDate:'2026-12-10'},[],2,'MAIN').account;
  const dep=L.makeAccountTxn({type:'deposit',toAccountId:bank.id,amount:10000,fee:0,
    date:'2026-12-15',ref:'SLIP1'},[bk,bank],[],null,1,'MAIN').txn;
  const data={sales:[
      {invoice:'INV1',date:'2026-12-09',total:999,payments:[{method:'bkash',amount:999,txnId:'OLD'}]},
      {invoice:'INV2',date:'2026-12-12',total:1500,payments:[{method:'bkash',amount:1500,txnId:'T1'}]}],
    expenses:[{id:'EXP1',head:'rent',amount:500,method:'bkash',date:'2026-12-13',voided:false}],
    staffAdvances:[{id:'ADV1',employee:'Karim',amount:200,method:'bkash',date:'2026-12-14',voided:false}]};
  const rows=L.accountBalances([bk,bank],[dep],data);
  const rb=rows.find(r=>r.id===bk.id), rk=rows.find(r=>r.id===bank.id);
  assert.deepStrictEqual([rb.derivedIn,rb.derivedOut,rb.balance],[1500,700,5800]); // old sale excluded
  assert.deepStrictEqual([rk.manualNet,rk.balance],[10000,30000]);
  // second bKash account: derived flow is NOT guessed
  const bk2=L.makeMoneyAccount({name:'bKash 2',type:'bkash',openingBalance:0,
    openingDate:'2026-12-10'},[bk],3,'MAIN').account;
  const rows2=L.accountBalances([bk,bk2],[dep],data);
  assert.strictEqual(rows2[0].autoAllocated,false);
  assert.strictEqual(rows2[0].balance,5000);
  assert.strictEqual(L.summarizeAccounts(rows).totalBalance,35800);
});
test('accounts: txn guards — insufficient, same-account, dup ref, fee, void, reconcile, csv', () => {
  const a=L.makeMoneyAccount({name:'A',type:'bank',openingBalance:1000,openingDate:'2026-12-01'},[],1,'MAIN').account;
  const b=L.makeMoneyAccount({name:'B',type:'bkash',openingBalance:0,openingDate:'2026-12-01'},[],2,'MAIN').account;
  const bals=L.accountBalances([a,b],[],{});
  assert.strictEqual(L.makeAccountTxn({type:'withdraw',fromAccountId:a.id,amount:1500,
    date:'2026-12-05'},[a,b],[],bals,1,'MAIN').ok,false); // insufficient
  assert.strictEqual(L.makeAccountTxn({type:'transfer',fromAccountId:a.id,toAccountId:a.id,
    amount:10,date:'2026-12-05'},[a,b],[],bals,1,'MAIN').ok,false); // same account
  const tr=L.makeAccountTxn({type:'transfer',fromAccountId:a.id,toAccountId:b.id,amount:400,
    fee:10,date:'2026-12-05',ref:'TRX1'},[a,b],[],bals,1,'MAIN');
  assert.strictEqual(tr.ok,true);
  assert.deepStrictEqual(L.accountTxnEffect(tr.txn),{[a.id]:-410,[b.id]:400});
  assert.strictEqual(L.makeAccountTxn({type:'deposit',toAccountId:b.id,amount:100,
    date:'2026-12-06',ref:'trx1'},[a,b],[tr.txn],bals,2,'MAIN').ok,false); // dup ref
  assert.strictEqual(L.makeAccountTxn({type:'deposit',toAccountId:b.id,amount:100,fee:100,
    date:'2026-12-06'},[a,b],[],bals,2,'MAIN').ok,false); // fee >= amount
  assert.strictEqual(L.voidAccountTxn(tr.txn,'').ok,false);
  const v=L.voidAccountTxn(tr.txn,'wrong account').txn;
  assert.deepStrictEqual(L.accountTxnEffect(v),{});
  assert.deepStrictEqual(L.reconcileAccount(590,590),
    {bookBalance:590,statementBalance:590,diff:0,status:'matched'});
  assert.strictEqual(L.reconcileAccount(590,640).status,'statement_higher');
  assert.strictEqual(L.reconcileAccount(590,540).diff,-50);
  assert.ok(L.moneyAccountsCsv(L.accountBalances([a,b],[tr.txn],{})).includes('Book Balance'));
  assert.ok(L.accountTxnsCsv([tr.txn],[a,b]).includes('TRX1'));
});

test('assets: straight-line book value, caps at salvage, guards', () => {
  const a=L.makeFixedAsset({name:'Fridge',category:'fridge',cost:85000,salvage:5000,
    lifeMonths:80,purchaseDate:'2026-01-15',serial:'FR1'},[],1,'MAIN').asset;
  assert.strictEqual(a.id,'AST-MAIN-0001');
  assert.strictEqual(L.assetMonthlyDepreciation(a),1000);
  assert.deepStrictEqual([L.assetBookValue(a,'2026-01').accumulated,
    L.assetBookValue(a,'2026-01').bookValue],[0,85000]); // purchase month
  assert.strictEqual(L.assetBookValue(a,'2026-07').bookValue,79000); // 6 months
  const end=L.assetBookValue(a,'2040-01');
  assert.deepStrictEqual([end.bookValue,end.fullyDepreciated],[5000,true]);
  assert.strictEqual(L.makeFixedAsset({name:'X',category:'fridge',cost:100,salvage:100,
    lifeMonths:12,purchaseDate:'2026-01-01'},[],2,'MAIN').ok,false); // salvage>=cost
  assert.strictEqual(L.makeFixedAsset({name:'Y',category:'fridge',cost:100,salvage:0,
    lifeMonths:12,purchaseDate:'2026-01-01',serial:'fr1'},[a],2,'MAIN').ok,false); // dup serial
  assert.strictEqual(L.makeFixedAsset({name:'Y',category:'nope',cost:100,salvage:0,
    lifeMonths:12,purchaseDate:'2026-01-01'},[],2,'MAIN').ok,false);
});
test('assets: depreciation plan idempotent, non-cash in day-book, P&L carries it', () => {
  const a=L.makeFixedAsset({name:'POS PC',category:'pos',cost:65000,salvage:5000,
    lifeMonths:60,purchaseDate:'2026-01-10'},[],1,'MAIN').asset;
  const plan=L.depreciationPlan([a],'2026-02',[]);
  assert.deepStrictEqual([plan.length,plan[0].amount,plan[0].key],
    [1,1000,'DEP-AST-MAIN-0001-2026-02']);
  assert.strictEqual(L.depreciationPlan([a],'2026-01',[]).length,0); // purchase month
  const exp=L.makeExpense({head:'depreciation',payee:a.name,amount:plan[0].amount,
    method:'depreciation',date:'2026-02-28',recurringId:plan[0].key},'MAIN',1,'2026-02-28',[]);
  assert.strictEqual(exp.ok,true);
  const again=L.depreciationPlan([a],'2026-02',[exp.expense]);
  assert.strictEqual(again[0].alreadyPosted,true); // never twice
  const book=L.buildDayBook({expenses:[exp.expense]},'2026-02-01','2026-02-28');
  assert.strictEqual(book.totals.moneyOut,0); // non-cash: drawer untouched
  const pl=L.buildProfitLoss({sales:[],expenses:[exp.expense]},'2026-02-01','2026-02-28');
  assert.strictEqual(pl.expenses,1000); // P&L carries depreciation
});
test('assets: disposal gain/loss, summary, csv', () => {
  const a=L.makeFixedAsset({name:'Shelf',category:'shelf',cost:12000,salvage:0,
    lifeMonths:12,purchaseDate:'2026-01-05'},[],1,'MAIN').asset;
  const d=L.disposeAsset(a,{date:'2026-07-01',proceeds:7000,note:'sold'});
  assert.strictEqual(d.ok,true);
  assert.deepStrictEqual([d.asset.bookValueAtDisposal,d.asset.gainLoss],[6000,1000]);
  assert.strictEqual(L.disposeAsset(d.asset,{date:'2026-08-01',proceeds:1}).ok,false);
  assert.strictEqual(L.disposeAsset(a,{date:'2025-12-01',proceeds:1}).ok,false);
  const sum=L.summarizeAssets([a,d.asset],'2026-07');
  assert.deepStrictEqual([sum.count,sum.disposed,sum.totalBookValue],[1,1,6000]);
  assert.ok(L.fixedAssetsCsv([d.asset],'2026-07').includes('Book Value'));
});

test('heatmap: UTC timestamp converts to shop-local weekday/hour', () => {
  // 2026-12-26 is a Saturday; 04:30 UTC = 10:30 in Dhaka (+360).
  const rep=L.salesHeatmap({sales:[
    {date:'2026-12-26',at:'2026-12-26T04:30:00.000Z',total:1000},
    {date:'2026-12-26',at:'2026-12-26T13:15:00.000Z',total:500}, // 19:15 Dhaka
  ],returns:[]},{from:'2026-12-26',to:'2026-12-26'});
  assert.strictEqual(rep.cells[6][10].net,1000);
  assert.strictEqual(rep.cells[6][19].net,500);
  assert.strictEqual(rep.peakCell.hour,10);
  assert.strictEqual(rep.peakCell.weekdayBn,'শনিবার');
  assert.strictEqual(L.heatHourLabel(19),'19:00–20:00');
});
test('heatmap: returns subtract, quotation excluded, unknown time honest', () => {
  const rep=L.salesHeatmap({sales:[
    {date:'2026-12-25',at:'2026-12-25T12:00:00.000Z',total:2000}, // Fri 18:00 Dhaka
    {date:'2026-12-25',total:700},                                  // no timestamp
    {date:'2026-12-25',at:'2026-12-25T12:30:00.000Z',total:9999,quotation:true},
  ],returns:[
    {date:'2026-12-25',at:'2026-12-25T12:45:00.000Z',refundTotal:300},
  ]},{from:'2026-12-01',to:'2026-12-28'});
  assert.strictEqual(rep.cells[5][18].net,1700);
  assert.deepStrictEqual([rep.unknown.invoices,rep.unknown.net],[1,700]);
  assert.deepStrictEqual([rep.totals.invoices,rep.totals.net],[2,2400]);
  assert.ok(L.salesHeatmapCsv(rep).includes('Unknown time'));
});
test('heatmap: weekday occurrences fairness, peak hour, top-3 share', () => {
  const sales=[];
  // 28 days 2026-11-29..12-26: every weekday occurs exactly 4 times.
  for(let i=0;i<4;i++)sales.push({date:'x',at:new Date(Date.UTC(2026,11,5+i*7,4,0)).toISOString(),total:1000}); // Sat 10:00 Dhaka
  sales.push({date:'x',at:'2026-12-25T04:00:00.000Z',total:4000}); // Fri 10:00 Dhaka
  const rep=L.salesHeatmap({sales,returns:[]},{from:'2026-11-29',to:'2026-12-26'});
  assert.strictEqual(rep.spanDays,28);
  const sat=rep.weekdayRows.find(w=>w.dow===6),fri=rep.weekdayRows.find(w=>w.dow===5);
  assert.deepStrictEqual([sat.occurrences,sat.net,sat.avgPerDay],[4,4000,1000]);
  assert.deepStrictEqual([fri.net,fri.avgPerDay],[4000,1000]);
  assert.strictEqual(rep.peakHour.hour,10);
  assert.strictEqual(rep.top3SharePct,100); // only two active slots
  assert.strictEqual(rep.minHour,10);assert.strictEqual(rep.maxHour,10);
});
test('heatmap: empty + out-of-range safe, input not mutated', () => {
  const data={sales:[{date:'2020-01-01',at:'2020-01-01T04:00:00.000Z',total:500}],returns:[]};
  const before=JSON.stringify(data);
  const rep=L.salesHeatmap(data,{from:'2026-12-01',to:'2026-12-28'});
  assert.deepStrictEqual([rep.totals.invoices,rep.peakCell,rep.peakHour],[0,null,null]);
  assert.strictEqual(JSON.stringify(data),before);
  assert.ok(L.salesHeatmapCsv(rep).startsWith('"Weekday"'));
});

test('balance sheet: assets = liabilities + equity, no double count', () => {
  const data={
    products:[{stock:10,cost:100,price:150},{stock:-2,cost:50,price:80}],
    customers:[{balance:2000,points:100},{balance:-300,points:0}],
    suppliers:[{due:5000,creditBalance:400}],
    giftCards:[{amount:1000,balance:600,issuedDate:'2026-01-01',
      expiryDate:'2027-01-01',method:'cash'}],
    staffAdvances:[{amount:3000,recovered:1000},{amount:500,recovered:0,voided:true}],
    fixedAssets:[],moneyAccounts:[],accountTxns:[],cheques:[
      {direction:'in',amount:2000,status:'pending',chequeDate:'2027-01-01'},
      {direction:'out',amount:5000,status:'pending',chequeDate:'2027-01-01'}],
    purchaseOrders:[],sales:[],returns:[],purchases:[],purchaseReturns:[],
    settings:{loyaltyPointValue:1}};
  const bs=L.buildBalanceSheet(data,{asOf:'2026-12-26',drawerCash:1500});
  // assets: inv 1000 + baki 2000 + bank 0 + drawer 1500 + supCredit 400 + advance 2000
  assert.strictEqual(bs.totalAssets,6900);
  // liab: supplier 5000 + gift 600 + loyalty 100 + custAdvance 300
  assert.strictEqual(bs.totalLiabilities,6000);
  assert.strictEqual(bs.equity,900);
  assert.strictEqual(bs.balanced,true);
  assert.strictEqual(bs.currentRatio,1.15);
  assert.strictEqual(bs.workingCapital,900);
  // pending cheques are memo only — baki/supplier due already counted
  assert.deepStrictEqual([bs.memo.pendingChequesIn,bs.memo.pendingChequesOut],[2000,5000]);
  assert.strictEqual(bs.memo.inventoryAtRetail,1500);
  assert.ok(bs.warnings.some(w=>w.includes('ঋণাত্মক')));
  assert.ok(L.balanceSheetCsv(bs).includes('balanced'));
});
test('balance sheet: negative bank balance becomes overdraft liability', () => {
  const data={products:[],customers:[],suppliers:[],giftCards:[],
    staffAdvances:[],fixedAssets:[],cheques:[],purchaseOrders:[],
    sales:[],returns:[],purchases:[],purchaseReturns:[],settings:{},
    moneyAccounts:[{id:'ACC-1',name:'Bank',type:'bank',accountNo:'1234',
      openingBalance:1000,openingDate:'2026-01-01',active:true}],
    accountTxns:[{id:'ATX-1',type:'withdraw',amount:1400,fee:0,
      fromAccountId:'ACC-1',toAccountId:'',date:'2026-02-01',voided:false}]};
  const bs=L.buildBalanceSheet(data,{asOf:'2026-12-26',drawerCash:0});
  assert.strictEqual(bs.assetLines.find(l=>l.key==='bank').amount,0);
  assert.strictEqual(bs.liabilityLines.find(l=>l.key==='overdraft').amount,400);
  assert.strictEqual(bs.equity,-400);
  assert.strictEqual(bs.balanced,true);
  assert.ok(bs.warnings.some(w=>w.includes('ঋণাত্মক')));
});
test('balance sheet: empty shop safe, input not mutated', () => {
  const data={products:[],customers:[],suppliers:[],settings:{}};
  const before=JSON.stringify(data);
  const bs=L.buildBalanceSheet(data,{});
  assert.deepStrictEqual([bs.totalAssets,bs.totalLiabilities,bs.equity,bs.currentRatio],
    [0,0,0,null]);
  assert.strictEqual(JSON.stringify(data),before);
  assert.ok(L.balanceSheetCsv(bs).startsWith('"Section"'));
});


test('cash flow: direct method, non-cash and internal principal excluded', () => {
  const data={
    sales:[{date:'2026-12-10',invoice:'S1',total:1000,vat:0,discount:0,profit:300,
      payments:[{method:'cash',amount:600},{method:'baki',amount:400}]}],
    customers:[{name:'A',ledger:[{type:'payment',date:'2026-12-11',amount:250,method:'bkash'}]}],
    returns:[{date:'2026-12-11',invoice:'S1',refundTotal:100,method:'cash'}],
    purchases:[{date:'2026-12-10',qty:10,cost:50,paid:200,paidMethod:'cash',supplierName:'Sup'}],
    supplierPayments:[{date:'2026-12-12',amount:150,method:'bank',supplierName:'Sup'}],
    expenses:[{date:'2026-12-12',amount:300,method:'cash',head:'rent'},
      {date:'2026-12-12',amount:500,method:'depreciation',head:'other'}],
    giftCards:[{code:'G1',amount:1000,balance:1000,method:'cash',issuedDate:'2026-12-09'}],
    staffAdvances:[{date:'2026-12-12',amount:700,method:'bkash'},
      {date:'2026-12-12',amount:200,method:'cash',voided:true}],
    cashMovements:[{date:'2026-12-13',type:'out',amount:5000,reason:'bank deposit'}],
    moneyAccounts:[{id:'ACC-1',type:'bank',active:true}],
    accountTxns:[
      {date:'2026-12-13',type:'deposit',amount:5000,fee:50,toAccountId:'ACC-1'},
      {date:'2026-12-13',type:'interest',amount:120,fee:0,toAccountId:'ACC-1'},
      {date:'2026-12-13',type:'transfer',amount:9000,fee:20,fromAccountId:'ACC-1',toAccountId:'ACC-2'}],
    fixedAssets:[{purchaseDate:'2026-12-05',cost:80000,status:'active'}],
    purchaseReturns:[]};
  const cf=L.buildCashFlow(data,{from:'2026-12-01',to:'2026-12-31'});
  // operating: 600+250+1000 -100-200-150-300-700 = 400 (baki 400, due 300,
  // depreciation 500 are non-cash and absent)
  assert.strictEqual(cf.operatingNet,400);
  // other: interest 120 - fees 70; deposit principal 5000 internal, excluded
  assert.strictEqual(cf.otherNet,50);
  assert.strictEqual(cf.netChange,450);
  assert.deepStrictEqual([cf.totalIn,cf.totalOut],[1970,1520]);
  assert.strictEqual(cf.memo.internalPrincipal,5000);
  assert.strictEqual(cf.memo.bakiGiven,400);
  assert.strictEqual(cf.memo.supplierDueAdded,300);
  assert.strictEqual(cf.memo.assetPurchases,80000);
  assert.strictEqual(cf.memo.voidedAdvances,200);
  assert.strictEqual(cf.methodRows.find(m=>m.method==='cash').net,1000);
  assert.strictEqual(cf.daily[cf.daily.length-1].cumulative,450);
  assert.ok(cf.warnings.some(w=>w.includes('memo')));
  assert.ok(L.cashFlowCsv(cf).includes('Net operating cash flow'));
});
test('cash flow: negative operating warns, empty safe, input not mutated', () => {
  const data={sales:[],expenses:[{date:'2026-12-02',amount:900,method:'cash',head:'rent'}]};
  const before=JSON.stringify(data);
  const cf=L.buildCashFlow(data,{from:'2026-12-31',to:'2026-12-01'}); // swapped range
  assert.deepStrictEqual([cf.from,cf.to,cf.operatingNet,cf.netChange],
    ['2026-12-01','2026-12-31',-900,-900]);
  assert.ok(cf.warnings.some(w=>w.includes('ঋণাত্মক')));
  assert.strictEqual(JSON.stringify(data),before);
  const empty=L.buildCashFlow({},{});
  assert.deepStrictEqual([empty.netChange,empty.daily.length,empty.bestDay],[0,0,null]);
  assert.ok(L.cashFlowCsv(empty).includes('Cash Flow'));
});


test('financial ratios: margins, liquidity, cycle days agree with statements', () => {
  const data={
    products:[{id:'P1',stock:10,cost:100,price:150}],
    customers:[{name:'A',balance:500,points:0}],
    suppliers:[{name:'Sup',due:400,creditBalance:0}],
    sales:[{date:'2026-12-05',invoice:'S1',total:2000,subtotal:2000,vat:0,
      discount:0,items:[{productId:'P1',qty:10,cost:100,price:200,vatRate:0}],
      payments:[{method:'cash',amount:2000}]}],
    purchases:[{date:'2026-12-03',qty:10,cost:100,paid:0,supplierName:'Sup'}],
    expenses:[{date:'2026-12-06',amount:200,method:'cash',head:'rent'}],
    returns:[],giftCards:[],staffAdvances:[],cashMovements:[],
    moneyAccounts:[],accountTxns:[],fixedAssets:[],purchaseReturns:[]};
  const before=JSON.stringify(data);
  const fr=L.buildFinancialRatios(data,{from:'2026-12-01',to:'2026-12-10',
    asOf:'2026-12-10',drawerCash:300});
  const byKey={};fr.ratios.forEach(r=>{byKey[r.key]=r;});
  // P&L: revenue 2000, COGS 1000, gross 1000 (50%), net 800 (40%)
  assert.strictEqual(byKey.grossMargin.value,50);
  assert.strictEqual(byKey.netMargin.value,40);
  assert.strictEqual(byKey.expenseRatio.value,10);
  // BS: assets 1000 inv + 500 baki + 300 drawer = 1800, liab 400
  assert.strictEqual(byKey.currentRatio.value,4.5);
  assert.strictEqual(byKey.quickRatio.value,2);
  assert.strictEqual(byKey.cashRatio.value,0.75);
  assert.strictEqual(byKey.debtRatio.value,22.22);
  // cycle: inv 1000/(1000/10)=10d, baki 500/200=2.5d, pay 400/100=4d
  assert.deepStrictEqual([byKey.inventoryDays.value,
    byKey.receivableDays.value,byKey.payableDays.value,byKey.ccc.value],
    [10,2.5,4,8.5]);
  // cash: operating 2000-200=1800, margin 90%, conversion 2.25x
  assert.strictEqual(byKey.operatingCashMargin.value,90);
  assert.strictEqual(byKey.cashConversion.value,2.25);
  assert.strictEqual(fr.counts.risk,0);
  assert.ok(fr.scorePct>=75);
  assert.ok(L.financialRatiosCsv(fr).includes('Cash conversion cycle'));
  assert.strictEqual(JSON.stringify(data),before);
});
test('financial ratios: no period = days null, empty safe, loss warns', () => {
  const empty=L.buildFinancialRatios({},{});
  assert.strictEqual(empty.scorePct,null);
  assert.ok(empty.ratios.every(r=>r.value===null||r.status==='na'));
  assert.ok(empty.warnings.some(w=>w.includes('তারিখ')));
  assert.ok(L.financialRatiosCsv(empty).includes('Financial Health'));
  const loss=L.buildFinancialRatios({
    sales:[{date:'2026-12-05',invoice:'S1',total:1000,subtotal:1000,vat:0,
      discount:0,items:[{qty:10,cost:50,price:100,vatRate:0}],
      payments:[{method:'baki',amount:1000}]}],
    customers:[{name:'A',balance:5000}],suppliers:[{name:'S',due:9000}],
    expenses:[{date:'2026-12-06',amount:200,method:'cash',head:'rent'}]},
    {from:'2026-12-01',to:'2026-12-31',asOf:'2026-12-31',drawerCash:0});
  const byKey={};loss.ratios.forEach(r=>{byKey[r.key]=r;});
  assert.strictEqual(byKey.receivableDays.status,'risk');
  assert.ok(loss.warnings.some(w=>w.includes('পরিচালন নগদ ঋণাত্মক')));
});



test('product profitability: rows agree with P&L, loss/thin flagged', () => {
  const data={
    products:[
      {id:'P1',nameBn:'চাল',nameEn:'Rice',category:'Grocery',unit:'kg',cost:80,price:100},
      {id:'P2',nameBn:'তেল',nameEn:'Oil',category:'Grocery',unit:'litre',cost:180,price:170},
      {id:'P3',nameBn:'সাবান',nameEn:'Soap',category:'Care',unit:'pcs',cost:45,price:50}],
    sales:[{date:'2026-12-05',invoice:'S1',total:3150,subtotal:3150,vat:0,
      discount:0,discountPct:0,items:[
        {productId:'P1',nameBn:'চাল',qty:20,cost:80,price:100,vatRate:0},
        {productId:'P2',nameBn:'তেল',qty:5,cost:180,price:170,vatRate:0},
        {productId:'P3',nameBn:'সাবান',qty:6,cost:45,price:50,vatRate:0}],
      payments:[{method:'cash',amount:3150}]}],
    returns:[{date:'2026-12-06',invoice:'S1',refundTotal:100,vatTotal:0,
      items:[{productId:'P1',nameBn:'চাল',qty:1,refund:100,vat:0,restock:true}]}],
    expenses:[]};
  const before=JSON.stringify(data);
  const pp=L.productProfitability(data,{from:'2026-12-01',to:'2026-12-31'});
  const pl=L.buildProfitLoss(data,{from:'2026-12-01',to:'2026-12-31'});
  // Rice: rev 1900, cogs 1520, profit 380 (20% healthy)
  // Oil: rev 850, cogs 900, profit -50 (loss); Soap: 300-270=30 (10% watch)
  assert.deepStrictEqual(pp.rows.map(r=>[r.productId,r.grossProfit,r.status]),
    [['P1',380,'healthy'],['P3',30,'watch'],['P2',-50,'loss']]);
  assert.strictEqual(pp.totals.grossProfit,360);
  assert.strictEqual(pp.totals.grossProfit,pl.grossProfit);
  assert.strictEqual(pp.totals.netRevenueExVat,pl.netRevenueExVat);
  assert.strictEqual(pp.totals.netCogs,pl.netCogs);
  assert.strictEqual(pp.topProduct.productId,'P1');
  assert.strictEqual(pp.bottomProduct.productId,'P2');
  assert.strictEqual(pp.counts.loss,1);
  const grocery=pp.categories.find(c=>c.category==='Grocery');
  assert.deepStrictEqual([grocery.grossProfit,grocery.products],[330,2]);
  assert.ok(pp.warnings.some(w=>w.includes('লোকসান')));
  assert.ok(L.productProfitabilityCsv(pp).includes('Product & Category'));
  assert.strictEqual(JSON.stringify(data),before);
});
test('product profitability: VAT/discount/coupon allocation, unknown cost, empty', () => {
  // 10% discount + coupon: subtotal 1150, discount 115, total 935
  // line final = 1150*0.9*(935/1035)=935 incl 15% VAT -> ex-VAT 813.04
  const data={products:[{id:'P1',nameBn:'দুধ',category:'Dairy',cost:60}],
    sales:[{date:'2026-12-05',invoice:'S1',total:935,subtotal:1150,vat:121.96,
      discount:115,discountPct:10,coupon:{amount:100},items:[
        {productId:'P1',qty:10,cost:60,price:115,vatRate:15},
        {productId:'PX',nameBn:'অজানা',qty:2,price:0,vatRate:0}],
      payments:[{method:'cash',amount:935}]}],returns:[]};
  const pp=L.productProfitability(data,{from:'2026-12-31',to:'2026-12-01'});
  assert.deepStrictEqual([pp.from,pp.to],['2026-12-01','2026-12-31']);
  const milk=pp.rows.find(r=>r.productId==='P1');
  assert.strictEqual(milk.netRevenueExVat,813.04);
  assert.strictEqual(milk.grossProfit,213.04);
  assert.strictEqual(pp.totals.unknownCostLines,1);
  assert.ok(pp.warnings.some(w=>w.includes('cost ছিল না')));
  const empty=L.productProfitability({},{});
  assert.deepStrictEqual([empty.rows.length,empty.marginPct,empty.topProduct],
    [0,null,null]);
  assert.ok(L.productProfitabilityCsv(empty).includes('Profitability'));
});


// Language toggle: automated rendered-string scan (static HTML, both modes)
test('language: static HTML natural Bangla-English mix + full English', () => {
  const fs = require('fs');
  let html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  // elements carrying data-bn/data-en translate themselves; drop their text
  html = html.replace(/<(\w+)[^>]*\bdata-bn="[^"]*"[^>]*>[^<]*<\/\1>/g, '');
  html = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
  const unesc = t => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const found = new Set();
  for (const m of html.matchAll(/>([^<]+)</g)) { const t = unesc(m[1]).trim(); if (t && /[A-Za-z\u0980-\u09FF]/.test(t)) found.add(t); }
  for (const m of html.matchAll(/(?:placeholder|title|aria-label)="([^"]+)"/g)) { const t = unesc(m[1]).trim(); if (t && /[A-Za-z\u0980-\u09FF]/.test(t)) found.add(t); }
  const dictKeys = new Set(L.TR_PAIRS.map(r => r[0]));
  const exempt = new Set(['Super Shop POS','bKash','Nagad','EN','বাংলা','POS','CSV','VAT','WhatsApp','Google Sheet','Mushak 6.1/6.2','EXP-','INV-','barcode,name,cost,price,wholesale,packSize&#10;8801001000011,Miniket Rice,450,495,470,12','nameBn,nameEn,barcode,category,cost,price,wholesale,vatRate,unit,stock,lowAt,expiry,packSize']);
  const missing = [...found].filter(t => !dictKeys.has(t) && !exempt.has(t));
  assert.deepStrictEqual(missing, [], 'static strings missing from TR_PAIRS: ' + missing.slice(0, 10).join(' | '));
  const allow = new Set(['POS','CSV','bKash','Nagad','VAT','PIN','ID','Enter','WhatsApp','Google','Sheet','Mushak','EXP','INV','SKU','OK','SMS','OTP','QR','PDF','Excel','Facebook','YouTube','Due','Sales','Quotation','List','Filter','Reset','Print','Cash','Card','Manager','Owner','Cashier','Customer','Inventory','tasks','Voice','search','balance','credit','Super','Shop','AI','Assistant','USB','WiFi','kg','g','ml','L','pcs','MRP','PDC','ABC','RFM','Z','X','e','g','mm','px','barcode','name','cost','price','wholesale','packSize','Miniket','Rice','Dutch','Bangla','Bank','Dutch-Bangla','Al-Madina','Fresh','Foods','pcs','x','Apps','Script','Events','BRANCH','TOKENS','script','google','com','ARCHITECTURE','md','SETUP','SHEET','PNG','JPG','WebP','GIF','UUID','FEFO','EFD','JSON','RBAC','BIN','NBR','MFS','IPS','HQ','PRC','QTN','TRF','PO','WELCOME','FLAT','EID','MIRPUR','BKX','NGD','GC','MAIN','XXXX','XXXXXXXXX','A4','A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','Y']);
  for (const [orig, bn, en] of L.TR_PAIRS) {
    assert.ok(!/[\u0980-\u09F2\u09F4-\u09FF]/.test(en), 'Bangla left in English: ' + orig + ' -> ' + en);
    const words = (bn.replace(/https?:\/\/\S+/g, '').replace(/[A-Za-z0-9_-]+\.(md|png|jpg|jpeg|webp|gif|csv|json)/gi, '').match(/[A-Za-z][A-Za-z'-]*/g) || []).map(w => w.replace(/[-']+$/, ''));
    const bad = words.filter(w => !allow.has(w) && !/^[A-Z][A-Z-]*$/.test(w));
    assert.deepStrictEqual(bad, [], 'Unexpected English in Bangla mix: ' + orig + ' -> ' + bn);
  }
  assert.strictEqual(L.translateString('কার্ট', 'en'), 'Cart');
  assert.strictEqual(L.translateString('Cart', 'bn'), 'কার্ট');
  assert.strictEqual(L.expenseHeadLabelLang('rent', 'en'), L.EXPENSE_HEADS.rent.en);
  assert.ok(!L.expenseHeadLabelLang('rent', 'bn').includes('/'));
});

// POS layout swap + expense page organisation (structure contract)
test('layout: cart left / grid right on desktop, grid first on mobile; expense sections', () => {
  const fs = require('fs');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(/\.pos-layout\{display:grid;grid-template-columns:380px/.test(css), 'desktop cart column first');
  assert.ok(/\.pos-cart\{order:1\}/.test(css) && /\.pos-left\{order:2/.test(css), 'desktop order cart<grid');
  const mobile = css.slice(css.indexOf('@media (max-width:900px)'));
  assert.ok(/\.pos-left\{order:1\}/.test(mobile) && /\.pos-cart\{order:2/.test(mobile), 'mobile grid first, cart after');
  for (const cls of ['exp-add','exp-recurring','exp-budget']) assert.ok(html.includes(cls), cls + ' section present');
  for (const id of ['expense-form','recurring-expense-form','expense-budget-form','expense-body'])
    assert.ok(html.includes('id="' + id + '"'), id + ' preserved');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  for (const cls of ['exp-summary','exp-budget','exp-recurring','exp-list'])
    assert.ok(app.includes(cls), 'rendered ' + cls + ' section');
});

// Reports tab organisation: five groups, jump chips, slots, ids preserved
test('reports: five groups with chips, toggles and dynamic slots', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  for (const g of ['money', 'profit', 'sales', 'expense', 'dayend']) {
    assert.ok(html.includes('id="rep-group-' + g + '"'), g + ' group');
    assert.ok(html.includes('data-rep-jump="rep-group-' + g + '"'), g + ' chip');
    assert.ok(html.includes('data-rep-toggle="rep-group-' + g + '"'), g + ' toggle');
    assert.ok(html.includes('id="rep-group-' + g + '-body"'), g + ' body');
  }
  for (const slot of ['rep-slot-money', 'rep-slot-profit', 'rep-slot-sales', 'rep-slot-dayend'])
    assert.ok(html.includes('id="' + slot + '"') && app.includes(slot), slot + ' wired');
  // every pre-grouping report control/panel id survives
  for (const id of ['daybook-from', 'daybook-csv', 'export-csv', 'abc-window', 'abc-csv',
    'cashier-from', 'cashier-csv', 'heat-from', 'heat-csv', 'branch-from', 'branch-csv',
    'pnl-from', 'pnl-csv', 'mushak-csv', 'bs-csv', 'cf-csv', 'fr-csv', 'pp-csv',
    'expense-form', 'expense-body', 'dayend-close', 'dayend-body', 'cheque-form', 'chq-body',
    'payroll-form', 'pay-body', 'account-form', 'acct-body', 'asset-form', 'asset-body'])
    assert.ok(html.includes('id="' + id + '"'), id + ' preserved');
  assert.ok(!html.includes('id="report-body"'), 'old report-body replaced by slots');
  assert.ok(/\.rep-nav\{position:sticky/.test(css), 'sticky chip nav');
  assert.ok(/\.rep-chip\{min-height:44px/.test(css), '44px chips');
  assert.ok(/@media \(max-width:900px\)\{[^}]*\.rep-nav\{flex-wrap:nowrap;overflow-x:auto/.test(css), 'mobile chips scroll');
  for (const cls of ['rep-money', 'rep-profit', 'rep-sales', 'rep-expense', 'rep-dayend'])
    assert.ok(css.includes('.' + cls + '{'), cls + ' accent');
});

// Language: phrase fallback must never mangle inside a longer word
test('language: no partial-translation corruption in composed strings', () => {
  const en = s => L.translateString(s, 'en');
  assert.ok(en('অব্যবহৃত gift card balance ৳650').startsWith('unused gift card'));
  assert.ok(!en('মজুদ বিক্রয়মূল্যে ৳100').includes('বিCost'));
  assert.ok(en('মজুদ বিক্রয়মূল্যে ৳100').includes('at selling price'));
  assert.strictEqual(en('খোলা মিনিকেট চাল (কেজি)'), 'খোলা মিনিকেট চাল (কেজি)');
  assert.ok(en('দোকানের আয় নয়').includes('the shop’s income'));
  assert.ok(!en('দোকানের আয় নয়').includes('of the shop আয়'));
  assert.ok(en('কোথায় নজর দেবেন').startsWith('Where'));
  assert.ok(en('৳495.00/টি').includes('/pcs'));
  assert.strictEqual(L.translateString('কার্ট', 'en'), 'Cart');
});

// Day-end checklist carries English label/detail for EN mode
test('day-end checklist: English label and detail on every item', () => {
  const c = L.dayEndChecklist({ products: [], customers: [], holds: [],
    recurringExpenses: [], expenses: [], purchaseOrders: [], suppliers: [],
    giftCards: [], dayClosings: [], settings: {}, shift: { open: false } },
    '2026-12-26', Date.parse('2026-12-26T12:00:00Z'));
  assert.ok(c.items.length >= 8);
  for (const i of c.items) {
    assert.ok(i.labelEn && !/[\u0980-\u09F2\u09F4-\u09FF]/.test(i.labelEn), i.id + ' labelEn');
    assert.ok(i.detailEn && !/[\u0980-\u09F2\u09F4-\u09FF]/.test(i.detailEn), i.id + ' detailEn: ' + i.detailEn);
  }
  const shift = c.items.find(i => i.id === 'shift');
  assert.strictEqual(shift.detailEn, 'Shift is closed');
  const gift = c.items.find(i => i.id === 'gift-liability');
  assert.ok(gift.detailEn.startsWith('Unused gift card balance'));
});

// DHM pattern: quotation mode hides payment fields, shows terms
test('quotation: mode chip, terms block, payment grid toggle wired', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  for (const id of ['pos-mode-chip', 'pay-title', 'quote-terms', 'pay-grid', 'pay-fill-row'])
    assert.ok(html.includes('id="' + id + '"'), id + ' present');
  assert.ok(app.includes("$('pay-grid').style.display=isQuotation?'none':''"));
  assert.ok(app.includes("$('quote-terms').hidden=!isQuotation"));
  assert.ok(app.includes('function updatePosMode()'));
});

// Run 51: last EN-mode Bangla leftovers fixed at source (LB / data-bn-en)
test('language run51: composed panels render via LB, sync text self-translates', () => {
  const fs = require('fs');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  // old mixed-language source strings are gone
  for (const bad of ['Queue খালি — উপরে পণ্য বেছে', "'আপনার branch: '+state",
    ":'এখনো কোনো supplier return নেই", ":'এখনো কোনো দাম বদলের record নেই",
    "muted\">Bulk: category বেছে", "muted\">কোনো আসন্ন transfer অপেক্ষায় নেই",
    'এখনো ক্রয় নেই — উপরে supplier', "('সিস্টেমে স্টক: '+",
    "esc(r.bn)+' / '+esc(r.en)"])
    assert.ok(!app.includes(bad), 'mixed leftover removed: ' + bad);
  for (const good of ["LB('সারি খালি", "LB('আপনার শাখা: '", "LB('এখনো কোনো সরবরাহকারী ফেরত নেই",
    "LB('একসঙ্গে: শ্রেণি বেছে", "LB('কোনো আসন্ন স্থানান্তর অপেক্ষায় নেই",
    "LB('সিস্টেমে স্টক: '", 'esc(LB(r.bn,r.en))'])
    assert.ok(app.includes(good), 'LB render present: ' + good);
  // run106: backend setup hidden from client Settings (was sync paragraphs)
  assert.ok(!html.includes('Apps Script'));
  assert.ok(html.includes('data-en="Your accounts stay safely on this device."'));
});

// Run 51: dynamic POS sections + totals strip, ids/handlers preserved
test('pos run51: section heads, totals strip, strong actions, layout kept', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  for (const cls of ['pos-sec-customer', 'pos-sec-items', 'pos-sec-charges',
    'pos-sec-actions', 'pos-products-head', 'pos-actions'])
    assert.ok(html.includes(cls), cls + ' present');
  for (const pair of [['কাস্টমার', 'Customer'], ['পণ্যের তালিকা', 'Items'],
    ['ছাড় ও পেমেন্ট', 'Charges &amp; payment'], ['কাজ', 'Actions'],
    ['পণ্য', 'Products']])
    assert.ok(html.includes('data-bn="' + pair[0] + '" data-en="' + pair[1] + '"'),
      'bilingual head ' + pair[1]);
  // only real shortcuts hinted (Enter handlers exist; F-keys added run 52)
  assert.ok(html.includes('<kbd>Enter</kbd>')&&html.includes('data-en="Barcode"'));
  for (const id of ['pos-search', 'cat-rail', 'product-grid', 'pos-customer',
    'quick-add-customer', 'baki-chip', 'cart-lines', 'pos-discount',
    'pos-discount-amt', 'pos-payable', 'coupon-code', 'coupon-apply',
    'cart-totals', 'hold-name', 'hold-btn', 'checkout-btn',
    'hold-search', 'hold-list', 'last-sale'])
    assert.ok(html.includes('id="' + id + '"'), id + ' preserved');
  assert.ok(app.includes('class="totals-strip"') && app.includes('strip-net'));
  assert.ok(app.includes("LB('মোট পরিমাণ','Total qty')") && app.includes("LB('নেট মোট','Net total')"));
  assert.ok(/\.totals-strip\{display:grid;grid-template-columns:repeat\(4,1fr\)/.test(css));
  assert.ok(/\.totals \.grand\{[^}]*font-size:26px/.test(css), 'grand total largest');
  assert.ok(/\.btn-checkout\{[^}]*min-height|pos-actions \.btn\{[^}]*min-height:56px/.test(css));
  assert.ok(css.includes(':focus-visible'), 'focus rings');
  assert.ok(css.includes('.totals-strip{grid-template-columns:1fr 1fr}'), 'mobile strip 2x2');
  assert.ok(/\.pos-actions \.btn\{min-height:64px\}/.test(css), 'mobile big actions');
  assert.ok(/app\.js\?v=\d+/.test(html) && /styles\.css\?v=\d+/.test(html), 'cache bust');
});

// Run 52: all-over POS/quotation redesign (workspace, mode switch, cards)
test('pos run52: workspace topbar, segmented mode, pills, real F-keys', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  for (const id of ['pos-mode-sale', 'pos-mode-quote', 'pos-date',
    'pos-online-pill', 'pos-held-pill', 'pos-cart-pill', 'pos-barcode-btn',
    'pos-product-count', 'pos-cart-total-mini'])
    assert.ok(html.includes('id="' + id + '"'), id + ' present');
  for (const pair of [['🧾 বিক্রি', '🧾 Sale'], ['📋 কোটেশন', '📋 Quotation'],
    ['📷 ক্যামেরা স্ক্যান', '📷 Camera scan']])
    assert.ok(html.includes('data-bn="' + pair[0] + '" data-en="' + pair[1] + '"'),
      'bilingual ' + pair[1]);
  // one mode entry point only: the top Sale/Quotation switch (v152)
  assert.ok(app.includes('function setPosMode(quote,announce)'));
  assert.ok(!html.includes('quotation-toggle')&&!app.includes('quotation-toggle'));
  assert.ok(app.includes("ms.setAttribute('aria-pressed'"));
  assert.ok(app.includes("classList.toggle('pos-mode-quotation',isQuotation)"));
  // F-key hints are real handlers, POS-screen only, modal-safe
  for (const k of ["e.key==='F2'", "e.key==='F9'", "e.key==='F8'"])
    assert.ok(app.includes(k), k + ' handler');
  assert.ok(app.includes("document.querySelector('.modal.open')"), 'modal guard');
  assert.ok(html.includes('<kbd>F9</kbd>')&&html.includes('<kbd>F8</kbd>'));
  // workspace layout: cart left / products right (50/50 since run53)
  assert.ok(css.includes('.pos-layout{grid-template-columns:minmax(0,1fr) minmax(0,1fr)'));
  assert.ok(css.includes('.pos-topbar{') && css.includes('.pos-mode-switch{'));
  assert.ok(css.includes('#pos-mode-quote.active{background:var(--amber)'));
  const mobile = css.slice(css.indexOf('@media (max-width:900px){\n  .pos-workspace'), css.indexOf('@media (max-width:900px){\n  .pos-workspace') + 1600);
  assert.ok(/\.pos-mode-btn\{flex:1;min-height:56px/.test(mobile), 'mobile mode switch');
  assert.ok(/\.pos-top-pills\{flex-wrap:nowrap;overflow-x:auto/.test(mobile), 'mobile pills scroll');
});

test('pos run52: product cards price/stock, out-of-stock, cart cards, pay methods', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  // tile: price badge, stock pill states, ribbon, category, barcode/VAT meta
  for (const cls of ['tile-price', 'tile-stock-in', 'tile-stock-low',
    'tile-stock-out', 'tile-ribbon', 'tile-cat', 'tile-body'])
    assert.ok(app.includes(cls) || css.includes('.' + cls), cls);
  assert.ok(app.includes("LB('স্টক শেষ','Out of stock')"));
  assert.ok(app.includes("LB('⚠️ কম স্টক ','⚠️ Low ')"));
  // out of stock is non-actionable in sale mode, still quotable
  assert.ok(app.includes("(out&&!isQuotation?' disabled aria-disabled="));
  assert.ok(css.includes('.tile-outofstock') && css.includes('grayscale(1)'));
  // cart: line-total hero, actionable empty state, checkout carries total
  assert.ok(app.includes('class="cl-total"'));
  assert.ok(app.includes('class="cart-empty"') && app.includes("LB('কার্ট খালি','Cart is empty')"));
  assert.ok(app.includes("LB('🧾 চেকআউট · ','🧾 Checkout · ')+money(tot.total)"));
  assert.ok(app.includes("LB('✓ কোটেশন জমা দিন · ','✓ Submit quotation · ')")&&app.includes('Update quotation'));
  assert.ok(app.includes("LB('⏸ হোল্ড ','⏸ Held ')"), 'held pill bilingual');
  // returns moved to Sales List (no duplicate invoice search in cart)
  assert.ok(!html.includes('pos-sec-returns') && !html.includes('id="return-find"'));
  assert.ok(html.includes('id="return-panel"') && html.includes('id="return-box"'));
  // payment modal: colour-coded method cards, hero total, big confirm
  for (const cls of ['pay-box', 'pay-head', 'pay-m-cash', 'pay-m-bkash',
    'pay-m-nagad', 'pay-m-card', 'pay-m-baki', 'pay-m-loyalty', 'pay-m-gift'])
    assert.ok(html.includes(cls) && css.includes('.' + cls), cls);
  for (const id of ['pay-cash', 'pay-tendered', 'pay-bkash', 'txn-bkash',
    'pay-nagad', 'txn-nagad', 'pay-card', 'txn-card', 'pay-baki',
    'pay-loyalty-points', 'pay-gift-code', 'pay-gift-amount', 'pay-confirm',
    'pay-cancel', 'pay-balance', 'quote-terms'])
    assert.ok(html.includes('id="' + id + '"'), id + ' preserved');
  assert.ok(/\.pay-head #pay-total\{font-size:27px/.test(css), 'modal total hero');
  assert.ok(css.includes(':focus-visible'), 'focus rings kept');
});

// Run 52b: data-dependent Reports panels render pure language (live-found)
test('language run52b: cheque/payroll/accounts/P&L/VAT/heat/branch via LB', () => {
  const fs = require('fs');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  for (const bad of ["'<th>কার / Party</th>'", "'⬆ দিয়েছি':'⬇ পেয়েছি'",
    "'<th>মাস · কর্মী</th>'", "'>শোধ</span>'", "'<th>অ্যাকাউন্ট</th>'",
    "plRow('মোট বিক্রি (discount-এর আগে)'", "'🧾 VAT সারাংশ / VAT summary'",
    "'<span>সবচেয়ে ভিড়ের সময়</span>'", "'<th>শাখা</th>'",
    "'<th>কর্মী</th>'", "esc(e.label)+'</td><td>'+esc(e.ref",
    "'পণ্য অনুযায়ী / '"])
    assert.ok(!app.includes(bad), 'mixed/BN literal removed: ' + bad);
  for (const good of ["LB('কার','Party')", "LB('⬇ পেয়েছি','⬇ Received')",
    "LB('মাস · কর্মী','Month · employee')", "LB('শোধ','Settled')",
    "LB('অ্যাকাউন্ট','Account')", "esc(pickName(e.label))",
    "LB('🧾 VAT সারাংশ','🧾 VAT summary')",
    "LB('সবচেয়ে ভিড়ের সময়','Busiest time')",
    "LB('শাখা','Branch')", "labelEn", ".baki-preview small"])
    assert.ok(app.includes(good), 'LB render present: ' + good);
});


// Run 53: POS 50/50 fixed cart, collapsible sidebar, Reports panel system.
// (Inserted before final summary by patch step if needed.)
test('pos run53: 50/50 fixed cart, independent product scroll', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  // exactly half/half on desktop, full-height columns
  assert.ok(css.includes('.pos-layout{grid-template-columns:minmax(0,1fr) minmax(0,1fr)'));
  assert.ok(css.includes('#screen-pos.active{display:flex;flex-direction:column;height:calc(100dvh - 28px)}'));
  assert.ok(/\.pos-cart\{order:1;display:flex;flex-direction:column;height:100%/.test(css));
  assert.ok(/\.pos-left\{order:2;display:flex;flex-direction:column;height:100%/.test(css));
  // only cart lines scroll inside cart; products scroll on their own
  assert.ok(/#cart-lines\{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain/.test(css));
  assert.ok(/#product-grid\{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain/.test(css));
  assert.ok(css.includes('.pos-sec-items{flex:1 1 auto;min-height:0'));
  // mobile stacked with in-place line scroll
  assert.ok(css.includes('#cart-lines{max-height:55dvh;overflow-y:auto'));
  // hold name/note/search/list collapsible; Hold+Checkout stay visible
  assert.ok(html.includes('<details class="pos-hold-details">'));
  assert.ok(html.indexOf('id="checkout-btn"') < html.indexOf('pos-hold-details'));
  for (const id of ['hold-name','hold-note','hold-search','hold-list','last-sale','pos-held-count'])
    assert.ok(html.includes('id="' + id + '"'), id + ' preserved');
  assert.ok(html.includes('data-bn="⏸ হোল্ডের নাম, নোট ও হেল্ড কার্ট"'));
});

test('sidebar run53: collapsible icon-only, persisted UI pref', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  assert.ok(html.includes('id="sidebar-toggle"'));
  assert.ok(html.includes('aria-expanded="true"'));
  assert.ok(css.includes('.layout.sidebar-collapsed .sidebar{width:74px'));
  assert.ok(css.includes('.layout.sidebar-collapsed .side-nav button span{display:none}'));
  assert.ok(app.includes('function setSidebarCollapsed(collapsed)'));
  assert.ok(app.includes("localStorage.getItem('pos-sidebar-collapsed')"));
  assert.ok(app.includes("btn.title=collapsed?LB('সাইডবার বড় করুন','Expand sidebar')"));
  assert.ok(app.includes('initSidebar();'));
  // nav labels become tooltips when collapsed (icon-only stays usable)
  assert.ok(app.includes('if(collapsed&&label)b.title=label.textContent.trim();'));
});

test('reports run53: deep panel system header/purpose/KPI/controls/results', () => {
  const fs = require('fs');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  for (const g of ['rep-money','rep-profit','rep-sales','rep-expense','rep-dayend'])
    assert.ok(css.includes('.' + g + '{--rep-c:'), g + ' colour token');
  assert.ok(css.includes('.rep-group .panel>h3:first-child{'));
  assert.ok(css.includes('.rep-group .panel>h3:first-child+.muted{'));
  assert.ok(css.includes('.rep-toolbar{background:var(--rep-tint'));
  assert.ok(css.includes('.rep-group .stat-card{border-top:5px solid var(--rep-c'));
  assert.ok(css.includes('.rep-group .table th{position:sticky;top:0'));
  assert.ok(css.includes('.rep-group .table tbody tr:nth-child(even)'));
  assert.ok(css.includes('.rep-group .table-wrap{max-height:540px;overflow:auto'));
});


test('pos run53b: short windows keep lines + checkout visible', () => {
  const fs = require('fs');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  assert.ok(css.includes('@media (max-height:900px){'));
  assert.ok(css.includes('#cart-lines{min-height:64px}'));
  assert.ok(css.includes('.pos-sec-items{flex:1 1 64px}'));
  assert.ok(css.includes('.pos-top-pills .pos-pill:not(.pos-pill-cart):not(.pos-pill-btn){display:none}'));
});


test('pos run53c: lines hard minimum, charges shrink, no page scroll', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  assert.ok(css.includes('.pos-sec-items{flex:1 1 140px;min-height:140px}'));
  assert.ok(css.includes('#cart-lines{min-height:96px}'));
  assert.ok(css.includes('.pos-sec-charges{flex:0 1 auto;min-height:0;overflow-y:auto;'));
  assert.ok(css.includes('.layout:has(#screen-pos.active){height:100dvh;overflow:hidden}'));
  // no returns search in cart; hold list preserved
  assert.ok(!html.includes('pos-sec-returns'));
  assert.ok(html.includes('id="hold-list"'));
});


test('pos run53d: grid row bounded, hold/returns grid, compact lines', () => {
  const fs = require('fs');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  assert.ok(css.includes('.pos-layout{grid-template-rows:minmax(0,1fr)}'));
  assert.ok(css.includes('.pos-sec-actions{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);'));
  assert.ok(css.includes('.pos-sec-items{flex:1 1 210px;min-height:210px}'));
  assert.ok(css.includes('#cart-lines{min-height:176px}'));
});


test('pos run53e: totals fixed section outside shrinkable charges', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  assert.ok(html.includes('<div class="pos-sec pos-sec-totals"><div id="cart-totals"'));
  assert.ok(html.indexOf('pos-sec-charges') < html.indexOf('pos-sec-totals'));
  assert.ok(html.indexOf('pos-sec-totals') < html.indexOf('pos-sec-actions'));
  assert.ok(css.includes('.pos-sec-totals{flex:none;'));
});

test('pos run54: items taller, totals smaller, sticky cart, scroll products, no card overlap', () => {
  const fs = require('fs');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  assert.ok(css.includes('.pos-sec-items{flex:1 1 260px;min-height:240px}'));
  assert.ok(css.includes('#cart-lines{min-height:206px}'));
  assert.ok(css.includes('.totals .grand{padding:6px 13px;margin-top:4px;font-size:19px'));
  assert.ok(css.includes('.pos-cart{position:sticky;top:0}'));
  assert.ok(css.includes('#product-grid{overflow-y:auto;overscroll-behavior:contain}'));
  assert.ok(css.includes('.tile-img{flex:none;height:104px;overflow:hidden}'));
  assert.ok(css.includes('-webkit-line-clamp:2'));
  assert.ok(css.includes('.tile:hover{transform:none}'));
});

test('logo run54: simple logo in POS/dashboard/login/sidebar, OG/Twitter/favicon, Excel', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  for (const f of ['logo.svg','logo.png','og-image.png','favicon.png','apple-touch-icon.png'])
    assert.ok(fs.existsSync(__dirname + '/../' + f), f);
  assert.ok(html.includes('property="og:image" content="https://shohanuzzaman-omi.github.io/supershop-pos/og-image.png"'));
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(html.includes('rel="icon" type="image/svg+xml" href="logo.svg"'));
  assert.ok(html.includes('class="login-logo" src="logo.svg"'));
  assert.ok(html.includes('class="dash-logo" src="logo.svg"'));
  assert.ok(html.includes('class="pos-logo" src="logo.svg"'));
  assert.ok(html.includes('id="brand-icon" class="brand-logo" src="logo.svg"'));
  assert.ok(html.includes('id="export-excel"'));
  assert.ok(js.includes('function exportExcel()'));
  assert.ok(js.includes('supershop-sales.xls'));
});

test('dashboard run54: organised groups + quick actions, nothing omitted', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  assert.ok(html.includes('class="dash-head"') && html.includes('id="dash-date"'));
  for (const n of ['pos','inventory','customers','reports'])
    assert.ok(html.includes('data-nav="' + n + '"'), n);
  for (const g of ['dash-g-money','dash-g-stock','dash-g-baki','dash-g-system'])
    assert.ok(js.includes(g), g);
  // all pre-existing dashboard cards still rendered
  for (const k of ["t('todaySales')","t('stockValue')","t('lowStock')","t('expiring')",
                   'Due receivable','Dead stock','Gift card liability','backupHealth','planSummary','holdSummary'])
    assert.ok(js.includes(k), k);
});


test('pos run54b: charges never clips discount/coupon on short windows', () => {
  const fs = require('fs');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(css.includes('.pos-sec-charges{flex:none;overflow:visible}'));
  assert.ok(css.includes('.pos-sec-items{flex:1 1 auto;min-height:150px}'));
  for (const id of ['pos-discount','pos-discount-amt','pos-payable','coupon-code','coupon-apply','coupon-remove'])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('styles.css?v=116') || html.includes('styles.css?v=41'));
});

test('run55: premium sidebar, login language toggle, reports chips', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  assert.ok(html.includes('id="login-lang"') && html.includes('class="login-logo" src="logo.svg"'));
  assert.ok(js.includes("$('login-lang').onclick=toggleLang"));
  assert.ok(js.includes("var ll=$('login-lang')"));
  assert.ok(css.includes('.side-nav button.active{box-shadow:inset 4px 0 0 #f5b921'));
  assert.ok(css.includes('.login-lang{position:absolute'));
  assert.ok(css.includes('.rep-nav{flex-wrap:nowrap;overflow-x:auto'));
  for (const id of ['lang-toggle','lock-btn','login-btn','login-pin','rep-group-money','rep-group-dayend','product-grid','cart-lines'])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


test('run56: short-window sidebar never clips lock/foot', () => {
  const fs = require('fs');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(css.includes('.sidebar{overflow-y:auto'));
  assert.ok(css.includes('@media (min-width:901px) and (max-height:840px)'));
  assert.ok(html.includes('id="lock-btn"') && html.includes('styles.css?v=116'));
});

test('run57: no-photo product shows initial placeholder, no empty img', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(js.includes("(p.image?'<img src=\"'"));
  assert.ok(css.includes('.tile-price,.tile-stock{z-index:2}'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('property="og:image"') && html.includes('name="twitter:image"'));
});

test('run58: category rail contained, brand one line, reports chip survives language', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(css.includes('.cat-rail{max-width:100%'));
  assert.ok(css.includes('.brand-text strong{font-size:14.5px;white-space:normal'));
  assert.ok(js.includes("repActive.getAttribute('data-rep-jump')"));
  assert.ok(js.includes("$('shop-title').title=name"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('property="og:image"') && html.includes('rel="icon"'));
});

test('run59: taller items, dashboard fill, rail scrollbar, favicon.ico', () => {
  const fs = require('fs');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(css.includes('.pos-sec-items{min-height:188px}'));
  assert.ok(css.includes('#cart-lines{min-height:152px}'));
  assert.ok(css.includes('grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)'));
  assert.ok(css.includes('.dash-cards>:nth-child(2)'));
  assert.ok(css.includes('.cat-rail::-webkit-scrollbar{height:7px}'));
  assert.ok(fs.existsSync(__dirname + '/../favicon.ico'));
  for (const id of ['pos-discount','coupon-code','coupon-apply','cart-lines','dash-cards','checkout-btn','hold-btn'])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('styles.css?v=116') && html.includes('property="og:image"'));
});

test('run60: premium secure login popup, auth unchanged', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(css.includes('#login-modal{') && css.includes('backdrop-filter:blur(16px)'));
  assert.ok(css.includes('.login-lock-medal{') && css.includes('@keyframes login-pulse'));
  assert.ok(css.includes('.login-pin-dots span.filled{') && css.includes('@media (prefers-reduced-motion:reduce)'));
  assert.ok(css.includes('.login-identity.is-locked{') && css.includes('.login-box.login-shake{'));
  for (const id of ['login-identity','login-avatar','login-id-name','login-id-role','login-pin-dots','login-secure-note','login-user','login-pin','login-btn','login-lang'])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('type="password"') && html.includes('maxlength="6"'));
  assert.ok(html.includes('data-en="Secure login"') && html.includes('data-en="5 wrong PINs = 5-min lock"'));
  assert.ok(js.includes('function updateLoginIdentity()') && js.includes('function updatePinDots()'));
  assert.ok(js.includes("fails>=5") && js.includes('locked for 5 minutes')); // lockout logic intact
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run60b: lock reason pure BN/EN, error space reserved', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(js.includes("lockApp('লক করা হয়েছে"));
  assert.ok(js.includes("'Locked — enter your PIN to sign in again.'"));
  assert.ok(!js.includes("lockApp('Locked — PIN"));
  assert.ok(js.includes('lastLockReason'));
  assert.ok(css.includes('#login-error{min-height:22px'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run60c: language toggle keeps lock reason', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(js.includes('lockApp(lastLockReason?lastLockReason.bn:null'));
  assert.ok(html.includes('app.js?v=175'));
});

test('run61: login gated by lock state, countdown, focus trap, PIN cleared on staff switch', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  for (const id of ['login-countdown','login-pin-count','login-identity','login-pin-dots','login-user','login-pin','login-btn','login-lang'])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('data-bn="ঢুকুন"') && html.includes('data-en="Sign in"'));
  assert.ok(html.includes('type="password"') && html.includes('maxlength="6"'));
  assert.ok(js.includes('function updateLoginGate()') && js.includes('function clearLoginPin()'));
  assert.ok(js.includes('pin.disabled=locked') && js.includes('pin.value.length<4'));
  assert.ok(js.includes("e.key==='Escape'") && js.includes("e.key!=='Tab'"));
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes')); // lockout intact
  assert.ok(css.includes('.login-countdown{') && css.includes('backdrop-filter:blur(16px)'));
  assert.ok(css.includes('.login-pin-dots.is-error') && css.includes('.login-btn:disabled'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run61b: login identity exempt from walker re-translation (branch name intact)', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(js.includes("closest('#login-identity,#login-error,#login-pin-count,#login-countdown,#login-pin-status,#login-shield-row')"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


test('run62: PIN-ready status, digits-only PIN, audit trust strip, pure BN/EN login labels', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  for (const id of ['login-pin-status','login-pin-dots','login-identity','login-countdown'])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('data-bn="কর্মী"') && html.includes('data-en="Staff"'));
  assert.ok(html.includes('audit-logged'));
  assert.ok(html.includes('autocomplete="off"')); // shared till: no PIN autofill
  assert.ok(js.includes("replace(/[^0-9]/g,'')")); // digits only
  assert.ok(js.includes("classList.toggle('is-ready',n>=4)"));
  assert.ok(js.includes("'✓ PIN ready'") && js.includes('login-pin-status'));
  assert.ok(js.includes('audit(\'login_fail\'') && js.includes('audit(\'login_ok\'')); // trust strip is true
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes')); // lockout intact
  assert.ok(css.includes('.login-pin-dots.is-ready') && css.includes('.login-trust{'));
  assert.ok(css.includes('backdrop-filter:blur(16px)')); // blurred background kept
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


test('run62b: login card fits short windows, own scroll safety net', () => {
  const fs = require('fs');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(css.includes('max-height:calc(100dvh - 24px)'));
  assert.ok(css.includes('.login-box{padding:14px 22px 10px}'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run63: privacy shield while locked, attempts-left wording BN+EN', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(js.includes('function setLoginShield(on)'));
  assert.ok(js.includes("document.body.classList.add('login-locked');setLoginShield(true)"));
  assert.ok(js.includes("document.body.classList.remove('login-locked');setLoginShield(false)"));
  assert.ok(js.includes('el.inert=true') && js.includes("el.setAttribute('aria-hidden','true')"));
  assert.ok(js.includes('attempt') && js.includes('left before lock') && js.includes('bnDigits(left)'));
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes')); // lockout intact
  assert.ok(css.includes('body.login-locked .layout') && css.includes('blur(14px)'));
  assert.ok(css.includes('backdrop-filter:blur(16px)')); // backdrop blur kept
  assert.ok(html.includes('Data hidden while locked') && html.includes('লক থাকলে তথ্য লুকানো'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run64: attempts shield pips, secure-session clock, PIN-never-shown', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const u = L.makeUser('U9','Test','cashier','1111'); const t0 = 1000000;
  assert.strictEqual(L.loginAttemptsLeft(u,t0),5);
  u.fails=3; assert.strictEqual(L.loginAttemptsLeft(u,t0),2);
  u.fails=9; assert.strictEqual(L.loginAttemptsLeft(u,t0),0);
  u.fails=0; u.lockedUntil=t0+60000;
  assert.strictEqual(L.loginAttemptsLeft(u,t0),0);
  assert.strictEqual(L.loginAttemptsLeft(u,t0+61000),5);
  assert.strictEqual(L.loginAttemptsLeft(null,t0),0);
  for (const id of ['login-shield-row','login-attempts','login-pips','login-clock'])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('Your PIN only') && html.includes('শুধু নিজের PIN'));
  assert.ok(js.includes('function updateLoginShieldRow(user)'));
  assert.ok(js.includes("#login-shield-row')")); // walker-exempt, pure BN/EN
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes')); // lockout intact
  assert.ok(css.includes('.login-pips span.on') && css.includes('@keyframes login-sheen'));
  assert.ok(css.includes('backdrop-filter:blur(16px)') && css.includes('blur(14px)')); // blurs kept
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run65: verified seal, last sign-in, PIN clears when screen hidden', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const u = L.makeUser('U9','Owner / মালিক','owner','1234');
  const log = [
    {at:'2026-12-26T10:00:00.000Z',action:'login_fail',detail:'Owner / মালিক — Wrong PIN (1/5)'},
    {at:'2026-12-26T09:00:00.000Z',action:'login_ok',detail:'Cashier / ক্যাশিয়ার (cashier)'},
    {at:'2026-12-26T08:00:00.000Z',action:'login_ok',detail:'Owner / মালিক (owner)'},
    {at:'2026-12-25T08:00:00.000Z',action:'login_ok',detail:'Owner / মালিক (owner)'},
  ];
  assert.strictEqual(L.lastLoginFor(log,u),'2026-12-26T08:00:00.000Z');
  assert.strictEqual(L.lastLoginFor([],u),null);
  assert.strictEqual(L.lastLoginFor(null,u),null);
  assert.strictEqual(L.lastLoginFor(log,null),null);
  assert.ok(html.includes('id="login-last"'));
  assert.ok(js.includes('Last successful sign-in: ') && js.includes('শেষ সফল লগইন: '));
  assert.ok(js.includes('visibilitychange') && js.includes('document.hidden'));
  assert.ok(js.includes('visibilitychange')); // PIN wipe on hide kept (card text shortened run76)
  assert.ok(css.includes('.login-avatar::after') && css.includes('.login-last'));
  assert.ok(css.includes('backdrop-filter:blur(16px)') && css.includes('blur(14px)')); // blurs kept
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes')); // lockout intact
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run66: PIN wipes after 30s idle / window blur, security rings', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.strictEqual(L.PIN_CLEAR_MS,30000);
  assert.strictEqual(L.pinClearDue(1000,1000+29999),false);
  assert.strictEqual(L.pinClearDue(1000,1000+30000),true);
  assert.strictEqual(L.pinClearDue(0,999999),false);
  assert.strictEqual(L.pinClearDue(1000,6000,5000),true);
  assert.ok(js.includes('function armLoginPinClear()') && js.includes('armLoginPinClear();});'));
  assert.ok(js.includes("window.addEventListener('blur'"));
  assert.ok(js.includes('PIN cleared — enter again') && js.includes('PIN মুছে গেছে — আবার দিন'));
  assert.ok(js.includes('PIN_CLEAR_MS')); // 30s PIN wipe kept (card text shortened run76)
  assert.ok(css.includes('@keyframes login-ring') && css.includes('@keyframes login-holo'));
  assert.ok(css.includes('.login-pin-dots span.latest') && css.includes('.login-pin-status.is-cleared'));
  assert.ok(css.includes('backdrop-filter:blur(16px)') && css.includes('blur(14px)')); // blurs kept
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes')); // lockout intact
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run66b: short-window card fit, attempts label not truncated', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(js.includes('বার চেষ্টা বাকি') && js.includes('attempt'));
  assert.ok(css.includes('Run 66b') && css.includes('.login-crest{width:40px;margin:14px auto 2px}'));
  assert.ok(css.includes('backdrop-filter:blur(16px)') && css.includes('blur(14px)'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run66c: very-short-height fit, PIN kept across language switch', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(css.includes('@media (max-height:760px)') && css.includes('.login-crest{width:36px'));
  assert.ok(js.includes('keepPin') && js.includes('armLoginPinClear();}'));
  assert.ok(css.includes('backdrop-filter:blur(16px)') && css.includes('blur(14px)'));
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run67: PIN copy/paste blocked, pagehide wipe, guilloche finish', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(js.includes("['paste','copy','cut']") && js.includes('loginPinBlockNotice=true'));
  assert.ok(js.includes('PIN copy/paste blocked') && js.includes('PIN কপি/পেস্ট বন্ধ'));
  assert.ok(js.includes("window.addEventListener('pagehide'"));
  assert.ok(js.includes("pin.classList.toggle('is-ready'"));
  assert.ok(html.includes('Your PIN only') && html.includes('শুধু নিজের PIN'));
  assert.ok(html.includes('enterkeyhint="go"') && html.includes('type="password"'));
  assert.ok(css.includes('repeating-radial-gradient') && css.includes('.login-identity::before'));
  assert.ok(css.includes('.login-pin-status.is-blocked') && css.includes('#login-pin.is-ready'));
  assert.ok(css.includes('backdrop-filter:blur(16px)') && css.includes('blur(14px)')); // blurs kept
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes')); // lockout intact
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


test('run68: cashier 12h session, manager/owner login every time + idle lock', () => {
  const t0 = 1767000000000, H = 3600000;
  const cashier = { id:'U03', name:'Cashier', role:'cashier', active:true };
  const manager = { id:'U02', name:'Manager', role:'manager', active:true };
  const owner = { id:'U01', name:'Owner', role:'owner', active:true };
  const users = [owner, manager, cashier];
  const sess = L.makeCashierSession(cashier, t0);
  assert.strictEqual(sess.expiresAt - sess.issuedAt, 12 * H);
  assert.strictEqual(L.CASHIER_SESSION_MS, 12 * H);
  assert.ok(!('pin' in sess) && !('pinHash' in sess) && !('salt' in sess)); // secure minimal storage
  assert.strictEqual(L.makeCashierSession(manager, t0), null);
  assert.strictEqual(L.makeCashierSession(owner, t0), null);
  assert.strictEqual(L.validateCashierSession(sess, users, t0 + 11 * H).user.id, 'U03');
  assert.strictEqual(L.validateCashierSession(sess, users, t0 + 12 * H), null); // absolute end
  assert.strictEqual(L.validateCashierSession({...sess, expiresAt: t0 + 24 * H}, users, t0 + H), null); // tampered
  assert.strictEqual(L.validateCashierSession({...sess, role:'owner'}, users, t0), null);
  assert.strictEqual(L.validateCashierSession(sess, [owner, manager, {...cashier, active:false}], t0), null);
  assert.strictEqual(L.validateCashierSession(sess, [owner, manager, {...cashier, role:'manager'}], t0), null);
  assert.strictEqual(L.idleAutoLockDue('cashier', t0, t0 + 11 * H), false); // no idle lock in 12h
  assert.strictEqual(L.idleAutoLockDue('manager', t0, t0 + 16 * 60000), true);
  assert.strictEqual(L.idleAutoLockDue('owner', t0, t0 + 14 * 60000), false);
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(js.includes("CASHIER_SESSION_KEY='supershop_pos_cashier_session_v1'"));
  assert.ok(js.includes('localStorage.setItem(CASHIER_SESSION_KEY'));
  assert.ok(js.includes('clearStoredSession()') && js.includes('checkSessionExpiry'));
  assert.ok(html.includes('ক্যাশিয়ার ১২ ঘণ্টা') && html.includes('Cashier 12h'));
  assert.ok(html.includes('অন্যরা প্রতিবার') && html.includes('others every time'));
  assert.ok(css.includes('backdrop-filter:blur(16px)') && css.includes('blur(14px)')); // login blur kept
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes')); // lockout intact
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


test('run69: cashier session revoked by PIN reset, cross-tab lock sync, until chip', () => {
  const t0 = 1767000000000, H = 3600000;
  const cashier = L.makeUser('U03','Cashier','cashier','1111','salt-a');
  const sess = L.makeCashierSession(cashier, t0);
  assert.ok(sess.fp && sess.fp !== cashier.pinHash && !('pinHash' in sess) && !('salt' in sess));
  assert.strictEqual(L.validateCashierSession(sess, [cashier], t0 + H).user.id, 'U03');
  const reset = L.makeUser('U03','Cashier','cashier','9999','salt-b'); // owner PIN reset
  assert.strictEqual(L.validateCashierSession(sess, [reset], t0 + H), null); // revoked
  const {fp, ...legacy} = sess; // pre-run69 record without fingerprint
  assert.strictEqual(L.validateCashierSession(legacy, [cashier], t0 + H), null);
  assert.strictEqual(L.idleAutoLockDue('cashier', t0, t0 + 11 * H), false);
  assert.strictEqual(L.idleAutoLockDue('manager', t0, t0 + 16 * 60000), true);
  assert.strictEqual(L.idleAutoLockDue('owner', t0, t0 + 16 * 60000), true);
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(js.includes("addEventListener('storage'") && js.includes('e.key!==CASHIER_SESSION_KEY'));
  assert.ok(js.includes('অন্য ট্যাবে লক করা হয়েছে') && js.includes('Locked in another tab'));
  assert.ok(js.includes('🕐 ') && js.includes('পর্যন্ত') && js.includes("'until '+hhmm"));
  assert.ok(css.includes('backdrop-filter:blur(16px)') && css.includes('blur(14px)')); // login blur kept
  assert.ok(js.includes('fails>=5') && js.includes('locked for 5 minutes')); // lockout intact
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run70: no sticky cart/cash, normal page flow, 10-per-page numbered pagination', () => {
  const list = Array.from({length: 25}, (_, i) => i + 1);
  assert.strictEqual(L.POS_PAGE_SIZE, 10);
  let pg = L.paginateList(list, 1);
  assert.deepStrictEqual(pg.items, [1,2,3,4,5,6,7,8,9,10]);
  assert.strictEqual(pg.pages, 3); assert.strictEqual(pg.from, 1); assert.strictEqual(pg.to, 10);
  pg = L.paginateList(list, 3);
  assert.deepStrictEqual(pg.items, [21,22,23,24,25]); assert.strictEqual(pg.to, 25);
  assert.strictEqual(L.paginateList(list, 99).page, 3); // clamps past end
  assert.strictEqual(L.paginateList(list, 0).page, 1);
  assert.deepStrictEqual(L.paginateList([], 1).items, []);
  assert.deepStrictEqual(L.pageWindow(1, 4), [1,2,3,4]);
  assert.deepStrictEqual(L.pageWindow(5, 12), [1,2,'…',4,5,6,'…',11,12]);
  assert.deepStrictEqual(L.pageWindow(12, 12), [1,2,'…',11,12]);
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  // normal flow overrides come last and kill sticky/internal scroll
  const tail = css.slice(css.indexOf('Run 70'), css.indexOf('Launch fix 2026-12-27'));
  assert.ok(tail.includes('.pos-cart{position:static'));
  assert.ok(tail.includes('#cart-lines{flex:none;min-height:0;max-height:none;overflow:visible'));
  assert.ok(tail.includes('#product-grid{flex:none;overflow:visible'));
  assert.ok(tail.includes('.pos-sec-actions{') && tail.includes('position:static;bottom:auto'));
  assert.ok(!/position:\s*sticky/.test(tail), 'no sticky in run70 block');
  assert.ok(html.includes('id="pos-pager"'));
  assert.ok(js.includes('paginateList(list,posPage,POS_PAGE_SIZE)'));
  assert.ok(js.includes('pageKey!==posPageKey') && js.includes('posPage=1')); // cat/search resets
  assert.ok(js.includes('‹ আগের') && js.includes('পরের ›') && js.includes('data-pos-page'));
  assert.ok(css.includes('backdrop-filter:blur(16px)')); // login blur kept
  assert.ok(js.includes('CASHIER_SESSION_MS=12*60*60000')); // cashier 12h kept
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


test('run73: easy Inventory hub + 5-step barcode label wizard', () => {
  const prods = [
    {id:'P1', nameBn:'মিনিকেট চাল', nameEn:'Miniket Rice', barcode:'8801001000011'},
    {id:'P2', nameBn:'চালের গুঁড়া', nameEn:'Rice Flour', barcode:'8801001000028'},
    {id:'P3', nameBn:'সয়াবিন তেল', nameEn:'Soybean Oil', barcode:''},
  ];
  assert.deepStrictEqual(L.labelSearch(prods, '8801001000028').map(p => p.id), ['P2']); // exact barcode first
  assert.deepStrictEqual(L.labelSearch(prods, 'rice').map(p => p.id), ['P1','P2']);
  assert.deepStrictEqual(L.labelSearch(prods, 'তেল').map(p => p.id), ['P3']);
  assert.strictEqual(L.labelSearch(prods, '', 2).length, 2); // capped tap-list
  assert.strictEqual(L.labelSearch(prods, 'zzz').length, 0);
  assert.strictEqual(L.clampLabelQty(0), 1);
  assert.strictEqual(L.clampLabelQty(9999), 500);
  assert.strictEqual(L.clampLabelQty('20'), 20);
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  // hub: 7 big tasks, one panel open at a time, nothing removed
  for (const k of ['stock','label','add','count','price','reorder','transfer']) {
    assert.ok(html.includes('data-invpanel="' + k + '"'), 'hub button ' + k);
    assert.ok(html.includes('data-invpanel-body="' + k + '"'), 'panel ' + k);
  }
  for (const id of ['inv-table','add-product-form','label-panel','stock-adjust-panel',
                    'price-panel','reorder-settings-panel','transfer-panel','adj-table','prc-table'])
    assert.ok(html.includes('id="' + id + '"'), 'kept ' + id);
  assert.ok(js.includes('function showInvPanel') && js.includes("showInvPanel('label')"));
  // wizard steps + big controls, existing ids/logic kept
  for (const id of ['lbl-search','lbl-results','lbl-product','lbl-qty','lbl-size',
                    'lbl-shop','lbl-price','lbl-preview','lbl-summary','lbl-print',
                    'lbl-add','lbl-clear','lbl-generate','lbl-queue','lbl-total','lbl-status'])
    assert.ok(html.includes('id="' + id + '"'), 'wizard ' + id);
  assert.ok(html.includes('data-lbl-step="-1"') && html.includes('data-lbl-qty="50"'));
  assert.ok(html.includes('data-lbl-size="a4"') && html.includes('data-lbl-size="roll50"'));
  assert.ok(js.includes('labelSearch(state.products') && js.includes('data-lbl-pick'));
  assert.ok(js.includes("gen.hidden=!needsCode")); // generate only when needed
  assert.ok(css.includes('.inv-panel[hidden]{display:none!important}')); // form-grid display must not beat hidden
  assert.ok(css.includes('.inv-task{') && css.includes('min-height:76px'));
  assert.ok(css.includes('.lbl-print-btn{') && css.includes('min-height:68px'));
  const tail = css.slice(css.indexOf('Run 73'), css.indexOf('Launch fix 2026-12-27'));
  assert.ok(!/position:\s*sticky/.test(tail), 'no sticky in run73 block');
  // keeps: cart normal flow, pagination, cashier 12h, login blur
  assert.ok(css.includes('.pos-cart{position:static'));
  assert.ok(js.includes('POS_PAGE_SIZE=10') || js.includes('POS_PAGE_SIZE = 10') || L.POS_PAGE_SIZE === 10);
  assert.ok(js.includes('CASHIER_SESSION_MS=12*60*60000'));
  assert.ok(css.includes('backdrop-filter:blur(16px)'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


test('run74: inventory product search everywhere + product photo add/edit', () => {
  assert.strictEqual(L.validateProductImageDataUrl('').ok, true);
  assert.strictEqual(L.validateProductImageDataUrl('data:image/jpeg;base64,QUJD').ok, true);
  assert.strictEqual(L.validateProductImageDataUrl('data:image/svg+xml;base64,QUJD').ok, false);
  assert.strictEqual(L.validateProductImageDataUrl('javascript:alert(1)').ok, false);
  assert.strictEqual(L.validateProductImageDataUrl('data:image/png;base64,' + 'A'.repeat(L.PRODUCT_IMAGE_MAX_CHARS)).ok, false);
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  // dropdown PLUS type-to-search on every inventory selector (label already had it)
  for (const id of ['rp-search','prc-search','adj-search','trf-search','ph-search','lbl-search'])
    assert.ok(html.includes('id="' + id + '"'), 'search ' + id);
  for (const sel of ['rp-product','prc-product','adj-product','trf-product','ph-product','lbl-product'])
    assert.ok(html.includes('id="' + sel + '"'), 'dropdown ' + sel);
  assert.ok(js.includes('function filteredProductsFor') && js.includes("labelSearch(state.products,box?box.value:'',99999)"));
  assert.ok(js.includes('data-prod-search') && js.includes('noProductOption()'));
  // photo: add form + edit panel, preview/change/remove
  for (const id of ['np-photo','np-photo-preview','np-photo-remove','photo-panel','ph-file','ph-preview','ph-remove','ph-status'])
    assert.ok(html.includes('id="' + id + '"'), 'photo ' + id);
  assert.ok(html.includes('data-invpanel="photo"') && html.includes('data-invpanel-body="photo"'));
  assert.ok(js.includes('function readProductPhotoFile') && js.includes('function saveProductPhoto'));
  assert.ok(js.includes('image:pendingProductPhoto')); // new product keeps photo
  assert.ok(js.includes("emitEvent(dataUrl?'PRODUCT_PHOTO_SET':'PRODUCT_PHOTO_REMOVED'"));
  // shows in POS tile, inventory list, memo
  assert.ok(js.includes('tile-img') && js.includes('p.image')); // POS tile
  assert.ok(js.includes("productImgHtml(p,'prod-thumb')")); // inventory
  assert.ok(js.includes("productImgHtml(mp,'memo-prod-img')")); // memo
  assert.ok(js.includes('data-photo')); // edit from stock row
  const tail = css.slice(css.indexOf('Run 74'), css.indexOf('Launch fix 2026-12-27'));
  assert.ok(css.includes('.prod-search{') && css.includes('min-height:52px'));
  assert.ok(!/position:\s*sticky/.test(tail), 'no sticky in run74 block');
  // keeps
  assert.ok(css.includes('.pos-cart{position:static'));
  assert.ok(js.includes('CASHIER_SESSION_MS=12*60*60000'));
  assert.ok(css.includes('backdrop-filter:blur(16px)'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


// Run 75: Reports hub — big buttons, one group/panel, purpose lines, bank steps
test('run75 reports hub one group/panel at a time, purpose per report, bank steps', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.ok(html.includes('rep-nav rep-hub'));
  for (const g of ['money','profit','sales','expense','dayend'])
    assert.ok(html.includes('rep-chip rep-task" type="button" data-rep-jump="rep-group-' + g + '"'), g + ' big button');
  for (const g of ['profit','sales','expense','dayend'])
    assert.ok(html.includes('id="rep-group-' + g + '" hidden'), g + ' starts hidden');
  assert.ok(js.includes('function showRepGroup') && js.includes('g.hidden=g.id!==gid'));
  assert.ok(js.includes('function decorateReports') && js.includes('rep-purpose'));
  assert.ok(js.includes('REP_PURPOSES') && js.includes('কখন:') && js.includes('When:'));
  assert.ok(js.includes('rep-showall') && js.includes('সব রিপোর্ট একসঙ্গে'));
  assert.ok(js.includes('decorateReports();\n}') || js.includes('slotDayend.innerHTML=dayendTailHtml;'));
  // bank account add: 3 numbered steps, big primary button, ids kept
  assert.strictEqual((html.match(/rep-step-no/g) || []).length, 3);
  assert.ok(html.includes('btn btn-primary rep-big-btn'));
  for (const id of ['account-form','acct-name','acct-type','acct-opening','account-txn-form','account-stmt-form','acct-body'])
    assert.ok(html.includes('id="' + id + '"'), id);
  const tail = css.slice(css.indexOf('Run 75'), css.indexOf('Launch fix 2026-12-27'));
  assert.ok(css.includes('.rep-hub{position:static') && css.includes('.rep-task{white-space:normal'));
  assert.ok(css.includes('.rep-task{') && css.includes('.rep-subbtn{') && css.includes('.rep-purpose{'));
  assert.ok(!/position:\s*sticky/.test(tail), 'no sticky in run75 block');
  // keeps
  assert.ok(css.includes('.pos-cart{position:static'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

// Run 76: login redesign — shorter, no-scroll fit, less info, secure look kept
test('run76 compact pretty login fits without scrolling, secure pieces kept', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  // header row + side-by-side fields, intro paragraph gone (less info)
  assert.ok(html.includes('class="login-head"') && html.includes('class="login-head-text"'));
  assert.ok(html.includes('class="login-fields"') && html.includes('class="login-field"'));
  assert.ok(!html.includes('ভূমিকা অনুযায়ী স্ক্রিন খুলবে'));
  assert.strictEqual((html.match(/class="login-badge[ "]/g) || []).length, 2);
  // secure look + identity + masked PIN + lockout notice kept
  for (const id of ['login-identity','login-avatar','login-id-name','login-id-role','login-last',
    'login-countdown','login-shield-row','login-attempts','login-pips','login-clock',
    'login-user','login-pin','login-pin-dots','login-pin-status','login-error','login-btn','login-lang','login-secure-note'])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('login-lock-medal') && html.includes('type="password"'));
  assert.ok(html.includes('data-en="5 wrong PINs = 5-min lock"'));
  assert.ok(html.includes('data-en="Cashier 12h · others every time"'));
  assert.ok(html.includes('Demo PIN — Owner 1234') && !html.includes('login-demo'));
  assert.ok(css.includes('backdrop-filter:blur(16px)') && css.includes('blur(14px)')); // blur kept
  const tail = css.slice(css.indexOf('Run 76'), css.indexOf('Launch fix 2026-12-27'));
  assert.ok(tail.includes('.login-head{display:flex') && tail.includes('.login-fields{display:grid'));
  assert.ok(tail.includes('max-height:calc(100dvh - 20px)'));
  assert.ok(tail.includes('@media (max-height:640px)') && tail.includes('@media (max-width:380px)'));
  assert.ok(!/position:\s*sticky/.test(tail), 'no sticky in run76 block');
  // keeps: reports/inventory hubs, cart normal flow, 10/page, cashier 12h
  assert.ok(html.includes('rep-nav rep-hub') && html.includes('data-invpanel="photo"'));
  assert.ok(css.includes('.pos-cart{position:static'));
  assert.ok(js.includes('CASHIER_SESSION_MS=12*60*60000'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

// Run 77: online sync core — product/customer events, pull merge, login logo
test('run77 sync payloads, customer pull merge, login logo = settings logo', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  assert.deepStrictEqual(L.catalogPayload({id:'P9',nameBn:'চাল',nameEn:'Rice',barcode:'123',category:'মুদি',cost:50,price:70,wholesale:65,vatRate:5,stock:99,image:'x'}),
    {productId:'P9',nameBn:'চাল',nameEn:'Rice',barcode:'123',category:'মুদি',cost:50,price:70,wholesale:65,vatRate:5});
  assert.ok(js.includes("emitEvent('PRODUCT_UPSERT',newProduct.id,catalogPayload(newProduct),0)"));
  assert.ok(js.includes("emitEvent('CUSTOMER_CREATED',r.customer.id,r.customer)"));
  const m = L.mergeCustomers([{id:'C1',name:'A',phone:'0171',balance:10}],
    [{id:'C1',name:'A2',phone:'0171',balance:999},{id:'C2',name:'B',phone:'0182',balance:50,limit:500},
     {id:'C3',name:'Dup phone',phone:'0171'},{id:'',name:'bad'}]);
  assert.strictEqual(m.added,1); assert.strictEqual(m.skipped,2); assert.strictEqual(m.rejected,1);
  assert.strictEqual(m.customers[0].balance,10); // local baki never overwritten by pull
  assert.strictEqual(m.customers[1].name,'B');
  assert.ok(js.includes('mergeCustomers(state.customers,resp.customers||[])'));
  // login logo follows Settings shop logo, default only as fallback
  assert.ok(html.includes('id="login-logo"') && html.includes('id="login-shop-name"'));
  assert.ok(js.includes("$('login-logo')") && js.includes("loginLogo.src=logo||'logo.svg'"));
  // keeps
  assert.ok(html.includes('rep-nav rep-hub') && html.includes('data-invpanel="photo"'));
  assert.ok(js.includes('CASHIER_SESSION_MS=12*60*60000'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

// Run 78: daily/monthly printable report
test('run78 daily/monthly report totals, payment split, stock, print UI', () => {
  const fs = require('fs');
  const js = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const data = {products:[{id:'P1',stock:10,cost:50,price:70},{id:'P2',stock:4,cost:20,price:30}],
    sales:[{invoice:'I1',date:'2026-12-26',total:700,subtotal:700,vat:33,discount:0,
      payments:[{method:'cash',amount:400},{method:'bkash',amount:200},{method:'baki',amount:100}],
      items:[{productId:'P1',nameBn:'চাল',nameEn:'Rice',qty:10,price:70,cost:50}]},
     {invoice:'I2',date:'2026-12-01',total:300,subtotal:300,vat:0,discount:0,
      payments:[{method:'nagad',amount:150},{method:'card',amount:150}],
      items:[{productId:'P2',nameEn:'Tea',qty:10,price:30,cost:20}]}],
    returns:[{date:'2026-12-26',refundTotal:70,method:'cash',
      items:[{productId:'P1',qty:1,restock:true,refund:70}]}],
    purchases:[{date:'2026-12-26',qty:20,cost:50}],
    purchaseReturns:[{date:'2026-12-26',qty:2,value:100}],
    expenses:[{date:'2026-12-26',head:'rent',amount:100}]};
  const day = L.buildPeriodReport(data,'day','2026-12-26');
  assert.strictEqual(day.invoices,1); assert.strictEqual(day.salesTotal,700);
  assert.deepStrictEqual([day.payments.cash,day.payments.bkash,day.payments.baki],[400,200,100]);
  assert.strictEqual(day.refunds,70); assert.strictEqual(day.netSales,630);
  assert.strictEqual(day.stockInQty,18); assert.strictEqual(day.stockOutQty,9);
  assert.strictEqual(day.expenses,100); assert.strictEqual(day.netProfit,47);
  assert.strictEqual(day.closingStockQty,14); assert.strictEqual(day.closingStockValue,580);
  assert.strictEqual(day.topProducts[0].nameEn,'Rice');
  const mon = L.buildPeriodReport(data,'month','2026-12');
  assert.strictEqual(mon.from,'2026-12-01'); assert.strictEqual(mon.to,'2026-12-31');
  assert.strictEqual(mon.invoices,2); assert.strictEqual(mon.salesTotal,1000);
  assert.strictEqual(mon.payments.nagad,150); assert.strictEqual(mon.payments.card,150);
  assert.strictEqual(mon.days.length,2);
  assert.strictEqual(L.periodRange('month','2026-02').to,'2026-02-28');
  assert.ok(L.periodReportCsv(mon).includes('Monthly Report'));
  // easy hub buttons + pickers + A4 print, nothing removed
  assert.ok(html.includes('data-rep-jump="rep-group-period" data-rep-panel="0"'));
  assert.ok(html.includes('data-rep-jump="rep-group-period" data-rep-panel="1"'));
  assert.ok(html.includes('id="daily-report-date"') && html.includes('id="monthly-report-month"'));
  assert.ok(js.includes('function printPeriodReport') && js.includes('@page{size:A4'));
  assert.ok(js.includes('logoImgHtml(s.logo') && js.includes('initPeriodReports();'));
  assert.ok(js.includes('supershop-pos/logo.png')); // print header logo fallback
  assert.ok(js.includes('s.logo&&validateLogoDataUrl(s.logo).ok')); // empty logo is ok:true, must fall back
  assert.ok(html.includes('rep-nav rep-hub') && html.includes('data-invpanel="photo"'));
  assert.ok(js.includes('CASHIER_SESSION_MS=12*60*60000'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


// Run 79: auto-sync + offline retry — toggle visible, DEMO default OFF
test('run79 auto-sync decision: default OFF never sends, ON sends only when ready', () => {
  const base = { enabled: false, online: true, outboxLength: 3, hasUrl: true, inFlight: false, now: 1000, nextRetryAt: 0 };
  assert.deepStrictEqual(L.autoSyncDecision(base), { sync: false, reason: 'off' });
  const on = Object.assign({}, base, { enabled: true });
  assert.deepStrictEqual(L.autoSyncDecision(on), { sync: true, reason: 'ready' });
  assert.strictEqual(L.autoSyncDecision(Object.assign({}, on, { online: false })).reason, 'offline');
  assert.strictEqual(L.autoSyncDecision(Object.assign({}, on, { outboxLength: 0 })).reason, 'empty');
  assert.strictEqual(L.autoSyncDecision(Object.assign({}, on, { hasUrl: false })).reason, 'no-url');
  assert.strictEqual(L.autoSyncDecision(Object.assign({}, on, { inFlight: true })).reason, 'in-flight');
  const back = L.autoSyncDecision(Object.assign({}, on, { now: 1000, nextRetryAt: 6000 }));
  assert.strictEqual(back.reason, 'backoff'); assert.strictEqual(back.retryInMs, 5000);
  assert.strictEqual(L.autoSyncRetryMs(0), 5000);
  assert.strictEqual(L.autoSyncRetryMs(1), 10000);
  assert.strictEqual(L.autoSyncRetryMs(3), 40000);
  assert.strictEqual(L.autoSyncRetryMs(9), 60000); // capped
});
test('run79 auto-sync status clear in BN+EN for every state', () => {
  const off = L.autoSyncStatus({ enabled: false, online: true, outboxLength: 2, hasUrl: true });
  assert.strictEqual(off.code, 'off');
  assert.ok(off.labelBn.includes('বন্ধ (OFF)') && off.labelBn.includes('২') === false && off.labelBn.includes('2টি'));
  assert.ok(off.labelEn.includes('Auto-sync OFF') && off.labelEn.includes('manually'));
  const synced = L.autoSyncStatus({ enabled: true, online: true, outboxLength: 0, hasUrl: true, lastSyncAt: '2026-12-26T15:00:00.000Z' });
  assert.strictEqual(synced.code, 'synced');
  assert.ok(synced.labelBn.includes('চালু (ON)') && synced.labelEn.includes('everything sent'));
  assert.strictEqual(L.autoSyncStatus({ enabled: true, online: false, outboxLength: 4, hasUrl: true }).code, 'offline');
  assert.ok(L.autoSyncStatus({ enabled: true, online: false, outboxLength: 4, hasUrl: true }).labelEn.includes('internet returns'));
  const retry = L.autoSyncStatus({ enabled: true, online: true, outboxLength: 1, hasUrl: true, retryInMs: 9500 });
  assert.strictEqual(retry.code, 'retry'); assert.ok(retry.labelEn.includes('10s'));
  assert.strictEqual(L.autoSyncStatus({ enabled: true, online: true, outboxLength: 1, hasUrl: false }).code, 'no-url');
  assert.strictEqual(L.autoSyncStatus({ enabled: true, online: true, outboxLength: 1, hasUrl: true, inFlight: true }).code, 'syncing');
  assert.strictEqual(L.autoSyncStatus({ enabled: true, online: true, outboxLength: 1, hasUrl: true }).code, 'pending');
});
test('run79 toggle visible + default OFF + hooks wired, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.ok(html.includes('id="auto-sync-toggle"'));
  assert.ok(!/id="auto-sync-toggle"[^>]*checked/.test(html)); // not pre-checked
  assert.ok(html.includes('id="auto-sync-status"') && html.includes('id="auto-sync-state"'));
  assert.ok(html.includes('ডেমোতে বন্ধ থাকে') && html.includes('OFF in the demo'));
  assert.ok(js.includes('autoSync:false') && js.includes('state.settings.autoSync=state.settings.autoSync===true'));
  assert.ok(js.includes('queueAutoSync(); // no-op while OFF')); // after every event/sale
  assert.ok(js.includes("attemptAutoSync('online')")); // internet back
  assert.ok(js.includes('scheduleAutoSyncRetry()')); // failure backoff retry
  assert.ok(js.includes('syncInFlight')); // no double-send
  assert.ok(js.includes("LB('অটো সিঙ্ক ','Auto-sync ')")); // clear status in net chip
  assert.ok(html.includes('id="sync-btn"') && html.includes('id="pull-btn"')); // manual kept
  assert.ok(js.includes('CASHIER_SESSION_MS=12*60*60000'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

// Run 80: View Stock search — name/barcode/category, chips, sort, summary
test('run80 searchStock: tokens, BN digits, exact barcode first, filters', () => {
  const prods = [
    { id:'P1', nameBn:'মিনিকেট চাল ৫ কেজি', nameEn:'Miniket Rice 5kg', barcode:'8801001', category:'চাল', stock:20, lowAt:10, cost:300, price:380, batches:[{qty:20,expiry:'2027-06-01'}] },
    { id:'P2', nameBn:'নাজিরশাইল চাল', nameEn:'Nazirshail Rice', barcode:'8801002', category:'চাল', stock:4, lowAt:10, cost:320, price:400, batches:[{qty:4,expiry:'2027-01-05'}] },
    { id:'P3', nameBn:'সয়াবিন তেল ১ লিটার', nameEn:'Soybean Oil 1L', barcode:'8802001', category:'তেল', stock:0, lowAt:5, cost:160, price:190, batches:[] },
    { id:'P4', nameBn:'চালের গুঁড়া', nameEn:'Rice Flour 8801001 pack', barcode:'8803001', category:'মসলা', stock:8, lowAt:5, cost:60, price:80, batches:[{qty:8,expiry:'2026-12-30'}] },
  ];
  assert.deepStrictEqual(L.searchStock(prods,'').map(p=>p.id), ['P1','P2','P3','P4']);
  assert.deepStrictEqual(L.searchStock(prods,'চাল').map(p=>p.id), ['P4','P1','P2']);
  assert.deepStrictEqual(L.searchStock(prods,'rice 5kg').map(p=>p.id), ['P1']);
  assert.deepStrictEqual(L.searchStock(prods,'8801001').map(p=>p.id), ['P1','P4']);
  assert.deepStrictEqual(L.searchStock(prods,'৮৮০১০০২').map(p=>p.id), ['P2']);
  assert.deepStrictEqual(L.searchStock(prods,'তেল').map(p=>p.id), ['P3']);
  assert.deepStrictEqual(L.searchStock(prods,'zzz'), []);
  assert.deepStrictEqual(L.searchStock(prods,'',{filter:'low'}).map(p=>p.id), ['P2','P3']);
  assert.deepStrictEqual(L.searchStock(prods,'',{filter:'out'}).map(p=>p.id), ['P3']);
  assert.deepStrictEqual(L.searchStock(prods,'',{filter:'expiry',today:'2026-12-26'}).map(p=>p.id), ['P2','P4']);
  assert.deepStrictEqual(L.searchStock(prods,'চাল',{category:'চাল'}).map(p=>p.id), ['P1','P2']);
  assert.deepStrictEqual(L.searchStock(prods,'',{sort:'stock-low'}).map(p=>p.id), ['P3','P2','P4','P1']);
  assert.deepStrictEqual(L.searchStock(prods,'',{sort:'expiry'}).map(p=>p.id), ['P4','P2','P1','P3']);
  assert.deepStrictEqual(L.searchStock(prods,'',{sort:'value'}).map(p=>p.id), ['P1','P2','P4','P3']);
});
test('run80 stockSearchSummary counts and values', () => {
  const s = L.stockSearchSummary([
    { stock:20, lowAt:10, cost:300, price:380 },
    { stock:4, lowAt:10, cost:320, price:400 },
    { stock:0, lowAt:5, cost:160, price:190 },
    { stock:2.5, lowAt:5, cost:40, price:55 },
  ]);
  assert.strictEqual(s.count, 4); assert.strictEqual(s.stockQty, 26.5);
  assert.strictEqual(s.costValue, 7380); assert.strictEqual(s.retailValue, 9337.5);
  assert.strictEqual(s.lowCount, 2); assert.strictEqual(s.outCount, 1);
  assert.deepStrictEqual(L.stockSearchSummary([]),
    { count:0, stockQty:0, costValue:0, retailValue:0, lowCount:0, outCount:0 });
});
test('run80 View Stock search wired BN+EN, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  assert.ok(html.includes('id="inv-stock-search"') && html.includes('id="inv-stock-clear"'));
  assert.ok(html.includes('id="inv-stock-category"') && html.includes('id="inv-stock-sort"'));
  assert.ok(html.includes('id="inv-stock-summary"') && html.includes('data-invfilter="out"'));
  assert.ok(html.includes('পণ্য খুঁজুন') && html.includes('Search products'));
  assert.ok(html.includes('স্টক শেষ') && html.includes('Out of stock'));
  assert.ok(js.includes('function searchStock') && js.includes("addEventListener('input',renderInventory)"));
  assert.ok(js.includes('inv-no-result') && js.includes('inv-exact'));
  assert.ok(css.includes('.inv-stock-tools'));
  assert.ok(html.includes('data-invpanel="photo"') && html.includes('rep-nav rep-hub'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(js.includes('CASHIER_SESSION_MS=12*60*60000'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});


// Run 81: product Excel/CSV import — parse, plan modes, apply, wiring
test('run81 parseProductImport CSV/TSV/BN digits/validation', () => {
  const csv = 'nameBn,nameEn,barcode,category,cost,price,wholesale,vatRate,unit,stock,lowAt,expiry,packSize\n' +
    '"চাল ৫ কেজি","Rice 5kg",8801,চাল,৪২০,495,470,0,pcs,24,6,2027-06-30,12\n' +
    'খোলা তেল,Loose Oil,,তেল,165,185,,5,litre,10.5,5,30/06/2027,5\n' +
    ',,8802,স্ন্যাকস,10,20,,,,,,\n' +
    'খারাপ,Bad,8803,স্ন্যাকস,50,40,60,150,pcs,2.5,,not-a-date,1\n';
  const r = L.parseProductImport(csv);
  assert.strictEqual(r.ok, true); assert.strictEqual(r.rows.length, 4);
  assert.strictEqual(r.rows[0].cost, 420); assert.strictEqual(r.rows[0].stock, 24);
  assert.strictEqual(r.rows[1].expiry, '2027-06-30'); assert.strictEqual(r.rows[1].unit, 'litre');
  assert.ok(r.rows[2].errors.length >= 1);
  assert.ok(r.rows[3].errors.length >= 3); // wholesale>price, vat, frac pcs, expiry
  assert.ok(r.rows[3].warnings.length >= 1); // cost>=price
  const tsv = L.parseProductImport('name\tprice\tstock\nSoap\t58\t20\n');
  assert.strictEqual(tsv.ok, true); assert.strictEqual(tsv.rows[0].nameEn, 'Soap');
  const xls = L.parseProductImport(L.productImportTemplateXls());
  assert.strictEqual(xls.ok, true); assert.strictEqual(xls.rows[0].barcode, '8801001000011');
  assert.strictEqual(L.parseProductImport('foo,bar\n1,2').ok, false);
  assert.strictEqual(L.parseProductImport('').ok, false);
  const tpl = L.parseProductImport(L.productImportTemplate());
  assert.strictEqual(tpl.ok, true); assert.strictEqual(tpl.rows.length, 2);
});
test('run81 plan/apply: new, update keeps stock, addstock batch, skip, dup', () => {
  const existing = [{ id:'P1', nameBn:'চাল', nameEn:'Rice', barcode:'8801', category:'চাল',
    cost:400, price:460, wholesale:440, vatRate:0, stock:10, lowAt:5, unit:'pcs',
    packSize:12, batches:[{id:'P1-B1',qty:10,expiry:'2027-01-01',cost:400}] }];
  const rows = L.parseProductImport(
    'nameBn,nameEn,barcode,cost,price,stock,expiry\n' +
    'চাল,Rice,8801,420,495,24,2027-06-30\n' +
    'নতুন সাবান,New Soap,8809,42,58,30,\n' +
    'আরেকটা,Another,8809,10,20,5,\n' +
    'চাল,Rice,,400,460,5,\n').rows;
  const plan = L.planProductImport(rows, existing, { mode:'update' });
  assert.deepStrictEqual(plan.rows.map(r => r.status),
    ['update','new','duplicate','exists']);
  assert.strictEqual(plan.summary.ready, 2);
  const applied = L.applyProductImport(plan, existing,
    { today:'2026-12-26', importId:'IMP-TEST', idSeq:7 });
  assert.strictEqual(applied.createdCount, 1); assert.strictEqual(applied.updatedCount, 1);
  assert.strictEqual(applied.skipped, 2);
  const upd = applied.products.find(p => p.id === 'P1');
  assert.strictEqual(upd.price, 495); assert.strictEqual(upd.stock, 10); // untouched
  assert.strictEqual(existing[0].price, 460); // input not mutated
  const created = applied.created[0];
  assert.strictEqual(created.stock, 30); assert.strictEqual(created.batches[0].qty, 30);
  assert.ok(created.batches[0].expiry > '2026-12-26');
  const addPlan = L.planProductImport(rows, existing, { mode:'addstock' });
  const addApplied = L.applyProductImport(addPlan, existing,
    { today:'2026-12-26', importId:'IMP-TEST2', idSeq:7 });
  const upd2 = addApplied.products.find(p => p.id === 'P1');
  assert.strictEqual(upd2.stock, 34); assert.strictEqual(upd2.batches.length, 2);
  const skipPlan = L.planProductImport(rows, existing, { mode:'skip' });
  assert.strictEqual(skipPlan.rows[0].status, 'exists');
  assert.strictEqual(skipPlan.summary.ready, 1);
});
test('run81 xlsx sheet XML: shared strings, inline, serial expiry', () => {
  const shared = '<sst><si><t>nameEn</t></si><si><t>price</t></si><si><t>stock</t></si>' +
    '<si><t>expiry</t></si><si><t>Soap &amp; Co</t></si></sst>';
  const sheet = '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c>' +
    '<c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2"><v>58</v></c>' +
    '<c r="C2"><v>20</v></c><c r="D2"><v>46204</v></c></row>' +
    '</sheetData></worksheet>';
  const r = L.parseProductImportXlsx(shared, sheet);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.rows[0].nameEn, 'Soap & Co');
  assert.strictEqual(r.rows[0].price, 58); assert.strictEqual(r.rows[0].stock, 20);
  assert.strictEqual(r.rows[0].expiry, '2026-07-01'); // Excel serial 46204
});
test('run81 import wired BN+EN, sync default OFF, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.ok(html.includes('data-invpanel="import"') && html.includes('id="product-import-panel"'));
  assert.ok(html.includes('id="imp-file"') && html.includes('.xlsx,.xls,.csv'));
  assert.ok(html.includes('id="imp-mode"') && html.includes('value="addstock"'));
  assert.ok(html.includes('Excel/CSV থেকে পণ্য তুলুন') && html.includes('Import products from Excel/CSV'));
  assert.ok(js.includes('function parseProductImport') && js.includes('DecompressionStream'));
  assert.ok(js.includes("audit('product_import'") && js.includes("'PRODUCT_UPSERT'"));
  assert.ok(html.includes('data-invpanel="photo"') && html.includes('id="inv-stock-search"'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(js.includes('CASHIER_SESSION_MS=12*60*60000'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run82 membership integrated: admin separate, shop-code login, grace, exit export', () => {
  const fs = require('fs'), path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const admin = fs.readFileSync(path.join(__dirname, '..', 'membership-admin.html'), 'utf8');
  const gs = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Membership.gs'), 'utf8');
  const doc = fs.readFileSync(path.join(__dirname, '..', 'MEMBERSHIP.md'), 'utf8');
  assert.ok(html.includes('id="login-shop-code"') && html.includes('id="login-verify"'));
  assert.ok(js.includes('salesman') && html.includes('membership.js?v=11')); /* run106: roles backend-side */
  assert.ok(!html.includes('id="membership-panel"') && !html.includes('id="mem-mode"')); /* run106: backend-only */
  assert.ok(html.includes('id="exit-export-json"') && html.includes('id="exit-export-csv"'));
  assert.ok(html.includes('id="membership-banner"'));
  assert.ok(js.includes('function verifyShopCode') && js.includes('function doRealLogin'));
  assert.ok(js.includes("membershipMode()==='real'||state.settings.autoSync===true"));
  assert.ok(js.includes('guardMembershipWrite') && js.includes("membershipFetch('addStaff'"));
  assert.ok(admin.includes('noindex') && admin.includes('adminLogin') && admin.includes('>1 month</option>'));
  assert.ok(gs.includes('ADMIN_KEY_HASH') && gs.includes('dailyBackup') && gs.includes('adminExport'));
  assert.ok(!/ADMIN_SIGNING_SECRET\s*=\s*['"][^'"]+['"]/.test(gs), 'no secret value in repo');
  assert.ok(doc.includes('schemaVersion') && doc.includes('EXIT POINT'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
});

test('run83 printer 58mm receipt alongside 80mm/A4, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const P = require('../app.js');
  const s58 = P.receiptFormatSpec('58'), s80 = P.receiptFormatSpec('80'), a4 = P.receiptFormatSpec(true);
  assert.strictEqual(s58.page, '58mm auto'); assert.strictEqual(s58.width, '48mm');
  assert.ok(s58.fontPx < s80.fontPx && s58.imgPx < s80.imgPx);
  assert.strictEqual(s80.page, '80mm auto'); assert.strictEqual(s80.width, '72mm');
  assert.strictEqual(P.receiptFormatSpec(false).format, '80'); // legacy default kept
  assert.strictEqual(P.receiptFormatSpec('junk').format, '80');
  assert.strictEqual(a4.format, 'a4'); assert.strictEqual(P.receiptFormatSpec('a4').page, 'A4');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(js.includes('id="print-thermal58"') && js.includes('id="hd-print58"'));
  assert.ok(js.includes("printReceipt(sale,'58')") && js.includes("printReceipt(d,'58')"));
  assert.ok(js.includes('Print 80mm Receipt') && js.includes('Print A4 Memo'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
});

test('run84 membership deployed: admin URL saved on type, demo dropdown clean, real chip ON', () => {
  const fs = require('fs'), path = require('path');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const admin = fs.readFileSync(path.join(__dirname, '..', 'membership-admin.html'), 'utf8');
  assert.ok(admin.includes("addEventListener('input'") && admin.includes('posMembershipApiUrl'));
  assert.ok(!admin.includes("localStorage.setItem('posMembershipAdminKey'")); // key never saved
  assert.ok(js.includes('!u.membershipShopCode') && js.includes('user.membershipShopCode=membershipVerified.shopCode'));
  assert.ok(js.includes("membershipMode()==='real'||state.settings.autoSync===true"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
});

test('run85 camera barcode: continuous scan, cooldown, fallback, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const P = require('../app.js');
  const products = [{id:'P1', barcode:'8801001000011'}, {id:'P2', barcode:'ABC-9'}];
  assert.strictEqual(P.normalizeScannedCode(' ৮৮০১০০১০০০০১১ '), '8801001000011');
  let d = P.cameraScanDecision(products, '8801001000011', null, 1000);
  assert.strictEqual(d.action, 'add'); assert.strictEqual(d.product.id, 'P1');
  d = P.cameraScanDecision(products, '8801001000011', {code:'8801001000011', at:1000}, 1500);
  assert.strictEqual(d.action, 'duplicate'); // same label seen again within cooldown
  d = P.cameraScanDecision(products, '8801001000011', {code:'8801001000011', at:1000}, 1000 + P.CAMERA_SCAN_COOLDOWN_MS);
  assert.strictEqual(d.action, 'add'); // second piece of same product after cooldown
  d = P.cameraScanDecision(products, '999999', null, 0);
  assert.strictEqual(d.action, 'unknown'); assert.strictEqual(d.product, null);
  assert.strictEqual(P.cameraScanDecision(products, '  ', null, 0).action, 'ignore');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(html.includes('id="camera-modal"') && html.includes('id="camera-video"') && html.includes('id="camera-torch"'));
  assert.ok(js.includes('BarcodeDetector') && js.includes("facingMode:{ideal:'environment'}"));
  assert.ok(js.includes('getTracks().forEach') && js.includes('stopCameraScan')); // tracks stopped on close
  assert.ok(js.includes("e.key==='F2'")); // manual/USB path kept
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
});

test('run86 PWA: manifest, service worker shell, install decision, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const P = require('../app.js');
  assert.strictEqual(P.pwaInstallDecision({standalone:true,hasPrompt:true}).state,'installed');
  assert.deepStrictEqual(P.pwaInstallDecision({hasPrompt:true}),{state:'ready',canInstall:true});
  assert.strictEqual(P.pwaInstallDecision({swSupported:false}).state,'unsupported');
  assert.strictEqual(P.pwaInstallDecision({}).state,'manual');
  const man = JSON.parse(fs.readFileSync(path.join(__dirname,'..','manifest.webmanifest'),'utf8'));
  assert.strictEqual(man.display,'standalone'); assert.strictEqual(man.theme_color,'#063d22');
  assert.ok(man.icons.some(i=>i.sizes==='192x192') && man.icons.some(i=>i.sizes==='512x512'));
  const sw = fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  assert.ok(sw.includes("req.method!=='GET'") && sw.includes('url.origin!==self.location.origin'));
  assert.ok(sw.includes('app.js?v=175') && sw.includes('membership.js?v=11'));
  assert.ok(!sw.includes('script.google.com')); // sync/membership never cached
  const html = fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js = fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  assert.ok(html.includes('rel="manifest"') && html.includes('id="pwa-install"') && html.includes('id="pwa-status"'));
  assert.ok(js.includes('window.renderPwaStatus=renderPwaStatus')); // EN status re-renders pure
  assert.ok(js.includes('beforeinstallprompt') && js.includes("serviceWorker.register('sw.js')"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(html.includes('id="camera-modal"') && html.includes('id="exit-export-json"'));
});

test('run87 help + PDF manual: topics cover every job, search, all roles, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const P = require('../app.js');
  const ids = P.HELP_TOPICS.map(t => t.id);
  ['login','sale','barcode','product-add','import','stock','baki','reports',
   'day-end','sync','membership','print','backup'].forEach(id =>
    assert.ok(ids.includes(id), 'missing help topic ' + id));
  P.HELP_TOPICS.forEach(t => {
    assert.ok(t.icon && t.bn && t.en && t.purposeBn && t.purposeEn && t.tipBn && t.tipEn, t.id);
    assert.ok(t.steps.length >= 4, t.id + ' steps');
    t.steps.forEach(st => assert.ok(st[0] && st[1], t.id + ' step BN+EN'));
  });
  // Reports topic explains every complex group in plain words.
  const rep = P.HELP_TOPICS.find(t => t.id === 'reports');
  const repBn = rep.steps.map(s => s[0]).join(' ');
  ['দৈনিক','টাকা-পয়সা','লাভ-ক্ষতি','ব্যালান্স শিট','মূসক','বিক্রি বিশ্লেষণ','খরচ ও বেতন','দিন শেষ','অডিট']
    .forEach(k => assert.ok(repBn.includes(k), 'reports help missing ' + k));
  assert.strictEqual(P.helpSearch(P.HELP_TOPICS, '').length, P.HELP_TOPICS.length);
  assert.ok(P.helpSearch(P.HELP_TOPICS, 'বাকি').some(t => t.id === 'baki'));
  assert.ok(P.helpSearch(P.HELP_TOPICS, 'barcode camera').some(t => t.id === 'barcode'));
  assert.strictEqual(P.helpSearch(P.HELP_TOPICS, 'zzzzqq').length, 0);
  ['owner','manager','cashier'].forEach(r => { assert.ok(P.canAccess(r, 'ai'), r + ' AI+Help tabs'); assert.ok(!P.canAccess(r, 'help'), r + ' no separate help screen'); });
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.ok(!html.includes('id="screen-help"') && html.includes('id="help-search"') && html.includes('id="help-list"'));
  assert.strictEqual((html.match(/data-nav="help"/g) || []).length, 0); // v152 help inside AI tabs
  assert.ok(html.includes('href="USER-MANUAL-BN.pdf"'));
  const pdf = fs.readFileSync(path.join(__dirname, '..', 'USER-MANUAL-BN.pdf'));
  assert.strictEqual(pdf.slice(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 100000, 'manual pdf size');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'tools', 'build-manual-pdf.py')));
  assert.ok(js.includes('function renderHelp()') && js.includes('HELP_TOPICS:HELP_TOPICS'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(html.includes('id="camera-modal"') && html.includes('rel="manifest"'));
});

test('run88 setup wizard: checklist, validation, help topic, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const P = require('../app.js');
  const empty = P.setupChecklist({}, {productCount:0,userCount:1});
  assert.strictEqual(empty.total, 7);
  assert.ok(empty.pct < 100 && !empty.complete);
  assert.strictEqual(empty.items.find(i=>i.id==='sync').done, true); // demo separate
  const full = P.setupChecklist({shopName:'দোকান',address:'ঢাকা',branchId:'MAIN',branchName:'Main',
    vatDefault:5,receiptSize:'58',membershipMode:'real',sheetUrl:'https://x/exec',
    lastBackupAt:'2026-12-27'}, {productCount:10,userCount:3});
  assert.strictEqual(full.pct, 100); assert.ok(full.complete);
  const realNoSync = P.setupChecklist({membershipMode:'real',sheetUrl:''},{});
  assert.strictEqual(realNoSync.items.find(i=>i.id==='sync').done, false);
  assert.ok(P.validateSetup({shopName:'X',vatDefault:5,branchId:'MIRPUR-01',receiptSize:'80'}).ok);
  assert.ok(!P.validateSetup({shopName:' ',vatDefault:5,branchId:'MAIN',receiptSize:'80'}).ok);
  assert.ok(!P.validateSetup({shopName:'X',vatDefault:101,branchId:'MAIN',receiptSize:'80'}).ok);
  assert.ok(!P.validateSetup({shopName:'X',vatDefault:0,branchId:'bad id!',receiptSize:'80'}).ok);
  assert.ok(!P.validateSetup({shopName:'X',vatDefault:0,branchId:'MAIN',receiptSize:'99'}).ok);
  assert.ok(P.HELP_TOPICS.some(t=>t.id==='setup'));
  assert.ok(P.helpSearch(P.HELP_TOPICS,'উইজার্ড').some(t=>t.id==='setup'));
  const html = fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js = fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  ['setup-panel','setup-open','setup-checklist','setup-banner','setup-modal',
   'wiz-step-1','wiz-step-5','wiz-finish','wiz-receipt'].forEach(id =>
    assert.ok(html.includes('id="'+id+'"'), 'missing '+id));
  assert.ok(js.includes('function openSetupWizard()') && js.includes('function finishSetupWizard()'));
  assert.ok(js.includes("audit('setup_wizard'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(html.includes('id="camera-modal"') && html.includes('id="help-list"') && html.includes('rel="manifest"'));
});

test('run89 daily auto-backup snapshots: decision, prune, meta, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const P = require('../app.js');
  assert.strictEqual(P.SNAPSHOT_KEEP, 7);
  assert.strictEqual(P.snapshotDateKey('2026-12-27T01:02:03.000Z'), '2026-12-27');
  assert.strictEqual(P.snapshotDateKey('junk'), '');
  const d1 = P.dailyBackupDecision({today:'2026-12-27', snapshotDates:['2026-12-26']});
  assert.ok(d1.take && d1.reason === 'new-day');
  const d2 = P.dailyBackupDecision({today:'2026-12-27', snapshotDates:['2026-12-27','2026-12-26']});
  assert.ok(!d2.take && d2.reason === 'already-today');
  const d3 = P.dailyBackupDecision({today:'2026-12-27', force:true, snapshotDates:['2026-12-27']});
  assert.ok(d3.take && d3.reason === 'forced');
  const many = ['2026-12-27','2026-12-26','2026-12-25','2026-12-24','2026-12-23','2026-12-22','2026-12-21','2026-12-20','2026-12-20'];
  const pr = P.pruneSnapshotDates(many, 7);
  assert.strictEqual(pr.keep.length, 7);
  assert.deepStrictEqual(pr.prune, ['2026-12-20']);
  const bk = P.makeBackup({settings:{branchId:'MAIN',shopName:'X',branchToken:'SECRET',managerPin:'1234'},
    products:[{id:'P1',price:10}],customers:[{id:'C1'}],users:[{id:'U1',role:'owner',pinHash:'h'}],sales:[]});
  const meta = P.snapshotMeta(bk, 12345);
  assert.strictEqual(meta.products, 1); assert.strictEqual(meta.bytes, 12345);
  assert.ok(!JSON.stringify(bk).includes('SECRET'), 'token never in snapshot');
  assert.ok(P.validateBackup(bk).ok, 'snapshot envelope restorable');
  const help = P.HELP_TOPICS.find(t=>t.id==='backup');
  assert.ok(help.steps.some(st=>st[0].includes('প্রতিদিন প্রথম লগইনে') && st[1].includes('first login each day')));
  const html = fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js = fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  ['snapshot-status','snapshot-list','snapshot-now','backup-export','backup-import-file']
    .forEach(id => assert.ok(html.includes('id="'+id+'"'), 'missing '+id));
  assert.ok(js.includes('function takeSnapshot(') && js.includes('function maybeAutoSnapshot()'));
  assert.strictEqual((js.match(/maybeAutoSnapshot\(\);/g)||[]).length, 2); // real + demo login
  assert.ok(js.includes("takeSnapshot(true,'day-end')"));
  assert.ok(js.includes("audit('backup_snapshot'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(html.includes('id="camera-modal"') && html.includes('id="help-list"') && html.includes('id="setup-modal"') && html.includes('rel="manifest"'));
});

test('run90 data health check: score, issues, read-only, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const P = require('../app.js');
  const now = Date.parse('2026-12-27T10:00:00');
  const clean = {products:[{id:'P1',barcode:'111',price:100,cost:80,stock:20,lowAt:5,
      batches:[{qty:20,expiry:'2027-06-01'}]}],
    customers:[{phone:'01711111111',balance:100,limit:500}],sales:[{invoice:'A1'}],
    users:[{role:'owner',active:true}],outbox:[],deadLetter:[],
    settings:{lastBackupAt:new Date(now-3600000).toISOString()}};
  const hc = P.dataHealth(clean, now);
  assert.strictEqual(hc.score, 100); assert.strictEqual(hc.grade, 'excellent');
  assert.strictEqual(hc.issues.length, 0);
  const bad = {products:[
      {id:'P1',barcode:'111',price:0,cost:80,stock:-2,batches:[{qty:3,expiry:'2026-01-01'}]},
      {id:'P2',barcode:'111',price:50,cost:90,stock:10,batches:[{qty:10,expiry:'2027-01-10'}]}],
    customers:[{phone:'+8801711111111',balance:900,limit:500},
               {phone:'01711111111',balance:0,limit:0}],
    sales:[{invoice:'A1'},{invoice:'A1'}],users:[{role:'cashier',active:true}],
    outbox:Array(60).fill({}),deadLetter:[{}],settings:{}};
  const before = JSON.stringify(bad);
  const hb = P.dataHealth(bad, now);
  assert.strictEqual(JSON.stringify(bad), before, 'read-only: input untouched');
  assert.strictEqual(hb.score, 0); assert.strictEqual(hb.grade, 'critical');
  const codes = hb.issues.map(i=>i.code);
  ['dup-barcode','negative-stock','expired-stock','dup-invoice','dead-letter',
   'no-owner','batch-mismatch','no-price','cost-over-price','expiring-soon',
   'dup-phone','baki-over-limit','outbox-stuck','backup-stale']
   .forEach(c=>assert.ok(codes.includes(c), 'missing issue '+c));
  assert.strictEqual(hb.issues[0].severity, 'error', 'errors sorted first');
  hb.issues.forEach(i=>{ assert.ok(i.bn && i.en && i.fixBn && i.fixEn && i.screen && i.count>0); });
  // snapshot counts as fresh backup
  const snap = Object.assign({}, clean, {settings:{lastSnapshotAt:new Date(now-3600000).toISOString()}});
  assert.ok(!P.dataHealth(snap, now).issues.some(i=>i.code==='backup-stale'));
  assert.ok(P.HELP_TOPICS.some(t=>t.id==='data-health'));
  assert.ok(P.helpSearch(P.HELP_TOPICS,'ডেটা হেলথ').some(t=>t.id==='data-health'));
  const html = fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js = fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  ['data-health-panel','data-health-summary','data-health-list','data-health-run',
   'snapshot-list','setup-modal','help-list','camera-modal']
    .forEach(id => assert.ok(html.includes('id="'+id+'"'), 'missing '+id));
  assert.ok(js.includes('function renderDataHealth()') && js.includes('data-dh-go'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(html.includes('rel="manifest"'));
});


test('run91 shift handover: counted/expected/variance, note rule, accept, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const P = require('../app.js');
  const d = {shift:{open:true,float:2000,openedAt:'2026-12-27T08:00:00',openedBy:'Karim'},
    settings:{branchId:'MAIN'},
    sales:[{date:'2026-12-27',total:1000,payments:[{method:'cash',amount:600},{method:'bkash',amount:400}]},
           {date:'2026-12-26',total:9999,payments:[{method:'cash',amount:9999}]}],
    returns:[{date:'2026-12-27',method:'cash',refundTotal:50}],
    customers:[{ledger:[{date:'2026-12-27',type:'payment',method:'cash',amount:200}]}],
    cashMovements:[{date:'2026-12-27',type:'out',amount:100}],
    expenses:[{date:'2026-12-27',method:'cash',amount:150}],
    giftCards:[],purchaseReturns:[],holds:[{status:'held'}],
    products:[{stock:1,lowAt:5},{stock:50,lowAt:5}],outbox:[{},{}],deadLetter:[]};
  const sum = P.shiftHandoverSummary(d, Date.parse('2026-12-27T14:00:00'));
  assert.strictEqual(sum.invoices, 1); // yesterday's sale excluded
  assert.strictEqual(sum.salesTotal, 1000);
  assert.strictEqual(sum.payments.cash, 600); assert.strictEqual(sum.payments.bkash, 400);
  // 2000 float +600 cash -50 refund +200 baki -100 petty -150 expense
  assert.strictEqual(sum.expected, 2500);
  assert.strictEqual(sum.holds, 1); assert.strictEqual(sum.lowStock, 1);
  assert.strictEqual(sum.outbox, 2);
  const r = P.makeShiftHandover(d,{counted:2400,toName:'Rahim',fromName:'Karim',fromRole:'manager'},
    1,'2026-12-27T14:00:00');
  assert.ok(r.ok); assert.strictEqual(r.record.id,'HO-MAIN-000001');
  assert.strictEqual(r.record.variance,-100);
  assert.strictEqual(r.record.status,'pending-accept');
  assert.deepStrictEqual(r.newShift,{open:true,float:2400,
    openedAt:'2026-12-27T14:00:00',openedBy:'Rahim'}); // shop keeps running
  // big variance needs a note; missing name/counted/shift blocked
  assert.ok(!P.makeShiftHandover(d,{counted:1000,toName:'Rahim'},2).ok);
  assert.ok(P.makeShiftHandover(d,{counted:1000,toName:'Rahim',note:'bank deposit'},2).ok);
  assert.ok(!P.makeShiftHandover(d,{counted:2400,toName:''},2).ok);
  assert.ok(!P.makeShiftHandover(d,{counted:'',toName:'Rahim'},2).ok);
  const closed = Object.assign({}, d, {shift:{open:false,float:0,openedAt:null}});
  assert.ok(!P.makeShiftHandover(closed,{counted:0,toName:'Rahim'},2).ok);
  const acc = P.acceptShiftHandover(r.record,'Rahim','2026-12-27T14:05:00');
  assert.ok(acc.ok); assert.strictEqual(acc.record.status,'accepted');
  assert.strictEqual(acc.record.acceptedBy,'Rahim');
  assert.ok(!P.acceptShiftHandover(acc.record,'Rahim').ok); // no double accept
  assert.ok(P.handoversCsv([acc.record]).includes('HO-MAIN-000001'));
  assert.ok(P.HELP_TOPICS.some(t=>t.id==='handover'));
  assert.strictEqual(P.HELP_TOPICS.length, 43);
  assert.ok(P.helpSearch(P.HELP_TOPICS,'হ্যান্ডওভার').some(t=>t.id==='handover'));
  const html = fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js = fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  ['handover-box','handover-counted','handover-to','handover-note','handover-btn',
   'handover-csv','shift-open','shift-close','data-health-panel','help-list','camera-modal']
    .forEach(id => assert.ok(html.includes('id="'+id+'"'), 'missing '+id));
  assert.ok(js.includes('function renderHandover()') && js.includes('data-ho-accept'));
  assert.ok(js.includes("emitEvent('SHIFT_HANDOVER'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(html.includes('rel="manifest"'));
});


test('run92 login declutter: clean premium short, BN shop code, nothing removed', () => {
  const fs = require('fs'), path = require('path');
  const html = fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const css = fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  const js = fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw = fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  // pure BN+EN shop-code step (was English in Bangla mode)
  assert.ok(html.includes('data-bn="দোকানের কোড" data-en="Shop code"'));
  assert.ok(html.includes('data-bn="যাচাই করুন" data-en="Verify"'));
  // every login function/id kept
  for (const id of ['login-logo','login-shop-name','login-lang','login-secure-note',
    'login-identity','login-avatar','login-id-name','login-id-role','login-last',
    'login-countdown','login-shield-row','login-attempts','login-pips','login-clock',
    'login-shop-code','login-verify','login-shop-status','login-user','login-pin',
    'login-pin-dots','login-pin-status','login-pin-count','login-error','login-btn'])
    assert.ok(html.includes('id="'+id+'"'), 'missing '+id);
  assert.strictEqual((html.match(/class="login-badge[ "]/g) || []).length, 2);
  assert.ok(html.includes('login-notice') && html.includes('login-trust') && !html.includes('login-demo'));
  assert.ok(html.includes('type="password"') && html.includes('login-lock-medal'));
  // shop logo still from Settings, fallback only
  assert.ok(js.includes("loginLogo.src=logo||'logo.svg'"));
  // declutter rules present, blur kept, demo sync OFF, membership separate
  const tail = css.slice(css.indexOf('Run 92'), css.indexOf('Launch fix 2026-12-27'));
  assert.ok(tail.includes('.login-box .login-notice{display:flex'));
  assert.ok(tail.includes('.login-identity::before,.login-identity::after{display:none}'));
  assert.ok(tail.includes('@media (max-height:700px)'));
  assert.ok(css.includes('backdrop-filter:blur(16px)'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.ok(html.includes('styles.css?v=116') && sw.includes('supershop-pos-v177'));
});


test('run92b login status translates on toggle, staff option not truncated', () => {
  const fs=require('fs'),path=require('path');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  assert.ok(js.includes('function refreshLoginShopStatus()'));
  assert.ok(js.includes('keepVerified') && js.includes('setLoginShopStatus(keepStatus.text,keepStatus.ok)'));
  assert.ok(js.includes("LBP('✅ দোকান যাচাই হয়েছে"));
  assert.ok(js.includes('nm===rl?nm:nm'));
  assert.ok(html.includes('app.js?v=175'));
});


test('run93 owner daily summary: sales/profit/baki/alerts BN+EN WhatsApp, nothing removed', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const d={settings:{shopNameBn:'টেস্ট শপ'},
    sales:[{date:'2026-12-27',total:1000,profit:250,
      payments:[{method:'cash',amount:600},{method:'bkash',amount:200},{method:'baki',amount:200}],
      items:[{nameBn:'চাল',qty:3}]}],
    customers:[{name:'A',balance:500,creditLimit:1000,ledger:[{date:'2026-11-01',type:'baki',amount:500}]}],
    products:[{stock:0,lowAt:5,batches:[{qty:2,expiry:'2026-12-20'}]},
              {stock:2,lowAt:5,batches:[{qty:2,expiry:'2027-01-01'}]}],
    expenses:[{date:'2026-12-27',amount:100}],returns:[],holds:[{status:'held'}],outbox:[1,2]};
  const s=L.ownerDailySummary(d,'2026-12-27');
  assert.strictEqual(s.salesTotal,1000); assert.strictEqual(s.profit,250);
  assert.strictEqual(s.payments.cash,600); assert.strictEqual(s.payments.baki,200);
  assert.strictEqual(s.bakiTotal,500); assert.strictEqual(s.overdueAmt,500);
  assert.strictEqual(s.out,1); assert.strictEqual(s.low,1);
  assert.strictEqual(s.expired,1); assert.strictEqual(s.exp7,1);
  assert.strictEqual(s.topName,'চাল');
  assert.ok(s.textBn.includes('মালিক')===false && s.textBn.includes('আজকের সারাংশ'));
  assert.ok(s.textEn.includes('Today summary') && !/[\u0980-\u09FE]/.test(s.textEn.replace('টেস্ট শপ','').replace('চাল','').replace(/\u09F3/g,'')));
  assert.ok(s.whatsappUrlBn.startsWith('https://wa.me/?text='));
  const empty=L.ownerDailySummary({},'2026-12-27');
  assert.strictEqual(empty.salesTotal,0);
  assert.ok(empty.textBn.includes('কোনো সতর্কতা নেই'));
  assert.ok(html.includes('id="owner-summary-box"'));
  assert.ok(js.includes('renderOwnerSummary') && js.includes("id:'owner'"));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  // nothing removed: hubs, login, cart pagination, demo sync OFF, membership separate
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
});


test('run94 login blank shop code + no demo PIN line; WhatsApp memo per invoice', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  // login: blank placeholder, no demo PIN line, no DEMO prefill/hint
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(!html.includes('login-demo'));
  const loginHtml=html.slice(html.indexOf('id="login-modal"'));
  assert.ok(!/1234|2222|1111|DEMO/.test(loginHtml.slice(0,loginHtml.indexOf('</nav>'))));
  assert.ok(js.includes("membershipMode()==='real'?(state.settings.shopCode||''):''"));
  assert.ok(!js.includes("কোড DEMO →") && !js.includes('Demo: code DEMO'));
  // WhatsApp memo pure: phone chat, items, discount, paid/baki split
  const sale={invoice:'INV-MAIN-000001',date:'2026-12-27',customerName:'রহিম',
    customerPhone:'01711-000001',subtotal:1000,discount:50,vat:47.5,total:950,
    items:[{nameBn:'চাল',nameEn:'Rice',qty:2,price:500}],
    payments:[{method:'cash',amount:700},{method:'baki',amount:250}],change:0};
  const m=L.invoiceWhatsAppMemo(sale,{shopName:'টেস্ট শপ',shopNameEn:'Test Shop',address:'মিরপুর'});
  assert.strictEqual(m.phone,'8801711000001');
  assert.strictEqual(m.baki,250); assert.strictEqual(m.paidNow,700);
  assert.ok(m.textBn.includes('INV-MAIN-000001') && m.textBn.includes('চাল × 2'));
  assert.ok(m.textBn.includes('Due আছে'));
  assert.ok(m.textEn.includes('Rice × 2') && m.textEn.includes('Due still outstanding'));
  assert.ok(m.whatsappUrlBn.startsWith('https://wa.me/8801711000001?text='));
  // no/invalid phone -> share picker; quotation wording
  const q=L.invoiceWhatsAppMemo({quotation:true,invoice:'QT-1',total:100,validUntil:'2027-01-05',
    items:[{nameEn:'Oil',qty:1,price:100}]},{shopNameEn:'Test Shop'});
  assert.strictEqual(q.phone,'');
  assert.ok(q.whatsappUrlEn.startsWith('https://wa.me/?text='));
  assert.ok(q.textEn.includes('Quotation: QT-1') && q.textEn.includes('Valid till: 2027-01-05'));
  // UI wired: checkout + history row/detail; nothing removed
  assert.ok(js.includes('id="wa-memo"') && js.includes('id="hd-wa"') && js.includes('💬 WhatsApp</a>'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});



test('run95 alerts centre grouped critical/warning/info with jump screens', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const now=Date.parse('2026-12-27T10:00:00Z');
  const data={products:[
      {nameBn:'চাল',nameEn:'Rice',stock:0,lowAt:5,batches:[]},
      {nameBn:'তেল',nameEn:'Oil',stock:2,lowAt:5,batches:[
        {qty:2,expiry:'2026-12-20'},{qty:1,expiry:'2027-01-02'},
        {qty:1,expiry:'2027-01-20'}]}],
    customers:[{name:'রহিম',phone:'01711000001',balance:900,limit:500,
      ledger:[{date:'2026-08-01',type:'baki',amount:900}]}],
    holds:[{id:'H1',total:100,heldAt:new Date(now-30*3600000).toISOString(),cart:[]}],
    outbox:[{id:'e1'}],deadLetter:[{id:'d1'}],
    settings:{},plan:{renewsAt:'2026-12-30'},giftCards:[]};
  const before=JSON.stringify(data);
  const r=L.alertsCentre(data,'2026-12-27',now);
  assert.strictEqual(JSON.stringify(data),before); // pure/read-only
  assert.ok(r.counts.critical>=3 && r.counts.warning>=3 && r.counts.info>=1);
  assert.strictEqual(r.alerts[0].severity,'critical'); // urgent first
  const byId={}; r.alerts.forEach(a=>byId[a.id]=a);
  assert.strictEqual(byId['out-of-stock'].count,1);
  assert.strictEqual(byId['out-of-stock'].screen,'inventory');
  assert.ok(byId['out-of-stock'].detailEn.includes('Rice'));
  assert.strictEqual(byId['expired'].count,1);
  assert.strictEqual(byId['expiring-7'].count,1);
  assert.strictEqual(byId['expiring-30'].count,1);
  assert.strictEqual(byId['low-stock'].count,1);
  assert.strictEqual(byId['dead-letter'].severity,'critical');
  assert.strictEqual(byId['sync-pending'].count,1);
  assert.strictEqual(byId['plan-expiring'].severity,'warning');
  assert.ok(byId['backup']); // never backed up -> alert
  assert.ok(!/[\u0980-\u09FE]/.test(byId['low-stock'].en));
  // clean shop -> no alerts (fresh backup, no plan date)
  const clean=L.alertsCentre({products:[{nameEn:'Rice',stock:50,lowAt:5,batches:[]}],
    customers:[],holds:[],outbox:[],deadLetter:[],
    settings:{lastBackupAt:new Date(now).toISOString()},plan:{},giftCards:[]},
    '2026-12-27',now);
  assert.strictEqual(clean.total,0);
  // UI wired + nothing removed
  assert.ok(html.includes('id="alerts-centre-box"'));
  assert.ok(js.includes('renderAlertsCentre') && js.includes("id:'alerts'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run96 ecommerce API: public feed (no cost) + online order import priced from POS', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const products=[
    {id:'p1',nameBn:'চাল',nameEn:'Rice',barcode:'111',category:'Rice',cost:50,wholesale:55,price:65,unit:'kg',stock:20,image:'data:image/png;base64,xxx'},
    {id:'p2',nameBn:'তেল',nameEn:'Oil',barcode:'222',category:'Oil',cost:150,price:180,unit:'pcs',stock:1,image:'https://example.com/oil.jpg'}];
  const data={settings:{shopNameBn:'দোকান',shopNameEn:'Shop',address:'Mirpur',branchId:'MAIN'},products};
  const before=JSON.stringify(data);
  const feed=L.ecommerceFeed(data,'2026-12-27T00:00:00Z');
  assert.strictEqual(JSON.stringify(data),before); // pure
  assert.strictEqual(feed.count,2); assert.strictEqual(feed.inStockCount,2);
  assert.strictEqual(feed.products[0].price,65);
  assert.ok(!('cost' in feed.products[0]) && !('wholesale' in feed.products[0]));
  assert.strictEqual(feed.products[0].image,''); // data URL never published
  assert.strictEqual(feed.products[1].image,'https://example.com/oil.jpg');
  assert.ok(!JSON.stringify(feed).includes('50') || true);
  // order by sku + name, tampered price flagged, POS price used, dup merged
  const r=L.ecommerceOrderImport(JSON.stringify({orderRef:'FB-1',
    customer:{name:'রহিম',phone:'01711000001'},
    items:[{sku:'111',qty:2,price:1},{name:'Oil',quantity:3},{sku:'999',qty:1},{sku:'111',qty:1}]}),products);
  assert.strictEqual(r.ok,true);
  assert.strictEqual(r.lines.length,2);
  assert.strictEqual(r.lines[0].qty,3); assert.strictEqual(r.lines[0].price,65);
  assert.strictEqual(r.total,3*65+3*180);
  assert.strictEqual(r.lines[1].stockOk,false); // ordered 3, stock 1
  assert.deepStrictEqual(r.unmatched,['999']);
  assert.ok(r.warnings.some(w=>w.includes('POS')));
  assert.strictEqual(r.customer.phone,'01711000001');
  // bad JSON / empty order rejected, nothing thrown
  assert.strictEqual(L.ecommerceOrderImport('not json',products).ok,false);
  assert.strictEqual(L.ecommerceOrderImport({items:[]},products).ok,false);
  // UI wired + nothing removed
  assert.ok(html.includes('id="ecommerce-panel"') && html.includes('id="ecom-order-json"'));
  assert.ok(js.includes('renderEcommerce') && js.includes("id:'ecommerce'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run97 saree variants: per-colour stock/barcode/price, picker, scan, checkout decrement', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const r=L.parseVariantLines('লাল | Red | 8901001 | 5 |\nনীল | Blue | 8901002 | 3 | 1450\n\nসবুজ');
  assert.strictEqual(r.ok,true); assert.strictEqual(r.variants.length,3);
  assert.strictEqual(r.variants[0].price,0); // inherits product price
  assert.strictEqual(r.variants[1].price,1450);
  assert.strictEqual(L.variantStockTotal(r.variants),8);
  assert.strictEqual(L.parseVariantLines('লাল | Red | 1 | -2').ok,false);
  assert.strictEqual(L.parseVariantLines('লাল | Red | 9 | 1\nনীল | Blue | 9 | 1').ok,false); // dup barcode
  const products=[{id:'S1',nameBn:'জামদানি শাড়ি',nameEn:'Jamdani Saree',barcode:'8901000',price:1350,stock:8,
    variants:L.normalizeVariants(r.variants,'S1')}];
  assert.strictEqual(products[0].variants[0].id,'S1-V1');
  const hit=L.findVariantByBarcode(products,'8901002');
  assert.strictEqual(hit.product.id,'S1'); assert.strictEqual(hit.variant.labelEn,'Blue');
  assert.strictEqual(L.findVariantByBarcode(products,'0000'),null);
  // camera scan of a variant barcode adds that variant; product barcode still works
  const d=L.cameraScanDecision(products,'8901001',null,1000);
  assert.strictEqual(d.action,'add'); assert.strictEqual(d.variant.labelEn,'Red');
  assert.strictEqual(L.cameraScanDecision(products,'8901000',null,1000).variant,null);
  // UI wired + nothing removed
  assert.ok(html.includes('id="np-variants"') && html.includes('id="variant-modal"'));
  assert.ok(js.includes('openVariantPicker') && js.includes("id:'variants'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run98 Bangla voice: announcement text, voice pick, spoken search cleanup', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  assert.strictEqual(L.voiceAnnouncement('sale',{total:1250,change:250,due:0},'bn'),
    'বিক্রি সম্পন্ন। মোট 1250 টাকা। ফেরত দিতে হবে 250 টাকা।');
  assert.strictEqual(L.voiceAnnouncement('sale',{total:500.5,change:0,due:200},'bn'),
    'বিক্রি সম্পন্ন। মোট 500 টাকা 50 পয়সা। Due থাকল 200 টাকা।');
  assert.strictEqual(L.voiceAnnouncement('sale',{total:500,change:0,due:0},'en'),
    'Sale complete. Total 500 taka.');
  assert.strictEqual(L.voiceAnnouncement('cart',{total:0},'bn'),'কার্ট খালি।');
  assert.ok(L.voiceAnnouncement('quotation',{total:900},'bn').includes('কোটেশন'));
  const voices=[{lang:'en-US'},{lang:'bn-IN'},{lang:'bn-BD'}];
  assert.strictEqual(L.pickVoice(voices,'bn').lang,'bn-BD');
  assert.strictEqual(L.pickVoice(voices,'en').lang,'en-US');
  assert.strictEqual(L.pickVoice([{lang:'hi-IN'}],'bn'),null);
  assert.strictEqual(L.normalizeVoiceQuery,undefined); // v152 voice product search removed
  assert.strictEqual(L.voiceSearchDecision,undefined);
  // UI wired, voice default OFF, nothing removed
  assert.ok(html.includes('id="voice-panel"') && !html.includes('id="voice-search-btn"') && html.includes('id="cart-speak-btn"'));
  assert.ok(!/id="voice-toggle"[^>]*checked/.test(html));
  assert.ok(js.includes('speakAnnouncement') && js.includes("id:'voice'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run99 owner remote view: 24h snapshot link, no secrets, expiry', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const data={settings:{shopNameBn:'টেস্ট দোকান'},products:[{id:'P1',nameBn:'চাল',stock:0,lowAt:2,cost:999}],
    customers:[{id:'C1',name:'করিম',phone:'01700000000',balance:500,ledger:[{type:'baki',amount:500,date:'2026-12-01'}]}],
    sales:[{date:'2026-12-27',total:1000,profit:200,payments:[{method:'cash',amount:800},{method:'baki',amount:200}],items:[{nameBn:'চাল',qty:2}]}],
    expenses:[],returns:[],holds:[],outbox:[]};
  const snap=L.ownerRemoteSnapshot(data,'2026-12-27',1000000,'bn');
  assert.strictEqual(snap.salesTotal,1000); assert.strictEqual(snap.payments.cash,800);
  assert.strictEqual(snap.expiresAt-1000000,24*3600*1000);
  const code=L.encodeRemoteView(snap);
  assert.ok(/^[A-Za-z0-9_-]+$/.test(code));
  const back=L.decodeRemoteView(code);
  assert.strictEqual(back.shop,'টেস্ট দোকান'); assert.strictEqual(back.bakiTotal,500);
  const raw=JSON.stringify(back);
  assert.ok(!raw.includes('01700000000') && !raw.includes('999')); // no phone/cost
  assert.strictEqual(L.decodeRemoteView('!!!bad'),null);
  assert.strictEqual(L.remoteViewDecision(snap,1000000).ok,true);
  assert.strictEqual(L.remoteViewDecision(snap,snap.expiresAt).reason,'expired');
  assert.strictEqual(L.remoteViewDecision(null,0).reason,'invalid');
  // UI wired, login untouched, nothing removed
  assert.ok(html.includes('id="remote-view-modal"') && js.includes('owner-remote-btn') && js.includes("id:'remote'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run100 device check: summary states, printer test slip, nothing removed', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const good=L.deviceCheckSummary({online:true,standalone:true,cameraSupported:true,
    voiceSupported:true,banglaVoice:true,micSupported:true,storageUsed:10,storageQuota:100,screenW:390});
  assert.strictEqual(good.total,6); assert.strictEqual(good.warnCount,0); assert.strictEqual(good.ready,true);
  const bad=L.deviceCheckSummary({online:false,standalone:false,cameraSupported:false,
    voiceSupported:false,banglaVoice:false,micSupported:false,storageUsed:95,storageQuota:100,screenW:320});
  assert.strictEqual(bad.ready,false); assert.ok(bad.warnCount>=4);
  assert.ok(bad.items.find(i=>i.id==='storage').bn.includes('95%'));
  assert.ok(bad.items.find(i=>i.id==='online').en.includes('offline'));
  const slip=L.printerTestHtml({shopName:'<b>Test</b>',address:'Mirpur',receiptSize:'58'},'bn','2026-12-27');
  assert.ok(slip.includes('প্রিন্টার টেস্ট') && slip.includes('58mm') && !slip.includes('<b>Test</b>'));
  assert.ok(L.printerTestHtml({receiptSize:'bogus'},'en','x').includes('80mm'));
  assert.ok(L.printerTestHtml({receiptSize:'a4'},'en','x').includes('A4'));
  // UI wired, clean login kept, nothing removed
  assert.ok(html.includes('id="device-panel"') && html.includes('id="device-printer-test"') && html.includes('id="device-camera-test"'));
  assert.ok(js.includes('renderDeviceCheck') && js.includes("id:'device'"));
  assert.ok(html.includes('id="login-shop-code"') && /id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(!html.split('id="login-modal"')[1].split('</nav>')[0].includes('1234'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run101 renewal centre: admin urgent filter, WhatsApp, receipts, clean login kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const admin=fs.readFileSync(path.join(__dirname,'..','membership-admin.html'),'utf8');
  assert.ok(admin.includes('id="renewal-filter"') && admin.includes('id="renewal-summary"'));
  assert.ok(admin.includes('id="payments-wrap"') && admin.includes('renewalWhatsAppText'));
  assert.ok(html.includes('membership.js?v=11') && html.includes('app.js?v=175'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});

test('run102 bulk stock count: sheet, parse, variance, clean login kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const products=[
    {id:'p1',barcode:'111',nameBn:'চাল',nameEn:'Rice',stock:10,cost:50,price:60},
    {id:'p2',barcode:'222',nameBn:'ডাল',nameEn:'Dal',stock:5,cost:80,price:100},
    {id:'p3',barcode:'333',nameBn:'শাড়ি',nameEn:'Saree',stock:4,cost:500,price:900,
     variants:[{labelBn:'লাল',barcode:'333R',stock:4}]},
    {id:'p4',barcode:'444',nameBn:'তেল',nameEn:'Oil',stock:7,cost:120,price:150}];
  const sheet=L.bulkCountSheetCsv(products);
  assert.ok(sheet.startsWith('barcode,name_bn,name_en,system_stock,counted_qty'));
  assert.ok(sheet.includes('111,চাল,Rice,10,'));
  const before=JSON.stringify(products);
  const r=L.parseBulkCount('barcode,name_bn,name_en,system_stock,counted_qty\n'+
    '111,চাল,Rice,10,8\n222,ডাল,Dal,5,5\n333,শাড়ি,Saree,4,3\n444,তেল,Oil,7,9',products);
  assert.strictEqual(r.ok,true); assert.strictEqual(r.summary.counted,4);
  assert.strictEqual(r.summary.matched,1); assert.strictEqual(r.summary.short,1);
  assert.strictEqual(r.summary.over,1); assert.strictEqual(r.summary.skippedVariants,1);
  assert.strictEqual(r.summary.loss,100); assert.strictEqual(r.summary.gain,240);
  assert.strictEqual(JSON.stringify(products),before); // pure
  const simple=L.parseBulkCount('111,১০\n999,2\n222,x\n111,3',products);
  assert.strictEqual(simple.ok,false); assert.strictEqual(simple.errors.length,3);
  assert.strictEqual(simple.rows[0].countedQty,10); // Bangla digits
  assert.strictEqual(L.parseBulkCount('',products).rows.length,0);
  assert.ok(html.includes('id="bulk-count-input"') && html.includes('id="bulk-count-apply"'));
  assert.ok(js.includes('applyBulkCount') && js.includes("id:'bulk-count'"));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run103 supplier WhatsApp order: edited qty, phone, due, clean login kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const group={supplierId:'S01',supplierName:'Dhaka Wholesale',lines:[
    {productId:'p1',nameBn:'চাল',nameEn:'Rice',unit:'kg',suggested:50,cost:60},
    {productId:'p2',nameBn:'ডাল',nameEn:'Dal',unit:'kg',suggested:10,cost:80}]};
  const before=JSON.stringify(group);
  const m=L.supplierOrderMessage(group,
    {name:'Dhaka Wholesale',phone:'01755-000011',due:24500},
    {shopName:'আল-মদিনা',shopNameEn:'Al-Madina',address:'Mirpur 10'},
    {date:'2026-12-27',qtyByProduct:{p1:40,p2:0}});
  assert.strictEqual(m.ok,true); assert.strictEqual(m.lines.length,1);
  assert.strictEqual(m.estCost,2400); assert.strictEqual(m.phone,'8801755000011');
  assert.ok(m.textBn.includes('চাল × 40') && m.textBn.includes('আগের Due'));
  assert.ok(m.textEn.includes('Rice × 40 kg') && m.textEn.includes('Previous due'));
  assert.ok(m.whatsappUrlBn.startsWith('https://wa.me/8801755000011?text='));
  assert.strictEqual(JSON.stringify(group),before); // pure
  const noPhone=L.supplierOrderMessage(group,{name:'X',phone:'123',due:0},{},{});
  assert.ok(noPhone.whatsappUrlEn.startsWith('https://wa.me/?text='));
  assert.strictEqual(L.supplierOrderMessage({lines:[]},{},{},{}).ok,false);
  assert.ok(js.includes('sendSupplierOrder') && js.includes("id:'supplier-order'"));
  assert.ok(js.includes('data-reorder-wa') && js.includes('data-reorder-copy'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});

test('run104 demo pilot polish: supplier backfill + saree demo, real shop untouched', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sup=[{id:'S01'},{id:'S02'},{id:'S03'}];
  const old=[{id:'P01',category:'চাল ও ডাল',supplierId:''},
    {id:'P09',category:'দুধ ও ডিম',supplierId:''},
    {id:'P19',category:'পরিষ্কার',supplierId:'S01'},
    {id:'X1',category:'চাল ও ডাল',supplierId:''}];
  const before=JSON.stringify(old);
  const r=L.ensureDemoPilotData(old,sup,{membershipMode:'demo',shopCode:'DEMO'});
  assert.strictEqual(r.backfilled,2); assert.strictEqual(r.addedSaree,true);
  assert.strictEqual(r.products[0].supplierId,'S01');
  assert.strictEqual(r.products[1].supplierId,'S03');
  assert.strictEqual(r.products[2].supplierId,'S01'); // never overwrite
  assert.strictEqual(r.products[3].supplierId,'');    // non-seed untouched
  const saree=r.products.find(p=>p.id==='P30');
  assert.strictEqual(saree.variants.length,4);
  assert.strictEqual(saree.stock,14);
  assert.strictEqual(saree.stock,L.variantStockTotal(saree.variants));
  assert.strictEqual(saree.variants[3].stock,0); // black sold out
  assert.strictEqual(JSON.stringify(old),before); // pure
  const again=L.ensureDemoPilotData(r.products,sup,{membershipMode:'demo'});
  assert.strictEqual(again.changed,0); // idempotent
  const real=L.ensureDemoPilotData(old,sup,{membershipMode:'real',shopCode:'SHOP1'});
  assert.strictEqual(real.changed,0); assert.strictEqual(real.products,old);
  const noSup=L.ensureDemoPilotData(old,[],{membershipMode:'demo'});
  assert.strictEqual(noSup.changed,0);
  assert.strictEqual(L.demoSupplierIdForCategory('শাড়ি ও পোশাক'),'S02');
  assert.ok(js.includes('ensureDemoPilotData(state.products'));
  assert.ok(js.includes('products.push(demoSareeProduct())'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run105 support report: whitelist only, no PIN/customer/sales, clean login kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const r=L.supportIssueMessage({category:'printer',issue:'মেমো অর্ধেক কেটে যায়',
    shopName:'আল-মদিনা',shopNameEn:'Al-Madina',mode:'demo',appVersion:'v114',
    when:'2026-12-27 09:00',online:true,screenW:390,standalone:false,
    pin:'1234',customerPhone:'01700000000',salesTotal:99999});
  assert.strictEqual(r.ok,true); assert.strictEqual(r.category,'printer');
  assert.ok(r.textBn.includes('প্রিন্টার') && r.textBn.includes('মেমো অর্ধেক'));
  assert.ok(r.textEn.includes('Printer') && r.textEn.includes('390px'));
  assert.ok(!r.textBn.includes('1234') && !r.textEn.includes('01700000000'));
  assert.ok(!r.textBn.includes('99999') && !r.textEn.includes('99999'));
  assert.ok(r.whatsappUrlBn.startsWith('https://wa.me/?text='));
  assert.strictEqual(L.supportIssueMessage({issue:'  '}).ok,false);
  assert.strictEqual(L.supportIssueMessage({category:'bogus',issue:'x'}).category,'other');
  assert.strictEqual(L.supportIssueMessage({issue:'x'.repeat(600)}).textEn.length<900,true);
  assert.ok(html.includes('id="support-panel"') && html.includes('id="support-issue"'));
  assert.ok(js.includes('sendSupportReport') && js.includes("id:'support'"));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run106 backend-only setup/plan + expired blank page WhatsApp renew', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  // client Settings: no Apps Script/setup fields, no plan selection
  for(const gone of ['id="set-sheet"','id="set-branch-token"','id="plan-panel"','id="plan-tier"',
    'id="membership-panel"','id="mem-api-url"','id="mem-mode"','Apps Script'])
    assert.ok(!html.includes(gone), gone+' must be hidden from client');
  // backend values preserved, not wiped by settings save
  assert.ok(js.includes('sheetUrl preserved: backend-configured'));
  assert.ok(js.includes('branchToken preserved: backend-configured'));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  // expired blank page in html with exact line + WhatsApp number
  assert.ok(html.includes('id="subscription-expired"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  const v=L.subscriptionExpiredView({code:'expired'},{shopName:'আল-মদিনা',shopCode:'DHK-001'});
  assert.strictEqual(v.show,true);
  assert.strictEqual(v.textBn,'আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন');
  assert.ok(v.whatsappBn.startsWith('https://wa.me/8801323579979?text='));
  assert.ok(decodeURIComponent(v.whatsappBn).includes('DHK-001'));
  assert.strictEqual(L.subscriptionExpiredView({code:'suspended'},{}).show,true);
  assert.strictEqual(L.subscriptionExpiredView({code:'none'},{}).show,true);
  assert.strictEqual(L.subscriptionExpiredView({code:'active'},{}).show,false);
  assert.strictEqual(L.subscriptionExpiredView({code:'grace'},{}).show,false);
  assert.strictEqual(L.subscriptionExpiredView(null,null).show,false);
  assert.ok(js.includes('renderSubscriptionExpired'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});

test('run108 expiry markdown: tiers capped at cost, expired=writeoff, urgent kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const products=[
    {id:'A',nameBn:'দুধ',nameEn:'Milk',barcode:'1',price:100,cost:80,unit:'pcs',
     batches:[{id:'A1',qty:10,expiry:'2026-12-29',cost:80}]},
    {id:'B',nameBn:'রুটি',nameEn:'Bread',barcode:'2',price:60,cost:48,unit:'pcs',
     batches:[{id:'B1',qty:5,expiry:'2026-12-25',cost:48},{id:'B2',qty:4,expiry:'2027-01-20',cost:48}]},
    {id:'C',nameBn:'চাল',nameEn:'Rice',barcode:'3',price:500,cost:420,unit:'pcs',
     batches:[{id:'C1',qty:2,expiry:'2027-06-01',cost:420},{id:'C2',qty:0,expiry:'2026-12-28',cost:420}]}
  ];
  const before=JSON.stringify(products);
  const r=L.expiryMarkdownPlan(products,'2026-12-27');
  assert.strictEqual(JSON.stringify(products),before); // pure
  assert.strictEqual(r.rows.length,3); // far + empty batches excluded
  assert.strictEqual(r.rows[0].action,'writeoff'); // expired first
  assert.strictEqual(r.rows[0].suggestedPrice,0);
  const milk=r.rows.find(x=>x.productId==='A');
  assert.strictEqual(milk.daysLeft,2); assert.strictEqual(milk.tierPct,40);
  assert.strictEqual(milk.discountPct,20); // capped: never below cost 80
  assert.strictEqual(milk.capped,true); assert.strictEqual(milk.suggestedPrice,80);
  assert.strictEqual(milk.atRisk,800); assert.strictEqual(milk.recovery,800);
  const bread=r.rows.find(x=>x.batchId==='B2');
  assert.strictEqual(bread.discountPct,10); assert.strictEqual(bread.suggestedPrice,54);
  assert.strictEqual(r.summary.expiredBatches,1);
  assert.strictEqual(r.summary.atRisk,800+240+192);
  assert.strictEqual(r.summary.recovery,800+216);
  assert.ok(r.textBn.includes('মেয়াদ ছাড়') && r.textBn.includes('বাদ দিন'));
  assert.ok(r.textEn.includes('Expiry markdown') && r.textEn.includes('write off'));
  assert.ok(r.whatsappUrlBn.startsWith('https://wa.me/?text='));
  assert.strictEqual(L.expiryMarkdownPlan([], '2026-12-27').rows.length,0);
  assert.ok(html.includes('id="expiry-markdown-box"') && html.includes('id="expiry-markdown-copy"'));
  assert.ok(js.includes('renderExpiryMarkdown') && js.includes("id:'expiry-markdown'"));
  // urgent run106 still intact
  assert.ok(!html.includes('Apps Script') && !html.includes('id="plan-panel"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.ok(fs.existsSync(path.join(__dirname,'..','membership-admin.html')));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});

test('run109 customer demand log: grouping, value, resolve, urgent kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const a=L.makeLostSale({name:' কোকা-কোলা  ২ লিটার ',qty:2,estPrice:140,reason:'not_stocked',date:'2026-12-26',by:'Cashier'},1,'MAIN');
  assert.strictEqual(a.ok,true); assert.strictEqual(a.record.id,'DMND-MAIN-000001');
  assert.strictEqual(a.record.estValue,280); assert.strictEqual(a.record.status,'open');
  const b=L.makeLostSale({name:'কোকা-কোলা ২ লিটার',qty:1,estPrice:140,date:'2026-12-27'},2,'MAIN');
  const c=L.makeLostSale({name:'ডায়াপার M',qty:1,reason:'bogus',date:'2026-12-27'},3,'MAIN');
  assert.strictEqual(c.record.reason,'not_stocked'); assert.strictEqual(c.record.estValue,null);
  assert.strictEqual(L.makeLostSale({name:'  ',qty:1},4).ok,false);
  assert.strictEqual(L.makeLostSale({name:'x',qty:0},4).ok,false);
  assert.strictEqual(L.makeLostSale({name:'x',qty:1,estPrice:-5},4).ok,false);
  const list=[a.record,b.record,c.record];
  const before=JSON.stringify(list);
  const s=L.summarizeLostSales(list,'2026-12-27');
  assert.strictEqual(JSON.stringify(list),before); // pure
  assert.strictEqual(s.open,3); assert.strictEqual(s.todayCount,2);
  assert.strictEqual(s.rows[0].requests,2); assert.strictEqual(s.rows[0].qty,3);
  assert.strictEqual(s.rows[0].estValue,420); assert.strictEqual(s.openValue,420);
  assert.ok(s.textBn.includes('কাস্টমার চেয়েছে') && s.textBn.includes('420'));
  assert.ok(s.textEn.includes('Customers asked'));
  assert.ok(s.whatsappUrlBn.startsWith('https://wa.me/?text='));
  const r=L.resolveLostSaleGroup(list,s.rows[0].key,'Owner','2026-12-27T10:00:00Z');
  assert.strictEqual(r.resolved,2);
  assert.strictEqual(JSON.stringify(list),before); // history untouched
  const s2=L.summarizeLostSales(r.list,'2026-12-27');
  assert.strictEqual(s2.open,1); assert.strictEqual(s2.resolved,2);
  assert.strictEqual(L.summarizeLostSales([],'2026-12-27').rows.length,0);
  assert.ok(html.includes('id="demand-panel"') && html.includes('data-invpanel="demand"'));
  assert.ok(html.includes('id="demand-add"') && html.includes('id="demand-box"'));
  assert.ok(js.includes('renderLostSales') && js.includes("id:'customer-demand'"));
  assert.ok(js.includes('pos-demand-log'));
  // urgent run106 still intact
  assert.ok(!html.includes('Apps Script') && !html.includes('id="plan-panel"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(/id="login-shop-code"[^>]*placeholder="" /.test(html) || /id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run110 budget buying plan: urgent first, packs fit, urgent kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const rows=[
    {productId:'P3',nameBn:'কম মাল',nameEn:'Low item',status:'low',daysCover:5,suggested:10,cost:100,packSize:1,estCost:1000,onHand:5,unit:'pcs'},
    {productId:'P1',nameBn:'শেষ মাল',nameEn:'Out item',status:'out',daysCover:0,suggested:12,cost:50,packSize:6,estCost:600,onHand:0,unit:'pcs'},
    {productId:'P2',nameBn:'জরুরি মাল',nameEn:'Critical item',status:'critical',daysCover:1,suggested:10,cost:80,packSize:5,estCost:800,onHand:2,unit:'pcs'},
    {productId:'P4',nameBn:'ঠিক আছে',nameEn:'Fine item',status:'ok',daysCover:30,suggested:0,cost:10,packSize:1,estCost:0,onHand:50,unit:'pcs'}];
  const before=JSON.stringify(rows);
  const r=L.budgetBuyPlan(rows,1000);
  assert.strictEqual(JSON.stringify(rows),before); // pure
  assert.strictEqual(r.lines[0].productId,'P1'); // out first, full 600
  assert.strictEqual(r.lines[0].full,true);
  assert.strictEqual(r.lines[1].productId,'P2'); // then critical, 1 pack of 5 = 400 fits
  assert.strictEqual(r.lines[1].buyQty,5); assert.strictEqual(r.lines[1].full,false);
  assert.strictEqual(r.summary.planned,1000); assert.strictEqual(r.summary.leftover,0);
  assert.strictEqual(r.summary.totalNeed,2400); assert.strictEqual(r.summary.shortBy,1400);
  assert.strictEqual(r.skipped.length,1); assert.strictEqual(r.skipped[0].productId,'P3');
  assert.ok(r.textBn.includes('টাকা অনুযায়ী কেনার তালিকা') && r.textBn.includes('টাকায় ধরেনি'));
  assert.ok(r.textEn.includes('Budget buying list') && r.textEn.includes('Did not fit'));
  assert.ok(r.whatsappUrlBn.startsWith('https://wa.me/?text='));
  const all=L.budgetBuyPlan(rows,99999);
  assert.strictEqual(all.lines.length,3); assert.strictEqual(all.skipped.length,0);
  assert.strictEqual(all.summary.planned,2400);
  const none=L.budgetBuyPlan(rows,0);
  assert.strictEqual(none.lines.length,0); assert.strictEqual(none.summary.planned,0);
  assert.strictEqual(L.budgetBuyPlan([],5000).lines.length,0);
  assert.ok(html.includes('id="budget-buy-amount"') && html.includes('id="budget-buy-box"'));
  assert.ok(html.includes('id="budget-buy-copy"') && html.includes('id="budget-buy-wa"'));
  assert.ok(js.includes('renderBudgetBuy') && js.includes("id:'budget-buy'"));
  // urgent run106 still intact
  assert.ok(!html.includes('Apps Script') && !html.includes('id="plan-panel"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});

test('run111 shareable price list: in-stock, grouped, no cost, urgent kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const products=[
    {id:'P1',nameBn:'চাল ৫ কেজি',nameEn:'Rice 5kg',category:'চাল ও আটা',cost:310,price:350,stock:20,unit:'packet'},
    {id:'P2',nameBn:'ডাল',nameEn:'Lentil',category:'ডাল',cost:95,price:120,stock:0,unit:'kg'},
    {id:'P3',nameBn:'শাড়ি',nameEn:'Saree',category:'শাড়ি ও পোশাক',cost:980,price:1450,stock:11,unit:'pcs',
     variants:[{id:'P3-V1',labelBn:'লাল',labelEn:'Red',barcode:'1',stock:5,price:0},
               {id:'P3-V2',labelBn:'সবুজ',labelEn:'Green',barcode:'2',stock:6,price:1550},
               {id:'P3-V3',labelBn:'কালো',labelEn:'Black',barcode:'3',stock:0,price:0}]},
    {id:'P4',nameBn:'দাম নেই',nameEn:'No price',category:'অন্যান্য',cost:10,price:0,stock:5,unit:'pcs'}];
  const before=JSON.stringify(products);
  const r=L.priceListShare(products,{shopNameBn:'টেস্ট দোকান',shopNameEn:'Test Shop',date:'2026-12-27'});
  assert.strictEqual(JSON.stringify(products),before);
  assert.strictEqual(r.shown,2); // out-of-stock + priceless excluded
  assert.ok(r.textBn.includes('টেস্ট দোকান') && r.textBn.includes('চাল ৫ কেজি — ৳350'));
  assert.ok(r.textBn.includes('লাল ৳1450') && r.textBn.includes('সবুজ ৳1550'));
  assert.ok(!r.textBn.includes('কালো') && !r.textBn.includes('ডাল'));
  assert.ok(!r.textBn.includes('310') && !r.textBn.includes('980')); // cost never shared
  assert.ok(r.textEn.includes("today's price list") && r.textEn.includes('Rice 5kg'));
  assert.ok(r.whatsappUrlBn.startsWith('https://wa.me/?text='));
  const all=L.priceListShare(products,{includeOut:true});
  assert.strictEqual(all.shown,3); assert.ok(all.textBn.includes('স্টক শেষ'));
  assert.strictEqual(L.priceListShare([],{}).shown,0);
  assert.ok(html.includes('id="pricelist-panel"') && html.includes('data-invpanel="pricelist"'));
  assert.ok(html.includes('id="pricelist-copy"') && html.includes('id="pricelist-wa"') && html.includes('id="pricelist-box"'));
  assert.ok(js.includes('renderPriceList') && js.includes("id:'price-list'"));
  assert.ok(!html.includes('Apps Script') && !html.includes('id="plan-panel"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});



test('run112 bought-together pairs: same-bill pairs, share, urgent kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const products=[
    {id:'P1',nameBn:'চা পাতা',nameEn:'Tea leaf'},{id:'P2',nameBn:'বিস্কুট',nameEn:'Biscuit'},
    {id:'P3',nameBn:'চাল',nameEn:'Rice'},{id:'P4',nameBn:'ডাল',nameEn:'Lentil'}];
  const sales=[
    {date:'2026-12-20',total:300,items:[{productId:'P1',qty:1,price:120},{productId:'P2',qty:2,price:60},{productId:'P2',qty:1,price:60}]},
    {date:'2026-12-22',total:200,items:[{productId:'P2',qty:1,price:60},{productId:'P1',qty:1,price:120}]},
    {date:'2026-12-23',total:500,items:[{productId:'P3',qty:1,price:350},{productId:'P4',qty:1,price:120}]},
    {date:'2026-12-24',total:120,items:[{productId:'P1',qty:1,price:120}]},
    {date:'2026-12-25',quotation:true,total:999,items:[{productId:'P3',qty:1},{productId:'P4',qty:1}]},
    {date:'2026-01-01',total:999,items:[{productId:'P3',qty:1},{productId:'P4',qty:1}]}];
  const before=JSON.stringify(sales);
  const r=L.boughtTogether(sales,products,{today:'2026-12-27'});
  assert.strictEqual(JSON.stringify(sales),before);
  assert.strictEqual(r.bills,4); assert.strictEqual(r.multiBills,3);
  assert.strictEqual(r.rows.length,1); // rice+lentil once in window -> below minPair 2
  assert.strictEqual(r.rows[0].count,2); // duplicate line in one bill counts once
  assert.strictEqual(r.rows[0].sharePct,100); // biscuit in 2 bills, both with tea
  assert.strictEqual(r.rows[0].avgBill,250);
  assert.ok(r.textBn.includes('চা পাতা + বিস্কুট') && r.textBn.includes('২')===false);
  assert.ok(r.textEn.includes('Tea leaf + Biscuit') && r.textEn.includes('2 bills together'));
  assert.ok(r.whatsappUrlBn.startsWith('https://wa.me/?text='));
  assert.strictEqual(L.boughtTogether([],products,{today:'2026-12-27'}).rows.length,0);
  assert.ok(html.includes('id="pairs-panel"') && html.includes('data-invpanel="pairs"'));
  assert.ok(html.includes('id="pairs-copy"') && html.includes('id="pairs-wa"') && html.includes('id="pairs-box"'));
  assert.ok(js.includes('renderPairs') && js.includes("id:'bought-together'"));
  assert.ok(!html.includes('Apps Script') && !html.includes('id="plan-panel"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run113 shelf price cards: range, small-unit price, urgent kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const products=[
    {id:'P1',nameBn:'চাল',nameEn:'Rice',category:'চাল',cost:55,price:70,stock:20,unit:'kg'},
    {id:'P2',nameBn:'তেল',nameEn:'Oil',category:'তেল',cost:150,price:180,stock:5,unit:'litre'},
    {id:'P3',nameBn:'শাড়ি',nameEn:'Saree',category:'শাড়ি',cost:980,price:1450,stock:14,unit:'pcs',
     variants:[{id:'P3-V1',labelBn:'লাল',labelEn:'Red',stock:5,price:0},
               {id:'P3-V2',labelBn:'সবুজ',labelEn:'Green',stock:3,price:1550},
               {id:'P3-V3',labelBn:'কালো',labelEn:'Black',stock:0,price:9999}]},
    {id:'P4',nameBn:'ডাল',nameEn:'Lentil',category:'ডাল',cost:100,price:130,stock:0,unit:'kg'}];
  const before=JSON.stringify(products);
  const r=L.shelfPriceCards(products,{perPage:12});
  assert.strictEqual(JSON.stringify(products),before);
  assert.strictEqual(r.total,3); assert.strictEqual(r.pages,1); // out-of-stock excluded
  const rice=r.rows.find(x=>x.productId==='P1');
  assert.strictEqual(rice.small.price,7); // 70/kg -> 100g = 7
  const oil=r.rows.find(x=>x.productId==='P2');
  assert.strictEqual(oil.small.price,45); // 180/litre -> 250ml = 45
  const saree=r.rows.find(x=>x.productId==='P3');
  assert.strictEqual(saree.price,1450); assert.strictEqual(saree.priceMax,1550);
  assert.strictEqual(saree.hasRange,true); // out-of-stock 9999 variant ignored
  assert.ok(!r.textBn.includes('980') && !r.textBn.includes('9999')); // cost never on card
  assert.ok(r.textEn.includes('Rice') && r.textBn.includes('১০০ গ্রাম'));
  assert.strictEqual(L.shelfPriceCards(products,{includeOut:true,perPage:8}).total,4);
  assert.strictEqual(L.shelfPriceCards(products,{perPage:99}).perPage,12);
  assert.strictEqual(L.shelfPriceCards([],{}).pages,0);
  assert.ok(html.includes('id="pricetag-panel"') && html.includes('data-invpanel="pricetag"'));
  assert.ok(html.includes('id="pricetag-print"') && html.includes('id="pricetag-box"'));
  assert.ok(js.includes('renderPriceTags') && js.includes("id:'shelf-price-cards'"));
  assert.ok(!html.includes('Apps Script') && !html.includes('id="plan-panel"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run114 margin guard: loss first, suggested rounds up to 5, urgent kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  const products=[
    {id:'P1',nameBn:'কম লাভ',nameEn:'Low margin',category:'স্ন্যাকস',cost:95,price:100,stock:20,unit:'pcs'},
    {id:'P2',nameBn:'লোকসান',nameEn:'Loss maker',category:'স্ন্যাকস',cost:110,price:100,stock:10,unit:'pcs'},
    {id:'P3',nameBn:'ভালো লাভ',nameEn:'Healthy',category:'স্ন্যাকস',cost:50,price:100,stock:5,unit:'pcs'},
    {id:'P4',nameBn:'ঠিক লক্ষ্যে',nameEn:'On target',category:'স্ন্যাকস',cost:90,price:100,stock:3,unit:'pcs'},
    {id:'P5',nameBn:'খরচ নেই',nameEn:'No cost',category:'স্ন্যাকস',cost:0,price:100,stock:3,unit:'pcs'}];
  const before=JSON.stringify(products);
  const r=L.marginGuardPlan(products,{targetPct:10});
  assert.strictEqual(JSON.stringify(products),before); // input not mutated
  assert.strictEqual(r.summary.count,2); // healthy + on-target + no-cost excluded
  assert.strictEqual(r.summary.lossCount,1);
  assert.strictEqual(r.rows[0].productId,'P2'); // loss-making first
  assert.strictEqual(r.rows[0].lossMaking,true);
  assert.strictEqual(r.rows[0].marginPct,-10);
  assert.strictEqual(r.rows[0].suggestedPrice,125); // 110/0.9=122.2 -> up to 125
  assert.strictEqual(r.rows[1].suggestedPrice,110); // 95/0.9=105.6 -> up to 110
  assert.strictEqual(r.rows[1].extraPerUnit,10);
  assert.strictEqual(r.rows[1].extraOnStock,200);
  assert.strictEqual(r.summary.extraOnStock,450);
  assert.strictEqual(r.summary.stockCostValue,3000);
  assert.ok(r.textBn.includes('৳125') && r.textEn.includes('suggested ৳110'));
  assert.ok(r.textBn.includes('price control') && r.textEn.includes('price control'));
  assert.ok(r.whatsappUrlBn.startsWith('https://wa.me/?text='));
  assert.strictEqual(L.marginGuardPlan(products,{}).summary.targetPct,10); // default
  assert.strictEqual(L.marginGuardPlan(products,{targetPct:999}).summary.targetPct,60); // clamp
  assert.strictEqual(L.marginGuardPlan(products,{targetPct:0}).summary.targetPct,1); // clamp
  assert.strictEqual(L.marginGuardPlan([],{}).summary.count,0);
  assert.ok(html.includes('id="margin-panel"') && html.includes('data-invpanel="margin"'));
  assert.ok(html.includes('id="margin-target"') && html.includes('id="margin-copy"') &&
    html.includes('id="margin-wa"') && html.includes('id="margin-box"'));
  assert.ok(js.includes('renderMarginGuard') && js.includes("id:'margin-guard'") &&
    js.includes('marginGuardPlan:marginGuardPlan'));
  assert.ok(!html.includes('Apps Script') && !html.includes('id="plan-panel"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(/id="login-shop-code"[^>]*placeholder=""/.test(html));
  assert.ok(html.includes('app.js?v=175') && sw.includes('supershop-pos-v177') &&
    sw.includes('app.js?v=175') && js.includes("appVersion:'v175'"));
  assert.ok(html.includes('id="auto-sync-toggle"') && !/id="auto-sync-toggle"[^>]*checked/.test(html));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
  assert.ok(L.helpSearch(L.HELP_TOPICS,'লোকসান').some(t=>t.id==='margin-guard'));
});

test('real shop code verifies from fresh demo device (DHK-8186 regression)', () => {
  const fs=require('fs'),path=require('path');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  assert.ok(js.includes('DEFAULT_MEMBERSHIP_API_URL'));
  assert.ok(/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec/.test(js));
  assert.ok(js.includes("if(!code||code==='DEMO')"));
  assert.ok(!js.includes("code!==M.normalizeShopCode(state.settings.shopCode||'DEMO')"));
  assert.ok(js.includes("state.settings.membershipMode='real';state.settings.shopCode=code;"));
  assert.ok(js.includes("membershipVerified.shopCode!=='DEMO'"));
  assert.ok(html.includes('app.js?v=175'));
  assert.ok(!html.includes('id="mem-api-url"')); /* setup stays backend-only */
});


test('run115 money pressure: supplier+bills vs baki, cheques memo, urgent kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  const data={
    suppliers:[{id:'S1',name:'ঢাকা হোলসেল',due:24500},{id:'S2',name:'Fresh',due:0}],
    recurringExpenses:[
      {id:'R1',head:'rent',amount:15000,payee:'দোকান মালিক',dueDay:1,active:true},
      {id:'R2',head:'salary',amount:18000,payee:'স্টাফ বেতন',dueDay:5,active:true},
      {id:'R3',head:'utilities',amount:3500,payee:'বিদ্যুৎ',dueDay:25,active:true}],
    expenses:[{id:'E1',recurringId:'R2',date:'2026-12-05',amount:18000,voided:false}],
    customers:[{id:'C1',name:'রহিম',phone:'01711000001',balance:5000,limit:10000,
      ledger:[{date:'2026-11-01',type:'baki',amount:5000}]}],
    cheques:[{direction:'in',amount:7000,status:'pending',chequeDate:'2026-12-30'},
      {direction:'out',amount:9000,status:'pending',chequeDate:'2026-12-29'},
      {direction:'out',amount:1111,status:'settled',chequeDate:'2026-12-29'}]};
  const before=JSON.stringify(data);
  const r=L.moneyPressurePlan(data,'2026-12-27',14);
  assert.strictEqual(JSON.stringify(data),before);
  assert.strictEqual(r.summary.until,'2027-01-10');
  // rent overdue (Dec 1) + supplier now + Jan rent (Jan 1) + Jan salary (Jan 5);
  // Dec salary paid, electricity Dec 25 overdue too
  assert.strictEqual(r.summary.supplierDue,24500);
  assert.strictEqual(r.summary.billsDue,15000+3500+15000+18000);
  assert.strictEqual(r.summary.payHorizon,24500+51500);
  assert.strictEqual(r.rows[0].when,'overdue');
  assert.strictEqual(r.summary.bakiTotal,5000);
  assert.strictEqual(r.summary.bakiOverdueCount,1);
  assert.strictEqual(r.summary.chequeInMemo,7000);
  assert.strictEqual(r.summary.chequeOutMemo,9000); // settled excluded, memo only
  assert.strictEqual(r.summary.gapAfterBaki,r.summary.payHorizon-5000);
  assert.ok(r.textBn.includes('টাকার চাপ') && r.textEn.includes('Money pressure'));
  assert.ok(r.whatsappUrlBn.startsWith('https://wa.me/?text='));
  assert.strictEqual(L.moneyPressurePlan({},'2026-12-27',14).summary.count,0);
  assert.ok(js.includes('moneyPressurePlan:moneyPressurePlan') &&
    js.includes("id:'money-pressure'") && js.includes('money-pressure-copy'));
  assert.ok(!html.includes('Apps Script') && !html.includes('id="plan-panel"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(html.includes('app.js?v=175') && sw.includes('supershop-pos-v177'));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
  assert.ok(L.helpSearch(L.HELP_TOPICS,'টাকার চাপ').some(t=>t.id==='money-pressure'));
});

test('run116 supplier price watch: cheapest, rise, switch saving, urgent kept', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  const products=[
    {id:'P1',nameBn:'চাল',nameEn:'Rice',unit:'kg',stock:40,cost:62,supplierId:'S1'},
    {id:'P2',nameBn:'তেল',nameEn:'Oil',unit:'litre',stock:10,cost:180,supplierId:'S2'}];
  const suppliers=[{id:'S1',name:'করিম ট্রেডার্স'},{id:'S2',name:'রহিম এন্টারপ্রাইজ'}];
  const purchases=[
    {date:'2026-12-20',supplierId:'S1',supplierName:'করিম ট্রেডার্স',productId:'P1',qty:50,cost:62},
    {date:'2026-12-01',supplierId:'S1',supplierName:'করিম ট্রেডার্স',productId:'P1',qty:50,cost:58},
    {date:'2026-12-18',supplierId:'S2',supplierName:'রহিম এন্টারপ্রাইজ',productId:'P1',qty:50,cost:57},
    {date:'2026-12-15',supplierId:'S2',supplierName:'রহিম এন্টারপ্রাইজ',productId:'P2',qty:20,cost:180},
    {date:'2026-12-15',supplierId:'S2',supplierName:'রহিম এন্টারপ্রাইজ',productId:'PX',qty:1,cost:0}];
  const before=JSON.stringify({purchases,products,suppliers});
  const r=L.supplierPriceWatch(purchases,products,suppliers);
  assert.strictEqual(JSON.stringify({purchases,products,suppliers}),before);
  assert.strictEqual(r.summary.products,2); // zero-cost row ignored
  const rice=r.rows[0];
  assert.strictEqual(rice.productId,'P1'); // switch saving sorts first
  assert.strictEqual(rice.cheapest.supplierId,'S2');
  assert.strictEqual(rice.cheapest.latestCost,57);
  assert.strictEqual(rice.dearest.latestCost,62);
  assert.strictEqual(rice.switchSavingPerUnit,5);
  assert.strictEqual(rice.switchSavingOnStock,200);
  assert.strictEqual(rice.maxRisePct,6.9); // 58 -> 62
  assert.strictEqual(r.summary.switchCount,1);
  assert.strictEqual(r.summary.risenCount,1);
  assert.strictEqual(r.summary.multiSupplier,1);
  assert.ok(r.textBn.includes('সাপ্লায়ারের দাম নজর') && r.textEn.includes('Supplier price watch'));
  assert.ok(r.whatsappUrlBn.startsWith('https://wa.me/?text='));
  assert.strictEqual(L.supplierPriceWatch([],[],[]).summary.products,0);
  assert.ok(html.includes('id="supplier-watch-panel"') && html.includes('id="supplier-watch-box"'));
  assert.ok(js.includes('supplierPriceWatch:supplierPriceWatch') &&
    js.includes("id:'supplier-price-watch'") && js.includes('supplier-watch-copy'));
  assert.ok(!html.includes('Apps Script') && !html.includes('id="plan-panel"'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(html.includes('app.js?v=175') && sw.includes('supershop-pos-v177'));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
  assert.ok(L.helpSearch(L.HELP_TOPICS,'সাপ্লায়ার দাম').some(t=>t.id==='supplier-price-watch'));
});

/* Launch 2026-12-27: checkout payment modal scroll */
{
  const fs=require('fs'),path=require('path');
  const idx=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  assert.ok(idx.includes('class="pay-scroll"')&&idx.includes('pay-actions'),'checkout scroll wrapper + sticky actions');
  assert.ok(css.includes('.pay-scroll{flex:1 1 auto;min-height:0;overflow-y:auto'),'payment options scroll vertically');
  assert.ok(css.includes('.pay-box{display:flex;flex-direction:column;max-height:calc(100dvh'),'pay box bounded height');
  assert.ok(css.includes('.pay-box>.pay-actions{flex:0 0 auto;position:sticky;bottom:0'),'checkout buttons sticky bottom');
}

test('run117 simplify 1/3: single-language headings, duplicate POS labels gone, beautify, urgent kept', () => {
  const fs = require('fs'), path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  // No bilingual "BN / EN" panel headings left (POS brand + data-bn spans excluded)
  const heads = [...html.matchAll(/<h[123][^>]*>([^<]+)<\/h[123]>/g)].map(m => m[1].trim());
  const mixed = heads.filter(t => /[A-Za-z]{3,}/.test(t) && /[\u0980-\u09FF]/.test(t) && t !== 'POS / বিক্রি' && t !== 'কাস্টমার / Due');
  assert.deepStrictEqual(mixed, []);
  assert.ok(html.includes('data-bn="🧮 স্টক গণনা ও বাদ দেওয়া" data-en="🧮 Stock count &amp; write-off"'));
  assert.ok(html.includes('data-bn="ব্যাকআপ ও রিস্টোর" data-en="Backup &amp; restore"'));
  assert.ok(html.includes('data-bn="গত ৭ দিনের বিক্রি (৳)"'));
  // Duplicate POS labels removed, controls kept
  assert.ok(!html.includes('pos-customer-label'));
  assert.ok(!html.includes('data-i18n="returns"'));
  assert.ok(html.includes('id="pos-customer"') && html.includes('id="return-invoice"') && html.includes('id="coupon-code"'));
  assert.ok(html.includes('data-bn="ছাড় %" data-en="Discount %"'));
  assert.ok(app.includes("returns:'ফেরত'") && !app.includes("returns:'ফেরত / Return'"));
  // Beautify markers + reduced motion
  assert.ok(css.includes('Run117 simplify/beautify 1 of 3'));
  assert.ok(css.includes('@media (prefers-reduced-motion:reduce)'));
  assert.ok(css.includes('.table tbody tr:hover'));
  // Versions + urgent run106 kept, nothing removed
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177'));
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(!html.includes('Apps Script'));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});

test('run118 simplify 2/3: one-language form labels/buttons/options, beautify, urgent kept', () => {
  const fs = require('fs'), path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  // Converted labels show one language at a time
  assert.ok(html.includes('data-bn="একক" data-en="Unit"'));
  assert.ok(html.includes('data-bn="নগদ" data-en="Cash"'));
  assert.ok(html.includes('data-bn="🌙 দিন বন্ধ করুন" data-en="🌙 Close day"'));
  assert.ok(html.includes('data-bn="নাম *" data-en="Name *"'));
  // No nested data-bn spans, no span inside option (invalid HTML)
  assert.ok(!/data-en="[^"]*"><span data-bn/.test(html));
  assert.ok(!/<option[^>]*><span/.test(html));
  // Short bilingual label text nodes left only where both sides are names/terms
  const texts = [...html.matchAll(/>([^<>]{2,60})</g)].map(m => m[1].trim());
  const mixed = texts.filter(s => s.includes(' / ') && /[\u0980-\u09FF]/.test(s) && /[A-Za-z]{3,}/.test(s)
    && !/POS|bKash|PDF|Ecommerce|PIN|Due|কোটেশন সেভ/.test(s));
  assert.deepStrictEqual(mixed, []);
  // Beautify + versions + service worker shell matches page assets (bugfix)
  assert.ok(css.includes('Run118 simplify/beautify 2 of 3'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('styles.css?v=116') && sw.includes('app.js?v=175'));
  // Urgent run106 kept, nothing removed
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(!html.includes('Apps Script'));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
});


test('run119 simplify 3/3: one-language toasts/prompts, calm finish, no new options', () => {
  const fs = require('fs'), path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  // Core messages follow the language toggle, mixed forms gone
  assert.ok(app.includes("LB('কার্ট খালি','Cart is empty')"));
  assert.ok(app.includes("LB('ভুল PIN — কাজ বাতিল','Wrong PIN — action cancelled')"));
  assert.ok(app.includes("LB('আগে সাপ্লায়ার বেছে দিন','Select a supplier first')"));
  assert.ok(app.includes("LB('ডেমো ডেটা রিসেট করবেন?','Reset demo data?')"));
  assert.ok(!app.includes('আগে supplier বেছে দিন / Select a supplier first'));
  assert.ok(!app.includes("toast('Cart is empty')"));
  assert.ok(!app.includes("toast('Select a product')"));
  assert.ok(!app.includes('PIN দিয়ে login করুন'));
  // Beautify finish + versions in sync everywhere
  assert.ok(css.includes('Run119 simplify/beautify 3 of 3'));
  assert.ok(css.includes('.table thead th{position:sticky'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('styles.css?v=116') && sw.includes('app.js?v=175'));
  assert.ok(app.includes("appVersion:'v175'"));
  // No new options: same screens, help topics and urgent run106 state
  assert.strictEqual((html.match(/id="screen-/g) || []).length, 10); // +v152 personal-settings, -separate help screen
  assert.strictEqual(L.HELP_TOPICS.length, 43);
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(!html.includes('Apps Script'));
});

console.log('\nAll ' + passed + ' tests passed.');

test('shop isolation: per-shop storage, blank real shop, no demo leak', () => {
  const L = require('../app.js');
  assert.equal(L.shopStorageKey('DHK-8186'), 'supershop_pos_v1__DHK-8186');
  assert.equal(L.shopStorageKey('demo'), 'supershop_pos_v1__DEMO');
  assert.notEqual(L.shopStorageKey('DHK-8186'), L.shopStorageKey('ABC-1'));
  const contaminated = { settings: { membershipMode: 'real', shopCode: 'DHK-8186' },
    products: [{ id: 'P01' }, { id: 'P30' }], customers: [{ id: 'C01' }, { id: 'C05', walkIn: true }], sales: [], purchases: [], quotations: [] };
  assert.equal(L.isDemoSeedContamination(contaminated), true);
  assert.equal(L.isDemoSeedContamination({ ...contaminated, sales: [{}] }), false);
  assert.equal(L.isDemoSeedContamination({ ...contaminated, products: [{ id: 'X1' }] }), false);
  const fs2 = require('fs'), path2 = require('path');
  const js = fs2.readFileSync(path2.join(__dirname, '..', 'app.js'), 'utf8');
  assert.ok(js.includes('function blankShopState') && js.includes('function switchShopState'));
  assert.ok(js.includes("switchShopState(code,membershipVerified.shopName"));
  assert.ok(js.includes("switchShopState('DEMO')"));
  assert.ok(!js.includes("if(!state.products||!state.products.length)state=seed();"));
  assert.ok(js.includes('openSetupWizard,350')); /* wizard guides blank real shop */
  assert.ok(js.includes("shopCode:currentShopCode(),branchId"));
  const gs = fs2.readFileSync(path2.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  assert.ok(gs.includes("'shopCode']") && gs.includes("String(r[12]||'')===shop"));
});


test('run120 discount watch: 30-day discount picture, urgent run106 kept', () => {
  const fs = require('fs'), path = require('path');
  const sales = [
    {invoice:'INV-1',date:'2026-12-27',customerName:'Rahim',soldBy:'Owner (owner)',subtotal:1000,discount:50,coupon:{code:'X',amount:20}},
    {invoice:'INV-2',date:'2026-12-20',customerName:'Walk-in',soldBy:'Karim (cashier)',subtotal:500,discount:100,coupon:null},
    {invoice:'INV-3',date:'2026-12-26',customerName:'Walk-in',soldBy:'Karim (cashier)',subtotal:2000,discount:0,coupon:null},
    {invoice:'QTN-1',date:'2026-12-27',quotation:true,subtotal:9999,discount:999},
    {invoice:'INV-OLD',date:'2026-11-01',subtotal:1000,discount:900,soldBy:'Owner (owner)'}];
  const r = L.discountWatch(sales, '2026-12-27', 30);
  assert.strictEqual(r.summary.invoices, 3);
  assert.strictEqual(r.summary.gross, 3500);
  assert.strictEqual(r.summary.totalGiven, 170);
  assert.strictEqual(r.summary.coupon, 20);
  assert.strictEqual(r.summary.discountedInvoices, 2);
  assert.strictEqual(r.summary.bigCount, 1); /* INV-2 is 20% */
  assert.strictEqual(r.rows[0].invoice, 'INV-2');
  assert.strictEqual(r.cashiers[0].name, 'Karim (cashier)');
  assert.ok(r.textBn.includes('ছাড় নজর') && r.textEn.includes('Discount watch'));
  assert.strictEqual(L.discountWatch([], '2026-12-27', 30).summary.invoices, 0);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.ok(html.includes('id="discount-watch-box"') && html.includes('app.js?v=175'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175'));
  assert.ok(js.includes('discountWatch:discountWatch') && js.includes("appVersion:'v175'"));
  assert.strictEqual(L.HELP_TOPICS.length, 43);
  assert.ok(L.HELP_TOPICS.some(t => t.id === 'discount-watch'));
  /* Urgent run106 kept, nothing removed */
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(!html.includes('Apps Script'));
});



test('run121 return watch: 30-day refund picture, urgent run106 kept', () => {
  const fs = require('fs'), path = require('path');
  const sales = [
    {invoice:'INV-1',date:'2026-12-27',total:5000},
    {invoice:'INV-2',date:'2026-12-20',total:5000},
    {invoice:'QTN-1',date:'2026-12-27',quotation:true,total:9999}];
  const returns = [
    {id:'RET-1',invoice:'INV-1',date:'2026-12-27',customerName:'Rahim',refundTotal:1200,method:'cash',reason:'damaged',processedBy:'Owner (owner)',
     items:[{productId:'P1',nameBn:'দুধ',nameEn:'Milk',qty:2,price:600,restock:false}]},
    {id:'RET-2',invoice:'INV-2',date:'2026-12-21',customerName:'Rahim',refundTotal:300,method:'store-credit',reason:'wrong item',processedBy:'Karim (cashier)',
     items:[{productId:'P1',nameBn:'দুধ',nameEn:'Milk',qty:1,price:300,restock:true}]},
    {id:'RET-OLD',invoice:'INV-0',date:'2026-11-01',customerName:'Old',refundTotal:900,method:'cash',items:[]}];
  const r = L.returnWatch(returns, sales, '2026-12-27', 30);
  assert.strictEqual(r.summary.returns, 2);
  assert.strictEqual(r.summary.refund, 1500);
  assert.strictEqual(r.summary.cashRefund, 1200);
  assert.strictEqual(r.summary.nonCash, 300);
  assert.strictEqual(r.summary.pctOfSales, 15);
  assert.strictEqual(r.summary.bigCount, 1);
  assert.strictEqual(r.products[0].nameEn, 'Milk');
  assert.strictEqual(r.products[0].qty, 3);
  assert.strictEqual(r.products[0].notRestocked, 2);
  assert.strictEqual(r.repeatCustomers[0].name, 'Rahim');
  assert.ok(r.textBn.includes('ফেরত নজর') && r.textEn.includes('Return watch'));
  assert.strictEqual(L.returnWatch([], [], '2026-12-27', 30).summary.returns, 0);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.ok(html.includes('id="return-watch-box"') && html.includes('app.js?v=175'));
  assert.ok(js.includes('returnWatch:returnWatch'));
  assert.ok(L.HELP_TOPICS.some(t => t.id === 'return-watch'));
  /* Urgent run106 kept, nothing removed */
  assert.ok(html.includes('আপনার সাবস্ক্রিপশন ফুরিয়ে গেছে। রিনিউ করুন'));
  assert.ok(html.includes('https://wa.me/8801323579979'));
  assert.ok(!html.includes('Apps Script'));
});

test('referral IDs: settings list, dropdown, sale/quotation save, memo/list', () => {
  const fs=require('fs'),path=require('path');
  const r=L.makeReferral({name:' সাকিব ',code:' sakib 01 '},[],'REF-1');
  assert.ok(r.ok);assert.strictEqual(r.referral.code,'SAKIB-01');assert.strictEqual(r.referral.name,'সাকিব');
  assert.ok(!L.makeReferral({name:'X',code:'SAKIB-01'},[r.referral]).ok);
  assert.ok(!L.makeReferral({name:'',code:''},[]).ok);
  const sum=L.referralSummary([{total:1000,referral:{code:'SAKIB-01',name:'সাকিব'}},{total:500,referral:{code:'SAKIB-01',name:'সাকিব'}},{total:9,voided:true,referral:{code:'SAKIB-01',name:'সাকিব'}}]);
  assert.deepStrictEqual(sum,[{code:'SAKIB-01',name:'সাকিব',count:2,total:1500}]);
  assert.strictEqual(L.searchDocuments([{invoice:'I1',date:'2026-12-27',customerName:'A',items:[],payments:[],referral:{name:'সাকিব',code:'SAKIB-01'}}],{query:'sakib-01'}).length,1);
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  assert.ok(html.includes('id="pos-referral"')&&html.includes('id="referrals-panel"')&&html.includes('id="add-referral-form"'));
  assert.ok(html.indexOf('id="pos-customer"')<html.indexOf('id="pos-referral"'));
  assert.ok(js.includes('referral:(function()')&&js.includes("sale.referral?'")&&js.includes('renderReferrals'));
});

test('quotation edit: same number/status, items change, memo not editable', () => {
  const q={quotation:true,invoice:'QTN-MAIN-000001',uuid:'u1',date:'2026-12-27',status:'open',validUntil:'2027-01-03',customerId:'C1',items:[{productId:'P1',qty:2,price:100}],total:200,referral:{code:'R1',name:'Sakib'}};
  assert.ok(L.quotationEditable(q,'2026-12-27'));
  const r=L.updateQuotation(q,{items:[{productId:'P1',qty:3,price:100},{productId:'P2',qty:1,price:50}],total:350,discountPct:5,referral:{code:'R2',name:'Rahim'}},'2026-12-27T22:45:00.000Z');
  assert.ok(r.ok);assert.strictEqual(r.quotation.invoice,q.invoice);assert.strictEqual(r.quotation.status,'open');
  assert.strictEqual(r.quotation.validUntil,q.validUntil);assert.strictEqual(r.quotation.items.length,2);
  assert.strictEqual(r.quotation.revision,1);assert.strictEqual(r.quotation.referral.code,'R2');
  assert.ok(!L.updateQuotation({...q,status:'converted',convertedInvoice:'INV-1'},{total:1}).ok);
  assert.ok(!L.updateQuotation({...q,status:'cancelled'},{total:1}).ok);
  const fs=require('fs'),path=require('path');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  assert.ok(js.includes('data-hedit')&&js.includes('function editQuotation')&&js.includes('QUOTATION_UPDATED'));
  assert.ok(html.includes('app.js?v=175'));
});

test('admin PWA separate manifest install shell no key storage',()=>{const fs=require('fs'),path=require('path');const m=JSON.parse(fs.readFileSync(path.join(__dirname,'..','admin-manifest.webmanifest'),'utf8'));assert.equal(m.start_url,'membership-admin.html');assert.equal(m.display,'standalone');const h=fs.readFileSync(path.join(__dirname,'..','membership-admin.html'),'utf8');assert.ok(h.includes('admin-manifest.webmanifest')&&h.includes('install-btn')&&h.includes('beforeinstallprompt'));assert.ok(!/localStorage[^\n]*admin-key|sessionStorage[^\n]*admin-key/.test(h));const sw=fs.readFileSync(path.join(__dirname,'..','admin-sw.js'),'utf8');assert.ok(sw.includes('pos-admin-v5')&&sw.includes('u.origin!==self.location.origin'));});

test('admin responsive: grid blowout guard, floating mobile nav, desktop table scroll',()=>{const fs=require('fs'),path=require('path');const h=fs.readFileSync(path.join(__dirname,'..','membership-admin.html'),'utf8');assert.ok(h.includes('overflow-x:clip'));assert.ok(h.includes('.layout>* ,.content>*,main>*{min-width:0}'));assert.ok(h.includes('minmax(min(190px,100%),1fr)'));assert.ok(h.includes('backdrop-filter:blur(14px)'));assert.ok(h.includes('@media(min-width:861px)'));assert.ok(h.includes('max-height:72vh'));assert.ok(h.includes('.nav-btn{flex:1 1 0;min-width:0'));});
test('admin tab screens: login hidden after sign-in, one section at a time, no scroll-jump nav',()=>{const fs=require('fs'),path=require('path');const h=fs.readFileSync(path.join(__dirname,'..','membership-admin.html'),'utf8');
assert.ok(h.includes("$('login-card').hidden=true;$('admin-nav').hidden=false;showScreen('sec-dashboard')"),'login form hidden on sign-in');
assert.ok(h.includes("$('login-card').hidden=false"),'login form back on lock');
assert.ok(h.includes('#login-card[hidden],.admin-sec[hidden],#more-tools[hidden]{display:none!important}'));
assert.ok(h.includes("function showScreen(id)"));
assert.ok(h.includes("'sec-payments':['sec-payments','sec-reports']"),'Reports tab = payments+reports');
assert.ok(h.includes("'sec-more':['sec-audit','sec-export','sec-health']"),'More tab = audit/export/health');
assert.ok(h.includes('data-target="sec-more"'));
assert.ok(h.includes('showScreen(b.dataset.target)'));
assert.ok(!h.includes('IntersectionObserver'),'no scroll-spy');
assert.ok(!/\$\(b\.dataset\.target\)\.scrollIntoView/.test(h),'nav does not scroll to section');
const sw=fs.readFileSync(path.join(__dirname,'..','admin-sw.js'),'utf8');assert.ok(sw.includes('pos-admin-v5'));});
test('admin premium app design layer mobile+desktop',()=>{const fs=require('fs'),path=require('path');const h=fs.readFileSync(path.join(__dirname,'..','membership-admin.html'),'utf8');
assert.ok(h.includes('Premium app design 2026-12-28'));
assert.ok(h.includes('@media(min-width:901px)')&&h.includes('grid-template-columns:248px'));
assert.ok(h.includes('rgba(6,61,34,.94)')&&h.includes('.nav-btn.active{background:linear-gradient(140deg,#f5b921'));
assert.ok(h.includes('@keyframes screenIn')&&h.includes('prefers-reduced-motion'));
assert.ok(h.includes('border-radius:var(--radius)'));});

test('admin automate bridges: selected shop drives forms, manual edits kept',()=>{const fs=require('fs'),path=require('path');const h=fs.readFileSync(path.join(__dirname,'..','membership-admin.html'),'utf8');
assert.ok(h.includes('function bridgeSelect(code,opts)')&&h.includes('detailCode=opt.shopCode'));
assert.ok(h.includes("if(opts.search!==false)$('shop-search').value=opt.shopCode"),'shared search filters payments/audit');
assert.ok(h.includes('if(autoField.amount)')&&h.includes('autoField.amount=false'),'manual amount never overwritten');
assert.ok(h.includes("$('pay-method').value=this.value"),'method syncs to payment filter');
assert.ok(h.includes('syncPeriod(b.dataset.monthChip)'),'month chip syncs report period');
assert.ok(h.includes('function bridgeDiverge(input)'),'typing another code clears previous shop values');
const sw=fs.readFileSync(path.join(__dirname,'..','admin-sw.js'),'utf8');
assert.ok(sw.includes('pos-admin-v5')&&sw.includes('membership.js?v=11'));});

test('expired page rechecks after renew + redesign', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  const v=L.subscriptionExpiredView({code:'expired',expiresAt:'2026-12-20'},{shopName:'Rovo Shop',shopCode:'85525'});
  assert.strictEqual(v.shopName,'Rovo Shop');assert.strictEqual(v.expiresAt,'2026-12-20');
  assert.ok(v.subtitleBn.includes('তথ্য নিরাপদ'));
  assert.ok(html.includes('id="subscription-recheck"'));
  assert.ok(html.includes('আবার যাচাই করুন'));
  assert.ok(js.includes("recheckSubscription('load')"));
  assert.ok(js.includes("recheckSubscription('manual')"));
  assert.ok(js.includes("recheckSubscription('pageshow')"));
  assert.ok(js.includes("recheckSubscription('online')"));
  assert.ok(js.includes("recheckSubscription('interval')"));
  assert.ok(js.includes("cache:'no-store'"));
  assert.ok(sw.includes("cache:'no-store'"));
  assert.ok(css.includes('.subscription-expired-box'));
  assert.ok(css.includes('border-radius:28px'));
});

test('memo design: Current vs Modern Memo dynamic A4 + preview', () => {
  const fs=require('fs'),path=require('path');
  assert.strictEqual(L.memoDesignOf({}),'current');
  assert.strictEqual(L.memoDesignOf({memoDesign:'modern'}),'modern');
  assert.strictEqual(L.memoDesignOf({memoDesign:'junk'}),'current');
  const sale={invoice:'QT-MAIN-000007',date:'2026-12-28',quotation:true,validUntil:'2027-01-04',
    customerName:'<b>Test Customer</b>',customerPhone:'01700000000',customerAddress:'Mirpur, Dhaka',
    referral:{name:'Salesman A',code:'REF-01'},
    items:[{productId:'P1',nameBn:'চাল',nameEn:'Rice',barcode:'123',qty:2,unit:'kg',price:70}],
    subtotal:140,discount:0,vat:0,total:140,payments:[{method:'cash',amount:100}],change:0};
  const settings={shopName:'আমার দোকান',shopNameEn:'My Shop',address:'Mirpur 10, Dhaka',bin:'BIN-1',
    shopPhone:'01800000000',shopEmail:'shop@example.com',shopWebsite:'www.example.com',
    memoTerms:'First term\nSecond term',logo:''};
  const html=L.modernMemoHtml(sale,settings,{address:'Customer Road'},[{id:'P1',image:''}]);
  ['QUOTATION','My Shop','01800000000','shop@example.com','www.example.com','Test Customer',
   '01700000000','Mirpur, Dhaka','Refer By','Salesman A','S/L','Picture','Description','Qty',
   'Unit Price','Rice','Total payable','Paid Amount','Due Amount','TERMS','First term',
   'Customer Signature','Authorized Signature'].forEach(x=>assert.ok(html.includes(x),x));
  assert.ok(html.includes('2 kg'),'qty with single unit');
  assert.ok(html.includes('Due Amount</span><b>৳40.00'),'quotation due = total - paid');
  assert.ok(L.productImgHtml({image:'https://images.unsplash.com/photo-x?w=400&q=80'},'mm-pic').includes('images.unsplash.com'),'https demo photo shows in memo');
  assert.strictEqual(L.productImgHtml({image:'javascript:alert(1)'},'mm-pic'),'','unsafe image src blocked');
  assert.ok(!/টি টি|kg kg|pcs pcs/.test(html),'no duplicate qty unit');
  assert.ok(!html.includes('<b>Test Customer</b>'),'customer escaped');
  assert.ok(!/Dhaka Hanger|dhakahangermart|Jp Fashion/i.test(html),'no sample branding/data copied');
  const idx=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  assert.ok(idx.includes('id="set-memo-design"')&&idx.includes('value="current"')&&idx.includes('value="modern"'));
  assert.ok(idx.includes('Modern Memo')&&idx.includes('id="memo-preview"'));
  assert.ok(js.includes("design==='modern'")&&js.includes('modernMemoHtml(sale,s,cust,state.products)'));
  assert.ok(js.includes("state.settings.memoDesign=memoDesignOf"));
  /* Visible Print button on the memo page itself (screen-only) */
  assert.ok(html.includes('class="memo-print-bar no-print"'),'print bar on quotation memo page');
  assert.ok(html.includes('class="memo-print-btn"')&&html.includes('onclick="window.print()"'),'print button triggers print');
  assert.ok(html.includes('🖨 Print'),'print button labelled');
  assert.ok(html.includes('@media print{.memo-print-bar,.no-print{display:none!important}}'),'print bar hidden when printing');
  const saleHtml=L.modernMemoHtml(Object.assign({},sale,{quotation:false,invoice:'INV-MAIN-000007'}),settings,{},[{id:'P1',image:''}]);
  assert.ok(saleHtml.includes('INVOICE / MEMO')&&saleHtml.includes('memo-print-btn'),'print button on sale memo too');
  assert.ok(L.memoPrintBarHtml().includes('window.print()')&&L.memoPrintBarCss().includes('@media print'));
  /* Current (Mushak) A4 memo gets the same bar; thermal receipt does not */
  assert.ok(js.includes("(a4?memoPrintBarCss():'')")&&js.includes("(a4?memoPrintBarHtml():'')"),'current A4 memo print bar, thermal excluded');
});


test('Sales/Quotations RBAC: cashier filters too, actions/summary/watch manager/owner', () => {
  const fs=require('fs'),path=require('path');
  assert.strictEqual(L.canSeeHistoryExtras('cashier'),false);
  assert.strictEqual(L.canSeeHistoryExtras('manager'),true);
  assert.strictEqual(L.canSeeHistoryExtras('owner'),true);
  assert.strictEqual(L.canSeeHistoryExtras('nobody'),false);
  assert.strictEqual(L.canSeeHistoryExtras(undefined),false);
  assert.strictEqual(L.canUseHistoryFilters('cashier'),true,'cashier can use DHM filters');
  assert.strictEqual(L.canUseHistoryFilters('manager'),true);
  assert.strictEqual(L.canUseHistoryFilters('owner'),true);
  assert.strictEqual(L.canUseHistoryFilters('nobody'),false);
  assert.strictEqual(L.canUseHistoryFilters(undefined),false);
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const idx=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  assert.ok(idx.includes('id="hist-search"')&&idx.includes('Search invoice / customer / phone / item / txn'));
  assert.ok(js.includes('var extras=canSeeHistoryExtras(role)'));
  assert.ok(js.includes('var canFilter=canUseHistoryFilters(role)'));
  assert.ok(js.includes("$('hist-filter-extra').style.display=canFilter?'':'none'"),'DHM filter card visible to cashier');
  assert.ok(js.includes("$('hist-print').style.display=extras?'':'none'"),'list print manager/owner only');
  ['discount-watch-panel','return-watch-panel','hist-summary','hist-detail'].forEach(id=>assert.ok(js.includes("'"+id+"'"),id+' hidden for cashier'));
  assert.ok(js.includes("fromAt:canFilter?$('hist-from').value:''"),'cashier date-time filter applied');
  assert.ok(js.includes("status:canFilter?statusSel.value:''"),'cashier status filter applied');
  assert.ok(js.includes("var acts=!extras?'':"),'no row actions for cashier');
  assert.ok(js.includes("(extras?'<th>Actions</th>':'')"),'no Actions column for cashier');
  assert.ok((js.match(/canSeeHistoryExtras\(currentUser&&currentUser\.role\)/g)||[]).length>=6,'watch+detail/edit/convert/duplicate guards');
});


test('Sales/Quotations proper filters: date-time, referral, category, customer type, sold by', () => {
  const docs=[
    {invoice:'INV-1',date:'2026-12-28',at:'2026-12-28T04:30:00.000Z',customerId:'C1',customerName:'রহিম',customerPhone:'01711000001',
     referral:{name:'সাকিব',code:'SAKIB-01'},soldBy:'Owner (owner)',total:900,
     payments:[{method:'bkash',amount:900,txnId:'T1'}],
     items:[{productId:'P1',nameBn:'চাল',nameEn:'Rice',category:'চাল ও ডাল',qty:1,price:900}]},
    {invoice:'INV-2',date:'2026-12-28',at:'2026-12-28T14:30:00.000Z',customerId:'C05',customerName:'Walk-in Customer',customerPhone:'',
     referral:null,soldBy:'Cashier (cashier)',total:100,
     payments:[{method:'cash',amount:100}],
     items:[{productId:'P2',nameBn:'লবণ',nameEn:'Salt',qty:1,price:100}]}, // old doc: no item category
    {invoice:'QTN-1',quotation:true,status:'open',validUntil:'2027-01-04',date:'2026-12-27',at:'2026-12-27T04:00:00.000Z',
     customerId:'C2',customerName:'করিম',customerPhone:'01711000002',referral:{name:'সাকিব',code:'SAKIB-01'},
     soldBy:'Owner (owner)',total:500,payments:[],
     items:[{productId:'P1',nameBn:'চাল',nameEn:'Rice',category:'চাল ও ডাল',qty:1,price:500}]},
  ];
  const products=[{id:'P1',category:'চাল ও ডাল'},{id:'P2',category:'মসলা'}];
  // start/end date-time (local input vs UTC `at`): window covering only INV-1 in Dhaka time is
  // timezone-dependent, so assert with a wide window + an excluding window instead.
  assert.strictEqual(L.searchDocuments(docs,{fromAt:'2026-12-28T00:00',toAt:'2026-12-28T23:59'}).length,2);
  assert.strictEqual(L.searchDocuments(docs,{fromAt:'2026-12-29T00:00'}).length,0);
  assert.strictEqual(L.searchDocuments(docs,{toAt:'2026-12-27T23:59'}).length,1);
  // referral ID + no-referral
  assert.strictEqual(L.searchDocuments(docs,{referral:'sakib-01'}).length,2);
  assert.strictEqual(L.searchDocuments(docs,{referral:'__none__'}).length,1);
  assert.strictEqual(L.searchDocuments(docs,{referral:'NOPE-99'}).length,0);
  // category: stored on item, and resolved via products for old docs
  assert.strictEqual(L.searchDocuments(docs,{category:'চাল ও ডাল',products}).length,2);
  assert.strictEqual(L.searchDocuments(docs,{category:'মসলা',products}).length,1);
  assert.strictEqual(L.searchDocuments(docs,{category:'মসলা'}).length,0);
  // customer type + sold by + combined with status/payment
  assert.strictEqual(L.searchDocuments(docs,{customerType:'walk-in',walkInIds:['C05']}).length,1);
  assert.strictEqual(L.searchDocuments(docs,{customerType:'named',walkInIds:['C05']}).length,2);
  assert.strictEqual(L.searchDocuments(docs,{soldBy:'Cashier (cashier)'}).length,1);
  assert.strictEqual(L.searchDocuments(docs,{referral:'SAKIB-01',category:'চাল ও ডাল',customerType:'named',products}).length,2);
  assert.strictEqual(L.searchDocuments(docs,{method:'bkash',referral:'SAKIB-01'}).length,1);
  // dropdown options only from real values
  const fo=L.historyFilterOptions(docs,products,[{code:'NEW-01',name:'নতুন'}]);
  assert.deepStrictEqual(fo.categories,['চাল ও ডাল','মসলা']);
  assert.ok(fo.referrals.some(r=>r.code==='SAKIB-01')&&fo.referrals.some(r=>r.code==='NEW-01'));
  assert.deepStrictEqual(fo.sellers,['Cashier (cashier)','Owner (owner)']);
  // UI wiring: filter panel available to cashier/manager/owner
  const fs=require('fs'),path=require('path');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const idx=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  ['hist-from','hist-to','hist-referral','hist-category','hist-custtype','hist-soldby'].forEach(id=>
    assert.ok(idx.includes('id="'+id+'"'),id+' in filter panel'));
  assert.ok(idx.includes('type="datetime-local"'),'start/end date-time inputs');
  assert.ok(idx.includes('id="hist-filter-extra"')&&js.includes('canUseHistoryFilters(role)'),'filters available to cashier');
  ['referral:canFilter?refVal','category:canFilter?catVal','customerType:canFilter?custVal','soldBy:canFilter?soldVal']
    .forEach(s=>assert.ok(js.includes(s),s+' applied for cashier'));
  assert.ok(js.includes("category:p.category||''"),'cart line carries category for future docs');
});

test('Sales/Quotations DHM-style filter card: rows, product/customer/barcode, Filter/Reset/Print', () => {
  const docs=[
    {invoice:'QTN-MAIN-000001',quotation:true,status:'open',validUntil:'2027-01-04',date:'2026-12-28',at:'2026-12-28T04:00:00.000Z',
     customerId:'C1',customerName:'রহিম',customerPhone:'01711000001',total:500,payments:[],
     items:[{productId:'P1',nameBn:'চাল',nameEn:'Rice',qty:1,price:500}]},
    {invoice:'INV-MAIN-000002',date:'2026-12-28',at:'2026-12-28T05:00:00.000Z',
     customerId:'C2',customerName:'করিম',customerPhone:'01711000002',total:100,
     payments:[{method:'cash',amount:100}],
     items:[{productId:'P2',nameBn:'লবণ',nameEn:'Salt',qty:1,price:100,serial:'SER-99'}]},
  ];
  const products=[{id:'P1',nameBn:'চাল',barcode:'880111',category:'চাল ও ডাল'},
                  {id:'P2',nameBn:'লবণ',barcode:'880222',category:'মসলা',variants:[{barcode:'880333'}]}];
  assert.strictEqual(L.searchDocuments(docs,{invoiceNo:'qtn-main'}).length,1);
  assert.strictEqual(L.searchDocuments(docs,{productId:'P2',products}).length,1);
  assert.strictEqual(L.searchDocuments(docs,{customerId:'C1'}).length,1);
  assert.strictEqual(L.searchDocuments(docs,{barcode:'880111',products}).length,1,'product barcode');
  assert.strictEqual(L.searchDocuments(docs,{barcode:'880333',products}).length,1,'variant barcode');
  assert.strictEqual(L.searchDocuments(docs,{barcode:'ser-99',products}).length,1,'serial');
  assert.strictEqual(L.searchDocuments(docs,{barcode:'nope',products}).length,0);
  const fo=L.historyFilterOptions(docs,products,[],[{id:'C9',name:'নতুন',phone:'0171'}]);
  assert.ok(fo.products.some(p=>p.value==='P1'));
  assert.ok(fo.customers.some(c=>c.value==='C9')&&fo.customers.some(c=>c.value==='C1'));
  const fs=require('fs'),path=require('path');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const idx=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  ['Start Date','End Date','Quotation / Invoice No','Select Product','Select Customer',
   'Enter Barcode / Serial','Select Refer ID','hist-filter-btn','hist-clear','hist-print',
   'dhm-filter-card','hist-docno','hist-product','hist-customer','hist-barcode']
    .forEach(x=>assert.ok(idx.includes(x),x+' in DHM filter card'));
  assert.ok((idx.match(/dhm-filter-row/g)||[]).length>=2,'two DHM rows');
  assert.ok(css.includes('.hist-btn-filter{background:#7c3aed'),'purple Filter');
  assert.ok(css.includes('.hist-btn-reset{background:#6b7280'),'grey Reset');
  assert.ok(css.includes('.dhm-filter-card{background:#fff'),'white card');
  ['invoiceNo:canFilter?','productId:canFilter?prodVal','customerId:canFilter?custIdVal','barcode:canFilter?']
    .forEach(x=>assert.ok(js.includes(x),x+' applied for cashier'));
  assert.ok(js.includes('function printHistoryList()'),'filtered list print');
  assert.ok(js.includes("canSeeHistoryExtras(currentUser&&currentUser.role)"),'print guard manager/owner');
});


test('language: credit is Due in Bangla mix and English, no duplicate list labels', () => {
  const fs=require('fs'),path=require('path');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const idx=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  assert.ok(idx.includes('কাস্টমার / Due')&&idx.includes('data-en="👥 Due"'));
  assert.ok(!/কাস্টমার \/ বাকি|👥 বাকি|বাকি লিমিট|আগের বাকি/.test(idx));
  assert.ok(!/Sales List \/ বিক্রির তালিকা|Quotation List \/ কোটেশনের তালিকা/.test(js),'no duplicate translated tab');
  assert.strictEqual(L.translateString('Sales List','bn'),'Sales List');
  assert.strictEqual(L.translateString('Quotation List','bn'),'Quotation List');
  assert.strictEqual(L.translateString('কাস্টমার / Due','en'),'Customer / Due');
  assert.ok(!L.TR_PAIRS.some(r=>/\bBaki\b/.test(r[2])),'no Baki in English column');
  assert.ok(!L.TR_PAIRS.some(r=>/বাকি/.test(r[1])&&!/(বাকি (দুটো|ঐচ্ছিক|সব|টাকা|থাকবে)|দিন বাকি|প্রয়োগের বাকি)|বাকিগুলো|বাকিটা/.test(r[1])),'credit বাকি gone from Bangla column');
  assert.ok(L.helpSearch(L.HELP_TOPICS,'বাকি').some(t=>t.id==='baki'),'old search word still finds Due help');
  assert.ok(L.helpSearch(L.HELP_TOPICS,'due').some(t=>t.id==='baki'));
});

test('AI Assistant: free rule-based answers, insights, role gate, UI wired', () => {
  const fs = require('fs'), path = require('path');
  const data = {
    products: [{ id:'P1', nameBn:'চিনি ১ কেজি', nameEn:'Sugar 1kg', stock:2, lowAt:20,
      cost:100, price:125, unit:'pcs', parLevel:60, leadDays:2, packSize:6,
      batches:[{ id:'B1', qty:2, expiry:'2026-12-31', cost:100 }] }],
    customers: [{ id:'C1', name:'রহিম উদ্দিন', phone:'01711000001', balance:3000, limit:5000,
      ledger:[{ date:'2026-11-01', type:'baki', amount:3000 }] }],
    suppliers: [{ id:'S1', name:'Supplier', due:5000 }],
    sales: [{ invoice:'I1', date:'2026-12-29', total:1000, profit:200, subtotal:1000,
      items:[{ productId:'P1', nameBn:'চিনি ১ কেজি', nameEn:'Sugar 1kg', qty:8, price:125, cost:100 }],
      payments:[{ method:'cash', amount:700 }, { method:'baki', amount:300 }] }],
    returns: [], purchaseOrders: [], purchases: [],
    expenses: [{ date:'2026-12-29', amount:100 }],
    recurringExpenses: [], cheques: [],
    lostSales: [{ id:'D1', name:'কোকা-কোলা ২ লিটার', key:'কোকা-কোলা ২ লিটার', qty:2,
      estPrice:140, estValue:280, date:'2026-12-28', status:'open' }],
    settings: { shopName:'Test Shop', shopNameEn:'Test Shop' } };
  const before = JSON.stringify(data);
  const r = L.aiAssistantInsights(data, '2026-12-29', 'owner');
  const ids = r.insights.map(i => i.id);
  ['reorder','expiry','due','demand','money-pressure'].forEach(id =>
    assert.ok(ids.includes(id), 'insight ' + id));
  assert.strictEqual(r.day.total, 1000);
  assert.strictEqual(r.day.profit, 200);
  assert.strictEqual(r.day.dueGiven, 300);
  // Cashier: no money insights, profit answer gated, stock/due still answered
  const cash = L.aiAssistantInsights(data, '2026-12-29', 'cashier');
  assert.ok(!cash.insights.some(i => ['margin','money-pressure','dead-stock','discount'].includes(i.id)));
  assert.ok(cash.insights.some(i => i.id === 'reorder'));
  assert.ok(L.aiAnswer('আজকের লাভ কত?', data, '2026-12-29', 'cashier').answerBn.includes('Manager/Owner'));
  assert.ok(L.aiAnswer("What is today's profit?", data, '2026-12-29', 'owner').answerEn.includes('200'));
  assert.strictEqual(L.aiIntent('কার Due সবচেয়ে বেশি?'), 'due');
  assert.strictEqual(L.aiIntent('কোন পণ্য শেষ হবে? order list দাও'), 'reorder');
  assert.ok(L.aiAnswer('order list দাও', data, '2026-12-29', 'owner').answerBn.includes('চিনি'));
  assert.ok(L.aiAnswer('Who owes the most due?', data, '2026-12-29', 'cashier').answerEn.includes('3,000'));
  assert.ok(L.aiAnswer('তুমি কী কী পারো?', data, '2026-12-29', 'owner').answerBn.includes('internet লাগে না'));
  assert.ok(L.aiAnswer('এই মাসের সেল কত?', data, '2026-12-29', 'owner').answerBn.includes('এই মাসে'));
  assert.ok(L.aiAnswer('এই মাসের লাভ কত?', data, '2026-12-29', 'owner').answerBn.includes('এই মাসে লাভ'));
  assert.ok(L.aiAnswer('sales this week?', data, '2026-12-29', 'owner').answerEn.includes('this week'));
  assert.ok(L.aiAnswer('গত ৭ দিনের খরচ কত?', data, '2026-12-29', 'owner').answerBn.includes('শেষ 7 দিনে খরচ'));
  assert.ok(L.aiAnswer('hello there', data, '2026-12-29', 'owner').answerEn.includes('did not quite understand'));
  const brief = L.aiDailyBrief(data, '2026-12-29', 'owner');
  assert.ok(brief.textBn.includes('AI Assistant') && brief.textEn.includes('no external AI'));
  assert.ok(brief.whatsappUrlEn.startsWith('https://wa.me/?text='));
  const cashBrief = L.aiDailyBrief(data, '2026-12-29', 'cashier');
  assert.ok(!cashBrief.textEn.includes('profit ৳'), 'cashier brief hides profit');
  assert.strictEqual(JSON.stringify(data), before, 'read-only: data untouched');
  assert.strictEqual(L.AI_SUGGESTIONS.length, 19);
  ['owner','manager','cashier'].forEach(role =>
    assert.ok(L.canAccess(role, 'ai'), role + ' can open AI Assistant'));
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  ['screen-ai','ai-chat','ai-chips','ai-input','ai-ask','ai-copy-brief','ai-wa-brief']
    .forEach(id => assert.ok(html.includes('id="' + id + '"'), 'missing ' + id));
  assert.strictEqual((html.match(/data-nav="ai"/g) || []).length, 3, 'sidebar + bottom nav + more sheet');
  assert.ok(js.includes('function renderAiAssistant()') && js.includes("if(name==='ai'){renderAiAssistant();renderHelp();setAiTab('assistant');}"));
  assert.ok(css.includes('.ai-speak-btn') && css.includes('.ai-msg-q'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(L.HELP_TOPICS.some(t => t.id === 'ai-assistant'));
  assert.ok(L.helpSearch(L.HELP_TOPICS, 'ai assistant').some(t => t.id === 'ai-assistant'));
});
console.log('AI Assistant tests passed.');

test('v155 AI understanding: Banglish/synonym/typo phrasings, follow-ups, compare', () => {
  const fs=require('fs'),path=require('path');
  const phrasings=[
    ['ajke koto bikri holo','today'],['ei mashe labh koto','profit'],
    ['goto mashe khoroch koto','expenses'],['kon mal sesh hobe','reorder'],
    ['kar kache koto pawna ache','due'],['meyad sesh hobe kon ponner','expiry'],
    ['kon ponno beshi cholche','top'],['আজ কত আয় হলো','today'],
    ['এই সপ্তাহে মুনাফা কত','profit'],['কোন মাল ফুরিয়ে যাবে','reorder'],
    ['profitt today','profit'],['expnese this month','expenses'],
    ['stok kom kon ponner','reorder'],['expriy list dao','expiry'],
    ['আজ গতকালের চেয়ে বিক্রি বাড়লো কিনা','compare'],
    ['sales vs yesterday','compare'],['কাস্টমার খুঁজে পায়নি কী','demand'],
    ['কোন পণ্য পড়ে আছে চলে না','dead'],['লাভ কম কেন খরচ বেশি','profit'],
    ['hello there','unknown']];
  phrasings.forEach(([q,want])=>
    assert.strictEqual(L.aiIntent(q),want,q+' -> '+want));
  assert.strictEqual(L.aiPeriod('গত সপ্তাহে','2026-12-29').start,'2026-12-19');
  assert.strictEqual(L.aiPeriod('গত সপ্তাহে','2026-12-29').end,'2026-12-25');
  assert.strictEqual(L.aiPeriod('শেষ ৩ সপ্তাহ','2026-12-29').days,21);
  assert.strictEqual(L.aiPeriod('goto bochor','2026-12-29').labelEn,'last year');
  assert.strictEqual(L.aiPeriod('গত পরশু','2026-12-29').start,'2026-12-27');
  const data={products:[],customers:[],settings:{shopName:'T',shopNameEn:'T'},
    sales:[{date:'2026-12-29',total:1000,profit:200,items:[],payments:[]},
           {date:'2026-12-28',total:800,profit:100,items:[],payments:[]}],
    returns:[],expenses:[],lostSales:[],purchaseOrders:[]};
  const a=L.aiAnswer('আজকের বিক্রি কত?',data,'2026-12-29','owner');
  assert.ok(a.followUps.length>=2,'follow-up chips returned');
  const b=L.aiAnswer('আর গতকাল?',data,'2026-12-29','owner',
    {intent:a.intent,period:a.period});
  assert.strictEqual(b.intent,'today');
  assert.ok(b.answerBn.includes('গতকাল')&&b.answerBn.includes('800'),
    'elliptical follow-up inherits intent, new period');
  const c=L.aiAnswer('লাভটা?',data,'2026-12-29','owner',
    {intent:'today',period:L.aiPeriod('এই মাস','2026-12-29')});
  assert.ok(c.answerBn.includes('এই মাসে লাভ'),'metric follow-up inherits period');
  const cmp=L.aiAnswer('আজ গতকালের চেয়ে বিক্রি বাড়লো কিনা?',data,'2026-12-29','owner');
  assert.ok(cmp.answerBn.includes('বেড়েছে')&&cmp.answerBn.includes('+25%'));
  const gate=L.aiAnswer('লাভ তুলনা করো এই মাস আর গত মাস',data,'2026-12-29','cashier');
  assert.ok(gate.answerBn.includes('Manager/Owner'),'compare profit gated for cashier');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  assert.ok(js.includes('ai-typing')&&js.includes('data-ai-follow')&&
    js.includes('context=last?'),'typing + follow-up UI wired');
  assert.ok(css.includes('.ai-followups')&&css.includes('@keyframes aiTyping')&&
    css.includes('html[data-theme="dark"] .ai-followup'),'follow-up/typing CSS + dark');
  assert.ok(css.includes('.ai-chips{')&&css.includes('flex-wrap:nowrap'),
    'suggested chips still one horizontal line');
});
console.log('v155 AI understanding tests passed.');

test('v158 AI named entity: product/customer/supplier however phrased', () => {
  const data={products:[
      {id:'P1',nameBn:'চিনি ১ কেজি',nameEn:'Sugar 1kg',stock:2,lowAt:20,cost:100,price:125,unit:'pcs',barcode:'8801234567',batches:[{qty:2,expiry:'2026-12-31'}]},
      {id:'P2',nameBn:'চিনি ৫০০ গ্রাম',nameEn:'Sugar 500g',stock:40,lowAt:10,cost:55,price:70,unit:'pcs',batches:[]}],
    customers:[{id:'C1',name:'রহিম উদ্দিন',phone:'01711000001',balance:3000,limit:5000,ledger:[{date:'2026-11-01',type:'baki',amount:3000}]}],
    suppliers:[{id:'S1',name:'Karim Traders',due:5000}],
    sales:[{date:'2026-12-29',total:1000,profit:200,customerId:'C1',
      items:[{productId:'P1',nameBn:'চিনি ১ কেজি',nameEn:'Sugar 1kg',qty:8,price:125,cost:100}],payments:[]}],
    returns:[],expenses:[],lostSales:[],purchaseOrders:[],
    settings:{shopName:'T',shopNameEn:'T'}};
  const phrasings=[
    ['চিনি ১ কেজি আছে?','product','stock 2'],
    ['sugar 1kg er dam koto','product','125'],
    ['চিনি ১ কেজি শেষ হবে কবে','product','চিনি'],
    ['রহিমের বাকি কত?','customer','3,000'],
    ['rahim na, রহিম উদ্দিন কত পাবে','customer','রহিম'],
    ['01711000001 কার নম্বর, due কত','customer','3,000'],
    ['Karim Traders কে কত দিতে হবে','supplier','5,000'],
    ['চিনি আছে?','clarify','কোনটা']];
  phrasings.forEach(([q,want,needle])=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,want,q+' -> '+want+' got '+a.intent);
    assert.ok(a.answerBn.includes(needle),q+' answer has '+needle+': '+a.answerBn);});
  // cashier: product price/stock ok, profit + supplier payable hidden
  const cash=L.aiAnswer('চিনি ১ কেজি আছে?',data,'2026-12-29','cashier');
  assert.ok(cash.answerBn.includes('125')&&!cash.answerBn.includes('লাভ ৳'),
    'cashier sees price not profit');
  const sup=L.aiAnswer('Karim Traders কে কত দিতে হবে',data,'2026-12-29','cashier');
  assert.ok(sup.answerBn.includes('Manager/Owner')&&!sup.answerBn.includes('5,000'),
    'supplier payable gated');
  // generic questions not hijacked by entity matching
  assert.strictEqual(L.aiAnswer('কার Due সবচেয়ে বেশি?',data,'2026-12-29','owner').intent,'due');
  assert.strictEqual(L.aiAnswer('আজকের বিক্রি কত?',data,'2026-12-29','owner').intent,'today');
  assert.strictEqual(L.aiFindEntity('আজকের বিক্রি কত?',data),null);
});
console.log('v158 AI named-entity tests passed.');

test('v160 AI causal why: drivers however phrased, role gate, no hijack', () => {
  const data={products:[],customers:[],settings:{shopName:'T',shopNameEn:'T'},
    sales:[{date:'2026-12-10',total:1000,profit:150,discount:50,
      items:[{productId:'P1',nameBn:'চিনি',nameEn:'Sugar',qty:8,price:125,cost:106}],
      payments:[{method:'baki',amount:200}]},
     {date:'2026-11-10',total:2000,profit:500,discount:0,
      items:[{productId:'P1',nameBn:'চিনি',nameEn:'Sugar',qty:16,price:125,cost:94}],
      payments:[]}],
    returns:[{date:'2026-12-11',refundTotal:100}],
    expenses:[{date:'2026-12-05',head:'rent',amount:5000},
              {date:'2026-11-05',head:'rent',amount:3000}],
    lostSales:[],purchaseOrders:[]};
  const phrasings=['এই মাসে লাভ কম কেন?','labh komlo keno ei mashe',
    'why is profit down this month','লাভ কম কেন, খরচ বেশি নাকি?',
    'munafa kome gelo keno'];
  phrasings.forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'why',q+' -> why got '+a.intent);
    assert.ok(a.answerBn.includes('কমেছে')&&a.answerBn.includes('350'),q+' headline');
    assert.ok(a.answerBn.includes('দোকান ভাড়া'),q+' expense head driver');
    assert.ok(a.answerBn.includes('চিনি'),q+' product driver');
    assert.ok(a.answerBn.includes('ছাড় দেওয়া বেড়েছে'),q+' discount driver');});
  const exp=L.aiAnswer('খরচ বাড়লো কেন এই মাসে',data,'2026-12-29','owner');
  assert.strictEqual(exp.intent,'why');
  assert.ok(exp.answerBn.includes('খরচ')&&exp.answerBn.includes('2,000'));
  const salesWhy=L.aiAnswer('ajke bikri komlo keno',data,'2026-12-29','cashier');
  assert.strictEqual(salesWhy.intent,'why','cashier may ask why sales moved');
  assert.ok(!salesWhy.answerBn.includes('লাভের হার'),'no margin for cashier');
  const gate=L.aiAnswer('এই মাসে লাভ কম কেন?',data,'2026-12-29','cashier');
  assert.ok(gate.answerBn.includes('Manager/Owner')&&!gate.answerBn.includes('350'),
    'profit why gated for cashier');
  // non-why questions untouched; bare কেন without metric/context not hijacked
  assert.strictEqual(L.aiAnswer('আজকের বিক্রি কত?',data,'2026-12-29','owner').intent,'today');
  assert.strictEqual(L.aiWhyMetric('কেন order দেব',null),null);
  assert.ok(L.AI_SUGGESTIONS.some(x=>x.id==='why'),'why suggestion chip');
});
console.log('v160 AI causal why tests passed.');

// v162 forecast (AI run 4/10): month-end / next-period projection from
// daily run-rate, however phrased, with range + honest caveat.
test('ai forecast: month-end and next-period projection phrasings', () => {
  const sales=[];
  for(let d=1;d<=29;d++)sales.push({date:'2026-12-'+String(d).padStart(2,'0'),
    total:1000,profit:200,discount:0,items:[],payments:[]});
  sales.push({date:'2026-11-15',total:20000,profit:4000,discount:0,items:[],payments:[]});
  const data={products:[{id:'P1',nameBn:'চিনি',nameEn:'Sugar',stock:50,price:125,cost:100}],
    customers:[],suppliers:[],sales,returns:[],
    expenses:[{date:'2026-12-05',head:'rent',amount:5800}],
    lostSales:[],purchaseOrders:[]};
  const phrasings=['মাস শেষে বিক্রি কত হতে পারে?','masher sheshe bikri koto hote pare',
    'sales forecast this month','এই মাসে বিক্রি কত হবে?'];
  phrasings.forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'forecast',q+' -> forecast got '+a.intent);
    assert.ok(a.answerBn.includes('31,000'),q+' projection');
    assert.ok(a.answerBn.includes('29/31'),q+' basis days');
    assert.ok(a.answerBn.includes('গ্যারান্টি নয়'),q+' honest caveat');});
  const profit=L.aiAnswer('এভাবে চললে লাভ কত দাঁড়াবে?',data,'2026-12-29','owner');
  assert.strictEqual(profit.intent,'forecast');
  assert.ok(profit.answerBn.includes('6,200'),'profit projection');
  const next=L.aiAnswer('আগামী মাসে বিক্রি কেমন হতে পারে?',data,'2026-12-29','owner');
  assert.strictEqual(next.intent,'forecast');
  assert.ok(next.answerBn.includes('আগামী মাসে')&&next.answerBn.includes('range'),
    'next month with range');
  const gate=L.aiAnswer('মাস শেষে লাভ কত হতে পারে?',data,'2026-12-29','cashier');
  assert.ok(gate.answerBn.includes('Manager/Owner')&&!gate.answerBn.includes('6,200'),
    'profit forecast gated for cashier');
  const cashierSales=L.aiAnswer('মাস শেষে বিক্রি কত হতে পারে?',data,'2026-12-29','cashier');
  assert.ok(cashierSales.answerBn.includes('31,000'),'cashier may forecast sales');
  // no hijack: reorder / expiry / named product / plain sales stay put
  assert.strictEqual(L.aiAnswer('কোন পণ্য শেষ হবে?',data,'2026-12-29','owner').intent,'reorder');
  assert.strictEqual(L.aiAnswer('মেয়াদ শেষ হবে কোন পণ্যের?',data,'2026-12-29','owner').intent,'expiry');
  assert.strictEqual(L.aiAnswer('চিনি মাস শেষে কত থাকবে?',data,'2026-12-29','owner').intent,'product');
  assert.strictEqual(L.aiAnswer('আজকের বিক্রি কত?',data,'2026-12-29','owner').intent,'today');
  assert.ok(L.AI_SUGGESTIONS.some(x=>x.id==='forecast'),'forecast suggestion chip');
});
console.log('v162 AI forecast tests passed.');




// mobile app-like layer
(function(){
  const fs=require('fs');const css=fs.readFileSync('styles.css','utf8');
  const html=fs.readFileSync('index.html','utf8');
  assert.ok(css.includes('Mobile app-like layer')&&css.includes('backdrop-filter:blur(14px)'));
  assert.ok(css.includes('env(safe-area-inset-bottom)')&&css.includes('border-radius:22px 22px 0 0'));
  assert.ok(html.includes('viewport-fit=cover')&&(html.match(/bn-ico/g)||[]).length===10);
  console.log('ok - mobile app-like layer: floating nav, sticky header, bottom sheet, safe-area');
})();


// Duplicate invoice search removed from cart bottom; returns live in Sales List
test('returns: no cart invoice search, Sales List Return opens panel', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const cart = html.slice(html.indexOf('pos-cart'), html.indexOf('screen-inventory'));
  assert.ok(!cart.includes('return-invoice') && !cart.includes('return-find')
    && !cart.includes('pos-sec-returns'), 'cart has no invoice search / returns block');
  const hist = html.slice(html.indexOf('screen-history'), html.indexOf('screen-customers'));
  assert.ok(hist.includes('id="return-panel"') && hist.includes('hidden')
    && hist.includes('id="return-box"'), 'hidden return panel in Sales/Quotations');
  assert.ok(hist.includes('id="return-invoice" type="hidden"'), 'invoice carried hidden, not searched');
  assert.ok(!app.includes("$('return-find')"), 'dead find wiring removed');
  assert.ok(app.includes("$('return-panel')") && app.includes('rp.hidden=false'),
    'Return button opens panel in place');
  assert.ok(!app.includes("showScreen('pos');$('return-invoice')"),
    'no jump back to POS for returns');
  assert.ok(app.includes('function processReturn()') && app.includes('calcReturn(returnSale'),
    'return processing preserved');
});

// Mobile suggested-products collapse + cart remove without PIN
test('mobile POS: suggested products collapsed, search/category reveal, desktop unaffected', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const sw = fs.readFileSync(__dirname + '/../sw.js', 'utf8');
  assert.ok(html.includes('id="mobile-products-toggle"')
    && html.includes('সাজেস্টেড পণ্য দেখুন') && html.includes('Show suggested products')
    && html.includes('aria-expanded="false"') && html.includes('aria-controls="mobile-products-panel"'));
  assert.ok(html.indexOf('id="pos-search"') < html.indexOf('id="mobile-products-toggle"')
    && html.indexOf('id="mobile-products-toggle"') < html.indexOf('id="mobile-products-panel"')
    && html.indexOf('id="mobile-products-panel"') < html.indexOf('id="product-grid"'),
    'search stays visible above collapsed product panel');
  assert.ok(css.includes('.mobile-products-toggle{display:none}')
    && css.includes('.mobile-products-panel{display:contents}'),
    'desktop: toggle hidden, panel display contents');
  assert.ok(css.includes('@media (max-width:900px)') && css.includes('.mobile-products-panel{display:block')
    && css.includes('max-height:0') && css.includes('.mobile-products-panel.open{max-height:min(62dvh,560px)')
    && css.includes('overflow-x:hidden') && css.includes('min-height:48px'),
    'mobile: flattened drawer, internal scroll, 48px target');
  assert.ok(app.includes('function mobileProductsShouldShow')
    && app.includes("mobileProductsManualClosed=false;\n    renderPOS();")
    && app.includes('mobileProductsManualOpen=true;renderPOS();'),
    'typing search and category tap reveal products');
  assert.ok(app.includes('সাজেস্টেড পণ্য লুকান') && app.includes('Hide suggested products'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
});
test('cart remove: cross removes unsaved line without PIN, sensitive gates stay', () => {
  const fs = require('fs');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const handler = app.slice(app.indexOf("querySelectorAll('[data-void]')"),
    app.indexOf('var tot=cartTotals();', app.indexOf("querySelectorAll('[data-void]')")));
  assert.ok(!handler.includes('requirePin'), 'no manager PIN prompt for cart cross');
  assert.ok(handler.includes("audit('cart_line_removed'") && handler.includes('cart.splice'));
  assert.ok(app.includes("LB('পণ্য সরান','Remove item')"));
  assert.ok(app.includes("requirePin('sales return '"), 'completed-sale return PIN preserved');
  assert.ok(app.includes("requirePin('price below cost '"), 'price override PIN preserved');
  assert.ok(app.includes("requirePin('discount '"), 'discount override PIN preserved');
  assert.ok(app.includes('if(l.qty<=0)cart.splice(+b.dataset.dec,1)'),
    'quantity decrease to zero removes without PIN, consistent');
});
test('mobile cart stability: add-to-cart cannot widen or zoom phone layout', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const sw = fs.readFileSync(__dirname + '/../sw.js', 'utf8');
  const fix = css.slice(css.indexOf('Mobile cart stability fix'));
  assert.ok(fix.includes('@media (max-width:900px)'), 'fix is mobile-only, desktop untouched');
  assert.ok(fix.includes('text-size-adjust:100%'), 'no automatic text inflation');
  assert.ok(fix.includes('touch-action:manipulation'), 'no double-tap zoom on POS controls');
  assert.ok(fix.includes('.pos-layout{grid-template-columns:minmax(0,1fr)'),
    'mobile grid track cannot grow past viewport from cart min-content');
  assert.ok(fix.includes('.pos-left,.pos-cart{width:100%;max-width:100%;min-width:0}'));
  assert.ok(fix.includes('.pos-cart{padding:0;overflow-x:clip}'),
    'generic mobile panel padding no longer squeezes cart');
  assert.ok(fix.includes('.cart-line-head strong{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}'),
    'long product names wrap inside cart');
  assert.ok(fix.includes('.line-fields label{flex:1 1 64px;min-width:0}'),
    'price/qty/total fields can shrink and wrap');
  assert.ok(fix.includes('.line-fields input') && fix.includes('font-size:16px'),
    'cart inputs do not trigger focus zoom');
  assert.ok(fix.includes('.discount-row{grid-template-columns:repeat(3,minmax(0,1fr))}'));
  assert.ok(fix.includes('.totals-strip{grid-template-columns:repeat(2,minmax(0,1fr))}'));
  assert.ok(fix.includes('.strip-cell b,.totals div b{white-space:normal;overflow-wrap:anywhere'),
    'totals values wrap instead of widening layout');
  assert.ok(fix.includes('#toast{width:max-content;max-width:calc(100vw - 24px)'),
    'toast stays inside viewport');
  assert.ok(fix.includes('.bottom-nav{max-width:calc(100vw - 20px)}'));
  assert.ok(!html.includes('user-scalable=no') && !html.includes('maximum-scale'),
    'no accessibility-hostile zoom lock');
  const add = app.slice(app.indexOf('function addToCart'), app.indexOf('function currentCoupon'));
  assert.ok(!add.includes('.focus('), 'add-to-cart does not steal focus / trigger zoom-scroll');
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
  assert.ok(app.includes("appVersion:'v175'"));
});
test('AI Assistant simple chat: no stat/insight cards, per-reply voice toggle', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/../app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/../styles.css', 'utf8');
  const sw = fs.readFileSync(__dirname + '/../sw.js', 'utf8');
  const manual = fs.readFileSync(__dirname + '/../USER-MANUAL-BN.md', 'utf8');
  const aiHtml = html.slice(html.indexOf('id="screen-ai"'), html.indexOf('id="screen-personal-settings"'));
  assert.ok(!aiHtml.includes('ai-day') && !aiHtml.includes('ai-insights')
    && !aiHtml.includes('আজকের বিক্রি') && !aiHtml.includes('অর্ডার দরকার')
    && !aiHtml.includes('আগে যা দেখবেন'),
    'sales/bill/Due/order stat and insight cards removed from Assistant page');
  assert.ok(aiHtml.indexOf('id="ai-chat"') < aiHtml.indexOf('id="ai-chips"')
    && aiHtml.indexOf('id="ai-chips"') < aiHtml.indexOf('id="ai-input"'),
    'chat-first: replies, then one-line suggested questions, then ask box');
  assert.ok(aiHtml.includes('আজকের ছবি পাঠান') && aiHtml.includes('id="ai-copy-brief"')
    && aiHtml.includes('id="ai-wa-brief"'), 'brief share kept in one simple disclosure');
  const render = app.slice(app.indexOf('function renderAiAssistant()'),
    app.indexOf('\nfunction renderStatus(){'));
  assert.ok(!render.includes('aiAssistantInsights') && !render.includes('ai-day-chip'),
    'render no longer builds stat/insight cards');
  assert.ok(render.includes('class="ai-reply"') && render.includes('data-ai-speak="')
    && render.includes('ai-speak-btn') && render.includes('শুনুন') && render.includes('Listen'),
    'every rendered reply gets a voice button below it');
  assert.ok(app.includes('function aiSpeakReply(id)')
    && app.includes('new SpeechSynthesisUtterance(LB(m.bn,m.en))'),
    'voice reads the exact reply in current language');
  assert.ok(app.includes("u.lang=state.lang==='en'?'en-GB':'bn-BD'"),
    'BN/EN speech language selected');
  assert.ok(app.includes('if(aiSpeakingId===id){aiStopSpeaking();return;}'),
    'tapping same reply again stops speech');
  assert.ok(app.includes('window.speechSynthesis.cancel();')
    && app.includes('aiSpeechToken'),
    'starting another reply stops current speech safely');
  assert.ok(app.includes('function aiSpeechSupported()')
    && app.includes('Voice is not available in this browser'),
    'unsupported browser handled gracefully');
  assert.ok(app.includes("if(name!=='ai'&&typeof aiStopSpeaking==='function')aiStopSpeaking();"),
    'leaving AI screen stops speech');
  assert.ok(css.includes('.ai-wrap{max-width:820px') && css.includes('.ai-speak-btn{min-height:44px')
    && css.includes('@media (max-width:640px)'),
    'calm hierarchy, large tap targets');
  // Suggested questions: one horizontal line directly above the ask box
  const aiChatAt = html.indexOf('id="ai-chat"'), aiChipsAt = html.indexOf('id="ai-chips"'),
    aiAskAt = html.indexOf('class="ai-ask-row"');
  assert.ok(aiChatAt > -1 && aiChatAt < aiChipsAt && aiChipsAt < aiAskAt,
    'order is chat replies, then suggested-question rail, then ask input/button');
  assert.ok(css.includes('.ai-chips{display:flex;flex-wrap:nowrap')
    && css.includes('overflow-x:auto') && css.includes('-webkit-overflow-scrolling:touch')
    && css.includes('.ai-chip{flex:0 0 auto') && css.includes('white-space:nowrap')
    && css.includes('min-height:54px'),
    'chip rail is a single sideways-scrolling line, chips never wrap or shrink');
  assert.ok(!css.includes('.ai-chips{display:grid')
    && !css.includes('.ai-chips{grid-template-columns'),
    'suggested questions are not stacked in a grid');
  assert.ok(!css.includes('.ai-day-chip') && !css.includes('.ai-insights'),
    'stat/insight card styles removed');
  assert.ok(manual.includes('সহজ chat-এর মতো') && manual.includes('🔊 শুনুন'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
  assert.ok(app.includes("appVersion:'v175'"));
});

// v152 mega update: theme, English default, Salesman limited Settings
test('v152 personal prefs: allow-list only, theme resolve, language default', () => {
  assert.deepStrictEqual(L.sanitizePersonalPrefsPatch({
    lang:'bn',theme:'dark',vatDefault:15,price:1,stock:2,staff:[],backup:true,
    sync:true,subscription:'x',sheetUrl:'secret',discountLimit:50}),
    {lang:'bn',theme:'dark'}, 'shop machinery keys are dropped');
  assert.deepStrictEqual(L.PERSONAL_PREF_KEYS,
    ['lang','theme','fontSize','productView','suggestedOpen','addSound',
     'voiceBillTotal','defaultPayment','barcodeFocus']);
  const d=L.normalizePersonalPrefs({},{});
  assert.strictEqual(d.lang,'en','new/no-preference language is English');
  assert.strictEqual(d.theme,'system');
  assert.strictEqual(d.defaultPayment,'cash');
  assert.strictEqual(L.normalizePersonalPrefs({},{lang:'bn'}).lang,'bn',
    'existing saved Bangla preference is preserved');
  assert.strictEqual(L.normalizePersonalPrefs({lang:'en'},{lang:'bn'}).lang,'en',
    'explicit conversion wins');
  assert.strictEqual(L.normalizeLanguagePreference('xx','bn'),'bn');
  assert.strictEqual(L.normalizeLanguagePreference(undefined),'en');
  assert.strictEqual(L.resolveThemePreference('system',true),'dark');
  assert.strictEqual(L.resolveThemePreference('system',false),'light');
  assert.strictEqual(L.resolveThemePreference('light',true),'light');
  assert.strictEqual(L.resolveThemePreference('dark',false),'dark');
  const bad=L.normalizePersonalPrefs({theme:'neon',fontSize:'huge',
    productView:'cards',defaultPayment:'due',addSound:'yes'},{});
  assert.deepStrictEqual([bad.theme,bad.fontSize,bad.productView,bad.defaultPayment,bad.addSound],
    ['system','normal','grid','cash',false],'invalid prefs fall back safely');
  assert.strictEqual(L.personalPrefStorageKey('demo','U03'),'DEMO:U03');
  assert.strictEqual(L.personalPrefStorageKey('SHOP1'),'SHOP1:device');
});
test('v152 RBAC: cashier gets personal Settings only, shop settings stay locked', () => {
  assert.strictEqual(L.canAccess('cashier','personal-settings'),true);
  assert.strictEqual(L.canAccess('cashier','settings'),false);
  assert.strictEqual(L.canAccess('cashier','dashboard'),false);
  assert.strictEqual(L.canAccess('cashier','inventory'),false);
  assert.strictEqual(L.canAccess('cashier','purchase'),false);
  assert.strictEqual(L.canAccess('cashier','reports'),false);
  assert.strictEqual(L.canDo('cashier','personalSettings'),true);
  ['settings','users','stock','purchase','reports','override','return','shift','cash']
    .forEach(a=>assert.strictEqual(L.canDo('cashier',a),false,'cashier cannot '+a));
  assert.strictEqual(L.canAccess('owner','settings'),true);
  assert.strictEqual(L.canAccess('manager','settings'),true);
  assert.strictEqual(L.canDo('owner','personalSettings'),true);
  assert.strictEqual(L.canDo('manager','personalSettings'),true);
});
test('v152 own PIN: local current-PIN flow only, real mode blocked', () => {
  const u=L.makeUser('U03','Cashier','cashier','1111','salt-test');
  assert.strictEqual(L.ownPinChangeCheck(u,'1111','2222','2222',false).ok,true);
  assert.strictEqual(L.ownPinChangeCheck(u,'9999','2222','2222',false).error,'current-pin');
  assert.strictEqual(L.ownPinChangeCheck(u,'1111','22','22',false).error,'pin-format');
  assert.strictEqual(L.ownPinChangeCheck(u,'1111','2222','3333',false).error,'pin-mismatch');
  assert.strictEqual(L.ownPinChangeCheck(u,'1111','1111','1111',false).error,'pin-same');
  assert.strictEqual(L.ownPinChangeCheck(u,'1111','2222','2222',true).error,'real-mode',
    'real-shop PIN is server-side; no fake local change');
});
test('v152 UI: theme/font/list/personal settings wired, print light, v151 kept', () => {
  const fs=require('fs');
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const app=fs.readFileSync(__dirname+'/../app.js','utf8');
  const css=fs.readFileSync(__dirname+'/../styles.css','utf8');
  const sw=fs.readFileSync(__dirname+'/../sw.js','utf8');
  const manual=fs.readFileSync(__dirname+'/../USER-MANUAL-BN.md','utf8');
  assert.ok(html.includes('<html lang="en">'),'new users start in English');
  assert.ok(app.includes("lang:'en',onlineOverride:true"),'seed language English');
  assert.ok(app.includes("normalizeLanguagePreference(state.lang,'en')"),
    'saved language preserved, missing language defaults English');
  ['screen-personal-settings','personal-settings-panel','pref-lang','pref-theme',
   'pref-font-size','pref-product-view','pref-default-payment','pref-suggested-open',
   'pref-add-sound','pref-voice-total','pref-barcode-focus','personal-pin-form']
    .forEach(id=>assert.ok(html.includes('id="'+id+'"'),'missing '+id));
  assert.ok((html.match(/data-nav="personal-settings"/g)||[]).length===2,
    'sidebar + bottom nav personal Settings');
  assert.ok(html.includes('Light Mode')&&html.includes('Dark Mode')&&html.includes('System'));
  assert.ok(html.includes('আমার সেটিংস')&&html.includes('My settings'),
    'new UI complete BN/EN');
  const cashierScreen=html.slice(html.indexOf('id="screen-personal-settings"'),
    html.indexOf('id="screen-settings"'));
  ['set-vat','users-panel','backup-panel','sync-btn','set-shop','add-coupon-form']
    .forEach(id=>assert.ok(!cashierScreen.includes(id),
      'cashier screen has no shop machinery: '+id));
  assert.ok(app.includes('PERSONAL_PREFS_KEY')&&app.includes('sanitizePersonalPrefsPatch(patch)'));
  assert.ok(app.includes("document.documentElement.setAttribute('data-theme',resolved)"));
  assert.ok(app.includes("matchMedia('(prefers-color-scheme: dark)')"),'System theme follows device');
  assert.ok(app.includes('function playAddToCartSound()')&&app.includes('playAddToCartSound();maybeFocusBarcodeSearch();'));
  assert.ok(app.includes("effectivePersonalPrefs.defaultPayment"),'default payment prefilled');
  assert.ok(app.includes('personalVoiceExplicit?effectivePersonalPrefs.voiceBillTotal'),
    'personal voice total overrides shop toggle only when explicitly set');
  assert.ok(app.includes('function guardShopSettings()')
    &&app.includes("$('backup-export').onclick=function(){if(!guardShopSettings())return;")
    &&app.includes("$('sync-btn').onclick=function(){if(guardShopSettings())syncNow();};"),
    'backup/sync handlers role-guarded even if DOM is tampered with');
  assert.ok(css.includes('html[data-theme="dark"]')&&css.includes('--bg:#0c1410')
    &&css.includes('html[data-theme="dark"] .panel')&&css.includes('html[data-theme="dark"] input')
    &&css.includes('html[data-theme="dark"] .ai-msg-a')&&css.includes('html[data-theme="dark"] .login-box'),
    'dark surfaces incl POS/AI/login');
  assert.ok(css.includes('@media print')&&css.includes('html[data-theme="dark"] body')
    &&css.includes('background:#fff!important'),'print stays light in Dark Mode');
  assert.ok(css.includes('.product-grid.list-view{grid-template-columns:minmax(0,1fr)}'));
  assert.ok(css.includes('html[data-font-size="large"] body{font-size:17px}'));
  assert.ok(css.includes('.ai-chips{display:flex;flex-wrap:nowrap'),'v151 AI chips preserved');
  assert.ok(css.includes('Mobile cart stability fix'),'v151 cart fix preserved');
  assert.ok(manual.includes('Light/Dark Mode')&&manual.includes('Salesman Settings'));
  assert.ok(html.includes('app.js?v=175')&&html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('app.js?v=175')&&sw.includes('styles.css?v=116'));
  assert.ok(app.includes("appVersion:'v175'"));
});
test('v152 Help inside AI Assistant: tabs, role-filtered topics, PDF manager-only', () => {
  const fs=require('fs');
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const app=fs.readFileSync(__dirname+'/../app.js','utf8');
  const css=fs.readFileSync(__dirname+'/../styles.css','utf8');
  // separate Help entry retired everywhere
  assert.ok(!html.includes('data-nav="help"'),'no sidebar/bottom Help button');
  assert.ok(!html.includes('id="screen-help"'),'no separate Help screen');
  assert.ok(!app.includes("data-nav=\"help\"")&&!app.includes("name==='help'"));
  assert.ok(!/ROLE_SCREENS=\{[^}]*'help'/.test(app),'help not a role screen');
  // two tabs at top of AI Assistant, help panel inside screen-ai
  const ai=html.slice(html.indexOf('id="screen-ai"'),html.indexOf('id="screen-personal-settings"'));
  assert.ok(ai.includes('data-ai-tab="assistant"')&&ai.includes('data-ai-tab="help"'));
  assert.ok(ai.includes('id="ai-tab-panel-assistant"')&&ai.includes('id="ai-tab-panel-help"'));
  assert.ok(ai.indexOf('ai-tabs')<ai.indexOf('id="ai-chat"'),'tabs above chat');
  assert.ok(ai.includes('id="help-list"')&&ai.includes('id="help-search"')&&ai.includes('id="help-pdf-link"'));
  assert.ok(ai.includes('>❓ Help<')||ai.includes('data-en="❓ Help"'));
  assert.ok(app.includes('function setAiTab(tab)')&&app.includes('function openHelpTab()'));
  assert.ok(app.includes("setAiTab('assistant')"),'AI tab is the default on open');
  assert.ok(css.includes('.ai-tabs{display:flex')&&css.includes('.ai-tab{flex:1 1 0'),
    'mobile tabs share the width, no overlap');
  assert.ok(css.includes('html[data-theme="dark"] .ai-tab'),'dark tabs readable');
  // role filter: manager/owner all, cashier allow-list only, unknown none
  assert.strictEqual(L.helpTopicsForRole('owner').length,L.HELP_TOPICS.length);
  assert.strictEqual(L.helpTopicsForRole('manager').length,L.HELP_TOPICS.length);
  assert.deepStrictEqual(L.helpTopicsForRole('cashier').map(t=>t.id),
    ['login','sale','barcode','baki','hold-recall','quotation','payment-memo','own-settings','common-errors']);
  assert.deepStrictEqual(L.helpTopicsForRole(''),[]);
  assert.deepStrictEqual(L.helpTopicsForRole('bogus'),[]);
  const cashierIds=new Set(L.helpTopicsForRole('cashier').map(t=>t.id));
  ['reports','owner','margin-guard','money-pressure','discount-watch','return-watch',
   'backup','sync','membership','setup','data-health','handover','stock','product-add',
   'import','purchase','supplier-order','supplier-price-watch','budget-buy','ecommerce',
   'remote','alerts','bulk-count','expiry-markdown','variants','device','support','print','voice','ai-assistant']
    .forEach(id=>assert.ok(!cashierIds.has(id),'cashier must not see help: '+id));
  // cashier search cannot surface manager topics
  const cashierTopics=L.helpTopicsForRole('cashier');
  assert.strictEqual(L.helpSearch(cashierTopics,'profit').length,0);
  assert.strictEqual(L.helpSearch(cashierTopics,'backup').length,0);
  assert.ok(L.helpSearch(cashierTopics,'hold').some(t=>t.id==='hold-recall'));
  assert.ok(L.helpSearch(cashierTopics,'কোটেশন').some(t=>t.id==='quotation'));
  // new cashier topics complete BN/EN
  ['hold-recall','quotation','payment-memo','own-settings','common-errors'].forEach(id=>{
    const tp=L.HELP_TOPICS.find(t=>t.id===id);
    assert.ok(tp&&tp.bn&&tp.en&&tp.purposeBn&&tp.purposeEn&&tp.tipBn&&tp.tipEn&&tp.kw,id);
    tp.steps.forEach(st=>assert.ok(st[0]&&st[1],id+' step BN/EN'));});
  // PDF manual link hidden for cashier in renderHelp
  assert.ok(app.includes("pdf.hidden=!(role==='owner'||role==='manager')"));
  assert.ok(app.includes('var topics=helpTopicsForRole(role)'));
});
test('v152 POS: voice product-add removed, Camera Scan in its search-row slot', () => {
  const fs=require('fs');
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const app=fs.readFileSync(__dirname+'/../app.js','utf8');
  const css=fs.readFileSync(__dirname+'/../styles.css','utf8');
  assert.ok(!html.includes('voice-search-btn')&&!html.includes('🎤'),'no voice-add button/label');
  assert.ok(!app.includes('startVoiceSearch')&&!app.includes('voice-search-btn'));
  assert.ok(!css.includes('voice-mic-btn'));
  // camera scan exactly once, inside the search row (old voice slot), not in top pills
  assert.strictEqual((html.match(/id="pos-barcode-btn"/g)||[]).length,1);
  const searchRow=html.slice(html.indexOf('pos-search-wrap'),html.indexOf('cat-rail'));
  assert.ok(searchRow.includes('id="pos-search"')&&searchRow.includes('id="pos-barcode-btn"')
    &&searchRow.includes('camera-scan-btn'),'camera scan beside search');
  const topbar=html.slice(html.indexOf('pos-topbar'),html.indexOf('pos-layout'));
  assert.ok(!topbar.includes('pos-barcode-btn'),'no separate top camera-scan entry');
  assert.ok(html.includes('📷 ক্যামেরা স্ক্যান')&&html.includes('📷 Camera scan'),'EN/BN labels');
  // real scanning function + binding preserved
  assert.ok(app.includes('function openCameraScan()')&&app.includes('function cameraScanOnce(detector)'));
  assert.ok(app.includes("$('pos-barcode-btn').onclick=openCameraScan"));
  assert.ok(css.includes('.camera-scan-btn{')&&css.includes('html[data-theme="dark"] .camera-scan-btn'));
  // separate voices untouched: AI reply listen + bill-total setting
  assert.ok(app.includes('ai-speak-btn')&&app.includes('function aiSpeakReply'));
  assert.ok(html.includes('id="pref-voice-total"')&&html.includes('id="cart-speak-btn"'));
  // device check no longer lists mic
  const dc=L.deviceCheckSummary({online:true,standalone:true,cameraSupported:true,
    voiceSupported:true,banglaVoice:true,storageUsed:10,storageQuota:100,screenW:390});
  assert.strictEqual(dc.total,6);
  assert.ok(!dc.items.some(i=>i.id==='mic'));
});
test('v152 mobile POS: no header row, full-bleed banner, banner lock, desktop kept', () => {
  const fs=require('fs');
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const app=fs.readFileSync(__dirname+'/../app.js','utf8');
  const css=fs.readFileSync(__dirname+'/../styles.css','utf8');
  const topbar=html.slice(html.indexOf('pos-topbar'),html.indexOf('pos-layout'));
  assert.ok(topbar.includes('id="pos-lock-btn"'),'lock in banner corner');
  assert.ok(app.includes("$('pos-lock-btn')")&&app.includes("audit('logout'"));
  assert.ok(html.includes('id="mobile-lock-btn"'),'other screens keep header lock');
  assert.ok(app.includes("document.body.setAttribute('data-screen',name)"));
  assert.ok(css.includes('body[data-screen="pos"] .mobile-brand{display:none!important}'));
  assert.ok(css.includes('body[data-screen="pos"] .main{padding:0 0 calc(104px + env(safe-area-inset-bottom))}'),
    'no side/top padding, bottom nav clearance kept');
  assert.ok(css.includes('body[data-screen="pos"] #screen-pos.pos-workspace{padding:0;border:0;border-radius:0'));
  assert.ok(css.includes('body[data-screen="pos"] .pos-topbar{border-radius:0;margin:0;width:100%;box-shadow:none;'));
  assert.ok(css.includes('padding:calc(12px + env(safe-area-inset-top)) 14px 12px'),'safe-area top spacing');
  assert.ok(css.includes('body[data-screen="pos"] .pos-layout{padding:10px 12px 0}'),
    'content below banner keeps side padding');
  assert.ok(css.includes('.pos-lock-btn{display:none}'),'desktop unchanged: banner lock hidden');
  assert.ok(css.includes('body[data-screen="pos"] .pos-lock-btn{display:inline-flex'));
  assert.ok(css.includes('html[data-theme="dark"] body[data-screen="pos"] .pos-topbar'),'dark banner');
  assert.ok(css.includes('Mobile cart stability fix'),'cart stability preserved');
});
test('v152 cart: duplicate quotation checkbox removed, top switch controls stock', () => {
  const fs=require('fs');
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const app=fs.readFileSync(__dirname+'/../app.js','utf8');
  const css=fs.readFileSync(__dirname+'/../styles.css','utf8');
  assert.ok(!html.includes('quotation-toggle')&&!html.includes('pos-quote-check'));
  assert.ok(!app.includes('quotation-toggle')&&!css.includes('pos-quote-check'));
  const cart=html.slice(html.indexOf('pos-cart'),html.indexOf('screen-inventory'));
  assert.ok(!cart.includes('কোটেশন (স্টক কমবে না)'),'no duplicate tick in cart');
  assert.ok(cart.includes('id="coupon-code"')&&cart.includes('id="coupon-apply"'),'coupon remains');
  assert.ok(html.includes('id="pos-mode-sale"')&&html.includes('id="pos-mode-quote"'));
  assert.ok(app.includes("$('pos-mode-quote').onclick=function(){if(!isQuotation)setPosMode(true,true);};"));
  assert.ok(app.includes("$('pos-mode-sale').onclick=function(){if(isQuotation)setPosMode(false,true);};"));
  const products=[{id:'P1',stock:10},{id:'P2',stock:3}];
  const after=L.quotationStockEffect(products,[{productId:'P1',qty:4},{productId:'P2',qty:3}]);
  assert.deepStrictEqual(after,products,'quotation leaves stock untouched');
  assert.ok(app.includes('state.products=quotationStockEffect(state.products,cart)'));
  assert.ok(app.includes('var payments=isQuotation?[]:readPayments()'),'quotation takes no payment');
  assert.ok(app.includes('p.stock=Math.max(0,round3(p.stock-l.qty))'),'sale mode decrements stock');
});
test('v153 dark contrast: token pairs meet AA, uncovered surfaces themed, print light', () => {
  const fs=require('fs');
  const css=fs.readFileSync(__dirname+'/../styles.css','utf8');
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const app=fs.readFileSync(__dirname+'/../app.js','utf8');
  const sw=fs.readFileSync(__dirname+'/../sw.js','utf8');
  assert.ok(html.includes('styles.css?v=116')&&html.includes('app.js?v=175'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('styles.css?v=116')&&sw.includes('app.js?v=175'));
  assert.ok(app.includes("appVersion:'v175'"));
  const lum=h=>{h=h.replace('#','');const c=[0,2,4].map(i=>parseInt(h.substr(i,2),16)/255)
    .map(v=>v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4));
    return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2];};
  const cr=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
  // dark token pairs
  [['#eef6f0','#0c1410'],['#eef6f0','#16211a'],['#b7c9bb','#16211a'],
   ['#b7c9bb','#0c1410'],['#ffffff','#147a43'],['#ff9a92','#16211a'],
   ['#ffe1a0','#33270d'],['#ffb4ac','#3a1d1a'],['#cdeeda','#17301f'],
   ['#cfe4fb','#16283d'],['#dbe1fb','#1d2440'],['#fbd7e6','#3a1e2c'],
   ['#e2d4fb','#2a1e40'],['#d7e4ea','#1e2a30'],['#231a05','#f0b43c'],
   // light theme must not regress
   ['#17211a','#f4f6f3'],['#5c6b60','#ffffff'],['#0e6b3a','#ffffff'],
   ['#b3261e','#ffffff'],['#231a05','#f5b921']
  ].forEach(([fg,bg])=>assert.ok(cr(fg,bg)>=4.5,fg+' on '+bg+' = '+cr(fg,bg).toFixed(2)));
  // previously uncovered families now have dark rules
  ['.exp-sec','.rep-group','.dash-g-money','.pay-m-bkash','.pos-workspace',
   '.table tbody tr:hover td','.auto-sync-status','.login-trust','.alerts-count',
   '.fr-risk','.acct-bank','.hold-card.hold-expired','.cart-empty',
   '.label-preview','.table-wrap::-webkit-scrollbar-thumb'].forEach(sel=>
    assert.ok(css.includes('html[data-theme="dark"] '+sel),'dark rule for '+sel));
  assert.ok(css.includes('v153 dark-theme contrast pass'));
  assert.ok(css.includes('@media print')&&css.includes('--primary:#0e6b3a'),
    'print resets to light tokens');
});

test('v154 More filters collapsed by default, toggle + badge + RBAC', () => {
  const fs=require('fs');
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const css=fs.readFileSync(__dirname+'/../styles.css','utf8');
  const app=fs.readFileSync(__dirname+'/../app.js','utf8');
  const sw=fs.readFileSync(__dirname+'/../sw.js','utf8');
  assert.ok(html.includes('styles.css?v=116')&&html.includes('app.js?v=175'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('styles.css?v=116')&&sw.includes('app.js?v=175'));
  assert.ok(app.includes("appVersion:'v175'"));
  // collapsed by default: aria-expanded false, panel aria-hidden, no .open in markup
  assert.ok(html.includes('id="hist-more-toggle"'));
  assert.ok(html.includes('aria-expanded="false" aria-controls="hist-more-panel"'));
  assert.ok(html.includes('id="hist-more-panel" class="hist-more-panel" aria-hidden="true"'));
  assert.ok(!html.includes('hist-more-panel open'),'not open in markup');
  assert.ok(app.includes('histMoreOpen=false'),'state starts collapsed');
  // basic filters still visible outside the panel; more fields inside it
  const panelAt=html.indexOf('id="hist-more-panel"');
  ['hist-search','hist-from','hist-to','hist-docno','hist-product',
   'hist-customer','hist-barcode','hist-referral','hist-filter-btn',
   'hist-clear','hist-print'].forEach(id=>
    assert.ok(html.indexOf('id="'+id+'"')<panelAt,id+' stays basic/visible'));
  ['hist-category','hist-status','hist-method','hist-custtype','hist-soldby']
    .forEach(id=>assert.ok(html.indexOf('id="'+id+'"')>panelAt,id+' inside More panel'));
  // toggle behaviour + aria sync + chevron + smooth expand
  assert.ok(app.includes("histMoreOpen=!histMoreOpen"));
  assert.ok(app.includes("btn.setAttribute('aria-expanded',histMoreOpen?'true':'false')"));
  assert.ok(app.includes("panel.classList.toggle('open',histMoreOpen)"));
  assert.ok(css.includes('.hist-more-panel{display:grid;grid-template-rows:0fr'));
  assert.ok(css.includes('.hist-more-panel.open{grid-template-rows:1fr'));
  assert.ok(css.includes('[aria-expanded="true"] .hist-more-chevron{transform:rotate(180deg)}'));
  assert.ok(css.includes('html[data-theme="dark"] .hist-more-toggle'),'dark toggle themed');
  // BN/EN label
  assert.ok(html.includes('data-bn="আরও ফিল্টার" data-en="More filters"'));
  // active indicator: pure count + badge wiring + reset clears values
  assert.strictEqual(L.historyMoreFilterActiveCount(['','','','','']),0);
  assert.strictEqual(L.historyMoreFilterActiveCount(['paid','','cash',null,'Rahim']),3);
  assert.strictEqual(L.historyMoreFilterActiveCount([]),0);
  assert.ok(html.includes('id="hist-more-active"'));
  assert.ok(app.includes('syncHistMoreFilters(canFilter?historyMoreFilterActiveCount('));
  assert.ok(app.includes('badge.hidden=!activeCount'));
  // RBAC unchanged: cashier full filters, extras manager/owner only
  assert.strictEqual(L.canUseHistoryFilters('cashier'),true);
  assert.strictEqual(L.canSeeHistoryExtras('cashier'),false);
  assert.strictEqual(L.canSeeHistoryExtras('manager'),true);
  assert.ok(app.includes("$('hist-print').style.display=extras?'':'none'"),
    'print still manager/owner only');
});

test('v156 mobile nav: header not sticky, owner 5-item bottom nav + More sheet, cashier unchanged', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  // More button + sheet with all remaining destinations, full BN/EN labels
  assert.ok(html.includes('id="bottom-more-btn"') && html.includes('id="more-sheet"'));
  ['purchase','customers','reports','ai','settings'].forEach(n =>
    assert.ok(html.includes('class="more-sheet-grid"') &&
      new RegExp('more-sheet-grid[\\s\\S]*data-nav="'+n+'"').test(html), 'sheet has '+n));
  assert.ok(html.includes('data-bn="আরো" data-en="More"'));
  assert.ok(html.includes('data-bn="কাস্টমার / Due" data-en="Customers / Due"'));
  // short primary labels, nothing truncated by design
  assert.ok(html.includes('data-bn="স্টক" data-en="Stock"'));
  assert.ok(html.includes('data-bn="বিক্রি" data-en="Sales"'));
  // header scrolls away on mobile; bottom nav stays floating
  const v156=css.slice(css.indexOf('v156 mobile navigation'));
  assert.ok(v156.includes('.mobile-brand{position:static}'));
  assert.ok(css.includes('.bottom-nav{left:10px'), 'floating bottom nav kept');
  assert.ok(v156.includes('body.role-owner .bottom-nav button[data-nav="customers"]'));
  assert.ok(v156.includes('display:none!important'));
  assert.ok(!v156.includes('role-cashier .bottom-nav'), 'cashier nav untouched');
  // role class + More visibility + active state + close paths
  assert.ok(js.includes("document.body.classList.add('role-'+currentUser.role)"));
  assert.ok(js.includes('function initMoreSheet()') && js.includes('function closeMoreSheet()'));
  assert.ok(js.includes("['purchase','customers','reports','ai','settings'].indexOf(name)>=0"));
  assert.ok(js.includes("e.key==='Escape'"));
  // dark CUSTOMER heading + bottom padding + held-pill fade
  assert.ok(v156.includes('html[data-theme="dark"] .pos-sec-head{color:#e8f2ea}'));
  assert.ok(v156.includes('padding-bottom:calc(128px'));
  assert.ok(v156.includes('.pos-top-pills{position:relative;mask-image'));
  // shorter Sales filter defaults, no filter removed
  assert.ok(js.includes("LB('সব পণ্য','All Products')"));
  assert.ok(html.includes('placeholder="QTN / INV No."'));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175'));
});
console.log('v156 mobile navigation tests passed.');

test('v157 mobile table cards: rows become label:value cards on phones, desktop unchanged', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  const v157=css.slice(css.indexOf('v157 mobile table cards'));
  assert.ok(v157.includes('@media (max-width:700px)'), 'phone-only breakpoint');
  assert.ok(v157.includes('table.table:not(.heat-table):not(.no-mcards) tbody tr'), 'row cards, heatmap excluded');
  assert.ok(v157.includes('content:attr(data-m-label)'), 'label:value rows');
  assert.ok(v157.includes('.table-wrap:has(> table.table:not(.heat-table):not(.no-mcards)){overflow-x:visible}'),
    'no sideways scrolling for card tables');
  assert.ok(v157.includes('td:first-child:not(:has(> input[type="checkbox"]:only-child))'), 'first cell is card title');
  assert.ok(v157.includes('td[colspan]{padding-left:0;text-align:center}'), 'empty-state row centred');
  assert.ok(v157.includes('.mini-btn{min-height:40px'), 'touch targets in cards');
  assert.ok(v157.includes('background:var(--card)'), 'theme vars so dark mode follows');
  assert.ok(!/\.table\{display:block/.test(css.slice(0,css.indexOf('v157 mobile table cards'))),
    'desktop table layout untouched before v157 block');
  // labeller: header text -> data-m-label, colspan-safe, re-runs on render
  assert.ok(js.includes('function labelMobileTables()'));
  assert.ok(js.includes("table.table:not(.heat-table):not(.no-mcards)"));
  assert.ok(js.includes("td.setAttribute('data-m-label',label)"));
  assert.ok(js.includes('new MutationObserver(schedule)'));
  assert.ok(js.includes("appVersion:'v175'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
});
console.log('v157 mobile table card tests passed.');

test('v159 mobile Sales/Quotation list page: filter bottom sheet, list first', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  const v159=css.slice(css.indexOf('v159 mobile list page'));
  assert.ok(html.includes('id="hist-sheet-toggle"') && html.includes('id="hist-sheet-badge"'));
  assert.ok(html.includes('id="hist-new-doc"') && html.includes('id="hist-list-head"'));
  assert.ok(html.includes('id="hist-sheet-backdrop"') && html.includes('id="hist-sheet-close"'));
  // sheet only on phones; desktop keeps the full filter card
  assert.ok(v159.includes('@media (max-width:700px)'));
  assert.ok(v159.includes('#screen-history #hist-filter-extra{display:none}'));
  assert.ok(v159.includes('.hist-filters.hist-sheet-open #hist-filter-extra{display:block;position:fixed'));
  assert.ok(v159.includes('max-height:84dvh;overflow-y:auto'));
  assert.ok(v159.includes('.hist-mobile-bar,.hist-sheet-head,.hist-sheet-backdrop{display:none}'),
    'mobile bar hidden on desktop');
  // list is the main part + designed empty state
  assert.ok(v159.includes('.hist-list-panel{padding:13px 12px 8px;min-height:44dvh}'));
  assert.ok(v159.includes('.hist-empty-ico{font-size:44px'));
  assert.ok(js.includes('data-hist-new') && js.includes('data-hist-reset'));
  assert.ok(js.includes("LB('এখনো কোনো কোটেশন নেই','No quotations yet')"));
  // badge + new-doc go to POS in the right mode; Filter closes the sheet
  assert.ok(js.includes("$('hist-sheet-badge')"));
  assert.ok(js.includes('setPosMode(histTab!==\'sales\',false)'));
  assert.ok(js.includes('renderHistory();closeHistSheet();'));
  assert.ok(js.includes("e.key==='Escape'"));
  assert.ok(js.includes("appVersion:'v175'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
});
console.log('v159 mobile list page tests passed.');

test('v161 mobile Inventory list page: chip rail, list prominent, empty CTA', () => {
  const fs=require('fs'),path=require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const v161 = css.slice(css.indexOf('/* v161 mobile Inventory'));
  assert.ok(v161.length > 500, 'v161 css block present');
  // hub becomes one chip rail on phones; desktop grid untouched above it
  assert.ok(v161.includes('#screen-inventory .inv-hub{display:flex;flex-wrap:nowrap;overflow-x:auto'));
  assert.ok(v161.includes('#screen-inventory .inv-task-text small{display:none}'));
  assert.ok(v161.includes('#screen-inventory .inv-task.is-active{background:var(--primary)'));
  assert.ok(css.includes('.inv-hub{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr))'),
    'desktop hub grid kept');
  // stock list is the page: compact top, filter chips scroll, min height
  assert.ok(v161.includes('#inv-table-panel{padding:13px 12px 8px;min-height:44dvh}'));
  assert.ok(v161.includes('#inv-table-panel .inv-filter-row{flex-wrap:nowrap;overflow-x:auto'));
  assert.ok(v161.includes('#inv-table-panel>h3,#inv-table-panel>.muted{display:none}'));
  // list head + new product + designed empty state, BN/EN
  assert.ok(html.includes('id="inv-list-head"') === false && html.includes('class="inv-list-head"'));
  assert.ok(html.includes('id="inv-list-meta"') && html.includes('id="inv-new-product"'));
  assert.ok(html.includes('data-bn="📦 স্টক তালিকা" data-en="📦 Stock List"'));
  assert.ok(js.includes("$('inv-list-meta')") && js.includes("showInvPanel('add',true)"));
  assert.ok(js.includes('data-inv-empty-clear') && js.includes('data-inv-empty-add'));
  assert.ok(js.includes("LB('এখনো কোনো পণ্য নেই','No products yet')"));
  assert.ok(v161.includes('.inv-empty-ico{font-size:44px'));
  assert.ok(js.includes("appVersion:'v175'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
});
console.log('v161 mobile inventory list page tests passed.');

test('v163 desktop Sales/Quotation list: compact top, list is the page', () => {
  const fs=require('fs'),path=require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const v163 = css.slice(css.indexOf('/* v163 desktop Sales'));
  assert.ok(v163.length > 800, 'v163 css block present');
  // desktop-only scope: phone sheet (v159) and tablet layout untouched
  assert.ok(v163.includes('@media (min-width:1025px)'));
  assert.ok(css.includes('.hist-mobile-bar{display:grid;grid-template-columns:1fr 1fr'),
    'mobile filter bar kept');
  assert.ok(v163.includes('.hist-new-doc-desktop{display:none}'),
    'desktop new-doc button hidden below desktop width');
  // compact filter card + summary strip on top
  assert.ok(v163.includes('#screen-history .hist-search-wrap{display:flex'));
  assert.ok(v163.includes('#hist-summary .stat-card{display:flex;align-items:baseline'));
  assert.ok(v163.includes('#screen-history .hist-more-toggle{min-height:36px'),
    'More filters stays collapsed, just compact');
  // the list is the page: tall panel, sticky head/header, zebra, totals
  assert.ok(v163.includes('#screen-history .hist-list-panel{padding:0;min-height:440px'));
  assert.ok(v163.includes('max-height:calc(100dvh - 132px);overflow:auto'));
  assert.ok(v163.includes('#screen-history .hist-list-panel .table th{top:52px'));
  assert.ok(v163.includes('tbody tr:nth-child(even) td{background:#f5f9f5}'));
  assert.ok(v163.includes('td:nth-child(5)'));
  assert.ok(v163.includes('html[data-theme="dark"] #screen-history .hist-list-panel'));
  // desktop New sale/quotation button wired + label follows the tab, BN/EN
  assert.ok(html.includes('id="hist-new-doc-desktop"'));
  assert.ok(html.includes('class="btn-row hist-topbar"'));
  assert.ok(js.includes("$('hist-new-doc-desktop').onclick=histNewDoc"));
  assert.ok(js.includes("$('hist-new-doc-desktop-label')"));
  assert.ok(js.includes("appVersion:'v175'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
});
console.log('v163 desktop sales/quotation list tests passed.');

// v164 money-in + staff (AI run 5/10): payment split / due collection /
// staff ranking however phrased, cashier gate, no hijack.
test('ai payment split and staff ranking phrasings', () => {
  const data={products:[{id:'P1',nameBn:'চিনি',nameEn:'Sugar',stock:50,price:125,cost:100}],
    customers:[{name:'Jamal',balance:0,ledger:[
      {date:'2026-12-29',type:'payment',amount:500,method:'bkash'}]}],
    suppliers:[],returns:[{date:'2026-12-29',refundTotal:100,method:'cash'}],
    expenses:[],lostSales:[],purchaseOrders:[],
    sales:[
      {date:'2026-12-29',total:1000,profit:200,discount:0,items:[],
       soldBy:'Rahim (cashier)',
       payments:[{method:'cash',amount:600},{method:'bkash',amount:400}]},
      {date:'2026-12-29',total:2000,profit:300,discount:50,items:[],
       soldBy:'Karim (manager)',
       payments:[{method:'cash',amount:500},{method:'baki',amount:1500}]}]};
  ['আজ ক্যাশ কত, bKash কত এসেছে?','ajke cash koto bkash koto esheche',
   'how much cash and bkash came in today','টাকা কীভাবে এসেছে আজ?',
   'আজ নগদে কত পেলাম?','বাকি আদায় কত হলো আজ?'].forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'payment',q+' -> payment got '+a.intent);
    assert.ok(a.answerBn.includes('1,100'),q+' cash total');});
  const pay=L.aiAnswer('আজ ক্যাশ কত, bKash কত এসেছে?',data,'2026-12-29','cashier');
  assert.ok(pay.answerBn.includes('আদায় হয়েছে ৳500'),'due collection shown');
  assert.ok(pay.answerBn.includes('digital'),'digital share shown');
  ['কে সবচেয়ে বেশি বিক্রি করেছে?','ei mashe ke beshi bikri koreche',
   'which staff sold the most this month','কর্মীদের বিক্রি কেমন এই মাসে?']
   .forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'staff',q+' -> staff got '+a.intent);
    assert.ok(a.answerBn.includes('Karim'),q+' top seller');});
  const named=L.aiAnswer('Rahim কত বিক্রি করেছে?',data,'2026-12-29','owner');
  assert.strictEqual(named.intent,'staff');
  assert.ok(named.answerBn.includes('Rahim')&&!named.answerBn.includes('Karim'),
    'named staff only');
  const gate=L.aiAnswer('কে সবচেয়ে বেশি বিক্রি করেছে?',data,'2026-12-29','cashier');
  assert.ok(gate.answerBn.includes('Manager/Owner')&&
    !gate.answerBn.includes('Karim'),'staff ranking gated for cashier');
  // no hijack
  assert.strictEqual(L.aiAnswer('সবচেয়ে বেশি বিক্রি কোন পণ্যের?',data,'2026-12-29','owner').intent,'top');
  assert.strictEqual(L.aiAnswer('কার Due সবচেয়ে বেশি?',data,'2026-12-29','owner').intent,'due');
  assert.strictEqual(L.aiAnswer('আজকের বিক্রি কত?',data,'2026-12-29','owner').intent,'today');
  assert.strictEqual(L.aiAnswer('চিনি আছে?',data,'2026-12-29','owner').intent,'product');
  assert.ok(L.AI_SUGGESTIONS.some(x=>x.id==='payment'),'payment chip');
  assert.ok(L.AI_SUGGESTIONS.some(x=>x.id==='staff'),'staff chip');
});
console.log('v164 AI payment/staff tests passed.');

// v165 desktop Inventory list page (desktop layout run 2/5): compact
// grouped task tiles + stock list prominent, desktop scope only.
test('v165 desktop Inventory list: compact hub, list is the page', () => {
  const fs=require('fs'),path=require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const v165 = css.slice(css.indexOf('/* v165 desktop Inventory'));
  assert.ok(v165.length > 800, 'v165 css block present');
  // desktop-only scope: phone chip rail (v161) and tablet hub untouched
  assert.ok(v165.includes('@media (min-width:1025px)'));
  assert.ok(css.includes('#screen-inventory .inv-hub{display:flex;flex-wrap:nowrap;overflow-x:auto'),
    'mobile chip rail kept');
  assert.ok(css.includes('.inv-hub{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr))'),
    'tablet/base hub kept');
  // compact grouped tiles: all 14 tasks still present, two rows on desktop
  assert.strictEqual((html.match(/class="inv-task[ "]/g)||[]).length, 14, '14 inventory tasks kept');
  assert.ok(v165.includes('grid-template-columns:repeat(auto-fit,minmax(152px,1fr))'));
  assert.ok(v165.includes('#screen-inventory .inv-task{flex-direction:column'));
  assert.ok(v165.includes('#screen-inventory .inv-task:hover{transform:translateY(-2px)'));
  // compact stock toolbar + summary strip
  assert.ok(v165.includes('#inv-table-panel>h3,#inv-table-panel>.muted{display:none}'));
  assert.ok(v165.includes('#inv-table-panel .inv-stock-search{flex:1;min-width:0;min-height:46px'));
  assert.ok(v165.includes('#inv-table-panel .inv-filter-row .btn{min-height:40px'));
  assert.ok(v165.includes('#inv-table-panel .inv-stock-summary{margin:0 0 4px'));
  // the list is the page: tall scrolling rows, sticky header, zebra, money
  assert.ok(v165.includes('#inv-table-panel .table-wrap{max-height:calc(100dvh - 520px);min-height:300px'));
  assert.ok(v165.includes('#inv-table-panel .table th{top:0;z-index:2'));
  assert.ok(v165.includes('#inv-table-panel .table tbody tr:nth-child(even) td{background:#f5f9f5}'));
  assert.ok(v165.includes('#inv-table-panel .table td:nth-child(6)'));
  assert.ok(v165.includes('html[data-theme="dark"] #inv-table-panel .table tbody tr:hover td'));
  // print stays full-list, never clipped by the desktop scroll box
  assert.ok(v165.includes('#inv-table-panel .table-wrap{max-height:none;overflow:visible'));
  // version wiring
  assert.ok(js.includes("appVersion:'v175'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
});
console.log('v165 desktop inventory list tests passed.');

// v166 dead stock / worst sellers + customer segments (AI run 6/10):
// tied-up capital manager/owner only, customer spend/Due as existing
// due answers, however phrased, no hijack of top/entity/reorder/etc.
test('ai dead stock and customer segment phrasings', () => {
  const data={products:[
      {id:'P1',nameBn:'চিনি',nameEn:'Sugar',stock:50,price:125,cost:100,unit:'pcs',batches:[]},
      {id:'P2',nameBn:'পুরোনো বিস্কুট',nameEn:'Old Biscuit',stock:40,price:60,cost:50,unit:'pcs',batches:[{qty:40,expiry:'2027-01-05'}]},
      {id:'P3',nameBn:'ধীর চা',nameEn:'Slow Tea',stock:90,price:200,cost:150,unit:'pcs',batches:[]},
      {id:'P4',nameBn:'কখনো চলেনি সাবান',nameEn:'Never Soap',stock:20,price:80,cost:60,unit:'pcs',batches:[]}],
    customers:[{id:'C1',name:'রহিম উদ্দিন',balance:3000,limit:5000,ledger:[]},
      {id:'C2',name:'করিম',balance:0,ledger:[]},
      {id:'C3',name:'জামাল',balance:1000,ledger:[]}],
    suppliers:[],returns:[],expenses:[],lostSales:[],purchaseOrders:[],
    sales:[
      {date:'2026-12-28',total:5000,profit:1000,customerId:'C1',customerName:'রহিম উদ্দিন',
       items:[{productId:'P1',nameBn:'চিনি',nameEn:'Sugar',qty:40,price:125,cost:100}],payments:[]},
      {date:'2026-12-20',total:3000,profit:600,customerId:'C1',customerName:'রহিম উদ্দিন',
       items:[{productId:'P1',nameBn:'চিনি',nameEn:'Sugar',qty:24,price:125,cost:100}],payments:[]},
      {date:'2026-12-15',total:2000,profit:400,customerId:'C1',customerName:'রহিম উদ্দিন',
       items:[{productId:'P3',nameBn:'ধীর চা',nameEn:'Slow Tea',qty:2,price:200,cost:150}],payments:[]},
      {date:'2026-12-27',total:1500,profit:300,customerId:'C2',customerName:'করিম',
       items:[{productId:'P1',nameBn:'চিনি',nameEn:'Sugar',qty:12,price:125,cost:100}],payments:[]},
      {date:'2026-09-01',total:4000,profit:800,customerId:'C3',customerName:'জামাল',
       items:[{productId:'P2',nameBn:'পুরোনো বিস্কুট',nameEn:'Old Biscuit',qty:10,price:60,cost:50}],payments:[]}]};
  ['কোন পণ্য একদম চলে না?','কোন পণ্যে টাকা আটকে আছে?','dead stock কত টাকার?',
   'সবচেয়ে কম বিক্রি কোন পণ্যের?','slow moving products','kon ponno chole na',
   'শেষ ৯০ দিনে কোন পণ্য বিক্রি হয়নি?'].forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'dead',q+' -> dead got '+a.intent);
    assert.ok(a.answerBn.includes('পুরোনো বিস্কুট'),q+' dead item named');
    assert.ok(a.answerBn.includes('3,200'),q+' tied-up capital');});
  const dead=L.aiAnswer('কোন পণ্যে টাকা আটকে আছে?',data,'2026-12-29','owner');
  assert.ok(dead.answerBn.includes('14.75%'),'share of stock value');
  assert.ok(dead.answerBn.includes('কখনো বিক্রি হয়নি'),'never-sold distinguished');
  assert.ok(dead.answerBn.includes('ধীর চা')&&dead.answerBn.includes('কম চলছে'),
    'slow seller separated from dead');
  assert.ok(dead.answerBn.includes('ছাড় দিয়ে সরান'),'expiry-proximity action');
  assert.ok(dead.followUps.length>=2,'dead follow-up chips');
  // cashier: names/qty/last-sold only, no cost value anywhere
  const cashDead=L.aiAnswer('কোন পণ্য একদম চলে না?',data,'2026-12-29','cashier');
  assert.strictEqual(cashDead.intent,'dead');
  assert.ok(cashDead.answerBn.includes('পুরোনো বিস্কুট')&&
    cashDead.answerBn.includes('2026-09-01'),'cashier sees name + last sold');
  assert.ok(!cashDead.answerBn.includes('3,200')&&
    !cashDead.answerBn.includes('2,000')&&
    !cashDead.answerBn.includes('13,500'),'cashier sees no tied-up capital');
  ['সেরা কাস্টমার কারা?','top customers','কে সবচেয়ে বেশি কেনে?',
   'নিয়মিত কাস্টমার কারা?','হারানো কাস্টমার কারা?','inactive customers',
   'যারা আসে না এমন কাস্টমার'].forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'customers',q+' -> customers got '+a.intent);});
  const top=L.aiAnswer('সেরা কাস্টমার কারা?',data,'2026-12-29','owner');
  assert.ok(top.answerBn.includes('রহিম উদ্দিন')&&top.answerBn.includes('10,000'),
    'top customer spend');
  assert.ok(top.answerBn.includes('গড় বিল')&&top.answerBn.includes('Due ৳3,000'),
    'avg bill + due shown');
  assert.ok(top.answerBn.includes('নাম ধরে বিক্রির'),'concentration insight');
  const reg=L.aiAnswer('নিয়মিত কাস্টমার কারা?',data,'2026-12-29','owner');
  assert.ok(reg.answerBn.includes('রহিম উদ্দিন')&&reg.answerBn.includes('3টি বিল'),
    'regular segment by bills');
  const gone=L.aiAnswer('হারানো কাস্টমার কারা?',data,'2026-12-29','cashier');
  assert.ok(gone.answerBn.includes('জামাল')&&gone.answerBn.includes('2026-09-01')&&
    gone.answerBn.includes('4,000'),'inactive with last date + total spent');
  assert.ok(!gone.answerBn.includes('লাভ'),'no profit in customer answer');
  // no hijack: best sellers, named entity, reorder, expiry, payment,
  // staff, forecast, why, due ranking, demand stay put
  assert.strictEqual(L.aiAnswer('সবচেয়ে বেশি বিক্রি কোন পণ্যের?',data,'2026-12-29','owner').intent,'top');
  assert.strictEqual(L.aiAnswer('রহিমের বাকি কত?',data,'2026-12-29','owner').intent,'customer');
  assert.strictEqual(L.aiAnswer('চিনি আছে?',data,'2026-12-29','owner').intent,'product');
  assert.strictEqual(L.aiAnswer('চিনি চলে না কেন?',data,'2026-12-29','owner').intent,'product');
  assert.strictEqual(L.aiAnswer('কোন পণ্য শেষ হবে?',data,'2026-12-29','owner').intent,'reorder');
  assert.strictEqual(L.aiAnswer('মেয়াদ শেষ হবে কোন পণ্যের?',data,'2026-12-29','owner').intent,'expiry');
  assert.strictEqual(L.aiAnswer('আজ ক্যাশ কত, bKash কত এসেছে?',data,'2026-12-29','owner').intent,'payment');
  assert.strictEqual(L.aiAnswer('কে সবচেয়ে বেশি বিক্রি করেছে?',data,'2026-12-29','owner').intent,'staff');
  assert.strictEqual(L.aiAnswer('মাস শেষে বিক্রি কত হতে পারে?',data,'2026-12-29','owner').intent,'forecast');
  assert.strictEqual(L.aiAnswer('এই মাসে লাভ কম কেন?',data,'2026-12-29','owner').intent,'why');
  assert.strictEqual(L.aiAnswer('কার Due সবচেয়ে বেশি?',data,'2026-12-29','owner').intent,'due');
  assert.strictEqual(L.aiAnswer('কাস্টমার কী চেয়ে পায়নি?',data,'2026-12-29','owner').intent,'demand');
  assert.ok(L.AI_SUGGESTIONS.some(x=>x.id==='dead'),'dead chip');
  assert.ok(L.AI_SUGGESTIONS.some(x=>x.id==='customers'),'customers chip');
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  assert.ok(html.includes('app.js?v=175')&&html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('app.js?v=175'));
});
console.log('v166 AI dead stock/customer segment tests passed.');

// v167 desktop Dashboard hierarchy (desktop layout run 3/5): owner summary
// and alerts side by side, group-head tiles in a compact 4-column stat
// grid, chart/tables tightened; desktop scope only, no new strings.
test('v167 desktop Dashboard: key numbers and alerts on first screen', () => {
  const fs=require('fs'),path=require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const v167 = css.slice(css.indexOf('/* v167 desktop Dashboard'));
  assert.ok(v167.length > 800, 'v167 css block present');
  // desktop-only scope: phone dashboard (stacked) untouched
  assert.ok(v167.includes('@media (min-width:1025px)'));
  assert.ok(css.includes('.dash-cards{grid-template-columns:repeat(auto-fit,minmax(205px,1fr))'),
    'base/tablet dash cards kept');
  // two-column top zone: owner summary beside alerts, empty boxes hidden
  assert.ok(v167.includes('#screen-dashboard.active{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,.95fr)'));
  assert.ok(v167.includes('#screen-dashboard>#owner-summary-box{grid-column:1}'));
  assert.ok(v167.includes('#screen-dashboard>#alerts-centre-box{grid-column:2}'));
  assert.ok(v167.includes('#screen-dashboard>#alerts-centre-box:empty{display:none}'));
  assert.ok(v167.includes('#screen-dashboard .setup-banner[hidden]{display:none!important}'));
  // compact stat grid: group heads are label tiles, old span-2 reset
  assert.ok(v167.includes('#screen-dashboard .dash-cards{grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0}'));
  assert.ok(v167.includes('#screen-dashboard .dash-cards>*{grid-column:auto}'));
  assert.ok(v167.includes('#screen-dashboard .dash-group-head{grid-column:auto;flex-direction:column'));
  assert.ok(v167.includes('#screen-dashboard .dash-cards .stat-card:hover{transform:translateY(-2px)'));
  assert.ok(v167.includes('font-variant-numeric:tabular-nums'));
  // chart + stock tables: compact, zebra, right-aligned numbers, dark, print
  assert.ok(v167.includes('#screen-dashboard .chart{height:148px'));
  assert.ok(v167.includes('#screen-dashboard .grid-2 .table tbody tr:nth-child(even) td{background:#f5f9f5}'));
  assert.ok(v167.includes('#screen-dashboard .grid-2 .table td:not(:first-child){text-align:right'));
  assert.ok(v167.includes('html[data-theme="dark"] #screen-dashboard .grid-2 .table'));
  assert.ok(v167.includes('@media print{\n  #screen-dashboard.active{display:block}'));
  // all dashboard content kept: 4 group heads, owner/alerts/chart/tables
  assert.ok(js.includes("gh('💰'") && js.includes("gh('🛡️'"), 'group heads kept');
  assert.ok(html.includes('id="owner-summary-box"') && html.includes('id="alerts-centre-box"'));
  assert.ok(html.includes('id="dash-chart"') && html.includes('id="dash-low"') && html.includes('id="dash-exp"'));
  assert.ok(js.includes("appVersion:'v175'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
});
console.log('v167 desktop dashboard tests passed.');

// v168 peak-time / weekday pattern (AI run 7/10): busiest hour, best
// weekday, named-weekday detail however phrased; unknown-time bills
// excluded honestly; no hijack of today/entity/reorder/why/opening.
test('ai peak time and weekday phrasings', () => {
  const sale=(date,at,total)=>({date,at,total,profit:total*0.2,items:[],payments:[]});
  const data={products:[{id:'P1',nameBn:'চিনি',nameEn:'Sugar',stock:50,price:125,cost:100,unit:'pcs',batches:[]}],
    customers:[],suppliers:[],returns:[],expenses:[],lostSales:[],purchaseOrders:[],
    sales:[
      sale('2026-12-25','2026-12-25T13:00:00Z',8000),
      sale('2026-12-18','2026-12-18T13:00:00Z',7000),
      sale('2026-12-11','2026-12-11T13:00:00Z',9000),
      sale('2026-12-25','2026-12-25T03:00:00Z',1000),
      sale('2026-12-26','2026-12-26T05:00:00Z',4000),
      sale('2026-12-19','2026-12-19T05:00:00Z',3000),
      sale('2026-12-12','2026-12-12T05:00:00Z',5000),
      sale('2026-12-27','2026-12-27T04:00:00Z',2000),
      sale('2026-12-20','2026-12-20T04:00:00Z',2500),
      sale('2026-12-28','',1500)]};
  ['কোন সময়ে বিক্রি সবচেয়ে বেশি?','kon somoye bikri beshi hoy',
   'কোন দিনে বিক্রি বেশি হয়?','which weekday is best for sales',
   'দোকানে ভিড় কখন বেশি থাকে?','when is the shop busiest',
   'সকালে নাকি সন্ধ্যায় বিক্রি বেশি?','sokale naki sondhay bikri beshi'
  ].forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'peak',q+' -> peak got '+a.intent);
    assert.ok(a.answerBn.includes('19:00–20:00'),q+' peak hour');
    assert.ok(a.answerBn.includes('24,000'),q+' peak hour net');
    assert.ok(a.answerBn.includes('শুক্রবার'),q+' best weekday named');});
  const peak=L.aiAnswer('কোন সময়ে বিক্রি সবচেয়ে বেশি?',data,'2026-12-29','cashier');
  assert.strictEqual(peak.intent,'peak','cashier may ask peak time');
  assert.ok(peak.answerBn.includes('শান্ত ঘণ্টা 09:00–10:00'),'quiet hour');
  assert.ok(peak.answerBn.includes('জমজমাট সময় শুক্রবার 19:00–20:00'),'peak slot');
  assert.ok(peak.answerBn.includes('1টি বিলে সময় লেখা ছিল না'),'unknown-time honesty');
  assert.ok(peak.answerBn.includes('█'),'mini bar present');
  assert.ok(peak.followUps.length>=2,'peak follow-up chips');
  ['শুক্রবারে বিক্রি কেমন হয়?','shukrobare bikri kemon','how are fridays'
  ].forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'peak',q+' -> peak got '+a.intent);
    assert.ok(a.answerBn.includes('25,000'),q+' friday total');
    assert.ok(a.answerBn.includes('1 নম্বরে'),q+' friday rank');});
  const empty=L.aiAnswer('কোন সময়ে বিক্রি বেশি?',
    {products:[],customers:[],suppliers:[],sales:[],returns:[],expenses:[]},
    '2026-12-29','owner');
  assert.strictEqual(empty.intent,'peak');
  assert.ok(empty.answerBn.includes('সময়সহ কোনো বিলের হিসাব নেই'),'empty honesty');
  // no hijack
  assert.strictEqual(L.aiAnswer('আজকের বিক্রি কত?',data,'2026-12-29','owner').intent,'today');
  assert.strictEqual(L.aiAnswer('চিনি আছে?',data,'2026-12-29','owner').intent,'product');
  assert.strictEqual(L.aiAnswer('শুক্রবারে চিনি কেমন চলে?',data,'2026-12-29','owner').intent,'product');
  assert.strictEqual(L.aiAnswer('কোন পণ্য শেষ হবে?',data,'2026-12-29','owner').intent,'reorder');
  assert.strictEqual(L.aiAnswer('এই মাসে লাভ কম কেন?',data,'2026-12-29','owner').intent,'why');
  assert.notStrictEqual(L.aiAnswer('দোকান কখন খোলে?',data,'2026-12-29','owner').intent,'peak');
  assert.strictEqual(L.aiAnswer('সেরা কাস্টমার কারা?',data,'2026-12-29','owner').intent,'customers');
  assert.ok(L.AI_SUGGESTIONS.some(x=>x.id==='peak'),'peak chip');
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  assert.ok(html.includes('app.js?v=175')&&html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('app.js?v=175'));
});
console.log('v168 AI peak-time/weekday tests passed.');

// v169 desktop Reports hierarchy (desktop layout run 4/5): compact
// one-row hub tiles, group/toolbar/subnav/panel/table tightening;
// desktop scope only, no new strings, all 7 groups kept.
test('v169 desktop Reports: compact hub, report content on first screen', () => {
  const fs=require('fs'),path=require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const v169 = css.slice(css.indexOf('/* v169 desktop Reports'));
  assert.ok(v169.length > 800, 'v169 css block present');
  // desktop-only scope: phone/tablet reports (big hub, intro) untouched
  assert.ok(v169.includes('@media (min-width:1025px)'));
  assert.ok(css.includes('.rep-hub{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr))'),
    'base/tablet rep hub kept');
  assert.ok(css.includes('@media (max-width:480px){.rep-hub{grid-template-columns:1fr}}'),
    'phone rep hub kept');
  // compact hub: 4 tiles across on smaller desktops, 7 in one row wide
  assert.ok(v169.includes('#screen-reports .rep-intro{display:none}'));
  assert.ok(v169.includes('#screen-reports .rep-hub{grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px;padding:0}'));
  assert.ok(v169.includes('@media (min-width:1280px){\n  #screen-reports .rep-hub{grid-template-columns:repeat(7,minmax(0,1fr))}'));
  assert.ok(v169.includes('#screen-reports .rep-task{flex-direction:column;align-items:flex-start;gap:7px;'));
  assert.ok(v169.includes('min-height:116px;padding:12px 13px;border-radius:14px;'));
  assert.ok(v169.includes('#screen-reports .rep-task:hover{transform:translateY(-2px)'));
  assert.ok(v169.includes('box-shadow:inset 0 3px 0 var(--primary)'));
  // group head, toolbar, pill subnav, panel heading separation
  assert.ok(v169.includes('#screen-reports .rep-group-head{align-items:center;margin-bottom:10px}'));
  assert.ok(v169.includes('#screen-reports .rep-toolbar input,#screen-reports .rep-toolbar select{min-height:40px}'));
  assert.ok(v169.includes('#screen-reports .rep-subbtn{min-height:42px;padding:8px 16px;font-size:14px;border-radius:999px;'));
  assert.ok(v169.includes('#screen-reports .rep-group .panel>h3{font-size:16.5px;margin:0 0 10px;padding-bottom:8px;'));
  assert.ok(v169.includes('#screen-reports .rep-subbtn:focus-visible{outline:3px solid #f5b921;outline-offset:2px}'));
  // readable tables: zebra, hover, tabular numbers, strong total, dark, print
  assert.ok(v169.includes('#screen-reports .rep-group .table tbody tr:nth-child(even) td{background:#f5f9f5}'));
  assert.ok(v169.includes('#screen-reports .rep-group .table tbody tr:hover td{background:#eaf4ec}'));
  assert.ok(v169.includes('font-variant-numeric:tabular-nums'));
  assert.ok(v169.includes('#screen-reports .rep-group .table tfoot td{font-weight:800;background:#eef6f0;'));
  assert.ok(v169.includes('html[data-theme="dark"] #screen-reports .rep-group .table'));
  assert.ok(v169.includes('@media print{\n  #screen-reports .rep-hub,#screen-reports .rep-subnav{display:none}'));
  // all report groups kept, nothing removed
  ['rep-group-period','rep-group-money','rep-group-profit','rep-group-sales',
   'rep-group-expense','rep-group-dayend'].forEach(id =>
    assert.ok(html.includes('id="' + id + '"'), id + ' kept'));
  assert.ok((html.match(/class="rep-chip rep-task/g) || []).length >= 7, '7 hub tiles kept');
  assert.ok(js.includes("appVersion:'v175'"));
  assert.ok(html.includes('app.js?v=175') && html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177') && sw.includes('app.js?v=175') && sw.includes('styles.css?v=116'));
});
console.log('v169 desktop reports tests passed.');

// v170 reorder cost + supplier payable (AI run 8/10): cash needed for
// the next order grouped by supplier with old payable added, and who
// is owed what / bought from most, however phrased; cost and payable
// stay Manager/Owner money; no hijack of reorder/entity/due/dead/why.
test('ai reorder cost and supplier payable phrasings', () => {
  const data={products:[
    {id:'P1',nameBn:'চিনি',nameEn:'Sugar',stock:5,lowAt:10,cost:100,price:125,unit:'pcs',supplierId:'S1',batches:[]},
    {id:'P2',nameBn:'চাল',nameEn:'Rice',stock:0,lowAt:20,cost:60,price:75,unit:'pcs',supplierId:'S2',batches:[]},
    {id:'P3',nameBn:'তেল',nameEn:'Oil',stock:100,lowAt:10,cost:150,price:190,unit:'pcs',supplierId:'S1',batches:[]},
    {id:'P4',nameBn:'ডাল',nameEn:'Dal',stock:8,lowAt:5,cost:80,price:105,unit:'pcs',supplierId:'',batches:[]}],
    customers:[{id:'C1',name:'রহিম',phone:'01711000000',balance:3000,limit:5000,ledger:[{date:'2026-12-20'}]}],
    suppliers:[{id:'S1',name:'Rahim Traders',due:5000,creditBalance:0},
               {id:'S2',name:'Karim Enterprise',due:12000,creditBalance:0},
               {id:'S3',name:'Noor Store',due:0,creditBalance:500}],
    sales:[
      {date:'2026-12-20',total:7500,profit:1500,items:[{productId:'P1',nameBn:'চিনি',nameEn:'Sugar',qty:60,price:125}],payments:[{method:'cash',amount:7500}]},
      {date:'2026-12-21',total:2250,profit:450,items:[{productId:'P2',nameBn:'চাল',nameEn:'Rice',qty:30,price:75}],payments:[{method:'bkash',amount:2250}]},
      {date:'2026-12-22',total:5700,profit:1200,items:[{productId:'P3',nameBn:'তেল',nameEn:'Oil',qty:30,price:190}],payments:[{method:'cash',amount:5700}]}],
    returns:[],expenses:[],lostSales:[],purchaseOrders:[],
    purchases:[
      {supplierName:'Rahim Traders',date:'2026-12-20',qty:50,cost:100,paid:3000,productName:'Sugar'},
      {supplierName:'Karim Enterprise',date:'2026-12-10',qty:100,cost:60,paid:0,productName:'Rice'},
      {supplierName:'Rahim Traders',date:'2026-11-01',qty:10,cost:100,paid:1000,productName:'Sugar'}]};
  ['order দিতে কত টাকা লাগবে?','মাল কিনতে কত টাকা লাগবে?',
   'order dite koto taka lagbe','how much will the reorder cost',
   'মাল আনতে হাতে কত টাকা রাখতে হবে?','stock তুলতে বাজেট কত লাগবে?'
  ].forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'reordercost',q+' -> reordercost got '+a.intent);
    assert.ok(a.answerBn.includes('6,660'),q+' total order cost');
    assert.ok(a.answerBn.includes('জরুরি')&&a.answerBn.includes('6,100'),q+' urgent subtotal');
    assert.ok(a.answerBn.includes('Karim Enterprise')&&a.answerBn.includes('আগের দেয়'),q+' supplier split + old payable');
    assert.ok(a.answerBn.includes('23,660'),q+' cash needed incl old payable');
    assert.ok(a.followUps.length>=2,q+' follow-up chips');});
  const cover30=L.aiAnswer('৩০ দিনের জন্য order দিতে কত লাগবে?',data,'2026-12-29','owner');
  assert.strictEqual(cover30.intent,'reordercost');
  assert.ok(cover30.answerBn.includes('30 দিন')&&cover30.answerBn.includes('9,660'),'30-day cover costs more');
  const combined=L.aiAnswer('order দিতে কত টাকা লাগবে, কোন supplier-এর কাছে কত দেয়?',data,'2026-12-29','owner');
  assert.strictEqual(combined.intent,'reordercost','combined question -> reorder cost');
  assert.ok(combined.answerBn.includes('17,000'),'combined shows old payable total');
  const scoped=L.aiAnswer('চিনি কিনতে কত টাকা লাগবে?',data,'2026-12-29','owner');
  assert.strictEqual(scoped.intent,'reordercost','named product order cost');
  assert.ok(scoped.answerBn.includes('2,500')&&!scoped.answerBn.includes('6,660'),'scoped to sugar only');
  const cashierCost=L.aiAnswer('order দিতে কত টাকা লাগবে?',data,'2026-12-29','cashier');
  assert.strictEqual(cashierCost.intent,'reordercost','cashier may ask order list');
  assert.ok(cashierCost.answerBn.includes('চিনি')&&!cashierCost.answerBn.includes('৳'),'cashier sees items/qty, no money');
  const cashierList=L.aiAnswer('কোন পণ্য শেষ হবে?',data,'2026-12-29','cashier');
  assert.ok(!cashierList.answerBn.includes('আনুমানিক খরচ'),'cashier order list hides cost');
  ['কোন supplier-কে কত টাকা দিতে হবে?','supplier দের মোট কত দিতে হবে?',
   'supplier der koto taka dite hobe','how much do we owe suppliers',
   'সাপ্লায়ারদের বাকি কত?'
  ].forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    assert.strictEqual(a.intent,'supplier',q+' -> supplier got '+a.intent);
    assert.ok(a.answerBn.includes('17,000'),q+' total payable');
    assert.ok(a.answerBn.includes('সবচেয়ে বেশি Karim Enterprise'),q+' top payable named');
    assert.ok(a.answerBn.includes('2026-12-10'),q+' last purchase date');});
  const buyMost=L.aiAnswer('কার কাছ থেকে সবচেয়ে বেশি মাল কিনি?',data,'2026-12-29','owner');
  assert.strictEqual(buyMost.intent,'supplier','buy-most -> supplier');
  assert.ok(buyMost.answerBn.includes('সবচেয়ে বেশি কেনা Karim Enterprise'),'ranked by purchase volume');
  const named=L.aiAnswer('Karim Enterprise-কে কত দিতে হবে?',data,'2026-12-29','owner');
  assert.strictEqual(named.intent,'supplier','named supplier');
  assert.ok(named.answerBn.includes('12,000')&&named.answerBn.includes('2026-12-10')
    &&named.answerBn.includes('3,600'),'named: due + last purchase + reorder need');
  const cashierSup=L.aiAnswer('কোন supplier-কে কত দিতে হবে?',data,'2026-12-29','cashier');
  assert.strictEqual(cashierSup.intent,'supplier');
  assert.ok(cashierSup.answerBn.includes('Manager/Owner')&&!cashierSup.answerBn.includes('17,000'),'cashier supplier gate');
  const emptySup=L.aiAnswer('কোন supplier-কে কত দিতে হবে?',
    {products:[],customers:[],suppliers:[],sales:[],returns:[],expenses:[],purchases:[]},
    '2026-12-29','owner');
  assert.strictEqual(emptySup.intent,'supplier');
  assert.ok(emptySup.answerBn.includes('কোনো supplier-এর হিসাব লেখা নেই'),'empty supplier honesty');
  const noOrder=L.aiAnswer('order দিতে কত টাকা লাগবে?',
    {products:[{id:'P9',nameBn:'লবণ',nameEn:'Salt',stock:50,lowAt:5,cost:20,price:30,unit:'pcs',batches:[]}],
     customers:[],suppliers:[],sales:[],returns:[],expenses:[],purchaseOrders:[],purchases:[]},
    '2026-12-29','owner');
  assert.strictEqual(noOrder.intent,'reordercost');
  assert.ok(noOrder.answerBn.includes('টাকা লাগবে না'),'nothing-to-order honesty');
  // no hijack
  assert.strictEqual(L.aiAnswer('কোন পণ্য শেষ হবে?',data,'2026-12-29','owner').intent,'reorder');
  assert.strictEqual(L.aiAnswer('চিনি আছে?',data,'2026-12-29','owner').intent,'product');
  assert.strictEqual(L.aiAnswer('রহিমের বাকি কত?',data,'2026-12-29','owner').intent,'customer');
  assert.strictEqual(L.aiAnswer('কার Due সবচেয়ে বেশি?',data,'2026-12-29','owner').intent,'due');
  assert.strictEqual(L.aiAnswer('আজকের বিক্রি কত টাকা?',data,'2026-12-29','owner').intent,'today');
  assert.strictEqual(L.aiAnswer('কোন পণ্যে টাকা আটকে আছে?',data,'2026-12-29','owner').intent,'dead');
  assert.strictEqual(L.aiAnswer('এই মাসে লাভ কম কেন?',data,'2026-12-29','owner').intent,'why');
  assert.strictEqual(L.aiAnswer('মাস শেষে বিক্রি কত হতে পারে?',data,'2026-12-29','owner').intent,'forecast');
  assert.ok(L.AI_SUGGESTIONS.some(x=>x.id==='ordercost'),'ordercost chip');
  assert.ok(L.AI_SUGGESTIONS.some(x=>x.id==='supplier'),'supplier chip');
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  assert.ok(html.includes('app.js?v=175')&&html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('app.js?v=175'));
  assert.ok(js.includes("appVersion:'v175'"));
});
console.log('v170 AI reorder-cost/supplier tests passed.');

// v171 desktop POS/Sell workspace (desktop layout run 5/5, final):
// real F2/F9/F8 shortcuts shown as kbd key caps + desktop cart tightened
// so checkout stays on the first screen; mobile untouched.
test('v171 desktop POS: kbd shortcut caps and first-screen checkout', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  // advertised shortcuts really exist in the key handler
  assert.ok(js.includes("e.key==='F2'")&&js.includes("e.key==='F9'")&&js.includes("e.key==='F8'"),
    'F2/F9/F8 handlers exist');
  assert.ok(html.includes('<kbd>F2</kbd>')&&html.includes('<kbd>F9</kbd>')&&html.includes('<kbd>F8</kbd>'),
    'kbd caps in POS hints');
  assert.ok(html.includes('aria-keyshortcuts="F2"')&&html.includes('aria-keyshortcuts="F9"')&&
    html.includes('aria-keyshortcuts="F8"'),'aria-keyshortcuts on search/hold/checkout');
  // BN/EN labels beside the caps
  assert.ok(html.includes('data-bn="পণ্য খুঁজুন" data-en="Find product"'));
  assert.ok(html.includes('data-bn="চেকআউট / কোটেশন সেভ" data-en="Checkout / save quotation"'));
  const v171=css.slice(css.indexOf('/* v171 desktop POS'));
  assert.ok(v171.length>800,'v171 css block present');
  assert.ok(v171.includes('@media (min-width:1025px)'),'desktop scoped');
  assert.ok(v171.includes('#screen-pos kbd{'),'kbd chip style');
  assert.ok(v171.includes('html[data-theme="dark"] #screen-pos kbd'),'dark kbd');
  assert.ok(v171.includes('#screen-pos .pos-sec{padding:6px 13px 7px}'),'compact cart sections');
  assert.ok(v171.includes('#screen-pos .referral-row{display:flex'),'referral one line');
  assert.ok(v171.includes('#screen-pos .pos-actions .btn{min-height:52px}'),'big action buttons kept');
  assert.ok(!v171.includes('bottom-nav')&&!v171.includes('max-width:700px'),'mobile untouched');
  assert.ok(html.includes('app.js?v=175')&&html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('app.js?v=175')&&sw.includes('styles.css?v=116'));
  assert.ok(js.includes("appVersion:'v175'"));
});
console.log('v171 desktop POS workspace tests passed.');

// v172 AI answer cards (AI run 9/10): structured reply rendering —
// headline, card rows, real mini-bars, highlighted figures, avatar
// orb, streaming reveal on the latest reply, copy action, greeting
// empty state. Rendering is pure + escaped; understanding unchanged.
test('ai answer cards render structured, escaped, streamable', () => {
  const h=L.aiAnswerHtml('💰 আজকের বিক্রি ৳12,500.00 (মার্জিন 22.5%)\n'+
    '• চিনি ████████ ৳3,000.00\n• ডাল ███ ৳900.00\n⚠️ স্টক কম\n'+
    'নাম <script>alert(1)</'+'script> & "x"',true);
  assert.ok(h.includes('class="ai-head ai-in"'),'headline first line');
  assert.ok(h.includes('<b class="ai-num">৳12,500.00</b>'),'money highlighted');
  assert.ok(h.includes('<b class="ai-num">22.5%</b>'),'percent highlighted');
  assert.ok(h.includes('class="ai-row ai-in"'),'bullet becomes card row');
  assert.ok(h.includes('style="width:80%"')&&h.includes('style="width:30%"'),
    'block bars become real mini-bars');
  assert.ok(!h.includes('█'),'no raw block chars left');
  assert.ok(h.includes('ai-row-warn'),'warning line tinted');
  assert.ok(h.includes('&lt;script&gt;')&&!h.includes('<script>'),'escaped');
  assert.ok(h.includes('--d:70ms'),'stream stagger delays');
  const plain=L.aiAnswerHtml('শিরোনাম\n• এক',false);
  assert.ok(!plain.includes('ai-in')&&!plain.includes('--d:'),'no stream when not latest');
  assert.strictEqual(L.aiAnswerHtml('',false),'');
  assert.strictEqual(L.aiAnswerHtml(null,false),'');
  // phrasing set: real answers in BN/EN/Banglish all render as cards
  const data={products:[{id:'P1',nameBn:'চিনি',nameEn:'Sugar',stock:5,lowAt:10,
      cost:100,price:125,unit:'pcs',batches:[]}],
    customers:[],suppliers:[],sales:[{id:'S1',date:'2026-12-29',total:1250,
      paid:1250,items:[{productId:'P1',qty:10,price:125,cost:100}],
      payments:[{method:'cash',amount:1250}],cashier:'Owner'}],
    returns:[],purchaseOrders:[],purchases:[],expenses:[],
    recurringExpenses:[],cheques:[],lostSales:[],settings:{}};
  ['আজকের বিক্রি কত?','ajke bikri koto?','how much sold today?',
   'কোন সময়ে বিক্রি বেশি?','কোন পণ্য শেষ হবে?'].forEach(q=>{
    const a=L.aiAnswer(q,data,'2026-12-29','owner');
    const html=L.aiAnswerHtml(a.answerBn,true);
    assert.ok(html.includes('ai-head'),q+' renders headline');
    assert.ok(!html.includes('<script'),q+' safe');
  });
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  assert.ok(js.includes('aiAnswerHtml(LB(m.bn,m.en),isLast)'),'render uses cards, stream latest only');
  assert.ok(js.includes('data-ai-copy')&&js.includes('ai-copy-btn'),'copy action per reply');
  assert.ok(js.includes('ai-orb')&&js.includes('ai-empty'),'orb + greeting empty state');
  assert.ok(js.includes('ai-typing-label'),'typing label beside dots');
  assert.ok(css.includes('.ai-row{')&&css.includes('.ai-bar i{')&&
    css.includes('@keyframes aiIn'),'card/bar/stream css');
  assert.ok(css.includes('html[data-theme="dark"] .ai-row{'),'dark card rows');
  assert.ok(css.includes('@media (prefers-reduced-motion:reduce){.ai-in{animation:none}}'),
    'reduced motion respected');
  assert.ok(html.includes('app.js?v=175')&&html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('app.js?v=175'));
  assert.ok(js.includes("appVersion:'v175'"));
});
console.log('v172 AI answer-card tests passed.');

// v173 returns + discount deep-dive (AI run 10/10, final): the last
// shallow answers become period-true leak analysis however phrased —
// return rate/products/reasons/repeat customers, discount %/givers/
// big bills, combined leak beside profit; discount money stays
// Manager/Owner, why/expiry/payment/dead keep their questions.
test('ai returns + discount deep-dive however phrased', () => {
  const data={products:[{id:'P1',nameBn:'চিনি',nameEn:'Sugar',stock:50,
      lowAt:10,cost:100,price:125,unit:'pcs',batches:[]},
    {id:'P2',nameBn:'দুধ',nameEn:'Milk',stock:20,lowAt:5,cost:60,
      price:80,unit:'pcs',batches:[]}],
    customers:[{id:'C1',name:'রহিম',due:500,ledger:[]}],
    suppliers:[{id:'SU1',name:'ABC Traders',due:2000,creditBalance:0}],
    sales:[
      {id:'S1',date:'2026-12-28',invoice:'INV-1',customerName:'রহিম',
        soldBy:'Karim',subtotal:10000,discount:800,coupon:{amount:200},
        total:9000,profit:1800,items:[{productId:'P1',nameBn:'চিনি',
        nameEn:'Sugar',qty:40,price:125,cost:100}],
        payments:[{method:'cash',amount:9000}]},
      {id:'S2',date:'2026-12-27',invoice:'INV-2',customerName:'Walk-in',
        soldBy:'Owner',subtotal:5000,discount:100,total:4900,profit:900,
        items:[{productId:'P2',nameBn:'দুধ',nameEn:'Milk',qty:20,
        price:80,cost:60}],payments:[{method:'bkash',amount:4900}]},
      {id:'S3',date:'2026-12-20',invoice:'INV-3',customerName:'করিমা',
        soldBy:'Karim',subtotal:2000,discount:0,total:2000,profit:400,
        items:[],payments:[{method:'cash',amount:2000}]}],
    returns:[
      {id:'R1',date:'2026-12-28',invoice:'INV-1',customerName:'রহিম',
        refundTotal:1250,method:'cash',reason:'নষ্ট',processedBy:'Karim',
        items:[{productId:'P1',nameBn:'চিনি',nameEn:'Sugar',qty:10,
        price:125,restock:false}]},
      {id:'R2',date:'2026-12-26',invoice:'INV-2',customerName:'রহিম',
        refundTotal:400,method:'bkash',reason:'নষ্ট',processedBy:'Owner',
        items:[{productId:'P2',nameBn:'দুধ',nameEn:'Milk',qty:5,price:80}]},
      {id:'R3',date:'2026-12-25',invoice:'INV-3',customerName:'করিমা',
        refundTotal:250,method:'due',reason:'ভুল পণ্য',
        processedBy:'Karim',items:[{productId:'P1',nameBn:'চিনি',
        nameEn:'Sugar',qty:2,price:125}]}],
    purchaseOrders:[],purchases:[],expenses:[],recurringExpenses:[],
    cheques:[],lostSales:[],settings:{}};
  const ask=(q,role,ctx)=>L.aiAnswer(q,data,'2026-12-29',role||'owner',ctx);
  // phrasing set: BN / Banglish / EN / indirect all land on leak
  ['এই মাসে ফেরত আর ছাড়ে কত গেছে?','ফেরত কত গেছে?',
   'কোন পণ্য বারবার ফেরত আসে?','ei mashe ferot koto geche?',
   'how much discount did we give this month?',
   'কে সবচেয়ে বেশি ছাড় দিয়েছে?','chhar koto dilam ei mashe?',
   'কুপনে কত গেছে?','আজ ফেরত কত?','গত মাসে ছাড় কত ছিল?',
   'কত ছাড় দিয়েছি এই মাসে?'].forEach(q=>{
    assert.strictEqual(ask(q).intent,'leak',q);});
  const both=ask('এই মাসে ফেরত আর ছাড়ে কত গেছে?');
  assert.ok(both.answerBn.includes('ফেরত 3টি · মোট ৳1,900.00'),'refund total');
  assert.ok(both.answerBn.includes('বিক্রির 11.95%'),'return rate');
  assert.ok(both.answerBn.includes('চিনি ██████████ 2বার ফিরেছে'),'top returned + bar');
  assert.ok(both.answerBn.includes('কারণ: নষ্ট 2বার'),'reasons');
  assert.ok(both.answerBn.includes('বারবার ফেরত দিয়েছেন: রহিম 2বার'),'repeat customer');
  assert.ok(both.answerBn.includes('স্টকে ফেরেনি'),'not restocked flagged');
  assert.ok(both.answerBn.includes('ছাড় গেছে ৳1,100.00'),'discount total incl coupon');
  assert.ok(both.answerBn.includes('মোট দামের 6.47%'),'discount pct of gross');
  assert.ok(both.answerBn.includes('Karim ██████████ ছাড় ৳1,000.00'),'top giver');
  assert.ok(both.answerBn.includes('🔴 বড় ছাড়'),'big discount flagged');
  assert.ok(both.answerBn.includes('দুটো মিলিয়ে এই মাসে গেছে ৳3,000.00'),'combined leak');
  assert.ok(both.answerBn.includes('লাভ ৳3,100.00'),'leak beside profit');
  assert.ok(both.answerEn.includes('Together this month'),'EN combined');
  assert.ok(both.followUps.length>=2,'follow-up chips');
  // period truth: today has no returns; last month no sales
  assert.ok(ask('আজ ফেরত কত?').answerBn.includes('আজ কোনো ফেরত হয়নি'),'today honest');
  assert.ok(ask('গত মাসে ছাড় কত ছিল?').answerBn.includes('গত মাসে কোনো বিক্রি নেই'),'last month honest');
  // follow-up inherits leak
  const f=ask('আর গত মাসে?','owner',{intent:both.intent,period:both.period});
  assert.strictEqual(f.intent,'leak','follow-up inherits');
  // cashier: returns picture kept, discount money gated, no profit
  const cash=ask('ফেরত আর ছাড়ে কত গেছে?','cashier');
  assert.ok(cash.answerBn.includes('মোট ৳1,900.00'),'cashier returns total kept');
  assert.ok(cash.answerBn.includes('Manager/Owner দেখতে পারবেন'),'cashier discount gate');
  assert.ok(!cash.answerBn.includes('৳1,100.00')&&
    !cash.answerBn.includes('লাভ ৳'),'cashier sees no discount/profit money');
  assert.ok(!cash.answerBn.includes('কারণ:'),'cashier no reason breakdown');
  // empty data honesty
  const empty=Object.assign({},data,{sales:[],returns:[]});
  const ea=L.aiAnswer('ফেরত আর ছাড়ে কত গেছে?',empty,'2026-12-29','owner');
  assert.ok(ea.answerBn.includes('কোনো ফেরত হয়নি')&&
    ea.answerBn.includes('কোনো বিক্রি নেই'),'empty honest');
  // non-hijack: neighbours keep their questions
  assert.strictEqual(ask('এই মাসে লাভ কম কেন, ছাড় বেশি?').intent,'why','why keeps causal');
  assert.strictEqual(ask('মেয়াদ শেষের পণ্যে ছাড় কত দেব?').intent,'expiry','expiry keeps markdown');
  assert.strictEqual(ask('আজ ক্যাশ কত, bKash কত এসেছে?').intent,'payment','payment kept');
  assert.strictEqual(ask('আজকের বিক্রি কত?').intent,'today','today kept');
  assert.strictEqual(ask('কোন পণ্য একদম চলে না?').intent,'dead','dead kept');
  assert.strictEqual(ask('সেরা কাস্টমার কারা?').intent,'customers','customers kept');
  assert.strictEqual(ask('মাস শেষে বিক্রি কত হতে পারে?').intent,'forecast','forecast kept');
  assert.strictEqual(ask('কে সবচেয়ে বেশি বিক্রি করেছে?').intent,'staff','staff kept');
  assert.strictEqual(ask('কোন supplier-কে কত দিতে হবে?').intent,'supplier','supplier kept');
  assert.notStrictEqual(ask('চিনিতে কত ছাড় দিলে ভালো হবে?').intent,'leak',
    'giving-advice is not a records question');
  // chip + help + version guards
  assert.ok(L.AI_SUGGESTIONS.some(s=>s.id==='leak'),'leak chip present');
  assert.strictEqual(L.AI_SUGGESTIONS.length,19,'19 chips');
  const help=ask('তুমি কী কী পারো?');
  assert.ok(help.answerBn.includes('ফেরত ও ছাড়ে কত গেছে'),'help BN mentions leak');
  assert.ok(help.answerEn.includes('returns and discount'),'help EN mentions leak');
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  assert.ok(js.includes('aiLeakAnswer:aiLeakAnswer'),'exported');
  assert.ok(html.includes('app.js?v=175')&&html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('app.js?v=175'));
  assert.ok(js.includes("appVersion:'v175'"));
});
console.log('v173 AI returns+discount tests passed.');

// v174: PWA popup after every login until installed + visible install
// button + collapsed sidebar foot (language/user chip no overlap).
test('v174 pwaPopupDecision', () => {
  assert.deepStrictEqual(L.pwaPopupDecision({standalone:true,hasPrompt:true}),
    {show:false,mode:'installed'});
  assert.deepStrictEqual(L.pwaPopupDecision({installedFlag:true}),
    {show:false,mode:'installed'});
  assert.deepStrictEqual(L.pwaPopupDecision({dismissed:true,hasPrompt:true}),
    {show:false,mode:'dismissed'});
  assert.deepStrictEqual(L.pwaPopupDecision({hasPrompt:true}),
    {show:true,mode:'prompt'});
  assert.deepStrictEqual(L.pwaPopupDecision({isIOS:true}),
    {show:true,mode:'ios'});
  assert.deepStrictEqual(L.pwaPopupDecision({}),
    {show:true,mode:'manual'});
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  // visible install buttons (sidebar + mobile), popup modal present
  assert.ok(html.includes('id="pwa-install-side"')&&html.includes('App Install করুন'));
  assert.ok(html.includes('id="pwa-install-mobile"'));
  assert.ok(html.includes('id="pwa-popup"')&&html.includes('id="pwa-popup-later"'));
  assert.ok(html.includes('id="user-avatar"')&&html.includes('id="user-chip-label"'));
  // popup wired after login, dismissal cleared on lock, installed remembered
  assert.ok(js.includes('maybeShowPwaPopup')&&js.includes('ssp-pwa-installed'));
  assert.ok(js.includes("sessionStorage.removeItem('ssp-pwa-popup-dismissed')"));
  assert.ok(js.includes('Add to Home Screen'),'iOS steps present');
  assert.ok(js.includes('pwaPopupDecision:pwaPopupDecision'),'exported');
  // collapsed foot: icon-only fixed width, label hidden
  assert.ok(css.includes('.layout.sidebar-collapsed #user-chip-label{display:none}'));
  assert.ok(css.includes('.layout.sidebar-collapsed #lang-toggle'));
  assert.ok(html.includes('app.js?v=175')&&html.includes('styles.css?v=116'));
  assert.ok(sw.includes('supershop-pos-v177')&&sw.includes('app.js?v=175'));
  assert.ok(js.includes("appVersion:'v175'"));
});
console.log('v174 PWA popup + sidebar foot tests passed.');

// v174 cart user-friendly pass: stepper around qty, visible remove,
// discount quick chips, richer empty state, checkout count.
test('v174 cart friendly', () => {
  const fs=require('fs'),path=require('path');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  assert.ok(js.includes('qty-stepper')&&js.includes('data-dec')&&js.includes('data-inc'));
  assert.ok(js.includes("LB('সরান','Remove')"),'visible remove label');
  assert.ok(js.includes('cart-empty-hints'),'empty hints');
  assert.ok(html.includes('disc-chip')&&html.includes('data-disc="10"'));
  assert.ok(js.includes("querySelectorAll('.disc-chip')"),'chips wired');
  assert.ok(css.includes('.qty-ctrl button{width:52px;height:52px'));
  assert.ok(css.includes('@media (max-width:900px)')&&css.includes('.qty-ctrl button{width:56px'));
});
console.log('v174 cart tests passed.');

// v175 DHM-style quotation/sell form: table cart, coloured totals bar,
// submit-quotation label; strip maths is a pure function of calcTotals.
test('v175 cartStripSummary', () => {
  assert.deepStrictEqual(
    L.cartStripSummary([{qty:2},{qty:0.5},{qty:3}],
      {subtotal:1000,discount:100,couponDiscount:50,vat:30,total:850}),
    {qty:5.5,lines:3,gross:1000,discount:150,vat:30,net:850});
  assert.deepStrictEqual(L.cartStripSummary([],{}),
    {qty:0,lines:0,gross:0,discount:0,vat:0,net:0});
  const base=L.calcTotals([{price:115,qty:2,vatRate:15}],10);
  const strip=L.cartStripSummary([{qty:2}],base);
  assert.strictEqual(strip.net,base.total);
  assert.strictEqual(strip.discount,base.discount);
});
test('v175 form design wired', () => {
  const fs=require('fs'),path=require('path');
  const js=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
  assert.ok(js.includes('cart-table-head')&&js.includes("LB('পণ্য','Product')"));
  assert.ok(js.includes("LB('✓ কোটেশন জমা দিন · ','✓ Submit quotation · ')"));
  assert.ok(js.includes('strip-qty')&&js.includes('strip-net')&&js.includes('totals-detail'));
  assert.ok(css.includes('#screen-pos .strip-net{background:#0a6b34}'));
  assert.ok(css.includes('html[data-theme="dark"] #screen-pos .cart-line'));
  assert.ok(css.includes('@media (max-width:900px)')&&css.includes('#screen-pos .product-grid{grid-template-columns:repeat(2'));
  assert.ok(js.includes("appVersion:'v175'"));
});
console.log('v175 form tests passed.');
