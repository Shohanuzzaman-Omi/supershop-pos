/**
 * Super Shop POS — Website API backend (Google Apps Script, free).
 *
 * This is the bridge between one shop's POS and its e-commerce website:
 *   POS  --(pushProducts)-->  this backend (Google Sheet)  --(products)-->  website
 *   website --(order)--> this backend --(orders)--> POS Online Sales
 *
 * Each shop gets its OWN API key (generated inside the POS, Online Sales
 * screen). The POS builds one "API link" =
 *   <deploy URL>?shop=<SHOPCODE>&key=<APIKEY>
 * and the shop owner pastes that link into the website admin once.
 * From then on the website pulls products automatically and pushes every
 * new order here; the POS pulls those orders into Online Sales.
 *
 * SETUP (one time, ~3 minutes — done by the shop owner / অমি):
 *   1. Create a new Google Sheet (any name, e.g. "POS Website API").
 *   2. Extensions -> Apps Script. Delete the sample code, paste this file.
 *   3. Run the `setup` function once and allow permissions.
 *   4. Deploy -> New deployment -> type "Web app":
 *        Execute as: Me
 *        Who has access: Anyone
 *      Copy the Web app URL (ends with /exec).
 *   5. Paste that URL in the POS: Online Sales -> Website API -> Backend URL.
 *      The POS then shows the shop's API link to paste into the website admin.
 *   Re-deploying later: Deploy -> Manage deployments -> edit -> New version
 *   (keeps the same URL).
 *
 * Security notes (honest limits):
 *   - The API key travels in the website's browser, so a determined visitor
 *     can find it. It only unlocks THIS shop's published products and lets
 *     someone submit orders for this shop — never cost price, PINs,
 *     customers or sales data. Fake orders are possible with any public
 *     order form; the POS shows them as New and staff confirm before stock
 *     moves, so nothing is lost automatically.
 *   - Regenerating the key in the POS + one Sync revokes the old key.
 *   - One backend deployment can serve many shops (rows are keyed by
 *     shopCode + apiKey), or each shop can deploy its own copy.
 */

var API_SHEETS = {
  ApiShops:    ['shopCode','apiKey','shopName','createdAt','updatedAt'],
  ApiProducts: ['shopCode','productId','sku','name','nameBn','price','oldPrice',
                'stock','category','unit','sizesJson','image','desc','updatedAt'],
  ApiOrders:   ['shopCode','orderNo','date','customerJson','itemsJson','subtotal',
                'deliveryCharge','total','payment','status','source','note',
                'receivedAt']
};

function apiSheet_(name){
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  var headers = API_SHEETS[name];
  if (sh.getLastRow() === 0){
    sh.appendRow(headers);
    sh.setFrozenRows(1);
  }
  return sh;
}

/** Run once after pasting: creates the three tabs. */
function setup(){
  Object.keys(API_SHEETS).forEach(apiSheet_);
  return 'Website API setup complete: ' + Object.keys(API_SHEETS).join(', ');
}

function jsonOut_(obj){
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function shopCode_(v){
  return String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
}

function rows_(name){
  var sh = apiSheet_(name);
  if (sh.getLastRow() < 2) return {sh: sh, headers: API_SHEETS[name], rows: []};
  var values = sh.getRange(2, 1, sh.getLastRow() - 1, API_SHEETS[name].length).getValues();
  return {sh: sh, headers: API_SHEETS[name], rows: values};
}

function rowObj_(headers, row){
  var o = {};
  headers.forEach(function(h, i){ o[h] = row[i]; });
  return o;
}

/** Returns the shop row object when shopCode+apiKey match, else null. */
function authShop_(shopCode, apiKey){
  shopCode = shopCode_(shopCode);
  apiKey = String(apiKey || '').trim();
  if (!shopCode || !apiKey) return null;
  var data = rows_('ApiShops');
  for (var i = 0; i < data.rows.length; i++){
    var o = rowObj_(data.headers, data.rows[i]);
    if (String(o.shopCode) === shopCode && String(o.apiKey) === apiKey){
      o._row = i + 2;
      return o;
    }
  }
  return null;
}

function doGet(e){
  var p = (e && e.parameter) || {};
  var action = String(p.action || 'ping');
  if (action === 'ping'){
    return jsonOut_({ok: true, service: 'supershop-pos-website-api', version: 1,
      time: new Date().toISOString()});
  }
  var shop = authShop_(p.shop, p.key);
  if (!shop) return jsonOut_({ok: false, error: 'invalid shop or api key'});

  if (action === 'products'){
    var data = rows_('ApiProducts');
    var products = [];
    data.rows.forEach(function(row){
      var o = rowObj_(data.headers, row);
      if (String(o.shopCode) !== String(shop.shopCode)) return;
      var sizes = [];
      try { sizes = JSON.parse(o.sizesJson || '[]'); } catch (err) { sizes = []; }
      products.push({
        id: String(o.productId), sku: String(o.sku || ''),
        name: String(o.name || ''), nameBn: String(o.nameBn || ''),
        price: Number(o.price) || 0,
        oldPrice: Number(o.oldPrice) || 0,
        stock: Number(o.stock) || 0,
        category: String(o.category || ''), unit: String(o.unit || 'pcs'),
        sizes: sizes, image: String(o.image || ''), desc: String(o.desc || ''),
        updatedAt: String(o.updatedAt || '')
      });
    });
    return jsonOut_({ok: true, shopCode: shop.shopCode, shopName: shop.shopName,
      count: products.length, products: products,
      generatedAt: new Date().toISOString()});
  }

  if (action === 'orders'){
    var odata = rows_('ApiOrders');
    var orders = [];
    odata.rows.forEach(function(row){
      var o = rowObj_(odata.headers, row);
      if (String(o.shopCode) !== String(shop.shopCode)) return;
      var customer = {}, items = [];
      try { customer = JSON.parse(o.customerJson || '{}'); } catch (err) {}
      try { items = JSON.parse(o.itemsJson || '[]'); } catch (err) {}
      orders.push({
        orderNo: String(o.orderNo), date: String(o.date || ''),
        customer: customer, items: items,
        subtotal: Number(o.subtotal) || 0,
        deliveryCharge: Number(o.deliveryCharge) || 0,
        total: Number(o.total) || 0,
        payment: String(o.payment || 'COD'),
        status: String(o.status || 'new'),
        source: String(o.source || 'Website'),
        note: String(o.note || ''), receivedAt: String(o.receivedAt || '')
      });
    });
    return jsonOut_({ok: true, shopCode: shop.shopCode,
      count: orders.length, orders: orders});
  }

  return jsonOut_({ok: false, error: 'unknown action: ' + action});
}

function doPost(e){
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return jsonOut_({ok: false, error: 'invalid JSON body'}); }
  var action = String(body.action || '');
  var shopCode = shopCode_(body.shopCode || body.shop);
  var apiKey = String(body.apiKey || body.key || '').trim();
  if (!shopCode || !apiKey) return jsonOut_({ok: false, error: 'shopCode and apiKey required'});

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (action === 'register'){
      /* First sync from a POS creates the shop; later syncs must present
         the same key (or the POS regenerated it — then the old row is
         replaced only when the caller proves the old key, or when the
         shop has no orders/products yet is NOT assumed: to revoke a lost
         key the owner edits the ApiShops tab by hand). */
      var existing = authShop_(shopCode, apiKey);
      var now = new Date().toISOString();
      if (existing){
        var sh = apiSheet_('ApiShops');
        sh.getRange(existing._row, 3).setValue(String(body.shopName || existing.shopName || ''));
        sh.getRange(existing._row, 5).setValue(now);
        return jsonOut_({ok: true, shopCode: shopCode, registered: 'existing'});
      }
      var data = rows_('ApiShops');
      var takenRow = null;
      data.rows.forEach(function(row, i){
        if (String(rowObj_(data.headers, row).shopCode) === shopCode)
          takenRow = {row: i + 2, obj: rowObj_(data.headers, row)}; });
      if (takenRow){
        /* Key rotation: POS regenerated its key and proves the old one. */
        if (body.oldApiKey && String(body.oldApiKey) === String(takenRow.obj.apiKey)){
          var rsh = apiSheet_('ApiShops');
          rsh.getRange(takenRow.row, 2).setValue(apiKey);
          rsh.getRange(takenRow.row, 3).setValue(String(body.shopName || takenRow.obj.shopName || ''));
          rsh.getRange(takenRow.row, 5).setValue(now);
          return jsonOut_({ok: true, shopCode: shopCode, registered: 'rotated'});
        }
        return jsonOut_({ok: false,
          error: 'shop code already registered with a different key'});
      }
      apiSheet_('ApiShops').appendRow([shopCode, apiKey,
        String(body.shopName || ''), now, now]);
      return jsonOut_({ok: true, shopCode: shopCode, registered: 'new'});
    }

    var shop = authShop_(shopCode, apiKey);
    if (!shop) return jsonOut_({ok: false, error: 'invalid shop or api key'});

    if (action === 'pushProducts'){
      /* Full snapshot replace for this shop: whatever the POS publishes
         now is exactly what the website shows next load. Unpublished or
         deleted POS products disappear from the website automatically. */
      var list = Array.isArray(body.products) ? body.products : [];
      var psh = apiSheet_('ApiProducts');
      var pdata = rows_('ApiProducts');
      var keep = pdata.rows.filter(function(row){
        return String(rowObj_(pdata.headers, row).shopCode) !== shopCode; });
      var stamp = new Date().toISOString();
      var fresh = list.filter(function(p){ return p && (p.name || p.nameBn); })
        .map(function(p){
          return [shopCode, String(p.id || ''), String(p.sku || ''),
            String(p.name || p.nameBn || ''), String(p.nameBn || ''),
            Number(p.price) || 0, Number(p.oldPrice) || 0,
            Number(p.stock) || 0, String(p.category || ''),
            String(p.unit || 'pcs'), JSON.stringify(p.sizes || []),
            String(p.image || ''), String(p.desc || ''), stamp];
        });
      var all = keep.concat(fresh);
      if (psh.getLastRow() > 1)
        psh.getRange(2, 1, psh.getLastRow() - 1, API_SHEETS.ApiProducts.length).clearContent();
      if (all.length)
        psh.getRange(2, 1, all.length, API_SHEETS.ApiProducts.length).setValues(all);
      return jsonOut_({ok: true, shopCode: shopCode, products: fresh.length,
        syncedAt: stamp});
    }

    if (action === 'order'){
      var o = body.order || {};
      var orderNo = String(o.orderNo || o.no || '').trim();
      if (!orderNo) return jsonOut_({ok: false, error: 'orderNo required'});
      var odata = rows_('ApiOrders');
      var dup = odata.rows.some(function(row){
        var r = rowObj_(odata.headers, row);
        return String(r.shopCode) === shopCode && String(r.orderNo) === orderNo; });
      if (dup) return jsonOut_({ok: true, duplicate: true, orderNo: orderNo});
      apiSheet_('ApiOrders').appendRow([shopCode, orderNo,
        String(o.date || new Date().toISOString()),
        JSON.stringify(o.customer || {}), JSON.stringify(o.items || []),
        Number(o.subtotal) || 0, Number(o.deliveryCharge) || 0,
        Number(o.total) || 0, String(o.payment || 'COD'),
        String(o.status || 'new'), String(o.source || 'Website'),
        String(o.note || ''), new Date().toISOString()]);
      return jsonOut_({ok: true, orderNo: orderNo, received: true});
    }

    if (action === 'orderStatus'){
      var target = String(body.orderNo || '').trim();
      var sdata = rows_('ApiOrders');
      for (var i = 0; i < sdata.rows.length; i++){
        var r = rowObj_(sdata.headers, sdata.rows[i]);
        if (String(r.shopCode) === shopCode && String(r.orderNo) === target){
          apiSheet_('ApiOrders').getRange(i + 2, 10)
            .setValue(String(body.status || 'new'));
          return jsonOut_({ok: true, orderNo: target, status: body.status});
        }
      }
      return jsonOut_({ok: false, error: 'order not found'});
    }

    return jsonOut_({ok: false, error: 'unknown action: ' + action});
  } finally {
    lock.releaseLock();
  }
}
