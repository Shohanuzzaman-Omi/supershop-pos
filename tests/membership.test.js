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
   adminHtml.includes('membership.js?v=11'), 'admin renewal UI wired');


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
   adminHtml.includes('data-fu-renew')&&adminHtml.includes('membership.js?v=11'),
  'follow-up + monthly UI wired');

/* Data-health check + pre-save entry guard (backend admin run 4) */
const healthInput={shops:[
    {shopCode:'DHK-001',shopName:'Alpha',ownerName:'Rahim',phone:'01711000001'},
    {shopCode:'DHK-002',shopName:'Beta',ownerName:'',phone:'123'},
    {shopCode:'DHK-003',shopName:'Gamma',ownerName:'Karim',phone:'01711000001'}],
  subscriptions:[
    {id:'S1',shopCode:'DHK-001',planMonths:12,startsAt:'2026-01-01',expiresAt:'2027-01-01',amount:9999,status:'active'},
    {id:'S2',shopCode:'DHK-999',planMonths:12,startsAt:'2026-01-01',expiresAt:'2027-01-01',amount:1,status:'active'},
    {id:'S3',shopCode:'DHK-003',planMonths:6,startsAt:'2026-07-01',expiresAt:'2027-01-01',amount:4999,status:'active'}],
  payments:[
    {shopCode:'DHK-001',amount:9999,method:'bKash',txnId:'T1',paidAt:'2026-12-01'},
    {shopCode:'DHK-001',amount:9999,method:'bKash',txnId:'t1',paidAt:'2026-12-02'},
    {shopCode:'DHK-002',amount:500,method:'Nagad',txnId:'',paidAt:'2026-12-03'}],
  staff:[{shopCode:'DHK-001',role:'owner',active:true}]};
const beforeHealth=JSON.stringify(healthInput);
const health=M.adminDataHealth(healthInput,'2026-12-27');
const healthCodes=health.issues.map(i=>i.code);
ok(healthCodes.includes('orphan-subscription'),'orphan subscription flagged');
ok(healthCodes.includes('duplicate-txn'),'duplicate txn flagged');
ok(healthCodes.includes('no-owner'),'shop without owner flagged');
ok(healthCodes.includes('no-whatsapp'),'bad phone flagged');
ok(healthCodes.includes('duplicate-phone'),'shared phone flagged');
ok(healthCodes.includes('missing-txn'),'mobile payment without txn flagged');
ok(healthCodes.includes('unpaid-active'),'active sub without payment flagged');
ok(healthCodes.includes('payment-no-subscription'),'payment without sub flagged');
eq(health.issues[0].severity,'high','serious problems first');
ok(health.counts.high>=3&&health.counts.med>=3&&health.counts.total===health.issues.length);
eq(JSON.stringify(healthInput),beforeHealth,'health check never mutates input');
const cleanHealth=M.adminDataHealth({shops:[healthInput.shops[0]],
  subscriptions:[healthInput.subscriptions[0]],payments:[healthInput.payments[0]],
  staff:healthInput.staff},'2026-12-27');
eq(cleanHealth.counts.total,0,'clean data = no problems');
eq(M.adminEntryCheck('subscription',{shopCode:'DHK-999',planMonths:12,startsAt:'2026-12-27',amount:100,method:'Cash'},healthInput,'2026-12-27').errors.map(e=>e.code),
  ['unknown-shop'],'typo code blocked before orphan record');
eq(M.adminEntryCheck('shop',{shopCode:'DHK-010',shopName:'New',phone:'01711000010',ownerPin:'12'},healthInput,'2026-12-27').errors.map(e=>e.code),
  ['owner-pin'],'invalid owner PIN blocked, not silently ignored');
ok(M.adminEntryCheck('shop',{shopCode:'DHK-010',shopName:'New',phone:'01711000010',ownerPin:''},healthInput,'2026-12-27')
  .warnings.some(w=>w.code==='no-owner-pin'),'new shop without PIN warns');
ok(M.adminEntryCheck('subscription',{shopCode:'DHK-001',planMonths:12,startsAt:'2026-12-27',amount:0,method:'bKash',txnId:''},healthInput,'2026-12-27')
  .warnings.map(w=>w.code).includes('free-subscription'),'free sub warns');
ok(M.adminEntryCheck('payment',{shopCode:'DHK-001',amount:500,method:'bKash',txnId:''},healthInput,'2026-12-27')
  .warnings.some(w=>w.code==='missing-txn'),'bKash without txn warns');
eq(M.adminEntryCheck('payment',{shopCode:'DHK-001',amount:0,method:'Cash'},healthInput,'2026-12-27').ok,false,'zero payment blocked');
eq(M.adminEntryCheck('subscription',{shopCode:'DHK-001',planMonths:12,startsAt:'2026-12-27',amount:9999,method:'bKash',txnId:'NEW1'},healthInput,'2026-12-27'),
  {ok:true,errors:[],warnings:[]},'clean entry passes silently');
ok(adminHtml.includes('id="health-wrap"')&&adminHtml.includes('entryGuard')&&
   adminHtml.includes('data-health-edit')&&adminHtml.includes('membership.js?v=11'),
  'health + guard UI wired');
ok(!/localStorage\.setItem\([^)]*(admin|key|token)/i.test(adminHtml),'guard run: still no key/token stored');

/* Shop detail + expiry calendar (backend admin run 5) */
const detailInput={shops:[...adminInput.shops],
  subscriptions:[...adminInput.subscriptions,
    {id:'S0',shopCode:'DHK-001',planMonths:3,startsAt:'2025-10-01',expiresAt:'2026-01-01',amount:2999,status:'active'}],
  payments:[...adminInput.payments,
    {shopCode:'DHK-001',amount:2999,method:'Cash',txnId:'',paidAt:'2025-10-01'}],
  staff:[{shopCode:'DHK-001',name:'Sales Guy',role:'salesman',active:true,pinHash:'SECRET'},
         {shopCode:'DHK-001',name:'Rahim',role:'owner',active:true},
         {shopCode:'DHK-002',name:'Other',role:'owner',active:true}],
  audit:[{at:'2026-12-27T10:00:00Z',action:'recordPayment',shopCode:'DHK-001',detail:'9999 bKash'},
         {at:'2026-12-26T10:00:00Z',action:'upsertShop',shopCode:'DHK-002',detail:'Beta'}]};
const beforeDetail=JSON.stringify(detailInput);
const detail=M.adminShopDetail(detailInput,' dhk-001 ','2026-12-27');
eq(detail.shopName,'Alpha Store'); eq(detail.subscriptions.length,3,'full sub history');
eq(detail.subscriptions[0].id,'S1','latest sub first'); eq(detail.totalPaid,12998);
eq(detail.paymentCount,2); eq(detail.firstPayment,'2025-10-01');
eq(detail.staff.map(x=>x.role),['owner','salesman'],'owner first');
ok(detail.hasOwner); eq(detail.audit.length,1,'audit only this shop');
ok(!JSON.stringify(detail).includes('SECRET'),'detail never carries PIN/hash');
eq(M.adminShopDetail(detailInput,'DHK-999','2026-12-27'),null,'unknown shop = null');
eq(JSON.stringify(detailInput),beforeDetail,'detail never mutates input');
const cal=M.adminExpiryCalendar(fuInput,'2026-12-27');
eq(cal.buckets.map(b=>b.key),['ended','d7','d30','d60']);
eq(cal.buckets[0].rows.map(r=>r.shopCode),['DHK-002','DHK-003'],'ended/none bucket');
ok(cal.buckets[1].rows.some(r=>r.shopCode==='DHK-001'),'expiring in 7d bucket');
ok(cal.buckets[2].rows.some(r=>r.shopCode==='DHK-004'),'10d in 8-30 bucket');
ok(cal.buckets[2].rows.some(r=>r.shopCode==='DHK-005'),'24d in 8-30 bucket');
eq(cal.due60,3); eq(cal.later,0); eq(cal.total,5);
ok(adminHtml.includes('id="calendar-wrap"')&&adminHtml.includes('id="detail-wrap"')&&
   adminHtml.includes('data-detail')&&adminHtml.includes('membership.js?v=11'),
  'detail + calendar UI wired');
ok(!/localStorage\.setItem\([^)]*(admin|key|token)/i.test(adminHtml),'detail run: still no key/token stored');



/* Saved-shop dropdown (backend admin run 6, Omi 13:37): renew/add/payment
   shop-code picker lists saved shops, urgent first; typing still allowed */
const shopOpts=M.adminShopOptions(adminInput,'2026-12-27');
eq(shopOpts.map(o=>o.shopCode),['DHK-002','DHK-003','DHK-001'],'dropdown urgent first, no-sub shop included');
eq(shopOpts[2].label,'DHK-001 \u2014 Alpha Store (Rahim)','dropdown label code + shop + owner');
eq(shopOpts[2].planMonths,12); eq(shopOpts[1].status,'none'); eq(shopOpts[1].expiresAt,'');
ok(shopOpts[0].urgent&&shopOpts[1].urgent,'urgent flag for dropdown');
eq(M.adminShopOptions(null,'2026-12-27'),[],'no data = empty dropdown');
eq(M.adminShopOptions({shops:[{shopCode:' dhk-009 ',shopName:'Solo'}]},'2026-12-27')[0].shopCode,'DHK-009','code normalised in dropdown');
eq(JSON.stringify(adminInput),beforeAdmin,'dropdown options never mutate input');
ok(!JSON.stringify(shopOpts).includes('pin'),'dropdown carries no PIN');
ok(adminHtml.includes('id="sub-shop-pick"')&&adminHtml.includes('id="shop-code-pick"')&&
   adminHtml.includes('id="saved-shops-list"')&&adminHtml.includes('list="saved-shops-list"')&&
   adminHtml.includes('updateShopPickers')&&adminHtml.includes('adminShopOptions'),
  'saved-shop dropdown wired on renew/payment + shop forms, typing via datalist');
ok(adminHtml.includes('@media(max-width:720px)')&&adminHtml.includes('.grid{grid-template-columns:1fr}')&&
   adminHtml.includes('.toolbar{grid-template-columns:1fr}')&&adminHtml.includes('min-height:50px')&&
   adminHtml.includes('.table-wrap table{min-width:640px}'),
  'mobile: forms stack, big tap targets, tables scroll not squeeze');
ok(!/localStorage\.setItem\([^)]*(admin|key|token)/i.test(adminHtml),'dropdown run: still no key/token stored');


/* Organised sections + side menu + mobile bottom nav (backend admin run 7) */
['sec-dashboard','sec-shops','sec-renew','sec-payments','sec-audit','sec-export','sec-health']
  .forEach(function(id){
    ok(adminHtml.includes('id="'+id+'"'),
      'nav section wired: '+id);});
ok(adminHtml.indexOf('id="sec-dashboard"')<adminHtml.indexOf('id="sec-shops"')&&
   adminHtml.indexOf('id="sec-shops"')<adminHtml.indexOf('id="sec-renew"')&&
   adminHtml.indexOf('id="sec-renew"')<adminHtml.indexOf('id="sec-payments"')&&
   adminHtml.indexOf('id="sec-payments"')<adminHtml.indexOf('id="sec-audit"')&&
   adminHtml.indexOf('id="sec-audit"')<adminHtml.indexOf('id="sec-export"')&&
   adminHtml.indexOf('id="sec-export"')<adminHtml.indexOf('id="sec-health"'),
  'sections in organised order');
ok(adminHtml.includes('id="admin-nav"')&&adminHtml.includes('position:sticky')&&
   adminHtml.includes('function showScreen')&&adminHtml.includes('setActiveNav')&&!adminHtml.includes('IntersectionObserver'),
  'desktop side menu sticky, tab screens with active highlight');
ok(adminHtml.includes('@media(max-width:860px)')&&adminHtml.includes('position:fixed')&&
   adminHtml.includes('bottom:0')&&adminHtml.includes('env(safe-area-inset-bottom)')&&
   adminHtml.includes('min-height:58px'),
  'mobile app-like bottom nav, big tap, safe area');
ok(adminHtml.includes("ADMIN_SECTIONS.forEach")&&adminHtml.includes("$('admin-nav').hidden=true")&&
   adminHtml.includes('id="sub-shop-pick"'),
  'nav/sections hidden on lock, saved-shop dropdown kept');
ok(!/localStorage\.setItem\([^)]*(admin|key|token)/i.test(adminHtml),'nav run: still no key/token stored');

/* Backend sign-in "Failed to fetch" fix (2026-12-27 screenshot) */
ok(adminHtml.includes("script-src 'self' 'unsafe-inline'"),
  'CSP allows same-origin membership.js (was blocked: unsafe-inline only)');
ok(adminHtml.includes("credentials:'omit'") && adminHtml.includes("redirect:'follow'") &&
   adminHtml.includes("'Content-Type':'text/plain;charset=utf-8'"),
  'Apps Script fetch: text/plain (no preflight), follow redirect, no credentials');
ok(adminHtml.includes("action==='adminLogin'||action==='adminList'") &&
   adminHtml.includes('attempts=retryable?3:1'),
  'network retry only for login/read actions, never writes');
ok(adminHtml.includes('r.text()') && !adminHtml.includes('return r.json();'),
  'response parsed from text so HTML error pages give a clear message');
ok(!adminHtml.includes("msg('❌ '+e.message,false);});\n};") ||
   adminHtml.includes('btn.disabled=true'),
  'login button disabled while signing in (no double-tap lock queue)');
ok(adminHtml.includes('Signed in, but data did not load'),
  'data-load failure after login no longer looks like sign-in failure');


/* Monthly/yearly backend report + delete UI */
(function(){
  var M = (typeof PosMembership!=='undefined') ? PosMembership : require('../membership.js');
  var data={shops:[{shopCode:'A-1',shopName:'A',createdAt:'2026-12-02'}],
    subscriptions:[{shopCode:'A-1',planMonths:12,amount:9000,createdAt:'2026-12-02',startsAt:'2026-12-02',expiresAt:'2027-12-02'},
      {shopCode:'A-1',planMonths:1,amount:999,createdAt:'2027-01-03',startsAt:'2027-01-03',expiresAt:'2027-02-03'}],
    payments:[{shopCode:'A-1',amount:9000,method:'bKash',paidAt:'2026-12-02'},
      {shopCode:'A-1',amount:999,method:'Cash',paidAt:'2027-01-03'}]};
  var dec=M.adminPeriodReport(data,'2026-12');
  ok(dec.collection===9000&&dec.newShops.length===1&&dec.plans[0].planMonths===12,'monthly report collection/new/plan');
  var y27=M.adminPeriodReport(data,'2027');
  ok(y27.collection===999&&y27.renewedShops.length===1&&y27.expiredShops.length===1,'yearly report renewed/expired');
  ok(M.adminPeriodReport(data,'bad')===null,'bad period rejected');
})();
ok(adminHtml.includes('id="sec-reports"')&&adminHtml.includes('data-target="sec-reports"')&&
   adminHtml.includes('report-csv')&&adminHtml.includes('report-print'),'reports section nav/csv/print');
ok(adminHtml.includes('data-delete-shop')&&adminHtml.includes('adminDeleteShop')&&
   adminHtml.includes('membership.js?v=11'),'delete shop UI wired');
ok(adminHtml.includes('confirmCode:code,confirmShopCode:code')&&
   adminHtml.includes('token:token,adminToken:token')&&
   adminHtml.includes('j.token||j.adminToken'),
   'delete/auth send both field names (confirmCode+confirmShopCode, token+adminToken)');

/* QA 2026-12-27: deployed v3 backend flat shapes + action fallback */
(function(){
  var M=(typeof PosMembership!=='undefined')?PosMembership:require('../membership.js');
  var flat=M.normalizeVerifyShop({ok:true,shopCode:'QA-1',shopName:'QA Shop',ownerName:'QA Owner',status:'active',expiresAt:'2027-01-27T12:00:00Z',daysLeft:31},'QA-1');
  ok(flat.shopName==='QA Shop'&&flat.subscription.code==='active'&&flat.subscription.expiresAt==='2027-01-27'&&flat.staff.length===1&&flat.staff[0].role==='owner','flat verifyShop normalised with owner option');
  var susp=M.normalizeVerifyShop({shopName:'S',status:'suspended',expiresAt:'2027-01-27',daysLeft:0},'S-1');
  ok(susp.subscription.code==='suspended'&&!susp.subscription.canRead,'flat suspended normalised');
  var nested=M.normalizeVerifyShop({shop:{shopName:'N'},subscription:{code:'grace',expiresAt:'2026-12-20'},staff:[{id:'1',name:'A',role:'manager'}]},'N-1');
  ok(nested.shopName==='N'&&nested.subscription.code==='grace'&&nested.staff[0].name==='A','nested verifyShop unchanged');
  var pin=M.normalizeVerifyPin({staffId:'x1',name:'QA Owner',role:'owner',shop:{shopCode:'QA-1',status:'active',expiresAt:'2027-01-27T00:00:00Z',daysLeft:31}});
  ok(pin.staff.id==='x1'&&pin.subscription.expiresAt==='2027-01-27','flat verifyPin normalised');
})();
ok(adminHtml.includes("api('adminCreateShop'")&&adminHtml.includes("api('adminRecordPayment',ex)")&&adminHtml.includes('shopCode:btn.dataset.code'),'admin UI deployed-backend action fallback + setStatus shopCode');
/* Launch 2026-12-27: simple English-first admin + help manual */
ok(adminHtml.includes('<html lang="en">')&&adminHtml.includes("var lang='en'")&&adminHtml.includes("setLang('en')"),'admin English-first default');
['sec-dashboard','sec-shops','sec-renew','sec-payments','sec-help'].forEach(function(id){
  ok(adminHtml.includes('data-target="'+id+'"'),'simple nav: '+id);});
ok(adminHtml.includes('not</b> an online payment gateway')&&adminHtml.includes('Reports &amp; payment records'),'payments merged into Reports, not gateway');
ok(!adminHtml.includes('data-target="sec-audit"')&&!adminHtml.includes('data-target="sec-export"')&&!adminHtml.includes('data-target="sec-health"'),'audit/export/health grouped under More tools, not main nav');
ok(adminHtml.includes('id="more-tools"')&&adminHtml.includes('More tools'),'more tools grouping');
ok(adminHtml.includes('id="sec-help"')&&adminHtml.includes('Help — how to use this admin')&&adminHtml.includes('Failed to fetch')&&adminHtml.includes('Monthly / yearly reports')&&adminHtml.includes('Delete a shop')&&adminHtml.includes('Follow-up'),'help manual topics');
ok(adminHtml.includes('border-top:10px')&&adminHtml.includes('#sec-reports{border-top-color')&&adminHtml.includes('min-height:64px'),'big colour-separated sections + mobile nav');
ok(adminHtml.includes('id="sub-reduce"')&&adminHtml.includes('id="sub-set-expiry"')&&adminHtml.includes('adminReduceSubscription')&&adminHtml.includes('Reduce subscription'),'reduce subscription UI');
/* Backend simplify 1/3 2026-12-27: English-first static, easy manage, bugfix */
ok(adminHtml.includes('>Admin sign-in</h2>')&&adminHtml.includes('>Save shop</button>')&&
   !adminHtml.includes('>অ্যাডমিন লগইন</h2>'),'admin static text English-first (no BN flash)');
ok(adminHtml.includes('Who needs what today')&&adminHtml.includes('Every shop in one place')&&
   adminHtml.includes('Pick a shop, set plan and amount'),'one-line guidance per main section');
ok(adminHtml.includes('class="reduce-box"')&&adminHtml.includes('#shop-card{margin-top:22px')&&
   adminHtml.includes('#sub-card{border'),'colour-separated shop/renew/reduce panels');
ok(adminHtml.includes('function busy(ids,fn)')&&adminHtml.includes("busy(['sub-add','sub-extend','pay-add']")&&
   adminHtml.includes("busy(['shop-save']"),'write buttons locked while saving (no double-record)');
ok(adminHtml.includes("'sec-payments':['sec-payments','sec-reports']")&&adminHtml.includes("'sec-more':['sec-audit','sec-export','sec-health']")&&adminHtml.includes("$('login-card').hidden=true"),'tab screens map Reports/More, login hidden after sign-in');
ok(adminHtml.includes('#msg{position:sticky')&&adminHtml.includes("e.key==='Enter'"),'sticky status message + Enter to sign in');
/* Backend simplify 2/3 2026-12-27: readable money, clear preview, clean print, bugfixes */
ok(adminHtml.includes("function fmt(n)")&&adminHtml.includes("toLocaleString('en-IN')")&&
   adminHtml.includes('fmt(c.totalPaid)')&&adminHtml.includes('fmt(r.collection)'),
  'money shown with lakh grouping everywhere in admin');
ok(adminHtml.includes('Add subscription: runs until')&&adminHtml.includes("'Extend: '")&&
   adminHtml.includes('PosMembership.addMonths(opt.expiresAt,months)'),
  'preview separates Add expiry from Extend expiry');
ok(adminHtml.includes('>1 month</option>')&&adminHtml.includes('>12 months</option>')&&
   adminHtml.includes('data-en="24 months"'),'plan options labelled in months, English first');
ok(adminHtml.includes('@media print')&&adminHtml.includes('#sec-reports{border:0')&&
   adminHtml.includes('prefers-reduced-motion'),'print shows report only; reduced motion respected');
ok(adminHtml.includes('bridgeSelect(code);showScreen')&&
   adminHtml.includes("$('sub-amount').value='';$('sub-txn').value=''"),
  'shop save bridges code to Add/Renew; amount/Txn cleared after save');
ok(!adminHtml.includes("api-url').addEventListener('input'")&&
   adminHtml.includes('Type your Admin key first'),
  'partial API URL no longer saved while typing; empty key guarded');
ok(adminHtml.includes("$('payments-summary').textContent=''")&&adminHtml.includes('writeBusy=false;')&&
   adminHtml.includes("busy(['export-json','export-csv']"),
  'lock clears summaries and write lock; export double-tap guarded');
ok(adminHtml.includes("typeof fn==='function'")&&adminHtml.includes("busy(['shop-save'],function()"),
  'busy guard is lazy: blocked tap never starts the API call');
ok(adminHtml.includes('data-en="📊 Reports &amp; payment records"')&&
   adminHtml.includes('data-en="Dashboard"')&&adminHtml.includes('aria-current'),
  'nav/reports bilingual with English primary; aria-current on active nav');
/* Backend simplify 3/3 2026-12-27: clear state, local date, calm finish */
ok(adminHtml.includes('function localToday()')&&
   !adminHtml.includes('toISOString().slice(0,10)')&&
   adminHtml.includes('localToday().slice(0,7)'),
  'admin uses local (Dhaka) calendar date, not UTC yesterday');
ok(adminHtml.includes('Do not change the URL unless')&&
   adminHtml.includes('Txn ID (if any)')&&adminHtml.includes('placeholder="e.g. 6000"'),
  'English-first plain hints on sign-in and payment fields');
ok(adminHtml.includes("amt>0")&&adminHtml.includes("autoField.amount=false;updatePreview()")&&
   adminHtml.includes('preview line (expiry, amount and method)'),
  'preview shows amount and method before saving');
ok(adminHtml.includes('function goRenew(code,plan)')&&adminHtml.includes('function fillShopForm(code')&&
   adminHtml.includes('goRenew(btn.dataset.fuRenew')&&adminHtml.includes('fillShopForm(btn.dataset.edit'),
  'renew/edit actions share one helper each');
ok(adminHtml.includes("aria-pressed")&&adminHtml.includes('.chip.on{')&&
   adminHtml.includes('empty-state'),
  'active filter/month chip is visible; calm empty states');
ok(adminHtml.includes("busy([btn],function(){return api('adminSetStatus'")&&
   adminHtml.includes("busy([btn],function(){return api('adminDeleteShop'")&&
   adminHtml.includes('Please wait — the previous action'),
  'suspend/delete double-tap guarded with please-wait message');
ok(adminHtml.includes('report-month-label')&&adminHtml.includes("$('report-year-label').hidden=!yearly")&&
   adminHtml.includes('Full backup')&&adminHtml.includes('Filtered lists'),
  'report shows month or year only; export grouped full vs filtered');
ok(adminHtml.includes("'\\ufeff'+[cols.map(cell)")&&
   adminHtml.includes("'sub-shop','sub-start'")&&adminHtml.includes("$('sub-months').value='12'"),
  'CSV BOM for Bangla in Excel; lock clears stale start date and resets choices');

/* Automate bridges 2026-12-28: one change updates related values */
const bridge=M.adminBridgeDefaults(adminInput,' dhk-001 ','2026-12-27');
eq(bridge.planMonths,12); eq(bridge.amount,9999,'last plan amount suggested');
eq(bridge.method,'bKash','last payment method suggested');
eq(bridge.startDate,'2026-12-27'); eq(bridge.extendStart,'2027-01-01','extend keeps paid days');
eq(bridge.reduceDate,'2027-01-01'); eq(bridge.reportMonth,'2026-12');
eq(M.adminBridgeDefaults(adminInput,'DHK-001','2026-12-27',3).amount,2500,'plan change rescales amount');
eq(M.adminBridgeDefaults(adminInput,'DHK-003','2026-12-27').amount,0,'no-sub shop: no invented amount');
eq(M.adminBridgeDefaults(adminInput,'DHK-999','2026-12-27'),null,'unknown shop: no bridge');
eq(M.adminReduceBridge('2027-01-01',7,'days','').date,'2026-12-25','reduce days -> date');
eq(M.adminReduceBridge('2027-01-01',1,'months','').date,'2026-12-01','reduce months -> date');
eq(M.adminReduceBridge('2027-01-01','','','2026-12-25').amount,7,'reduce date -> days');
eq(JSON.stringify(adminInput),beforeAdmin,'bridge never mutates input');
ok(adminHtml.includes('function bridgeSelect(code,opts)')&&
   adminHtml.includes('function applyPlanBridge()')&&
   adminHtml.includes('function syncPeriod(month)')&&
   adminHtml.includes('function reduceBridge(fromDate)')&&
   adminHtml.includes('autoField={amount:true,method:true,start:true}')&&
   adminHtml.includes("bridgeSelect(this.value,{render:true})")&&
   adminHtml.includes("syncPeriod(localToday().slice(0,7))")&&
   adminHtml.includes('membership.js?v=11'),
  'admin bridges wired: shop/plan/amount/method/dates/period/reduce');
ok(!/localStorage\.setItem\([^)]*(admin|key|token)/i.test(adminHtml),'bridge run: still no key/token stored');
console.log('membership tests: ' + n + ' passed');
