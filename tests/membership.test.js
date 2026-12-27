'use strict';
const assert = require('assert');
const M = require('../membership.js');
let n = 0;
function eq(a, b, label) { assert.deepStrictEqual(a, b, label); n++; }
function ok(v, label) { assert.ok(v, label); n++; }

/* Shop code + plan durations 1/3/6/12/24 */
eq(M.normalizeShopCode(' dhk 001! '), 'DHK001');
ok(M.validShopCode('DHK-001')); ok(!M.validShopCode('x'));
eq(M.PLAN_MONTHS, [1, 3, 6, 12, 24]);
eq(M.addMonths('2026-01-31', 1), '2026-02-28');
eq(M.addMonths('2026-12-26', 12), '2027-12-26');
eq(M.addMonths('2026-12-26', 24), '2028-12-26');
const sub = M.makeSubscription({ shopCode: 'dhk-001', planMonths: 3, startsAt: '2026-12-26', amount: 3600, method: 'bKash', txnId: 'T1' });
ok(sub.ok); eq(sub.subscription.expiresAt, '2027-03-26');
ok(!M.makeSubscription({ shopCode: 'DHK-001', planMonths: 2 }).ok, '2m plan rejected');
/* Early renewal keeps paid days; late renewal starts today */
eq(M.extendSubscription(sub.subscription, 1, '2027-03-01').subscription.expiresAt, '2027-04-26');
eq(M.extendSubscription(sub.subscription, 1, '2027-05-10').subscription.expiresAt, '2027-06-10');

/* Expiry: active -> 7-day read-only grace -> blocked; suspended wins */
eq(M.subscriptionStatus({ expiresAt: '2027-03-26', status: 'active' }, '2027-03-26').code, 'expiring');
ok(M.subscriptionStatus({ expiresAt: '2027-03-26', status: 'active' }, '2027-03-01').canWrite);
const grace = M.subscriptionStatus({ expiresAt: '2027-03-26', status: 'active' }, '2027-04-02');
eq(grace.code, 'grace'); ok(grace.readOnly && grace.canRead && !grace.canWrite);
ok(grace.labelBn.includes('গ্রেস') && grace.labelEn.includes('read-only'), 'BN+EN grace labels');
eq(M.subscriptionStatus({ expiresAt: '2027-03-26', status: 'active' }, '2027-04-03').code, 'expired');
eq(M.subscriptionStatus({ expiresAt: '2027-03-26', status: 'suspended' }, '2027-03-01').code, 'suspended');

/* Client login: first only Owner; then Owner/Manager/Salesman dropdown */
const first = M.loginOptions({ shopCode: 'DHK-001' }, []);
ok(first.firstLogin); eq(first.options, [{ id: '', name: 'Owner', role: 'owner' }]);
const later = M.loginOptions({ shopCode: 'DHK-001' }, [
  { id: '3', name: 'Rahim', role: 'salesman', shopCode: 'DHK-001', active: true },
  { id: '1', name: 'Omi Shop Owner', role: 'owner', shopCode: 'DHK-001', active: true },
  { id: '2', name: 'Karim', role: 'manager', shopCode: 'DHK-001', active: true },
  { id: '9', name: 'Gone', role: 'manager', shopCode: 'DHK-001', active: false },
  { id: '8', name: 'Other', role: 'owner', shopCode: 'XXX-999', active: true }
]);
eq(later.options.map(o => o.role), ['owner', 'manager', 'salesman']);
ok(M.ownerCanAddStaff({ role: 'owner' }, 'salesman'));
ok(!M.ownerCanAddStaff({ role: 'manager' }, 'salesman'));

/* Sync: demo default OFF/manual, real always auto, no toggle */
eq(M.syncPolicy('demo').autoSync, false);
eq(M.syncPolicy('demo', true).autoSync, true);
eq(M.syncPolicy('real', false), { mode: 'real', autoSync: true, toggleVisible: false,
  labelBn: 'অটো সিঙ্ক সবসময় চালু', labelEn: 'Auto-sync always on' });

/* EXIT POINT export: all tables, staff metadata only, secrets stripped */
const exp = M.exportAll({
  admin: {
    shops: [{ shopCode: 'DHK-001', shopName: 'Test Shop' }],
    subscriptions: [sub.subscription],
    payments: [{ id: 'PAY-1', shopCode: 'DHK-001', amount: 3600, method: 'bKash', txnId: 'T1' }],
    staff: [{ id: '1', shopCode: 'DHK-001', name: 'Owner', role: 'owner', pin: '1234', pinHash: 'h', salt: 's' }]
  },
  pos: {
    settings: { shopName: 'Test Shop', branchId: 'MAIN', branchToken: 'SECRET', managerPin: '1234' },
    products: [{ id: 'P1', barcode: '123', nameEn: 'Rice', stock: 10 }],
    customers: [{ id: 'C1', name: 'A', balance: 50 }],
    sales: [{ id: 'S1', total: 100, items: [{ productId: 'P1', qty: 1 }] }],
    users: [{ id: 'u1', name: 'Old', role: 'cashier', pinHash: 'h', salt: 's' }],
    giftCards: [{ code: 'GC1', balance: 20 }]
  }
}, '2026-12-26T00:00:00Z');
eq(exp.schemaVersion, 1);
['shops', 'subscriptions', 'payments', 'products', 'customers', 'sales', 'stock', 'staff']
  .forEach(t => ok(Array.isArray(exp.tables[t]) && exp.tables[t].length >= 1, t + ' exported'));
eq(exp.tables.stock[0].qty, 10);
eq(exp.extra.giftCards.length, 1, 'extra collections preserved');
const flat = JSON.stringify(exp);
ok(!flat.includes('SECRET') && !flat.includes('pinHash') && !flat.includes('"pin"') && !flat.includes('"salt"'),
  'no PIN/hash/salt/token anywhere in export');
const csvs = M.exportCsvBundle(exp);
ok(csvs['shops.csv'].includes('DHK-001') && csvs['sales.csv'].includes('S1') &&
   csvs['staff.csv'].includes('owner') && !csvs['staff.csv'].includes('1234'), 'CSV bundle');

/* Regular backup due logic */
ok(M.backupDue('', Date.now()).due);
ok(!M.backupDue(new Date(Date.now() - 3600000).toISOString(), Date.now()).due);
ok(M.backupDue(new Date(Date.now() - 25 * 3600000).toISOString(), Date.now()).due);


/* Run101 renewal centre + WhatsApp reminder + receipt */
eq(M.normalizeBdPhone('01711-000001'), '8801711000001');
eq(M.normalizeBdPhone('+880 1711 000001'), '8801711000001');
eq(M.normalizeBdPhone('123'), '');
const centre = M.renewalCentre({
  shops: [{shopCode:'DHK-001',shopName:'Alpha',ownerName:'Rahim',phone:'01711000001'},
          {shopCode:'DHK-002',shopName:'Beta',phone:'bad'}],
  subscriptions: [{shopCode:'DHK-002',planMonths:12,startsAt:'2026-01-01',expiresAt:'2027-01-01',amount:9999,status:'active'},
                  {shopCode:'DHK-001',planMonths:1,startsAt:'2026-12-01',expiresAt:'2027-01-01',amount:999,status:'active'}],
  payments: [{shopCode:'DHK-001',amount:999,method:'bKash',txnId:'T9',paidAt:'2026-12-01'},
             {shopCode:'DHK-001',amount:500,method:'Cash',txnId:'',paidAt:'2026-12-20'}]
}, '2026-12-27');
eq(centre.counts.total, 2); eq(centre.counts.urgent, 2); eq(centre.counts.expiring, 2);
eq(centre.rows[0].shopCode, 'DHK-001'); eq(centre.rows[0].totalPaid, 1499);
eq(centre.rows[0].lastPayment.amount, 500); ok(centre.rows[0].waPhone);
ok(!centre.rows[1].waPhone);
ok(M.renewalWhatsAppText(centre.rows[0], 'bn').includes('রিনিউ'));
ok(M.renewalWhatsAppText(centre.rows[0], 'en').includes('renew'));
ok(M.paymentReceiptText(centre.rows[0].lastPayment, {shopName:'Alpha'}, 'bn').includes('রসিদ'));
ok(M.paymentReceiptText(centre.rows[0].lastPayment, {shopName:'Alpha'}, 'en').includes('receipt'));
const adminHtml = require('fs').readFileSync(__dirname + '/../membership-admin.html', 'utf8');
ok(adminHtml.includes('id="renewal-filter"') && adminHtml.includes('id="payments-wrap"') &&
   adminHtml.includes('membership.js?v=5'), 'admin renewal UI wired');


/* Admin organised view: one row/shop, no-sub shops, urgent first, search/filter */
const adminInput = {
  shops: [{shopCode:'DHK-001',shopName:'Alpha Store',ownerName:'Rahim',phone:'01711000001',address:'Mirpur'},
          {shopCode:'DHK-002',shopName:'Beta',ownerName:'Karim',phone:'01811000002'},
          {shopCode:'DHK-003',shopName:'Gamma',ownerName:'Salam',phone:'01911000003'}],
  subscriptions: [
    {id:'S1',shopCode:'DHK-001',planMonths:12,startsAt:'2026-01-01',expiresAt:'2027-01-01',amount:9999,status:'active'},
    {id:'S0',shopCode:'DHK-001',planMonths:1,startsAt:'2025-01-01',expiresAt:'2025-02-01',amount:999,status:'active'},
    {id:'S2',shopCode:'DHK-002',planMonths:3,startsAt:'2026-09-01',expiresAt:'2026-12-01',amount:2999,status:'active'}],
  payments: [{shopCode:'DHK-001',amount:9999,method:'bKash',txnId:'T1',paidAt:'2026-12-05'},
             {shopCode:'DHK-002',amount:2999,method:'Cash',txnId:'',paidAt:'2026-09-01'}],
  staff: [{shopCode:'DHK-001',role:'owner'},{shopCode:'DHK-001',role:'salesman'}]
};
const beforeAdmin = JSON.stringify(adminInput);
const view = M.adminShopView(adminInput, '2026-12-27', {});
eq(view.counts.total, 3); eq(view.counts.none, 1); eq(view.counts.expired, 1);
eq(view.counts.totalPaid, 12998); eq(view.counts.monthPaid, 9999);
eq(view.rows.map(r => r.shopCode), ['DHK-002','DHK-003','DHK-001'], 'urgent first: expired, none, expiring');
eq(view.rows[2].subId, 'S1', 'latest subscription wins');
eq(view.rows[2].staffCount, 2); ok(view.rows[1].urgent && view.rows[1].planMonths === 0);
eq(M.adminShopView(adminInput,'2026-12-27',{query:'rahim 01711'}).rows.map(r=>r.shopCode), ['DHK-001']);
eq(M.adminShopView(adminInput,'2026-12-27',{query:'০১৮১১'}).rows.map(r=>r.shopCode), ['DHK-002'], 'Bangla digit phone search');
eq(M.adminShopView(adminInput,'2026-12-27',{status:'none'}).rows.map(r=>r.shopCode), ['DHK-003']);
eq(M.adminShopView(adminInput,'2026-12-27',{plan:'12'}).rows.map(r=>r.shopCode), ['DHK-001']);
eq(M.adminShopView(adminInput,'2026-12-27',{status:'urgent'}).rows.length, 3);
eq(JSON.stringify(adminInput), beforeAdmin, 'admin view never mutates input');
ok(adminHtml.includes('id="shop-search"') && adminHtml.includes('id="plan-filter"') &&
   adminHtml.includes('id="logout-btn"') && adminHtml.includes('id="sub-preview"') &&
   adminHtml.includes('data-renew') && adminHtml.includes('data-edit'), 'admin organised UI wired');
ok(!/localStorage\.setItem\([^)]*(admin|key|token)/i.test(adminHtml), 'admin key/token never stored');


/* Duplicate payment warning + filtered payments/CSV + audit view */
const dupPays=[{shopCode:'DHK-001',amount:9999,method:'bKash',txnId:'T1',paidAt:'2026-12-27'},
               {shopCode:'DHK-002',amount:500,method:'Cash',txnId:'',paidAt:'2026-12-27'}];
eq(M.duplicatePaymentCheck(dupPays,{shopCode:'DHK-009',amount:1,txnId:' t1 '}).level,'txn','txn dup any shop, case/space-insensitive');
eq(M.duplicatePaymentCheck(dupPays,{shopCode:'DHK-001',amount:9999,txnId:'NEW',paidAt:'2026-12-27'}).level,'same-day');
eq(M.duplicatePaymentCheck(dupPays,{shopCode:'DHK-002',amount:500,txnId:'',paidAt:'2026-12-26'}).level,'ok','blank txn + other day ok');
eq(M.duplicatePaymentCheck(dupPays,{shopCode:'DHK-001',amount:100,txnId:''}).level,'ok');
const payView=M.adminPaymentsView(adminInput,{month:'2026-12',method:'bKash'});
eq(payView.count,1); eq(payView.total,9999);
eq(M.adminPaymentsView(adminInput,{query:'alpha'}).count,1,'payment search by shop name');
eq(M.adminPaymentsView(adminInput,{month:'2026-09'}).total,2999);
const shopCsv=M.adminShopsCsvRows(view.rows);
eq(shopCsv.length,3); ok(!JSON.stringify(shopCsv).match(/pin|hash|salt|token/i),'filtered shop CSV no secrets');
const payCsv=M.adminPaymentsCsvRows(payView.rows,adminInput.shops);
eq(payCsv[0].shopName,'Alpha Store'); eq(payCsv[0].txnId,'T1');
ok(M.tableCsv(payCsv).includes('Alpha Store'));
const audit=M.adminAuditView([{at:'2026-12-26T10:00:00Z',action:'upsertShop',shopCode:'DHK-001',detail:'Alpha'},
                              {at:'2026-12-27T10:00:00Z',action:'recordPayment',shopCode:'DHK-002',detail:'500 bKash'}],{});
eq(audit.rows[0].action,'recordPayment','audit newest first');
eq(M.adminAuditView([{at:'2026-12-27',action:'x',shopCode:'DHK-001',detail:'y'}],{query:'dhk-002'}).count,0);
ok(adminHtml.includes('id="dup-warning"') && adminHtml.includes('id="pay-month"') &&
   adminHtml.includes('id="export-filtered-payments"') && adminHtml.includes('id="audit-wrap"') &&
   adminHtml.includes('allowDuplicate') && adminHtml.includes('Content-Security-Policy') &&
   adminHtml.includes('no-referrer'),'admin dup/filter/audit/security UI wired');
ok(!/localStorage\.setItem\([^)]*(admin|key|token)/i.test(adminHtml),'still no key/token stored');

/* Follow-up queue + monthly payment summary (backend admin run 3) */
const fuInput={shops:[...adminInput.shops,
    {shopCode:'DHK-004',shopName:'Delta',ownerName:'Hasan',phone:''},
    {shopCode:'DHK-005',shopName:'Echo',ownerName:'Iqbal',phone:'01511000005'}],
  subscriptions:[...adminInput.subscriptions,
    {id:'S4',shopCode:'DHK-004',planMonths:6,startsAt:'2026-07-10',expiresAt:'2027-01-06',amount:4999,status:'active'},
    {id:'S5',shopCode:'DHK-005',planMonths:12,startsAt:'2026-01-20',expiresAt:'2027-01-20',amount:9999,status:'active'}],
  payments:adminInput.payments,staff:[]};
const beforeFu=JSON.stringify(fuInput);
const fq=M.adminFollowUpQueue(fuInput,'2026-12-27');
eq(fq.rows.map(r=>r.shopCode),['DHK-002','DHK-003','DHK-001','DHK-004'],
  'follow-up: expired, none, expiring, soon(10d); active 24d excluded');
eq(fq.rows[3].kind,'soon'); ok(fq.rows[3].actionBn.length>0&&fq.rows[3].actionEn.length>0);
eq(fq.rows[3].canWhatsApp,false,'no phone flagged'); eq(fq.counts.noPhone,1);
eq(fq.counts.total,4);
eq(JSON.stringify(fuInput),beforeFu,'follow-up never mutates input');
const monthly=M.adminMonthlyPayments(
  [{amount:100,paidAt:'2026-12-01'},{amount:50,paidAt:'2026-12-20'},
   {amount:200,paidAt:'2026-10-05'},{amount:999,paidAt:'2025-01-01'}],'2026-12-27',6);
eq(monthly.map(x=>x.month),['2026-07','2026-08','2026-09','2026-10','2026-11','2026-12']);
eq(monthly[5].total,150); eq(monthly[5].count,2); eq(monthly[3].total,200);
eq(monthly[0].total,0,'empty month kept as 0');
eq(M.adminMonthlyPayments([],'2026-01-15',3).map(x=>x.month),
  ['2025-11','2025-12','2026-01'],'year boundary');
ok(adminHtml.includes('id="followup-wrap"')&&adminHtml.includes('id="monthly-chips"')&&
   adminHtml.includes('data-fu-renew')&&adminHtml.includes('membership.js?v=5'),
  'follow-up + monthly UI wired');

console.log('membership tests: ' + n + ' passed');
