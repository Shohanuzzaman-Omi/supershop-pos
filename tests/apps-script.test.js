'use strict';
/* Mocked Apps Script harness: runs apps-script/Code.gs in Node with fake
   SpreadsheetApp/LockService/ContentService/PropertiesService, so the
   multi-branch ingest (idempotency, conflicts, transfer legs, tokens,
   rollup) is verified without a live Google account.
   Run: node tests/apps-script.test.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const L = require('../app.js');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

function makeSheet(name) {
  return {
    _name: name, rows: [],
    getName() { return this._name; },
    getLastRow() { return this.rows.length; },
    getLastColumn() { return this.rows.reduce((m,r)=>Math.max(m,r.length),0); },
    appendRow(r) { this.rows.push(r.slice()); },
    setFrozenRows() {},
    getRange(row, col, numRows, numCols) {
      const sheet = this;
      return {
        getValues() {
          const out = [];
          for (let i = 0; i < numRows; i++) {
            const r = [];
            for (let j = 0; j < numCols; j++)
              r.push((sheet.rows[row - 1 + i] || [])[col - 1 + j] ?? '');
            out.push(r);
          }
          return out;
        },
        setValues(vals) {
          vals.forEach((v, i) => {
            const idx = row - 1 + i;
            sheet.rows[idx] = sheet.rows[idx] || [];
            v.forEach((cell, j) => { sheet.rows[idx][col - 1 + j] = cell; });
          });
        },
        setNumberFormat() { return this; },
        setValue(v) {
          sheet.rows[row - 1] = sheet.rows[row - 1] || [];
          sheet.rows[row - 1][col - 1] = v;
        },
        clearContent() {
          for (let i = 0; i < numRows; i++)
            for (let j = 0; j < numCols; j++)
              if (sheet.rows[row - 1 + i]) sheet.rows[row - 1 + i][col - 1 + j] = '';
          // trailing blank rows no longer count
          while (sheet.rows.length && sheet.rows[sheet.rows.length - 1].every(c => c === '' || c == null))
            sheet.rows.pop();
        },
      };
    },
  };
}
function makeWorld(tokens) {
  const sheets = {};
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = makeSheet(n)),
    getSheets: () => Object.values(sheets),
  };
  const sandbox = {
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: text => ({ text, setMimeType() { return this; } }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k === 'BRANCH_TOKENS' && tokens ? JSON.stringify(tokens) : null),
      }),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), sandbox);
  const post = body => JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify(body) } }).text);
  const get = params => JSON.parse(sandbox.doGet({ parameter: params }).text);
  return { sandbox, sheets, post, get };
}
const ev = (id, br, seq, type, entityId, payload, baseVersion) =>
  L.makeEvent({ eventId: id, branchId: br, deviceId: 'DEV-1', deviceSeq: seq, type, entityId, payload, baseVersion });

test('two branches write separate partitions; re-sync is duplicate, never double-counted', () => {
  const w = makeWorld();
  const sale = br => ({ uuid: 'u-' + br, invoice: 'INV-' + br + '-000001', date: '2026-12-26',
    customerName: 'Walk-in', subtotal: 300, discount: 0, vat: 0, total: 300,
    items: [{ productId: 'P1', nameEn: 'Rice', qty: 2, price: 150, vatRate: 0 }],
    payments: [{ method: 'cash', amount: 300 }] });
  const batchA = [ev('e-a1', 'MIRPUR-01', 1, 'PURCHASE_RECEIVED', 'B1', { productId: 'P1', qty: 50 }),
                  ev('e-a2', 'MIRPUR-01', 2, 'SALE_CREATED', 'INV-MIRPUR-01-000001', sale('MIRPUR-01'))];
  const batchB = [ev('e-b1', 'UTTARA-01', 1, 'SALE_CREATED', 'INV-UTTARA-01-000001', sale('UTTARA-01'))];
  let r = w.post({ type: 'events', branchId: 'MIRPUR-01', events: batchA });
  assert.deepStrictEqual(r.acks.map(a => a.status), ['inserted', 'inserted']);
  assert.deepStrictEqual(r.acks.map(a => a.serverSeq), [2, 3]);
  r = w.post({ type: 'events', branchId: 'UTTARA-01', events: batchB });
  assert.strictEqual(r.acks[0].status, 'inserted');
  assert.ok(r.acks[0].warning.includes('negative_stock')); // fact accepted, flagged
  // exact re-sync of both batches (offline retry after a lost response)
  r = w.post({ type: 'events', branchId: 'MIRPUR-01', events: batchA });
  assert.deepStrictEqual(r.acks.map(a => a.status), ['duplicate', 'duplicate']);
  assert.strictEqual(w.sheets['Events_MIRPUR-01'].rows.length, 3); // header + 2
  assert.strictEqual(w.sheets['Events_UTTARA-01'].rows.length, 2);
  assert.strictEqual(w.sheets.Sales.rows.length, 3); // header + 2 sales, no dup
  assert.deepStrictEqual(w.get({ action: 'stock', branchId: 'MIRPUR-01' }).stock, { P1: 48 });
  assert.deepStrictEqual(w.get({ action: 'stock', branchId: 'UTTARA-01' }).stock, { P1: -2 });
});

test('branch token enforced; event for another branch rejected', () => {
  const w = makeWorld({ 'MIRPUR-01': 's3cret' });
  const e1 = ev('e-t1', 'MIRPUR-01', 1, 'CASH_MOVEMENT', 'CM1', { type: 'out', amount: 100, reason: 'fare' });
  assert.strictEqual(w.post({ type: 'events', branchId: 'MIRPUR-01', token: 'wrong', events: [e1] }).ok, false);
  const foreign = ev('e-t2', 'UTTARA-01', 1, 'CASH_MOVEMENT', 'CM2', { type: 'out', amount: 1, reason: 'x' });
  const r = w.post({ type: 'events', branchId: 'MIRPUR-01', token: 's3cret', events: [foreign, e1] });
  assert.deepStrictEqual(r.acks.map(a => a.status), ['rejected', 'inserted']);
});

test('stale master-data update conflicts; fresh update bumps Catalog version', () => {
  const w = makeWorld();
  const price = (id, base, p) => ev(id, 'MAIN', 1, 'PRICE_CHANGED', 'P1',
    { productId: 'P1', nameEn: 'Rice', price: p }, base);
  let r = w.post({ type: 'events', branchId: 'MAIN', events: [price('e-p1', 0, 150)] });
  assert.strictEqual(r.acks[0].status, 'inserted'); assert.strictEqual(r.acks[0].version, 1);
  r = w.post({ type: 'events', branchId: 'MAIN', events: [price('e-p2', 0, 999)] }); // stale base
  assert.strictEqual(r.acks[0].status, 'conflict');
  assert.strictEqual(w.sheets.Catalog.rows[1][6], 150); // price NOT overwritten
  assert.strictEqual(w.sheets.Conflicts.rows.length, 2); // header + conflict
  r = w.post({ type: 'events', branchId: 'MAIN', events: [price('e-p3', 1, 160)] });
  assert.strictEqual(r.acks[0].version, 2);
  assert.strictEqual(w.sheets.Catalog.rows[1][6], 160);
});

test('transfer two-leg ledger: in-transit pull, duplicate leg conflict, stock moves once', () => {
  const w = makeWorld();
  const out = ev('e-tr1', 'MIRPUR-01', 1, 'TRANSFER_OUT', 'TR1',
    { transferId: 'TR1', toBranch: 'UTTARA-01', items: [{ productId: 'P1', qty: 10 }] });
  w.post({ type: 'events', branchId: 'MIRPUR-01',
    events: [ev('e-tr0', 'MIRPUR-01', 0, 'PURCHASE_RECEIVED', 'B1', { productId: 'P1', qty: 30 }), out] });
  const pull = w.get({ action: 'pull', branchId: 'UTTARA-01' });
  assert.strictEqual(pull.inboundTransfers.length, 1);
  assert.strictEqual(pull.inboundTransfers[0].transferId, 'TR1');
  const inn = ev('e-tr2', 'UTTARA-01', 1, 'TRANSFER_IN', 'TR1',
    { transferId: 'TR1', fromBranch: 'MIRPUR-01', items: [{ productId: 'P1', qty: 10 }] });
  assert.strictEqual(w.post({ type: 'events', branchId: 'UTTARA-01', events: [inn] }).acks[0].status, 'inserted');
  const innAgain = ev('e-tr3', 'UTTARA-01', 2, 'TRANSFER_IN', 'TR1',
    { transferId: 'TR1', fromBranch: 'MIRPUR-01', items: [{ productId: 'P1', qty: 10 }] });
  assert.strictEqual(w.post({ type: 'events', branchId: 'UTTARA-01', events: [innAgain] }).acks[0].status, 'conflict');
  assert.deepStrictEqual(w.get({ action: 'stock', branchId: 'MIRPUR-01' }).stock, { P1: 20 });
  assert.deepStrictEqual(w.get({ action: 'stock', branchId: 'UTTARA-01' }).stock, { P1: 10 });
  assert.strictEqual(w.get({ action: 'pull', branchId: 'UTTARA-01' }).inboundTransfers.length, 0);
});

test('tampered payload rejected by checksum; HQ rollup aggregates per branch/day', () => {
  const w = makeWorld();
  const good = ev('e-r1', 'MAIN', 1, 'SALE_CREATED', 'INV-MAIN-000001',
    { uuid: 'u1', invoice: 'INV-MAIN-000001', date: '2026-12-26', total: 500, subtotal: 500,
      items: [], payments: [{ method: 'baki', amount: 200 }, { method: 'cash', amount: 300 }] });
  const bad = JSON.parse(JSON.stringify(good));
  bad.eventId = 'e-r2'; bad.payload.total = 5; // checksum now invalid
  const r = w.post({ type: 'events', branchId: 'MAIN', events: [good, bad,
    ev('e-r3', 'MAIN', 2, 'CASH_MOVEMENT', 'CM1', { type: 'out', amount: 100, reason: 'fare', date: '2026-12-26' })] });
  assert.deepStrictEqual(r.acks.map(a => a.status), ['inserted', 'rejected', 'inserted']);
  assert.strictEqual(w.get({ action: 'rollup' }).rows, 1);
  const row = w.sheets.HQ_Rollup.rows[1];
  assert.deepStrictEqual(row, ['2026-12-26', 'MAIN', 500, 1, 0, -100, 200, 0]);
  assert.ok(String(w.sheets.HQ_Rollup.rows[2][2]).startsWith('=SUM(C2:C'));
});

test('legacy v1 sales payload still ingests idempotently', () => {
  const w = makeWorld();
  const sale = { uuid: 'old-1', invoice: 'INV-12345678', date: '2026-12-25', total: 100,
    items: [], payments: [{ method: 'cash', amount: 100 }] };
  assert.deepStrictEqual(w.post({ type: 'sales', sales: [sale] }).inserted, ['old-1']);
  assert.deepStrictEqual(w.post({ type: 'sales', sales: [sale] }).skippedDuplicates, ['old-1']);
});

test('run77 product+customer+sale reach tabs, price change keeps catalog, pull has customers', () => {
  const w = makeWorld();
  const r = w.post({ type: 'events', branchId: 'MAIN', events: [
    ev('e-s1', 'MAIN', 1, 'PRODUCT_UPSERT', 'P9',
      { productId:'P9', nameBn:'চাল', nameEn:'Rice', barcode:'123', category:'মুদি', cost:50, price:70, wholesale:65, vatRate:5 }, 0),
    ev('e-s2', 'MAIN', 2, 'CUSTOMER_CREATED', 'C9',
      { id:'C9', name:'Sync Customer', phone:'01710000009', balance:0, limit:1000 }),
    ev('e-s3', 'MAIN', 3, 'SALE_CREATED', 'INV-MAIN-000009',
      { uuid:'u9', invoice:'INV-MAIN-000009', date:'2026-12-26', customerName:'Sync Customer',
        subtotal:70, discount:0, vat:0, total:70,
        items:[{productId:'P9',nameEn:'Rice',qty:1,price:70,vatRate:5}],
        payments:[{method:'cash',amount:70}] }),
  ]});
  assert.deepStrictEqual(r.acks.map(x => x.status), ['inserted','inserted','inserted']);
  assert.strictEqual(w.sheets.Catalog.rows[1][0], 'P9');
  assert.strictEqual(w.sheets.Customers.rows[1][1], 'Sync Customer');
  assert.strictEqual(w.sheets.Sales.rows[1][1], 'INV-MAIN-000009');
  // price change: new* fields map in, barcode/vat preserved, version bumps
  const r2 = w.post({ type: 'events', branchId: 'MAIN', events: [
    ev('e-s4', 'MAIN', 4, 'PRICE_CHANGED', 'PRC-1',
      { id:'PRC-1', productId:'P9', nameBn:'চাল', nameEn:'Rice', category:'মুদি',
        oldPrice:70, newPrice:75, oldCost:50, newCost:52, oldWholesale:65, newWholesale:68 }, 1),
  ]});
  assert.strictEqual(r2.acks[0].status, 'inserted');
  const cat = w.sheets.Catalog.rows[1];
  assert.strictEqual(cat[3], '123'); assert.strictEqual(cat[5], 52);
  assert.strictEqual(cat[6], 75); assert.strictEqual(cat[8], 5); assert.strictEqual(cat[9], 2);
  const pull = w.get({ action: 'pull', branchId: 'MAIN' }); /* isolation: other shop pull is blank (see shop isolation test) */
  assert.strictEqual(pull.catalog.length, 1); assert.strictEqual(pull.catalog[0].price, 75);
  assert.strictEqual(pull.customers.length, 1); assert.strictEqual(pull.customers[0].id, 'C9');
});

test('run77b catalog/customer writes keep barcode+phone as text', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  assert.ok(src.includes("writeRowText_(catalog,catRow[pkey],row,[1,4,13])"));
  assert.ok(src.includes("writeRowText_(custSheet,custRow[ckey],crow,[1,3,6])"));
  assert.ok(src.includes("setNumberFormat('@')"));
});



test('shop isolation: catalog/customers partitioned by shopCode', () => {
  const w = makeWorld();
  const prod = (br, name) => [ev('e-'+br, br, 1, 'PRODUCT_UPSERT', 'P1',
    { productId: 'P1', nameBn: name, nameEn: name, barcode: '111', category: 'x', cost: 10, price: 20, wholesale: 15, vatRate: 0 }, 0)];
  let r = w.post({ type: 'events', shopCode: 'DHK-8186', branchId: 'DHK-8186', events: prod('DHK-8186', 'ShopA Rice') });
  assert.strictEqual(r.acks[0].status, 'inserted');
  r = w.post({ type: 'events', shopCode: 'ABC-1', branchId: 'ABC-1', events: prod('ABC-1', 'ShopB Rice') });
  assert.strictEqual(r.acks[0].status, 'inserted'); /* same productId, other shop: no conflict/overwrite */
  const pullA = w.get({ action: 'pull', shopCode: 'DHK-8186', branchId: 'DHK-8186' });
  assert.strictEqual(pullA.catalog.length, 1);
  assert.strictEqual(pullA.catalog[0].nameEn, 'ShopA Rice');
  const pullB = w.get({ action: 'pull', shopCode: 'ABC-1', branchId: 'ABC-1' });
  assert.strictEqual(pullB.catalog.length, 1);
  assert.strictEqual(pullB.catalog[0].nameEn, 'ShopB Rice');
  const pullNew = w.get({ action: 'pull', shopCode: 'NEW-9', branchId: 'NEW-9' });
  assert.strictEqual(pullNew.catalog.length, 0); /* new shop blank */
  assert.strictEqual(pullNew.customers.length, 0);
});

console.log('\nAll ' + passed + ' Apps Script tests passed.');
