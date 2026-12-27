'use strict';
/* Mocked Apps Script harness for apps-script/Membership.gs — admin auth,
   shop/subscription/payment, first-Owner login, owner adds staff,
   suspend, and PIN-free export, without a live Google account.
   Run: node tests/membership-apps-script.test.js */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

function makeSheet() {
  return { rows: [],
    getLastRow() { return this.rows.length; },
    appendRow(r) { this.rows.push(r.slice()); },
    setFrozenRows() {},
    deleteRow(r) { this.rows.splice(r - 1, 1); },
    getRange(row, col, numRows, numCols) {
      const sheet = this;
      return {
        getValues() {
          const out = [];
          for (let i = 0; i < (numRows || 1); i++) {
            const r = [];
            for (let j = 0; j < (numCols || 1); j++)
              r.push((sheet.rows[row - 1 + i] || [])[col - 1 + j] ?? '');
            out.push(r);
          }
          return out;
        },
        setValues(vals) {
          vals.forEach((r, i) => {
            while (sheet.rows.length < row + i) sheet.rows.push([]);
            r.forEach((v, j) => { sheet.rows[row - 1 + i][col - 1 + j] = v; });
          });
        },
        setNumberFormat() {}
      };
    } };
}
const sheets = {};
const props = {
  ADMIN_KEY_HASH: crypto.createHash('sha256').update('test-admin-key-long').digest('hex'),
  ADMIN_SIGNING_SECRET: 'test-signing-secret',
  BACKUP_FOLDER_ID: ''
};
const cache = {};
let uuidSeq = 0;
const sandbox = {
  console,
  SpreadsheetApp: { getActiveSpreadsheet: () => ({
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = makeSheet()),
    getId: () => 'sheet-1'
  }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  ContentService: { MimeType: { JSON: 'json' },
    createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || '' }) },
  CacheService: { getScriptCache: () => ({
    get: k => cache[k] || null,
    put: (k, v) => { cache[k] = v; },
    remove: k => { delete cache[k]; } }) },
  Utilities: {
    DigestAlgorithm: { SHA_256: 'SHA-256' }, Charset: { UTF_8: 'UTF-8' },
    computeDigest: (algo, s) => [...crypto.createHash('sha256').update(String(s)).digest()]
      .map(b => b > 127 ? b - 256 : b),
    computeHmacSha256Signature: (msg, secret) =>
      [...crypto.createHmac('sha256', String(secret)).update(String(msg)).digest()]
        .map(b => b > 127 ? b - 256 : b),
    formatDate: (d, tz, fmt) => new Date(d).toISOString().slice(0, 10),
    getUuid: () => 'uuid-' + (++uuidSeq) + '-abcdef'
  },
  DriveApp: { getFileById: () => ({ makeCopy: n => ({ name: n }) }),
    getFolderById: () => ({ addFile() {} }) },
  ScriptApp: { getProjectTriggers: () => [],
    newTrigger: () => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ create() {} }) }) }) }),
    deleteTrigger() {} }
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Membership.gs'), 'utf8'), sandbox);
function call(body) {
  const out = sandbox.doPost({ postData: { contents: JSON.stringify(body) } });
  return JSON.parse(out.text);
}
let token = '';
test('admin auth: wrong key rejected, right key gets 30-min token, no token no admin', () => {
  assert.strictEqual(call({ action: 'adminLogin', adminKey: 'wrong' }).ok, false);
  const r = call({ action: 'adminLogin', adminKey: 'test-admin-key-long' });
  assert.strictEqual(r.ok, true); token = r.token;
  assert.ok(r.expiresAt > Date.now());
  assert.strictEqual(call({ action: 'adminList' }).ok, false);
});
test('admin creates shop with first Owner only + 12m subscription + payment', () => {
  assert.strictEqual(call({ action: 'adminUpsertShop', token, shopCode: 'dhk-001',
    shopName: 'Test Shop', ownerName: 'Owner One', ownerPin: '1234' }).ok, true);
  const sub = call({ action: 'adminAddSubscription', token, shopCode: 'DHK-001',
    planMonths: 12, amount: 12000, method: 'bKash', txnId: 'TXN1' });
  assert.strictEqual(sub.ok, true);
  assert.strictEqual(sub.statusNow.canWrite, true);
  assert.strictEqual(call({ action: 'adminAddSubscription', token, shopCode: 'DHK-001',
    planMonths: 2, amount: 1 }).ok, false); // only 1/3/6/12/24
  const list = call({ action: 'adminList', token });
  assert.strictEqual(list.shops.length, 1);
  assert.strictEqual(list.subscriptions.length, 1);
  assert.strictEqual(list.payments.length, 1);
  assert.strictEqual(list.staff.length, 1);
  assert.strictEqual(list.staff[0].role, 'owner');
});
test('client: verifyShop dropdown, verifyPin server-side, owner adds salesman', () => {
  const v = call({ action: 'verifyShop', shopCode: 'DHK-001' });
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.staff.length, 1);
  assert.strictEqual(v.staff[0].role, 'owner');
  assert.strictEqual(call({ action: 'verifyShop', shopCode: 'NOPE-99' }).ok, false);
  const ownerId = v.staff[0].id;
  assert.strictEqual(call({ action: 'verifyPin', shopCode: 'DHK-001', staffId: ownerId, pin: '9999' }).ok, false);
  const good = call({ action: 'verifyPin', shopCode: 'DHK-001', staffId: ownerId, pin: '1234' });
  assert.strictEqual(good.ok, true);
  assert.strictEqual(good.subscription.canWrite, true);
  assert.strictEqual(call({ action: 'addStaff', shopCode: 'DHK-001', ownerPin: '0000',
    name: 'Rahim', role: 'salesman', pin: '1111' }).ok, false);
  assert.strictEqual(call({ action: 'addStaff', shopCode: 'DHK-001', ownerPin: '1234',
    name: 'Rahim', role: 'salesman', pin: '1111' }).ok, true);
  const v2 = call({ action: 'verifyShop', shopCode: 'DHK-001' });
  assert.deepStrictEqual(v2.staff.map(s => s.role).sort(), ['owner', 'salesman']);
});
test('extend keeps paid days, payment-only, suspend blocks, export has no PIN/hash', () => {
  const before = call({ action: 'adminList', token }).subscriptions[0];
  const ext = call({ action: 'adminExtend', token, shopCode: 'DHK-001',
    planMonths: 1, amount: 1000, method: 'Cash' });
  assert.strictEqual(ext.ok, true);
  assert.ok(ext.subscription.startsAt >= before.expiresAt.slice(0, 10));
  assert.strictEqual(call({ action: 'adminRecordPayment', token, shopCode: 'DHK-001',
    amount: 500, method: 'Nagad', txnId: 'TXN2' }).ok, true);
  const exp = call({ action: 'adminExport', token });
  assert.strictEqual(exp.ok, true);
  const flat = JSON.stringify(exp.export);
  assert.ok(!flat.includes('pinHash') && !flat.includes('pinSalt') && !flat.includes('"pin"'));
  assert.strictEqual(exp.export.tables.staff.length, 2);
  const subId = call({ action: 'adminList', token }).subscriptions
    .sort((a, b) => String(b.expiresAt).localeCompare(String(a.expiresAt)))[0].id;
  assert.strictEqual(call({ action: 'adminSetStatus', token, subscriptionId: subId, status: 'suspended' }).ok, true);
  assert.strictEqual(call({ action: 'verifyShop', shopCode: 'DHK-001' }).subscription.code, 'suspended');
  assert.strictEqual(call({ action: 'adminSetStatus', token, subscriptionId: subId, status: 'active' }).ok, true);
});
test('Sheets Date cells: expiry still reads yyyy-MM-dd (live bug run84)', () => {
  // Simulate Sheets coercing date strings into Date cells.
  const head = ['id','shopCode','planMonths','startsAt','expiresAt','amount','method','txnId','status','createdAt','updatedAt'];
  const si = head.indexOf('startsAt'), ei = head.indexOf('expiresAt');
  sheets.Subscriptions.rows.slice(1).forEach(r => {
    r[si] = new Date(String(r[si]).slice(0,10) + 'T12:00:00Z');
    r[ei] = new Date(String(r[ei]).slice(0,10) + 'T12:00:00Z');
  });
  const v = call({ action: 'verifyShop', shopCode: 'DHK-001' });
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(v.subscription.expiresAt), v.subscription.expiresAt);
  assert.strictEqual(v.subscription.canWrite, true);
  const list = call({ action: 'adminList', token });
  assert.ok(list.subscriptions.every(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x.expiresAt).slice(0,10))));
});

test('duplicate Txn ID blocked server-side, audit in list+export', () => {
  const dup = call({ action: 'adminRecordPayment', token, shopCode: 'DHK-001',
    amount: 12000, method: 'bKash', txnId: 'txn1' });
  assert.strictEqual(dup.ok, false); assert.strictEqual(dup.code, 'duplicate-txn');
  const dupSub = call({ action: 'adminAddSubscription', token, shopCode: 'DHK-001',
    planMonths: 1, amount: 100, method: 'bKash', txnId: 'TXN2' });
  assert.strictEqual(dupSub.ok, false, 'sub not written when txn duplicate');
  assert.strictEqual(call({ action: 'adminRecordPayment', token, shopCode: 'DHK-001',
    amount: 12000, method: 'bKash', txnId: 'TXN1', allowDuplicate: true }).ok, true,
    'confirmed duplicate allowed');
  const list = call({ action: 'adminList', token });
  assert.ok(Array.isArray(list.audit) && list.audit.some(a => a.action === 'recordPayment'));
  const exp = call({ action: 'adminExport', token });
  assert.ok(Array.isArray(exp.export.tables.audit) && exp.export.tables.audit.length >= 3);
});

test('entry guards: unknown shop / bad PIN / negative amount blocked server-side', () => {
  const before = call({ action: 'adminList', token });
  assert.strictEqual(call({ action: 'adminAddSubscription', token, shopCode: 'DHK-999',
    planMonths: 12, amount: 100, method: 'Cash' }).code, 'unknown-shop');
  assert.strictEqual(call({ action: 'adminRecordPayment', token, shopCode: 'DHK-999',
    amount: 100, method: 'Cash' }).code, 'unknown-shop');
  assert.strictEqual(call({ action: 'adminUpsertShop', token, shopCode: 'DHK-002',
    shopName: 'Bad Pin Shop', ownerPin: '12' }).ok, false, 'bad PIN fails loudly');
  assert.strictEqual(call({ action: 'adminAddSubscription', token, shopCode: 'DHK-001',
    planMonths: 12, amount: -5, method: 'Cash' }).ok, false);
  assert.strictEqual(call({ action: 'adminAddSubscription', token, shopCode: 'DHK-001',
    planMonths: 12, amount: 5, method: 'Cash', startsAt: 'not-a-date' }).ok, false);
  const after = call({ action: 'adminList', token });
  assert.strictEqual(after.shops.length, before.shops.length, 'no shop written on guard fail');
  assert.strictEqual(after.subscriptions.length, before.subscriptions.length);
  assert.strictEqual(after.payments.length, before.payments.length);
});
test('adminDeleteShop: confirm required, DEMO protected, rows gone, audit kept', () => {
  assert.strictEqual(call({ action: 'adminDeleteShop', token, shopCode: 'DHK-001' }).ok, false);
  assert.strictEqual(call({ action: 'adminDeleteShop', token, shopCode: 'DEMO', confirmCode: 'DEMO' }).ok, false);
  const del = call({ action: 'adminDeleteShop', token, shopCode: 'DHK-001', confirmCode: 'DHK-001' });
  assert.strictEqual(del.ok, true); assert.strictEqual(del.deleted.shops, 1);
  const list = call({ action: 'adminList', token });
  assert.strictEqual(list.shops.length, 0); assert.strictEqual(list.subscriptions.length, 0);
  assert.strictEqual(list.payments.length, 0); assert.strictEqual(list.staff.length, 0);
  assert.ok(list.audit.some(a => a.action === 'deleteShop'));
  assert.strictEqual(call({ action: 'verifyShop', shopCode: 'DHK-001' }).ok, false);
});
test('adminDeleteShop field aliases: adminToken + confirmShopCode (deployed names)', () => {
  /* Deployed backend expected adminToken/confirmShopCode while UI sent
     token/confirmCode — both spellings must work in any combination. */
  assert.strictEqual(call({ action: 'adminUpsertShop', adminToken: token, shopCode: 'DHK-777',
    shopName: 'Alias Shop', ownerName: 'Owner Two', ownerPin: '1234' }).ok, true);
  assert.strictEqual(call({ action: 'adminDeleteShop', adminToken: token, shopCode: 'DHK-777',
    confirmShopCode: 'WRONG' }).ok, false, 'wrong confirmShopCode blocked');
  assert.strictEqual(call({ action: 'adminDeleteShop', adminToken: token, shopCode: 'DEMO',
    confirmShopCode: 'DEMO' }).ok, false, 'DEMO protected via alias too');
  assert.strictEqual(call({ action: 'adminDeleteShop', shopCode: 'DHK-777',
    confirmShopCode: 'DHK-777' }).ok, false, 'no token at all blocked');
  const del = call({ action: 'adminDeleteShop', adminToken: token, shopCode: 'DHK-777',
    confirmShopCode: 'DHK-777' });
  assert.strictEqual(del.ok, true); assert.strictEqual(del.deleted.shops, 1);
  assert.strictEqual(call({ action: 'adminList', adminToken: token }).shops.length, 0);
  const login = call({ action: 'adminLogin', adminKey: 'test-admin-key-long' });
  assert.strictEqual(login.ok, true);
  assert.strictEqual(login.adminToken, login.token, 'login returns both token names');
});
test('adminReduceSubscription / adminSetExpiry: shorten, past expiry, guards', () => {
  assert.strictEqual(call({ action: 'adminUpsertShop', token, shopCode: 'QA-EXP1',
    shopName: 'QA Expiry', ownerName: 'QA', ownerPin: '4321' }).ok, true);
  const sub = call({ action: 'adminAddSubscription', token, shopCode: 'QA-EXP1',
    planMonths: 1, amount: 0, method: '', startsAt: '2026-12-27' });
  assert.strictEqual(sub.ok, true); assert.strictEqual(sub.subscription.expiresAt, '2027-01-27');
  assert.strictEqual(call({ action: 'adminReduceSubscription', token, shopCode: 'QA-EXP1' }).ok, false, 'amount required');
  assert.strictEqual(call({ action: 'adminReduceSubscription', token, shopCode: 'NOPE-1', reduceDays: 7 }).code, 'unknown-shop');
  const r1 = call({ action: 'adminReduceSubscription', token, shopCode: 'QA-EXP1', reduceDays: 7 });
  assert.strictEqual(r1.ok, true); assert.strictEqual(r1.expiresAt, '2027-01-20');
  const r2 = call({ action: 'adminReduceSubscription', token, shopCode: 'QA-EXP1', reduceMonths: 1 });
  assert.strictEqual(r2.ok, true); assert.strictEqual(r2.expiresAt, '2026-12-20');
  const r3 = call({ action: 'adminSetExpiry', token, shopCode: 'QA-EXP1', setExpiresAt: '2026-12-01' });
  assert.strictEqual(r3.ok, true); assert.strictEqual(r3.expiresAt, '2026-12-01');
  const v = call({ action: 'verifyShop', shopCode: 'QA-EXP1' });
  assert.strictEqual(v.subscription.code, 'expired', 'past grace = expired');
  assert.strictEqual(call({ action: 'adminSetExpiry', token, shopCode: 'QA-EXP1', setExpiresAt: 'bad' }).ok, false);
  assert.strictEqual(call({ action: 'adminDeleteShop', token, shopCode: 'QA-EXP1', confirmCode: 'QA-EXP1' }).ok, true);
});
console.log('\nAll ' + passed + ' membership Apps Script tests passed.');
