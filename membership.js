/* Super Shop POS — membership production core (pure, testable).
   No secrets in this file. Admin keys / signing secrets live only in
   Apps Script Properties; staff PINs are verified server-side and are
   never exported. Client roles: owner | manager | salesman
   (salesman maps to the existing POS "cashier" permission set). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PosMembership = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var PLAN_MONTHS = [1, 3, 6, 12, 24];
  var ROLES = ['owner', 'manager', 'salesman'];
  var GRACE_DAYS = 7;
  var EXPORT_SCHEMA_VERSION = 1;
  var SECRET_KEYS = /^(pin|pinhash|salt|password|passwd|secret|token|adminkey|apikey|branchToken|managerPin)$/i;

  function normalizeShopCode(v) {
    return String(v || '').toUpperCase().replace(/[^A-Z0-9-]/g, '')
      .replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  }
  function validShopCode(v) { return /^[A-Z0-9][A-Z0-9-]{2,23}$/.test(normalizeShopCode(v)); }
  function isoDate(v) {
    var s = String(v || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) ? s : '';
  }
  function addMonths(dateStr, months) {
    var d = isoDate(dateStr); if (!d) return '';
    var p = d.split('-').map(Number);
    var total = (p[0] * 12 + (p[1] - 1)) + Number(months || 0);
    var y = Math.floor(total / 12), m = total % 12;
    var lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    var day = Math.min(p[2], lastDay);
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return y + '-' + pad(m + 1) + '-' + pad(day);
  }
  function dayDiff(from, to) {
    var a = isoDate(from), b = isoDate(to); if (!a || !b) return null;
    return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
  }
  /* Subscription lifecycle. Expiry day itself is still active; the next
     GRACE_DAYS days are read-only grace; after that, blocked. Suspended
     always wins. Returns BN+EN labels for the client banner. */
  function subscriptionStatus(sub, today) {
    sub = sub || {}; today = isoDate(today);
    var expiry = isoDate(sub.expiresAt || sub.expiry || '');
    var base = { expiresAt: expiry, graceDays: GRACE_DAYS, readOnly: false, canWrite: false, canRead: false };
    if (sub.status === 'suspended') return Object.assign(base, { code: 'suspended',
      labelBn: 'সাবস্ক্রিপশন স্থগিত — Omi-র সঙ্গে যোগাযোগ করুন', labelEn: 'Subscription suspended — please contact the provider' });
    if (!expiry || !today) return Object.assign(base, { code: 'unknown',
      labelBn: 'সাবস্ক্রিপশনের মেয়াদ জানা নেই', labelEn: 'Subscription expiry unknown' });
    var left = dayDiff(today, expiry); base.daysLeft = left;
    if (left >= 0) return Object.assign(base, { code: left <= 7 ? 'expiring' : 'active', canWrite: true, canRead: true,
      labelBn: left === 0 ? 'আজই মেয়াদ শেষ — রিনিউ করুন' : 'মেয়াদ বাকি ' + left + ' দিন',
      labelEn: left === 0 ? 'Expires today — please renew' : left + ' day(s) left' });
    if (-left <= GRACE_DAYS) return Object.assign(base, { code: 'grace', readOnly: true, canRead: true,
      graceDaysLeft: GRACE_DAYS + left,
      labelBn: 'মেয়াদ শেষ — ' + (GRACE_DAYS + left) + ' দিনের গ্রেসে শুধু দেখা যাবে, নতুন বিক্রি/এন্ট্রি বন্ধ। রিনিউ করুন',
      labelEn: 'Expired — read-only grace for ' + (GRACE_DAYS + left) + ' more day(s); new sales/entries are blocked. Please renew' });
    return Object.assign(base, { code: 'expired',
      labelBn: 'সাবস্ক্রিপশনের মেয়াদ ও গ্রেস শেষ — রিনিউ ছাড়া ঢোকা যাবে না',
      labelEn: 'Subscription and grace period ended — renewal required' });
  }
  function makeSubscription(input, today) {
    input = input || {}; var errors = [];
    var shopCode = normalizeShopCode(input.shopCode);
    if (!validShopCode(shopCode)) errors.push('shopCode');
    var months = Number(input.planMonths);
    if (PLAN_MONTHS.indexOf(months) < 0) errors.push('planMonths');
    var startsAt = isoDate(input.startsAt) || isoDate(today);
    if (!startsAt) errors.push('startsAt');
    var amount = Number(input.amount);
    if (!(amount >= 0)) errors.push('amount');
    if (errors.length) return { ok: false, errors: errors, subscription: null };
    return { ok: true, errors: [], subscription: {
      id: String(input.id || ('SUB-' + shopCode + '-' + startsAt)),
      shopCode: shopCode, planMonths: months, startsAt: startsAt,
      expiresAt: addMonths(startsAt, months), amount: amount,
      method: String(input.method || ''), txnId: String(input.txnId || ''),
      status: input.status === 'suspended' ? 'suspended' : 'active',
      createdAt: String(input.createdAt || ''), updatedAt: String(input.updatedAt || '') } };
  }
  function extendSubscription(sub, planMonths, today) {
    var months = Number(planMonths);
    if (!sub || PLAN_MONTHS.indexOf(months) < 0) return { ok: false, errors: ['planMonths'], subscription: null };
    var t = isoDate(today), expiry = isoDate(sub.expiresAt);
    /* Renewing early keeps paid days; renewing late starts from today. */
    var from = (expiry && t && dayDiff(t, expiry) >= 0) ? expiry : t;
    if (!from) return { ok: false, errors: ['today'], subscription: null };
    var next = Object.assign({}, sub, { planMonths: months, status: 'active',
      expiresAt: addMonths(from, months) });
    return { ok: true, errors: [], subscription: next };
  }
  /* Client login step 1 (shop code -> Verify). First ever login for a shop
     exposes ONLY Owner (owner sets the first PIN / is created by admin);
     once staff exist, the dropdown lists active staff by role. PIN entry
     is a separate server-verified step — never decide it client-side. */
  function loginOptions(shop, staff) {
    if (!shop || !validShopCode(shop.shopCode)) return { ok: false, code: 'shop-not-found', options: [] };
    var active = (staff || []).filter(function (s) {
      return s && s.active !== false && ROLES.indexOf(s.role) >= 0 &&
        normalizeShopCode(s.shopCode || shop.shopCode) === normalizeShopCode(shop.shopCode);
    }).map(function (s) { return { id: String(s.id), name: String(s.name || ''), role: s.role }; });
    if (!active.length) return { ok: true, code: 'first-owner-only', firstLogin: true,
      options: [{ id: '', name: 'Owner', role: 'owner' }] };
    var rank = { owner: 0, manager: 1, salesman: 2 };
    active.sort(function (a, b) { return rank[a.role] - rank[b.role] || a.name.localeCompare(b.name); });
    return { ok: true, code: 'staff-list', firstLogin: false, options: active };
  }
  function ownerCanAddStaff(actor, newRole) {
    return !!(actor && actor.role === 'owner' && ROLES.indexOf(newRole) >= 0);
  }
  /* Sync policy: demo is a separate build whose toggle defaults OFF and is
     switched on manually; a real (paid) shop always auto-syncs, no toggle. */
  function syncPolicy(mode, manualToggle) {
    if (mode === 'real') return { mode: 'real', autoSync: true, toggleVisible: false,
      labelBn: 'অটো সিঙ্ক সবসময় চালু', labelEn: 'Auto-sync always on' };
    return { mode: 'demo', autoSync: manualToggle === true, toggleVisible: true,
      labelBn: manualToggle === true ? 'ডেমো অটো সিঙ্ক চালু (নিজে চালু করেছেন)' : 'ডেমো অটো সিঙ্ক বন্ধ — নিজে চালু করুন',
      labelEn: manualToggle === true ? 'Demo auto-sync ON (switched on manually)' : 'Demo auto-sync OFF — switch it on manually' };
  }
  function stripSecrets(value) {
    if (Array.isArray(value)) return value.map(stripSecrets);
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (k) {
        if (SECRET_KEYS.test(k)) return;
        out[k] = stripSecrets(value[k]);
      });
      return out;
    }
    return value;
  }
  function rows(v) { return Array.isArray(v) ? v : []; }
  /* EXIT POINT: one versioned export of EVERYTHING needed to rebuild on a
     future database with zero loss. Staff rows carry metadata only — no
     PIN, hash or salt anywhere (stripSecrets is recursive). Stock is
     exported both as product qty and as an explicit stock table. */
  function exportAll(input, exportedAt) {
    input = input || {};
    var pos = input.pos || {}, admin = input.admin || {};
    var products = rows(pos.products);
    var tables = {
      shops: rows(admin.shops).length ? rows(admin.shops)
        : (pos.settings ? [{ shopCode: normalizeShopCode(pos.settings.shopCode || pos.settings.branchId || ''),
            shopName: pos.settings.shopName || '', shopNameEn: pos.settings.shopNameEn || '',
            address: pos.settings.address || '', bin: pos.settings.bin || '' }] : []),
      subscriptions: rows(admin.subscriptions),
      payments: rows(admin.payments),
      products: products,
      customers: rows(pos.customers),
      sales: rows(pos.sales),
      quotations: rows(pos.quotations),
      purchases: rows(pos.purchases),
      returns: rows(pos.returns),
      suppliers: rows(pos.suppliers),
      expenses: rows(pos.expenses),
      stock: products.map(function (p) { return { productId: p && p.id, barcode: (p && p.barcode) || '',
        nameEn: (p && p.nameEn) || '', qty: Number(p && p.stock) || 0,
        branchId: (pos.settings && pos.settings.branchId) || '' }; }),
      staff: rows(admin.staff).length ? rows(admin.staff) : rows(pos.users)
    };
    /* Preserve every other POS collection too, so nothing is silently lost. */
    var extra = {};
    Object.keys(pos).forEach(function (k) {
      if (['products','customers','sales','quotations','purchases','returns','suppliers','expenses','users','settings'].indexOf(k) >= 0) return;
      extra[k] = pos[k];
    });
    var clean = stripSecrets({ tables: tables, settings: pos.settings || {}, extra: extra });
    var counts = {};
    Object.keys(clean.tables).forEach(function (k) { counts[k] = clean.tables[k].length; });
    return { app: 'supershop-pos', kind: 'full-exit-export',
      schemaVersion: EXPORT_SCHEMA_VERSION,
      exportedAt: String(exportedAt || ''),
      counts: counts, tables: clean.tables,
      settings: clean.settings, extra: clean.extra };
  }
  function csvCell(v) {
    if (v == null) v = '';
    if (typeof v === 'object') v = JSON.stringify(v);
    return '"' + String(v).replace(/"/g, '""') + '"';
  }
  function tableCsv(rowsIn) {
    var list = rows(rowsIn), cols = [], seen = {};
    list.forEach(function (r) { if (r && typeof r === 'object')
      Object.keys(r).forEach(function (k) { if (!seen[k]) { seen[k] = 1; cols.push(k); } }); });
    var lines = [cols.map(csvCell).join(',')];
    list.forEach(function (r) {
      lines.push(cols.map(function (c) { return csvCell(r ? r[c] : ''); }).join(','));
    });
    return lines.join('\n');
  }
  function exportCsvBundle(exportObj) {
    var out = {};
    Object.keys((exportObj && exportObj.tables) || {}).forEach(function (k) {
      out[k + '.csv'] = tableCsv(exportObj.tables[k]);
    });
    return out;
  }
  /* Regular backup: due when the last successful backup is >= 24h old
     (or never). The Apps Script side also runs a daily Drive copy. */
  function backupDue(lastBackupAt, nowMs) {
    var t = lastBackupAt ? Date.parse(lastBackupAt) : NaN;
    if (isNaN(t)) return { due: true, ageHours: null, code: 'never' };
    var ageHours = Math.floor(((Number(nowMs) || 0) - t) / 3600000);
    return { due: ageHours >= 24, ageHours: ageHours, code: ageHours >= 24 ? 'due' : 'fresh' };
  }
  /* Run101 renewal centre (admin only): one urgency-sorted view of every
     shop so pilot follow-up is never missed. Pure/read-only. */
  function normalizeBdPhone(v) {
    var d = String(v || '').replace(/[^0-9]/g, '');
    if (d.indexOf('880') === 0) d = d.slice(3);
    if (d.length === 10 && d.charAt(0) === '1') d = '0' + d;
    return /^01[3-9][0-9]{8}$/.test(d) ? '880' + d.slice(1) : '';
  }
  function renewalCentre(input, today) {
    input = input || {};
    var shops = {}, pays = {};
    rows(input.shops).forEach(function (sh) { if (sh) shops[normalizeShopCode(sh.shopCode)] = sh; });
    rows(input.payments).forEach(function (pay) {
      if (!pay) return; var c = normalizeShopCode(pay.shopCode);
      (pays[c] = pays[c] || []).push(pay);
    });
    var rank = { expired: 0, grace: 1, suspended: 2, expiring: 3, unknown: 4, active: 5 };
    var out = rows(input.subscriptions).map(function (sub) {
      var code = normalizeShopCode(sub && sub.shopCode), shop = shops[code] || {};
      var st = (sub && sub.statusNow && sub.statusNow.code) ? sub.statusNow : subscriptionStatus(sub, today);
      var list = (pays[code] || []).slice().sort(function (a, b) {
        return String(b.paidAt || b.createdAt || '').localeCompare(String(a.paidAt || a.createdAt || '')); });
      return { shopCode: code, shopName: String(shop.shopName || ''), ownerName: String(shop.ownerName || ''),
        phone: String(shop.phone || ''), waPhone: normalizeBdPhone(shop.phone),
        planMonths: Number(sub && sub.planMonths) || 0, startsAt: isoDate(sub && sub.startsAt),
        expiresAt: isoDate(sub && sub.expiresAt), status: st.code,
        daysLeft: typeof st.daysLeft === 'number' ? st.daysLeft : dayDiff(today, sub && sub.expiresAt),
        amount: Number(sub && sub.amount) || 0,
        totalPaid: list.reduce(function (t, x) { return t + (Number(x.amount) || 0); }, 0),
        paymentCount: list.length, lastPayment: list[0] || null,
        urgent: ['expired', 'grace', 'suspended', 'expiring'].indexOf(st.code) >= 0 };
    }).sort(function (a, b) {
      return (rank[a.status] - rank[b.status]) ||
        String(a.expiresAt || '9999').localeCompare(String(b.expiresAt || '9999')) ||
        a.shopCode.localeCompare(b.shopCode);
    });
    var counts = { total: out.length, urgent: 0, active: 0, expiring: 0, grace: 0, expired: 0, suspended: 0 };
    out.forEach(function (r) { if (r.urgent) counts.urgent++;
      if (counts[r.status] != null) counts[r.status]++; });
    return { rows: out, counts: counts };
  }

  /* Admin organised view (Omi only): ONE row per shop (latest subscription),
     shops with no subscription included, urgent first, search + status/plan
     filter. Pure/read-only; input never mutated. */
  function adminShopView(input, today, opts) {
    input = input || {}; opts = opts || {}; today = isoDate(today);
    var q = String(opts.query || '').trim().toLowerCase()
      .replace(/[০-৯]/g, function (d) { return '০১২৩৪৫৬৭৮৯'.indexOf(d); });
    var statusFilter = String(opts.status || 'all');
    var planFilter = String(opts.plan == null ? 'all' : opts.plan);
    var subs = {}, pays = {}, staffCount = {};
    rows(input.subscriptions).forEach(function (sub) {
      if (!sub) return; var c = normalizeShopCode(sub.shopCode);
      var cur = subs[c];
      if (!cur || String(sub.expiresAt || '') > String(cur.expiresAt || '') ||
          (String(sub.expiresAt || '') === String(cur.expiresAt || '') && sub.status === 'suspended'))
        subs[c] = sub;
    });
    rows(input.payments).forEach(function (pay) {
      if (!pay) return; var c = normalizeShopCode(pay.shopCode);
      (pays[c] = pays[c] || []).push(pay);
    });
    rows(input.staff).forEach(function (st) {
      if (!st) return; var c = normalizeShopCode(st.shopCode);
      staffCount[c] = (staffCount[c] || 0) + 1;
    });
    var shopMap = {};
    rows(input.shops).forEach(function (sh) { if (sh) shopMap[normalizeShopCode(sh.shopCode)] = sh; });
    Object.keys(subs).forEach(function (c) { if (!shopMap[c]) shopMap[c] = { shopCode: c }; });
    var rank = { expired: 0, none: 1, grace: 2, suspended: 3, expiring: 4, unknown: 5, active: 6 };
    var all = Object.keys(shopMap).map(function (code) {
      var shop = shopMap[code] || {}, sub = subs[code] || null;
      var st = sub ? ((sub.statusNow && sub.statusNow.code) ? sub.statusNow
        : subscriptionStatus(sub, today)) : { code: 'none' };
      var list = (pays[code] || []).slice().sort(function (a, b) {
        return String(b.paidAt || b.createdAt || '').localeCompare(String(a.paidAt || a.createdAt || '')); });
      return { shopCode: code, shopName: String(shop.shopName || ''),
        ownerName: String(shop.ownerName || ''), phone: String(shop.phone || ''),
        address: String(shop.address || ''), waPhone: normalizeBdPhone(shop.phone),
        subId: sub ? String(sub.id || '') : '', subStatus: sub ? String(sub.status || 'active') : '',
        planMonths: sub ? (Number(sub.planMonths) || 0) : 0,
        startsAt: sub ? isoDate(sub.startsAt) : '', expiresAt: sub ? isoDate(sub.expiresAt) : '',
        status: st.code, daysLeft: sub ? (typeof st.daysLeft === 'number' ? st.daysLeft
          : dayDiff(today, sub.expiresAt)) : null,
        amount: sub ? (Number(sub.amount) || 0) : 0,
        method: sub ? String(sub.method || '') : '', txnId: sub ? String(sub.txnId || '') : '',
        totalPaid: list.reduce(function (t, x) { return t + (Number(x.amount) || 0); }, 0),
        paymentCount: list.length, lastPayment: list[0] || null,
        staffCount: staffCount[code] || 0,
        urgent: ['expired', 'none', 'grace', 'suspended', 'expiring'].indexOf(st.code) >= 0 };
    }).sort(function (a, b) {
      return (rank[a.status] - rank[b.status]) ||
        String(a.expiresAt || '9999').localeCompare(String(b.expiresAt || '9999')) ||
        String(a.shopName || a.shopCode).localeCompare(String(b.shopName || b.shopCode));
    });
    var month = today ? today.slice(0, 7) : '';
    var counts = { total: all.length, urgent: 0, active: 0, expiring: 0, grace: 0,
      expired: 0, suspended: 0, none: 0, totalPaid: 0, monthPaid: 0 };
    all.forEach(function (r) { if (r.urgent) counts.urgent++;
      if (counts[r.status] != null) counts[r.status]++; counts.totalPaid += r.totalPaid; });
    rows(input.payments).forEach(function (pay) {
      if (pay && month && String(pay.paidAt || pay.createdAt || '').slice(0, 7) === month)
        counts.monthPaid += Number(pay.amount) || 0;
    });
    var filtered = all.filter(function (r) {
      if (statusFilter === 'urgent' && !r.urgent) return false;
      if (statusFilter !== 'all' && statusFilter !== 'urgent' && r.status !== statusFilter) return false;
      if (planFilter !== 'all' && String(r.planMonths) !== planFilter) return false;
      if (!q) return true;
      var hay = [r.shopCode, r.shopName, r.ownerName, r.phone, r.address,
        String(r.phone).replace(/[^0-9]/g, '')].join(' ').toLowerCase();
      return q.split(/\s+/).every(function (w) { return hay.indexOf(w) >= 0; });
    });
    return { rows: filtered, allRows: all, counts: counts };
  }

  /* Duplicate payment guard (admin): same Txn ID anywhere = strong warning;
     same shop + same amount + same day = soft warning. Blank Txn (cash)
     never counts as a Txn duplicate. Pure/read-only. */
  function normTxn(v) { return String(v || '').trim().toUpperCase().replace(/\s+/g, ''); }
  function duplicatePaymentCheck(payments, candidate) {
    candidate = candidate || {};
    var txn = normTxn(candidate.txnId), code = normalizeShopCode(candidate.shopCode);
    var amount = Number(candidate.amount) || 0;
    var date = isoDate(candidate.paidAt || candidate.date || '');
    var txnMatches = [], sameDay = [];
    rows(payments).forEach(function (pay) {
      if (!pay) return;
      if (txn && normTxn(pay.txnId) === txn) txnMatches.push(pay);
      else if (code && normalizeShopCode(pay.shopCode) === code && amount > 0 &&
          (Number(pay.amount) || 0) === amount && date &&
          isoDate(pay.paidAt || pay.createdAt || '') === date) sameDay.push(pay);
    });
    return { level: txnMatches.length ? 'txn' : (sameDay.length ? 'same-day' : 'ok'),
      txnMatches: txnMatches, sameDayMatches: sameDay };
  }
  /* Payments list for admin: search + month (yyyy-mm) + method filter,
     newest first, with filtered total. Pure/read-only. */
  function adminPaymentsView(input, opts) {
    input = input || {}; opts = opts || {};
    var q = String(opts.query || '').trim().toLowerCase()
      .replace(/[০-৯]/g, function (d) { return '০১২৩৪৫৬৭৮৯'.indexOf(d); });
    var month = /^\d{4}-\d{2}$/.test(String(opts.month || '')) ? String(opts.month) : '';
    var method = String(opts.method || 'all');
    var shops = {};
    rows(input.shops).forEach(function (sh) { if (sh) shops[normalizeShopCode(sh.shopCode)] = sh; });
    var list = rows(input.payments).filter(function (pay) {
      if (!pay) return false;
      var date = isoDate(pay.paidAt || pay.createdAt || '');
      if (month && date.slice(0, 7) !== month) return false;
      if (method !== 'all' && String(pay.method || '') !== method) return false;
      if (!q) return true;
      var shop = shops[normalizeShopCode(pay.shopCode)] || {};
      var hay = [pay.shopCode, shop.shopName, shop.ownerName, pay.txnId, pay.method]
        .join(' ').toLowerCase();
      return q.split(/\s+/).every(function (w) { return hay.indexOf(w) >= 0; });
    }).slice().sort(function (a, b) {
      return String(b.paidAt || b.createdAt || '').localeCompare(String(a.paidAt || a.createdAt || ''));
    });
    return { rows: list, count: list.length,
      total: list.reduce(function (t, x) { return t + (Number(x.amount) || 0); }, 0) };
  }
  /* Filtered CSV row builders (no secrets — only fields already shown). */
  function adminShopsCsvRows(viewRows) {
    return rows(viewRows).map(function (r) {
      return { shopCode: r.shopCode, shopName: r.shopName, ownerName: r.ownerName,
        phone: r.phone, address: r.address, planMonths: r.planMonths,
        startsAt: r.startsAt, expiresAt: r.expiresAt, status: r.status,
        daysLeft: r.daysLeft == null ? '' : r.daysLeft, totalPaid: r.totalPaid,
        paymentCount: r.paymentCount, staffCount: r.staffCount };
    });
  }
  function adminPaymentsCsvRows(payments, shops) {
    var map = {};
    rows(shops).forEach(function (sh) { if (sh) map[normalizeShopCode(sh.shopCode)] = sh; });
    return rows(payments).map(function (pay) {
      var shop = map[normalizeShopCode(pay && pay.shopCode)] || {};
      return { date: isoDate(pay && (pay.paidAt || pay.createdAt) || ''),
        shopCode: normalizeShopCode(pay && pay.shopCode), shopName: String(shop.shopName || ''),
        amount: Number(pay && pay.amount) || 0, method: String((pay && pay.method) || ''),
        txnId: String((pay && pay.txnId) || ''), subscriptionId: String((pay && pay.subscriptionId) || '') };
    });
  }
  /* Admin audit view: newest first, optional search, capped. Rows come
     from Membership.gs AdminAudit via adminList (older deployments return
     none — the UI says so instead of pretending). Pure/read-only. */
  function adminAuditView(audit, opts) {
    opts = opts || {};
    var q = String(opts.query || '').trim().toLowerCase();
    var limit = Math.min(200, Math.max(1, Number(opts.limit) || 50));
    var list = rows(audit).filter(function (a) {
      if (!a) return false;
      if (!q) return true;
      return [a.at, a.action, a.shopCode, a.detail].join(' ').toLowerCase().indexOf(q) >= 0;
    }).slice().sort(function (a, b) {
      return String(b.at || '').localeCompare(String(a.at || ''));
    });
    return { rows: list.slice(0, limit), count: list.length };
  }

  /* Today's follow-up queue for Omi: every shop needing action now,
     most urgent first. Urgent = expired/none/grace/suspended/expiring
     (<=7d); active shops expiring in 8-14 days join as 'soon' so the
     reminder goes out before the last week. Each row carries one plain
     action (BN+EN) and whether WhatsApp can reach the shop (valid BD
     mobile). Derived from adminShopView — no backend change. Pure. */
  function adminFollowUpQueue(input, today) {
    var view = adminShopView(input, today, {});
    var rank = { expired: 0, grace: 1, none: 2, suspended: 3, expiring: 4, soon: 5 };
    var actions = {
      expired: { bn: 'এখনই রিনিউ করান — দোকান বন্ধ আছে', en: 'Renew now — shop is blocked' },
      grace: { bn: 'আজই রিনিউ করান — গ্রেস চলছে, বিক্রি বন্ধ', en: 'Renew today — grace, sales blocked' },
      none: { bn: 'প্রথম সাবস্ক্রিপশন বিক্রি করুন', en: 'Sell the first subscription' },
      suspended: { bn: 'স্থগিত কেন — যাচাই করে চালু/রিনিউ করুন', en: 'Check why suspended — activate/renew' },
      expiring: { bn: 'রিনিউয়ের মনে করিয়ে দিন — এই সপ্তাহেই শেষ', en: 'Remind to renew — ends this week' },
      soon: { bn: 'আগাম মনে করিয়ে দিন — ২ সপ্তাহের মধ্যে শেষ', en: 'Early reminder — ends within 2 weeks' }
    };
    var queue = view.allRows.filter(function (r) {
      return r.urgent || (r.status === 'active' && r.daysLeft != null &&
        r.daysLeft > 7 && r.daysLeft <= 14);
    }).map(function (r) {
      var kind = r.urgent ? r.status : 'soon';
      return Object.assign({}, r, { kind: kind,
        actionBn: actions[kind].bn, actionEn: actions[kind].en,
        canWhatsApp: !!r.waPhone });
    }).sort(function (a, b) {
      return (rank[a.kind] - rank[b.kind]) ||
        String(a.expiresAt || '9999').localeCompare(String(b.expiresAt || '9999')) ||
        String(a.shopName || a.shopCode).localeCompare(String(b.shopName || b.shopCode));
    });
    var counts = { total: queue.length, noPhone: 0 };
    queue.forEach(function (r) { counts[r.kind] = (counts[r.kind] || 0) + 1;
      if (!r.canWhatsApp) counts.noPhone++; });
    return { rows: queue, counts: counts };
  }
  /* Last N months of collections (current month included, empty months
     kept as 0) for the admin payment summary chips. Pure/read-only. */
  function adminMonthlyPayments(payments, today, monthsBack) {
    var base = isoDate(today); if (!base) return [];
    var n = Math.min(12, Math.max(1, Number(monthsBack) || 6));
    var y = Number(base.slice(0, 4)), m = Number(base.slice(5, 7));
    var out = [], byMonth = {};
    for (var i = n - 1; i >= 0; i--) {
      var mm = m - i, yy = y;
      while (mm <= 0) { mm += 12; yy--; }
      var key = yy + '-' + (mm < 10 ? '0' : '') + mm;
      var row = { month: key, total: 0, count: 0 };
      byMonth[key] = row; out.push(row);
    }
    rows(payments).forEach(function (pay) {
      if (!pay) return;
      var key = isoDate(pay.paidAt || pay.createdAt || '').slice(0, 7);
      if (byMonth[key]) { byMonth[key].total += Number(pay.amount) || 0; byMonth[key].count++; }
    });
    return out;
  }

  /* Data-health check for Omi: problems that quietly break a shop or
     the money record, most serious first. Pure/read-only, no backend
     change. 'high' = shop cannot log in / record is orphaned or wrong;
     'med' = fix soon (no WhatsApp, missing Txn, unpaid active, ...). */
  function adminDataHealth(input, today) {
    input = input || {}; today = isoDate(today);
    var issues = [];
    function add(severity, code, shopCode, bn, en) {
      issues.push({ severity: severity, code: code,
        shopCode: normalizeShopCode(shopCode), bn: bn, en: en });
    }
    var shopRows = rows(input.shops), subRows = rows(input.subscriptions),
      payRows = rows(input.payments), staffRows = rows(input.staff);
    var shops = {}, shopCount = {}, phoneOwners = {};
    shopRows.forEach(function (sh) {
      if (!sh) return; var c = normalizeShopCode(sh.shopCode);
      shops[c] = sh; shopCount[c] = (shopCount[c] || 0) + 1;
      var wa = normalizeBdPhone(sh.phone);
      if (wa) (phoneOwners[wa] = phoneOwners[wa] || []).push(c);
    });
    Object.keys(shopCount).forEach(function (c) {
      if (shopCount[c] > 1) add('high', 'duplicate-shop', c,
        'একই shop code-এর ' + shopCount[c] + 'টি সারি আছে — Sheet-এ একটি রাখুন',
        shopCount[c] + ' rows share this shop code — keep one in the Sheet');
    });
    Object.keys(phoneOwners).forEach(function (wa) {
      if (phoneOwners[wa].length > 1) add('med', 'duplicate-phone', phoneOwners[wa][0],
        'একই মোবাইল নম্বর একাধিক দোকানে: ' + phoneOwners[wa].join(', '),
        'Same mobile on several shops: ' + phoneOwners[wa].join(', '));
    });
    var activeStaff = {}, ownerCount = {};
    staffRows.forEach(function (st) {
      if (!st) return; var c = normalizeShopCode(st.shopCode);
      if (!shops[c]) { add('high', 'orphan-staff', c,
        'স্টাফ আছে কিন্তু এই code-এর দোকান নেই', 'Staff exist but no shop with this code'); return; }
      if (st.active === false || String(st.active) === 'false') return;
      activeStaff[c] = (activeStaff[c] || 0) + 1;
      if (st.role === 'owner') ownerCount[c] = (ownerCount[c] || 0) + 1;
    });
    var subsByShop = {}, paysByShop = {}, txnOwners = {};
    subRows.forEach(function (sub) {
      if (!sub) return; var c = normalizeShopCode(sub.shopCode);
      (subsByShop[c] = subsByShop[c] || []).push(sub);
      if (!shops[c]) add('high', 'orphan-subscription', c,
        'সাবস্ক্রিপশন আছে কিন্তু এই code-এর দোকান নেই (code-এ ভুল?)',
        'Subscription exists but no shop with this code (typo?)');
      if (PLAN_MONTHS.indexOf(Number(sub.planMonths)) < 0)
        add('high', 'bad-plan', c, 'প্ল্যান 1/3/6/12/24 মাসের মধ্যে নয়: ' + sub.planMonths,
          'Plan is not 1/3/6/12/24 months: ' + sub.planMonths);
      var s = isoDate(sub.startsAt), e = isoDate(sub.expiresAt);
      if (!s || !e || e < s) add('high', 'bad-dates', c,
        'সাবস্ক্রিপশনের তারিখ ভুল: ' + (sub.startsAt || '?') + ' → ' + (sub.expiresAt || '?'),
        'Subscription dates look wrong: ' + (sub.startsAt || '?') + ' → ' + (sub.expiresAt || '?'));
      if (Number(sub.amount) < 0) add('high', 'negative-amount', c,
        'সাবস্ক্রিপশনের টাকা ঋণাত্মক', 'Subscription amount is negative');
    });
    payRows.forEach(function (pay) {
      if (!pay) return; var c = normalizeShopCode(pay.shopCode);
      (paysByShop[c] = paysByShop[c] || []).push(pay);
      if (!shops[c]) add('high', 'orphan-payment', c,
        'পেমেন্ট আছে কিন্তু এই code-এর দোকান নেই (code-এ ভুল?)',
        'Payment exists but no shop with this code (typo?)');
      if (!(Number(pay.amount) > 0)) add('high', 'bad-payment-amount', c,
        'পেমেন্টের টাকা ০ বা ভুল: ৳' + pay.amount, 'Payment amount is 0 or wrong: BDT ' + pay.amount);
      if (['bKash', 'Nagad', 'Bank'].indexOf(String(pay.method || '')) >= 0 && !normTxn(pay.txnId))
        add('med', 'missing-txn', c,
          pay.method + ' পেমেন্টে Txn ID নেই (৳' + pay.amount + ') — যাচাই কঠিন',
          pay.method + ' payment has no Txn ID (BDT ' + pay.amount + ') — hard to verify');
      var txn = normTxn(pay.txnId);
      if (txn) (txnOwners[txn] = txnOwners[txn] || []).push(c);
    });
    Object.keys(txnOwners).forEach(function (txn) {
      if (txnOwners[txn].length > 1) add('high', 'duplicate-txn', txnOwners[txn][0],
        'একই Txn ID ' + txnOwners[txn].length + 'বার রেকর্ড: ' + txn + ' (' + txnOwners[txn].join(', ') + ')',
        'Txn ID recorded ' + txnOwners[txn].length + ' times: ' + txn + ' (' + txnOwners[txn].join(', ') + ')');
    });
    shopRows.forEach(function (sh) {
      if (!sh) return; var c = normalizeShopCode(sh.shopCode);
      if (!String(sh.shopName || '').trim()) add('high', 'no-shop-name', c,
        'দোকানের নাম নেই', 'Shop name is missing');
      if (!normalizeBdPhone(sh.phone)) add('med', 'no-whatsapp', c,
        sh.phone ? 'মোবাইল নম্বর ঠিক নয় — WhatsApp যাবে না: ' + sh.phone
          : 'মোবাইল নম্বর নেই — WhatsApp রিনিউ বার্তা যাবে না',
        sh.phone ? 'Mobile number looks wrong — WhatsApp will not work: ' + sh.phone
          : 'No mobile number — no WhatsApp renewal message');
      if (!String(sh.ownerName || '').trim()) add('med', 'no-owner-name', c,
        'মালিকের নাম নেই', 'Owner name is missing');
      if (!ownerCount[c]) add('high', 'no-owner', c,
        activeStaff[c] ? 'Owner অ্যাকাউন্ট নেই — মালিক ঢুকতে পারবেন না'
          : 'কোনো স্টাফ/Owner নেই — এই দোকান POS-এ ঢুকতে পারবে না',
        activeStaff[c] ? 'No Owner account — the owner cannot sign in'
          : 'No staff/Owner — this shop cannot sign in to the POS');
      var subs = (subsByShop[c] || []).slice().sort(function (a, b) {
        return String(b.expiresAt || '').localeCompare(String(a.expiresAt || '')); });
      var latest = subs[0] || null;
      if (latest && latest.status === 'suspended' &&
          subs.some(function (x) { return x.status !== 'suspended'; }))
        add('med', 'suspended-latest', c,
          'সর্বশেষ সাবস্ক্রিপশন স্থগিত — চালু সাবস্ক্রিপশন থাকলেও দোকান বন্ধ দেখাবে, আগে Activate করুন',
          'Latest subscription is suspended — shop stays blocked despite an active one; Activate first');
      var paid = (paysByShop[c] || []).reduce(function (t, x) {
        return t + (Number(x.amount) || 0); }, 0);
      if (latest && latest.status !== 'suspended' && today &&
          isoDate(latest.expiresAt) >= today && paid <= 0)
        add('med', 'unpaid-active', c,
          'মেয়াদ চালু কিন্তু কোনো পেমেন্ট রেকর্ড নেই (ফ্রি পাইলট হলে ঠিক আছে)',
          'Subscription is running but no payment recorded (fine if a free pilot)');
      if ((paysByShop[c] || []).length && !subs.length)
        add('med', 'payment-no-subscription', c,
          'পেমেন্ট আছে কিন্তু সাবস্ক্রিপশন নেই', 'Payment recorded but no subscription');
    });
    var rank = { high: 0, med: 1 };
    issues.sort(function (a, b) {
      return (rank[a.severity] - rank[b.severity]) ||
        a.code.localeCompare(b.code) || a.shopCode.localeCompare(b.shopCode);
    });
    var counts = { total: issues.length, high: 0, med: 0, shopsAffected: 0 };
    var affected = {};
    issues.forEach(function (i) { counts[i.severity]++; affected[i.shopCode] = 1; });
    counts.shopsAffected = Object.keys(affected).length;
    return { issues: issues, counts: counts };
  }

  /* Pre-save guard for the admin forms: errors block the save,
     warnings ask Omi to confirm. Stops the silent failures: a typo'd
     shop code creating an orphan subscription/payment, and an invalid
     Owner PIN being quietly ignored so no Owner account is created. */
  function adminEntryCheck(kind, payload, input, today) {
    payload = payload || {}; input = input || {}; today = isoDate(today);
    var errors = [], warnings = [];
    function err(code, bn, en) { errors.push({ code: code, bn: bn, en: en }); }
    function warn(code, bn, en) { warnings.push({ code: code, bn: bn, en: en }); }
    var code = normalizeShopCode(payload.shopCode);
    if (!validShopCode(code)) err('shop-code',
      'Shop code ঠিক নয় (3–24 অক্ষর, A-Z 0-9 -)', 'Shop code is not valid (3–24 chars, A-Z 0-9 -)');
    var shop = null, staffHere = 0, subsHere = [];
    rows(input.shops).forEach(function (sh) {
      if (sh && normalizeShopCode(sh.shopCode) === code) shop = sh; });
    rows(input.staff).forEach(function (st) {
      if (st && normalizeShopCode(st.shopCode) === code) staffHere++; });
    rows(input.subscriptions).forEach(function (sub) {
      if (sub && normalizeShopCode(sub.shopCode) === code) subsHere.push(sub); });
    if (kind === 'shop') {
      if (!String(payload.shopName || '').trim()) err('shop-name',
        'দোকানের নাম দিন', 'Enter the shop name');
      if (String(payload.phone || '').trim() && !normalizeBdPhone(payload.phone))
        err('phone', 'মোবাইল নম্বর ঠিক নয় (01XXXXXXXXX) — WhatsApp-এর জন্য ঠিক নম্বর দিন',
          'Mobile number looks wrong (01XXXXXXXXX) — needed for WhatsApp');
      var pin = String(payload.ownerPin || '');
      if (pin && !/^\d{4,6}$/.test(pin)) err('owner-pin',
        'Owner PIN 4–6 সংখ্যার হতে হবে — ভুল PIN দিলে Owner অ্যাকাউন্ট তৈরি হবে না',
        'Owner PIN must be 4–6 digits — a wrong PIN creates no Owner account');
      if (!shop && !pin) warn('no-owner-pin',
        'নতুন দোকান কিন্তু Owner PIN দেননি — মালিক POS-এ ঢুকতে পারবেন না। তবুও সেভ করবেন?',
        'New shop with no Owner PIN — the owner cannot sign in. Save anyway?');
      if (shop && staffHere && pin) warn('pin-ignored',
        'এই দোকানের স্টাফ আগেই আছে — এখন PIN দিলে তা কাজ করবে না (PIN বদল Owner করবেন)। তবুও সেভ করবেন?',
        'This shop already has staff — this PIN will be ignored (Owner changes PINs). Save anyway?');
    } else {
      if (rows(input.shops).length && !shop) err('unknown-shop',
        'এই code-এর দোকান নেই: ' + code + ' — আগে দোকান যোগ করুন বা code ঠিক করুন (নাহলে রেকর্ড হারিয়ে যাবে)',
        'No shop with code ' + code + ' — add the shop first or fix the code (else the record is orphaned)');
      var amount = Number(payload.amount);
      if (isNaN(amount) || amount < 0) err('amount',
        'টাকার পরিমাণ ঠিক নয়', 'Amount is not valid');
      if (kind === 'payment' && !(amount > 0)) err('amount',
        'পেমেন্টের টাকা ০-এর বেশি হতে হবে', 'Payment amount must be above 0');
      if (kind !== 'payment') {
        if (PLAN_MONTHS.indexOf(Number(payload.planMonths)) < 0) err('plan',
          'প্ল্যান 1/3/6/12/24 মাসের একটি হতে হবে', 'Plan must be 1/3/6/12/24 months');
        var start = isoDate(payload.startsAt);
        if (!start) err('start-date', 'শুরুর তারিখ দিন', 'Enter the start date');
        else if (today && start > today) warn('future-start',
          'শুরুর তারিখ ভবিষ্যতে (' + start + ') — তবুও সেভ করবেন?',
          'Start date is in the future (' + start + ') — save anyway?');
        if (amount === 0) warn('free-subscription',
          'টাকা ৳০ — ফ্রি/পাইলট সাবস্ক্রিপশন হিসেবে সেভ হবে। তবুও সেভ করবেন?',
          'Amount is BDT 0 — this saves as a free/pilot subscription. Save anyway?');
      }
      if (kind === 'extend' && !subsHere.length) warn('extend-no-sub',
        'এই দোকানের আগের সাবস্ক্রিপশন নেই — Extend নতুন সাবস্ক্রিপশন তৈরি করবে। তবুও সেভ করবেন?',
        'This shop has no previous subscription — Extend will create a new one. Save anyway?');
      if (kind === 'extend' && subsHere.length) {
        var latest = subsHere.slice().sort(function (a, b) {
          return String(b.expiresAt || '').localeCompare(String(a.expiresAt || '')); })[0];
        if (latest && latest.status === 'suspended') warn('extend-suspended',
          'সর্বশেষ সাবস্ক্রিপশন স্থগিত — আগে তালিকা থেকে Activate করুন, নাহলে দোকান বন্ধই দেখাতে পারে। তবুও Extend করবেন?',
          'Latest subscription is suspended — Activate it in the list first, else the shop may stay blocked. Extend anyway?');
      }
      if (amount > 0 && ['bKash', 'Nagad', 'Bank'].indexOf(String(payload.method || '')) >= 0 &&
          !normTxn(payload.txnId)) warn('missing-txn',
        payload.method + ' পেমেন্টে Txn ID দেননি — পরে যাচাই কঠিন হবে। তবুও সেভ করবেন?',
        'No Txn ID for this ' + payload.method + ' payment — hard to verify later. Save anyway?');
    }
    return { ok: !errors.length, errors: errors, warnings: warnings };
  }

  /* One-shop detail (admin): everything about ONE shop in one place —
     shop, current status, full subscription history, payments, staff
     (name/role only, never PIN), audit for this shop, money totals.
     Pure/read-only; secrets stripped by construction. */
  function adminShopDetail(input, shopCode, today) {
    input = input || {}; today = isoDate(today);
    var code = normalizeShopCode(shopCode);
    var shop = null;
    rows(input.shops).forEach(function (sh) {
      if (sh && normalizeShopCode(sh.shopCode) === code) shop = sh; });
    if (!shop) return null;
    var subs = rows(input.subscriptions).filter(function (x) {
      return x && normalizeShopCode(x.shopCode) === code; })
      .map(function (x) {
        var st = (x.statusNow && x.statusNow.code) ? x.statusNow
          : subscriptionStatus(x, today);
        return { id: String(x.id || ''), planMonths: Number(x.planMonths) || 0,
          startsAt: isoDate(x.startsAt), expiresAt: isoDate(x.expiresAt),
          amount: Number(x.amount) || 0, method: String(x.method || ''),
          txnId: String(x.txnId || ''), subStatus: String(x.status || 'active'),
          status: st.code, daysLeft: typeof st.daysLeft === 'number' ? st.daysLeft
            : dayDiff(today, x.expiresAt) };
      }).sort(function (a, b) {
        return String(b.expiresAt || '').localeCompare(String(a.expiresAt || '')); });
    var pays = rows(input.payments).filter(function (x) {
      return x && normalizeShopCode(x.shopCode) === code; })
      .map(function (x) {
        return { amount: Number(x.amount) || 0, method: String(x.method || ''),
          txnId: String(x.txnId || ''),
          paidAt: String(x.paidAt || x.createdAt || '').slice(0, 10) };
      }).sort(function (a, b) { return b.paidAt.localeCompare(a.paidAt); });
    var staff = rows(input.staff).filter(function (x) {
      return x && normalizeShopCode(x.shopCode) === code; })
      .map(function (x) {
        return { name: String(x.name || ''), role: String(x.role || ''),
          active: x.active !== false && String(x.active) !== 'false' };
      }).sort(function (a, b) {
        var rank = { owner: 0, manager: 1, salesman: 2 };
        return ((rank[a.role] == null ? 9 : rank[a.role]) -
                (rank[b.role] == null ? 9 : rank[b.role])) ||
               a.name.localeCompare(b.name); });
    var audit = adminAuditView(rows(input.audit).filter(function (x) {
      return x && normalizeShopCode(x.shopCode) === code; }), { limit: 20 }).rows;
    var latest = subs[0] || null;
    return { shopCode: code, shopName: String(shop.shopName || ''),
      ownerName: String(shop.ownerName || ''), phone: String(shop.phone || ''),
      address: String(shop.address || ''), waPhone: normalizeBdPhone(shop.phone),
      status: latest ? latest.status : 'none',
      planMonths: latest ? latest.planMonths : 0,
      expiresAt: latest ? latest.expiresAt : '',
      daysLeft: latest ? latest.daysLeft : null,
      subscriptions: subs, payments: pays, staff: staff, audit: audit,
      totalPaid: pays.reduce(function (t, x) { return t + x.amount; }, 0),
      paymentCount: pays.length,
      firstPayment: pays.length ? pays[pays.length - 1].paidAt : '',
      lastPayment: pays.length ? pays[0] : null,
      hasOwner: staff.some(function (x) { return x.role === 'owner' && x.active; }) };
  }

  /* Expiry calendar (admin): latest subscription per shop bucketed by
     when it ends — already ended / next 7 / 8-30 / 31-60 days — so Omi
     can plan renewals ahead, not only react. Pure/read-only. */
  function adminExpiryCalendar(input, today) {
    var view = adminShopView(input, today, {});
    var buckets = [
      { key: 'ended', bn: 'মেয়াদ শেষ / নেই', en: 'Ended / none', rows: [] },
      { key: 'd7', bn: 'আগামী ৭ দিনে', en: 'Next 7 days', rows: [] },
      { key: 'd30', bn: '৮–৩০ দিনে', en: 'In 8-30 days', rows: [] },
      { key: 'd60', bn: '৩১–৬০ দিনে', en: 'In 31-60 days', rows: [] }];
    var later = 0;
    view.allRows.forEach(function (r) {
      var row = { shopCode: r.shopCode, shopName: r.shopName,
        ownerName: r.ownerName, phone: r.phone, waPhone: r.waPhone,
        status: r.status, planMonths: r.planMonths,
        expiresAt: r.expiresAt, daysLeft: r.daysLeft };
      if (r.daysLeft == null || r.daysLeft < 0) buckets[0].rows.push(row);
      else if (r.daysLeft <= 7) buckets[1].rows.push(row);
      else if (r.daysLeft <= 30) buckets[2].rows.push(row);
      else if (r.daysLeft <= 60) buckets[3].rows.push(row);
      else later++;
    });
    buckets.forEach(function (b) {
      b.rows.sort(function (a, c) {
        return String(a.expiresAt || '9999').localeCompare(String(c.expiresAt || '9999')) ||
          a.shopCode.localeCompare(c.shopCode); });
      b.count = b.rows.length;
    });
    return { buckets: buckets, later: later,
      total: view.counts.total,
      due60: buckets[1].count + buckets[2].count + buckets[3].count };
  }

  /* Saved-shop dropdown options (admin renew/add/payment + shop form):
     one option per saved shop, urgent first (same order as the shop
     list), label carries code + shop + owner so Omi never has to type
     or remember a code on the phone. Typing a new code stays allowed
     in the page; this only lists what is already saved. Pure. */
  function adminShopOptions(input, today) {
    var view = adminShopView(input, today, {});
    return view.allRows.map(function (r) {
      var label = r.shopCode + (r.shopName ? ' \u2014 ' + r.shopName : '') +
        (r.ownerName ? ' (' + r.ownerName + ')' : '');
      return { shopCode: r.shopCode, shopName: r.shopName,
        ownerName: r.ownerName, phone: r.phone, address: r.address,
        status: r.status, planMonths: r.planMonths, amount: r.amount, method: r.method,
        lastPayment: r.lastPayment,
        expiresAt: r.expiresAt, daysLeft: r.daysLeft,
        urgent: r.urgent, label: label };
    });
  }


  /* Automate bridges (admin): one selected shop fills every related form.
     Amount is only a suggestion scaled from that shop's last plan
     (9999 for 12mo -> 2499.75 rounds to 2500 for 3mo); the page keeps a
     manually typed amount/method/start untouched. Pure/read-only. */
  function adminBridgeDefaults(input, code, today, planMonths) {
    var c = normalizeShopCode(code); today = isoDate(today);
    var row = adminShopView(input || {}, today, {}).allRows.filter(function (r) {
      return r.shopCode === c; })[0] || null;
    if (!row) return null;
    var plan = PLAN_MONTHS.indexOf(Number(planMonths)) >= 0 ? Number(planMonths)
      : (PLAN_MONTHS.indexOf(row.planMonths) >= 0 ? row.planMonths : 12);
    var amount = (row.amount > 0 && row.planMonths > 0)
      ? Math.round(row.amount * plan / row.planMonths) : 0;
    var method = String((row.lastPayment && row.lastPayment.method) || row.method || '');
    if (['bKash', 'Nagad', 'Bank', 'Cash'].indexOf(method) < 0) method = 'bKash';
    return { shopCode: c, shopName: row.shopName, ownerName: row.ownerName,
      phone: row.phone, address: row.address, status: row.status,
      planMonths: plan, lastPlanMonths: row.planMonths, lastAmount: row.amount,
      amount: amount, method: method, startDate: today,
      extendStart: (row.expiresAt && today && dayDiff(today, row.expiresAt) >= 0)
        ? row.expiresAt : today,
      expiresAt: row.expiresAt, reduceDate: row.expiresAt,
      reportMonth: today ? today.slice(0, 7) : '' };
  }
  function addDays(dateStr, days) {
    var d = isoDate(dateStr); if (!d) return '';
    var t = new Date(Date.parse(d + 'T00:00:00Z') + Number(days || 0) * 86400000);
    return t.toISOString().slice(0, 10);
  }
  /* Reduce amount/unit <-> exact expiry date, both directions. */
  function adminReduceBridge(expiresAt, amount, unit, date) {
    var expiry = isoDate(expiresAt), target = isoDate(date), n = Number(amount);
    if (!expiry) return { expiresAt: '', date: target, amount: n > 0 ? n : '', unit: unit || 'days', days: null };
    if (target) { var diff = dayDiff(target, expiry);
      return { expiresAt: expiry, date: target, amount: diff > 0 ? diff : '',
        unit: 'days', days: diff }; }
    if (!(n > 0)) return { expiresAt: expiry, date: '', amount: '', unit: unit || 'days', days: null };
    var next = unit === 'months' ? addMonths(expiry, -n) : addDays(expiry, -n);
    return { expiresAt: expiry, date: next, amount: n, unit: unit || 'days',
      days: dayDiff(next, expiry) };
  }

  /* Monthly/yearly backend report: collection, new/renewed/expired
     shops, plan + method breakdown. Period 'yyyy-mm' or 'yyyy'. Pure. */
  function adminPeriodReport(input, period) {
    input = input || {}; period = String(period || '');
    var yearly = /^\d{4}$/.test(period);
    if (!yearly && !/^\d{4}-\d{2}$/.test(period)) return null;
    function inP(d) { d = isoDate(d || ''); return yearly ? d.slice(0,4)===period : d.slice(0,7)===period; }
    var shops = rows(input.shops), subs = rows(input.subscriptions), pays = rows(input.payments);
    var shopMap = {}; shops.forEach(function(sh){ if(sh) shopMap[normalizeShopCode(sh.shopCode)]=sh; });
    var periodPays = pays.filter(function(p){ return p && inP(p.paidAt||p.createdAt); });
    var periodSubs = subs.filter(function(x){ return x && inP(x.createdAt||x.startsAt); });
    var firstSub = {};
    subs.slice().sort(function(a,b){return String(a.createdAt||a.startsAt).localeCompare(String(b.createdAt||b.startsAt));})
      .forEach(function(x){ var c=normalizeShopCode(x.shopCode); if(c&&!firstSub[c]) firstSub[c]=x; });
    var newShops = shops.filter(function(sh){ return sh && inP(sh.createdAt); });
    var renewed = {}, expired = {};
    periodSubs.forEach(function(x){ var c=normalizeShopCode(x.shopCode);
      if (firstSub[c] && firstSub[c]!==x) renewed[c]=1; });
    subs.forEach(function(x){ if(x && inP(x.expiresAt)) expired[normalizeShopCode(x.shopCode)]=1; });
    var plans = {}, methods = {};
    periodSubs.forEach(function(x){ var k=String(Number(x.planMonths)||0);
      plans[k]=plans[k]||{planMonths:Number(k),count:0,amount:0}; plans[k].count++; plans[k].amount+=Number(x.amount)||0; });
    periodPays.forEach(function(p){ var k=String(p.method||'-');
      methods[k]=methods[k]||{method:k,count:0,amount:0}; methods[k].count++; methods[k].amount+=Number(p.amount)||0; });
    return { period: period, yearly: yearly,
      collection: periodPays.reduce(function(t,p){return t+(Number(p.amount)||0);},0),
      paymentCount: periodPays.length,
      newShops: newShops.map(function(sh){return normalizeShopCode(sh.shopCode);}),
      renewedShops: Object.keys(renewed), expiredShops: Object.keys(expired),
      subscriptionCount: periodSubs.length,
      plans: Object.keys(plans).sort(function(a,b){return a-b;}).map(function(k){return plans[k];}),
      methods: Object.keys(methods).sort().map(function(k){return methods[k];}),
      payments: periodPays.map(function(p){ return { date: isoDate(p.paidAt||p.createdAt||''),
        shopCode: normalizeShopCode(p.shopCode),
        shopName: String((shopMap[normalizeShopCode(p.shopCode)]||{}).shopName||''),
        amount: Number(p.amount)||0, method: String(p.method||''), txnId: String(p.txnId||'') }; }) };
  }
  function renewalWhatsAppText(row, lang) {
    row = row || {}; var name = row.shopName || row.shopCode || '';
    if (lang === 'en') return 'Hello' + (row.ownerName ? ' ' + row.ownerName : '') +
      ', your POS subscription for ' + name + ' (' + row.shopCode + ') ' +
      (row.daysLeft < 0 ? 'expired on ' + row.expiresAt : 'expires on ' + row.expiresAt +
      (row.daysLeft != null ? ' (' + row.daysLeft + ' day(s) left)' : '')) +
      '. Please renew to keep billing without interruption. Thank you.';
    return 'আসসালামু আলাইকুম' + (row.ownerName ? ' ' + row.ownerName : '') +
      ', আপনার ' + name + ' (' + row.shopCode + ') দোকানের POS সাবস্ক্রিপশনের মেয়াদ ' +
      (row.daysLeft < 0 ? row.expiresAt + ' তারিখে শেষ হয়েছে' : row.expiresAt + ' পর্যন্ত আছে' +
      (row.daysLeft != null ? ' (আর ' + row.daysLeft + ' দিন)' : '')) +
      '। বিলিং যাতে বন্ধ না হয়, অনুগ্রহ করে রিনিউ করুন। ধন্যবাদ।';
  }
  function paymentReceiptText(pay, shop, lang) {
    pay = pay || {}; shop = shop || {};
    var lines = lang === 'en'
      ? ['POS subscription payment receipt', 'Shop: ' + (shop.shopName || pay.shopCode || ''),
         'Shop code: ' + (pay.shopCode || ''), 'Amount: BDT ' + (Number(pay.amount) || 0),
         'Method: ' + (pay.method || '-'), 'Txn ID: ' + (pay.txnId || '-'),
         'Date: ' + String(pay.paidAt || pay.createdAt || '').slice(0, 10), 'Thank you.']
      : ['POS সাবস্ক্রিপশন পেমেন্ট রসিদ', 'দোকান: ' + (shop.shopName || pay.shopCode || ''),
         'Shop code: ' + (pay.shopCode || ''), 'টাকা: ৳' + (Number(pay.amount) || 0),
         'মাধ্যম: ' + (pay.method || '-'), 'Txn ID: ' + (pay.txnId || '-'),
         'তারিখ: ' + String(pay.paidAt || pay.createdAt || '').slice(0, 10), 'ধন্যবাদ।'];
    return lines.join('\n');
  }
  /* Backend shape normaliser: repo Membership.gs returns nested
     {shop,subscription,staff}; the deployed v3 build returns flat
     {shopName,status,expiresAt,ownerName} with no staff list, and
     verifyPin flat {staffId,name,role,shop:{...}}. Accept BOTH so
     frontend works whichever backend is deployed. Pure. */
  function normalizeVerifyShop(j, code) {
    j = j || {};
    var sub = j.subscription || null;
    if (!sub && (j.status || j.expiresAt)) {
      var st = String(j.status || 'active');
      sub = { code: st === 'active' && Number(j.daysLeft) <= 7 && j.daysLeft != null
          ? 'expiring' : st,
        expiresAt: String(j.expiresAt || '').slice(0, 10),
        daysLeft: j.daysLeft == null ? null : Number(j.daysLeft),
        canRead: st !== 'suspended' && st !== 'expired',
        canWrite: st === 'active' || st === 'expiring',
        readOnly: st === 'grace' };
    }
    var staff = Array.isArray(j.staff) ? j.staff : [];
    if (!staff.length)
      staff = [{ id: '', name: String(j.ownerName || 'Owner'), role: 'owner' }];
    return { shopCode: normalizeShopCode(j.shopCode || code),
      shopName: String((j.shop && j.shop.shopName) || j.shopName || ''),
      subscription: sub, firstLogin: !!j.firstLogin, staff: staff };
  }
  function normalizeVerifyPin(j) {
    j = j || {};
    var staff = j.staff || { id: String(j.staffId || ''),
      name: String(j.name || 'Owner'), role: String(j.role || 'owner') };
    var sub = j.subscription || null;
    if (!sub && j.shop) sub = normalizeVerifyShop(j.shop, j.shop.shopCode).subscription;
    return { staff: staff, subscription: sub };
  }
  return { PLAN_MONTHS: PLAN_MONTHS, ROLES: ROLES, GRACE_DAYS: GRACE_DAYS,
    EXPORT_SCHEMA_VERSION: EXPORT_SCHEMA_VERSION,
    normalizeShopCode: normalizeShopCode, validShopCode: validShopCode,
    addMonths: addMonths, dayDiff: dayDiff,
    subscriptionStatus: subscriptionStatus, makeSubscription: makeSubscription,
    extendSubscription: extendSubscription, loginOptions: loginOptions,
    ownerCanAddStaff: ownerCanAddStaff, syncPolicy: syncPolicy,
    stripSecrets: stripSecrets, exportAll: exportAll,
    tableCsv: tableCsv, exportCsvBundle: exportCsvBundle, backupDue: backupDue,
    normalizeBdPhone: normalizeBdPhone, renewalCentre: renewalCentre, adminShopView: adminShopView,
    duplicatePaymentCheck: duplicatePaymentCheck, adminPaymentsView: adminPaymentsView,
    adminShopsCsvRows: adminShopsCsvRows, adminPaymentsCsvRows: adminPaymentsCsvRows,
    adminAuditView: adminAuditView, adminFollowUpQueue: adminFollowUpQueue,
    adminMonthlyPayments: adminMonthlyPayments,
    adminDataHealth: adminDataHealth, adminEntryCheck: adminEntryCheck,
    adminShopDetail: adminShopDetail, adminExpiryCalendar: adminExpiryCalendar,
    adminShopOptions: adminShopOptions, adminPeriodReport: adminPeriodReport,
    adminBridgeDefaults: adminBridgeDefaults, adminReduceBridge: adminReduceBridge,
    normalizeVerifyShop: normalizeVerifyShop, normalizeVerifyPin: normalizeVerifyPin,
    renewalWhatsAppText: renewalWhatsAppText, paymentReceiptText: paymentReceiptText };
});
