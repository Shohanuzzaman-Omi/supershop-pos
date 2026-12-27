/**
 * Super Shop POS — multi-branch Google Sheet sync (BranchLedger v2).
 * Architecture: see ARCHITECTURE.md. Setup: see SETUP-SHEET.md.
 *
 * Design: every branch appends ONLY to its own partition tab
 * (Events_<BRANCH>) — an append-only event log, never an overwrite.
 * This script is the single writer routing events into partitions,
 * deduplicating by event UUID (_Idempotency index, checked under
 * LockService), version-checking master-data updates (stale = conflict
 * row, never silent overwrite), keeping a two-leg stock-transfer ledger,
 * deriving stock snapshots from event deltas, and rebuilding the HQ
 * rollup. Facts (sales/returns/purchases/cash/transfers) never conflict;
 * corrections are compensating events. Stock is a sum of deltas, so
 * branches/tills can never overwrite each other's stock.
 *
 * Security: set Script Property BRANCH_TOKENS to JSON like
 * {"MIRPUR-01":"secret1","UTTARA-01":"secret2"}; each branch token can
 * only write its own partition. Unset = demo mode (URL is the secret).
 */
var CORE_SHEETS = {
  Branches: ['branchId','branchName','firstSeenAt','lastSyncAt','eventsApplied'],
  Catalog: ['productId','nameBn','nameEn','barcode','category','cost','price','wholesale','vatRate','version','updatedBy','updatedAt','shopCode'],
  Sales: ['uuid','invoice','date','customerName','subtotal','discount','vat','total','paymentsJson','branchId'],
  SaleItems: ['saleUuid','invoice','productId','nameEn','qty','price','vatRate','branchId'],
  Customers: ['id','name','phone','balance','limit','shopCode'],
  Payments: ['saleUuid','invoice','method','amount','txnId','branchId'],
  Transfers: ['transferId','leg','branchId','counterpartyBranch','itemsJson','eventId','at','status'],
  StockSnapshot: ['branchId','productId','qty','asOfEventId','updatedAt'],
  Audit: ['at','branchId','deviceId','actor','action','entityId','detail'],
  Conflicts: ['at','branchId','eventId','type','entityId','reason','payloadJson'],
  _Idempotency: ['eventId','branchId','partition','serverSeq','status','at'],
  HQ_Rollup: ['date','branchId','salesTotal','salesCount','returnsTotal','cashMovementsNet','bakiGiven','bakiReceived']
};
var EVENT_HEADERS = ['serverSeq','eventId','deviceId','deviceSeq','type','entityId','baseVersion','actor','occurredAt','receivedAt','checksum','payloadJson'];
var AUDIT_TYPES = {SALE_RETURNED:1,CASH_MOVEMENT:1,STOCK_ADJUSTED:1,PRICE_CHANGED:1,TRANSFER_OUT:1,TRANSFER_IN:1};
var MASTER_TYPES = {PRODUCT_UPSERT:1,PRICE_CHANGED:1};

function sanitizeBranchId_(id){var v=String(id||'').toUpperCase().replace(/[^A-Z0-9-]/g,'').slice(0,12).replace(/^-+|-+$/g,'');return v||'MAIN';}
function partitionName_(branchId){return 'Events_'+sanitizeBranchId_(branchId);}
function fnv1a_(str){var h=0x811c9dc5;str=String(str||'');for(var i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0;}return ('0000000'+h.toString(16)).slice(-8);}
function eventChecksum_(ev){return fnv1a_([ev.eventId,ev.branchId,ev.deviceId,ev.deviceSeq,ev.type,ev.entityId,JSON.stringify(ev.payload||{})].join('|'));}
function sheet_(ss,name,headers){var sh=ss.getSheetByName(name)||ss.insertSheet(name);if(headers&&sh.getLastRow()===0){sh.appendRow(headers);sh.setFrozenRows(1);}else if(headers&&sh.getLastColumn()<headers.length){sh.getRange(1,sh.getLastColumn()+1,1,headers.length-sh.getLastColumn()).setValues([headers.slice(sh.getLastColumn())]);}return sh;}
function shopCode_(v,branchId){var c=String(v||'').trim().toUpperCase().replace(/[^A-Z0-9-]/g,'');return c||sanitizeBranchId_(branchId);}
function bulkAppend_(sheet,rows){if(!rows.length)return;sheet.getRange(sheet.getLastRow()+1,1,rows.length,rows[0].length).setValues(rows);}
function readColumn_(sheet,col){if(sheet.getLastRow()<2)return[];return sheet.getRange(2,col,sheet.getLastRow()-1,1).getValues().map(function(r){return String(r[0]||'');});}
function jsonOut_(obj){return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);}
/** Write a row keeping identifier columns as text: Sheets otherwise coerces
 *  "01710000077" / barcodes to numbers and eats the leading zero. */
function writeRowText_(sheet,rowIdx,row,textCols){
  (textCols||[]).forEach(function(c){sheet.getRange(rowIdx,c).setNumberFormat('@');});
  sheet.getRange(rowIdx,1,1,row.length).setValues([row]);
}

/** Create core tabs. Safe repeatedly. Partitions appear on first branch sync. */
function setup(){
  var ss=SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(CORE_SHEETS).forEach(function(name){sheet_(ss,name,CORE_SHEETS[name]);});
  return 'Setup complete: '+Object.keys(CORE_SHEETS).join(', ')+' (+ Events_<BRANCH> on first sync)';
}
function checkToken_(branchId,token){
  var raw=PropertiesService.getScriptProperties().getProperty('BRANCH_TOKENS');
  if(!raw)return true;
  try{var t=JSON.parse(raw);return !!t[branchId]&&t[branchId]===String(token||'');}catch(e){return false;}
}
function doGet(e){
  var action=(e&&e.parameter&&e.parameter.action)||'ping';
  var ss=SpreadsheetApp.getActiveSpreadsheet();
  if(action==='sales'){var sh=ss.getSheetByName('Sales');
    return jsonOut_({ok:true,salesRows:sh?Math.max(0,sh.getLastRow()-1):0});}
  if(action==='pull'){
    var branchId=sanitizeBranchId_(e.parameter.branchId),shop=shopCode_(e.parameter.shopCode,branchId),catalog=[],cat=ss.getSheetByName('Catalog');
    if(cat&&cat.getLastRow()>1)catalog=cat.getRange(2,1,cat.getLastRow()-1,CORE_SHEETS.Catalog.length).getValues()
      .filter(function(r){return String(r[12]||'')===shop||(!r[12]&&shop==='MAIN');})
      .map(function(r){return{productId:r[0],nameBn:r[1],nameEn:r[2],barcode:r[3],category:r[4],cost:r[5],price:r[6],wholesale:r[7],vatRate:r[8],version:r[9],shopCode:shop};});
    var inbound=[],tr=ss.getSheetByName('Transfers');
    if(tr&&tr.getLastRow()>1){
      var rows=tr.getRange(2,1,tr.getLastRow()-1,CORE_SHEETS.Transfers.length).getValues(),received={};
      rows.forEach(function(r){if(r[1]==='in')received[r[0]]=true;});
      rows.forEach(function(r){if(r[1]==='out'&&r[3]===branchId&&!received[r[0]])
        inbound.push({transferId:r[0],fromBranch:r[2],items:JSON.parse(r[4]||'[]'),at:r[6]});});
    }
    var customers=[],cust=ss.getSheetByName('Customers');
    if(cust&&cust.getLastRow()>1)customers=cust.getRange(2,1,cust.getLastRow()-1,CORE_SHEETS.Customers.length).getValues()
      .filter(function(r){return String(r[5]||'')===shop||(!r[5]&&shop==='MAIN');})
      .map(function(r){return{id:r[0],name:r[1],phone:r[2],balance:r[3],limit:r[4],shopCode:shop};});
    return jsonOut_({ok:true,shopCode:shop,branchId:branchId,catalog:catalog,customers:customers,inboundTransfers:inbound});
  }
  if(action==='rollup')return jsonOut_({ok:true,rows:rebuildRollup()});
  if(action==='stock'){
    var b=sanitizeBranchId_(e.parameter.branchId),snap=ss.getSheetByName('StockSnapshot'),out={};
    if(snap&&snap.getLastRow()>1)snap.getRange(2,1,snap.getLastRow()-1,3).getValues()
      .forEach(function(r){if(r[0]===b)out[r[1]]=r[2];});
    return jsonOut_({ok:true,branchId:b,stock:out});
  }
  return jsonOut_({ok:true,service:'supershop-pos-sync',version:3,time:new Date().toISOString()});
}
/** POST {type:'events',branchId,token,events:[...]} -> per-event acks.
 *  Legacy {type:'sales',sales:[...]} still works. */
function doPost(e){
  var lock=LockService.getScriptLock();lock.waitLock(30000);
  try{
    var body=JSON.parse((e&&e.postData&&e.postData.contents)||'{}');
    var ss=SpreadsheetApp.getActiveSpreadsheet();setup();
    if(!body.events||!body.events.length)return jsonOut_(ingestLegacySales_(ss,body));
    var branchId=sanitizeBranchId_(body.branchId);
    if(!checkToken_(branchId,body.token))
      return jsonOut_({ok:false,error:'Invalid branch token for '+branchId});
    return jsonOut_(ingestEvents_(ss,branchId,body.events,shopCode_(body.shopCode,branchId)));
  }catch(err){return jsonOut_({ok:false,error:String(err)});}
  finally{lock.releaseLock();}
}
function ingestEvents_(ss,branchId,events,shop){shop=shopCode_(shop,branchId);
  var now=new Date().toISOString();
  var partition=sheet_(ss,partitionName_(branchId),EVENT_HEADERS);
  var idem=ss.getSheetByName('_Idempotency'),seen={};
  readColumn_(idem,1).forEach(function(id){if(id)seen[id]=true;});
  var catalog=ss.getSheetByName('Catalog'),catVersion={},catRow={},catVal={};
  if(catalog.getLastRow()>1)catalog.getRange(2,1,catalog.getLastRow()-1,CORE_SHEETS.Catalog.length).getValues()
    .forEach(function(r,i){var k=String(r[12]||'MAIN')+'|'+r[0];catVersion[k]=Number(r[9])||0;catRow[k]=i+2;catVal[k]=r;});
  var custSheet=ss.getSheetByName('Customers'),custRow={};
  if(custSheet.getLastRow()>1)custSheet.getRange(2,1,custSheet.getLastRow()-1,CORE_SHEETS.Customers.length).getValues()
    .forEach(function(r,i){custRow[String(r[5]||'MAIN')+'|'+r[0]]=i+2;});
  var transfers=ss.getSheetByName('Transfers'),legs={};
  if(transfers.getLastRow()>1)transfers.getRange(2,1,transfers.getLastRow()-1,2).getValues()
    .forEach(function(r){legs[r[0]+'|'+r[1]]=true;});
  var snap=ss.getSheetByName('StockSnapshot'),stock={},snapRow={};
  if(snap.getLastRow()>1)snap.getRange(2,1,snap.getLastRow()-1,3).getValues()
    .forEach(function(r,i){stock[r[0]+'|'+r[1]]=Number(r[2])||0;snapRow[r[0]+'|'+r[1]]=i+2;});
  var acks=[],eventRows=[],idemRows=[],salesRows=[],itemRows=[],paymentRows=[],
      transferRows=[],auditRows=[],conflictRows=[],stockTouched={};
  var serverSeq=partition.getLastRow();
  function touchStock(pid,delta,eventId){if(!pid)return;var k=branchId+'|'+pid;
    stock[k]=(stock[k]||0)+delta;stockTouched[k]=eventId;}
  events.forEach(function(ev){
    if(!ev||!ev.eventId||!ev.type){acks.push({eventId:(ev&&ev.eventId)||'',status:'rejected',reason:'missing eventId/type'});return;}
    var pl=ev.payload||{};
    if(sanitizeBranchId_(ev.branchId)!==branchId){
      acks.push({eventId:ev.eventId,status:'rejected',reason:'event branch does not match authenticated branch'});
      conflictRows.push([now,branchId,ev.eventId,ev.type,ev.entityId||'','branch mismatch',JSON.stringify(pl)]);return;}
    if(ev.checksum&&ev.checksum!==eventChecksum_(ev)){
      acks.push({eventId:ev.eventId,status:'rejected',reason:'checksum mismatch'});
      conflictRows.push([now,branchId,ev.eventId,ev.type,ev.entityId||'','checksum mismatch',JSON.stringify(pl)]);return;}
    if(seen[ev.eventId]){acks.push({eventId:ev.eventId,status:'duplicate'});return;}
    if(MASTER_TYPES[ev.type]){
      var cur=catVersion[shop+'|'+(pl.productId||ev.entityId)];
      if(cur!==undefined&&Number(ev.baseVersion)!==cur){
        seen[ev.eventId]=true;
        idemRows.push([ev.eventId,branchId,partitionName_(branchId),'','conflict',now]);
        conflictRows.push([now,branchId,ev.eventId,ev.type,ev.entityId||'',
          'stale baseVersion '+ev.baseVersion+' (server at '+cur+')',JSON.stringify(pl)]);
        acks.push({eventId:ev.eventId,status:'conflict',reason:'stale baseVersion — rebase from Catalog v'+cur});return;}
    }
    if(ev.type==='TRANSFER_OUT'||ev.type==='TRANSFER_IN'){
      var leg=ev.type==='TRANSFER_OUT'?'out':'in';
      if(legs[pl.transferId+'|'+leg]){
        seen[ev.eventId]=true;
        idemRows.push([ev.eventId,branchId,partitionName_(branchId),'','conflict',now]);
        conflictRows.push([now,branchId,ev.eventId,ev.type,pl.transferId||'','duplicate transfer leg '+leg,JSON.stringify(pl)]);
        acks.push({eventId:ev.eventId,status:'conflict',reason:'duplicate transfer leg'});return;}
      legs[pl.transferId+'|'+leg]=true;
      transferRows.push([pl.transferId,leg,branchId,leg==='out'?(pl.toBranch||''):(pl.fromBranch||''),
        JSON.stringify(pl.items||[]),ev.eventId,ev.occurredAt||now,leg==='out'?'in_transit':'received']);
      (pl.items||[]).forEach(function(l){touchStock(l.productId,(leg==='out'?-1:1)*(Number(l.qty)||0),ev.eventId);});
    }
    seen[ev.eventId]=true;serverSeq++;
    eventRows.push([serverSeq,ev.eventId,ev.deviceId||'',ev.deviceSeq||0,ev.type,ev.entityId||'',
      ev.baseVersion==null?'':ev.baseVersion,ev.actor||'',ev.occurredAt||'',now,ev.checksum||'',JSON.stringify(pl)]);
    idemRows.push([ev.eventId,branchId,partitionName_(branchId),serverSeq,'inserted',now]);
    var ack={eventId:ev.eventId,status:'inserted',serverSeq:serverSeq};
    if(ev.type==='SALE_CREATED'){
      salesRows.push([pl.uuid||ev.eventId,pl.invoice||'',pl.date||'',pl.customerName||'',pl.subtotal||0,
        pl.discount||0,pl.vat||0,pl.total||0,JSON.stringify(pl.payments||[]),branchId]);
      (pl.items||[]).forEach(function(l){
        itemRows.push([pl.uuid||ev.eventId,pl.invoice||'',l.productId||'',l.nameEn||'',l.qty||0,l.price||0,l.vatRate||0,branchId]);
        touchStock(l.productId,-(Number(l.qty)||0),ev.eventId);});
      (pl.payments||[]).forEach(function(p){
        paymentRows.push([pl.uuid||ev.eventId,pl.invoice||'',p.method||'',p.amount||0,p.txnId||'',branchId]);});
    }else if(ev.type==='SALE_RETURNED'){
      (pl.items||[]).forEach(function(l){if(l.restock!==false)touchStock(l.productId,Number(l.qty)||0,ev.eventId);});
    }else if(ev.type==='PURCHASE_RECEIVED'){touchStock(pl.productId,Number(pl.qty)||0,ev.eventId);
    }else if(ev.type==='STOCK_ADJUSTED'){touchStock(pl.productId,Number(pl.delta)||0,ev.eventId);
    }else if(MASTER_TYPES[ev.type]){
      var pid=pl.productId||ev.entityId,pkey=shop+'|'+pid,newVersion=(catVersion[pkey]||0)+1,old=catVal[pkey]||[];
      // PRICE_CHANGED payload uses newPrice/newCost/newWholesale and has no
      // barcode/vatRate: map the new values, preserve the rest of the row.
      function pick(v,fallback){return v==null||v===''?fallback:v;}
      var row=[pid,pick(pl.nameBn,old[1]||''),pick(pl.nameEn,old[2]||''),
        pick(pl.barcode,old[3]||''),pick(pl.category,old[4]||''),
        pick(pl.cost!=null?pl.cost:pl.newCost,old[5]||0),
        pick(pl.price!=null?pl.price:pl.newPrice,old[6]||0),
        pick(pl.wholesale!=null?pl.wholesale:pl.newWholesale,old[7]||0),
        pick(pl.vatRate,old[8]||0),newVersion,branchId,now,shop];
      if(!catRow[pkey])catRow[pkey]=catalog.getLastRow()+1;
      writeRowText_(catalog,catRow[pkey],row,[1,4,13]);
      catVal[pkey]=row;catVersion[pkey]=newVersion;ack.version=newVersion;
    }else if(ev.type==='CUSTOMER_CREATED'){
      var cid=pl.id||ev.entityId;
      var crow=[cid,pl.name||'',pl.phone||'',Number(pl.balance)||0,Number(pl.limit)||0,shop],ckey=shop+'|'+cid;
      if(!custRow[ckey])custRow[ckey]=custSheet.getLastRow()+1;
      writeRowText_(custSheet,custRow[ckey],crow,[1,3,6]);
    }
    if(AUDIT_TYPES[ev.type])auditRows.push([now,branchId,ev.deviceId||'',ev.actor||'',ev.type,ev.entityId||'',JSON.stringify(pl).slice(0,500)]);
    var neg=Object.keys(stockTouched).filter(function(k){return stock[k]<0;});
    if(neg.length)ack.warning='negative_stock: '+neg.join(', ');
    acks.push(ack);
  });
  bulkAppend_(partition,eventRows);bulkAppend_(idem,idemRows);
  bulkAppend_(ss.getSheetByName('Sales'),salesRows);
  bulkAppend_(ss.getSheetByName('SaleItems'),itemRows);
  bulkAppend_(ss.getSheetByName('Payments'),paymentRows);
  bulkAppend_(transfers,transferRows);
  bulkAppend_(ss.getSheetByName('Audit'),auditRows);
  bulkAppend_(ss.getSheetByName('Conflicts'),conflictRows);
  Object.keys(stockTouched).forEach(function(k){
    var parts=k.split('|'),row=[parts[0],parts[1],stock[k],stockTouched[k],now];
    if(snapRow[k])snap.getRange(snapRow[k],1,1,row.length).setValues([row]);
    else{snap.appendRow(row);snapRow[k]=snap.getLastRow();}
  });
  var branches=ss.getSheetByName('Branches'),found=false;
  if(branches.getLastRow()>1){
    var vals=branches.getRange(2,1,branches.getLastRow()-1,5).getValues();
    for(var i=0;i<vals.length;i++)if(vals[i][0]===branchId){
      branches.getRange(i+2,4).setValue(now);
      branches.getRange(i+2,5).setValue((Number(vals[i][4])||0)+eventRows.length);
      found=true;break;}
  }
  if(!found)branches.appendRow([branchId,'',now,now,eventRows.length]);
  return{ok:true,shopCode:shop,branchId:branchId,acks:acks,
    inserted:acks.filter(function(a){return a.status==='inserted';}).length};
}
function ingestLegacySales_(ss,body){
  var sales=body.sales||(body.sale?[body.sale]:[]),salesSheet=ss.getSheetByName('Sales'),seen={};
  readColumn_(salesSheet,1).forEach(function(id){if(id)seen[id]=true;});
  var inserted=[],skipped=[],rows=[],itemRows=[],paymentRows=[];
  sales.forEach(function(sale){
    if(!sale||!sale.uuid)return;
    if(seen[sale.uuid]){skipped.push(sale.uuid);return;}
    seen[sale.uuid]=true;var br=sanitizeBranchId_(sale.branchId);
    rows.push([sale.uuid,sale.invoice||'',sale.date||'',sale.customerName||'',sale.subtotal||0,
      sale.discount||0,sale.vat||0,sale.total||0,JSON.stringify(sale.payments||[]),br]);
    (sale.items||[]).forEach(function(l){itemRows.push([sale.uuid,sale.invoice||'',l.productId||'',l.nameEn||'',l.qty||0,l.price||0,l.vatRate||0,br]);});
    (sale.payments||[]).forEach(function(p){paymentRows.push([sale.uuid,sale.invoice||'',p.method||'',p.amount||0,p.txnId||'',br]);});
    inserted.push(sale.uuid);
  });
  bulkAppend_(salesSheet,rows);bulkAppend_(ss.getSheetByName('SaleItems'),itemRows);
  bulkAppend_(ss.getSheetByName('Payments'),paymentRows);
  return{ok:true,inserted:inserted,skippedDuplicates:skipped};
}
/** Rebuild HQ_Rollup from all branch partitions (derived; events are truth).
 *  Run manually, on a time trigger, or GET ?action=rollup. */
function rebuildRollup(){
  var ss=SpreadsheetApp.getActiveSpreadsheet();setup();var agg={};
  ss.getSheets().forEach(function(sh){
    if(sh.getName().indexOf('Events_')!==0||sh.getLastRow()<2)return;
    var branchId=sh.getName().slice('Events_'.length);
    sh.getRange(2,1,sh.getLastRow()-1,EVENT_HEADERS.length).getValues().forEach(function(r){
      var pl;try{pl=JSON.parse(r[11]||'{}');}catch(e){return;}
      var date=String(pl.date||r[8]||'').slice(0,10),k=date+'|'+branchId;
      var a=agg[k]||(agg[k]={date:date,branchId:branchId,sales:0,count:0,returns:0,cashNet:0,bakiGiven:0,bakiReceived:0});
      if(r[4]==='SALE_CREATED'){a.sales+=Number(pl.total)||0;a.count++;
        (pl.payments||[]).forEach(function(p){if(p.method==='baki')a.bakiGiven+=Number(p.amount)||0;});}
      else if(r[4]==='SALE_RETURNED')a.returns+=Number(pl.refundTotal)||0;
      else if(r[4]==='CASH_MOVEMENT')a.cashNet+=(pl.type==='in'?1:-1)*(Number(pl.amount)||0);
      else if(r[4]==='BAKI_RECEIVED')a.bakiReceived+=Number(pl.amount)||0;
    });
  });
  var rows=Object.keys(agg).sort().map(function(k){var a=agg[k];
    return[a.date,a.branchId,Math.round(a.sales*100)/100,a.count,Math.round(a.returns*100)/100,
      Math.round(a.cashNet*100)/100,Math.round(a.bakiGiven*100)/100,Math.round(a.bakiReceived*100)/100];});
  var roll=ss.getSheetByName('HQ_Rollup');
  if(roll.getLastRow()>1)roll.getRange(2,1,roll.getLastRow()-1,8).clearContent();
  bulkAppend_(roll,rows);
  if(rows.length){var t=rows.length+2;
    roll.getRange(t,1,1,8).setValues([['TOTAL','','=SUM(C2:C'+(t-1)+')','=SUM(D2:D'+(t-1)+')',
      '=SUM(E2:E'+(t-1)+')','=SUM(F2:F'+(t-1)+')','=SUM(G2:G'+(t-1)+')','=SUM(H2:H'+(t-1)+')']]);}
  return rows.length;
}
