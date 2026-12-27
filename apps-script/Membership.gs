/**
 * Super Shop POS — MEMBERSHIP backend (separate Apps Script + Sheet).
 * Keep this OUT of the client POS deployment: the client app only calls
 * verifyShop / verifyPin / addStaff. Admin actions require a short-lived
 * signed token obtained with the admin key.
 *
 * SECRETS (never in GitHub, never in this file): set Script Properties
 *   ADMIN_KEY_HASH       = SHA-256 hex of Omi's long admin key
 *   ADMIN_SIGNING_SECRET = long random string (token HMAC)
 *   BACKUP_FOLDER_ID     = Drive folder id for daily backups (optional)
 * Deploy: Web app, execute as owner, access "Anyone" (auth is in code).
 * Run setupMembership() once, then installDailyBackup() once.
 */
var M_SHEETS = {
  Shops: ['shopCode','shopName','ownerName','phone','address','createdAt','updatedAt'],
  Subscriptions: ['id','shopCode','planMonths','startsAt','expiresAt','amount','method','txnId','status','createdAt','updatedAt'],
  Payments: ['id','shopCode','subscriptionId','amount','method','txnId','paidAt','note'],
  Staff: ['id','shopCode','name','role','pinSalt','pinHash','active','createdAt'],
  AdminAudit: ['at','action','shopCode','detail']
};
var PLAN_MONTHS_ = [1,3,6,12,24];
var ROLES_ = ['owner','manager','salesman'];
var GRACE_DAYS_ = 7;

function setupMembership() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(M_SHEETS).forEach(function (name) { mSheet_(ss, name); });
  return 'Membership sheets ready: ' + Object.keys(M_SHEETS).join(', ');
}
function mSheet_(ss, name) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) { sh.appendRow(M_SHEETS[name]); sh.setFrozenRows(1); }
  return sh;
}
function mCell_(ss, v) {
  /* Sheets coerces 'yyyy-MM-dd' strings into Date cells; normalise back
     to text or expiry math reads 'Tue Jan 26' and breaks (found live). */
  if (Object.prototype.toString.call(v) === '[object Date]') {
    var tz = (ss.getSpreadsheetTimeZone && ss.getSpreadsheetTimeZone()) || 'Asia/Dhaka';
    return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  }
  return v;
}
function mRows_(ss, name) {
  var sh = mSheet_(ss, name), head = M_SHEETS[name];
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues().map(function (r, i) {
    var o = { _row: i + 2 };
    head.forEach(function (h, j) { o[h] = mCell_(ss, r[j]); });
    return o;
  });
}
function mWrite_(ss, name, obj, row) {
  var sh = mSheet_(ss, name), head = M_SHEETS[name];
  var values = head.map(function (h) { return obj[h] == null ? '' : obj[h]; });
  var r = row || (sh.getLastRow() + 1);
  /* shopCode / phone / txnId stay text (leading zeros survive). */
  head.forEach(function (h, j) {
    if (['shopCode','phone','txnId','id','startsAt','expiresAt','paidAt'].indexOf(h) >= 0) sh.getRange(r, j + 1).setNumberFormat('@');
  });
  sh.getRange(r, 1, 1, head.length).setValues([values]);
  return r;
}
function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
function hmacHex_(msg, secret) {
  return Utilities.computeHmacSha256Signature(String(msg), String(secret))
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
function slowEq_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function normCode_(v) {
  return String(v || '').toUpperCase().replace(/[^A-Z0-9-]/g, '')
    .replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
}
function todayDhaka_() {
  return Utilities.formatDate(new Date(), 'Asia/Dhaka', 'yyyy-MM-dd');
}
function addMonths_(dateStr, months) {
  var p = String(dateStr).slice(0, 10).split('-').map(Number);
  var total = p[0] * 12 + (p[1] - 1) + Number(months);
  var y = Math.floor(total / 12), m = total % 12;
  var last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  return y + '-' + pad(m + 1) + '-' + pad(Math.min(p[2], last));
}
function subStatus_(sub, today) {
  if (!sub) return { code: 'none', canRead: false, canWrite: false, readOnly: false };
  if (sub.status === 'suspended') return { code: 'suspended', canRead: false, canWrite: false, readOnly: false, expiresAt: String(sub.expiresAt).slice(0, 10) };
  var expiry = String(sub.expiresAt).slice(0, 10);
  var left = Math.round((Date.parse(expiry + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
  if (left >= 0) return { code: left <= 7 ? 'expiring' : 'active', daysLeft: left, canRead: true, canWrite: true, readOnly: false, expiresAt: expiry };
  if (-left <= GRACE_DAYS_) return { code: 'grace', daysLeft: left, graceDaysLeft: GRACE_DAYS_ + left, canRead: true, canWrite: false, readOnly: true, expiresAt: expiry };
  return { code: 'expired', daysLeft: left, canRead: false, canWrite: false, readOnly: false, expiresAt: expiry };
}
function latestSub_(ss, shopCode) {
  var subs = mRows_(ss, 'Subscriptions').filter(function (s) { return normCode_(s.shopCode) === shopCode; });
  subs.sort(function (a, b) { return String(b.expiresAt).localeCompare(String(a.expiresAt)); });
  return subs[0] || null;
}
function normTxn_(v) { return String(v || '').trim().toUpperCase().replace(/\s+/g, ''); }
/* Duplicate payment guard (server side): a non-blank Txn ID already in
   Payments blocks the write unless admin confirmed (allowDuplicate).
   Checked BEFORE any subscription/payment row is written. */
function duplicateTxn_(ss, txnId) {
  var txn = normTxn_(txnId); if (!txn) return null;
  return mRows_(ss, 'Payments').filter(function (pay) {
    return normTxn_(pay.txnId) === txn; })[0] || null;
}
function audit_(ss, action, shopCode, detail) {
  mWrite_(ss, 'AdminAudit', { at: new Date().toISOString(), action: action,
    shopCode: shopCode || '', detail: String(detail || '').slice(0, 300) });
}
/* ---- Admin auth: key -> 30-min signed token; 5 bad tries lock 15 min ---- */
function adminLogin_(body) {
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('adminFails') || 0);
  if (fails >= 5) return { ok: false, error: 'Too many wrong attempts — wait 15 minutes' };
  var expected = prop_('ADMIN_KEY_HASH'), secret = prop_('ADMIN_SIGNING_SECRET');
  if (!expected || !secret) return { ok: false, error: 'Admin auth not configured (Script Properties)' };
  if (!slowEq_(sha256Hex_(body.adminKey || ''), expected)) {
    cache.put('adminFails', String(fails + 1), 900);
    return { ok: false, error: 'Wrong admin key' };
  }
  cache.remove('adminFails');
  var exp = Date.now() + 30 * 60000;
  var payload = 'admin.' + exp;
  var signed = payload + '.' + hmacHex_(payload, secret);
  return { ok: true, token: signed, adminToken: signed, expiresAt: exp };
}
function adminOk_(body) {
  var secret = prop_('ADMIN_SIGNING_SECRET'); if (!secret) return false;
  /* Accept both field names (token / adminToken) so UI and backend
     versions can be deployed in any order. */
  var parts = String((body && (body.token || body.adminToken)) || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'admin') return false;
  if (Number(parts[1]) < Date.now()) return false;
  return slowEq_(hmacHex_('admin.' + parts[1], secret), parts[2]);
}
function pinHash_(pin, salt) {
  var h = String(salt) + '|' + String(pin);
  for (var i = 0; i < 1000; i++) h = sha256Hex_(h);
  return h;
}
function publicStaff_(s) { return { id: String(s.id), name: String(s.name), role: String(s.role) }; }

function doPost(e) {
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var ss = SpreadsheetApp.getActiveSpreadsheet(); setupMembership();
    var action = String(body.action || '');
    var shopCode = normCode_(body.shopCode);
    var today = todayDhaka_();

    /* ---- Client: shop code -> Verify ---- */
    if (action === 'verifyShop') {
      var shop = mRows_(ss, 'Shops').filter(function (s) { return normCode_(s.shopCode) === shopCode; })[0];
      if (!shop) return jsonOut_({ ok: false, error: 'Shop code not found / দোকানের কোড পাওয়া যায়নি' });
      var staff = mRows_(ss, 'Staff').filter(function (s) {
        return normCode_(s.shopCode) === shopCode && String(s.active) !== 'false' && s.active !== false;
      });
      var sub = latestSub_(ss, shopCode);
      return jsonOut_({ ok: true, shop: { shopCode: shopCode, shopName: String(shop.shopName) },
        subscription: subStatus_(sub, today), firstLogin: staff.length === 0,
        /* First login: ONLY Owner. Later: active staff for the dropdown. */
        staff: staff.length ? staff.map(publicStaff_) : [{ id: '', name: 'Owner', role: 'owner' }] });
    }
    /* ---- Client: PIN check (server-side; hash never leaves the Sheet) ---- */
    if (action === 'verifyPin') {
      var cache = CacheService.getScriptCache();
      var failKey = 'pinFails:' + shopCode + ':' + String(body.staffId || '');
      if (Number(cache.get(failKey) || 0) >= 5)
        return jsonOut_({ ok: false, error: 'Locked after too many wrong PINs — try again in 15 minutes' });
      var person = mRows_(ss, 'Staff').filter(function (s) {
        return normCode_(s.shopCode) === shopCode && String(s.id) === String(body.staffId) &&
          String(s.active) !== 'false' && s.active !== false;
      })[0];
      if (!person || !slowEq_(pinHash_(body.pin || '', person.pinSalt), String(person.pinHash))) {
        cache.put(failKey, String(Number(cache.get(failKey) || 0) + 1), 900);
        return jsonOut_({ ok: false, error: 'Wrong PIN / ভুল PIN' });
      }
      cache.remove(failKey);
      var sub2 = latestSub_(ss, shopCode);
      return jsonOut_({ ok: true, staff: publicStaff_(person), subscription: subStatus_(sub2, today) });
    }
    /* ---- Owner adds staff (owner PIN re-verified on every call) ---- */
    if (action === 'addStaff') {
      var owner = mRows_(ss, 'Staff').filter(function (s) {
        return normCode_(s.shopCode) === shopCode && s.role === 'owner' &&
          String(s.active) !== 'false' && s.active !== false;
      })[0];
      if (!owner || !slowEq_(pinHash_(body.ownerPin || '', owner.pinSalt), String(owner.pinHash)))
        return jsonOut_({ ok: false, error: 'Owner PIN required / মালিকের PIN লাগবে' });
      if (ROLES_.indexOf(body.role) < 0 || !/^\d{4,6}$/.test(String(body.pin || '')) || !String(body.name || '').trim())
        return jsonOut_({ ok: false, error: 'Name, role (owner/manager/salesman) and 4-6 digit PIN required' });
      var salt = Utilities.getUuid();
      var rec = { id: 'STF-' + Utilities.getUuid().slice(0, 8), shopCode: shopCode,
        name: String(body.name).trim(), role: body.role, pinSalt: salt,
        pinHash: pinHash_(body.pin, salt), active: true, createdAt: new Date().toISOString() };
      mWrite_(ss, 'Staff', rec);
      audit_(ss, 'addStaff', shopCode, rec.role + ' ' + rec.name);
      return jsonOut_({ ok: true, staff: publicStaff_(rec) });
    }

    /* ---- Admin (Omi only) ---- */
    if (action === 'adminLogin') return jsonOut_(adminLogin_(body));
    if (action.indexOf('admin') === 0) {
      if (!adminOk_(body)) return jsonOut_({ ok: false, error: 'Admin session expired — sign in again' });
      if (action === 'adminList') {
        return jsonOut_({ ok: true, today: today,
          shops: mRows_(ss, 'Shops').map(stripRow_),
          subscriptions: mRows_(ss, 'Subscriptions').map(function (s) {
            var o = stripRow_(s); o.statusNow = subStatus_(s, today); return o; }),
          payments: mRows_(ss, 'Payments').map(stripRow_),
          staff: mRows_(ss, 'Staff').map(function (s) {
            return { id: String(s.id), shopCode: normCode_(s.shopCode), name: String(s.name),
              role: String(s.role), active: String(s.active) !== 'false' && s.active !== false }; }),
          audit: mRows_(ss, 'AdminAudit').map(stripRow_).slice(-200) });
      }
      if (action === 'adminUpsertShop') {
        if (!/^[A-Z0-9][A-Z0-9-]{2,23}$/.test(shopCode) || !String(body.shopName || '').trim())
          return jsonOut_({ ok: false, error: 'Shop code (3-24 chars) and shop name required' });
        /* A wrong PIN must fail loudly — silently ignoring it leaves the
           shop with no Owner account and no way to sign in. */
        if (String(body.ownerPin || '') && !/^\d{4,6}$/.test(String(body.ownerPin)))
          return jsonOut_({ ok: false, error: 'Owner PIN must be 4-6 digits / Owner PIN 4-6 সংখ্যার হতে হবে' });
        var existing = mRows_(ss, 'Shops').filter(function (s) { return normCode_(s.shopCode) === shopCode; })[0];
        var now = new Date().toISOString();
        var shopRec = { shopCode: shopCode, shopName: String(body.shopName).trim(),
          ownerName: String(body.ownerName || ''), phone: String(body.phone || ''),
          address: String(body.address || ''),
          createdAt: existing ? existing.createdAt : now, updatedAt: now };
        mWrite_(ss, 'Shops', shopRec, existing ? existing._row : null);
        /* First Owner account is created here with a one-time PIN Omi hands over. */
        var hasStaff = mRows_(ss, 'Staff').some(function (s) { return normCode_(s.shopCode) === shopCode; });
        if (!hasStaff && /^\d{4,6}$/.test(String(body.ownerPin || ''))) {
          var osalt = Utilities.getUuid();
          mWrite_(ss, 'Staff', { id: 'STF-' + Utilities.getUuid().slice(0, 8), shopCode: shopCode,
            name: String(body.ownerName || 'Owner'), role: 'owner', pinSalt: osalt,
            pinHash: pinHash_(body.ownerPin, osalt), active: true, createdAt: now });
        }
        audit_(ss, 'upsertShop', shopCode, shopRec.shopName);
        return jsonOut_({ ok: true, shop: shopRec });
      }
      if (action === 'adminAddSubscription' || action === 'adminExtend') {
        var months = Number(body.planMonths);
        if (!shopCode || PLAN_MONTHS_.indexOf(months) < 0)
          return jsonOut_({ ok: false, error: 'Shop code and plan (1/3/6/12/24 months) required' });
        /* No orphan subscriptions: a typo'd code must not create a
           record for a shop that does not exist. */
        if (!mRows_(ss, 'Shops').some(function (s) { return normCode_(s.shopCode) === shopCode; }))
          return jsonOut_({ ok: false, code: 'unknown-shop',
            error: 'No shop with code ' + shopCode + ' — add the shop first / এই code-এর দোকান নেই — আগে দোকান যোগ করুন' });
        if (isNaN(Number(body.amount)) || Number(body.amount) < 0)
          return jsonOut_({ ok: false, error: 'Amount must be 0 or more' });
        if (body.startsAt && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.startsAt).slice(0, 10)))
          return jsonOut_({ ok: false, error: 'Start date must be yyyy-MM-dd' });
        if (body.allowDuplicate !== true && duplicateTxn_(ss, body.txnId))
          return jsonOut_({ ok: false, code: 'duplicate-txn',
            error: 'Duplicate Txn ID — this payment is already recorded / এই Txn ID-র পেমেন্ট আগেই আছে' });
        var prev = latestSub_(ss, shopCode);
        var startsAt = String(body.startsAt || today).slice(0, 10);
        if (action === 'adminExtend' && prev && String(prev.expiresAt).slice(0, 10) >= today)
          startsAt = String(prev.expiresAt).slice(0, 10); /* early renewal keeps paid days */
        var subRec = { id: 'SUB-' + Utilities.getUuid().slice(0, 8), shopCode: shopCode,
          planMonths: months, startsAt: startsAt, expiresAt: addMonths_(startsAt, months),
          amount: Number(body.amount) || 0, method: String(body.method || ''),
          txnId: String(body.txnId || ''), status: 'active',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        mWrite_(ss, 'Subscriptions', subRec);
        if (Number(body.amount) > 0) mWrite_(ss, 'Payments', {
          id: 'PAY-' + Utilities.getUuid().slice(0, 8), shopCode: shopCode,
          subscriptionId: subRec.id, amount: Number(body.amount), method: subRec.method,
          txnId: subRec.txnId, paidAt: today, note: String(body.note || '') });
        audit_(ss, action, shopCode, months + 'm until ' + subRec.expiresAt);
        return jsonOut_({ ok: true, subscription: subRec, statusNow: subStatus_(subRec, today) });
      }
      if (action === 'adminReduceSubscription' || action === 'adminSetExpiry') {
        /* Reduce / set expiry (Omi 2026-12-27): shorten the latest
           subscription by days/months, or set an exact expiry date
           (may be in the past — that is how expiry is tested/ended).
           No payment row is created; audit keeps the change. */
        if (!shopCode || !mRows_(ss, 'Shops').some(function (x) { return normCode_(x.shopCode) === shopCode; }))
          return jsonOut_({ ok: false, code: 'unknown-shop',
            error: 'No shop with code ' + shopCode + ' — add the shop first' });
        var target = latestSub_(ss, shopCode);
        if (!target) return jsonOut_({ ok: false, error: 'This shop has no subscription to reduce' });
        var oldExpiry = String(target.expiresAt).slice(0, 10), newExpiry = '';
        var setDate = String(body.setExpiresAt || body.expiresAt || '').slice(0, 10);
        if (setDate) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(setDate) || isNaN(Date.parse(setDate + 'T00:00:00Z')))
            return jsonOut_({ ok: false, error: 'Expiry date must be yyyy-MM-dd' });
          newExpiry = setDate;
        } else {
          var rd = Number(body.reduceDays) || 0, rm = Number(body.reduceMonths) || 0;
          if ((rd <= 0 && rm <= 0) || rd > 3650 || rm > 120)
            return jsonOut_({ ok: false, error: 'Enter how many days or months to reduce' });
          newExpiry = rm > 0 ? addMonths_(oldExpiry, -rm) : oldExpiry;
          if (rd > 0) {
            var d = new Date(Date.parse(newExpiry + 'T00:00:00Z') - rd * 86400000);
            newExpiry = d.toISOString().slice(0, 10);
          }
          if (newExpiry >= oldExpiry)
            return jsonOut_({ ok: false, error: 'New expiry must be earlier than ' + oldExpiry });
        }
        target.expiresAt = newExpiry;
        target.updatedAt = new Date().toISOString();
        mWrite_(ss, 'Subscriptions', target, target._row);
        audit_(ss, action, shopCode, oldExpiry + ' -> ' + newExpiry);
        return jsonOut_({ ok: true, shopCode: shopCode, oldExpiresAt: oldExpiry,
          expiresAt: newExpiry, subscription: stripRow_(target),
          statusNow: subStatus_(target, today) });
      }
      if (action === 'adminRecordPayment') {
        if (!shopCode || !(Number(body.amount) > 0))
          return jsonOut_({ ok: false, error: 'Shop code and amount required' });
        if (!mRows_(ss, 'Shops').some(function (s) { return normCode_(s.shopCode) === shopCode; }))
          return jsonOut_({ ok: false, code: 'unknown-shop',
            error: 'No shop with code ' + shopCode + ' — add the shop first / এই code-এর দোকান নেই — আগে দোকান যোগ করুন' });
        if (body.allowDuplicate !== true && duplicateTxn_(ss, body.txnId))
          return jsonOut_({ ok: false, code: 'duplicate-txn',
            error: 'Duplicate Txn ID — this payment is already recorded / এই Txn ID-র পেমেন্ট আগেই আছে' });
        var pay = { id: 'PAY-' + Utilities.getUuid().slice(0, 8), shopCode: shopCode,
          subscriptionId: String(body.subscriptionId || ''), amount: Number(body.amount),
          method: String(body.method || ''), txnId: String(body.txnId || ''),
          paidAt: String(body.paidAt || today).slice(0, 10), note: String(body.note || '') };
        mWrite_(ss, 'Payments', pay);
        audit_(ss, 'recordPayment', shopCode, pay.amount + ' ' + pay.method);
        return jsonOut_({ ok: true, payment: pay });
      }
      if (action === 'adminSetStatus') {
        var target = mRows_(ss, 'Subscriptions').filter(function (s) { return String(s.id) === String(body.subscriptionId); })[0];
        if (!target || ['active', 'suspended'].indexOf(body.status) < 0)
          return jsonOut_({ ok: false, error: 'Subscription and status (active/suspended) required' });
        target.status = body.status; target.updatedAt = new Date().toISOString();
        mWrite_(ss, 'Subscriptions', target, target._row);
        audit_(ss, 'setStatus', normCode_(target.shopCode), body.status);
        return jsonOut_({ ok: true, subscription: stripRow_(target) });
      }
      if (action === 'adminDeleteShop') {
        /* Destructive: exact confirm code required; DEMO is client-only
           and protected. Deletes shop+subscriptions+payments+staff rows;
           audit entry is kept. */
        if (shopCode === 'DEMO') return jsonOut_({ ok: false, error: 'DEMO cannot be deleted' });
        /* Accept confirmCode or confirmShopCode (field name differed
           between UI/backend builds); either must match exactly. */
        if (!shopCode || (normCode_(body.confirmCode) !== shopCode &&
            normCode_(body.confirmShopCode) !== shopCode))
          return jsonOut_({ ok: false, error: 'Type the exact shop code to confirm delete' });
        var deleted = {};
        ['Staff','Payments','Subscriptions','Shops'].forEach(function (name) {
          var sh = mSheet_(ss, name), rows = mRows_(ss, name)
            .filter(function (r) { return normCode_(r.shopCode) === shopCode; })
            .sort(function (a, b) { return b._row - a._row; });
          rows.forEach(function (r) { sh.deleteRow(r._row); });
          deleted[name.toLowerCase()] = rows.length;
        });
        audit_(ss, 'deleteShop', shopCode, JSON.stringify(deleted));
        return jsonOut_({ ok: true, shopCode: shopCode, deleted: deleted });
      }
      if (action === 'adminExport') {
        /* EXIT POINT (membership side): everything, staff metadata only. */
        return jsonOut_({ ok: true, export: { app: 'supershop-pos', kind: 'membership-exit-export',
          schemaVersion: 1, exportedAt: new Date().toISOString(), tables: {
            shops: mRows_(ss, 'Shops').map(stripRow_),
            subscriptions: mRows_(ss, 'Subscriptions').map(stripRow_),
            payments: mRows_(ss, 'Payments').map(stripRow_),
            audit: mRows_(ss, 'AdminAudit').map(stripRow_),
            staff: mRows_(ss, 'Staff').map(function (s) {
              return { id: String(s.id), shopCode: normCode_(s.shopCode), name: String(s.name),
                role: String(s.role), active: String(s.active) !== 'false' && s.active !== false,
                createdAt: String(s.createdAt) }; }) } } });
      }
      return jsonOut_({ ok: false, error: 'Unknown admin action' });
    }
    return jsonOut_({ ok: false, error: 'Unknown action' });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  } finally { lock.releaseLock(); }
}
function stripRow_(r) { var o = {}; Object.keys(r).forEach(function (k) { if (k !== '_row') o[k] = r[k]; }); return o; }
function doGet() { return jsonOut_({ ok: true, service: 'supershop-pos-membership', version: 1 }); }

/** Regular backup: daily copy of the membership Sheet into Drive. */
function installDailyBackup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(3).create();
  return 'Daily 03:00 backup trigger installed';
}
function dailyBackup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var name = 'membership-backup-' + todayDhaka_();
  var folderId = prop_('BACKUP_FOLDER_ID');
  var file = DriveApp.getFileById(ss.getId()).makeCopy(name);
  if (folderId) DriveApp.getFolderById(folderId).addFile(file);
  return name;
}
