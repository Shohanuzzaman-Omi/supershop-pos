'use strict';
/* Super Shop POS — pure logic (testable) + browser UI. Local demo system of record; Google Sheet is optional sync/mirror only. */

/* ---------- Pure logic ---------- */
function round2(n){return Math.round((Number(n)||0)*100)/100;}
function calcTotals(items,discountPct){
  items=items||[]; var pct=Math.max(0,Math.min(100,Number(discountPct)||0));
  var subtotal=0,vat=0,itemCount=0;
  items.forEach(function(it){
    var gross=(Number(it.price)||0)*(Number(it.qty)||0);
    subtotal+=gross; itemCount+=Number(it.qty)||0;
    var lineNet=gross*(1-pct/100);
    var rate=Number(it.vatRate)||0;
    vat+= rate>0 ? lineNet*rate/(100+rate) : 0; // VAT inclusive extraction
  });
  var discount=subtotal*pct/100;
  var total=subtotal-discount;
  return {subtotal:round2(subtotal),discountPct:pct,discount:round2(discount),total:round2(total),
    vat:round2(vat),netExVat:round2(total-vat),itemCount:itemCount};
}
function fefoAllocate(batches,qty){
  var sorted=(batches||[]).slice().sort(function(a,b){return String(a.expiry).localeCompare(String(b.expiry));});
  var need=Number(qty)||0,allocations=[];
  for(var i=0;i<sorted.length&&need>0;i++){
    var avail=Number(sorted[i].qty)||0; if(avail<=0)continue;
    var take=Math.min(avail,need);
    allocations.push({batchId:sorted[i].id,expiry:sorted[i].expiry,qty:take});
    need-=take;
  }
  return {allocations:allocations,shortage:need,fulfilled:need===0};
}
function applyFefoToBatches(batches,qty){
  var res=fefoAllocate(batches,qty);
  var map={}; res.allocations.forEach(function(a){map[a.batchId]=(map[a.batchId]||0)+a.qty;});
  var next=(batches||[]).map(function(b){var c=Object.assign({},b);c.qty=(Number(b.qty)||0)-(map[b.id]||0);return c;});
  return {batches:next,allocations:res.allocations,shortage:res.shortage};
}
function splitBalance(total,payments){
  var paid=(payments||[]).reduce(function(s,p){return s+(Number(p.amount)||0);},0);
  var remaining=round2((Number(total)||0)-paid);
  return {paid:round2(paid),remaining:remaining,balanced:Math.abs(remaining)<0.01,
    change:remaining<0?round2(-remaining):0,overpaid:remaining<0};
}
function checkDuplicateTxn(payments,existingTxnIds){
  var seen={}; (existingTxnIds||[]).forEach(function(id){if(id)seen[String(id).trim().toLowerCase()]=1;});
  var dups=[];
  (payments||[]).forEach(function(p){
    if(!p.txnId)return; var k=String(p.txnId).trim().toLowerCase();
    if(seen[k])dups.push(p.txnId); seen[k]=1;
  });
  return {duplicate:dups.length>0,duplicates:dups};
}
function validatePayments(total,payments,existingTxnIds){
  var errors=[]; var bal=splitBalance(total,payments);
  (payments||[]).forEach(function(p){
    if((Number(p.amount)||0)>0 && ['bkash','nagad','card'].indexOf(p.method)>=0 && !String(p.txnId||'').trim())
      errors.push(p.method+' transaction ID required');
  });
  var dup=checkDuplicateTxn(payments,existingTxnIds);
  if(dup.duplicate)errors.push('Duplicate transaction ID: '+dup.duplicates.join(', '));
  if(!bal.balanced && !bal.overpaid)errors.push('Payment short by '+bal.remaining);
  return {ok:errors.length===0,errors:errors,balance:bal};
}
function checkBakiLimit(customer,bakiAmount){
  var bal=Number(customer&&customer.balance)||0, limit=Number(customer&&customer.limit)||0;
  var amt=Number(bakiAmount)||0, next=round2(bal+amt);
  return {allowed:next<=limit,newBalance:next,overBy:round2(Math.max(0,next-limit)),
    requiresPin:next>limit,limit:limit,current:bal};
}
function calcReturn(sale,returnItems,priorReturns){
  // Sales return against the ORIGINAL invoice (Square/Lightspeed pattern):
  // refund at the price actually paid (after sale discount), qty capped at
  // sold minus already-returned, restock is an explicit per-line choice
  // (damaged/not-resalable items refund without going back on the shelf).
  var errors=[],lines=[],refundTotal=0,vatTotal=0;
  if(!sale||!sale.items)return {ok:false,errors:['Original sale not found'],lines:[],refundTotal:0,vatTotal:0};
  var already={};
  (priorReturns||[]).forEach(function(r){
    if(r.invoice!==sale.invoice)return;
    (r.items||[]).forEach(function(l){already[l.productId]=(already[l.productId]||0)+(Number(l.qty)||0);});
  });
  var disc=1-(Number(sale.discountPct)||0)/100;
  (returnItems||[]).forEach(function(ri){
    var qty=Number(ri.qty)||0; if(qty<=0)return;
    var sold=sale.items.find(function(l){return l.productId===ri.productId;});
    if(!sold){errors.push('Item not on invoice '+sale.invoice+': '+ri.productId);return;}
    var maxQty=(Number(sold.qty)||0)-(already[ri.productId]||0);
    if(qty>maxQty){errors.push('Return qty exceeds sold qty for '+(sold.nameEn||ri.productId)+' (max '+Math.max(0,maxQty)+')');return;}
    var refund=round2((Number(sold.price)||0)*qty*disc);
    var rate=Number(sold.vatRate)||0;
    var vat=rate>0?round2(refund*rate/(100+rate)):0;
    lines.push({productId:ri.productId,nameBn:sold.nameBn,nameEn:sold.nameEn,qty:qty,
      restock:ri.restock!==false,unitPrice:Number(sold.price)||0,refund:refund,vat:vat});
    refundTotal=round2(refundTotal+refund);vatTotal=round2(vatTotal+vat);
  });
  if(!lines.length&&!errors.length)errors.push('Enter a return quantity for at least one item');
  return {ok:errors.length===0,errors:errors,lines:lines,refundTotal:refundTotal,vatTotal:vatTotal};
}
function validateCashMovement(m){
  // Petty-cash / drawer movement (PharmaCloud/iBOS pattern): every taka in or
  // out of the till outside a sale needs a type, a positive amount and a reason,
  // so the shift count can be matched instead of showing a mystery shortage.
  var errors=[]; m=m||{};
  if(['in','out'].indexOf(m.type)<0)errors.push('Movement type must be in or out');
  if(!((Number(m.amount)||0)>0))errors.push('Amount must be greater than 0');
  if(!String(m.reason||'').trim())errors.push('Reason is required (e.g. rickshaw fare, bank deposit)');
  return {ok:errors.length===0,errors:errors};
}
function drawerExpected(o){
  // Expected cash in drawer at shift close. Bug fix: the old formula was
  // float + cash sales only, so cash refunds, baki cash received and petty
  // movements all showed up as unexplained variance.
  o=o||{}; var pettyIn=0,pettyOut=0;
  (o.movements||[]).forEach(function(m){
    if(m.type==='in')pettyIn+=Number(m.amount)||0;
    else if(m.type==='out')pettyOut+=Number(m.amount)||0;});
  var r={float:round2(o.float),cashSales:round2(o.cashSales),cashRefunds:round2(o.cashRefunds),
    bakiCash:round2(o.bakiCash),pettyIn:round2(pettyIn),pettyOut:round2(pettyOut),
    cashExpenses:round2(o.cashExpenses),giftCash:round2(o.giftCash),
    purchaseReturnCash:round2(o.purchaseReturnCash)};
  r.expected=round2(r.float+r.cashSales-r.cashRefunds+r.bakiCash+r.pettyIn-r.pettyOut-r.cashExpenses+r.giftCash+r.purchaseReturnCash);
  return r;
}
function quotationStockEffect(products,quoteItems){
  // Quotation must NOT change stock — return deep-copied products unchanged.
  return JSON.parse(JSON.stringify(products||[]));
}
function enqueueSale(queue,sale){
  var q=(queue||[]).slice();
  if(!sale||!sale.uuid)return q;
  if(q.some(function(s){return s.uuid===sale.uuid;}))return q; // idempotent enqueue
  q.push(sale); return q;
}
function syncQueue(queue,syncedUuids){
  var synced={}; (syncedUuids||[]).forEach(function(u){synced[u]=1;});
  var seen={},remaining=[],cleared=[];
  (queue||[]).forEach(function(s){
    if(seen[s.uuid])return; seen[s.uuid]=1; // dedupe
    if(synced[s.uuid])cleared.push(s.uuid); else remaining.push(s);
  });
  return {queue:remaining,cleared:cleared};
}
function generateUUID(){
  if(typeof crypto!=='undefined'&&crypto.randomUUID)return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(c){
    var r=Math.random()*16|0,v=c==='x'?r:(r&0x3|0x8);return v.toString(16);});
}
var EN_ONES=['','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'];
var EN_TENS=['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'];
function enBelow1000(n){var s='';if(n>=100){s+=EN_ONES[Math.floor(n/100)]+' Hundred ';n%=100;}
  if(n>=20){s+=EN_TENS[Math.floor(n/10)]+' ';n%=10;} if(n>0)s+=EN_ONES[n]+' ';return s.trim();}
function amountInWordsEn(amount){
  var n=Math.floor(Math.abs(Number(amount)||0)); if(n===0)return 'Zero Taka Only';
  var parts=[],crore=Math.floor(n/10000000);n%=10000000;
  var lakh=Math.floor(n/100000);n%=100000;var thou=Math.floor(n/1000);n%=1000;
  if(crore)parts.push(enBelow1000(crore)+' Crore');
  if(lakh)parts.push(enBelow1000(lakh)+' Lakh');
  if(thou)parts.push(enBelow1000(thou)+' Thousand');
  if(n)parts.push(enBelow1000(n));
  return parts.join(' ')+' Taka Only';
}
var BN_NUM=['শূন্য','এক','দুই','তিন','চার','পাঁচ','ছয়','সাত','আট','নয়','দশ','এগারো','বারো','তেরো','চৌদ্দ','পনেরো','ষোলো','সতেরো','আঠারো','উনিশ','বিশ','একুশ','বাইশ','তেইশ','চব্বিশ','পঁচিশ','ছাব্বিশ','সাতাশ','আটাশ','ঊনত্রিশ','ত্রিশ','একত্রিশ','বত্রিশ','তেত্রিশ','চৌত্রিশ','পঁয়ত্রিশ','ছত্রিশ','সাঁইত্রিশ','আটত্রিশ','ঊনচল্লিশ','চল্লিশ','একচল্লিশ','বিয়াল্লিশ','তেতাল্লিশ','চুয়াল্লিশ','পঁয়তাল্লিশ','ছেচল্লিশ','সাতচল্লিশ','আটচল্লিশ','ঊনপঞ্চাশ','পঞ্চাশ','একান্ন','বাহান্ন','তিপ্পান্ন','চুয়ান্ন','পঞ্চান্ন','ছাপ্পান্ন','সাতান্ন','আটান্ন','ঊনষাট','ষাট','একষট্টি','বাষট্টি','তেষট্টি','চৌষট্টি','পঁয়ষট্টি','ছেষট্টি','সাতষট্টি','আটষট্টি','ঊনসত্তর','সত্তর','একাত্তর','বাহাত্তর','তিয়াত্তর','চুয়াত্তর','পঁচাত্তর','ছিয়াত্তর','সাতাত্তর','আটাত্তর','ঊনআশি','আশি','একাশি','বিরাশি','তিরাশি','চুরাশি','পঁচাশি','ছিয়াশি','সাতাশি','আটাশি','ঊননব্বই','নব্বই','একানব্বই','বিরানব্বই','তিরানব্বই','চুরানব্বই','পঁচানব্বই','ছিয়ানব্বই','সাতানব্বই','আটানব্বই','নিরানব্বই'];
function bnBelow1000(n){var s='';if(n>=100){s+=BN_NUM[Math.floor(n/100)]+' শত ';n%=100;}if(n>0)s+=BN_NUM[n];return s.trim();}
function amountInWordsBn(amount){
  var n=Math.floor(Math.abs(Number(amount)||0)); if(n===0)return 'শূন্য টাকা মাত্র';
  var parts=[],crore=Math.floor(n/10000000);n%=10000000;
  var lakh=Math.floor(n/100000);n%=100000;var thou=Math.floor(n/1000);n%=1000;
  if(crore)parts.push(bnBelow1000(crore)+' কোটি');
  if(lakh)parts.push(BN_NUM[lakh]+' লক্ষ');
  if(thou)parts.push(BN_NUM[thou]+' হাজার');
  if(n)parts.push(bnBelow1000(n));
  return parts.join(' ')+' টাকা মাত্র';
}

/* ---------- Multi-branch event sync (BranchLedger, see ARCHITECTURE.md) ----------
   Every mutation is an append-only EVENT, never an overwrite. Each branch
   writes only its own Sheet partition (Events_<BRANCH>); HQ derives stock,
   baki and rollups by replaying events. Facts (sale/return/purchase/cash/
   transfer legs) never conflict — corrections are compensating events.
   Master data (price/product/customer) is version-checked: a stale
   baseVersion is a conflict for HQ review, never a silent overwrite. */
function sanitizeBranchId(id){
  var v=String(id||'').toUpperCase().replace(/[^A-Z0-9-]/g,'').slice(0,12).replace(/^-+|-+$/g,'');
  return v||'MAIN';
}
function branchInvoice(branchId,seq){
  // Branch+device-sequence invoice numbers cannot collide across branches
  // or devices working offline (the old INV-<timestamp> could).
  var n=String(Math.max(1,Number(seq)||1));
  while(n.length<6)n='0'+n;
  return 'INV-'+sanitizeBranchId(branchId)+'-'+n;
}
function fnv1a(str){
  var h=0x811c9dc5; str=String(str||'');
  for(var i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0;}
  return ('0000000'+h.toString(16)).slice(-8);
}
function eventChecksum(ev){
  return fnv1a([ev.eventId,ev.branchId,ev.deviceId,ev.deviceSeq,ev.type,ev.entityId,
    JSON.stringify(ev.payload||{})].join('|'));
}
function makeEvent(o){
  o=o||{};
  var ev={schemaVersion:2,eventId:o.eventId||generateUUID(),
    branchId:sanitizeBranchId(o.branchId),deviceId:String(o.deviceId||'device'),
    deviceSeq:Number(o.deviceSeq)||0,type:String(o.type||''),
    entityId:String(o.entityId||''),baseVersion:(o.baseVersion==null?null:Number(o.baseVersion)),
    actor:String(o.actor||''),occurredAt:o.occurredAt||new Date().toISOString(),
    payload:o.payload||{}};
  ev.checksum=eventChecksum(ev);
  return ev;
}
function verifyEvent(ev){
  if(!ev||!ev.eventId||!ev.type)return {ok:false,error:'missing eventId/type'};
  if(ev.checksum&&ev.checksum!==eventChecksum(ev))return {ok:false,error:'checksum mismatch'};
  return {ok:true};
}
function enqueueEvent(outbox,event){
  var q=(outbox||[]).slice();
  if(!event||!event.eventId)return q;
  if(q.some(function(e){return e.eventId===event.eventId;}))return q; // idempotent
  q.push(event); return q;
}
function applyAcks(outbox,acks){
  // Server acks each event individually. inserted/duplicate clear the outbox;
  // conflict/rejected move to a visible dead-letter (never silently dropped,
  // never blocking billing); un-acked events stay queued for retry.
  var byId={}; (acks||[]).forEach(function(a){if(a&&a.eventId)byId[a.eventId]=a;});
  var queue=[],cleared=[],deadLetter=[];
  (outbox||[]).forEach(function(ev){
    var ack=byId[ev.eventId];
    if(!ack){queue.push(ev);return;}
    if(ack.status==='inserted'||ack.status==='duplicate')cleared.push(ev.eventId);
    else deadLetter.push({event:ev,status:ack.status||'rejected',reason:ack.reason||'',at:new Date().toISOString()});
  });
  return {queue:queue,cleared:cleared,deadLetter:deadLetter};
}
function decideMasterUpdate(currentVersion,baseVersion){
  if(currentVersion==null||currentVersion===undefined)return {accept:true,conflict:false};
  if(Number(baseVersion)===Number(currentVersion))return {accept:true,conflict:false};
  return {accept:false,conflict:true,
    reason:'stale baseVersion '+baseVersion+' (server at '+currentVersion+') — rebase required'};
}
function nextBackoffMs(attempt){
  var n=Math.max(0,Number(attempt)||0);
  return Math.min(60000,1000*Math.pow(2,n)); // 1s,2s,4s,... capped 60s
}
/* Auto-sync (run 79): DEMO default OFF — the user switches it ON manually
   in Settings; the real (paid) build will always auto-sync with no toggle.
   Decision + status are pure so the rules are unit-tested; billing never
   blocks on sync, events stay in the outbox until the Sheet acks them. */
function autoSyncRetryMs(attempt){
  var n=Math.max(0,Number(attempt)||0);
  return Math.min(60000,5000*Math.pow(2,n)); // 5s,10s,20s,40s,60s cap
}
function autoSyncDecision(o){
  o=o||{};
  if(!o.enabled)return {sync:false,reason:'off'};
  if(o.inFlight)return {sync:false,reason:'in-flight'};
  if(!o.hasUrl)return {sync:false,reason:'no-url'};
  if(!(Number(o.outboxLength)>0))return {sync:false,reason:'empty'};
  if(!o.online)return {sync:false,reason:'offline'};
  var wait=Number(o.nextRetryAt||0)-Number(o.now||0);
  if(wait>0)return {sync:false,reason:'backoff',retryInMs:wait};
  return {sync:true,reason:'ready'};
}
function autoSyncStatus(o){
  o=o||{};
  var n=Math.max(0,Number(o.outboxLength)||0);
  var last=o.lastSyncAt?String(o.lastSyncAt):'';
  var retrySec=Math.ceil(Math.max(0,Number(o.retryInMs)||0)/1000);
  if(!o.enabled)return {code:'off',
    labelBn:'🔘 অটো সিঙ্ক বন্ধ (OFF) — ডেমোতে নিজে চালু করতে হয়। বন্ধ থাকলে শুধু “সিঙ্ক করুন” বোতামে পাঠাবে। বাকি '+n+'টি ইভেন্ট।',
    labelEn:'🔘 Auto-sync OFF — in the demo you switch it on manually. While OFF, only the “Sync Now” button sends. '+n+' event(s) waiting.'};
  if(o.inFlight)return {code:'syncing',
    labelBn:'🔄 অটো সিঙ্ক চালু (ON) — এখন পাঠানো হচ্ছে… বাকি '+n+'টি।',
    labelEn:'🔄 Auto-sync ON — sending now… '+n+' event(s) in outbox.'};
  if(!o.hasUrl)return {code:'no-url',
    labelBn:'🔴 অটো সিঙ্ক চালু (ON) কিন্তু সিঙ্কের ঠিকানা (URL) বসানো নেই — উপরে URL বসালেই নিজে পাঠাবে। বাকি '+n+'টি।',
    labelEn:'🔴 Auto-sync ON but no sync URL is set — add the URL above and it will send by itself. '+n+' waiting.'};
  if(n>0&&!o.online)return {code:'offline',
    labelBn:'🟠 অটো সিঙ্ক চালু (ON) — অফলাইন, '+n+'টি জমা আছে; ইন্টারনেট এলেই নিজে পাঠাবে। বিলিং চলবে স্বাভাবিকভাবে।',
    labelEn:'🟠 Auto-sync ON — offline, '+n+' event(s) queued; sends by itself when internet returns. Billing continues normally.'};
  if(n>0&&retrySec>0)return {code:'retry',
    labelBn:'🟠 অটো সিঙ্ক চালু (ON) — পাঠানো যায়নি, '+retrySec+' সেকেন্ড পরে আবার নিজে চেষ্টা করবে। বাকি '+n+'টি।',
    labelEn:'🟠 Auto-sync ON — send failed, retrying by itself in '+retrySec+'s. '+n+' event(s) waiting.'};
  if(n>0)return {code:'pending',
    labelBn:'🟢 অটো সিঙ্ক চালু (ON) — '+n+'টি পাঠানোর অপেক্ষায়, একটু পরেই নিজে পাঠাবে।',
    labelEn:'🟢 Auto-sync ON — '+n+' event(s) waiting, sending by itself shortly.'};
  return {code:'synced',
    labelBn:'🟢 অটো সিঙ্ক চালু (ON) — সব পাঠানো হয়েছে, বাকি ০টি।'+(last?' শেষ সিঙ্ক: '+last:''),
    labelEn:'🟢 Auto-sync ON — everything sent, 0 waiting.'+(last?' Last sync: '+last:'')};
}
function replayEvents(events){
  // Derive branch stock / customer baki / transfer state from the event log.
  // Idempotent: the same eventId replayed twice applies once. Stock is a sum
  // of deltas, never an absolute value pushed by a branch, so two branches
  // (or two tills) can never overwrite each other's stock.
  var seen={},stock={},baki={},salesByBranch={},transfers={},flags=[];
  var applied=0,duplicatesSkipped=0;
  function addStock(branch,productId,delta){
    if(!productId)return;
    stock[branch]=stock[branch]||{};
    stock[branch][productId]=round2((stock[branch][productId]||0)+delta);
  }
  (events||[]).forEach(function(ev){
    if(!ev||!ev.eventId)return;
    if(seen[ev.eventId]){duplicatesSkipped++;return;}
    seen[ev.eventId]=1; applied++;
    var br=sanitizeBranchId(ev.branchId),pl=ev.payload||{};
    if(ev.type==='SALE_CREATED'){
      (pl.items||[]).forEach(function(l){addStock(br,l.productId,-(Number(l.qty)||0));});
      (pl.payments||[]).forEach(function(pay){
        if(pay.method==='baki'&&pl.customerId)
          baki[pl.customerId]=round2((baki[pl.customerId]||0)+(Number(pay.amount)||0));});
      salesByBranch[br]=round2((salesByBranch[br]||0)+(Number(pl.total)||0));
    }else if(ev.type==='SALE_RETURNED'){
      (pl.items||[]).forEach(function(l){if(l.restock!==false)addStock(br,l.productId,Number(l.qty)||0);});
      if(pl.method==='baki-adjust'&&pl.customerId)
        baki[pl.customerId]=round2((baki[pl.customerId]||0)-(Number(pl.refundTotal)||0));
    }else if(ev.type==='PURCHASE_RECEIVED'){
      addStock(br,pl.productId,Number(pl.qty)||0);
    }else if(ev.type==='STOCK_ADJUSTED'){
      addStock(br,pl.productId,Number(pl.delta)||0);
    }else if(ev.type==='BAKI_RECEIVED'){
      if(pl.customerId)baki[pl.customerId]=round2((baki[pl.customerId]||0)-(Number(pl.amount)||0));
    }else if(ev.type==='TRANSFER_OUT'||ev.type==='TRANSFER_IN'){
      var leg=ev.type==='TRANSFER_OUT'?'out':'in';
      var tr=transfers[pl.transferId]||(transfers[pl.transferId]={transferId:pl.transferId,items:pl.items||[]});
      if(tr[leg]){flags.push({kind:'duplicate_transfer_leg',transferId:pl.transferId,leg:leg,eventId:ev.eventId});return;}
      tr[leg]={branchId:br,at:ev.occurredAt,eventId:ev.eventId};
      (pl.items||[]).forEach(function(l){
        addStock(br,l.productId,(leg==='out'?-1:1)*(Number(l.qty)||0));});
    }
  });
  Object.keys(transfers).forEach(function(id){
    var tr=transfers[id];
    tr.status=(tr.out&&tr.in)?'received':(tr.out?'in_transit':'orphan_in');
    if(tr.status==='orphan_in')flags.push({kind:'orphan_transfer_in',transferId:id});
  });
  Object.keys(stock).forEach(function(br){
    Object.keys(stock[br]).forEach(function(pid){
      if(stock[br][pid]<0)flags.push({kind:'negative_stock',branchId:br,productId:pid,qty:stock[br][pid]});
    });
  });
  return {stock:stock,baki:baki,salesByBranch:salesByBranch,transfers:transfers,
    flags:flags,applied:applied,duplicatesSkipped:duplicatesSkipped};
}


function quotationNumber(branchId,seq){
  var s=String(Math.max(1,Number(seq)||1));
  while(s.length<6)s='0'+s;
  return 'QTN-'+sanitizeBranchId(branchId)+'-'+s;
}
function docPaymentSummary(doc){
  // Split a saved sale into money actually received vs baki still owed, so the
  // Sales List can show Paid / Partial (baki) without re-reading the ledger.
  var paidNow=0,baki=0;
  ((doc&&doc.payments)||[]).forEach(function(p){
    if(p.method==='baki')baki+=Number(p.amount)||0; else paidNow+=Number(p.amount)||0;});
  var total=Number(doc&&doc.total)||0;
  return {total:round2(total),paidNow:round2(paidNow),baki:round2(baki),
    status:baki<=0.005?'paid':(paidNow<=0.005?'baki':'partial')};
}
function quotationStatus(q,today){
  if(!q)return 'open';
  if(q.status==='cancelled')return 'cancelled';
  if(q.status==='converted'||q.convertedInvoice)return 'converted';
  var t=today||new Date().toISOString().slice(0,10);
  if(q.validUntil&&q.validUntil<t)return 'expired';
  return 'open';
}
function searchDocuments(docs,opts){
  // One search for Sales List + Quotation List: free text hits invoice/quote
  // number, customer name/phone, item names and payment methods; plus date
  // range, status and payment-method filters. Newest first.
  opts=opts||{}; var q=String(opts.query||'').trim().toLowerCase();
  var out=(docs||[]).filter(function(d){
    if(opts.from&&String(d.date||'')<opts.from)return false;
    if(opts.to&&String(d.date||'')>opts.to)return false;
    if(opts.method&&!(d.payments||[]).some(function(p){return p.method===opts.method;}))return false;
    if(opts.status){
      var st=d.quotation?quotationStatus(d,opts.today):docPaymentSummary(d).status;
      if(st!==opts.status)return false;
    }
    if(!q)return true;
    var hay=[d.invoice,d.customerName,d.customerPhone,d.convertedInvoice,
      (d.items||[]).map(function(l){return l.nameBn+' '+l.nameEn;}).join(' '),
      (d.payments||[]).map(function(p){return p.method+' '+(p.txnId||'');}).join(' ')
    ].join(' ').toLowerCase();
    return q.split(/\s+/).every(function(w){return hay.indexOf(w)>=0;});
  });
  return out.sort(function(a,b){return String(b.at||b.date).localeCompare(String(a.at||a.date));});
}
function summarizeDocuments(docs){
  var s={count:0,total:0,vat:0,discount:0,paidNow:0,baki:0,profit:0};
  (docs||[]).forEach(function(d){
    var p=docPaymentSummary(d);
    s.count++; s.total+=Number(d.total)||0; s.vat+=Number(d.vat)||0;
    s.discount+=Number(d.discount)||0; s.paidNow+=p.paidNow; s.baki+=p.baki;
    s.profit+=Number(d.profit)||0;
  });
  ['total','vat','discount','paidNow','baki','profit'].forEach(function(k){s[k]=round2(s[k]);});
  return s;
}
function quotationConversionCheck(q,products){
  // Before a quotation becomes a sale: every line must still be in stock, and
  // price drift since the quote is reported (the quoted price is honoured).
  var lines=((q&&q.items)||[]).map(function(l){
    var p=(products||[]).find(function(x){return x.id===l.productId;});
    var stock=p?Number(p.stock)||0:0, qty=Number(l.qty)||0;
    return {productId:l.productId,nameBn:l.nameBn,nameEn:l.nameEn,qty:qty,stock:stock,
      shortage:Math.max(0,qty-stock),quotedPrice:Number(l.price)||0,
      currentPrice:p?Number(p.price)||0:null,
      priceChanged:!!p&&Math.abs((Number(p.price)||0)-(Number(l.price)||0))>0.005};
  });
  return {ok:lines.length>0&&lines.every(function(l){return l.shortage===0;}),lines:lines,
    shortages:lines.filter(function(l){return l.shortage>0;}),
    priceChanges:lines.filter(function(l){return l.priceChanged;})};
}

function normalizeBdPhone(phone){
  // Accept 01XXXXXXXXX, +8801..., 8801..., spaces/dashes; return canonical
  // 11-digit 01... form, or '' when not a valid BD mobile number.
  var d=String(phone||'').replace(/[^0-9]/g,'');
  if(d.indexOf('880')===0)d='0'+d.slice(3);
  return /^01[3-9][0-9]{8}$/.test(d)?d:'';
}
function validateCustomer(input,customers){
  // Quick-add customer rules: name + valid BD mobile required (baki needs a
  // reachable person), one customer per phone number, sane baki limit, and
  // an opening baki balance can never exceed the limit (PIN gate is in UI).
  input=input||{}; var errors=[];
  var name=String(input.name||'').trim();
  var phone=normalizeBdPhone(input.phone);
  var limit=round2(input.limit), opening=round2(input.openingBalance);
  if(name.length<2)errors.push('Customer name is required');
  if(!phone)errors.push('Enter a valid BD mobile number (01XXXXXXXXX)');
  if(!(limit>=0)||limit>10000000)errors.push('Baki limit must be between ৳0 and ৳1,00,00,000');
  if(!(opening>=0))errors.push('Opening baki cannot be negative');
  if(opening>0&&opening>limit)errors.push('Opening baki cannot exceed the baki limit');
  var duplicate=null;
  if(phone)duplicate=(customers||[]).find(function(c){return normalizeBdPhone(c.phone)===phone;})||null;
  if(duplicate)errors.push('This phone already belongs to '+duplicate.name+' — select them instead of creating a duplicate');
  return {ok:errors.length===0,errors:errors,duplicate:duplicate,
    customer:{name:name,phone:phone,address:String(input.address||'').trim(),
      limit:limit,balance:opening}};
}
function makeCustomer(input,customers,id,dateStr){
  var v=validateCustomer(input,customers);
  if(!v.ok)return v;
  var c=v.customer;
  c.id=id; c.walkIn=false; c.points=0; c.loyaltyLedger=[]; c.createdAt=dateStr||new Date().toISOString().slice(0,10);
  c.ledger=c.balance>0?[{date:c.createdAt,type:'baki',amount:c.balance,note:'Opening baki (quick add)'}]:[];
  return {ok:true,errors:[],duplicate:null,customer:c};
}

/* Auto-connected fields: every money field can be edited from any side and
   the others follow. One rounding rule (round2, poisha) everywhere. */
function discountSync(subtotal,field,value){
  var sub=Math.max(0,round2(subtotal)); var v=Number(value)||0; var pct,amount;
  if(field==='amount'){amount=Math.max(0,Math.min(sub,round2(v)));pct=sub>0?amount/sub*100:0;}
  else if(field==='total'){var tot=Math.max(0,Math.min(sub,round2(v)));amount=round2(sub-tot);pct=sub>0?amount/sub*100:0;}
  else{pct=Math.max(0,Math.min(100,v));amount=round2(sub*pct/100);}
  pct=Math.round(pct*10000)/10000;
  return {subtotal:sub,discountPct:pct,discount:round2(amount),total:round2(sub-amount)};
}
function lineSync(line,field,value,unit){
  var qty=Math.max(0,Number(line&&line.qty)||0),price=Math.max(0,Number(line&&line.price)||0);
  var v=Number(value);
  if(!isFinite(v)||v<0)return {ok:false,errors:['Value cannot be negative'],qty:qty,price:price,total:round2(qty*price)};
  if(field==='qty')qty=Math.round(v*1000)/1000;
  else if(field==='price')price=round2(v);
  else if(field==='total'){
    if(isFractionalUnit(unit)){ /* weighed goods: taka amount -> weight, rate stays */
      var qa=qtyForAmount(price,v);
      if(!qa.ok)return {ok:false,errors:qa.errors,qty:qty,price:price,total:round2(qty*price)};
      qty=qa.qty;
    }else{
      if(qty<=0)return {ok:false,errors:['Set quantity first'],qty:qty,price:price,total:0};
      price=round2(v/qty);
    }}
  return {ok:true,errors:[],qty:qty,price:price,total:round2(qty*price)};
}
function fillRemaining(total,payments,method){
  // Put whatever is still unpaid into one method (cash/bKash/Nagad/card/baki),
  // keeping amounts already entered on other methods untouched.
  var list=(payments||[]).map(function(p){return {method:p.method,amount:round2(p.amount),txnId:p.txnId||''};});
  var others=list.filter(function(p){return p.method!==method;})
    .reduce(function(a,p){return a+p.amount;},0);
  var mine=Math.max(0,round2((Number(total)||0)-others));
  var found=false;
  list=list.map(function(p){if(p.method===method){found=true;return {method:method,amount:mine,txnId:p.txnId};}return p;});
  if(!found)list.push({method:method,amount:mine,txnId:''});
  return list.filter(function(p){return p.amount>0;});
}
function purchaseSync(qty,unitCost,paid,field,value){
  qty=Math.max(0,Number(qty)||0);unitCost=Math.max(0,round2(unitCost));paid=Math.max(0,round2(paid));
  var v=Math.max(0,round2(value));var total=round2(qty*unitCost);
  if(field==='total'){total=v;if(qty>0)unitCost=round2(total/qty);total=round2(qty*unitCost);}
  else if(field==='paid')paid=Math.min(v,total);
  else if(field==='due')paid=round2(total-Math.min(v,total));
  else if(field==='qty'){qty=v;total=round2(qty*unitCost);}
  else if(field==='cost'){unitCost=v;total=round2(qty*unitCost);}
  if(paid>total)paid=total;
  return {qty:qty,unitCost:unitCost,total:total,paid:round2(paid),due:round2(total-paid)};
}

/* Shop branding logo: stored as a small raster data URL in settings (resized
   in the browser before saving, so localStorage stays light). Only raster
   types are accepted — never SVG/HTML — so the value is safe to drop into an
   <img src> in the header and on printed memo/receipt. Empty string = no
   logo anywhere (name-only branding). */
var LOGO_MAX_CHARS=350000; // ~262KB binary; well inside localStorage quota
function validateLogoDataUrl(dataUrl){
  if(!dataUrl)return {ok:true,empty:true,errors:[]};
  var s=String(dataUrl);
  if(s.length>LOGO_MAX_CHARS)return {ok:false,errors:['Logo is too large after resizing — use a simpler/smaller image']};
  if(!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s))
    return {ok:false,errors:['Logo must be a PNG, JPG, WebP or GIF image']};
  return {ok:true,empty:false,errors:[]};
}
var PRODUCT_IMAGE_MAX_CHARS=220000; // ~165KB binary per product photo
function validateProductImageDataUrl(dataUrl){
  if(!dataUrl)return {ok:true,empty:true,errors:[]};
  var s=String(dataUrl);
  if(s.length>PRODUCT_IMAGE_MAX_CHARS)return {ok:false,errors:['Product photo is too large after resizing — use a simpler/smaller image']};
  if(!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s))
    return {ok:false,errors:['Product photo must be a PNG, JPG, WebP or GIF image']};
  return {ok:true,empty:false,errors:[]};
}
function productImgHtml(p,cls){
  if(!p||!validateProductImageDataUrl(p.image).ok||!p.image)return '';
  return '<img class="'+(cls||'prod-thumb')+'" src="'+p.image+'" alt="" loading="lazy" onerror="this.remove()">';
}
function logoImgHtml(dataUrl,cls,alt){
  if(!dataUrl||!validateLogoDataUrl(dataUrl).ok)return '';
  var a=String(alt==null?'':alt).replace(/[&<>"]/g,function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});
  return '<img class="'+(cls||'shop-logo-print')+'" src="'+dataUrl+'" alt="'+a+'">';
}

/* Security / RBAC: staff login with owner / manager / cashier roles.
   Cashier sells (POS, sales/quotation list, customers/baki); manager also
   gets dashboard, inventory, purchase, reports and settings; only the owner
   manages staff accounts. PINs are stored salted+hashed, never in plain
   text. This is a client-side gate for a local-first demo — a production
   deployment must enforce the same roles server-side. */
var ROLE_SCREENS={
  owner:['dashboard','pos','inventory','purchase','history','customers','reports','settings','help'],
  manager:['dashboard','pos','inventory','purchase','history','customers','reports','settings','help'],
  cashier:['pos','history','customers','help']};
var ROLE_ACTIONS={
  owner:['sell','return','override','stock','purchase','reports','settings','users','shift','cash'],
  manager:['sell','return','override','stock','purchase','reports','settings','shift','cash'],
  cashier:['sell']};
function canAccess(role,screen){return (ROLE_SCREENS[role]||[]).indexOf(screen)>=0;}
function canDo(role,action){return (ROLE_ACTIONS[role]||[]).indexOf(action)>=0;}
function defaultScreenFor(role){return role==='cashier'?'pos':'dashboard';}
function pinHash(pin,salt){
  var s=String(salt||'')+'|'+String(pin||''),h1=0x811c9dc5,h2=0x01000193;
  for(var round=0;round<2000;round++){
    for(var i=0;i<s.length;i++){var c=s.charCodeAt(i);
      h1=Math.imul(h1^c,0x01000193)>>>0;
      h2=Math.imul(h2+c+round,0x85ebca6b)>>>0;}
    s=h1.toString(16)+':'+h2.toString(16)+':'+String(salt||'');
  }
  return ('0000000'+h1.toString(16)).slice(-8)+('0000000'+h2.toString(16)).slice(-8);
}
function makeUser(id,name,role,pin,salt){
  salt=salt||('salt-'+id);
  return {id:id,name:String(name||'').trim(),role:role,salt:salt,
    pinHash:pinHash(pin,salt),active:true,fails:0,lockedUntil:0};
}
function defaultUsers(ownerPin){
  return [makeUser('U01','Owner / মালিক','owner',ownerPin||'1234'),
          makeUser('U02','Manager / ম্যানেজার','manager','2222'),
          makeUser('U03','Cashier / ক্যাশিয়ার','cashier','1111')];
}
function validateUserInput(name,role,pin,users){
  var errors=[];
  if(String(name||'').trim().length<2)errors.push('Staff name is required');
  if(!ROLE_SCREENS[role])errors.push('Role must be owner, manager or cashier');
  if(!/^\d{4,6}$/.test(String(pin||'')))errors.push('PIN must be 4–6 digits');
  var dup=(users||[]).some(function(u){return u.active&&
    String(u.name).trim().toLowerCase()===String(name||'').trim().toLowerCase();});
  if(dup)errors.push('A staff member with this name already exists');
  return {ok:errors.length===0,errors:errors};
}
function verifyPin(user,pin){
  return !!(user&&user.active&&user.pinHash&&pinHash(pin,user.salt)===user.pinHash);
}
/* One login attempt: 5 wrong PINs lock the account for 5 minutes.
   Returns the counters the caller must persist on the user record. */
function loginAttempt(user,pin,nowMs){
  nowMs=Number(nowMs)||Date.now();
  if(!user||!user.active)return {ok:false,error:'This staff account is inactive',fails:0,lockedUntil:0};
  if((Number(user.lockedUntil)||0)>nowMs)
    return {ok:false,error:'Locked after too many wrong PINs — try again in '+
      Math.ceil((user.lockedUntil-nowMs)/60000)+' min',fails:user.fails||0,lockedUntil:user.lockedUntil};
  if(verifyPin(user,pin))return {ok:true,error:'',fails:0,lockedUntil:0};
  var fails=(Number(user.fails)||0)+1;
  if(fails>=5)return {ok:false,error:'Too many wrong PINs — locked for 5 minutes',fails:0,lockedUntil:nowMs+5*60000};
  return {ok:false,error:'Wrong PIN ('+fails+'/5)',fails:fails,lockedUntil:0};
}
/* Attempts left before the 5-minute lock, for the login shield pips.
   Display only — loginAttempt stays the single authority on lockout. */
function loginAttemptsLeft(user,nowMs){
  nowMs=Number(nowMs)||Date.now();
  if(!user||!user.active)return 0;
  if((Number(user.lockedUntil)||0)>nowMs)return 0;
  return Math.max(0,Math.min(5,5-(Number(user.fails)||0)));
}
/* Last successful sign-in for a staff member from the audit log
   (newest first). Display only — helps staff spot a sign-in that
   was not theirs. Returns ISO string or null. */
function lastLoginFor(auditLog,user){
  if(!user||!Array.isArray(auditLog))return null;
  var prefix=String(user.name||'')+' (';
  for(var i=0;i<auditLog.length;i++){var a=auditLog[i];
    if(a&&a.action==='login_ok'&&typeof a.detail==='string'
      &&a.detail.indexOf(prefix)===0&&a.at)return a.at;}
  return null;
}
/* Half-typed PIN hygiene: a PIN left sitting in the locked card is
   wiped after 30s without typing (also on window blur / tab hide),
   so it never waits in the field for the next person at the till. */
var PIN_CLEAR_MS=30000;
function pinClearDue(lastTypedMs,nowMs,timeoutMs){
  if(!lastTypedMs)return false;
  return (Number(nowMs)||0)-(Number(lastTypedMs)||0)>=(Number(timeoutMs)||PIN_CLEAR_MS);
}
function supervisorPinOk(users,pin){
  return (users||[]).some(function(u){
    return (u.role==='owner'||u.role==='manager')&&verifyPin(u,pin);});
}
function sessionExpired(lastActiveMs,nowMs,timeoutMin){
  return (Number(nowMs)||0)-(Number(lastActiveMs)||0)>(Number(timeoutMin)||15)*60000;
}
/* Session policy (run68): a cashier signs in once for an absolute
   12-hour session — no idle auto-lock inside it, manual lock still
   works, activity never extends it. Manager/owner sign in every
   time (nothing restored on reload) and keep the 15-minute idle
   auto-lock. The stored cashier record carries only userId/role/
   issuedAt/expiresAt — never a PIN or PIN hash — and is re-validated
   against the live staff list on every load, so a tampered expiry,
   a deactivated account or a role change kills it. Client-side gate
   only; production must use a server-issued session token. */
var CASHIER_SESSION_MS=12*60*60000,MANAGER_IDLE_MIN=15;
/* Run69: session fingerprint = hash of the stored PIN hash + salt.
   Never the PIN or its hash itself; if the owner resets the cashier
   PIN (new salt+hash) the fingerprint changes and any stored session
   is dead on next load — a reset really revokes the 12h session. */
function sessionFp(user){
  return user&&user.pinHash?pinHash(user.pinHash,'sess|'+(user.salt||'')):'';
}
function makeCashierSession(user,nowMs){
  if(!user||!user.active||user.role!=='cashier')return null;
  var now=Number(nowMs)||Date.now();
  var sess={v:1,userId:user.id,role:'cashier',issuedAt:now,expiresAt:now+CASHIER_SESSION_MS};
  var fp=sessionFp(user); if(fp)sess.fp=fp;
  return sess;
}
function validateCashierSession(sess,users,nowMs){
  var now=Number(nowMs)||Date.now();
  if(!sess||sess.v!==1||sess.role!=='cashier')return null;
  var issued=Number(sess.issuedAt),expires=Number(sess.expiresAt);
  if(!isFinite(issued)||!isFinite(expires))return null;
  if(expires<=issued||expires-issued>CASHIER_SESSION_MS)return null;
  if(issued>now+60000||now>=expires||now-issued>=CASHIER_SESSION_MS)return null;
  var user=(users||[]).find(function(u){return u.id===sess.userId;})||null;
  if(!user||!user.active||user.role!=='cashier')return null;
  if(sessionFp(user)!==String(sess.fp||''))return null; // PIN reset / pre-run69 record
  return {user:user,issuedAt:issued,expiresAt:expires};
}
function idleAutoLockDue(role,lastActiveMs,nowMs){
  if(role==='cashier')return false;
  return sessionExpired(lastActiveMs,nowMs,MANAGER_IDLE_MIN);
}
/* Run70: POS product pagination — at most 10 products on screen at a
   time, numbered pages below the grid (Google-style 1 2 3 4 …), so
   the cart/cash column and the page flow normally with no sticky
   panel and no small-area scrolling. Pure. */
var POS_PAGE_SIZE=10;
function paginateList(list,page,perPage){
  var per=Math.max(1,Math.floor(Number(perPage)||POS_PAGE_SIZE));
  var total=Array.isArray(list)?list.length:0;
  var pages=Math.max(1,Math.ceil(total/per));
  var cur=Math.min(pages,Math.max(1,Math.floor(Number(page)||1)));
  var start=(cur-1)*per;
  return {items:(list||[]).slice(start,start+per),page:cur,pages:pages,
    perPage:per,total:total,from:total?start+1:0,to:Math.min(total,start+per)};
}
function pageWindow(page,pages){
  var cur=Math.min(Math.max(1,Math.floor(Number(page)||1)),Math.max(1,pages||1));
  var last=Math.max(1,Math.floor(Number(pages)||1));
  if(last<=7){var all=[];for(var i=1;i<=last;i++)all.push(i);return all;}
  var keep={};[1,2,cur-1,cur,cur+1,last-1,last].forEach(function(n){
    if(n>=1&&n<=last)keep[n]=1;});
  var out=[],prev=0;
  Object.keys(keep).map(Number).sort(function(a,b){return a-b;}).forEach(function(n){
    if(prev&&n-prev>1)out.push('…');out.push(n);prev=n;});
  return out;
}


/* Backup / restore + data-layer boundary. The frontend talks only to the
   DataLayer adapter below (load/save/export/import); today it is backed by
   localStorage, tomorrow the same calls can go to a server/database with
   membership auth without touching screens. A backup is a versioned,
   checksummed JSON envelope. Secrets that must never travel in a file the
   shop may share (branch sync token, legacy plain manager PIN) are stripped
   on export; staff PINs travel only as salted hashes. */
var BACKUP_APP='supershop-pos',BACKUP_SCHEMA=1;
function backupCounts(data){data=data||{};var c={};
  ['products','customers','suppliers','sales','quotations','purchases','returns','users','outbox','transfers','coupons','purchaseOrders','supplierPayments','stockAdjustments','expenses','recurringExpenses','holds','giftCards','purchaseReturns','priceChanges','dayClosings','cheques','payrolls','staffAdvances','moneyAccounts','accountTxns','handovers'].forEach(function(k){
    c[k]=Array.isArray(data[k])?data[k].length:0;});return c;}
function makeBackup(state,meta){
  meta=meta||{};
  var data=JSON.parse(JSON.stringify(state||{}));
  if(data.settings){delete data.settings.branchToken;delete data.settings.managerPin;}
  return {app:BACKUP_APP,schemaVersion:BACKUP_SCHEMA,
    exportedAt:meta.exportedAt||new Date().toISOString(),
    branchId:(data.settings&&data.settings.branchId)||'MAIN',
    shopName:(data.settings&&data.settings.shopName)||'',
    counts:backupCounts(data),checksum:fnv1a(JSON.stringify(data)),data:data};}
function validateBackup(obj){
  var errors=[];
  if(!obj||typeof obj!=='object')return {ok:false,errors:['Backup file is not a JSON object'],counts:{}};
  if(obj.app!==BACKUP_APP)errors.push('Not a Super Shop POS backup (app mismatch)');
  if(!(Number(obj.schemaVersion)>=1&&Number(obj.schemaVersion)<=BACKUP_SCHEMA))
    errors.push('Unsupported backup schema version: '+obj.schemaVersion);
  var d=obj.data;
  if(!d||typeof d!=='object')errors.push('Backup has no data section');
  else{
    ['products','customers','users'].forEach(function(k){
      if(!Array.isArray(d[k])||!d[k].length)errors.push('Backup data.'+k+' must be a non-empty list');});
    if(!d.settings||typeof d.settings!=='object')errors.push('Backup data.settings is missing');
    if(Array.isArray(d.products))d.products.forEach(function(pr,i){
      if(!pr||!pr.id||!(Number(pr.price)>=0))errors.push('Product #'+(i+1)+' is missing id/price');});
    if(Array.isArray(d.customers))d.customers.forEach(function(c,i){
      if(!c||!c.id)errors.push('Customer #'+(i+1)+' is missing id');});
    if(Array.isArray(d.users))d.users.forEach(function(u,i){
      if(!u||!u.id||!ROLE_SCREENS[u.role]||!u.pinHash)errors.push('Staff #'+(i+1)+' is invalid (id/role/PIN hash)');});
    if(d.purchaseReturns!==undefined&&!Array.isArray(d.purchaseReturns))
      errors.push('Backup data.purchaseReturns must be a list');
    if(d.priceChanges!==undefined&&!Array.isArray(d.priceChanges))
      errors.push('Backup data.priceChanges must be a list');
    if(d.dayClosings!==undefined&&!Array.isArray(d.dayClosings))
      errors.push('Backup data.dayClosings must be a list');
    if(d.plan!==undefined&&(!d.plan||typeof d.plan!=='object'||PLAN_TIERS.indexOf(d.plan.tier)<0))
      errors.push('Backup data.plan is invalid');
    if(d.settings&&d.settings.logo&&!validateLogoDataUrl(d.settings.logo).ok)
      errors.push('Backup shop logo is invalid');
    if(obj.checksum&&obj.checksum!==fnv1a(JSON.stringify(d)))
      errors.push('Checksum mismatch — file is corrupted or was edited');
    if(!obj.checksum)errors.push('Backup checksum is missing');
  }
  return {ok:errors.length===0,errors:errors,counts:backupCounts(d),
    exportedAt:obj.exportedAt||'',branchId:obj.branchId||'',shopName:obj.shopName||''};}
function restoreBackup(obj){
  var v=validateBackup(obj); if(!v.ok)return {ok:false,errors:v.errors,state:null};
  var data=JSON.parse(JSON.stringify(obj.data));
  ['sales','quotations','purchases','returns','cashMovements','audit','outbox','deadLetter','holds','suppliers','transfers','coupons','purchaseOrders','supplierPayments','stockAdjustments','expenses','recurringExpenses','giftCards','purchaseReturns','priceChanges','dayClosings','cheques','payrolls','staffAdvances','moneyAccounts','accountTxns','handovers'].forEach(function(k){
    if(!Array.isArray(data[k]))data[k]=[];});
  data.queue=[]; // legacy queue is migrated to outbox on load, never restored raw
  if(typeof data.deviceSeq!=='number')data.deviceSeq=0;
  if(typeof data.quoteSeq!=='number')data.quoteSeq=data.quotations.length;
  if(typeof data.transferSeq!=='number')data.transferSeq=data.transfers.length;
  if(typeof data.poSeq!=='number')data.poSeq=data.purchaseOrders.length;
  if(typeof data.adjSeq!=='number')data.adjSeq=data.stockAdjustments.length;
  if(typeof data.expenseSeq!=='number')data.expenseSeq=data.expenses.length;
  if(typeof data.holdSeq!=='number')data.holdSeq=data.holds.length;
  if(typeof data.giftSeq!=='number')data.giftSeq=data.giftCards.length;
  if(typeof data.prtSeq!=='number')data.prtSeq=data.purchaseReturns.length;
  if(typeof data.priceSeq!=='number')data.priceSeq=data.priceChanges.length;
  if(typeof data.closingSeq!=='number')data.closingSeq=data.dayClosings.length;
  if(typeof data.handoverSeq!=='number')data.handoverSeq=data.handovers.length;
  (data.suppliers||[]).forEach(function(x){if(typeof x.creditBalance!=='number')x.creditBalance=0;if(!Array.isArray(x.ledger))x.ledger=[];});
  data.holds=data.holds.map(function(h,i){return migrateHold(h,i,data.settings&&data.settings.branchId);});
  if(!data.settings.expenseBudgets||typeof data.settings.expenseBudgets!=='object')data.settings.expenseBudgets={};
  data.settings=data.settings||{};
  if(!data.settings.branchId)data.settings.branchId='MAIN';
  data.settings.branchToken=''; // re-entered from HQ after restore, never from file
  if(typeof data.settings.logo!=='string'||!validateLogoDataUrl(data.settings.logo).ok)data.settings.logo='';
  if(!data.shift||typeof data.shift!=='object')data.shift={open:false,float:0,openedAt:null};
  if(!data.lang)data.lang='bn';
  return {ok:true,errors:[],state:data,counts:v.counts};}

/* Daily auto-backup snapshots (run89): one snapshot per day kept on this
   device (IndexedDB, localStorage fallback), newest SNAPSHOT_KEEP days.
   A snapshot is the same checksummed backup envelope as Export — branch
   token/plain PIN stripped — so it can be downloaded or restored exactly
   like a backup file. Pure decision/prune/meta helpers are unit-tested;
   storage + UI live with the browser code below. */
var SNAPSHOT_KEEP=7;
function snapshotDateKey(d){
  if(typeof d==='string'&&/^\d{4}-\d{2}-\d{2}/.test(d))return d.slice(0,10);
  var dt=d instanceof Date?d:new Date(d==null?Date.now():d);
  if(isNaN(dt.getTime()))return '';
  var p=function(n){return String(n).padStart(2,'0');};
  return dt.getFullYear()+'-'+p(dt.getMonth()+1)+'-'+p(dt.getDate());}
function pruneSnapshotDates(dates,keep){
  keep=Math.max(1,Number(keep)||SNAPSHOT_KEEP);
  var uniq={};(dates||[]).forEach(function(d){var k=snapshotDateKey(d);if(k)uniq[k]=1;});
  var sorted=Object.keys(uniq).sort().reverse(); // newest first
  return {keep:sorted.slice(0,keep),prune:sorted.slice(keep)};}
function dailyBackupDecision(input){
  input=input||{};var today=snapshotDateKey(input.today||new Date());
  var dates=(input.snapshotDates||[]).map(snapshotDateKey).filter(Boolean);
  var hasToday=dates.indexOf(today)>=0;
  var plan=pruneSnapshotDates(hasToday||input.force?dates.concat([today]):dates,input.keep);
  return {today:today,take:!!input.force||!hasToday,
    reason:input.force?'forced':(hasToday?'already-today':'new-day'),
    keep:plan.keep,prune:plan.prune};}
function snapshotMeta(backup,bytes){
  backup=backup||{};var c=backup.counts||{};
  return {date:snapshotDateKey(backup.exportedAt||''),exportedAt:backup.exportedAt||'',
    branchId:backup.branchId||'MAIN',shopName:backup.shopName||'',
    checksum:backup.checksum||'',bytes:Math.max(0,Number(bytes)||0),
    products:c.products||0,customers:c.customers||0,sales:c.sales||0,users:c.users||0};}

/* Data health check (run90): read-only scan of the whole shop data for
   problems an owner would otherwise find too late — duplicate barcodes,
   stock/batch mismatch, expired stock, baki over limit, duplicate
   invoices, stuck sync, stale backup. Pure: takes a state-like object,
   changes nothing, returns a 0-100 score + issue list (BN+EN, fix hint,
   screen to jump to). UI lives with the browser code below. */
function dataHealth(input,nowMs){
  input=input||{};
  var products=input.products||[],customers=input.customers||[],
      sales=input.sales||[],users=input.users||[],
      settings=input.settings||{};
  var now=(typeof nowMs==='number'&&isFinite(nowMs))?nowMs:Date.now();
  var today=snapshotDateKey(new Date(now));
  var soon=snapshotDateKey(new Date(now+30*86400000));
  var issues=[];
  function add(code,severity,count,screen,bn,en,fixBn,fixEn){
    if(count>0)issues.push({code:code,severity:severity,count:count,screen:screen,
      bn:bn,en:en,fixBn:fixBn,fixEn:fixEn});}
  add('dup-barcode','error',duplicateBarcodes(products).length,'inventory',
    'একই বারকোড দুই পণ্যে আছে — স্ক্যানে ভুল পণ্য উঠবে',
    'Same barcode on two products — scanning will pick the wrong one',
    'ইনভেন্টরিতে বারকোড ঠিক করে প্রতিটা পণ্যের আলাদা কোড দিন',
    'Fix the barcodes in Inventory so every product has its own code');
  var noPrice=0,costOver=0,negStock=0,mismatch=0,expired=0,expiring=0,
      noBarcode=0,lowStock=0;
  products.forEach(function(p){
    p=p||{};var price=Number(p.price)||0,cost=Number(p.cost)||0,
        stock=Number(p.stock)||0;
    if(!(price>0))noPrice++;
    else if(cost>price)costOver++;
    if(stock<0)negStock++;
    if(!String(p.barcode||'').trim())noBarcode++;
    if(stock>=0&&stock<=(Number(p.lowAt)>0?Number(p.lowAt):5))lowStock++;
    var batches=p.batches||[];
    if(batches.length){
      var sum=batches.reduce(function(s,b){return s+(Number(b&&b.qty)||0);},0);
      if(Math.abs(sum-stock)>0.001)mismatch++;
      var hasExp=false,hasSoon=false;
      batches.forEach(function(b){
        var exp=String((b&&b.expiry)||'').slice(0,10);
        if(!exp||!((Number(b&&b.qty)||0)>0))return;
        if(exp<today)hasExp=true;
        else if(exp<=soon)hasSoon=true;});
      if(hasExp)expired++; else if(hasSoon)expiring++;
    }});
  add('negative-stock','error',negStock,'inventory',
    'স্টক মাইনাস হয়ে আছে — হিসাবের চেয়ে বেশি বিক্রি হয়েছে',
    'Stock is negative — more was sold than the books show',
    'স্টক গুনে Stock count / adjustment দিয়ে ঠিক করুন',
    'Count the shelf and correct it with Stock count / adjustment');
  add('expired-stock','error',expired,'inventory',
    'মেয়াদ শেষ পণ্য এখনো স্টকে আছে',
    'Expired products are still in stock',
    'তাক থেকে সরিয়ে write-off করুন, কাস্টমারকে দেবেন না',
    'Remove from the shelf and write off — do not sell');
  add('batch-mismatch','warn',mismatch,'inventory',
    'স্টক আর batch-এর যোগ মিলছে না',
    'Stock does not match the sum of its batches',
    'স্টক গুনে ঠিক করুন — মেয়াদের হিসাব (FEFO) এতে নির্ভর করে',
    'Recount and correct — expiry (FEFO) selling depends on it');
  add('no-price','warn',noPrice,'inventory',
    'দাম বসানো নেই এমন পণ্য আছে',
    'Products with no selling price',
    'ইনভেন্টরিতে বিক্রির দাম বসান, নইলে বিক্রিতে ০ টাকা উঠবে',
    'Set a selling price in Inventory, or sales will ring up ৳0');
  add('cost-over-price','warn',costOver,'inventory',
    'কেনা দাম বিক্রির দামের চেয়ে বেশি — বিক্রিলেই লোকসান',
    'Cost price is above selling price — every sale loses money',
    'দাম বাড়ান অথবা কেনা দাম ঠিক আছে কিনা দেখুন',
    'Raise the price or check the cost price is right');
  add('expiring-soon','warn',expiring,'inventory',
    '৩০ দিনের মধ্যে মেয়াদ শেষ হবে এমন পণ্য আছে',
    'Products expiring within 30 days',
    'আগে বিক্রি করুন বা ছাড় দিন, যাতে মেয়াদ শেষের আগেই শেষ হয়',
    'Sell first or discount so they finish before expiry');
  var phoneSeen={},dupPhone=0,overLimit=0;
  customers.forEach(function(c){
    c=c||{};
    var ph=String(c.phone||'').replace(/\D/g,'');
    if(ph.length>11)ph=ph.slice(-11);
    if(ph){if(phoneSeen[ph])dupPhone++;phoneSeen[ph]=1;}
    var bal=Number(c.balance)||0,lim=Number(c.limit)||0;
    if(bal>lim&&bal>0)overLimit++;});
  add('dup-phone','warn',dupPhone,'customers',
    'একই মোবাইল নম্বর দুই কাস্টমারের নামে আছে',
    'Same mobile number under two customers',
    'কাস্টমার তালিকায় মিলিয়ে একটা রেখে বাকিটা ঠিক করুন',
    'Merge or correct them in the customer list');
  add('baki-over-limit','warn',overLimit,'customers',
    'বাকি সীমার বেশি বাকি হয়ে গেছে এমন কাস্টমার আছে',
    'Customers whose baki is over their limit',
    'টাকা তুলুন অথবা মালিকের সিদ্ধান্তে সীমা বাড়ান',
    'Collect payment, or raise the limit with the owner\u2019s decision');
  var invSeen={},dupInv=0;
  sales.forEach(function(s){
    var inv=String((s&&s.invoice)||'').trim();if(!inv)return;
    if(invSeen[inv])dupInv++;invSeen[inv]=1;});
  add('dup-invoice','error',dupInv,'history',
    'একই মেমো নম্বর দুইবার আছে',
    'Same memo/invoice number appears twice',
    'বিক্রির তালিকায় দেখুন — সিঙ্ক বা restore থেকে ডুপ্লিকেট হতে পারে',
    'Check the sales list — may be a sync/restore duplicate');
  add('dead-letter','error',(input.deadLetter||[]).length,'settings',
    'সিঙ্কে আটকে যাওয়া হিসাব আছে (conflict)',
    'Sync conflicts are stuck (dead-letter)',
    'সেটিংসের Sync অংশে দেখে HQ-র সঙ্গে মিলিয়ে ঠিক করুন',
    'Review in Settings → Sync and resolve with HQ');
  var outbox=(input.outbox||[]).length;
  add('outbox-stuck','warn',outbox>=50?outbox:0,'settings',
    'অনেক হিসাব সিঙ্কের অপেক্ষায় জমে আছে',
    'Many records are waiting to sync',
    'ইন্টারনেট চালু করে সিঙ্ক হতে দিন; Sheet URL ঠিক আছে কিনা দেখুন',
    'Go online and let it sync; check the Sheet URL');
  var lastBk=[settings.lastBackupAt,settings.lastSnapshotAt]
    .filter(Boolean).sort().pop()||'';
  var bh=backupHealth(lastBk,now);
  add('backup-stale',bh.status==='ok'?'info':'warn',
    bh.status==='ok'?0:1,'settings',
    bh.status==='never'?'এখনো কোনো ব্যাকআপ নেওয়া হয়নি':'ব্যাকআপ পুরনো হয়ে গেছে',
    bh.status==='never'?'No backup has been taken yet':'Backup is getting old',
    'সেটিংস → ব্যাকআপ থেকে Export নিয়ে Drive/পেনড্রাইভে রাখুন',
    'Settings → Backup → Export, keep it on Drive/pen drive');
  var owners=users.filter(function(u){return u&&u.role==='owner'&&u.active!==false;}).length;
  add('no-owner','error',users.length&&!owners?1:0,'settings',
    'সক্রিয় মালিক (Owner) অ্যাকাউন্ট নেই',
    'No active Owner account',
    'সেটিংস → Staff থেকে মালিকের অ্যাকাউন্ট ঠিক করুন',
    'Fix the owner account in Settings → Staff');
  add('low-stock','info',lowStock,'inventory',
    'স্টক কমে গেছে এমন পণ্য আছে',
    'Products running low on stock',
    'Reorder তালিকা দেখে অর্ডার করুন',
    'Check the reorder list and order');
  add('no-barcode','info',noBarcode,'inventory',
    'বারকোড নেই এমন পণ্য আছে',
    'Products without a barcode',
    'লেবেল ছাপিয়ে বারকোড বসালে বিক্রি দ্রুত হবে',
    'Print labels and add barcodes for faster billing');
  var rank={error:0,warn:1,info:2};
  issues.sort(function(a,b){return rank[a.severity]-rank[b.severity]||b.count-a.count;});
  var counts={error:0,warn:0,info:0};
  var deduct=0;
  issues.forEach(function(i){counts[i.severity]++;
    deduct+=i.severity==='error'?15:(i.severity==='warn'?7:2);});
  var score=Math.max(0,100-deduct);
  var grade=score>=90?'excellent':(score>=75?'good':(score>=50?'attention':'critical'));
  var gradeBn={excellent:'খুব ভালো',good:'ভালো',attention:'মনোযোগ দিন',critical:'জরুরি ঠিক করুন'}[grade];
  var gradeEn={excellent:'Excellent',good:'Good',attention:'Needs attention',critical:'Fix urgently'}[grade];
  return {score:score,grade:grade,gradeBn:gradeBn,gradeEn:gradeEn,
    issues:issues,counts:counts,checkedAt:today,
    totals:{products:products.length,customers:customers.length,sales:sales.length}};
}


/* Shift handover (run91): one staff hands the drawer to the next without
   closing the shop. Pure: summary reads state-like data for the shift's
   day, makeShiftHandover validates counted cash + next person (note
   required when variance is over ৳500, same bar as day-end) and returns
   the record + the continuing shift (float = counted cash). The next
   person accepts, so responsibility is never in limbo. */
var HANDOVER_VARIANCE_NOTE=500;
function handoverNumber(branchId,seq){
  var n=String(Math.max(1,Number(seq)||1)); while(n.length<6)n='0'+n;
  return 'HO-'+sanitizeBranchId(branchId)+'-'+n;}
function shiftHandoverSummary(data,nowMs){
  data=data||{}; var shift=data.shift||{};
  var openedAt=shift.openedAt||'';
  var day=String(openedAt).slice(0,10)||snapshotDateKey(nowMs==null?Date.now():nowMs);
  var sales=(data.sales||[]).filter(function(s){return s&&s.date===day;});
  var pay={cash:0,bkash:0,nagad:0,card:0,baki:0,other:0},salesTotal=0;
  sales.forEach(function(s){salesTotal+=Number(s.total)||0;
    (s.payments||[]).forEach(function(x){
      var m=String(x.method||'other').toLowerCase();
      if(!pay.hasOwnProperty(m))m='other';
      pay[m]=round2(pay[m]+(Number(x.amount)||0));});});
  var returns=(data.returns||[]).filter(function(r){return r&&r.date===day;});
  var cashRefunds=returns.filter(function(r){return r.method==='cash';})
    .reduce(function(a,r){return a+(Number(r.refundTotal)||0);},0);
  var bakiCash=0;(data.customers||[]).forEach(function(c){(c.ledger||[]).forEach(function(l){
    if(l.date===day&&l.type==='payment'&&(!l.method||l.method==='cash'))
      bakiCash+=Number(l.amount)||0;});});
  var movements=(data.cashMovements||[]).filter(function(m){return m&&m.date===day;});
  var cashExpenses=(data.expenses||[]).filter(function(x){
    return x&&x.date===day&&!x.voided&&x.method==='cash';})
    .reduce(function(a,x){return a+(Number(x.amount)||0);},0);
  var giftCash=(data.giftCards||[]).filter(function(g){
    return g&&g.issuedDate===day&&g.method==='cash';})
    .reduce(function(a,g){return a+(Number(g.amount)||0);},0);
  var prtCash=(data.purchaseReturns||[]).filter(function(r){
    return r&&r.date===day&&r.settlement==='cash';})
    .reduce(function(a,r){return a+(Number(r.refundAmount)||0);},0);
  var drawer=drawerExpected({float:shift.float,cashSales:pay.cash,
    cashRefunds:cashRefunds,bakiCash:bakiCash,movements:movements,
    cashExpenses:cashExpenses,giftCash:giftCash,purchaseReturnCash:prtCash});
  var holds=(data.holds||[]).filter(function(h){return h&&h.status!=='recalled'&&h.status!=='cancelled';});
  var lowStock=(data.products||[]).filter(function(p){
    return p&&(Number(p.stock)||0)<=(Number(p.lowAt)||0);}).length;
  return {day:day,shiftOpen:!!shift.open,openedAt:openedAt,
    openedBy:shift.openedBy||'',float:round2(shift.float),
    invoices:sales.length,salesTotal:round2(salesTotal),payments:pay,
    returns:returns.length,cashRefunds:round2(cashRefunds),
    bakiCash:round2(bakiCash),cashExpenses:round2(cashExpenses),
    drawer:drawer,expected:drawer.expected,
    holds:holds.length,lowStock:lowStock,
    outbox:(data.outbox||[]).length,deadLetter:(data.deadLetter||[]).length};}
function makeShiftHandover(data,input,seq,at){
  data=data||{}; input=input||{};
  var sum=shiftHandoverSummary(data,at?Date.parse(at):Date.now());
  var errors=[];
  if(!sum.shiftOpen)errors.push('Shift is not open — open the shift first');
  var counted=input.counted===''||input.counted==null?NaN:Number(input.counted);
  if(!isFinite(counted)||counted<0)errors.push('Counted cash is required (0 or more)');
  var toName=String(input.toName||'').trim();
  if(!toName)errors.push('Next person name is required (who takes the drawer?)');
  if(toName.length>60)errors.push('Next person name is too long (max 60 characters)');
  var note=String(input.note||'').trim();
  var variance=isFinite(counted)?round2(counted-sum.expected):0;
  if(Math.abs(variance)>HANDOVER_VARIANCE_NOTE&&!note)
    errors.push('Variance is over ৳'+HANDOVER_VARIANCE_NOTE+' — a note explaining it is required');
  if(errors.length)return {ok:false,errors:errors,record:null,newShift:null,summary:sum};
  var branchId=(data.settings&&data.settings.branchId)||'MAIN';
  var when=at||new Date().toISOString();
  var record={id:handoverNumber(branchId,seq),at:when,date:sum.day,branchId:branchId,
    fromName:String(input.fromName||sum.openedBy||'').trim(),
    fromRole:String(input.fromRole||'').trim(),toName:toName,
    openedAt:sum.openedAt,float:sum.float,invoices:sum.invoices,
    salesTotal:sum.salesTotal,payments:sum.payments,returns:sum.returns,
    expected:sum.expected,counted:round2(counted),variance:variance,
    holds:sum.holds,lowStock:sum.lowStock,outbox:sum.outbox,
    note:note,status:'pending-accept',acceptedBy:'',acceptedAt:''};
  return {ok:true,errors:[],record:record,summary:sum,
    newShift:{open:true,float:round2(counted),openedAt:when,openedBy:toName}};}
function acceptShiftHandover(record,byName,at){
  if(!record)return {ok:false,errors:['Handover not found'],record:null};
  if(record.status==='accepted')
    return {ok:false,errors:['Already accepted by '+(record.acceptedBy||'')],record:null};
  var r=JSON.parse(JSON.stringify(record));
  r.status='accepted';
  r.acceptedBy=String(byName||r.toName||'').trim();
  r.acceptedAt=at||new Date().toISOString();
  return {ok:true,errors:[],record:r};}
function handoversCsv(rows){
  var head='id,date,at,from,to,float,invoices,sales_total,expected,counted,variance,holds,low_stock,outbox,status,accepted_by,note';
  var escCsv=function(v){v=String(v==null?'':v);
    return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;};
  return [head].concat((rows||[]).map(function(r){
    return [r.id,r.date,r.at,r.fromName,r.toName,r.float,r.invoices,r.salesTotal,
      r.expected,r.counted,r.variance,r.holds,r.lowStock,r.outbox,r.status,
      r.acceptedBy,r.note].map(escCsv).join(',');})).join('\n');}

/* Owner daily summary (run93): one-glance owner dashboard text for
   WhatsApp/copy — today's sales, payment split, estimated profit,
   expenses, baki + overdue, stock alerts, holds and sync pending.
   Pure/read-only; sending stays in the user's hands (wa.me share). */
function ownerDailySummary(data,today){
  data=data||{}; today=today||new Date().toISOString().slice(0,10);
  var sales=(data.sales||[]).filter(function(s){return s&&s.date===today;});
  var pay={cash:0,bkash:0,nagad:0,card:0,baki:0,other:0},total=0,profit=0,top={};
  sales.forEach(function(s){total+=Number(s.total)||0;
    profit+=Number(s.profit)||0;
    (s.payments||[]).forEach(function(x){var m=String(x.method||'other').toLowerCase();
      if(!pay.hasOwnProperty(m))m='other';pay[m]=round2(pay[m]+(Number(x.amount)||0));});
    (s.items||[]).forEach(function(l){var n=l.nameBn||l.nameEn||l.productId||'';
      if(n)top[n]=(top[n]||0)+(Number(l.qty)||0);});});
  var returns=(data.returns||[]).filter(function(r){return r&&r.date===today;});
  var refund=returns.reduce(function(a,r){return a+(Number(r.refundTotal)||0);},0);
  var expenses=(data.expenses||[]).filter(function(x){return x&&x.date===today&&!x.voided;})
    .reduce(function(a,x){return a+(Number(x.amount)||0);},0);
  var aging=bakiAgingSummary(data.customers||[],today);
  var overdueAmt=round2((aging.buckets.d31_60||0)+(aging.buckets.d61_90||0)+(aging.buckets.d90p||0));
  var low=0,out=0,exp7=0,expired=0;
  (data.products||[]).forEach(function(p){if(!p)return;
    if((Number(p.stock)||0)<=0)out++;else if((Number(p.stock)||0)<=(Number(p.lowAt)||0))low++;
    (p.batches||[]).forEach(function(b){if(b&&b.qty>0&&b.expiry){
      var d=Math.round((Date.parse(b.expiry)-Date.parse(today))/864e5);
      if(d<0)expired++;else if(d<=7)exp7++;}});});
  var holds=(data.holds||[]).filter(function(h){return h&&h.status!=='recalled'&&h.status!=='cancelled';}).length;
  var topName='',topQty=0;Object.keys(top).forEach(function(n){if(top[n]>topQty){topQty=top[n];topName=n;}});
  var shop=(data.settings&&(data.settings.shopNameBn||data.settings.shopNameEn))||'Super Shop POS';
  var tk=function(v){return '৳'+round2(v).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});};
  var alertsBn=[],alertsEn=[];
  if(out){alertsBn.push('স্টক শেষ '+out+'টি');alertsEn.push(out+' out of stock');}
  if(low){alertsBn.push('কম স্টক '+low+'টি');alertsEn.push(low+' low stock');}
  if(expired){alertsBn.push('মেয়াদ শেষ ব্যাচ '+expired+'টি');alertsEn.push(expired+' expired batches');}
  if(exp7){alertsBn.push('৭ দিনে মেয়াদ শেষ '+exp7+'টি ব্যাচ');alertsEn.push(exp7+' batches expiring in 7 days');}
  if(holds){alertsBn.push('হোল্ড কার্ট '+holds+'টি');alertsEn.push(holds+' held carts');}
  var outbox=(data.outbox||[]).length;
  if(outbox){alertsBn.push('সিঙ্ক বাকি '+outbox+'টি');alertsEn.push(outbox+' sync pending');}
  var textBn='👑 '+shop+' — আজকের সারাংশ ('+today+')\n'+
    '🧾 বিক্রি: '+tk(total)+' ('+sales.length+'টি ইনভয়েস)\n'+
    '💵 নগদ '+tk(pay.cash)+' · bKash '+tk(pay.bkash)+' · Nagad '+tk(pay.nagad)+' · কার্ড '+tk(pay.card)+' · বাকি '+tk(pay.baki)+'\n'+
    '📈 আনুমানিক লাভ: '+tk(profit)+' · খরচ: '+tk(expenses)+(returns.length?' · ফেরত: '+tk(refund)+' ('+returns.length+'টি)':'')+'\n'+
    '👥 মোট বাকি পাওনা: '+tk(aging.total)+' ('+aging.customers+' জন) · ৩০+ দিনের পুরোনো: '+tk(overdueAmt)+'\n'+
    (topName?'🏆 আজকের সেরা পণ্য: '+topName+' ('+topQty+'টি)\n':'')+
    (alertsBn.length?'⚠️ খেয়াল করুন: '+alertsBn.join(' · '):'✅ কোনো সতর্কতা নেই');
  var textEn='👑 '+shop+' — Today summary ('+today+')\n'+
    '🧾 Sales: '+tk(total)+' ('+sales.length+' invoices)\n'+
    '💵 Cash '+tk(pay.cash)+' · bKash '+tk(pay.bkash)+' · Nagad '+tk(pay.nagad)+' · Card '+tk(pay.card)+' · Baki '+tk(pay.baki)+'\n'+
    '📈 Estimated profit: '+tk(profit)+' · Expenses: '+tk(expenses)+(returns.length?' · Returns: '+tk(refund)+' ('+returns.length+')':'')+'\n'+
    '👥 Baki receivable: '+tk(aging.total)+' ('+aging.customers+' customers) · Overdue 30+ days: '+tk(overdueAmt)+'\n'+
    (topName?'🏆 Top product today: '+topName+' ('+topQty+')\n':'')+
    (alertsEn.length?'⚠️ Attention: '+alertsEn.join(' · '):'✅ No alerts');
  return {date:today,shop:shop,invoices:sales.length,salesTotal:round2(total),
    payments:pay,profit:round2(profit),expenses:round2(expenses),
    returns:returns.length,refund:round2(refund),
    bakiTotal:aging.total,bakiCustomers:aging.customers,overdueAmt:overdueAmt,
    low:low,out:out,exp7:exp7,expired:expired,holds:holds,outbox:outbox,
    topName:topName,topQty:topQty,alertsBn:alertsBn,alertsEn:alertsEn,
    textBn:textBn,textEn:textEn,
    whatsappUrlBn:'https://wa.me/?text='+encodeURIComponent(textBn),
    whatsappUrlEn:'https://wa.me/?text='+encodeURIComponent(textEn)};}


/* WhatsApp memo per invoice (run94): ready-to-send memo text for one
   sale/quotation. Customer phone (BD mobile) goes straight to that
   chat; without a usable phone the wa.me share picker opens instead.
   Pure/read-only; sending stays in the user's hands. */
function invoiceWhatsAppMemo(sale,settings){
  sale=sale||{};settings=settings||{};
  var shopBn=settings.shopNameBn||settings.shopName||settings.shopNameEn||'Super Shop POS';
  var shopEn=settings.shopNameEn||settings.shopName||settings.shopNameBn||'Super Shop POS';
  var digits=String(sale.customerPhone||'').replace(/[^0-9]/g,'');
  if(digits.indexOf('880')===0)digits=digits.slice(3);
  if(digits.indexOf('0')===0)digits=digits.slice(1);
  var phone=/^1[3-9][0-9]{8}$/.test(digits)?'880'+digits:'';
  var tk=function(v){return '৳'+round2(v).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});};
  var pay=docPaymentSummary(sale);
  var methodBn={cash:'নগদ',bkash:'bKash',nagad:'Nagad',card:'কার্ড',baki:'বাকি'};
  var methodEn={cash:'Cash',bkash:'bKash',nagad:'Nagad',card:'Card',baki:'Baki'};
  function lines(bn){
    var out=['🧾 '+(bn?shopBn:shopEn)];
    if(settings.address)out.push(String(settings.address));
    out.push((sale.quotation?(bn?'কোটেশন: ':'Quotation: '):(bn?'ইনভয়েস: ':'Invoice: '))+(sale.invoice||'—')+
      (sale.date?' · '+sale.date:''));
    if(sale.customerName)out.push((bn?'কাস্টমার: ':'Customer: ')+sale.customerName);
    out.push('—');
    (sale.items||[]).forEach(function(l){
      var name=bn?(l.nameBn||l.nameEn||l.productId||''):(l.nameEn||l.nameBn||l.productId||'');
      out.push('• '+name+' × '+(Number(l.qty)||0)+' = '+tk((Number(l.price)||0)*(Number(l.qty)||0)));});
    out.push('—');
    if(Number(sale.subtotal))out.push((bn?'সাবটোটাল: ':'Subtotal: ')+tk(sale.subtotal));
    if(Number(sale.discount)>0)out.push((bn?'ছাড়: −':'Discount: −')+tk(sale.discount));
    if(Number(sale.vat)>0)out.push((bn?'ভ্যাট (সহ): ':'VAT (incl.): ')+tk(sale.vat));
    out.push((bn?'মোট: ':'Total: ')+tk(sale.total));
    if(sale.quotation){
      if(sale.validUntil)out.push((bn?'মেয়াদ: ':'Valid till: ')+sale.validUntil);
    }else{
      var pays=(sale.payments||[]).map(function(p){
        var m=String(p.method||'').toLowerCase();
        return ((bn?methodBn[m]:methodEn[m])||p.method)+' '+tk(p.amount);});
      if(pays.length)out.push((bn?'পরিশোধ: ':'Paid: ')+pays.join(' · '));
      if(pay.baki>0)out.push((bn?'বাকি বাকি আছে: ':'Baki still due: ')+tk(pay.baki));
      if(Number(sale.change)>0)out.push((bn?'ফেরত: ':'Change: ')+tk(sale.change));
    }
    out.push(bn?'ধন্যবাদ! আবার আসবেন।':'Thank you! Please visit again.');
    return out.join('\n');}
  var textBn=lines(true),textEn=lines(false);
  var base=phone?'https://wa.me/'+phone+'?text=':'https://wa.me/?text=';
  return {textBn:textBn,textEn:textEn,phone:phone,total:pay.total,
    paidNow:pay.paidNow,baki:pay.baki,
    whatsappUrlBn:base+encodeURIComponent(textBn),
    whatsappUrlEn:base+encodeURIComponent(textEn)};}

/* Branch stock transfer: two legs, one transferId. Out leg deducts at the
   sending branch (FEFO batches), in leg adds at the receiving branch.
   Neither leg may apply twice locally; HQ replay flags orphan/duplicate
   legs. A transfer to your own branch, or more than stock on hand, is
   refused before anything moves. */
function transferNumber(branchId,seq){
  var n=String(Math.max(1,Number(seq)||1)); while(n.length<6)n='0'+n;
  return 'TRF-'+sanitizeBranchId(branchId)+'-'+n;
}
function validateTransfer(input,products,ownBranchId,existing){
  input=input||{}; var errors=[];
  var to=sanitizeBranchId(input.toBranch),from=sanitizeBranchId(input.fromBranch||ownBranchId);
  var qty=Number(input.qty)||0;
  var prod=(products||[]).find(function(x){return x.id===input.productId;});
  if(!prod)errors.push('Product not found');
  if(!(qty>0))errors.push('Quantity must be more than 0');
  if(input.direction==='out'){
    if(to===from)errors.push('Destination branch must differ from your own branch ('+from+')');
    if(prod&&qty>(Number(prod.stock)||0))errors.push('Only '+(Number(prod.stock)||0)+' in stock — cannot transfer '+qty);
  }
  if(input.direction==='in'){
    if(!String(input.transferId||'').trim())errors.push('Transfer ID from the sending branch is required');
    var dup=(existing||[]).some(function(t){return t.transferId===String(input.transferId).trim()&&t.direction==='in'&&t.status==='received';});
    if(dup)errors.push('Transfer '+String(input.transferId).trim()+' was already received here — stock would double');
  }
  return {ok:errors.length===0,errors:errors,product:prod||null,toBranch:to,fromBranch:from,qty:qty};
}
function makeTransfer(input,products,ownBranchId,existing,seq,at){
  var v=validateTransfer(input,products,ownBranchId,existing);
  if(!v.ok)return {ok:false,errors:v.errors,transfer:null};
  var id=input.direction==='out'?transferNumber(ownBranchId,seq):String(input.transferId).trim();
  return {ok:true,errors:[],transfer:{transferId:id,direction:input.direction,
    fromBranch:input.direction==='out'?sanitizeBranchId(ownBranchId):v.fromBranch,
    toBranch:input.direction==='out'?v.toBranch:sanitizeBranchId(ownBranchId),
    items:[{productId:v.product.id,nameBn:v.product.nameBn||'',nameEn:v.product.nameEn||'',qty:v.qty,cost:Number(v.product.cost)||0}],
    status:input.direction==='out'?'in_transit':'received',
    note:String(input.note||'').trim(),at:at||new Date().toISOString()}};
}
function transferValue(t){return round2(((t&&t.items)||[]).reduce(function(s,i){return s+(Number(i.qty)||0)*(Number(i.cost)||0);},0));}


/* HQ catalog pull: master data flows HQ -> branch, stock never does.
   A row applies only when its version is newer than the local product's
   catalogVersion (stale/equal rows are skipped, never overwrite a newer
   local price). New products arrive with stock 0 and no batches — stock
   only ever moves by purchase/transfer/sale events at this branch.
   Rows with a missing id or a negative/non-numeric price are rejected. */
function mergeCatalog(products,catalog){
  var out=(products||[]).map(function(x){return Object.assign({},x);});
  var byId={},byBarcode={};
  out.forEach(function(x){byId[x.id]=x;if(x.barcode)byBarcode[String(x.barcode)]=x;});
  var added=0,updated=0,skipped=0,rejected=0;
  (catalog||[]).forEach(function(r){
    r=r||{}; var id=String(r.productId||r.id||'').trim();
    var price=Number(r.price),cost=Number(r.cost);
    if(!id||!(price>=0)||isNaN(price)||isNaN(cost)||cost<0){rejected++;return;}
    var ver=Number(r.version)||0;
    var local=byId[id]||(r.barcode?byBarcode[String(r.barcode)]:null);
    if(local){
      if(ver<=(Number(local.catalogVersion)||0)){skipped++;return;}
      local.nameBn=String(r.nameBn||local.nameBn||'');local.nameEn=String(r.nameEn||local.nameEn||'');
      if(r.barcode)local.barcode=String(r.barcode);
      if(r.category)local.category=String(r.category);
      if(r.unit)local.unit=normalizeUnit(r.unit);
      local.cost=cost;local.price=price;
      local.wholesale=Number(r.wholesale)>=0?Number(r.wholesale):local.wholesale;
      local.vatRate=Number(r.vatRate)>=0?Number(r.vatRate):local.vatRate;
      if(r.supplierId)local.supplierId=String(r.supplierId);
      if(Number(r.parLevel)>0)local.parLevel=Number(r.parLevel);
      if(Number(r.leadDays)>=0&&r.leadDays!=null)local.leadDays=Number(r.leadDays);
      if(Number(r.packSize)>0)local.packSize=Number(r.packSize);
      local.catalogVersion=ver;updated++;
    }else{
      var np={id:id,nameBn:String(r.nameBn||r.nameEn||id),nameEn:String(r.nameEn||r.nameBn||id),
        barcode:String(r.barcode||''),category:String(r.category||'অন্যান্য'),cost:cost,price:price,
        wholesale:Number(r.wholesale)>=0?Number(r.wholesale):price,
        vatRate:Number(r.vatRate)>=0?Number(r.vatRate):0,
        unit:normalizeUnit(r.unit),stock:0,lowAt:Number(r.lowAt)>0?Number(r.lowAt):5,image:'',batches:[],catalogVersion:ver,
        supplierId:String(r.supplierId||''),parLevel:Number(r.parLevel)>0?Number(r.parLevel):15,
        leadDays:(r.leadDays!=null&&Number(r.leadDays)>=0)?Number(r.leadDays):2,
        packSize:Number(r.packSize)>0?Number(r.packSize):1};
      out.push(np);byId[id]=np;if(np.barcode)byBarcode[np.barcode]=np;added++;
    }
  });
  return {products:out,added:added,updated:updated,skipped:skipped,rejected:rejected};
}
function catalogPayload(p){
  p=p||{};
  return {productId:String(p.id||p.productId||''),nameBn:String(p.nameBn||''),
    nameEn:String(p.nameEn||p.nameBn||''),barcode:String(p.barcode||''),
    category:String(p.category||''),cost:Number(p.cost)||0,price:Number(p.price)||0,
    wholesale:Number(p.wholesale)||0,vatRate:Number(p.vatRate)||0};
}
function mergeCustomers(customers,remote){
  var out=(customers||[]).map(function(x){return Object.assign({},x);});
  var byId={},byPhone={};
  out.forEach(function(x){byId[x.id]=x;if(x.phone)byPhone[String(x.phone)]=x;});
  var added=0,skipped=0,rejected=0;
  (remote||[]).forEach(function(r){
    r=r||{};var id=String(r.id||'').trim(),name=String(r.name||'').trim();
    if(!id||!name){rejected++;return;}
    if(byId[id]||(r.phone&&byPhone[String(r.phone)])){skipped++;return;}
    var c={id:id,name:name,phone:String(r.phone||''),address:String(r.address||''),
      balance:Number(r.balance)||0,limit:Number(r.limit)||0,loyaltyPoints:0};
    out.push(c);byId[id]=c;if(c.phone)byPhone[c.phone]=c;added++;
  });
  return {customers:out,added:added,skipped:skipped,rejected:rejected};
}
function pendingInbound(inbound,existingTransfers){
  var received={};
  (existingTransfers||[]).forEach(function(t){if(t.direction==='in'&&t.status==='received')received[t.transferId]=1;});
  return (inbound||[]).filter(function(t){return t&&t.transferId&&!received[t.transferId];});
}


/* Loyalty points: earn on paid amount, redeem as a capped payment method.
   Config in settings; defaults 1 pt/৳100 earn, 1 pt = ৳1, min 50, max 20% of bill. */
function loyaltyCfg(settings){
  var s=settings||{};
  return {earnPer100:Math.max(0,Number(s.loyaltyEarnPer100==null?1:s.loyaltyEarnPer100)||0),
    pointValue:Math.max(0.01,Number(s.loyaltyPointValue)||1),
    minRedeem:Math.max(0,Math.floor(Number(s.loyaltyMinRedeem==null?50:s.loyaltyMinRedeem)||0)),
    maxPct:Math.max(0,Math.min(100,Number(s.loyaltyMaxPct==null?20:s.loyaltyMaxPct)||0))};
}
function loyaltyEarn(total,redeemedAmount,settings){
  var cfg=loyaltyCfg(settings);
  var base=Math.max(0,(Number(total)||0)-(Number(redeemedAmount)||0));
  return Math.floor(base/100*cfg.earnPer100);
}
function loyaltyRedeemCheck(customer,total,points,settings){
  var cfg=loyaltyCfg(settings),pts=Math.floor(Number(points)||0),errors=[];
  var balance=Math.floor(Number(customer&&customer.points)||0);
  var amount=round2(pts*cfg.pointValue);
  var cap=round2((Number(total)||0)*cfg.maxPct/100);
  if(pts<0)errors.push('Loyalty points cannot be negative');
  if(pts>0&&(!customer||customer.walkIn))errors.push('Select a named customer for loyalty redeem');
  if(pts>0&&pts<cfg.minRedeem)errors.push('Minimum redeem '+cfg.minRedeem+' points');
  if(pts>balance)errors.push('Loyalty points only '+balance+' available');
  if(amount>cap)errors.push('Loyalty redeem max '+cfg.maxPct+'% of bill ('+cap+')');
  if(amount>(Number(total)||0))errors.push('Loyalty redeem exceeds bill total');
  return {ok:errors.length===0,errors:errors,points:pts,amount:amount,balance:balance,cap:cap,pointValue:cfg.pointValue};
}
function applyLoyalty(customer,earnPoints,redeemPoints,invoice,dateStr){
  var c=Object.assign({},customer||{});
  c.points=Math.max(0,Math.floor(Number(c.points)||0));
  c.loyaltyLedger=Array.isArray(c.loyaltyLedger)?c.loyaltyLedger.slice():[];
  var redeem=Math.max(0,Math.floor(Number(redeemPoints)||0));
  var earn=Math.max(0,Math.floor(Number(earnPoints)||0));
  if(redeem>c.points)redeem=c.points;
  if(redeem>0){c.points-=redeem;c.loyaltyLedger.push({date:dateStr,type:'redeem',points:-redeem,note:invoice||''});}
  if(earn>0){c.points+=earn;c.loyaltyLedger.push({date:dateStr,type:'earn',points:earn,note:invoice||''});}
  return c;
}

/* Coupon / promotion engine: percent or flat codes with a minimum bill,
   discount cap, validity window, total + per-customer usage limits.
   Applied on the amount after any manual discount; usage is consumed
   only by a completed sale, never by a quotation. */
function normalizeCouponCode(code){return String(code||'').trim().toUpperCase().replace(/\s+/g,'');}
function validateCouponInput(input,coupons){
  var inp=input||{},errors=[],code=normalizeCouponCode(inp.code);
  if(!/^[A-Z0-9][A-Z0-9_-]{2,23}$/.test(code))errors.push('Coupon code must be 3-24 letters/numbers (e.g. EID10)');
  if((coupons||[]).some(function(c){return normalizeCouponCode(c.code)===code;}))errors.push('Coupon code already exists: '+code);
  var type=inp.type==='flat'?'flat':'percent',value=Number(inp.value)||0;
  if(value<=0)errors.push('Coupon value must be over 0');
  if(type==='percent'&&value>100)errors.push('Percent coupon cannot exceed 100%');
  if((Number(inp.minBill)||0)<0||(Number(inp.maxDiscount)||0)<0)errors.push('Minimum bill / cap cannot be negative');
  if(inp.startDate&&inp.endDate&&String(inp.endDate)<String(inp.startDate))errors.push('End date is before start date');
  return {ok:errors.length===0,errors:errors,code:code,type:type};
}
function makeCoupon(input,coupons,id){
  var v=validateCouponInput(input,coupons); if(!v.ok)return {ok:false,errors:v.errors,coupon:null};
  var inp=input||{};
  return {ok:true,errors:[],coupon:{id:id||('CPN-'+v.code),code:v.code,type:v.type,
    value:round2(inp.value),minBill:round2(Math.max(0,Number(inp.minBill)||0)),
    maxDiscount:round2(Math.max(0,Number(inp.maxDiscount)||0)),
    startDate:inp.startDate||'',endDate:inp.endDate||'',
    usageLimit:Math.max(0,Math.floor(Number(inp.usageLimit)||0)),
    perCustomerLimit:Math.max(0,Math.floor(Number(inp.perCustomerLimit)||0)),
    active:true,usedCount:0,usage:[]}};
}
function couponCheck(coupon,baseAmount,dateStr,customerId){
  var errors=[],base=round2(Math.max(0,Number(baseAmount)||0)),today=dateStr||'';
  if(!coupon)return {ok:false,errors:['Coupon not found'],amount:0};
  if(coupon.active===false)errors.push('Coupon '+coupon.code+' is inactive');
  if(coupon.startDate&&today&&today<coupon.startDate)errors.push('Coupon starts '+coupon.startDate);
  if(coupon.endDate&&today&&today>coupon.endDate)errors.push('Coupon expired '+coupon.endDate);
  if(base<(Number(coupon.minBill)||0))errors.push('Coupon needs a bill of at least '+round2(coupon.minBill));
  var used=Math.floor(Number(coupon.usedCount)||0);
  if(coupon.usageLimit>0&&used>=coupon.usageLimit)errors.push('Coupon usage limit reached ('+coupon.usageLimit+')');
  if(coupon.perCustomerLimit>0){
    var mine=(coupon.usage||[]).filter(function(u){return customerId&&u.customerId===customerId;}).length;
    if(!customerId)errors.push('Select a named customer for this coupon');
    else if(mine>=coupon.perCustomerLimit)errors.push('This customer already used '+coupon.code+' '+mine+' time(s)');
  }
  var amount=coupon.type==='flat'?round2(coupon.value):round2(base*(Number(coupon.value)||0)/100);
  if(coupon.maxDiscount>0)amount=Math.min(amount,round2(coupon.maxDiscount));
  amount=Math.max(0,Math.min(amount,base));
  if(amount<=0&&!errors.length)errors.push('Coupon gives no discount on this bill');
  return {ok:errors.length===0,errors:errors,amount:errors.length?0:amount,code:coupon.code};
}
function applyCouponUsage(coupon,invoice,customerId,dateStr,amount){
  var c=JSON.parse(JSON.stringify(coupon||{}));
  c.usedCount=Math.floor(Number(c.usedCount)||0)+1;
  c.usage=Array.isArray(c.usage)?c.usage:[];
  c.usage.push({invoice:invoice||'',customerId:customerId||'',date:dateStr||'',amount:round2(amount)});
  return c;
}
function totalsWithCoupon(tot,couponAmount){
  var amt=Math.max(0,Math.min(round2(couponAmount),round2(tot.total)));
  var total=round2(tot.total-amt);
  var vat=tot.total>0?round2(tot.vat*total/tot.total):0;
  return Object.assign({},tot,{couponDiscount:amt,total:total,vat:vat,netExVat:round2(total-vat)});
}


/* Gift card / store credit (গিফট কার্ড): money taken today against goods
   taken later, so issuing is a LIABILITY, never sales revenue — the day-book
   books the cash/bKash in under its own head and the redemption as a
   non-cash leg, exactly like loyalty. Codes are branch-prefixed with a
   check segment so a mistyped/guessed code is obvious; partial redemption
   keeps the remainder, expiry and void are explicit, and a return can be
   refunded as store credit instead of cash. Pure: a future server validates
   the same card ledger from GIFT_CARD_* events. */
function normalizeGiftCode(code){return String(code||'').trim().toUpperCase().replace(/\s+/g,'');}
function giftExpiryDate(issuedDate,months){
  var m=Math.max(1,Math.min(36,Math.floor(Number(months)||12)));
  var parts=String(issuedDate||'').slice(0,10).split('-');
  if(parts.length!==3)return '';
  var y=+parts[0],mo=+parts[1]-1+m,d=+parts[2];
  var dt=new Date(Date.UTC(y,mo,1));
  var last=new Date(Date.UTC(dt.getUTCFullYear(),dt.getUTCMonth()+1,0)).getUTCDate();
  dt.setUTCDate(Math.min(d,last));
  return dt.toISOString().slice(0,10);}
function giftCardCode(branchId,seq,amount,dateStr){
  var n=String(Math.max(1,Number(seq)||1));while(n.length<6)n='0'+n;
  var base='GC-'+sanitizeBranchId(branchId)+'-'+n;
  var chk=fnv1a(base+'|'+round2(amount)+'|'+String(dateStr||'')).toString(16).toUpperCase();
  while(chk.length<4)chk='0'+chk;
  return base+'-'+chk.slice(0,4);}
function makeGiftCard(input,existingCards,seq,branchId,dateStr,existingTxnIds){
  input=input||{};var errors=[];
  var amount=round2(input.amount);
  var method=String(input.method||'cash').toLowerCase();
  if(['cash','bkash','nagad','card','store-credit'].indexOf(method)<0)errors.push('Gift card method must be cash, bKash, Nagad, card or store-credit');
  if(!(amount>=50))errors.push('Gift card amount must be at least 50 taka');
  if(amount>100000)errors.push('Gift card amount over 1,00,000 taka needs a bank transfer record, not a card');
  var txnId=String(input.txnId||'').trim();
  if(['bkash','nagad','card'].indexOf(method)>=0&&!txnId)errors.push(method+' transaction ID required for gift card');
  if(txnId&&checkDuplicateTxn([{method:method,amount:amount,txnId:txnId}],existingTxnIds||[]).duplicate)
    errors.push('Duplicate transaction ID: '+txnId);
  var months=input.expiryMonths==null?12:Math.floor(Number(input.expiryMonths)||0);
  if(months<1||months>36)errors.push('Expiry must be 1-36 months');
  var code=giftCardCode(branchId,seq,amount,dateStr);
  if((existingCards||[]).some(function(c){return normalizeGiftCode(c.code)===code;}))
    errors.push('Gift card code already exists: '+code);
  if(errors.length)return {ok:false,errors:errors,card:null};
  return {ok:true,errors:[],card:{id:code,code:code,branchId:sanitizeBranchId(branchId),
    amount:amount,balance:amount,method:method,txnId:txnId,
    buyer:String(input.buyer||'').trim(),recipient:String(input.recipient||'').trim(),
    phone:String(input.phone||'').trim(),note:String(input.note||'').trim(),
    customerId:String(input.customerId||''),sourceInvoice:String(input.sourceInvoice||''),
    issuedDate:String(dateStr||'').slice(0,10),expiryDate:giftExpiryDate(dateStr,months),
    expiryMonths:months,voided:false,voidReason:'',voidedAt:'',
    ledger:[{date:String(dateStr||'').slice(0,10),type:'issue',amount:amount,
      note:method==='store-credit'?'Store credit from return '+(input.sourceInvoice||''):'Issued via '+method}]}};}
function giftCardStatus(card,today){
  if(!card)return 'not-found';
  if(card.voided)return 'void';
  if((Number(card.balance)||0)<=0)return 'exhausted';
  if(card.expiryDate&&today&&String(today)>String(card.expiryDate))return 'expired';
  return (Number(card.balance)||0)<(Number(card.amount)||0)?'partial':'active';}
function findGiftCard(cards,code){
  var c=normalizeGiftCode(code);if(!c)return null;
  return (cards||[]).find(function(x){return normalizeGiftCode(x.code)===c;})||null;}
function giftRedeemCheck(card,amount,total,today){
  var amt=round2(amount),errors=[];
  if(!card)errors.push('Gift card not found — code মিলিয়ে দেখুন');
  else{
    var st=giftCardStatus(card,today);
    if(st==='void')errors.push('Gift card '+card.code+' is void');
    if(st==='expired')errors.push('Gift card '+card.code+' expired '+card.expiryDate);
    if(st==='exhausted')errors.push('Gift card '+card.code+' has no balance left');
    if(amt>(Number(card.balance)||0))errors.push('Gift card balance only '+round2(card.balance)+' — এর বেশি কাটা যাবে না');
  }
  if(!(amt>0))errors.push('Gift card amount must be more than 0');
  if(amt>(Number(total)||0))errors.push('Gift card cannot exceed the bill total (no cash back from a gift card)');
  return {ok:errors.length===0,errors:errors,amount:amt,
    balanceBefore:card?round2(card.balance):0,
    balanceAfter:card?round2((Number(card.balance)||0)-amt):0};}
function applyGiftRedeem(card,amount,invoice,dateStr){
  var c=JSON.parse(JSON.stringify(card||{}));
  var amt=Math.max(0,Math.min(round2(amount),round2(c.balance)));
  c.balance=round2((Number(c.balance)||0)-amt);
  c.ledger=Array.isArray(c.ledger)?c.ledger:[];
  if(amt>0)c.ledger.push({date:String(dateStr||'').slice(0,10),type:'redeem',amount:-amt,note:invoice||''});
  return c;}
function voidGiftCard(card,reason,at){
  var errors=[];
  if(!card)errors.push('Gift card not found');
  else if(card.voided)errors.push('Gift card already void');
  else if((Number(card.balance)||0)<=0)errors.push('Nothing to void — balance is already 0');
  if(!String(reason||'').trim())errors.push('Void reason is required (lost card, issued by mistake, refunded)');
  if(errors.length)return {ok:false,errors:errors,card:null};
  var c=JSON.parse(JSON.stringify(card));
  c.voided=true;c.voidReason=String(reason).trim();c.voidedAt=at||'';
  c.ledger=Array.isArray(c.ledger)?c.ledger:[];
  c.ledger.push({date:String(at||'').slice(0,10),type:'void',amount:-round2(c.balance),note:c.voidReason});
  return {ok:true,errors:[],card:c};}
function giftSummary(cards,today){
  var out={count:0,issued:0,redeemed:0,outstanding:0,expiredBalance:0,voidedBalance:0,
    active:0,partial:0,exhausted:0,expired:0,void:0,expiring30:0,expiring30Amount:0};
  var soon='';if(today){var d=new Date(today+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+30);soon=d.toISOString().slice(0,10);}
  (cards||[]).forEach(function(c){
    if(!c)return;out.count++;
    out.issued=round2(out.issued+(Number(c.amount)||0));
    var st=giftCardStatus(c,today);out[st]=(out[st]||0)+1;
    var bal=round2(c.balance);
    if(st==='active'||st==='partial'){out.outstanding=round2(out.outstanding+bal);
      if(soon&&c.expiryDate&&c.expiryDate>=today&&c.expiryDate<=soon){
        out.expiring30++;out.expiring30Amount=round2(out.expiring30Amount+bal);}}
    else if(st==='expired')out.expiredBalance=round2(out.expiredBalance+bal);
    else if(st==='void')out.voidedBalance=round2(out.voidedBalance+bal);
    out.redeemed=round2(out.redeemed+Math.max(0,(Number(c.amount)||0)-bal));}); // balance = unspent remainder
  return out;}
function giftCsv(cards,today){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Code','Status','Issued','Expiry','Amount','Balance','Method','Txn ID','Buyer','Recipient','Phone','Source invoice']];
  (cards||[]).forEach(function(c){rows.push([c.code,giftCardStatus(c,today),c.issuedDate,c.expiryDate,
    round2(c.amount),round2(c.balance),c.method,c.txnId||'',c.buyer||'',c.recipient||'',c.phone||'',c.sourceInvoice||'']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}

/* Purchase orders + supplier payments: order first (stock does NOT move),
   receive in full or part (stock + batch + supplier due move only then),
   pay supplier due down with txn-ID discipline like POS payments. */
function poNumber(branchId,seq){var n=String(Math.max(1,Number(seq)||1));while(n.length<6)n='0'+n;
  return 'PO-'+sanitizeBranchId(branchId)+'-'+n;}
function makePurchaseOrder(input,branchId,seq,dateStr){
  var inp=input||{},errors=[];
  if(!inp.supplierId)errors.push('Select a supplier');
  var items=(Array.isArray(inp.items)?inp.items:[]).filter(function(i){return i&&i.productId;})
    .map(function(i){return {productId:i.productId,nameBn:i.nameBn||'',nameEn:i.nameEn||'',
      qty:round3(Number(i.qty)||0),cost:round2(i.cost),receivedQty:0};});
  if(!items.length)errors.push('Add at least one product line');
  items.forEach(function(i){if(i.qty<=0)errors.push('Quantity must be over 0 for '+(i.nameEn||i.productId));
    if(i.cost<0)errors.push('Cost cannot be negative for '+(i.nameEn||i.productId));});
  var seen={};items.forEach(function(i){if(seen[i.productId])errors.push('Duplicate line for '+(i.nameEn||i.productId)+' — combine quantities');seen[i.productId]=1;});
  if(errors.length)return {ok:false,errors:errors,po:null};
  var total=round2(items.reduce(function(a,i){return a+i.qty*i.cost;},0));
  return {ok:true,errors:[],po:{id:poNumber(branchId,seq),supplierId:inp.supplierId,
    supplierName:inp.supplierName||'',items:items,total:total,receivedValue:0,
    status:'open',date:dateStr||'',expectedDate:inp.expectedDate||'',note:inp.note||'',receipts:[]}};
}
function poStatus(po){
  if(!po)return 'open'; if(po.status==='cancelled')return 'cancelled';
  var ordered=(po.items||[]).reduce(function(a,i){return a+(Number(i.qty)||0);},0);
  var received=(po.items||[]).reduce(function(a,i){return a+(Number(i.receivedQty)||0);},0);
  if(ordered>0&&received>=ordered)return 'received';
  return received>0?'partial':'open';
}
function receivePurchaseOrder(po,receipts,dateStr){
  var errors=[];
  if(!po)return {ok:false,errors:['Purchase order not found'],po:null,stockAdds:[],receivedValue:0};
  if(po.status==='cancelled')errors.push(po.id+' is cancelled');
  if(poStatus(po)==='received')errors.push(po.id+' is already fully received');
  var next=JSON.parse(JSON.stringify(po));next.receipts=Array.isArray(next.receipts)?next.receipts:[];
  var adds=[],value=0,any=false;
  (Array.isArray(receipts)?receipts:[]).forEach(function(r){
    var qty=round3(Number(r&&r.qty)||0); if(qty<=0)return; any=true;
    var line=next.items.find(function(i){return i.productId===(r&&r.productId);});
    if(!line){errors.push('Product not on '+po.id+': '+(r&&r.productId));return;}
    var remaining=line.qty-(Number(line.receivedQty)||0);
    if(qty>remaining){errors.push('Receiving '+qty+' of '+(line.nameEn||line.productId)+' exceeds remaining '+remaining);return;}
    line.receivedQty=(Number(line.receivedQty)||0)+qty;
    var v=round2(qty*line.cost);value=round2(value+v);
    adds.push({productId:line.productId,nameBn:line.nameBn,nameEn:line.nameEn,qty:qty,cost:line.cost,expiry:(r&&r.expiry)||''});
    next.receipts.push({date:dateStr||'',productId:line.productId,qty:qty,cost:line.cost,value:v,expiry:(r&&r.expiry)||''});
  });
  if(!any)errors.push('Enter a received quantity for at least one line');
  if(errors.length)return {ok:false,errors:errors,po:null,stockAdds:[],receivedValue:0};
  next.receivedValue=round2((Number(next.receivedValue)||0)+value);
  next.status=poStatus(next);
  return {ok:true,errors:[],po:next,stockAdds:adds,receivedValue:value};
}
function cancelPurchaseOrder(po){
  if(!po)return {ok:false,errors:['Purchase order not found'],po:null};
  var received=(po.items||[]).reduce(function(a,i){return a+(Number(i.receivedQty)||0);},0);
  if(received>0)return {ok:false,errors:['Cannot cancel '+po.id+': goods already received'],po:null};
  if(po.status==='cancelled')return {ok:false,errors:[po.id+' is already cancelled'],po:null};
  var next=JSON.parse(JSON.stringify(po));next.status='cancelled';
  return {ok:true,errors:[],po:next};
}
function supplierPaymentCheck(supplier,input,existingTxnIds){
  var inp=input||{},errors=[],amount=round2(inp.amount);
  var method=String(inp.method||'cash').toLowerCase(),txn=String(inp.txnId||'').trim();
  if(!supplier)errors.push('Select a supplier');
  if(amount<=0)errors.push('Payment amount must be over 0');
  if(supplier&&amount>round2(supplier.due))errors.push('Payment '+amount+' exceeds supplier due '+round2(supplier.due));
  if(['bkash','nagad','card','bank'].indexOf(method)>=0&&!txn)
    errors.push('Transaction ID required for '+method+' supplier payment');
  if(txn&&(existingTxnIds||[]).some(function(x){return String(x).toLowerCase()===txn.toLowerCase();}))
    errors.push('Duplicate transaction ID: '+txn);
  return {ok:errors.length===0,errors:errors,amount:amount,method:method,txnId:txn};
}
function applySupplierPayment(supplier,input,dateStr,existingTxnIds){
  var v=supplierPaymentCheck(supplier,input,existingTxnIds);
  if(!v.ok)return {ok:false,errors:v.errors,supplier:null,payment:null};
  var next=JSON.parse(JSON.stringify(supplier));
  next.due=round2(Math.max(0,(Number(next.due)||0)-v.amount));
  next.ledger=Array.isArray(next.ledger)?next.ledger:[];
  var payment={date:dateStr||'',supplierId:next.id,supplierName:next.name,amount:v.amount,
    method:v.method,txnId:v.txnId,note:(input&&input.note)||'',dueAfter:next.due};
  next.ledger.push({date:payment.date,type:'payment',amount:v.amount,method:v.method,txnId:v.txnId,note:payment.note});
  return {ok:true,errors:[],supplier:next,payment:payment};
}


/* Supplier purchase return / debit note (সাপ্লায়ারকে মাল ফেরত): damaged,
   expired or wrong goods go back, stock leaves FEFO, and the value is
   settled one of two ways — due_adjust (debit note: supplier due falls
   first, any excess becomes supplier creditBalance the shop can spend on
   the next purchase) or an immediate refund (cash/bKash/Nagad/bank, Txn ID
   required for the non-cash rails). Credit is never cash: applySupplierCredit
   consumes it against the next due added (direct purchase or PO receive)
   before due grows. Pure: a future server re-validates stock/due and treats
   the PRT id as the idempotency key (see BACKEND-MANUAL.md). */
/* Input VAT on purchases (ক্রয়ের VAT): unit cost is entered VAT-INCLUSIVE
   (the amount actually payable to the supplier), so input VAT is extracted
   from the total: vat = total * rate/(100+rate). Money flow (paid/due/
   credit) is unchanged; the extracted VAT is the credit claimed against
   output VAT in the P&L VAT summary. Supplier invoice/challan number is
   kept as the evidence reference. Pure. */
function inputVatCalc(totalInclVat,rate){
  var total=round2(Math.max(0,Number(totalInclVat)||0));
  var r=Number(rate); if(!isFinite(r)||r<0)r=0; if(r>100)r=100;
  var vat=r>0?round2(total*r/(100+r)):0;
  return {rate:r,totalInclVat:total,vatAmount:vat,baseExVat:round2(total-vat)};}
function purchaseInputVat(x){
  if(!x)return {tracked:false,rate:0,vatAmount:0,baseExVat:0};
  if(x.vatAmount!=null||x.vatRate!=null){
    var c=inputVatCalc((Number(x.qty)||0)*(Number(x.cost)||0),x.vatRate);
    return {tracked:true,rate:c.rate,
      vatAmount:x.vatAmount!=null?round2(x.vatAmount):c.vatAmount,
      baseExVat:c.baseExVat};}
  return {tracked:false,rate:0,vatAmount:0,baseExVat:0};}
var PURCHASE_RETURN_REASONS=[
  {id:'damaged',bn:'ক্ষতিগ্রস্ত / ভাঙা',en:'Damaged'},
  {id:'expired',bn:'মেয়াদ শেষ',en:'Expired'},
  {id:'wrong_item',bn:'ভুল পণ্য এসেছে',en:'Wrong item'},
  {id:'short_delivery',bn:'কম ডেলিভারি',en:'Short delivery'},
  {id:'quality',bn:'মান খারাপ',en:'Poor quality'},
  {id:'other',bn:'অন্যান্য',en:'Other'}];
var PURCHASE_RETURN_SETTLEMENTS=['due_adjust','cash','bkash','nagad','bank'];
function purchaseReturnNumber(branchId,seq){
  var n=String(Math.max(1,Number(seq)||1));while(n.length<6)n='0'+n;
  return 'PRT-'+sanitizeBranchId(branchId)+'-'+n;}
function purchaseReturnReasonLabel(reason){
  var r=PURCHASE_RETURN_REASONS.find(function(x){return x.id===reason;});
  return r?(r.bn+' / '+r.en):String(reason||'');}
function makePurchaseReturn(input,supplier,product,branchId,seq,dateStr){
  input=input||{};var errors=[];
  if(!supplier||!supplier.id)errors.push('Select a supplier / সাপ্লায়ার বেছে দিন');
  if(!product||!product.id)errors.push('Select a product / পণ্য বেছে দিন');
  var qty=round3(Number(input.qty)||0);
  if(!(qty>0))errors.push('Quantity must be more than 0 / পরিমাণ ০-এর বেশি হতে হবে');
  if(product&&qty>round3(Number(product.stock)||0))
    errors.push('Only '+round3(Number(product.stock)||0)+' in stock — cannot return '+qty+' / স্টকের বেশি ফেরত দেওয়া যাবে না');
  var costRaw=(input.unitCost!==undefined&&input.unitCost!==''&&input.unitCost!==null)?input.unitCost:
    ((input.cost!==undefined&&input.cost!==''&&input.cost!==null)?input.cost:null);
  var unitCost=costRaw===null?round2(product?product.cost:0):round2(costRaw);
  if(costRaw!==null&&(isNaN(Number(costRaw))||Number(costRaw)<0))
    errors.push('Unit cost cannot be negative / একক খরচ ঋণাত্মক হতে পারে না');
  var reason=String(input.reason||'').trim();
  if(!reason)errors.push('Return reason is required / ফেরতের কারণ বেছে দিন');
  else if(!PURCHASE_RETURN_REASONS.some(function(x){return x.id===reason;}))
    errors.push('Unknown return reason: '+reason);
  var vatRateRaw=(input.vatRate!==undefined&&input.vatRate!==''&&input.vatRate!==null)
    ?Number(input.vatRate):Number(product?product.vatRate:0)||0;
  if(!isFinite(vatRateRaw)||vatRateRaw<0||vatRateRaw>100)
    errors.push('VAT rate must be 0–100% / VAT হার ০–১০০% হতে হবে');
  var settlement=String(input.settlement||'due_adjust').toLowerCase();
  if(PURCHASE_RETURN_SETTLEMENTS.indexOf(settlement)<0)
    errors.push('Settlement must be due_adjust, cash, bKash, Nagad or bank');
  var txnId=String(input.txnId||'').trim();
  if(['bkash','nagad','bank'].indexOf(settlement)>=0&&!txnId)
    errors.push('Transaction ID required for '+settlement+' refund / Txn ID লাগবে');
  if(errors.length)return {ok:false,errors:errors,record:null,stockOut:0,
    dueReduced:0,creditAdded:0,refundAmount:0};
  var value=round2(qty*unitCost);
  var dueBefore=round2(supplier.due),creditBefore=round2(supplier.creditBalance);
  var dueReduced=0,creditAdded=0,refundAmount=0;
  if(settlement==='due_adjust'){
    dueReduced=round2(Math.min(value,Math.max(0,dueBefore)));
    creditAdded=round2(value-dueReduced);
  }else refundAmount=value;
  var record={id:purchaseReturnNumber(branchId,seq),branchId:sanitizeBranchId(branchId),
    date:String(dateStr||'').slice(0,10),supplierId:supplier.id,supplierName:supplier.name||'',
    productId:product.id,productName:product.nameBn||product.nameEn||'',
    nameBn:product.nameBn||'',nameEn:product.nameEn||'',unit:normalizeUnit(product.unit),
    qty:qty,unitCost:unitCost,cost:unitCost,value:value,reason:reason,
    reasonLabel:purchaseReturnReasonLabel(reason),settlement:settlement,txnId:txnId,
    note:String(input.note||'').trim(),stockOut:qty,dueReduced:dueReduced,
    creditAdded:creditAdded,refundAmount:refundAmount,
    dueBefore:dueBefore,dueAfter:round2(dueBefore-dueReduced),
    creditBefore:creditBefore,creditAfter:round2(creditBefore+creditAdded),
    vatRate:isFinite(vatRateRaw)?vatRateRaw:0,
    vatAmount:inputVatCalc(value,vatRateRaw).vatAmount};
  return {ok:true,errors:[],record:record,stockOut:qty,dueReduced:dueReduced,
    creditAdded:creditAdded,refundAmount:refundAmount};}
function applyPurchaseReturnToSupplier(supplier,record){
  if(!supplier)return null;
  var next=JSON.parse(JSON.stringify(supplier));
  if(typeof next.creditBalance!=='number')next.creditBalance=0;
  next.ledger=Array.isArray(next.ledger)?next.ledger:[];
  if(!record)return next;
  next.due=round2(Math.max(0,(Number(next.due)||0)-(Number(record.dueReduced)||0)));
  next.creditBalance=round2((Number(next.creditBalance)||0)+(Number(record.creditAdded)||0));
  next.ledger.push({date:String(record.date||'').slice(0,10),type:'purchase_return',
    amount:round2(record.value),ref:record.id,reason:record.reason||'',
    settlement:record.settlement||'',txnId:record.txnId||'',
    dueReduced:round2(record.dueReduced),creditAdded:round2(record.creditAdded),
    refundAmount:round2(record.refundAmount),note:record.note||''});
  return next;}
function applySupplierCredit(supplier,amountDue,dateStr){
  var amt=round2(Math.max(0,Number(amountDue)||0));
  if(!supplier)return {supplier:null,creditUsed:0,dueAdded:amt,amountDue:amt,
    creditAfter:0,dueAfter:amt};
  var next=JSON.parse(JSON.stringify(supplier));
  if(typeof next.creditBalance!=='number')next.creditBalance=0;
  next.ledger=Array.isArray(next.ledger)?next.ledger:[];
  var creditUsed=round2(Math.min(amt,Math.max(0,Number(next.creditBalance)||0)));
  var dueAdded=round2(amt-creditUsed);
  next.creditBalance=round2((Number(next.creditBalance)||0)-creditUsed);
  next.due=round2((Number(next.due)||0)+dueAdded);
  if(creditUsed>0)next.ledger.push({date:String(dateStr||'').slice(0,10),type:'credit_applied',amount:creditUsed,
    dueAdded:dueAdded,note:'Supplier credit used against new purchase due'});
  return {supplier:next,creditUsed:creditUsed,dueAdded:dueAdded,amountDue:amt,
    creditAfter:next.creditBalance,dueAfter:next.due};}
function summarizePurchaseReturns(records){
  var out={count:0,totalQty:0,totalValue:0,dueReduced:0,creditAdded:0,
    refundAmount:0,vatAmount:0,byReason:{},bySettlement:{}};
  (records||[]).forEach(function(r){if(!r)return;
    out.count++;out.totalQty=round3(out.totalQty+(Number(r.qty)||0));
    out.totalValue=round2(out.totalValue+(Number(r.value)||0));
    out.dueReduced=round2(out.dueReduced+(Number(r.dueReduced)||0));
    out.creditAdded=round2(out.creditAdded+(Number(r.creditAdded)||0));
    out.refundAmount=round2(out.refundAmount+(Number(r.refundAmount)||0));
    out.vatAmount=round2(out.vatAmount+(Number(r.vatAmount)||0));
    var k=r.reason||'other';
    if(!out.byReason[k])out.byReason[k]={reason:k,count:0,qty:0,value:0};
    out.byReason[k].count++;out.byReason[k].qty=round3(out.byReason[k].qty+(Number(r.qty)||0));
    out.byReason[k].value=round2(out.byReason[k].value+(Number(r.value)||0));
    var sm=r.settlement||'due_adjust';
    if(!out.bySettlement[sm])out.bySettlement[sm]={settlement:sm,count:0,value:0};
    out.bySettlement[sm].count++;
    out.bySettlement[sm].value=round2(out.bySettlement[sm].value+(Number(r.value)||0));});
  return out;}
function purchaseReturnCsv(records){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Debit note','Date','Supplier','Product','Qty','Unit','Unit cost','Value',
    'Reason','Settlement','Txn ID','Due reduced','Credit added','Refund','VAT rate %','Input VAT reversed','Note']];
  (records||[]).forEach(function(r){rows.push([r.id,r.date,r.supplierName||'',
    r.productName||r.nameBn||r.nameEn||'',round3(r.qty),r.unit||'',round2(r.unitCost),
    round2(r.value),r.reason||'',r.settlement||'',r.txnId||'',round2(r.dueReduced),
    round2(r.creditAdded),round2(r.refundAmount),r.vatRate==null?'':r.vatRate,
    r.vatAmount==null?'':round2(r.vatAmount),r.note||'']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}

/* Barcode labels: own Code 128 encoder (no external library, works
   offline) with subset B/C switching so numeric EAN-style codes stay
   narrow on small labels, plus EAN-13 check-digit helpers and internal
   barcode generation for loose/unbranded goods. A generated code is
   unique against the catalogue; printing never changes stock or price. */
var CODE128_PATTERNS=['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];
function ean13CheckDigit(digits12){
  var s=String(digits12||''); if(!/^\d{12}$/.test(s))return null;
  var sum=0; for(var i=0;i<12;i++)sum+=Number(s[i])*(i%2?3:1);
  return String((10-(sum%10))%10);
}
function isValidEan13(code){
  var s=String(code||''); return /^\d{13}$/.test(s)&&ean13CheckDigit(s.slice(0,12))===s[12];
}
function makeInternalBarcode(existingCodes,startSeq){
  var taken={}; (existingCodes||[]).forEach(function(c){taken[String(c)]=1;});
  var seq=Math.max(1,Math.floor(Number(startSeq)||1));
  for(var tries=0;tries<1000000;tries++,seq++){
    var body='880'+String(seq).padStart(9,'0');
    if(body.length>12)break;
    var code=body+ean13CheckDigit(body);
    if(!taken[code])return code;
  }
  return '';
}
function encodeCode128(text){
  var s=String(text==null?'':text);
  if(!s||s.length>48||/[^\x20-\x7E]/.test(s))
    return {ok:false,errors:['Barcode must be 1-48 printable ASCII characters'],codes:[],modules:'',checksum:null};
  var codes=[],mode=null,i=0;
  while(i<s.length){
    var run=0; while(i+run<s.length&&s[i+run]>='0'&&s[i+run]<='9')run++;
    if(run>=4||(mode===null&&run===s.length&&run>=2)){
      if(mode!=='C'){codes.push(mode===null?105:99);mode='C';}
      var pairs=Math.floor(run/2);
      for(var k=0;k<pairs;k++){codes.push(Number(s.slice(i,i+2)));i+=2;}
    }else{
      if(mode!=='B'){codes.push(mode===null?104:100);mode='B';}
      codes.push(s.charCodeAt(i)-32);i++;
    }
  }
  var sum=codes[0]; for(var j=1;j<codes.length;j++)sum+=codes[j]*j;
  var checksum=sum%103; codes.push(checksum); codes.push(106);
  var modules=codes.map(function(c){
    var pat=CODE128_PATTERNS[c],out='';
    for(var m=0;m<pat.length;m++)out+=(m%2?'0':'1').repeat(Number(pat[m]));
    return out;
  }).join('');
  return {ok:true,errors:[],codes:codes,modules:modules,checksum:checksum};
}
function barcodeSvg(text,height){
  var enc=encodeCode128(text); if(!enc.ok)return '';
  var h=Math.max(20,Number(height)||44),quiet=10,total=enc.modules.length+quiet*2;
  var rects='',x=quiet,i=0;
  while(i<enc.modules.length){
    if(enc.modules[i]==='1'){var w=1;while(i+w<enc.modules.length&&enc.modules[i+w]==='1')w++;
      rects+='<rect x="'+(x)+'" y="0" width="'+w+'" height="'+h+'"/>';x+=w;i+=w;}
    else{x++;i++;}
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+total+' '+h+'" width="100%" height="'+h+'" preserveAspectRatio="none" role="img" aria-label="barcode"><rect width="'+total+'" height="'+h+'" fill="#fff"/><g fill="#000">'+rects+'</g></svg>';
}
var LABEL_SIZES={
  roll50:{key:'roll50',label:'50 x 25 mm roll',w:50,h:25,cols:1,perPage:1,page:'50mm 25mm',margin:'1mm'},
  roll38:{key:'roll38',label:'38 x 25 mm roll',w:38,h:25,cols:1,perPage:1,page:'38mm 25mm',margin:'1mm'},
  roll60:{key:'roll60',label:'60 x 40 mm roll',w:60,h:40,cols:1,perPage:1,page:'60mm 40mm',margin:'2mm'},
  a4:{key:'a4',label:'A4 sheet 3 x 7 (63.5 x 38.1 mm)',w:63.5,h:38.1,cols:3,perPage:21,page:'A4',margin:'8mm'}
};
function labelPlan(items,sizeKey){
  var size=LABEL_SIZES[sizeKey]||LABEL_SIZES.roll50,errors=[],total=0,clean=[];
  (items||[]).forEach(function(it){
    var qty=Math.floor(Number(it&&it.qty)||0);
    if(!it||!it.productId)errors.push('Label line is missing a product');
    else if(qty<1||qty>500)errors.push('Label quantity per product must be 1-500');
    else{clean.push({productId:it.productId,qty:qty});total+=qty;}
  });
  if(!clean.length&&!errors.length)errors.push('Add at least one product label');
  if(total>1000)errors.push('Too many labels at once: '+total+' (max 1000)');
  return {ok:errors.length===0,errors:errors,items:clean,total:total,size:size,
    pages:total?Math.ceil(total/size.perPage):0};
}
/* Label wizard step 1: find products by Bangla/English name or barcode
   (exact barcode first), capped so the tap-list stays short and clear. */
function labelSearch(products,query,limit){
  var q=String(query||'').trim().toLowerCase(),cap=limit||8;
  var list=(products||[]).filter(function(p){
    if(!q)return true;
    return (String(p.nameBn||'')+' '+String(p.nameEn||'')+' '+
      String(p.barcode||'')).toLowerCase().indexOf(q)>=0;});
  list.sort(function(a,b){
    var ae=q&&String(a.barcode||'').toLowerCase()===q?0:1;
    var be=q&&String(b.barcode||'').toLowerCase()===q?0:1;
    return ae-be;});
  return list.slice(0,cap);
}
function clampLabelQty(v){
  var n=Math.floor(Number(v)||0);
  return Math.min(500,Math.max(1,n||1));
}

/* Run85 camera barcode: pure decision for a scanned code. Bangla digits
   normalise to ASCII, the same code inside the cooldown is ignored (a
   camera sees one label many times a second), unknown codes are reported
   without touching the cart. USB scanners / typing keep working as before. */
var CAMERA_SCAN_COOLDOWN_MS=1800;
function normalizeScannedCode(v){
  return String(v==null?'':v).trim().replace(/[০-৯]/g,function(d){
    return String('০১২৩৪৫৬৭৮৯'.indexOf(d));}).replace(/\s+/g,'');
}
function cameraScanDecision(products,rawCode,last,nowMs){
  var code=normalizeScannedCode(rawCode),now=Number(nowMs)||0;
  if(!code)return {action:'ignore',code:'',product:null};
  if(last&&last.code===code&&now-(Number(last.at)||0)<CAMERA_SCAN_COOLDOWN_MS)
    return {action:'duplicate',code:code,product:null};
  var hit=(products||[]).find(function(x){
    return normalizeScannedCode(x&&x.barcode)===code;})||null;
  return hit?{action:'add',code:code,product:hit}
            :{action:'unknown',code:code,product:null};
}

/* Run86 PWA: pure install decision. Already running standalone = installed;
   a captured beforeinstallprompt = one-tap install; otherwise the browser
   menu route (Add to Home screen) still works on most phones. */
function pwaInstallDecision(o){
  o=o||{};
  if(o.standalone)return {state:'installed',canInstall:false};
  if(o.hasPrompt)return {state:'ready',canInstall:true};
  if(o.swSupported===false)return {state:'unsupported',canInstall:false};
  return {state:'manual',canInstall:false};
}

/* Run87 in-app Help + PDF manual: ONE source of truth. HELP_TOPICS feeds
   the Help screen (BN/EN) and tools/build-manual-pdf.py renders the same
   topics into USER-MANUAL-BN.pdf, so the two never drift apart. Plain
   language first: what it is, then numbered steps, then one tip. */
var HELP_TOPICS=[
{id:'login',icon:'🔐',bn:'লগইন — Shop code ও PIN',en:'Login — shop code & PIN',
 purposeBn:'দোকানের কোড দিয়ে দোকান চেনা হয়, তারপর নিজের PIN দিয়ে ঢুকতে হয়।',
 purposeEn:'The shop code identifies your shop; then you sign in with your own PIN.',
 steps:[
 ['লগইন পর্দায় আপনার Shop code লিখুন (যেমন: DHK-001), তারপর ✓ Verify চাপুন।','Type your shop code on the login screen (e.g. DHK-001), then tap ✓ Verify.'],
 ['দোকানের নাম এলে বুঝবেন কোড ঠিক আছে। এবার তালিকা থেকে নিজের নাম/পদ বেছে নিন — মালিক, ম্যানেজার বা সেলসম্যান।','When the shop name appears the code is right. Now pick your name/role — Owner, Manager or Salesman.'],
 ['নিজের PIN দিন (৪–৬ সংখ্যা) এবং 🔓 ঢুকুন চাপুন। অন্যের PIN কখনো ব্যবহার করবেন না — কে কী করল তা লগে থাকে।','Enter your own PIN (4–6 digits) and tap 🔓 Sign in. Never use someone else\u2019s PIN — every action is logged.'],
 ['৫ বার ভুল PIN দিলে ৫ মিনিট লক থাকবে। সেলসম্যান একবার ঢুকলে ১২ ঘণ্টা থাকতে পারবেন; মালিক/ম্যানেজারকে প্রতিবার PIN দিতে হয়।','5 wrong PINs lock the screen for 5 minutes. A salesman stays signed in for 12 hours; owner/manager sign in every time.'],
 ['কাজ শেষে 🔒 লক করুন চাপুন, যাতে অন্য কেউ আপনার নামে কাজ করতে না পারে।','Tap 🔒 Lock when you finish, so nobody can work under your name.']],
 tipBn:'Shop code provider-এর কাছ থেকে পাবেন — লগইন পর্দায় আগে থেকে কিছু লেখা থাকে না। ডেমো আর আসল দোকানের হিসাব আলাদা থাকে।',
 tipEn:'Your shop code comes from your provider — nothing is pre-filled on the login screen. Demo and real shop accounts stay separate.',
 kw:'login shop code verify pin lock ডেমো লগইন পিন'},
{id:'sale',icon:'🧾',bn:'বিক্রি করা (POS)',en:'Making a sale (POS)',
 purposeBn:'কাস্টমারের পণ্য কার্টে তুলে টাকা নিয়ে মেমো দেওয়া — এটাই প্রতিদিনের মূল কাজ।',
 purposeEn:'Put the customer\u2019s products in the cart, take payment and give the memo — the everyday job.',
 steps:[
 ['বাঁ পাশের মেনু থেকে POS / বিক্রি খুলুন।','Open POS / Sell from the side menu.'],
 ['পণ্যের গায়ে চাপ দিন, অথবা নাম/বারকোড লিখে খুঁজুন। বারকোড লিখে Enter দিলে পণ্য সরাসরি কার্টে উঠবে।','Tap a product, or search by name/barcode. Typing a barcode and pressing Enter puts it straight in the cart.'],
 ['কার্টে পরিমাণ বাড়ান-কমান (+ / −)। দাম বদলাতে হলে দামের ঘরে লিখুন — কেনা দামের নিচে গেলে ম্যানেজারের PIN লাগবে।','Change quantity with + / − in the cart. To change a price, type in the price box — below cost price needs a manager PIN.'],
 ['ছাড় দিতে চাইলে ডিসকাউন্ট % বা টাকার ঘরে লিখুন; বাকি হিসাব নিজে মিলে যাবে।','For a discount, type the % or the taka amount; the rest recalculates itself.'],
 ['কাস্টমারের নাম থাকলে বেছে নিন (বাকির জন্য নাম লাগবেই)। নতুন কাস্টমার হলে "+ নতুন কাস্টমার" চাপুন — কার্ট নষ্ট হবে না।','Pick the customer if named (baki needs a name). For a new customer tap "+ New customer" — the cart stays safe.'],
 ['চেকআউট / পেমেন্ট চাপুন। নগদ, bKash, Nagad, কার্ড, বাকি — ভাগ করে দেওয়া যায়। bKash/Nagad/কার্ডে Txn ID লিখতে হবে।','Tap Checkout / Pay. Split across cash, bKash, Nagad, card and baki if needed. bKash/Nagad/card need the Txn ID.'],
 ['কাস্টমার কত টাকা দিলেন লিখলে ফেরত কত দিতে হবে নিজে দেখাবে। তারপর বিক্রি সম্পূর্ণ করুন ও মেমো ছাপুন।','Type how much the customer handed over and the change shows itself. Then complete the sale and print the memo.']],
 tipBn:'কাস্টমার মাঝপথে অন্য কিছু আনতে গেলে Hold চাপুন — কার্ট রেখে পরের কাস্টমারকে বিক্রি করা যাবে, পরে Recall করে ফেরত আনা যাবে।',
 tipEn:'If the customer goes to fetch something, tap Hold — serve the next customer, then Recall the held cart.',
 kw:'sale pos cart checkout payment discount hold বিক্রি কার্ট পেমেন্ট ছাড়'},
{id:'barcode',icon:'📷',bn:'বারকোড ও ক্যামেরা স্ক্যান',en:'Barcode & camera scan',
 purposeBn:'পণ্যের গায়ের দাগ-দাগ কোড পড়ে ঝটপট কার্টে তোলা।',
 purposeEn:'Read the striped code on a product to add it to the cart instantly.',
 steps:[
 ['USB বারকোড স্ক্যানার থাকলে: POS পর্দায় থাকা অবস্থায় পণ্যের বারকোড স্ক্যান করুন — পণ্য নিজে কার্টে উঠবে।','With a USB scanner: scan the product barcode while on the POS screen — it lands in the cart by itself.'],
 ['ফোনের ক্যামেরা দিয়ে: POS-এর উপরে 📷 ক্যামেরা স্ক্যান চাপুন। অনুমতি চাইলে Allow দিন।','With the phone camera: tap 📷 Camera scan at the top of POS. Tap Allow if asked.'],
 ['ক্যামেরা বারকোডের দিকে ধরুন। পড়া হলেই পণ্য কার্টে উঠবে ও ফোন হালকা কাঁপবে। একটার পর একটা স্ক্যান করা যায়।','Point the camera at the barcode. When read, the product enters the cart and the phone vibrates. Keep scanning one after another.'],
 ['একই পণ্যের আরেক পিস নিতে একটু অপেক্ষা করে আবার স্ক্যান করুন (ভুল করে দুইবার ওঠা ঠেকাতে)। শেষে হয়ে গেছে চাপুন।','For a second piece of the same product, wait a moment and scan again (this prevents accidental doubles). Tap Done at the end.'],
 ['ক্যামেরা না চললে বারকোডের সংখ্যা লিখে Enter দিন (F2 চাপলেও হবে)।','If the camera does not work, type the barcode numbers and press Enter (or press F2).']],
 tipBn:'পণ্যের গায়ে বারকোড না থাকলে ইনভেন্টরি থেকে নিজের বারকোড লেবেল বানিয়ে ছাপিয়ে লাগিয়ে নিন।',
 tipEn:'If a product has no barcode, make and print your own barcode label from Inventory and stick it on.',
 kw:'barcode camera scan usb label বারকোড স্ক্যান ক্যামেরা লেবেল'},
{id:'product-add',icon:'➕',bn:'নতুন পণ্য যোগ করা',en:'Adding a new product',
 purposeBn:'দোকানে নতুন পণ্য এলে নাম, দাম ও স্টক দিয়ে তালিকায় তোলা।',
 purposeEn:'When a new product arrives, add its name, price and stock to the list.',
 steps:[
 ['ইনভেন্টরি খুলুন, তারপর ➕ নতুন পণ্য বাটন চাপুন।','Open Inventory, then tap the ➕ New product button.'],
 ['পণ্যের বাংলা নাম ও English নাম লিখুন। ক্যাটাগরি বেছে নিন (যেমন: চাল ও ডাল)।','Type the Bangla and English names. Pick a category (e.g. Rice & lentils).'],
 ['কেনা দাম (cost) ও বিক্রির দাম (price) লিখুন। পাইকারি দাম থাকলে তাও দিন।','Enter the cost price and selling price. Add the wholesale price if you have one.'],
 ['বারকোড থাকলে লিখুন বা স্ক্যান করুন; না থাকলে খালি রাখুন — অ্যাপ নিজে একটা বারকোড বানিয়ে দেবে।','Type or scan the barcode if there is one; leave it blank and the app makes one for you.'],
 ['এখন কত পিস আছে (স্টক) ও মেয়াদ শেষের তারিখ দিন। ছবি দিতে চাইলে 📷 ছবি বেছে নিন।','Enter how many pieces you have now (stock) and the expiry date. Add a photo with 📷 if you like.'],
 ['সেভ করুন। পণ্যটা POS পর্দায় দেখা যাবে, বিক্রি করা যাবে।','Save. The product appears on the POS screen, ready to sell.']],
 tipBn:'স্টক কমে গেলে সতর্কতা পেতে "কম স্টক সীমা" (lowAt) বসিয়ে রাখুন — যেমন ৫ পিসের নিচে গেলেই জানাবে।',
 tipEn:'Set the low-stock limit (lowAt), e.g. 5 pieces, so you get warned before running out.',
 kw:'product add new price cost photo পণ্য যোগ দাম ছবি'},
{id:'import',icon:'📥',bn:'Excel/CSV থেকে সব পণ্য তোলা',en:'Importing all products from Excel/CSV',
 purposeBn:'নতুন দোকানের শত শত পণ্য একবারে তোলার সহজ উপায়।',
 purposeEn:'The easy way to bring in hundreds of products at once for a new shop.',
 steps:[
 ['ইনভেন্টরি → 📥 Excel/CSV থেকে পণ্য তুলুন খুলুন।','Open Inventory → 📥 Import products from Excel/CSV.'],
 ['আগে নমুনা ফাইল (template) ডাউনলোড করে দেখুন কোন ঘরে কী লিখতে হয়। নাম ও বিক্রির দাম বাধ্যতামূলক, বাকি ঐচ্ছিক।','First download the template to see which column needs what. Name and selling price are required, the rest optional.'],
 ['আপনার Excel (.xlsx) বা CSV ফাইল বেছে নিন, অথবা Excel থেকে copy করে বাক্সে paste করুন।','Choose your Excel (.xlsx) or CSV file, or copy from Excel and paste into the box.'],
 ['👁 Preview দেখুন চাপুন। কোনটা নতুন, কোনটা আপডেট, কোনটায় ভুল — সব দেখাবে। এই পর্যন্ত কিছুই বদলায়নি।','Tap 👁 Preview. It shows what is new, what updates and what has errors. Nothing has changed yet.'],
 ['ভুল লাইন ঠিক করে আবার Preview করুন। সব ঠিক থাকলে Apply চাপুন।','Fix any error rows and Preview again. When all is well, tap Apply.'],
 ['বারকোড মিলে গেলে আগের পণ্যের দাম/তথ্য আপডেট হবে, স্টক বদলাবে না — স্টক যোগ করতে চাইলে সেই mode বেছে নিন।','A matching barcode updates the existing product\u2019s price/info, not its stock — choose the add-stock mode if you want stock added.']],
 tipBn:'প্রথমবার অল্প কয়েকটা পণ্য দিয়ে পরীক্ষা করুন, তারপর পুরো তালিকা তুলুন।',
 tipEn:'Test with a few products first, then import the full list.',
 kw:'import excel csv template upload পণ্য তোলা ফাইল'},
{id:'stock',icon:'📦',bn:'স্টক দেখা ও মেলানো',en:'Viewing & checking stock',
 purposeBn:'কোন পণ্য কত আছে, কোনটা কম, কোনটার মেয়াদ শেষের পথে — এক নজরে।',
 purposeEn:'How much of each product you have, what is low, what expires soon — at a glance.',
 steps:[
 ['ইনভেন্টরি → 📦 স্টক দেখুন খুলুন।','Open Inventory → 📦 View stock.'],
 ['উপরের 🔎 বাক্সে নাম, বারকোড বা ক্যাটাগরি লিখলেই তালিকা ছোট হয়ে আসবে।','Type a name, barcode or category in the 🔎 box and the list narrows instantly.'],
 ['বাটন দিয়ে ছাঁকুন: সব / কম স্টক / মেয়াদ শেষের পথে / স্টক শেষ।','Filter with the buttons: All / Low stock / Expiring soon / Out of stock.'],
 ['উপরে সারাংশে দেখবেন মোট কত পণ্য, স্টকের কেনা মূল্য ও বিক্রির মূল্য কত।','The summary on top shows total products and the stock value at cost and at selling price.'],
 ['দোকানে গুনে মিল না পেলে স্টক গণনা/বাদ থেকে ঠিক করুন — কারণ লিখতে হবে, হিসাব লগে থাকবে।','If the physical count differs, correct it under Stock count/write-off — a reason is required and it stays in the log.'],
 ['নতুন মাল এলে ক্রয় (Purchase) থেকে তুলুন — স্টক ও মেয়াদসহ batch নিজে যোগ হবে।','When new goods arrive, enter them under Purchase — stock and expiry batch are added for you.']],
 tipBn:'মেয়াদ আগে শেষ হবে এমন batch থেকেই আগে বিক্রি হয় (FEFO) — তাই মেয়াদ তারিখ ঠিকমতো দিন।',
 tipEn:'The batch expiring first sells first (FEFO) — so always enter expiry dates correctly.',
 kw:'stock inventory low expiry count fefo স্টক কম মেয়াদ গণনা'},
{id:'baki',icon:'👥',bn:'কাস্টমার ও বাকি',en:'Customers & baki (due)',
 purposeBn:'কে কত বাকি নিয়েছে, কত বাকি আছে, টাকা এলে জমা দেওয়া।',
 purposeEn:'Who owes how much, what is still due, and recording repayments.',
 steps:[
 ['বাকি বিক্রির সময় POS-এ কাস্টমারের নাম বেছে নিন — নাম ছাড়া বাকি দেওয়া যায় না।','During a baki sale, pick the customer\u2019s name in POS — baki needs a name.'],
 ['চেকআউটে বাকির ঘরে যত টাকা বাকি থাকবে তা লিখুন। বাকি সীমা (limit) পার হলে ম্যানেজারের PIN লাগবে।','At checkout, type the amount staying as baki. Crossing the baki limit needs a manager PIN.'],
 ['কার কত বাকি দেখতে কাস্টমার / বাকি পর্দা খুলুন। প্রত্যেকের পাশে মোট বাকি ও সীমা দেখাবে।','Open Customers / Baki to see who owes what, with each person\u2019s total and limit.'],
 ['কাস্টমার টাকা ফেরত দিলে তার নামের পাশে টাকা জমা নিন চাপুন, পরিমাণ ও মাধ্যম (নগদ/bKash) দিন।','When a customer repays, tap Receive payment beside their name and enter amount and method (cash/bKash).'],
 ['কাস্টমারকে হিসাব দেখাতে চাইলে তার Statement ছাপুন — কবে কত বাকি, কবে কত জমা, সব থাকবে।','Print the customer\u2019s Statement to show the full history — every baki and every repayment.']],
 tipBn:'একই মোবাইল নম্বরে দুই কাস্টমার হবে না — নম্বর দিয়েই কাস্টমার খুঁজে পাওয়া সহজ।',
 tipEn:'One mobile number means one customer — searching by number finds them fast.',
 kw:'baki due customer credit limit statement বাকি কাস্টমার জমা'},
{id:'reports',icon:'📊',bn:'রিপোর্ট — কোনটা কী, কখন দেখবেন',en:'Reports — what each one is, when to look',
 purposeBn:'রিপোর্ট অনেক, কিন্তু ভয় নেই: প্রথমে বড় বাটনে দল বাছুন, তারপর ভিতরের বাটনে একটি রিপোর্ট খুলুন। প্রতিটির নিচে সহজ ভাষায় লেখা আছে এটা কী দেখায়।',
 purposeEn:'There are many reports, but no fear: first pick a group from the big buttons, then open one report inside. Each says in plain words what it shows.',
 steps:[
 ['📅 দৈনিক / 🗓️ মাসিক রিপোর্ট: এক দিন বা এক মাসের বিক্রি, পেমেন্ট ভাগ, খরচ ও লাভ এক A4 পাতায়। প্রতিদিন রাতে ও মাস শেষে ছাপুন।','📅 Daily / 🗓️ Monthly report: one day or one month of sales, payment split, expenses and profit on one A4 page. Print nightly and at month-end.'],
 ['💰 টাকা-পয়সা ও অ্যাকাউন্ট: ব্যাংক/bKash/Nagad-এ কত টাকা আছে, জমা-তোলা, চেকের তারিখ, দিনের হিসাব খাতা (day-book)। টাকা কোথায় আছে জানতে এখানে আসুন।','💰 Money & accounts: how much sits in bank/bKash/Nagad, deposits, cheque dates and the day-book. Come here to know where your money is.'],
 ['📈 লাভ-ক্ষতি: বিক্রি থেকে কেনা দাম ও খরচ বাদ দিয়ে আসল লাভ কত। এখানেই ব্যালান্স শিট (দোকানের সম্পদ বনাম দেনা) ও মূসক (VAT) হিসাব থাকে। মাসে একবার মালিকের দেখা উচিত।','📈 Profit: real profit after cost and expenses. Balance sheet (assets vs debts) and VAT (Mushak) live here too. The owner should check monthly.'],
 ['📊 বিক্রি বিশ্লেষণ: কোন পণ্য বেশি চলে, কোন সময়ে ভিড় হয়, কোন শাখা এগিয়ে। কোন পণ্য বেশি কিনবেন বুঝতে এটা দেখুন।','📊 Sales analysis: which products move, which hours are busy, which branch leads. Use it to decide what to buy more of.'],
 ['🧾 খরচ ও বেতন: ভাড়া, বিল, কর্মীর বেতন ও অগ্রিম। খরচ কোথায় যাচ্ছে জানতে মাসে একবার দেখুন।','🧾 Expenses & payroll: rent, bills, staff salary and advances. Check monthly to see where money goes.'],
 ['🌙 দিন শেষ ও সম্পদ: দিন বন্ধ করা, কম স্টক, বাকির বয়স (কার বাকি কত দিনের পুরনো), দোকানের সম্পদ ও অডিট লগ (কে কখন কী করল)।','🌙 Day-end & assets: closing the day, low stock, baki ageing (how old each due is), shop assets and the audit log (who did what, when).'],
 ['কোনো রিপোর্টের CSV বাটন চাপলে Excel-এ খোলার মতো ফাইল নামবে। ছাপার বাটনে A4/PDF হবে।','The CSV button on any report downloads an Excel-ready file. Print buttons make A4/PDF.']],
 tipBn:'সব রিপোর্ট একসঙ্গে দেখতে চাইলে দলের ভিতরে "📚 সব রিপোর্ট একসঙ্গে" চাপুন। কোনো রিপোর্ট বাদ যায়নি — শুধু গুছিয়ে রাখা হয়েছে।',
 tipEn:'To see everything at once, tap "📚 All reports together" inside a group. Nothing was removed — only organised.',
 kw:'reports profit balance sheet vat mushak ageing audit রিপোর্ট লাভ ব্যালান্স মূসক অডিট'},
{id:'day-end',icon:'🌙',bn:'দিন শেষের কাজ',en:'End-of-day routine',
 purposeBn:'দোকান বন্ধের আগে ৫ মিনিটের কাজ — কালকের হিসাব পরিষ্কার থাকবে।',
 purposeEn:'Five minutes before closing — tomorrow\u2019s accounts stay clean.',
 steps:[
 ['ক্যাশ ড্রয়ার গুনুন। শিফট বন্ধের সময় গোনা টাকা বসান — হিসাবের সঙ্গে মিলল কিনা অ্যাপ দেখিয়ে দেবে।','Count the cash drawer. Enter the counted cash when closing the shift — the app shows if it matches.'],
 ['রিপোর্ট → 📅 দৈনিক রিপোর্ট ছাপুন বা PDF সেভ করুন। আজকের বিক্রি, বাকি ও খরচ এক পাতায় থাকবে।','Reports → print the 📅 Daily report or save the PDF. Today\u2019s sales, baki and expenses on one page.'],
 ['কম স্টক ও মেয়াদ শেষের পথে তালিকা দেখে কালকের কেনার তালিকা বানান।','Check low stock and expiring lists and make tomorrow\u2019s buying list.'],
 ['দিন বন্ধ (day closing) করুন — এরপর ওই তারিখের হিসাব বদলাতে গেলে কারণ ও ম্যানেজার PIN লাগবে।','Close the day — after that, changing that date needs a reason and a manager PIN.'],
 ['🔒 লক করে যান।','🔒 Lock before you leave.']],
 tipBn:'টাকা না মিললে ভয় পাবেন না — পার্থক্যটা লিখে রাখুন, অডিট লগে কারণ খুঁজে পাওয়া যাবে।',
 tipEn:'If cash does not match, do not panic — note the difference; the audit log helps find why.',
 kw:'day end closing shift cash drawer দিন শেষ শিফট বন্ধ'},
{id:'sync',icon:'🔄',bn:'সিঙ্ক — হিসাব উপরে পাঠানো',en:'Sync — sending accounts up',
 purposeBn:'বিক্রি-স্টকের হিসাব Google Sheet-এ পাঠানো, যাতে মালিক দূর থেকে দেখতে পারেন ও অন্য শাখা মিলতে পারে।',
 purposeEn:'Sends sales and stock to the Google Sheet so the owner can see from anywhere and branches stay in step.',
 steps:[
 ['ইন্টারনেট না থাকলেও বিক্রি চলবে — হিসাব ফোনেই জমা থাকে, পরে নিজে পাঠিয়ে দেয়।','Sales work without internet — records wait on the device and send themselves later.'],
 ['আসল (পেইড) দোকানে অটো সিঙ্ক সবসময় চালু থাকে, কিছু চাপতে হয় না।','In a real (paid) shop auto-sync is always on; nothing to press.'],
 ['ডেমোতে অটো সিঙ্ক বন্ধ থাকে — সেটিংস থেকে নিজে চালু করতে হয়।','In the demo auto-sync is OFF — switch it on yourself in Settings.'],
 ['উপরে "কিউতে" সংখ্যা দেখলে বুঝবেন কত হিসাব পাঠানো বাকি। ইন্টারনেট এলে নিজে যাবে; চাইলে Sync Now চাপুন।','The "queued" number on top shows how many records are waiting. They go when internet returns; or tap Sync Now.'],
 ['অন্য শাখার নতুন পণ্য/কাস্টমার আনতে Pull চাপুন। আপনার বাকির হিসাব কখনো উপরে থেকে বদলে যাবে না।','Tap Pull to bring new products/customers from other branches. Your local baki is never overwritten from above.']],
 tipBn:'সিঙ্ক ব্যর্থ হলে অ্যাপ নিজে আবার চেষ্টা করে (কিছুক্ষণ পরপর)। বিক্রি থামানোর দরকার নেই।',
 tipEn:'If sync fails the app retries by itself. Never stop selling for sync.',
 kw:'sync online offline queue pull sheet সিঙ্ক অফলাইন কিউ'},
{id:'membership',icon:'💎',bn:'মেম্বারশিপ ও মেয়াদ শেষ হলে',en:'Membership & when it expires',
 purposeBn:'মাসিক প্যাকেজের মেয়াদ শেষ হলে কী হবে, আগে থেকে জানা থাকলে দুশ্চিন্তা নেই।',
 purposeEn:'Know in advance what happens when the monthly package expires — no surprises.',
 steps:[
 ['মেয়াদের শেষ দিন পর্যন্ত সব স্বাভাবিক চলবে।','Everything works normally up to and including the expiry day.'],
 ['মেয়াদ শেষের পর ৭ দিন শুধু দেখা যাবে (read-only): হিসাব দেখা, ছাপা ও রপ্তানি চলবে, কিন্তু নতুন বিক্রি/সেটিং বদল হবে না। উপরে সতর্কবার্তা দেখাবে।','For 7 days after expiry it is read-only: viewing, printing and exporting work, but new sales/settings changes do not. A banner warns you.'],
 ['৭ দিন পার হলে বা সাবস্ক্রিপশন বন্ধ থাকলে লগইন হবে না। তখন রিনিউ করতে provider-এর সঙ্গে যোগাযোগ করুন।','After those 7 days, or if suspended, login stops. Contact your provider to renew.'],
 ['রিনিউ আগেভাগে করলে বাকি দিন নষ্ট হয় না — নতুন মেয়াদ শেষ তারিখের পর থেকে যোগ হয়।','Renewing early loses nothing — the new period adds after the current expiry date.'],
 ['আপনার সব হিসাব আপনারই: সেটিংস থেকে যেকোনো সময় পুরো হিসাব রপ্তানি (export) করে নিতে পারবেন, PIN ছাড়া।','Your data is yours: export everything from Settings at any time, with no PINs inside the file.']],
 tipBn:'মেয়াদ শেষের আগেই রিনিউ করুন, তাহলে একদিনও বিক্রি আটকাবে না।',
 tipEn:'Renew before expiry and not a single day of selling is lost.',
 kw:'membership expiry grace renew subscription read-only মেম্বারশিপ মেয়াদ রিনিউ'},
{id:'print',icon:'🖨️',bn:'মেমো ও লেবেল ছাপানো',en:'Printing memos & labels',
 purposeBn:'কাস্টমারকে মেমো দেওয়া আর পণ্যের গায়ে দামের লেবেল লাগানো।',
 purposeEn:'Giving the customer a memo and putting price labels on products.',
 steps:[
 ['বিক্রির পর ছাপার বাটন আসবে: ছোট প্রিন্টার হলে 58mm, বড় হলে 80mm, কাগজে চাইলে A4।','After a sale, print buttons appear: 58mm for small printers, 80mm for wider ones, A4 for paper.'],
 ['আগের বিক্রির মেমো আবার ছাপতে বিক্রি / কোটেশন তালিকা থেকে সেই বিক্রি খুলুন।','To reprint an old memo, open that sale in the Sales / Quotations list.'],
 ['দামের লেবেল: ইনভেন্টরি → বারকোড লেবেল ছাপান। পণ্য বাছুন, কয়টা লেবেল, কোন মাপ — ধাপে ধাপে দেখাবে, শেষে ছাপুন।','Price labels: Inventory → Print barcode labels. Pick product, quantity and size — it guides you step by step, then print.'],
 ['ছাপার জানালা না এলে ব্রাউজারের popup অনুমতি দিন (Allow)।','If the print window does not appear, allow popups in the browser.'],
 ['কাগজ ছাড়া মেমো পাঠাতে বিক্রির পর বা বিক্রি তালিকার বিবরণে 💬 WhatsApp মেমো চাপুন — কাস্টমারের নম্বর থাকলে সরাসরি তার চ্যাটে, না থাকলে কাকে পাঠাবেন বেছে নিতে হবে। পাঠানো আপনার হাতে।','To send a paperless memo, tap 💬 WhatsApp memo after a sale or in the sale detail — with a customer number it opens their chat, otherwise you pick who receives it. Sending stays in your hands.']],
 tipBn:'সেটিংসে দোকানের নাম, ঠিকানা ও লোগো বসালে মেমোতে নিজে নিজে আসবে।',
 tipEn:'Set your shop name, address and logo in Settings and they appear on every memo.',
 kw:'print memo receipt 58mm 80mm a4 label whatsapp ছাপা মেমো লেবেল প্রিন্টার হোয়াটসঅ্যাপ'},
{id:'backup',icon:'🛟',bn:'ব্যাকআপ ও ফোনে অ্যাপ বসানো',en:'Backup & installing the app',
 purposeBn:'ফোন নষ্ট হলেও হিসাব যাতে না হারায়, আর অ্যাপটা যাতে হোম স্ক্রিন থেকে খোলে।',
 purposeEn:'So accounts survive a broken phone, and the app opens from the home screen.',
 steps:[
 ['প্রতিদিন প্রথম লগইনে অ্যাপ নিজে একটা ব্যাকআপ রেখে দেয় (শেষ ৭ দিনেরটা থাকে) — দিন শেষ করলেও আজকেরটা হালনাগাদ হয়। সেটিংস → ব্যাকআপে তালিকা দেখে যেকোনো দিনেরটা ডাউনলোড বা ফেরত আনা যায়।','On the first login each day the app keeps a backup by itself (last 7 days kept) — closing the day refreshes today\u2019s. In Settings \u2192 Backup you can download or restore any day.'],
 ['সেটিংস → ব্যাকআপ থেকে Export চাপুন — পুরো দোকানের হিসাব এক ফাইলে নামবে। সপ্তাহে একবার Google Drive বা পেনড্রাইভে রাখুন।','Settings → Backup → Export downloads the whole shop in one file. Keep a copy weekly on Google Drive or a pen drive.'],
 ['নতুন ফোনে হিসাব ফেরাতে একই জায়গা থেকে Restore করুন। Restore-এর আগে বর্তমান হিসাবেরও একটা Export নিয়ে রাখুন।','On a new phone, Restore from the same place. Export the current data first, just in case.'],
 ['ফোনে অ্যাপ বসাতে সেটিংস → 📲 ফোনে অ্যাপ বসান চাপুন, অথবা ব্রাউজার মেনু থেকে "Add to Home screen" করুন।','Install via Settings → 📲 Install as app, or the browser menu\u2019s "Add to Home screen".'],
 ['বসানো থাকলে ইন্টারনেট ছাড়াও অ্যাপ খুলবে ও বিক্রি চলবে; সিঙ্ক পরে নিজে হবে।','Once installed, the app opens and sells with no internet; sync catches up later.']],
 tipBn:'ব্যাকআপ ফাইলে PIN বা গোপন টোকেন থাকে না — নিশ্চিন্তে রাখা যায়।',
 tipEn:'Backup files contain no PINs or secret tokens — safe to store.',
 kw:'backup restore export install pwa home screen ব্যাকআপ অ্যাপ বসান'},
{id:'setup',icon:'🧭',bn:'নতুন দোকান সেটআপ (উইজার্ড)',en:'New shop setup (wizard)',
 purposeBn:'নতুন দোকান প্রথমবার চালু করতে ধাপে ধাপে সব বসানো — নাম, শাখা, VAT, প্রিন্টার, পণ্য ও ব্যাকআপ।',
 purposeEn:'First-time setup for a new shop, step by step — name, branch, VAT, printer, products and backup.',
 steps:[
 ['সেটিংস → 🧭 দোকান সেটআপ উইজার্ড খুলুন। উপরে দেখবেন কতটুকু হয়ে গেছে (% ও তালিকা)।','Open Settings → 🧭 Shop setup wizard. The top shows how much is done (% and checklist).'],
 ['ধাপ ১: দোকানের নাম (বাংলা/English), ঠিকানা ও BIN বসান — এগুলো মেমোতে ছাপা হবে।','Step 1: shop name (Bangla/English), address and BIN — these print on memos.'],
 ['ধাপ ২: শাখার নাম/ID ও ডিফল্ট VAT % বসান। VAT না থাকলে 0 রাখুন।','Step 2: branch name/ID and default VAT %. Put 0 if you have no VAT.'],
 ['ধাপ ৩: প্রিন্টারের মাপ বাছুন — ছোট 58mm, বড় 80mm, কাগজ A4। ভাষাও এখানে বাছা যাবে।','Step 3: pick printer size — small 58mm, wide 80mm, paper A4. Language too.'],
 ['ধাপ ৪: পণ্য তুলুন — Excel/CSV থেকে একবারে অনেক, অথবা একটা একটা করে যোগ করুন।','Step 4: add products — many at once from Excel/CSV, or one by one.'],
 ['ধাপ ৫: শেষ করে ব্যাকআপ Export নিন। পরে যেকোনো সময় উইজার্ড আবার খোলা যাবে, কিছু মুছবে না।','Step 5: finish and take a backup Export. Reopen the wizard anytime later; nothing is erased.']],
 tipBn:'ড্যাশবোর্ডে সেটআপ বাকি থাকলে ব্যানার দেখাবে — চাপলেই উইজার্ড খুলবে।',
 tipEn:'If setup is unfinished, a banner on the Dashboard opens the wizard in one tap.',
 kw:'setup wizard new shop first start সেটআপ উইজার্ড নতুন দোকান শুরু'},
{id:'data-health',icon:'🩺',bn:'ডেটা হেলথ চেক (হিসাব ঠিক আছে তো?)',en:'Data health check (are the books OK?)',
 purposeBn:'এক চাপে পুরো হিসাব পরীক্ষা — ভুল বারকোড, স্টক গরমিল, মেয়াদ শেষ পণ্য, সীমার বেশি বাকি, আটকে থাকা সিঙ্ক। ১০০-র মধ্যে স্কোরও দেখায়।',
 purposeEn:'One tap checks the whole shop — wrong barcodes, stock mismatch, expired goods, baki over limit, stuck sync. Shows a score out of 100.',
 steps:[
 ['সেটিংস → 🩺 ডেটা হেলথ চেক খুলুন। স্কোর আর সমস্যার তালিকা নিজে দেখাবে।','Open Settings → 🩺 Data health check. The score and problem list show by themselves.'],
 ['🔴 লাল মানে জরুরি, 🟠 কমলা মানে সতর্কতা, 🔵 নীল মানে জানা থাকলেই হবে। প্রতিটার পাশে সংখ্যা = কয়টা জায়গায় সমস্যা।','🔴 red is urgent, 🟠 orange is a warning, 🔵 blue is just for awareness. The number beside each = how many places.'],
 ['প্রতিটা সমস্যার নিচে কী করতে হবে লেখা আছে। ➡ বাটনে চাপলে সরাসরি সেই পর্দায় যাবেন।','Under each problem it says what to do. Tap the ➡ button to jump straight to that screen.'],
 ['ঠিক করার পর 🔍 আবার চেক করুন চাপুন — স্কোর বেড়ে গেলে বুঝবেন ঠিক হয়েছে।','After fixing, tap 🔍 Check again — a higher score means it is fixed.'],
 ['এই চেক শুধু দেখে, কিছু বদলায় বা মোছে না — নিশ্চিন্তে যেকোনো সময় চালানো যায়।','This check only reads; it changes and deletes nothing — safe to run anytime.']],
 tipBn:'সপ্তাহে একবার, বিশেষ করে দিন শেষের আগে, ডেটা হেলথ দেখে নিন — ছোট ভুল বড় হওয়ার আগেই ধরা পড়বে।',
 tipEn:'Check data health once a week, ideally before day-end — small mistakes get caught before they grow.',
 kw:'data health check score problem error ডেটা হেলথ চেক সমস্যা ভুল স্কোর'},
{id:'handover',icon:'🤝',bn:'শিফট হ্যান্ডওভার (ক্যাশ বুঝিয়ে দেওয়া)',en:'Shift handover (passing the cash drawer)',
 purposeBn:'একজন কর্মী গিয়ে আরেকজন এলে ড্রয়ারের টাকা, আজকের বিক্রি আর বাকি কাজ লিখিতভাবে বুঝিয়ে দেওয়া — পরে গরমিল হলে দায় কার, পরিষ্কার থাকে।',
 purposeEn:'When one staff member leaves and another takes over, the drawer cash, today\u2019s sales and pending work pass over in writing — so any later mismatch has a clear owner.',
 steps:[
 ['সেটিংস → শিফটে যান। শিফট খোলা না থাকলে আগে Opening float বসিয়ে শিফট খুলুন।','Go to Settings → Shift. If the shift is not open, enter the opening float and open it first.'],
 ['🤝 হ্যান্ডওভার ঘরে দেখবেন আজকের বিক্রি, ড্রয়ারে থাকার কথা টাকা (expected), hold করা কার্ট, কম স্টক আর সিঙ্ক বাকি কয়টা।','The 🤝 Handover box shows today\u2019s sales, expected drawer cash, held carts, low stock and pending sync.'],
 ['ড্রয়ার গুনে Counted cash বসান, পরের জনের নাম লিখুন। গরমিল ৳500-এর বেশি হলে কারণ note-এ লিখতেই হবে।','Count the drawer, enter the counted cash and the next person\u2019s name. If the variance is over ৳500, a note explaining it is required.'],
 ['🤝 হ্যান্ডওভার করুন চাপুন — রেকর্ড তৈরি হবে, আর শিফট বন্ধ না হয়ে গোনা টাকাই নতুন float হয়ে চলতে থাকবে।','Tap 🤝 Hand over — a record is created and the shift keeps running with the counted cash as the new float.'],
 ['পরের জন এসে তালিকা থেকে ✅ গ্রহণ করুন চাপবেন। তখনই হ্যান্ডওভার সম্পূর্ণ — কে, কখন, কত টাকা সব থেকে যাবে।','The next person taps ✅ Accept in the list. Only then is the handover complete — who, when and how much all stay recorded.']],
 tipBn:'হ্যান্ডওভার মানে শিফট বন্ধ নয় — দোকান চলতেই থাকে, শুধু দায়িত্ব বদলায়। দিন শেষে আগের মতোই দিন বন্ধ করুন।',
 tipEn:'Handover does not close the shift — the shop keeps running, only responsibility changes. Close the day as usual at night.',
 kw:'shift handover cash drawer counted variance accept শিফট হ্যান্ডওভার ক্যাশ বুঝিয়ে গরমিল'},
{id:'owner',icon:'👑',bn:'মালিকের আজকের সারাংশ (WhatsApp-এ পাঠানো)',en:'Owner daily summary (send on WhatsApp)',
 purposeBn:'দোকানে না থেকেও মালিক যাতে এক নজরে আজকের বিক্রি, লাভ, বাকি আর সতর্কতা দেখতে পারেন — ড্যাশবোর্ডের উপরে সারাংশ তৈরি থাকে, WhatsApp-এ পাঠানো বা copy করা যায়।',
 purposeEn:'So the owner can see today\u2019s sales, profit, baki and alerts at a glance without being at the shop — the summary sits on top of the dashboard, ready to send on WhatsApp or copy.',
 steps:[
 ['ড্যাশবোর্ড খুলুন — উপরে 👑 মালিকের আজকের সারাংশ ঘরে বিক্রি, নগদ/bKash/Nagad/কার্ড/বাকি ভাগ, আনুমানিক লাভ, খরচ, মোট বাকি ও ৩০+ দিনের পুরোনো বাকি দেখবেন।','Open the dashboard — the 👑 Owner summary box on top shows sales, the cash/bKash/Nagad/card/baki split, estimated profit, expenses, total baki and 30+ day overdue baki.'],
 ['⚠️ লাইনে কম স্টক, স্টক শেষ, মেয়াদ শেষের পথে, হোল্ড কার্ট আর সিঙ্ক বাকি থাকলে দেখাবে।','The ⚠️ line shows low stock, out of stock, expiring batches, held carts and pending sync when any exist.'],
 ['💬 WhatsApp-এ পাঠান চাপলে সারাংশ সাজানো অবস্থায় WhatsApp খুলবে — কাকে পাঠাবেন বেছে নিজে পাঠান। 📋 Copy চাপলে লেখা copy হয়ে যাবে, যেকোনো জায়গায় paste করা যাবে।','Tap 💬 Send on WhatsApp and WhatsApp opens with the summary ready — pick who to send it to and send it yourself. 📋 Copy copies the text to paste anywhere.'],
 ['লাভের হিসাব আনুমানিক (বিক্রির সময়ের কেনা দাম ধরে) — মাস শেষের আসল লাভ রিপোর্ট → লাভ-ক্ষতিতে দেখুন।','Profit here is an estimate (from cost at sale time) — see the real month-end profit in Reports → Profit & loss.']],
 tipBn:'প্রতিদিন রাতে দোকান বন্ধের আগে সারাংশটা মালিককে পাঠিয়ে দিলে দূর থেকেও হিসাব পরিষ্কার থাকে।',
 tipEn:'Sending this summary to the owner every night before closing keeps the accounts clear even from a distance.',
 kw:'owner dashboard daily summary whatsapp copy profit baki alerts মালিক সারাংশ হোয়াটসঅ্যাপ'}];
function helpSearch(topics,q){
  q=String(q||'').trim().toLowerCase(); if(!q)return (topics||[]).slice();
  var words=q.split(/\s+/);
  return (topics||[]).filter(function(tp){
    var hay=(tp.bn+' '+tp.en+' '+tp.purposeBn+' '+tp.purposeEn+' '+(tp.kw||'')+' '+
      tp.steps.map(function(s){return s[0]+' '+s[1];}).join(' ')).toLowerCase();
    return words.every(function(w){return hay.indexOf(w)>=0;});});
}

/* Run88 setup wizard: pure checklist + validation. Checklist reads live
   settings/counts only — nothing is invented; a demo shop shows what is
   still missing for a real shop. */
function setupChecklist(settings,ctx){
  settings=settings||{}; ctx=ctx||{};
  var real=settings.membershipMode==='real';
  var items=[
   {id:'shop',icon:'🏪',bn:'দোকানের নাম ও ঠিকানা',en:'Shop name & address',
    done:!!(String(settings.shopName||'').trim()&&String(settings.address||'').trim())},
   {id:'branch',icon:'🌿',bn:'শাখা ও VAT',en:'Branch & VAT',
    done:!!(String(settings.branchId||'').trim()&&String(settings.branchName||'').trim()&&isFinite(Number(settings.vatDefault)))},
   {id:'printer',icon:'🖨️',bn:'প্রিন্টারের মাপ বাছা',en:'Printer size chosen',
    done:['58','80','a4'].indexOf(String(settings.receiptSize||''))>=0},
   {id:'products',icon:'📦',bn:'পণ্য তোলা হয়েছে',en:'Products added',
    done:(Number(ctx.productCount)||0)>0},
   {id:'staff',icon:'👥',bn:'কর্মী যোগ করা',en:'Staff added',
    done:(Number(ctx.userCount)||0)>1},
   {id:'sync',icon:'🔄',bn:real?'অটো সিঙ্ক (আসল দোকান)':'সিঙ্ক ঠিকানা / ডেমো',en:real?'Auto-sync (real shop)':'Sync URL / demo',
    done:real?!!String(settings.sheetUrl||'').trim():true},
   {id:'backup',icon:'🛟',bn:'প্রথম ব্যাকআপ নেওয়া',en:'First backup taken',
    done:!!String(settings.lastBackupAt||'').trim()}];
  var done=items.filter(function(i){return i.done;}).length;
  return {items:items,done:done,total:items.length,
    pct:items.length?Math.round(done/items.length*100):100,
    complete:done===items.length};
}
function validateSetup(v){
  v=v||{}; var errors=[];
  if(!String(v.shopName||'').trim())errors.push('shopName');
  var vat=Number(v.vatDefault);
  if(!isFinite(vat)||vat<0||vat>100)errors.push('vatDefault');
  if(!/^[A-Za-z0-9-]{2,12}$/.test(String(v.branchId||'').trim()))errors.push('branchId');
  if(['58','80','a4'].indexOf(String(v.receiptSize||''))<0)errors.push('receiptSize');
  return {ok:!errors.length,errors:errors};
}
function duplicateBarcodes(products){
  var seen={},dups={};
  (products||[]).forEach(function(p){
    var code=String((p&&p.barcode)||'').trim(); if(!code)return;
    if(seen[code])dups[code]=1; seen[code]=1;
  });
  return Object.keys(dups);
}

/* Run80 View Stock search: one box finds a product by Bangla/English
   name, barcode, category or id. Every typed word must match (so
   "চাল ৫" / "rice 5kg" narrows), Bangla digits match barcode digits,
   exact barcode ranks first. Combines with the stock filter chips
   (all/low/expiry/out), a category pick and a sort — read-only. */
function stockSearchNorm(v){
  return String(v==null?'':v).replace(/[\u09E6-\u09EF]/g,function(d){
    return String('০১২৩৪৫৬৭৮৯'.indexOf(d));}).trim().toLowerCase();
}
function searchStock(products,query,opts){
  opts=opts||{};
  var q=stockSearchNorm(query),tokens=q?q.split(/\s+/):[];
  var filter=opts.filter||'all',cat=String(opts.category||'');
  var today=String(opts.today||new Date().toISOString().slice(0,10));
  function days(expiry){
    return Math.ceil((new Date(expiry)-new Date(today))/86400000);}
  function nearestExpiry(p){
    var ds=(p.batches||[]).filter(function(b){return b.qty>0&&b.expiry;})
      .map(function(b){return String(b.expiry);}).sort();
    return ds[0]||'9999-12-31';}
  var rows=(products||[]).map(function(p,i){return {p:p,i:i};})
    .filter(function(r){
      var p=r.p;
      if(cat&&String(p.category||'')!==cat)return false;
      if(filter==='low'&&!(Number(p.stock)<=Number(p.lowAt)))return false;
      if(filter==='out'&&!(Number(p.stock)<=0))return false;
      if(filter==='expiry'&&!(p.batches||[]).some(function(b){
        return b.qty>0&&b.expiry&&days(b.expiry)<=30;}))return false;
      if(!tokens.length)return true;
      var hay=stockSearchNorm([p.nameBn,p.nameEn,p.barcode,p.category,p.id]
        .join(' '));
      return tokens.every(function(tok){return hay.indexOf(tok)>=0;});
    });
  function rank(r){
    if(!q)return 3;
    var code=stockSearchNorm(r.p.barcode);
    if(code&&code===q)return 0;
    if(code&&code.indexOf(q)===0)return 1;
    var bn=stockSearchNorm(r.p.nameBn),en=stockSearchNorm(r.p.nameEn);
    if(bn.indexOf(q)===0||en.indexOf(q)===0)return 2;
    return 3;}
  var sort=opts.sort||'match';
  rows.sort(function(a,b){
    if(sort==='name')return String(a.p.nameBn||'').localeCompare(String(b.p.nameBn||''))||a.i-b.i;
    if(sort==='stock-low')return (Number(a.p.stock)||0)-(Number(b.p.stock)||0)||a.i-b.i;
    if(sort==='stock-high')return (Number(b.p.stock)||0)-(Number(a.p.stock)||0)||a.i-b.i;
    if(sort==='expiry')return nearestExpiry(a.p).localeCompare(nearestExpiry(b.p))||a.i-b.i;
    if(sort==='value')return (Number(b.p.stock)||0)*(Number(b.p.cost)||0)
      -(Number(a.p.stock)||0)*(Number(a.p.cost)||0)||a.i-b.i;
    return rank(a)-rank(b)||a.i-b.i;});
  return rows.map(function(r){return r.p;});
}
function stockSearchSummary(list){
  var out={count:0,stockQty:0,costValue:0,retailValue:0,lowCount:0,outCount:0};
  (list||[]).forEach(function(p){
    var stock=Number(p.stock)||0;
    out.count++;out.stockQty+=stock;
    out.costValue+=stock*(Number(p.cost)||0);
    out.retailValue+=stock*(Number(p.price)||0);
    if(stock<=0)out.outCount++;
    else if(stock<=Number(p.lowAt))out.lowCount++;});
  out.stockQty=round3(out.stockQty);
  out.costValue=round2(out.costValue);out.retailValue=round2(out.retailValue);
  return out;
}

/* Stock count & write-off (cycle count / shrinkage control): expired,
   damaged or lost stock leaves through a reason-coded write-off, and a
   physical count reconciles system stock to what is actually on the
   shelf. Shortages come out FEFO (oldest batch first, same as a sale),
   overages go into a dated batch so FEFO stays meaningful, and every
   adjustment is valued at cost so shrinkage shows up in taka, not just
   pieces. Pure: the input product is never mutated; the caller swaps in
   the returned product, stores the adjustment record and emits the
   STOCK_ADJUSTED event (already understood by replay + Apps Script), so
   HQ stock derived from the event log matches the branch. */
var STOCK_WRITEOFF_REASONS=['expired','damaged','lost'];
function stockAdjustmentNumber(branchId,seq){
  var n=String(Math.max(1,Number(seq)||1)); while(n.length<6)n='0'+n;
  return 'ADJ-'+sanitizeBranchId(branchId)+'-'+n;
}
function makeStockAdjustment(input,product,branchId,seq,dateStr){
  input=input||{}; var errors=[];
  if(!product||!product.id)return {ok:false,errors:['Select a product'],adjustment:null,product:null};
  var mode=input.mode==='count'?'count':'writeoff';
  var systemQty=round2(product.stock);
  var reason=String(input.reason||'').trim();
  var note=String(input.note||'').trim();
  var delta=0,countedQty=null,writeOffQty=null;
  if(mode==='writeoff'){
    writeOffQty=round2(input.qty);
    if(!(writeOffQty>0))errors.push('Write-off quantity must be greater than 0');
    if(writeOffQty>systemQty)errors.push('Write-off qty '+writeOffQty+' exceeds stock on hand '+systemQty);
    if(STOCK_WRITEOFF_REASONS.indexOf(reason)<0)
      errors.push('Write-off reason must be expired, damaged or lost');
    if(reason==='lost'&&!note)errors.push('A note is required for lost/stolen stock (what happened?)');
    delta=round2(-writeOffQty);
  }else{
    if(input.countedQty===''||input.countedQty==null||isNaN(Number(input.countedQty)))
      errors.push('Enter the counted quantity');
    countedQty=round2(input.countedQty);
    if(countedQty<0)errors.push('Counted quantity cannot be negative');
    delta=round2(countedQty-systemQty);
    reason=delta<0?'count_short':(delta>0?'count_over':'verified');
    if(delta!==0&&!note)errors.push('A note is required when the count differs from system stock');
  }
  var expiry=String(input.expiry||'').trim();
  if(expiry&&!/^\d{4}-\d{2}-\d{2}$/.test(expiry))errors.push('Expiry must be a date (YYYY-MM-DD)');
  var batches=JSON.parse(JSON.stringify(product.batches||[]));
  if(delta>0&&!expiry){
    var dated=batches.filter(function(b){return b.expiry;})
      .sort(function(a,b){return String(b.expiry).localeCompare(String(a.expiry));});
    if(dated.length)expiry=dated[0].expiry;
    else errors.push('Expiry date is required for stock found over (count over)');
  }
  if(errors.length)return {ok:false,errors:errors,adjustment:null,product:null};
  var id=stockAdjustmentNumber(branchId,seq);
  var allocations=[],batchAdded=null,batchShortage=0;
  if(delta<0){
    var res=applyFefoToBatches(batches,-delta);
    batches=res.batches;allocations=res.allocations;batchShortage=round2(res.shortage);
  }else if(delta>0){
    batchAdded={id:id+'-B',qty:delta,expiry:expiry,cost:round2(product.cost)};
    batches.push(batchAdded);
  }
  var next=JSON.parse(JSON.stringify(product));
  next.batches=batches;
  next.stock=round2(systemQty+delta);
  var unitCost=round2(product.cost);
  var valueDelta=round2(delta*unitCost);
  var adjustment={id:id,date:dateStr||'',mode:mode,reason:reason,
    productId:product.id,nameBn:product.nameBn||'',nameEn:product.nameEn||'',
    systemQty:systemQty,countedQty:countedQty,writeOffQty:writeOffQty,
    delta:delta,stockAfter:next.stock,unitCost:unitCost,
    valueDelta:valueDelta,loss:delta<0?round2(-valueDelta):0,
    gain:delta>0?valueDelta:0,note:note,allocations:allocations,
    batchAdded:batchAdded,batchShortage:batchShortage};
  return {ok:true,errors:[],adjustment:adjustment,product:next};
}
function summarizeStockAdjustments(list,from,to){
  var f=String(from||''),t=String(to||'');
  if(f&&t&&f>t){var tmp=f;f=t;t=tmp;}
  var out={count:0,writeOffQty:0,writeOffLoss:0,countShortLoss:0,countOverGain:0,
    verified:0,netValueDelta:0,byReason:{}};
  (list||[]).forEach(function(a){
    if(!a)return;
    var d=String(a.date||'').slice(0,10);
    if((f&&d<f)||(t&&d>t))return;
    out.count++;
    out.netValueDelta=round2(out.netValueDelta+(Number(a.valueDelta)||0));
    if(a.mode==='writeoff'){out.writeOffQty=round2(out.writeOffQty+(Number(a.writeOffQty)||0));
      out.writeOffLoss=round2(out.writeOffLoss+(Number(a.loss)||0));}
    if(a.reason==='count_short')out.countShortLoss=round2(out.countShortLoss+(Number(a.loss)||0));
    if(a.reason==='count_over')out.countOverGain=round2(out.countOverGain+(Number(a.gain)||0));
    if(a.reason==='verified')out.verified++;
    var r=out.byReason[a.reason]||(out.byReason[a.reason]={reason:a.reason,count:0,loss:0,gain:0});
    r.count++;r.loss=round2(r.loss+(Number(a.loss)||0));r.gain=round2(r.gain+(Number(a.gain)||0));
  });
  out.totalLoss=round2(out.writeOffLoss+out.countShortLoss);
  return out;
}

/* Accounts day-book (হিসাব খাতা): one date-range ledger over every money
   movement the POS already records — sale payments by method, baki given
   vs collected, refunds, purchase paid-at-once vs supplier due added,
   supplier payments and petty cash. Non-cash legs (baki given, loyalty
   redeemed, baki-adjust refunds, supplier due added) are reported
   separately and never counted as money in/out, so the cash/bKash/Nagad
   columns reconcile against the drawer and the mobile-banking balance.
   Quotations move no money and are excluded. Pure: reads collections,
   mutates nothing — a future server can compute the same book from its
   event log with identical rules. */
function buildDayBook(data,from,to){
  data=data||{};
  var f=String(from||''),t=String(to||'');
  if(f&&t&&f>t){var tmp=f;f=t;t=tmp;}
  function inRange(d){d=String(d||'').slice(0,10);return d&&(!f||d>=f)&&(!t||d<=t);}
  var entries=[],byMethod={};
  var totals={invoices:0,salesTotal:0,salesVat:0,salesDiscount:0,grossProfit:0,
    moneyIn:0,moneyOut:0,net:0,bakiGiven:0,bakiCollected:0,bakiAdjust:0,
    loyaltyRedeemed:0,refunds:0,purchaseValue:0,purchasePaid:0,
    supplierDueAdded:0,supplierPaid:0,pettyIn:0,pettyOut:0,stockLoss:0,stockGain:0,expenses:0,
    giftIssued:0,giftRedeemed:0,giftVoided:0,storeCreditIssued:0,
    purchaseReturns:0,purchaseReturnCredit:0,purchaseReturnRefund:0,supplierCreditUsed:0};
  function methodRow(m){m=String(m||'cash').toLowerCase();
    if(!byMethod[m])byMethod[m]={method:m,in:0,out:0,net:0};return byMethod[m];}
  function add(e){e.in=round2(e.in||0);e.out=round2(e.out||0);
    if(!e.in&&!e.out&&!e.nonCash)return;
    entries.push(e);
    if(e.nonCash)return;
    var r=methodRow(e.method);r.in=round2(r.in+e.in);r.out=round2(r.out+e.out);
    r.net=round2(r.in-r.out);
    totals.moneyIn=round2(totals.moneyIn+e.in);
    totals.moneyOut=round2(totals.moneyOut+e.out);}
  (data.sales||[]).forEach(function(sale){
    if(!sale||sale.quotation||!inRange(sale.date))return;
    totals.invoices++;totals.salesTotal=round2(totals.salesTotal+(Number(sale.total)||0));
    totals.salesVat=round2(totals.salesVat+(Number(sale.vat)||0));
    totals.salesDiscount=round2(totals.salesDiscount+(Number(sale.discount)||0)+
      (sale.coupon?Number(sale.coupon.amount)||0:0));
    totals.grossProfit=round2(totals.grossProfit+(Number(sale.profit)||0));
    (sale.payments||[]).forEach(function(pay){
      var amt=round2(pay.amount),m=String(pay.method||'cash').toLowerCase();
      if(amt<=0)return;
      if(m==='baki'){totals.bakiGiven=round2(totals.bakiGiven+amt);
        add({date:sale.date,at:sale.at||'',type:'baki_given',label:'বাকি দেওয়া / Baki given',
          ref:sale.invoice,party:sale.customerName||'',method:'baki',in:amt,nonCash:true});}
      else if(m==='giftcard'){totals.giftRedeemed=round2(totals.giftRedeemed+amt);
        add({date:sale.date,at:sale.at||'',type:'gift_redeemed',label:'গিফট কার্ড / Gift card redeemed',
          ref:sale.invoice,party:sale.customerName||'',method:'giftcard',in:amt,nonCash:true,txnId:pay.txnId||''});}
      else if(m==='loyalty'){totals.loyaltyRedeemed=round2(totals.loyaltyRedeemed+amt);
        add({date:sale.date,at:sale.at||'',type:'loyalty_redeemed',label:'লয়্যালটি পয়েন্ট / Loyalty redeemed',
          ref:sale.invoice,party:sale.customerName||'',method:'loyalty',in:amt,nonCash:true});}
      else add({date:sale.date,at:sale.at||'',type:'sale',label:'বিক্রি / Sale',
        ref:sale.invoice,party:sale.customerName||'',method:m,in:amt,txnId:pay.txnId||''});
    });
  });
  (data.returns||[]).forEach(function(r){
    if(!r||!inRange(r.date))return;
    var amt=round2(r.refundTotal); if(amt<=0)return;
    totals.refunds=round2(totals.refunds+amt);
    if(r.method==='store-credit'){totals.storeCreditIssued=round2(totals.storeCreditIssued+amt);
      add({date:r.date,at:r.at||'',type:'store_credit_issued',label:'ফেরত স্টোর ক্রেডিট / Return as store credit',
        ref:r.giftCode||r.invoice,party:r.customerName||'',method:'giftcard',out:amt,nonCash:true});}
    else if(r.method==='baki-adjust'){totals.bakiAdjust=round2(totals.bakiAdjust+amt);
      add({date:r.date,at:r.at||'',type:'baki_adjust',label:'ফেরত বাকি থেকে কাটা / Return baki-adjust',
        ref:r.invoice,party:r.customerName||'',method:'baki',out:amt,nonCash:true});}
    else add({date:r.date,at:r.at||'',type:'refund',label:'ফেরত / Refund',
      ref:r.invoice,party:r.customerName||'',method:r.method||'cash',out:amt});
  });
  (data.customers||[]).forEach(function(c){
    ((c&&c.ledger)||[]).forEach(function(l){
      if(!l||l.type!=='payment'||!inRange(l.date))return;
      var amt=round2(l.amount); if(amt<=0)return;
      totals.bakiCollected=round2(totals.bakiCollected+amt);
      add({date:l.date,at:l.at||'',type:'baki_collected',label:'বাকি আদায় / Baki collected',
        ref:l.note||'',party:c.name||'',method:l.method||'cash',in:amt,txnId:l.txnId||''});
    });
  });
  (data.purchases||[]).forEach(function(x){
    if(!x||!inRange(x.date))return;
    var value=round2((Number(x.qty)||0)*(Number(x.cost)||0));
    var paid=round2(Math.min(Math.max(Number(x.paid)||0,0),value));
    var dueRaw=Math.max(0,value-paid);
    var creditUsed=round2(Math.min(dueRaw,Math.max(0,Number(x.creditUsed)||0)));
    var dueAdded=round2(dueRaw-creditUsed);
    totals.purchaseValue=round2(totals.purchaseValue+value);
    totals.purchasePaid=round2(totals.purchasePaid+paid);
    totals.supplierDueAdded=round2(totals.supplierDueAdded+dueAdded);
    totals.supplierCreditUsed=round2(totals.supplierCreditUsed+creditUsed);
    if(paid>0)add({date:x.date,at:x.at||'',type:'purchase_paid',label:'ক্রয়ে পরিশোধ / Paid at purchase',
      ref:x.poId||x.batchId||'',party:x.supplierName||'',method:x.paidMethod||'paid',out:paid});
    if(creditUsed>0)add({date:x.date,at:x.at||'',type:'supplier_credit_used',
      label:'সাপ্লায়ার ক্রেডিট ব্যবহৃত / Supplier credit used',ref:x.poId||x.batchId||'',
      party:x.supplierName||'',method:'credit',out:creditUsed,nonCash:true});
    if(dueAdded>0)add({date:x.date,at:x.at||'',type:'supplier_due_added',
      label:'সাপ্লায়ার বাকি বেড়েছে / Supplier due added',ref:x.poId||x.batchId||'',
      party:x.supplierName||'',method:'due',out:dueAdded,nonCash:true});
  });
  (data.purchaseReturns||[]).forEach(function(r){
    if(!r||!inRange(r.date))return;
    var val=round2(r.value); if(val<=0&&!(Number(r.qty)>0))return;
    totals.purchaseReturns=round2(totals.purchaseReturns+val);
    totals.purchaseReturnCredit=round2(totals.purchaseReturnCredit+(Number(r.creditAdded)||0));
    totals.purchaseReturnRefund=round2(totals.purchaseReturnRefund+(Number(r.refundAmount)||0));
    if(r.settlement==='due_adjust'||!r.settlement)
      add({date:r.date,at:r.at||'',type:'purchase_return_due',
        label:'সাপ্লায়ার ফেরত / Purchase return debit note ('+(r.reason||'')+')',
        ref:r.id,party:r.supplierName||'',method:'due',out:val,nonCash:true,
        dueReduced:round2(r.dueReduced),creditAdded:round2(r.creditAdded)});
    else add({date:r.date,at:r.at||'',type:'purchase_return_refund',
        label:'সাপ্লায়ার ফেরতের টাকা ফেরত / Purchase return refund ('+(r.reason||'')+')',
        ref:r.id,party:r.supplierName||'',method:r.settlement||'cash',
        in:round2(r.refundAmount)||val,txnId:r.txnId||''});
  });
  (data.supplierPayments||[]).forEach(function(x){
    if(!x||!inRange(x.date))return;
    var amt=round2(x.amount); if(amt<=0)return;
    totals.supplierPaid=round2(totals.supplierPaid+amt);
    add({date:x.date,at:x.at||'',type:'supplier_payment',label:'সাপ্লায়ার পরিশোধ / Supplier payment',
      ref:x.note||'',party:x.supplierName||'',method:x.method||'cash',out:amt,txnId:x.txnId||''});
  });
  (data.cashMovements||[]).forEach(function(m){
    if(!m||!inRange(m.date))return;
    var amt=round2(m.amount); if(amt<=0)return;
    if(m.type==='in'){totals.pettyIn=round2(totals.pettyIn+amt);
      add({date:m.date,at:m.at||'',type:'petty_in',label:'পেটি ক্যাশ জমা / Petty cash in',
        ref:m.reason||'',party:'',method:'cash',in:amt});}
    else{totals.pettyOut=round2(totals.pettyOut+amt);
      add({date:m.date,at:m.at||'',type:'petty_out',label:'পেটি ক্যাশ খরচ / Petty cash out',
        ref:m.reason||'',party:'',method:'cash',out:amt});}
  });
  (data.expenses||[]).forEach(function(x){
    if(!x||x.voided||!inRange(x.date))return;
    var amt=round2(x.amount); if(amt<=0)return;
    totals.expenses=round2(totals.expenses+amt);
    add({date:x.date,at:x.at||'',type:'expense',
      label:'খরচ / Expense — '+expenseHeadLabel(x.head),
      ref:x.id,party:x.payee||'',method:x.method||'cash',out:amt,txnId:x.txnId||'',
      nonCash:x.method==='advance'||x.method==='depreciation'});
  });
  (data.giftCards||[]).forEach(function(g){
    if(!g)return;
    // Purchased card: real money in, but a liability — never sales revenue.
    // Store-credit cards are booked on the return leg above, not twice.
    if(g.method!=='store-credit'&&inRange(g.issuedDate)){
      var amt=round2(g.amount);
      if(amt>0){totals.giftIssued=round2(totals.giftIssued+amt);
        add({date:g.issuedDate,at:'',type:'gift_issued',label:'গিফট কার্ড বিক্রি / Gift card issued (liability)',
          ref:g.code,party:g.buyer||g.recipient||'',method:g.method||'cash',in:amt,txnId:g.txnId||''});}}
    if(g.voided&&inRange(String(g.voidedAt||'').slice(0,10))){
      var vb=round2(g.balance);
      if(vb>0){totals.giftVoided=round2(totals.giftVoided+vb);
        add({date:String(g.voidedAt).slice(0,10),at:g.voidedAt,type:'gift_voided',
          label:'গিফট কার্ড বাতিল / Gift card voided',ref:g.code,party:g.buyer||'',
          method:'giftcard',out:vb,nonCash:true});}}
  });
  (data.stockAdjustments||[]).forEach(function(a){
    if(!a||!inRange(a.date))return;
    var loss=round2(a.loss),gain=round2(a.gain);
    if(loss>0){totals.stockLoss=round2(totals.stockLoss+loss);
      add({date:a.date,at:a.at||'',type:'stock_loss',
        label:'স্টক বাদ/ঘাটতি / Stock write-off ('+a.reason+')',
        ref:a.id,party:a.nameBn||a.nameEn||'',method:'stock',out:loss,nonCash:true});}
    if(gain>0){totals.stockGain=round2(totals.stockGain+gain);
      add({date:a.date,at:a.at||'',type:'stock_gain',
        label:'গণনায় বেশি / Count over',
        ref:a.id,party:a.nameBn||a.nameEn||'',method:'stock',in:gain,nonCash:true});}
  });
  entries.sort(function(a,b){return String(a.date).localeCompare(String(b.date))||
    String(a.at||'').localeCompare(String(b.at||''));});
  totals.net=round2(totals.moneyIn-totals.moneyOut);
  var methods=Object.keys(byMethod).sort().map(function(k){return byMethod[k];});
  return {from:f,to:t,entries:entries,byMethod:methods,totals:totals};
}
function dayBookCsv(book){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['date','type','label','ref','party','method','money_in','money_out','non_cash','txn_id']];
  ((book&&book.entries)||[]).forEach(function(e){
    rows.push([e.date,e.type,e.label,e.ref,e.party,e.method,
      e.nonCash?'':e.in,e.nonCash?'':e.out,
      e.nonCash?(e.in||-e.out):'',e.txnId||'']);});
  var t=(book&&book.totals)||{};
  rows.push([]);rows.push(['TOTALS','sales_total',t.salesTotal||0,'money_in',t.moneyIn||0,
    'money_out',t.moneyOut||0,'net',t.net||0]);
  rows.push(['','baki_given',t.bakiGiven||0,'baki_collected',t.bakiCollected||0,
    'supplier_due_added',t.supplierDueAdded||0,'supplier_paid',t.supplierPaid||0,
    'stock_loss',t.stockLoss||0,'stock_gain',t.stockGain||0,'expenses',t.expenses||0,
    'gift_issued',t.giftIssued||0,'gift_redeemed',t.giftRedeemed||0,'store_credit_issued',t.storeCreditIssued||0,
    'purchase_returns',t.purchaseReturns||0,'purchase_return_credit',t.purchaseReturnCredit||0,
    'purchase_return_refund',t.purchaseReturnRefund||0,'supplier_credit_used',t.supplierCreditUsed||0]);
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');
}

/* Units & weighing (ওজন/একক): loose goods sell by kg/litre/dozen/metre in
   fractions (250g, 0.5 litre, half dozen); packed goods stay whole pcs/
   packet/box. Price/cost/stock are always PER UNIT, quantities carry at
   most 3 decimals (gram/ml precision). Pure so a future server validates
   the same quantities from the same event payloads (items carry unit). */
var UNITS={
  pcs:{bn:'টি',en:'pcs',frac:false},
  kg:{bn:'কেজি',en:'kg',frac:true,subBn:'গ্রাম',subEn:'g',subFactor:1000},
  litre:{bn:'লিটার',en:'litre',frac:true,subBn:'মিলি',subEn:'ml',subFactor:1000},
  dozen:{bn:'ডজন',en:'dozen',frac:true},
  packet:{bn:'প্যাকেট',en:'packet',frac:false},
  box:{bn:'বক্স',en:'box',frac:false},
  metre:{bn:'মিটার',en:'metre',frac:true}};
function round3(n){return Math.round((Number(n)||0)*1000)/1000;}
function normalizeUnit(u){
  u=String(u||'pcs').trim().toLowerCase();
  var alias={pc:'pcs',piece:'pcs',pieces:'pcs',kgs:'kg',l:'litre',liter:'litre',
    liters:'litre',litres:'litre',dz:'dozen',pkt:'packet',m:'metre',meter:'metre',meters:'metre'};
  u=alias[u]||u; return UNITS[u]?u:'pcs';}
function unitInfo(u){return UNITS[normalizeUnit(u)];}
function isFractionalUnit(u){return !!unitInfo(u).frac;}
function unitLabel(u,lang){var i=unitInfo(u);return lang==='en'?i.en:i.bn;}
function fmtQty(qty,unit,lang){
  var u=normalizeUnit(unit),i=UNITS[u],q=round3(qty);
  var base=String(q)+' '+(lang==='en'?i.en:i.bn);
  if(i.subFactor&&q>0&&q<1)base+=' ('+Math.round(q*i.subFactor)+' '+(lang==='en'?i.subEn:i.subBn)+')';
  return base;}
function validateQtyForUnit(qty,unit){
  var u=normalizeUnit(unit),q=Number(qty);
  if(!isFinite(q)||q<=0)return {ok:false,errors:['পরিমাণ ০-এর বেশি হতে হবে / Quantity must be above 0']};
  if(!UNITS[u].frac&&Math.round(q)!==q)
    return {ok:false,errors:['এই পণ্য পুরো '+UNITS[u].bn+' হিসেবে বিক্রি হয় — ভগ্নাংশ চলবে না / Sold in whole '+UNITS[u].en]};
  if(UNITS[u].frac&&Math.abs(round3(q)-q)>1e-9)
    return {ok:false,errors:['সর্বোচ্চ ৩ দশমিক পর্যন্ত (গ্রাম/মিলি) / Max 3 decimals']};
  return {ok:true,errors:[],qty:round3(q)};}
/* "১০০ টাকার চাল দিন" — amount-based selling for weighed goods. */
function qtyForAmount(pricePerUnit,amount){
  var pr=Number(pricePerUnit)||0,a=Number(amount)||0;
  if(pr<=0||a<=0)return {ok:false,errors:['দাম ও টাকার পরিমাণ দুটোই লাগবে / Price and amount required'],qty:0,total:0};
  var qty=round3(a/pr);
  if(qty<=0)return {ok:false,errors:['এত কম টাকায় ওজন হয় না / Amount too small to weigh'],qty:0,total:0};
  return {ok:true,errors:[],qty:qty,total:round2(qty*pr)};}
function quickWeights(unit){
  var u=normalizeUnit(unit);
  if(u==='kg')return [{qty:0.25,label:'২৫০ গ্রাম'},{qty:0.5,label:'৫০০ গ্রাম'},{qty:1,label:'১ কেজি'},{qty:2,label:'২ কেজি'}];
  if(u==='litre')return [{qty:0.25,label:'২৫০ মিলি'},{qty:0.5,label:'৫০০ মিলি'},{qty:1,label:'১ লিটার'},{qty:2,label:'২ লিটার'}];
  if(u==='dozen')return [{qty:0.5,label:'আধা ডজন'},{qty:1,label:'১ ডজন'}];
  return [];}


/* Expense heads (খরচের খাত): rent/salary/utilities and the rest of the
   shop's running costs as proper vouchers — EXP-<branch>-<seq>, payee,
   method with txn ID for bKash/Nagad/bank/card (duplicate-blocked),
   monthly budget per head, recurring monthly templates (rent on the
   1st, salary on the 5th…) with due/overdue tracking, and void-not-
   delete so the audit trail survives a mistake. Cash expenses reduce
   the expected drawer cash and every expense lands in the day-book;
   petty cash stays for small till movements — never record the same
   taka in both. Pure: a future server validates identical vouchers. */
var EXPENSE_HEADS={
  rent:{bn:'দোকান ভাড়া',en:'Shop rent'},
  salary:{bn:'বেতন',en:'Salary'},
  utilities:{bn:'ইউটিলিটি (বিদ্যুৎ/পানি/গ্যাস)',en:'Utilities'},
  internet:{bn:'ইন্টারনেট/মোবাইল',en:'Internet/mobile'},
  transport:{bn:'পরিবহন',en:'Transport'},
  repair:{bn:'মেরামত',en:'Repair & maintenance'},
  marketing:{bn:'মার্কেটিং',en:'Marketing'},
  licence:{bn:'লাইসেন্স/কর/ফি',en:'Licence/tax/fees'},
  depreciation:{bn:'অবচয় (depreciation)',en:'Depreciation'},
  other:{bn:'অন্যান্য',en:'Other'}};
function expenseHeadLabel(head){var h=EXPENSE_HEADS[head];return h?h.bn+' / '+h.en:String(head||'other');}
function expenseHeadLabelLang(head,lang){var h=EXPENSE_HEADS[head];return h?(lang==='en'?h.en:h.bn):String(head||'other');}
function expenseNumber(branchId,seq){
  return 'EXP-'+sanitizeBranchId(branchId)+'-'+String(Math.max(1,Math.floor(Number(seq)||1))).padStart(4,'0');}
function validDateStr(d){return /^\d{4}-\d{2}-\d{2}$/.test(String(d||''))&&!isNaN(Date.parse(d));}
function makeExpense(input,branchId,seq,date,existingTxnIds){
  input=input||{}; var errors=[];
  var head=String(input.head||'').trim().toLowerCase();
  if(!EXPENSE_HEADS[head])errors.push('খরচের খাত বেছে দিন / Choose an expense head');
  var amount=round2(input.amount);
  if(!(amount>0))errors.push('পরিমাণ ০-এর বেশি হতে হবে / Amount must be above 0');
  var payee=String(input.payee||'').trim();
  if(!payee)errors.push('কাকে দেওয়া হলো লিখুন / Payee is required (voucher)');
  var method=String(input.method||'cash').trim().toLowerCase();
  if(['cash','bkash','nagad','bank','card','advance','depreciation'].indexOf(method)<0)errors.push('মাধ্যম ঠিক নয় / Invalid method');
  var txnId=String(input.txnId||'').trim();
  if(method!=='cash'&&method!=='advance'&&method!=='depreciation'&&!txnId)errors.push(method+' transaction ID required');
  if(txnId&&checkDuplicateTxn([{txnId:txnId}],existingTxnIds||[]).duplicate)
    errors.push('Duplicate transaction ID: '+txnId);
  var note=String(input.note||'').trim();
  if(head==='other'&&!note)errors.push('অন্যান্য খরচে Note লিখুন / Note required for Other');
  var d=String(input.date||date||'').slice(0,10);
  if(!validDateStr(d))errors.push('তারিখ ঠিক নয় / Invalid date');
  if(errors.length)return {ok:false,errors:errors,expense:null};
  return {ok:true,errors:[],expense:{id:expenseNumber(branchId,seq),head:head,
    amount:amount,payee:payee,method:method,txnId:txnId,note:note,date:d,
    recurringId:String(input.recurringId||''),voided:false,voidReason:'',voidedAt:''}};
}
function voidExpense(expense,reason,date){
  if(!expense)return {ok:false,errors:['Expense not found'],expense:null};
  if(expense.voided)return {ok:false,errors:['Already voided: '+expense.id],expense:null};
  if(!String(reason||'').trim())return {ok:false,errors:['Void-এর কারণ লিখুন / Void reason required'],expense:null};
  var x=JSON.parse(JSON.stringify(expense));
  x.voided=true;x.voidReason=String(reason).trim();x.voidedAt=String(date||'');
  return {ok:true,errors:[],expense:x};
}
function summarizeExpenses(expenses,from,to,budgets){
  var f=String(from||''),t=String(to||'');
  var byHead={},total=0,count=0,voidedTotal=0,voidedCount=0;
  (expenses||[]).forEach(function(x){
    if(!x)return; var d=String(x.date||'').slice(0,10);
    if((f&&d<f)||(t&&d>t))return;
    if(x.voided){voidedTotal=round2(voidedTotal+(Number(x.amount)||0));voidedCount++;return;}
    var amt=round2(x.amount); if(amt<=0)return;
    total=round2(total+amt);count++;
    if(!byHead[x.head])byHead[x.head]={head:x.head,label:expenseHeadLabel(x.head),total:0,count:0};
    byHead[x.head].total=round2(byHead[x.head].total+amt);byHead[x.head].count++;
  });
  var rows=Object.keys(EXPENSE_HEADS).map(function(h){
    var r=byHead[h]||{head:h,label:expenseHeadLabel(h),total:0,count:0};
    var budget=round2(budgets&&budgets[h]);
    r.budget=budget;r.remaining=budget?round2(budget-r.total):null;
    r.overBudget=budget>0&&r.total>budget;
    r.usedPct=budget>0?Math.round(r.total/budget*100):null;
    return r;}).filter(function(r){return r.total>0||r.budget>0;});
  rows.sort(function(a,b){return b.total-a.total;});
  return {from:f,to:t,total:total,count:count,byHead:rows,
    voidedTotal:voidedTotal,voidedCount:voidedCount};
}
function makeRecurringExpense(input,id){
  input=input||{}; var errors=[];
  var head=String(input.head||'').trim().toLowerCase();
  if(!EXPENSE_HEADS[head])errors.push('খরচের খাত বেছে দিন / Choose an expense head');
  var amount=round2(input.amount);
  if(!(amount>0))errors.push('পরিমাণ ০-এর বেশি হতে হবে / Amount must be above 0');
  var payee=String(input.payee||'').trim();
  if(!payee)errors.push('কাকে দেওয়া হবে লিখুন / Payee is required');
  var dueDay=Math.floor(Number(input.dueDay)||0);
  if(dueDay<1||dueDay>28)errors.push('Due day ১–২৮-এর মধ্যে / Due day must be 1-28');
  if(errors.length)return {ok:false,errors:errors,template:null};
  return {ok:true,errors:[],template:{id:String(id||''),head:head,amount:amount,
    payee:payee,dueDay:dueDay,active:true}};
}
function recurringDue(templates,expenses,month,today){
  // month 'YYYY-MM'; a template is paid when a non-void expense carries
  // its id in that month. Due date clamps to dueDay (<=28, always valid).
  month=String(month||String(today||'').slice(0,7));
  return (templates||[]).filter(function(x){return x&&x.active!==false;}).map(function(x){
    var paid=(expenses||[]).find(function(e){return e&&!e.voided&&
      e.recurringId===x.id&&String(e.date||'').slice(0,7)===month;});
    var dueDate=month+'-'+String(x.dueDay).padStart(2,'0');
    var status=paid?'paid':(String(today||'')>dueDate?'overdue':
      (String(today||'')===dueDate?'due':'upcoming'));
    return {template:x,dueDate:dueDate,status:status,
      paidExpenseId:paid?paid.id:'',paidAmount:paid?round2(paid.amount):0};
  }).sort(function(a,b){return a.dueDate.localeCompare(b.dueDate);});
}


/* Customer / supplier statements (হিসাব বিবরণী): the paper a shopkeeper
   actually hands over when a baki customer asks "আমার কত বাকি, কীভাবে হলো?"
   or a supplier disputes the due. Pure builders over records the POS
   already keeps — customer ledger (baki/payment/return) and, for
   suppliers, purchase due-added minus supplier payments — with an
   opening balance derived so the statement ALWAYS reconciles to the
   live balance/due: opening = current − net movement from `from`
   onward, so any pre-system opening baki shows in the opening line
   instead of making the paper disagree with the screen. Read-only:
   printing/exporting moves no money and emits no sync event. */
function statementRange(from,to){
  var f=String(from||'').slice(0,10),t=String(to||'').slice(0,10);
  if(f&&t&&f>t){var tmp=f;f=t;t=tmp;}
  return {from:f,to:t};
}
function buildCustomerStatement(customer,sales,from,to){
  if(!customer)return {ok:false,errors:['Select a customer']};
  var r=statementRange(from,to);
  var rows=(customer.ledger||[]).map(function(l){
    var amt=round2(l.amount);
    var debit=l.type==='baki'?amt:0;
    var credit=(l.type==='payment'||l.type==='return')?amt:0;
    return {date:String(l.date||'').slice(0,10),type:l.type||'',
      label:l.type==='baki'?'বাকি নেওয়া / Baki taken':l.type==='payment'?'পরিশোধ / Payment received':
        l.type==='return'?'ফেরত সমন্বয় / Return adjusted':String(l.type||''),
      ref:String(l.note||''),method:l.method||'',debit:debit,credit:credit};
  }).filter(function(x){return x.debit||x.credit;})
    .sort(function(a,b){return a.date.localeCompare(b.date);});
  var netFrom=rows.filter(function(x){return !r.from||x.date>=r.from;})
    .reduce(function(a,x){return a+x.debit-x.credit;},0);
  var opening=round2((Number(customer.balance)||0)-netFrom);
  var bal=opening,entries=[],totDebit=0,totCredit=0;
  rows.forEach(function(x){
    if((r.from&&x.date<r.from)||(r.to&&x.date>r.to))return;
    bal=round2(bal+x.debit-x.credit);
    totDebit=round2(totDebit+x.debit);totCredit=round2(totCredit+x.credit);
    entries.push({date:x.date,type:x.type,label:x.label,ref:x.ref,method:x.method,
      debit:x.debit,credit:x.credit,balance:bal});
  });
  var periodSales=(sales||[]).filter(function(s){
    return s&&s.customerId===customer.id&&(!r.from||String(s.date)>=r.from)&&(!r.to||String(s.date)<=r.to);});
  var salesTotal=0,salesPaid=0,salesBaki=0;
  periodSales.forEach(function(s){
    salesTotal=round2(salesTotal+(Number(s.total)||0));
    (s.payments||[]).forEach(function(pay){
      if(pay.method==='baki')salesBaki=round2(salesBaki+(Number(pay.amount)||0));
      else if(pay.method!=='loyalty')salesPaid=round2(salesPaid+(Number(pay.amount)||0));});
  });
  return {ok:true,kind:'customer',partyId:customer.id,partyName:customer.name||'',
    phone:customer.phone||'',from:r.from,to:r.to,opening:opening,entries:entries,
    totalDebit:totDebit,totalCredit:totCredit,closing:bal,
    currentBalance:round2(customer.balance),limit:round2(customer.limit),
    points:Number(customer.points)||0,
    sales:{invoices:periodSales.length,total:salesTotal,paid:salesPaid,baki:salesBaki}};
}
function buildSupplierStatement(supplier,purchases,supplierPayments,from,to,purchaseReturns){
  if(!supplier)return {ok:false,errors:['Select a supplier']};
  var r=statementRange(from,to),rows=[];
  (purchases||[]).forEach(function(x){
    if(!x||x.supplierName!==supplier.name)return;
    var value=round2((Number(x.qty)||0)*(Number(x.cost)||0));
    var paid=round2(x.paid),dueRaw=round2(Math.max(0,value-paid));
    var creditUsed=round2(Math.min(dueRaw,Math.max(0,Number(x.creditUsed)||0)));
    var dueAdded=round2(dueRaw-creditUsed);
    if(dueAdded>0||creditUsed>0)rows.push({date:String(x.date||'').slice(0,10),type:'purchase',
      label:'ক্রয় বাকি / Purchase due added'+(creditUsed>0?' (credit used '+creditUsed+')':''),
      ref:(x.poId?x.poId+' · ':'')+String(x.productName||''),
      method:'',debit:dueAdded,credit:0,info:creditUsed});
    else if(value>0)rows.push({date:String(x.date||'').slice(0,10),type:'purchase_paid',
      label:'ক্রয় (সঙ্গে সঙ্গে পরিশোধ) / Purchase paid at once',
      ref:(x.poId?x.poId+' · ':'')+String(x.productName||''),method:x.paidMethod||'',
      debit:0,credit:0,info:value});
  });
  (supplierPayments||[]).forEach(function(x){
    if(!x||x.supplierId!==supplier.id)return;
    rows.push({date:String(x.date||'').slice(0,10),type:'payment',
      label:'পরিশোধ / Payment made',ref:String(x.txnId||x.note||''),method:x.method||'',
      debit:0,credit:round2(x.amount)});
  });
  (purchaseReturns||[]).forEach(function(r){
    if(!r)return;
    if(r.supplierId?r.supplierId!==supplier.id:r.supplierName!==supplier.name)return;
    var dueReduced=round2(r.dueReduced),creditAdded=round2(r.creditAdded);
    var refund=round2(r.refundAmount);
    if(r.settlement==='due_adjust'||!r.settlement)
      rows.push({date:String(r.date||'').slice(0,10),type:'purchase_return',
        label:'ক্রয় ফেরত / Purchase return debit note'+
          (creditAdded>0?' — credit note '+creditAdded:''),
        ref:String(r.id||'')+(r.productName?' · '+r.productName:'')+
          (r.reason?' · '+r.reason:''),
        method:'due',debit:0,credit:dueReduced,info:creditAdded});
    else rows.push({date:String(r.date||'').slice(0,10),type:'purchase_return_refund',
        label:'ক্রয় ফেরতের টাকা ফেরত / Purchase return refund received',
        ref:String(r.id||'')+(r.productName?' · '+r.productName:'')+
          (r.reason?' · '+r.reason:''),
        method:r.settlement||'cash',debit:0,credit:0,info:refund});
  });
  rows.sort(function(a,b){return a.date.localeCompare(b.date);});
  var netFrom=rows.filter(function(x){return !r.from||x.date>=r.from;})
    .reduce(function(a,x){return a+x.debit-x.credit;},0);
  var opening=round2((Number(supplier.due)||0)-netFrom);
  var bal=opening,entries=[],totDebit=0,totCredit=0;
  rows.forEach(function(x){
    if((r.from&&x.date<r.from)||(r.to&&x.date>r.to))return;
    bal=round2(bal+x.debit-x.credit);
    totDebit=round2(totDebit+x.debit);totCredit=round2(totCredit+x.credit);
    entries.push({date:x.date,type:x.type,label:x.label,ref:x.ref,method:x.method,
      debit:x.debit,credit:x.credit,info:x.info||0,balance:bal});
  });
  return {ok:true,kind:'supplier',partyId:supplier.id,partyName:supplier.name||'',
    phone:supplier.phone||'',from:r.from,to:r.to,opening:opening,entries:entries,
    totalDebit:totDebit,totalCredit:totCredit,closing:bal,
    currentBalance:round2(supplier.due),creditBalance:round2(supplier.creditBalance)};
}
function statementCsv(stmt){
  function q(v){var s=String(v==null?'':v);return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}
  if(!stmt||!stmt.ok)return '';
  var lines=[['Statement',stmt.kind,stmt.partyName,stmt.phone].map(q).join(','),
    ['From',stmt.from||'beginning','To',stmt.to||'today'].map(q).join(','),
    'date,type,label,ref,method,debit,credit,balance',
    ['','','Opening balance / আগের বাকি','','','', '',stmt.opening].map(q).join(',')];
  stmt.entries.forEach(function(e){
    lines.push([e.date,e.type,e.label,e.ref,e.method,e.debit||'',e.credit||'',e.balance].map(q).join(','));});
  lines.push(['','','Totals','','',stmt.totalDebit,stmt.totalCredit,''].map(q).join(','));
  lines.push(['','','Closing balance / মোট বাকি','','','','',stmt.closing].map(q).join(','));
  return lines.join('\n');
}


/* Reorder planning (enterprise replenishment): suggested order qty from
   REAL sales velocity (net of returns) instead of guesswork.
   reorderPoint = max(lowAt, velocity x leadDays)  -- order before shelf empties
   target       = max(parLevel, velocity x coverDays)
   suggested    = target - onHand - onOrder(open PO remaining), rounded UP
                  to the supplier pack size; never negative.
   Status: out / critical (<= lead-time demand) / low (<= reorder point) /
   ok / overstock (> 2x target with sales) / dead (stock but no sales).
   Pure + deterministic: today/window/cover are inputs, inputs untouched.
   Product fields: supplierId, parLevel, leadDays, packSize (all optional;
   defaults parLevel=lowAt*3, leadDays=2, packSize=1). */
function reorderCfg(product){
  var p=product||{},lowAt=Math.max(0,Number(p.lowAt)||0);
  var par=Number(p.parLevel); if(!(par>0))par=lowAt*3;
  var lead=Number(p.leadDays); if(!(lead>=0))lead=2;
  var pack=Number(p.packSize); if(!(pack>0))pack=1;
  return {supplierId:String(p.supplierId||''),lowAt:lowAt,parLevel:round3(par),
    leadDays:lead,packSize:round3(pack)};
}
function salesVelocity(sales,returns,windowDays,today){
  var win=Math.max(1,Math.floor(Number(windowDays)||30));
  var end=String(today||'').slice(0,10);
  var startMs=end?Date.parse(end+'T00:00:00Z')-(win-1)*864e5:NaN;
  function inWin(d){d=String(d||'').slice(0,10);if(!d)return false;
    if(!end)return true;var ms=Date.parse(d+'T00:00:00Z');
    return !isNaN(ms)&&ms>=startMs&&ms<=Date.parse(end+'T00:00:00Z');}
  var net={};
  (sales||[]).forEach(function(sale){if(!sale||sale.quotation||!inWin(sale.date))return;
    (sale.items||[]).forEach(function(l){if(l&&l.productId)
      net[l.productId]=round3((net[l.productId]||0)+(Number(l.qty)||0));});});
  (returns||[]).forEach(function(r){if(!r||!inWin(r.date))return;
    (r.items||[]).forEach(function(l){if(l&&l.productId)
      net[l.productId]=round3((net[l.productId]||0)-(Number(l.qty)||0));});});
  var out={};Object.keys(net).forEach(function(id){
    out[id]={soldQty:round3(Math.max(0,net[id])),
      perDay:round3(Math.max(0,net[id])/win)};});
  return out;
}
function onOrderQty(purchaseOrders){
  var out={};
  (purchaseOrders||[]).forEach(function(po){
    if(!po||po.status==='cancelled')return;
    (po.items||[]).forEach(function(l){if(!l||!l.productId)return;
      var rem=Math.max(0,(Number(l.qty)||0)-(Number(l.receivedQty)||0));
      if(rem>0)out[l.productId]=round3((out[l.productId]||0)+rem);});});
  return out;
}
function reorderPlan(products,sales,returns,purchaseOrders,opts){
  var o=opts||{},win=Math.max(1,Math.floor(Number(o.windowDays)||30));
  var cover=Math.max(1,Number(o.coverDays)||14),today=String(o.today||'').slice(0,10);
  var vel=salesVelocity(sales,returns,win,today),onOrder=onOrderQty(purchaseOrders);
  var rows=(products||[]).map(function(p){
    var cfg=reorderCfg(p),v=vel[p.id]||{soldQty:0,perDay:0};
    var onHand=round3(Number(p.stock)||0),oo=round3(onOrder[p.id]||0);
    var reorderPoint=round3(Math.max(cfg.lowAt,v.perDay*cfg.leadDays));
    var target=round3(Math.max(cfg.parLevel,v.perDay*cover));
    var need=target-onHand-oo;
    var suggested=need>0?round3(Math.ceil(need/cfg.packSize-1e-9)*cfg.packSize):0;
    var daysCover=v.perDay>0?round2(onHand/v.perDay):null;
    var status;
    if(onHand<=0)status='out';
    else if(v.perDay>0&&onHand<=v.perDay*cfg.leadDays)status='critical';
    else if(onHand<=reorderPoint)status='low';
    else if(v.perDay<=0)status=onHand>target&&target>0?'dead':'ok';
    else if(target>0&&onHand>target*2)status='overstock';
    else status='ok';
    return {productId:p.id,nameBn:p.nameBn||'',nameEn:p.nameEn||'',unit:normalizeUnit(p.unit),
      supplierId:cfg.supplierId,cost:round2(p.cost),onHand:onHand,onOrder:oo,
      soldQty:v.soldQty,perDay:v.perDay,daysCover:daysCover,lowAt:cfg.lowAt,
      leadDays:cfg.leadDays,packSize:cfg.packSize,parLevel:cfg.parLevel,
      reorderPoint:reorderPoint,target:target,suggested:suggested,
      estCost:round2(suggested*(Number(p.cost)||0)),status:status};
  });
  var rank={out:0,critical:1,low:2,dead:3,overstock:4,ok:5};
  rows.sort(function(a,b){return (rank[a.status]-rank[b.status])||
    ((a.daysCover==null?9999:a.daysCover)-(b.daysCover==null?9999:b.daysCover))||
    String(a.nameEn).localeCompare(String(b.nameEn));});
  return rows;
}
function reorderGroups(rows,suppliers){
  var names={};(suppliers||[]).forEach(function(x){names[x.id]=x.name;});
  var groups={},order=[];
  (rows||[]).forEach(function(r){if(!(r.suggested>0))return;
    var key=r.supplierId||'';
    if(!groups[key]){groups[key]={supplierId:key,
      supplierName:names[key]||(key?'Unknown supplier':'No supplier set'),
      lines:[],totalQty:0,estCost:0};order.push(key);}
    groups[key].lines.push(r);
    groups[key].totalQty=round3(groups[key].totalQty+r.suggested);
    groups[key].estCost=round2(groups[key].estCost+r.estCost);});
  return order.map(function(k){return groups[k];})
    .sort(function(a,b){return b.estCost-a.estCost;});
}
function reorderCsv(rows){
  function q(v){var s=String(v==null?'':v);return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}
  var lines=[['Product','Supplier ID','Status','On hand','On order','Sold (window)',
    'Per day','Days cover','Reorder point','Target','Suggested qty','Unit','Unit cost','Est cost'].join(',')];
  (rows||[]).forEach(function(r){lines.push([r.nameEn||r.nameBn,r.supplierId,r.status,
    r.onHand,r.onOrder,r.soldQty,r.perDay,r.daysCover==null?'':r.daysCover,
    r.reorderPoint,r.target,r.suggested,r.unit,r.cost,r.estCost].map(q).join(','));});
  return lines.join('\n');
}

/* Named hold / park (multi-counter): a parked cart keeps customer,
   discount, coupon and quotation mode, not just lines. Holds are
   device-local working state (no stock/money moves, no sync event —
   syncing a draft would double-count at HQ); the branch+seq id and
   pure shape are server-ready so a future backend can share holds
   across counters behind the same DataLayer calls. Recall never
   destroys the cart on screen: it swaps (auto-parks current) or
   merges. Stock/price drift since parking is flagged, never
   silently repriced. */
function holdNumber(branchId,seq){
  var n=String(Math.max(1,Number(seq)||1)); while(n.length<4)n='0'+n;
  return 'HOLD-'+sanitizeBranchId(branchId)+'-'+n;
}
function makeHold(input,existing,seq,at){
  input=input||{}; var errors=[];
  var cart=(input.cart||[]).filter(function(l){return l&&(Number(l.qty)||0)>0;})
    .map(function(l){return JSON.parse(JSON.stringify(l));});
  if(!cart.length)errors.push('Cart is empty — nothing to hold');
  cart.forEach(function(l){if(!l.productId)errors.push('Cart line is missing product');
    if((Number(l.price)||0)<0)errors.push('Cart line price cannot be negative');});
  var id=holdNumber(input.branchId,seq);
  var name=String(input.name||'').trim()||String(input.customerName||'').trim()||id;
  if(name.length>60)errors.push('Hold name is too long (max 60 characters)');
  var dup=(existing||[]).some(function(h){
    return String(h.name||'').trim().toLowerCase()===name.toLowerCase();});
  if(dup)errors.push('A held cart named "'+name+'" already exists — recall it or use another name');
  if(errors.length)return {ok:false,errors:errors,hold:null};
  var tot=calcTotals(cart,input.discount);
  return {ok:true,errors:[],hold:{id:id,name:name,
    note:String(input.note||'').trim().slice(0,120),
    customerId:String(input.customerId||''),customerName:String(input.customerName||''),
    customerPhone:String(input.customerPhone||''),
    cart:cart,discount:Math.max(0,Math.min(100,Number(input.discount)||0)),
    couponCode:normalizeCouponCode(input.couponCode||''),
    quotation:!!input.quotation,
    total:input.total!=null?round2(input.total):tot.total,
    itemCount:tot.itemCount,lineCount:cart.length,
    heldBy:String(input.heldBy||''),branchId:sanitizeBranchId(input.branchId),
    deviceId:String(input.deviceId||''),
    heldAt:at||new Date().toISOString()}};
}
function holdAge(hold,nowMs){
  var t=Date.parse((hold||{}).heldAt||'');
  if(isNaN(t))return {minutes:null,status:'unknown',label:'সময় জানা নেই',labelEn:'time unknown'};
  var mins=Math.max(0,Math.floor(((Number(nowMs)||Date.now())-t)/60000));
  var status=mins>=1440?'expired':mins>=240?'stale':'fresh';
  var label=mins<1?'এইমাত্র':mins<60?mins+' মিনিট আগে'
    :mins<1440?Math.floor(mins/60)+' ঘণ্টা '+(mins%60)+' মিনিট আগে'
    :Math.floor(mins/1440)+' দিন আগে';
  var labelEn=mins<1?'just now':mins<60?mins+' min ago'
    :mins<1440?Math.floor(mins/60)+'h '+(mins%60)+'m ago'
    :Math.floor(mins/1440)+' days ago';
  return {minutes:mins,status:status,label:label,labelEn:labelEn};
}
function holdSummary(holds,nowMs){
  var s={count:0,value:0,stale:0,expired:0,oldestMinutes:null};
  (holds||[]).forEach(function(h){s.count++;
    s.value=round2(s.value+(Number(h.total)||calcTotals(h.cart,h.discount).total));
    var a=holdAge(h,nowMs);
    if(a.status==='stale')s.stale++;
    if(a.status==='expired')s.expired++;
    if(a.minutes!=null&&(s.oldestMinutes==null||a.minutes>s.oldestMinutes))
      s.oldestMinutes=a.minutes;});
  return s;
}
function searchHolds(holds,query){
  var q=String(query||'').trim().toLowerCase();
  var rows=(holds||[]).slice().sort(function(a,b){
    return String(a.heldAt||'').localeCompare(String(b.heldAt||''));});
  if(!q)return rows;
  return rows.filter(function(h){
    return [h.id,h.name,h.note,h.customerName,h.customerPhone,h.heldBy]
      .join(' ').toLowerCase().indexOf(q)>=0;});
}
function mergeCartLines(current,incoming){
  var out=(current||[]).map(function(l){return JSON.parse(JSON.stringify(l));});
  (incoming||[]).forEach(function(l){
    var hit=out.find(function(x){return x.productId===l.productId&&
      Number(x.price)===Number(l.price)&&normalizeUnit(x.unit)===normalizeUnit(l.unit);});
    if(hit)hit.qty=round3((Number(hit.qty)||0)+(Number(l.qty)||0));
    else out.push(JSON.parse(JSON.stringify(l)));});
  return out;
}
function holdRecallCheck(hold,products){
  var warnings=[];
  ((hold||{}).cart||[]).forEach(function(l){
    var p=(products||[]).find(function(x){return x.id===l.productId;});
    if(!p){warnings.push((l.nameBn||l.productId)+' — পণ্যটি আর নেই');return;}
    if(!(hold||{}).quotation&&(Number(l.qty)||0)>(Number(p.stock)||0))
      warnings.push((l.nameBn||p.nameBn)+' — স্টক মাত্র '+fmtQty(p.stock,p.unit)+
        ', হোল্ডে '+fmtQty(l.qty,l.unit));
    if(Number(p.price)!==Number(l.price))
      warnings.push((l.nameBn||p.nameBn)+' — দাম বদলেছে: হোল্ডে ৳'+l.price+
        ', এখন ৳'+p.price+' (হোল্ডের দামই থাকবে)');});
  return {ok:warnings.length===0,warnings:warnings};
}
function migrateHold(hold,index,branchId){
  var h=hold&&typeof hold==='object'?hold:{};
  var cart=Array.isArray(h.cart)?h.cart:[];
  var tot=calcTotals(cart,h.discount);
  return Object.assign({},h,{
    id:h.id||holdNumber(branchId,(Number(index)||0)+1),
    name:String(h.name||'').trim()||('Hold #'+((Number(index)||0)+1)),
    note:String(h.note||''),customerId:String(h.customerId||''),
    customerName:String(h.customerName||''),customerPhone:String(h.customerPhone||''),
    cart:cart,discount:Number(h.discount)||0,
    couponCode:normalizeCouponCode(h.couponCode||''),
    quotation:!!h.quotation,
    total:h.total!=null?round2(h.total):tot.total,
    itemCount:h.itemCount!=null?h.itemCount:tot.itemCount,
    lineCount:cart.length,heldBy:String(h.heldBy||''),
    branchId:h.branchId||sanitizeBranchId(branchId),
    deviceId:String(h.deviceId||''),heldAt:h.heldAt||''});
}


/* Baki aging + reminder drafts (বাকি বয়স ও মনে করিয়ে দেওয়া): FIFO
   allocation of payments/returns against oldest baki tranches first, so
   "কতদিনের বাকি" is honest, not just last-transaction date. Buckets
   0-7 / 8-30 / 31-60 / 61-90 / 90+ / unknown-date; remaining always
   reconciles to the live balance (undated opening -> unknown bucket,
   ledger over balance -> oldest trimmed as assumed paid). Reminders are
   DRAFTS only: WhatsApp link opens wa.me with text prefilled, SMS text
   is copied — this app never sends anything itself and logs only
   "opened/copied", never "sent". Pure; today is an input. */
function bakiDayDiff(fromDate,today){
  var a=Date.parse(String(fromDate||'').slice(0,10)+'T00:00:00Z');
  var b=Date.parse(String(today||'').slice(0,10)+'T00:00:00Z');
  if(isNaN(a)||isNaN(b))return null;
  return Math.max(0,Math.round((b-a)/86400000));
}
function bakiBucketKey(days){
  if(days==null)return 'unknown';
  if(days<=7)return 'd0_7'; if(days<=30)return 'd8_30';
  if(days<=60)return 'd31_60'; if(days<=90)return 'd61_90'; return 'd90p';
}
var BAKI_BUCKETS=[['d0_7','০–৭ দিন','0–7 days'],['d8_30','৮–৩০ দিন','8–30 days'],
  ['d31_60','৩১–৬০ দিন','31–60 days'],['d61_90','৬১–৯০ দিন','61–90 days'],
  ['d90p','৯০+ দিন','90+ days'],['unknown','তারিখ জানা নেই','date unknown']];
function bakiAging(customer,today){
  var c=customer||{},balance=round2(Math.max(0,Number(c.balance)||0));
  var buckets={};BAKI_BUCKETS.forEach(function(b){buckets[b[0]]=0;});
  var ledger=(c.ledger||[]).slice().sort(function(x,y){
    return String(x.date||'').localeCompare(String(y.date||''));});
  var tranches=[],lastPaymentDate='',lastBakiDate='';
  ledger.forEach(function(l){
    var amt=round2(Math.abs(Number(l.amount)||0)); if(!amt)return;
    var date=String(l.date||'').slice(0,10);
    if(l.type==='baki'){tranches.push({date:date,amount:amt,remaining:amt});
      if(date)lastBakiDate=date;}
    else if(l.type==='payment'||l.type==='return'){
      if(l.type==='payment'&&date)lastPaymentDate=date;
      var left=amt;
      for(var i=0;i<tranches.length&&left>0;i++){
        var take=Math.min(tranches[i].remaining,left);
        tranches[i].remaining=round2(tranches[i].remaining-take);
        left=round2(left-take);}
    }});
  tranches=tranches.filter(function(x){return x.remaining>0;});
  var remaining=round2(tranches.reduce(function(s,x){return s+x.remaining;},0));
  if(balance>remaining)tranches.unshift({date:'',amount:round2(balance-remaining),
    remaining:round2(balance-remaining)});
  else if(balance<remaining){var excess=round2(remaining-balance);
    for(var j=0;j<tranches.length&&excess>0;j++){
      var cut=Math.min(tranches[j].remaining,excess);
      tranches[j].remaining=round2(tranches[j].remaining-cut);
      excess=round2(excess-cut);}
    tranches=tranches.filter(function(x){return x.remaining>0;});}
  var oldestDate='',oldestDays=null;
  tranches.forEach(function(x){
    var days=x.date?bakiDayDiff(x.date,today):null;
    x.days=days; x.bucket=bakiBucketKey(days);
    buckets[x.bucket]=round2(buckets[x.bucket]+x.remaining);
    if(days!=null&&(oldestDays==null||days>oldestDays)){
      oldestDays=days;oldestDate=x.date;}});
  var limit=round2(c.limit),overLimit=limit>0&&balance>limit;
  var status=balance<=0?'none':(overLimit||(oldestDays!=null&&oldestDays>60))?'critical'
    :(oldestDays!=null&&oldestDays>30)?'overdue'
    :(oldestDays!=null&&oldestDays>7)?'due':'recent';
  var reminders=Array.isArray(c.reminders)?c.reminders:[];
  var lastReminder=reminders.length?reminders[reminders.length-1]:null;
  var daysSinceReminder=lastReminder?bakiDayDiff(lastReminder.date,today):null;
  return {customerId:c.id||'',balance:balance,limit:limit,overLimit:overLimit,
    utilisationPct:limit>0?Math.round(balance/limit*1000)/10:null,
    buckets:buckets,tranches:tranches,oldestDate:oldestDate,oldestDays:oldestDays,
    lastBakiDate:lastBakiDate,lastPaymentDate:lastPaymentDate,
    daysSincePayment:lastPaymentDate?bakiDayDiff(lastPaymentDate,today):null,
    status:status,phone:normalizeBdPhone(c.phone),
    lastReminder:lastReminder,daysSinceReminder:daysSinceReminder,
    reminderTooSoon:daysSinceReminder!=null&&daysSinceReminder<3};
}
function bakiAgingSummary(customers,today){
  var s={total:0,customers:0,due:0,overdue:0,critical:0,overLimit:0,noPhone:0,
    buckets:{}};BAKI_BUCKETS.forEach(function(b){s.buckets[b[0]]=0;});
  var rows=(customers||[]).map(function(c){
    var a=bakiAging(c,today);a.name=c.name||'';return a;})
    .filter(function(a){return a.balance>0;})
    .sort(function(x,y){return (y.oldestDays==null?-1:y.oldestDays)-
      (x.oldestDays==null?-1:x.oldestDays)||y.balance-x.balance;});
  rows.forEach(function(a){s.total=round2(s.total+a.balance);s.customers++;
    if(a.status==='due')s.due++; if(a.status==='overdue')s.overdue++;
    if(a.status==='critical')s.critical++; if(a.overLimit)s.overLimit++;
    if(!a.phone)s.noPhone++;
    BAKI_BUCKETS.forEach(function(b){
      s.buckets[b[0]]=round2(s.buckets[b[0]]+a.buckets[b[0]]);});});
  s.rows=rows;return s;
}
function bakiReminder(customer,shopName,today){
  var a=bakiAging(customer,today),errors=[];
  if(a.balance<=0)errors.push('এই কাস্টমারের বাকি নেই / No baki balance');
  if(!a.phone)errors.push('সঠিক মোবাইল নম্বর নেই / No valid BD mobile number');
  if(errors.length)return {ok:false,errors:errors,aging:a};
  var shop=String(shopName||'আমাদের দোকান').trim();
  var amt='৳'+a.balance.toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
  var ageLine=a.oldestDays!=null?(' সবচেয়ে পুরোনো বাকিটি '+a.oldestDays+' দিনের ('+a.oldestDate+')।'):'';
  var message='আসসালামু আলাইকুম '+(customer.name||'')+', '+shop+' থেকে মনে করিয়ে দিচ্ছি — আপনার বর্তমান বাকি '+amt+'।'+ageLine+
    ' সুবিধামতো সময়ে দোকানে এসে অথবা bKash/Nagad-এ পরিশোধ করলে কৃতজ্ঞ থাকব। হিসাব নিয়ে কোনো প্রশ্ন বা ভুল মনে হলে জানাবেন, বিবরণী দেখিয়ে দেব। ধন্যবাদ।';
  var sms=shop+': আপনার বাকি '+amt+(a.oldestDays!=null?' ('+a.oldestDays+' দিনের পুরোনো বাকিসহ)':'')+
    '। সুবিধামতো পরিশোধ করুন। ভুল মনে হলে জানাবেন। ধন্যবাদ।';
  return {ok:true,errors:[],aging:a,phone:a.phone,phoneIntl:'880'+a.phone.slice(1),
    message:message,sms:sms,
    whatsappUrl:'https://wa.me/880'+a.phone.slice(1)+'?text='+encodeURIComponent(message)};
}
function bakiAgingCsv(customers,today){
  function q(v){var s=String(v==null?'':v);return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}
  var s=bakiAgingSummary(customers,today);
  var lines=['Customer,Phone,Balance,Limit,Status,Oldest date,Oldest days,Last payment,0-7,8-30,31-60,61-90,90+,Unknown date'];
  s.rows.forEach(function(a){lines.push([a.name,a.phone,a.balance,a.limit,a.status,
    a.oldestDate,a.oldestDays==null?'':a.oldestDays,a.lastPaymentDate,
    a.buckets.d0_7,a.buckets.d8_30,a.buckets.d31_60,a.buckets.d61_90,
    a.buckets.d90p,a.buckets.unknown].map(q).join(','));});
  return lines.join('\n');
}


/* ABC / dead-stock analysis (কোন পণ্য টাকা আনে, কোনটা তাকে আটকে আছে):
   Pareto class by NET revenue share in the window (A = up to ~80% of
   revenue, B = next ~15%, C = rest incl. zero-sale), dead = stock on
   hand but no sale for deadDays+ (or never sold), slow = 90+ days of
   cover at current velocity. Revenue is after % discount, coupon
   allocated pro-rata by line value, minus returns refunded in window;
   quotations never count. Capital locked = stock x cost, so the owner
   sees taka stuck on the shelf, not just unit counts. Pure; today and
   window are inputs, inputs untouched. No new collection/sync event. */
function abcAnalysis(products,sales,returns,opts){
  var o=opts||{};
  var win=Math.max(1,Math.min(365,Math.floor(Number(o.windowDays)||90)));
  var deadDays=Math.max(1,Math.floor(Number(o.deadDays)||60));
  var today=String(o.today||'').slice(0,10);
  var endMs=today?Date.parse(today+'T00:00:00Z'):NaN;
  var startMs=isNaN(endMs)?NaN:endMs-(win-1)*864e5;
  function inWin(d){d=String(d||'').slice(0,10);if(!d)return false;
    if(isNaN(endMs))return true;var ms=Date.parse(d+'T00:00:00Z');
    return !isNaN(ms)&&ms>=startMs&&ms<=endMs;}
  var agg={};
  function slot(id){if(!agg[id])agg[id]={soldQty:0,revenue:0,profit:0,lastSaleDate:''};
    return agg[id];}
  (sales||[]).forEach(function(sale){
    if(!sale||sale.quotation)return;
    var date=String(sale.date||'').slice(0,10);
    var items=sale.items||[];
    var sub=items.reduce(function(a,l){return a+(Number(l.price)||0)*(Number(l.qty)||0);},0);
    var discF=1-Math.max(0,Math.min(100,Number(sale.discountPct)||0))/100;
    var coupon=sale.coupon?Math.max(0,Number(sale.coupon.amount)||0):0;
    items.forEach(function(l){
      if(!l||!l.productId)return;
      var s=slot(l.productId),qty=Number(l.qty)||0;
      if(date&&date>s.lastSaleDate)s.lastSaleDate=date;
      if(!inWin(date))return;
      var gross=(Number(l.price)||0)*qty;
      var net=gross*discF-(sub>0?coupon*gross/sub:0);
      s.soldQty=round3(s.soldQty+qty);
      s.revenue=round2(s.revenue+net);
      s.profit=round2(s.profit+net-qty*(Number(l.cost)||0));
    });});
  (returns||[]).forEach(function(r){
    if(!r||!inWin(r.date))return;
    (r.items||[]).forEach(function(l){
      if(!l||!l.productId)return;
      var s=slot(l.productId),qty=Number(l.qty)||0;
      var refund=l.refund!=null?Number(l.refund)||0:(Number(l.unitPrice)||0)*qty;
      s.soldQty=round3(s.soldQty-qty);
      s.revenue=round2(s.revenue-refund);
      s.profit=round2(s.profit-(refund-qty*(Number(l.cost)||0)));
    });});
  var rows=(products||[]).map(function(p){
    var s=agg[p.id]||{soldQty:0,revenue:0,profit:0,lastSaleDate:''};
    var stock=round3(Number(p.stock)||0),cost=round2(p.cost);
    var soldQty=round3(Math.max(0,s.soldQty));
    var revenue=round2(Math.max(0,s.revenue));
    var perDay=round3(soldQty/win);
    var daysCover=perDay>0?round2(stock/perDay):null;
    var daysSince=s.lastSaleDate&&today?bakiDayDiff(s.lastSaleDate,today):null;
    var status;
    if(stock<=0)status=soldQty>0?'out':'empty';
    else if(!s.lastSaleDate||(daysSince!=null&&daysSince>=deadDays))status='dead';
    else if(daysCover!=null&&daysCover>90)status='slow';
    else status='ok';
    return {productId:p.id,nameBn:p.nameBn||'',nameEn:p.nameEn||'',
      category:p.category||'',unit:normalizeUnit(p.unit),cost:cost,
      price:round2(p.price),stock:stock,capitalLocked:round2(stock*cost),
      soldQty:soldQty,revenue:revenue,profit:round2(s.profit),
      marginPct:revenue>0?Math.round(s.profit/revenue*1000)/10:null,
      perDay:perDay,daysCover:daysCover,lastSaleDate:s.lastSaleDate,
      daysSinceSale:daysSince,status:status,abcClass:'C',
      sharePct:0,cumulativePct:0,
      sellThroughPct:(soldQty+stock)>0?Math.round(soldQty/(soldQty+stock)*1000)/10:null};
  });
  rows.sort(function(a,b){return b.revenue-a.revenue||b.profit-a.profit||
    String(a.nameEn).localeCompare(String(b.nameEn));});
  var totalRevenue=round2(rows.reduce(function(a,r){return a+r.revenue;},0));
  var cum=0;
  rows.forEach(function(r){
    var before=totalRevenue>0?cum/totalRevenue*100:100;
    r.abcClass=r.revenue<=0?'C':before<80?'A':before<95?'B':'C';
    cum=round2(cum+r.revenue);
    r.sharePct=totalRevenue>0?Math.round(r.revenue/totalRevenue*1000)/10:0;
    r.cumulativePct=totalRevenue>0?Math.round(cum/totalRevenue*1000)/10:0;
    r.action=r.status==='dead'?'clearance':r.status==='slow'?'stop-reorder'
      :r.status==='out'&&r.abcClass==='A'?'restock-now'
      :r.abcClass==='A'?'protect':r.abcClass==='B'?'watch':'review';
  });
  var classes={A:{count:0,revenue:0,sharePct:0},B:{count:0,revenue:0,sharePct:0},
    C:{count:0,revenue:0,sharePct:0}};
  var dead=rows.filter(function(r){return r.status==='dead';})
    .sort(function(a,b){return b.capitalLocked-a.capitalLocked;});
  var slow=rows.filter(function(r){return r.status==='slow';});
  rows.forEach(function(r){var c=classes[r.abcClass];c.count++;
    c.revenue=round2(c.revenue+r.revenue);});
  ['A','B','C'].forEach(function(k){classes[k].sharePct=totalRevenue>0?
    Math.round(classes[k].revenue/totalRevenue*1000)/10:0;});
  var stockValue=round2(rows.reduce(function(a,r){return a+r.capitalLocked;},0));
  var deadCapital=round2(dead.reduce(function(a,r){return a+r.capitalLocked;},0));
  return {windowDays:win,deadDays:deadDays,today:today,rows:rows,
    totalRevenue:totalRevenue,totalProfit:round2(rows.reduce(function(a,r){return a+r.profit;},0)),
    classes:classes,deadRows:dead,slowRows:slow,
    deadCount:dead.length,deadCapital:deadCapital,slowCount:slow.length,
    stockValue:stockValue,
    deadShareOfStockPct:stockValue>0?Math.round(deadCapital/stockValue*1000)/10:0};
}
function abcCsv(analysis){
  function q(v){var s=String(v==null?'':v);return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}
  var a=analysis||{},lines=[['Product','Category','ABC class','Status','Action',
    'Sold qty ('+(a.windowDays||90)+'d)','Unit','Net revenue','Share %','Cumulative %',
    'Est profit','Margin %','Stock','Capital locked','Per day','Days cover',
    'Last sale','Days since sale','Sell-through %'].join(',')];
  (a.rows||[]).forEach(function(r){lines.push([r.nameEn||r.nameBn,r.category,
    r.abcClass,r.status,r.action,r.soldQty,r.unit,r.revenue,r.sharePct,
    r.cumulativePct,r.profit,r.marginPct==null?'':r.marginPct,r.stock,
    r.capitalLocked,r.perDay,r.daysCover==null?'':r.daysCover,r.lastSaleDate,
    r.daysSinceSale==null?'':r.daysSinceSale,
    r.sellThroughPct==null?'':r.sellThroughPct].map(q).join(','));});
  return lines.join('\n');
}


/* Price control: every retail/cost/wholesale change is a reason-coded,
   margin-checked record (PRC-<branch>-<seq>) — never a silent edit.
   Below-cost pricing and jumps of 10%+ are flagged requiresPin so the UI
   demands a supervisor; bulk % updates are previewed by bulkPricePlan
   before anything moves. Pure functions: a future server re-validates
   the same record against its product master (optimistic version). */
var PRICE_CHANGE_REASONS=[
  {id:'supplier_cost',bn:'সাপ্লায়ারের দাম বদলেছে',en:'Supplier cost changed'},
  {id:'supplier_price_list',bn:'সাপ্লায়ার price list (CSV import)',en:'Supplier price list import'},
  {id:'market',bn:'বাজারদর বদলেছে',en:'Market price changed'},
  {id:'promotion',bn:'অফার / প্রমোশন',en:'Promotion'},
  {id:'clearance',bn:'স্টক ছাড় (clearance)',en:'Clearance'},
  {id:'correction',bn:'ভুল দাম ঠিক করা',en:'Price correction'},
  {id:'other',bn:'অন্যান্য',en:'Other'}];
function priceChangeNumber(branchId,seq){
  var n=String(Math.max(1,Number(seq)||1));while(n.length<6)n='0'+n;
  return 'PRC-'+sanitizeBranchId(branchId)+'-'+n;}
function priceReasonLabel(reason){
  var r=PRICE_CHANGE_REASONS.find(function(x){return x.id===reason;});
  return r?(r.bn+' / '+r.en):String(reason||'');}
function marginPct(price,cost){
  price=Number(price)||0;cost=Number(cost)||0;
  if(!(price>0))return null;
  return round2((price-cost)/price*100);}
function makePriceChange(input,product,branchId,seq,dateStr,by){
  input=input||{};var errors=[];
  if(!product||!product.id)errors.push('Select a product / পণ্য বেছে দিন');
  function pick(v,fallback){return (v===undefined||v===''||v===null)?fallback:Number(v);}
  var oldPrice=round2(product?product.price:0),oldCost=round2(product?product.cost:0),
      oldWholesale=round2(product?product.wholesale:0);
  var newPrice=round2(pick(input.newPrice,oldPrice));
  var newCost=round2(pick(input.newCost,oldCost));
  var newWholesale=round2(pick(input.newWholesale,oldWholesale));
  if(!(newPrice>0))errors.push('New price must be more than 0 / নতুন দাম ০-এর বেশি হতে হবে');
  if(!(newCost>=0))errors.push('Cost cannot be negative / খরচ ঋণাত্মক হতে পারে না');
  if(!(newWholesale>=0))errors.push('Wholesale cannot be negative / পাইকারি দাম ঋণাত্মক হতে পারে না');
  var wholesaleExplicit=!(input.newWholesale===undefined||input.newWholesale===''||input.newWholesale===null);
  if(newWholesale>0&&newPrice>0&&newWholesale>newPrice){
    if(wholesaleExplicit)
      errors.push('Wholesale cannot exceed retail price / পাইকারি দাম খুচরা দামের বেশি হতে পারে না');
    else newWholesale=newPrice; // clearance below old wholesale caps wholesale too, recorded in the PRC
  }
  var reason=String(input.reason||'').trim(),note=String(input.note||'').trim();
  if(!reason)errors.push('Price-change reason is required / দাম বদলের কারণ বেছে দিন');
  else if(!PRICE_CHANGE_REASONS.some(function(x){return x.id===reason;}))
    errors.push('Unknown price-change reason: '+reason);
  if(reason==='other'&&!note)errors.push('Note is required for Other / অন্যান্য হলে note লিখুন');
  if(product&&newPrice===oldPrice&&newCost===oldCost&&newWholesale===oldWholesale)
    errors.push('Nothing changed — new price/cost/wholesale equals current / কোনো বদল হয়নি');
  if(errors.length)return {ok:false,errors:errors,record:null,requiresPin:false};
  var changePct=oldPrice>0?round2((newPrice-oldPrice)/oldPrice*100):100;
  var costChangePct=oldCost>0?round2((newCost-oldCost)/oldCost*100):(newCost>0?100:0);
  var belowCost=newPrice<newCost;
  var stock=round3(product.stock);
  var record={id:priceChangeNumber(branchId,seq),branchId:sanitizeBranchId(branchId),
    date:String(dateStr||'').slice(0,10),productId:product.id,
    productName:product.nameBn||product.nameEn||'',nameBn:product.nameBn||'',
    nameEn:product.nameEn||'',category:product.category||'',unit:normalizeUnit(product.unit),
    oldPrice:oldPrice,newPrice:newPrice,oldCost:oldCost,newCost:newCost,
    oldWholesale:oldWholesale,newWholesale:newWholesale,
    changePct:changePct,costChangePct:costChangePct,
    marginBeforePct:marginPct(oldPrice,oldCost),marginAfterPct:marginPct(newPrice,newCost),
    belowCost:belowCost,stockAtChange:stock,
    retailValueImpact:round2(stock*(newPrice-oldPrice)),
    stockCostImpact:round2(stock*(newCost-oldCost)),
    reason:reason,reasonLabel:priceReasonLabel(reason),note:note,
    bulkId:String(input.bulkId||''),by:String(by||'')};
  return {ok:true,errors:[],record:record,
    requiresPin:belowCost||Math.abs(changePct)>=10||Math.abs(costChangePct)>=20};}
function applyPriceChange(product,record){
  if(!product||!record)return product;
  var next=JSON.parse(JSON.stringify(product));
  next.price=round2(record.newPrice);next.cost=round2(record.newCost);
  next.wholesale=round2(record.newWholesale);
  next.lastPriceChangeAt=record.date;next.lastPriceChangeId=record.id;
  return next;}
function bulkPricePlan(products,opts){
  opts=opts||{};var pct=Number(opts.pct)||0;
  var roundTo=[0,1,5,10].indexOf(Number(opts.roundTo))>=0?Number(opts.roundTo):0;
  var category=String(opts.category||'').trim();
  var rows=[],errors=[];
  if(!pct||pct<-50||pct>100)errors.push('Bulk change must be between -50% and +100% (not 0)');
  (products||[]).forEach(function(p){
    if(!p||(category&&p.category!==category))return;
    var raw=(Number(p.price)||0)*(1+pct/100);
    var np=roundTo?Math.round(raw/roundTo)*roundTo:round2(raw);
    np=round2(np); if(!(np>0))np=round2(raw);
    if(np===round2(p.price))return;
    rows.push({productId:p.id,productName:p.nameBn||p.nameEn||'',category:p.category||'',
      unit:normalizeUnit(p.unit),oldPrice:round2(p.price),newPrice:np,cost:round2(p.cost),
      wholesale:round2(p.wholesale),newWholesale:Math.min(round2(p.wholesale),np),stock:round3(p.stock),
      changePct:round2(p.price)>0?round2((np-round2(p.price))/round2(p.price)*100):100,
      marginAfterPct:marginPct(np,p.cost),belowCost:np<round2(p.cost),
      retailValueImpact:round2(round3(p.stock)*(np-round2(p.price)))});});
  return {ok:errors.length===0,errors:errors,rows:rows,pct:pct,category:category,roundTo:roundTo,
    count:rows.length,belowCostCount:rows.filter(function(r){return r.belowCost;}).length,
    retailValueImpact:round2(rows.reduce(function(a,r){return a+r.retailValueImpact;},0))};}
function summarizePriceChanges(records,from,to){
  var out={count:0,up:0,down:0,belowCost:0,bulk:0,retailValueImpact:0,byReason:{}};
  (records||[]).forEach(function(r){if(!r)return;
    var d=String(r.date||'').slice(0,10);
    if(from&&d<from)return; if(to&&d>to)return;
    out.count++; if(r.newPrice>r.oldPrice)out.up++; else if(r.newPrice<r.oldPrice)out.down++;
    if(r.belowCost)out.belowCost++; if(r.bulkId)out.bulk++;
    out.retailValueImpact=round2(out.retailValueImpact+(Number(r.retailValueImpact)||0));
    var k=r.reason||'other';
    if(!out.byReason[k])out.byReason[k]={reason:k,count:0};
    out.byReason[k].count++;});
  return out;}
function priceHistoryCsv(records){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Change ID','Date','Product','Category','Old price','New price','Change %',
    'Old cost','New cost','Old wholesale','New wholesale','Margin after %','Below cost',
    'Stock at change','Retail value impact','Reason','Bulk ID','By','Note']];
  (records||[]).forEach(function(r){rows.push([r.id,r.date,r.productName||r.nameBn||'',
    r.category||'',round2(r.oldPrice),round2(r.newPrice),r.changePct,round2(r.oldCost),
    round2(r.newCost),round2(r.oldWholesale),round2(r.newWholesale),
    r.marginAfterPct==null?'':r.marginAfterPct,r.belowCost?'yes':'no',
    round3(r.stockAtChange),round2(r.retailValueImpact),r.reason||'',r.bulkId||'',
    r.by||'',r.note||'']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}
/* Supplier price-list import (CSV): a supplier sends a sheet of new
   costs; the shop previews every row before anything changes.
   Columns: barcode,name,cost,price,wholesale,packSize (header
   required, case-insensitive, common aliases accepted, extra columns
   ignored). Cost is required > 0; price/wholesale/packSize optional
   > 0 when present. Matching is barcode first, then exact trimmed
   case-insensitive name (nameEn or nameBn). Applying updates
   cost/price/wholesale/packSize + preferred supplier (supplierId)
   only — never stock, batches, supplier due or credit — and writes
   one PRC record per price/cost/wholesale change (reason
   supplier_price_list, shared importId as bulkId) so the existing
   PRICE_CHANGED sync + price history carry it. Pure: inputs are
   never mutated, so a future server runs the same plan/apply. */
var SUPPLIER_PRICE_ALIASES={
  barcode:['barcode','ean','sku','code','itemcode'],
  name:['name','product','productname','nameen','namebn','item','itemname'],
  cost:['cost','unitcost','purchaseprice','buyingprice','rate','supplierprice'],
  price:['price','retail','retailprice','sellingprice','mrp','saleprice'],
  wholesale:['wholesale','wholesaleprice','tradeprice'],
  packSize:['packsize','pack','packqty','cartonsize','caseqty']};
function supplierPriceHeaderKey(h){
  var k=String(h==null?'':h).toLowerCase().replace(/[^a-z0-9]/g,'');
  var fields=Object.keys(SUPPLIER_PRICE_ALIASES);
  for(var i=0;i<fields.length;i++)
    if(SUPPLIER_PRICE_ALIASES[fields[i]].indexOf(k)>=0)return fields[i];
  return '';}
function parseCsvRecords(text,delim){
  delim=delim||',';
  var s=String(text==null?'':text).replace(/^\ufeff/,'');
  var records=[],row=[],field='',inQuotes=false,line=1,rowLine=1,started=false;
  function endField(){row.push(field);field='';}
  function endRow(){endField();records.push({line:rowLine,cells:row});row=[];started=false;}
  for(var i=0;i<s.length;i++){
    var c=s[i];
    if(inQuotes){
      if(c==='"'){if(s[i+1]==='"'){field+='"';i++;}else inQuotes=false;}
      else{if(c==='\n')line++;field+=c;}
    }else if(c==='"'&&field===''){inQuotes=true;started=true;}
    else if(c===delim){endField();started=true;}
    else if(c==='\r'){if(s[i+1]==='\n')i++;endRow();line++;rowLine=line;}
    else if(c==='\n'){endRow();line++;rowLine=line;}
    else{field+=c;started=true;}
  }
  if(started||field!==''||row.length)endRow();
  return records;}
function supplierPriceNumber(raw){
  if(raw===undefined||raw===null)return null;
  var t=String(raw).trim().replace(/[৳,\s]/g,'');
  if(t==='')return null;
  var n=Number(t);
  return isFinite(n)?n:NaN;}
function parseSupplierPriceList(text){
  var records=parseCsvRecords(text).filter(function(r){
    return r.cells.some(function(c){return String(c).trim()!=='';});});
  if(!records.length)return {ok:false,rows:[],
    errors:['CSV খালি — headerসহ price list দিন / Empty CSV: a header row is required']};
  var header=records[0],col={};
  header.cells.forEach(function(h,i){
    var k=supplierPriceHeaderKey(h);
    if(k&&col[k]===undefined)col[k]=i;});
  var errors=[];
  if(col.cost===undefined)errors.push('Header-এ cost column নেই / Missing required cost column');
  if(col.barcode===undefined&&col.name===undefined)
    errors.push('Header-এ barcode বা name column লাগবে / Header needs a barcode or name column');
  if(errors.length)return {ok:false,rows:[],errors:errors};
  function cell(cells,field){
    return col[field]===undefined?'':String(cells[col[field]]==null?'':cells[col[field]]).trim();}
  var rows=records.slice(1).map(function(r){
    var row={line:r.line,barcode:cell(r.cells,'barcode'),name:cell(r.cells,'name'),
      cost:null,price:null,wholesale:null,packSize:null,errors:[]};
    if(!row.barcode&&!row.name)
      row.errors.push('barcode বা name একটি লাগবে / Barcode or name is required');
    row.cost=supplierPriceNumber(cell(r.cells,'cost'));
    if(row.cost===null||isNaN(row.cost)||!(row.cost>0))
      row.errors.push('cost ০-এর বেশি সংখ্যা হতে হবে / Cost must be a number greater than 0');
    else row.cost=round2(row.cost);
    ['price','wholesale','packSize'].forEach(function(f){
      var v=supplierPriceNumber(cell(r.cells,f));
      if(v===null)return;
      if(isNaN(v)||!(v>0))row.errors.push(f+' দিলে ০-এর বেশি হতে হবে / '+f+' must be greater than 0 when given');
      else row[f]=(f==='packSize'?round3(v):round2(v));});
    return row;});
  return {ok:true,rows:rows,errors:[]};}
function supplierPriceListTemplate(){
  return 'barcode,name,cost,price,wholesale,packSize\n'+
    '8801001000011,"Example product (delete this row)",450,495,470,12\n'+
    ',Another Example,80,,,\n';}
function planSupplierPriceImport(rows,products){
  var list=products||[];
  var byBarcode={},byName={};
  list.forEach(function(p){
    if(!p)return;
    var bc=String(p.barcode||'').trim();
    if(bc&&!byBarcode[bc])byBarcode[bc]=p;
    [p.nameEn,p.nameBn].forEach(function(n){
      var k=String(n||'').trim().toLowerCase(); if(!k)return;
      if(!byName[k])byName[k]=[];
      if(byName[k].indexOf(p)<0)byName[k].push(p);});});
  var seen={},planned=[];
  (rows||[]).forEach(function(r){
    var row={line:r.line||0,barcode:String(r.barcode||'').trim(),
      name:String(r.name||'').trim(),cost:(r.cost==null?null:round2(r.cost)),
      price:(r.price==null?null:round2(r.price)),
      wholesale:(r.wholesale==null?null:round2(r.wholesale)),
      packSize:(r.packSize==null?null:round3(r.packSize)),
      status:'invalid',matchedBy:'',productId:'',productName:'',
      oldCost:null,newCost:(r.cost==null?null:round2(r.cost)),
      costChangePct:null,oldPrice:null,effectivePrice:null,
      marginWarning:false,unchanged:false,requiresPin:false,
      warnings:[],errors:(r.errors||[]).slice()};
    if(!(row.cost>0)&&!row.errors.length)
      row.errors.push('cost ০-এর বেশি সংখ্যা হতে হবে / Cost must be a number greater than 0');
    ['price','wholesale','packSize'].forEach(function(f){
      if(row[f]!==null&&!(row[f]>0))
        row.errors.push(f+' দিলে ০-এর বেশি হতে হবে / '+f+' must be greater than 0 when given');});
    if(!row.barcode&&!row.name&&!row.errors.length)
      row.errors.push('barcode বা name একটি লাগবে / Barcode or name is required');
    if(row.errors.length){planned.push(row);return;}
    var p=null;
    if(row.barcode&&byBarcode[row.barcode]){p=byBarcode[row.barcode];row.matchedBy='barcode';}
    if(!p&&row.name){
      var hits=byName[row.name.toLowerCase()]||[];
      if(hits.length>1){
        row.status='ambiguous';
        row.errors.push('একই নামে '+hits.length+'টি পণ্য — barcode দিয়ে নির্দিষ্ট করুন / Name matches '+hits.length+' products, use barcode');
        planned.push(row);return;}
      if(hits.length===1){p=hits[0];row.matchedBy='name';}}
    if(!p){row.status='unmatched';
      row.errors.push('পণ্য পাওয়া যায়নি / No product matches this barcode/name');
      planned.push(row);return;}
    row.productId=p.id;row.productName=p.nameBn||p.nameEn||'';
    row.oldCost=round2(p.cost);row.oldPrice=round2(p.price);
    row.effectivePrice=row.price!==null?row.price:round2(p.price);
    row.costChangePct=row.oldCost>0?round2((row.newCost-row.oldCost)/row.oldCost*100):100;
    if(row.wholesale!==null&&row.wholesale>row.effectivePrice){
      row.errors.push('wholesale খুচরা দামের বেশি হতে পারে না / Wholesale cannot exceed retail price');
      planned.push(row);return;}
    if(seen[p.id]){row.status='duplicate';
      row.errors.push('একই পণ্য আগের লাইনে আছে — এই লাইন বাদ / Duplicate product row, skipped');
      planned.push(row);return;}
    seen[p.id]=true;
    row.status='ready';
    row.marginWarning=row.newCost>=row.effectivePrice;
    if(row.marginWarning)row.warnings.push(
      '⚠️ নতুন cost বিক্রির দামের সমান/বেশি — margin থাকবে না / New cost is at or above selling price');
    row.unchanged=row.newCost===row.oldCost&&
      (row.price===null||row.price===row.oldPrice)&&
      (row.wholesale===null||row.wholesale===round2(p.wholesale))&&
      (row.packSize===null||row.packSize===round3(p.packSize||1));
    var pricePct=row.price!==null&&row.oldPrice>0?
      Math.abs(round2((row.price-row.oldPrice)/row.oldPrice*100)):0;
    row.requiresPin=row.marginWarning||pricePct>=10||Math.abs(row.costChangePct)>=20;
    planned.push(row);});
  function count(st){return planned.filter(function(r){return r.status===st;}).length;}
  var ready=planned.filter(function(r){return r.status==='ready';});
  return {rows:planned,summary:{total:planned.length,ready:ready.length,
    unmatched:count('unmatched'),duplicate:count('duplicate'),
    invalid:count('invalid'),ambiguous:count('ambiguous'),
    marginWarnings:ready.filter(function(r){return r.marginWarning;}).length,
    unchanged:ready.filter(function(r){return r.unchanged;}).length,
    requiresPin:ready.some(function(r){return r.requiresPin;})}};}
function applySupplierPriceImport(plan,products,opts){
  opts=opts||{};
  var supplierId=String(opts.supplierId||'').trim();
  var importId=String(opts.importId||('SPL-'+String(opts.date||'').replace(/-/g,'')));
  var seq=Math.max(1,Number(opts.seqStart)||1);
  var byId={};(products||[]).forEach(function(p){if(p)byId[p.id]=p;});
  var next=(products||[]).slice(),records=[],applied=[],skipped=0,warnings=0;
  ((plan&&plan.rows)||[]).forEach(function(row){
    if(row.status!=='ready'){skipped++;return;}
    var p=byId[row.productId]; if(!p){skipped++;return;}
    var idx=next.indexOf(p);
    var updated=JSON.parse(JSON.stringify(p));
    var priceTouched=row.newCost!==round2(p.cost)||
      (row.price!==null&&row.price!==round2(p.price))||
      (row.wholesale!==null&&row.wholesale!==round2(p.wholesale));
    var packTouched=row.packSize!==null&&row.packSize!==round3(p.packSize||1);
    var supplierTouched=!!supplierId&&String(p.supplierId||'')!==supplierId;
    if(!priceTouched&&!packTouched&&!supplierTouched){skipped++;return;}
    var record=null;
    if(priceTouched){
      var r=makePriceChange({newCost:row.newCost,
        newPrice:(row.price===null?undefined:row.price),
        newWholesale:(row.wholesale===null?undefined:row.wholesale),
        reason:'supplier_price_list',bulkId:importId,
        note:'Supplier price list'+(opts.supplierName?' — '+opts.supplierName:'')+
          ' (line '+row.line+')'},
        p,opts.branchId,seq,opts.date,opts.by);
      if(!r.ok){skipped++;return;}
      record=r.record;seq++;
      updated=applyPriceChange(updated,record);
      records.push(record);}
    if(packTouched)updated.packSize=row.packSize;
    if(supplierTouched)updated.supplierId=supplierId;
    next[idx]=updated;byId[p.id]=updated;
    if(row.marginWarning)warnings++;
    applied.push({productId:p.id,productName:row.productName,line:row.line,
      oldCost:row.oldCost,newCost:row.newCost,costChangePct:row.costChangePct,
      marginWarning:row.marginWarning,prcId:record?record.id:''});});
  return {products:next,records:records,applied:applied,
    appliedCount:applied.length,skipped:skipped,warnings:warnings,
    importId:importId,nextSeq:seq};}

/* Product Excel/CSV import (run81): a new shop's opening catalogue
   arrives as a spreadsheet. Accepts CSV, TSV/semicolon (Excel paste),
   Excel .xls HTML tables and .xlsx (sheet XML parsed here; the UI
   unzips). Header required, aliases EN+BN, Bangla digits accepted.
   Preview is mandatory in the UI. Barcode match = existing product:
   mode 'update' (info/prices only, stock untouched, default),
   'addstock' (also add stock as a new FEFO batch) or 'skip'.
   No-barcode exact-name match is skipped, never guessed. New rows
   get opening stock as one batch. Pure: inputs never mutated. */
var PRODUCT_IMPORT_ALIASES={
  nameBn:['namebn','banglaname','নাম','বাংলানাম','পণ্যেরনাম'],
  nameEn:['nameen','englishname','name','product','productname','item','itemname'],
  barcode:['barcode','ean','sku','code','itemcode','বারকোড'],
  category:['category','group','ক্যাটাগরি','বিভাগ'],
  cost:['cost','unitcost','purchaseprice','buyingprice','ক্রয়মূল্য','কেনাদাম'],
  price:['price','retail','retailprice','sellingprice','mrp','saleprice','বিক্রিরদাম','দাম'],
  wholesale:['wholesale','wholesaleprice','tradeprice','পাইকারি','পাইকারিদাম'],
  vatRate:['vat','vatrate','vat%','ভ্যাট'],
  unit:['unit','uom','একক'],
  stock:['stock','qty','quantity','openingstock','স্টক','পরিমাণ'],
  lowAt:['lowat','reorderpoint','minstock','কমস্টক'],
  expiry:['expiry','expirydate','expdate','মেয়াদ'],
  packSize:['packsize','pack','packqty','cartonsize'],
  parLevel:['parlevel','targetstock','par'],
  leadDays:['leaddays','leadtime']};
function productImportHeaderKey(h){
  var k=String(h==null?'':h).trim().toLowerCase().replace(/[\s_\-()]/g,'');
  var fields=Object.keys(PRODUCT_IMPORT_ALIASES);
  for(var i=0;i<fields.length;i++)
    if(PRODUCT_IMPORT_ALIASES[fields[i]].indexOf(k)>=0)return fields[i];
  return '';}
function productImportNumber(raw){
  if(raw===undefined||raw===null)return null;
  var t=String(raw).trim().replace(/[০-৯]/g,function(c){
    return '০১২৩৪৫৬৭৮৯'.indexOf(c);}).replace(/[৳,\s%]/g,'');
  if(t==='')return null;
  var n=Number(t); return isFinite(n)?n:NaN;}
function productImportExpiry(raw){
  var t=String(raw==null?'':raw).trim(); if(!t)return '';
  var m=t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if(m)return m[1]+'-'+('0'+m[2]).slice(-2)+'-'+('0'+m[3]).slice(-2);
  m=t.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if(m)return m[3]+'-'+('0'+m[2]).slice(-2)+'-'+('0'+m[1]).slice(-2);
  var n=Number(t);
  if(isFinite(n)&&n>20000&&n<80000){ /* Excel serial date */
    return new Date(Date.UTC(1899,11,30)+Math.floor(n)*864e5).toISOString().slice(0,10);}
  return null;}
function productImportFromRecords(records){
  records=(records||[]).filter(function(r){
    return r&&r.cells&&r.cells.some(function(c){return String(c).trim()!=='';});});
  if(!records.length)return {ok:false,rows:[],errors:[
    'ফাইল খালি — headerসহ পণ্যের তালিকা দিন / Empty file: a header row is required']};
  var col={};
  records[0].cells.forEach(function(h,i){
    var k=productImportHeaderKey(h);
    if(k&&col[k]===undefined)col[k]=i;});
  var errors=[];
  if(col.nameBn===undefined&&col.nameEn===undefined)
    errors.push('Header-এ name/nameBn column লাগবে / Header needs a name column');
  if(col.price===undefined)
    errors.push('Header-এ price column লাগবে / Header needs a price column');
  if(errors.length)return {ok:false,rows:[],errors:errors};
  if(records.length-1>2000)return {ok:false,rows:[],errors:[
    'একবারে সর্বোচ্চ ২০০০ লাইন / Maximum 2000 rows per import']};
  function cell(cells,f){return col[f]===undefined?'':String(cells[col[f]]==null?'':cells[col[f]]).trim();}
  var rows=records.slice(1).map(function(r){
    var row={line:r.line||0,nameBn:cell(r.cells,'nameBn'),nameEn:cell(r.cells,'nameEn'),
      barcode:cell(r.cells,'barcode').replace(/\s/g,''),category:cell(r.cells,'category'),
      unit:normalizeUnit(cell(r.cells,'unit')||'pcs'),expiryRaw:cell(r.cells,'expiry'),
      cost:null,price:null,wholesale:null,vatRate:null,stock:null,lowAt:null,
      packSize:null,parLevel:null,leadDays:null,expiry:'',errors:[],warnings:[]};
    if(!row.nameBn&&!row.nameEn)row.errors.push('পণ্যের নাম লাগবে / Product name is required');
    row.price=productImportNumber(cell(r.cells,'price'));
    if(row.price===null||isNaN(row.price)||!(row.price>0))
      row.errors.push('price ০-এর বেশি সংখ্যা হতে হবে / Price must be a number greater than 0');
    else row.price=round2(row.price);
    [['cost',2],['wholesale',2],['vatRate',2],['stock',3],['lowAt',3],
     ['packSize',3],['parLevel',3],['leadDays',0]].forEach(function(pair){
      var v=productImportNumber(cell(r.cells,pair[0]));
      if(v===null)return;
      if(isNaN(v)||v<0)row.errors.push(pair[0]+' ঋণাত্মক/ভুল সংখ্যা হতে পারবে না / '+pair[0]+' cannot be negative or invalid');
      else row[pair[0]]=pair[1]===3?round3(v):(pair[1]===2?round2(v):Math.round(v));});
    if(row.vatRate!==null&&row.vatRate>100)
      row.errors.push('VAT ০–১০০% হতে হবে / VAT must be 0-100%');
    if(row.wholesale!==null&&row.price!==null&&row.wholesale>row.price)
      row.errors.push('wholesale খুচরা দামের বেশি হতে পারে না / Wholesale cannot exceed retail price');
    if(row.stock!==null&&row.stock>0&&!validateQtyForUnit(row.stock,row.unit).ok)
      row.errors.push(validateQtyForUnit(row.stock,row.unit).errors[0]);
    var exp=productImportExpiry(row.expiryRaw);
    if(exp===null)row.errors.push('মেয়াদের তারিখ বোঝা যায়নি (YYYY-MM-DD দিন) / Expiry date not understood, use YYYY-MM-DD');
    else row.expiry=exp;
    if(row.cost!==null&&row.price!==null&&row.cost>=row.price)
      row.warnings.push('⚠️ cost বিক্রির দামের সমান/বেশি — margin থাকবে না / Cost is at or above selling price');
    return row;});
  return {ok:true,rows:rows,errors:[]}; }
function productImportHtmlRecords(text){
  function dec(s){return String(s).replace(/<[^>]*>/g,' ')
    .replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<')
    .replace(/&gt;/gi,'>').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'")
    .replace(/\s+/g,' ').trim();}
  var records=[],trRe=/<tr[^>]*>([\s\S]*?)<\/tr>/gi,m,line=0;
  while((m=trRe.exec(String(text)))!==null){line++;
    var cells=[],tdRe=/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi,t;
    while((t=tdRe.exec(m[1]))!==null)cells.push(dec(t[1]));
    if(cells.length)records.push({line:line,cells:cells});}
  return records;}
function parseProductImport(text){
  var s=String(text==null?'':text).replace(/^\ufeff/,'');
  if(/<table[\s>]/i.test(s)||/<tr[\s>]/i.test(s))
    return productImportFromRecords(productImportHtmlRecords(s));
  var first=s.split(/\r?\n/)[0]||'';
  var delim=first.indexOf('\t')>=0?'\t':((first.split(';').length>first.split(',').length)?';':',');
  return productImportFromRecords(parseCsvRecords(s,delim));}
function xlsxXmlDecode(s){return String(s==null?'':s)
  .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"')
  .replace(/&apos;/g,"'").replace(/&#x([0-9a-f]+);/gi,function(_,h){return String.fromCharCode(parseInt(h,16));})
  .replace(/&#(\d+);/g,function(_,d){return String.fromCharCode(Number(d));})
  .replace(/&amp;/g,'&');}
function xlsxSharedStrings(xml){
  if(!xml)return [];
  var out=[],siRe=/<si>([\s\S]*?)<\/si>/g,m;
  while((m=siRe.exec(String(xml)))!==null){
    var parts=[],tRe=/<t[^>]*>([\s\S]*?)<\/t>/g,t;
    while((t=tRe.exec(m[1]))!==null)parts.push(xlsxXmlDecode(t[1]));
    out.push(parts.join(''));}
  return out;}
function xlsxSheetRecords(sheetXml,shared){
  var records=[],rowRe=/<row[^>]*?(?:\sr="(\d+)")?[^>]*>([\s\S]*?)<\/row>/g,m;
  function colIdx(ref){var letters=String(ref||'').replace(/[^A-Z]/gi,'').toUpperCase(),n=0;
    for(var i=0;i<letters.length;i++)n=n*26+(letters.charCodeAt(i)-64);
    return n-1;}
  while((m=rowRe.exec(String(sheetXml||'')))!==null){
    var cells=[],cRe=/<c\s+([^>]*)>([\s\S]*?)<\/c>|<c\s+([^>]*)\/>/g,c;
    while((c=cRe.exec(m[2]))!==null){
      var attrs=c[1]||c[3]||'',inner=c[2]||'';
      var ref=(attrs.match(/\sr="([A-Z]+\d+)"/i)||[])[1]||'';
      var type=(attrs.match(/\st="([^"]+)"/)||[])[1]||'';
      var v=(inner.match(/<v>([\s\S]*?)<\/v>/)||[])[1];
      var val='';
      if(type==='s'&&v!==undefined)val=(shared||[])[Number(v)]||'';
      else if(type==='inlineStr'){
        var parts=[],tRe=/<t[^>]*>([\s\S]*?)<\/t>/g,t;
        while((t=tRe.exec(inner))!==null)parts.push(xlsxXmlDecode(t[1]));
        val=parts.join('');}
      else if(v!==undefined)val=xlsxXmlDecode(v);
      var idx=ref?colIdx(ref):cells.length;
      while(cells.length<idx)cells.push('');
      cells[idx]=val;}
    records.push({line:Number(m[1])||records.length+1,cells:cells});}
  return records;}
function parseProductImportXlsx(sharedXml,sheetXml){
  return productImportFromRecords(
    xlsxSheetRecords(sheetXml,xlsxSharedStrings(sharedXml)));}
function productImportTemplate(){
  return 'nameBn,nameEn,barcode,category,cost,price,wholesale,vatRate,unit,stock,lowAt,expiry,packSize\n'+
    '"উদাহরণ পণ্য (এই লাইন মুছুন)","Example product (delete this row)",8801001000011,স্ন্যাকস,80,100,92,5,pcs,24,6,2027-06-30,12\n'+
    'খোলা চাল,Loose Rice,,চাল ও ডাল,78,92,88,0,kg,250.5,30,,5\n';}
function productImportTemplateXls(){
  var head=['nameBn','nameEn','barcode','category','cost','price','wholesale','vatRate','unit','stock','lowAt','expiry','packSize'];
  var row=['উদাহরণ পণ্য (এই লাইন মুছুন)','Example product (delete this row)','8801001000011','স্ন্যাকস',80,100,92,5,'pcs',24,6,'2027-06-30',12];
  function tr(cells,tag){return '<tr>'+cells.map(function(c){
    return '<'+tag+'>'+String(c).replace(/&/g,'&amp;').replace(/</g,'&lt;')+'</'+tag+'>';}).join('')+'</tr>';}
  return '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table>'+
    tr(head,'th')+tr(row,'td')+'</table></body></html>';}
function planProductImport(rows,products,opts){
  opts=opts||{};
  var mode=['update','addstock','skip'].indexOf(opts.mode)>=0?opts.mode:'update';
  var byBarcode={},byName={};
  (products||[]).forEach(function(p){if(!p)return;
    var bc=String(p.barcode||'').trim(); if(bc&&!byBarcode[bc])byBarcode[bc]=p;
    [p.nameBn,p.nameEn].forEach(function(n){
      var k=String(n||'').trim().toLowerCase(); if(!k)return;
      if(!byName[k])byName[k]=[]; if(byName[k].indexOf(p)<0)byName[k].push(p);});});
  var seenBarcode={},seenName={},planned=[];
  (rows||[]).forEach(function(r){
    var row=JSON.parse(JSON.stringify(r));
    row.status='invalid';row.productId='';row.productName='';row.mode=mode;
    row.warnings=row.warnings||[];row.errors=row.errors||[];
    if(row.errors.length){planned.push(row);return;}
    if(row.barcode&&seenBarcode[row.barcode]){row.status='duplicate';
      row.errors.push('একই barcode আগের লাইনে আছে — এই লাইন বাদ / Duplicate barcode in file, skipped');
      planned.push(row);return;}
    var nameKey=String(row.nameBn||row.nameEn||'').trim().toLowerCase();
    if(row.barcode)seenBarcode[row.barcode]=true;
    var existing=row.barcode?byBarcode[row.barcode]:null;
    if(existing){
      row.productId=existing.id;row.productName=existing.nameBn||existing.nameEn||'';
      if(mode==='skip'){row.status='exists';
        row.warnings.push('barcode আগেই আছে — বাদ দেওয়া হবে / Barcode already exists, will skip');}
      else{row.status='update';
        row.warnings.push(mode==='addstock'?
          'আগের পণ্য আপডেট হবে + স্টক নতুন batch হিসেবে যোগ হবে / Existing product updates and stock is added as a new batch':
          'আগের পণ্যের তথ্য/দাম আপডেট হবে, স্টক বদলাবে না / Existing product info/prices update, stock untouched');}
      planned.push(row);return;}
    if(!row.barcode){
      var hits=byName[String(row.nameBn||'').trim().toLowerCase()]||
        byName[String(row.nameEn||'').trim().toLowerCase()]||[];
      if(hits.length){row.status='exists';row.productId=hits[0].id;
        row.productName=hits[0].nameBn||hits[0].nameEn||'';
        row.warnings.push('একই নামে পণ্য আগেই আছে, barcode নেই বলে বাদ — আপডেট করতে barcode দিন / Same-name product exists; add its barcode to update it');
        planned.push(row);return;}}
    if(!row.barcode&&nameKey&&seenName[nameKey]){row.status='duplicate';
      row.errors.push('একই নাম আগের লাইনে আছে — এই লাইন বাদ / Duplicate name in file, skipped');
      planned.push(row);return;}
    if(nameKey)seenName[nameKey]=true;
    row.status='new';planned.push(row);});
  function count(st){return planned.filter(function(r){return r.status===st;}).length;}
  return {rows:planned,mode:mode,summary:{total:planned.length,
    created:count('new'),updated:count('update'),exists:count('exists'),
    duplicate:count('duplicate'),invalid:count('invalid'),
    ready:count('new')+count('update'),
    stockQty:round3(planned.filter(function(r){
      return r.status==='new'||(r.status==='update'&&mode==='addstock');})
      .reduce(function(a,r){return a+(Number(r.stock)||0);},0)),
    marginWarnings:planned.filter(function(r){
      return (r.status==='new'||r.status==='update')&&r.cost!==null&&r.cost>=r.price;}).length}};}
function applyProductImport(plan,products,opts){
  opts=opts||{};
  var today=/^\d{4}-\d{2}-\d{2}$/.test(String(opts.today||''))?opts.today:
    new Date().toISOString().slice(0,10);
  var importId=String(opts.importId||('IMP-'+today.replace(/-/g,'')));
  var next=(products||[]).map(function(p){return JSON.parse(JSON.stringify(p));});
  var byId={},usedIds={},barcodes=[];
  next.forEach(function(p){byId[p.id]=p;usedIds[p.id]=true;
    if(p.barcode)barcodes.push(String(p.barcode));});
  var seq=Math.max(1,Number(opts.idSeq)||1),created=[],updated=[],skipped=0;
  function defaultExpiry(){var d=new Date(today+'T00:00:00Z');
    d.setUTCDate(d.getUTCDate()+90);return d.toISOString().slice(0,10);}
  ((plan&&plan.rows)||[]).forEach(function(row){
    if(row.status==='new'){
      var id; do{id='PI'+String(seq++).padStart(5,'0');}while(usedIds[id]);
      usedIds[id]=true;
      var barcode=row.barcode||makeInternalBarcode(barcodes,seq);
      barcodes.push(barcode);
      var stock=row.stock===null?0:round3(row.stock);
      var p={id:id,nameBn:row.nameBn||row.nameEn,nameEn:row.nameEn||row.nameBn,
        barcode:barcode,category:row.category||'সাধারণ',
        cost:row.cost===null?0:row.cost,price:row.price,
        wholesale:row.wholesale===null?0:row.wholesale,
        vatRate:row.vatRate===null?0:row.vatRate,stock:stock,unit:row.unit||'pcs',
        lowAt:row.lowAt===null?10:row.lowAt,supplierId:'',
        parLevel:row.parLevel===null?0:row.parLevel,
        leadDays:row.leadDays===null?2:row.leadDays,
        packSize:row.packSize===null||row.packSize===0?1:row.packSize,image:'',
        batches:stock>0?[{id:id+'-B1',qty:stock,
          expiry:row.expiry||defaultExpiry(),cost:row.cost===null?0:row.cost}]:[]};
      next.unshift(p);byId[id]=p;created.push(p);return;}
    if(row.status==='update'){
      var ex=byId[row.productId]; if(!ex){skipped++;return;}
      if(row.nameBn)ex.nameBn=row.nameBn;
      if(row.nameEn)ex.nameEn=row.nameEn;
      if(row.category)ex.category=row.category;
      if(row.cost!==null)ex.cost=row.cost;
      ex.price=row.price;
      if(row.wholesale!==null)ex.wholesale=row.wholesale;
      if(row.vatRate!==null)ex.vatRate=row.vatRate;
      if(row.lowAt!==null)ex.lowAt=row.lowAt;
      if(row.packSize!==null&&row.packSize>0)ex.packSize=row.packSize;
      if(row.parLevel!==null)ex.parLevel=row.parLevel;
      if(row.leadDays!==null)ex.leadDays=row.leadDays;
      if(plan.mode==='addstock'&&row.stock!==null&&row.stock>0){
        ex.batches=(ex.batches||[]).concat([{id:ex.id+'-B'+importId+'-'+row.line,
          qty:round3(row.stock),expiry:row.expiry||defaultExpiry(),
          cost:row.cost===null?Number(ex.cost)||0:row.cost}]);
        ex.stock=round3((Number(ex.stock)||0)+row.stock);}
      updated.push(ex);return;}
    skipped++;});
  return {products:next,created:created,updated:updated,
    createdCount:created.length,updatedCount:updated.length,
    skipped:skipped,importId:importId,nextIdSeq:seq};}

/* Day-end backup health: localStorage is one cleared-browser away from
   gone, so the dashboard nags honestly — never / due (>24h) / overdue
   (>72h). Pure so the same rule can drive a server reminder later. */
function backupHealth(lastBackupAt,nowMs){
  var now=(typeof nowMs==='number'&&isFinite(nowMs))?nowMs:Date.now();
  var t=lastBackupAt?Date.parse(lastBackupAt):NaN;
  if(!lastBackupAt||isNaN(t))return {status:'never',ageHours:null,due:true,overdue:true,
    lastBackupAt:'',labelBn:'কখনো backup নেওয়া হয়নি',labelEn:'No backup taken yet'};
  var ageHours=round2(Math.max(0,(now-t)/3600000));
  var status=ageHours>72?'overdue':(ageHours>24?'due':'ok');
  return {status:status,ageHours:ageHours,due:status!=='ok',overdue:status==='overdue',
    lastBackupAt:String(lastBackupAt),
    labelBn:status==='ok'?'Backup ঠিক আছে':(status==='due'?'আজ backup নিন':'⚠️ Backup অনেক পুরনো'),
    labelEn:status==='ok'?'Backup is fresh':(status==='due'?'Take a backup today':'Backup is overdue')};}

/* Cashier / staff performance (enterprise leakage + productivity view):
   who sold how much, at what discount, how much baki they gave, how
   much came back as returns, and the audit signals an owner actually
   watches (void lines, price overrides, supervisor-PIN failures).
   Attribution is honest: sales carry soldBy "Name (role)" (+ soldById
   from now on); returns carry processedBy from now on, and older
   returns without it are attributed to the original invoice's seller
   and counted in returnsAttributedToSeller so the owner knows it is
   inferred, not recorded. Flags are SIGNALS to look closer, never
   proof — and they only fire on a sample of 5+ invoices so one odd
   bill cannot brand a cashier. Pure/read-only: no money moves. */
function parseStaffLabel(label){
  var raw=String(label||'').trim();
  if(!raw||raw==='—'||raw==='-')return {name:'অজানা / Unknown',role:'',label:'অজানা / Unknown',known:false};
  var m=raw.match(/^(.*?)\s*\((owner|manager|cashier)\)\s*$/i);
  if(m)return {name:m[1].trim(),role:m[2].toLowerCase(),label:raw,known:true};
  return {name:raw,role:'',label:raw,known:true};}
function cashierPerformance(sales,returns,audit,quotations,from,to){
  var r=statementRange(from,to),rows={},order=[];
  function rowFor(label,userId){
    var st=parseStaffLabel(label);
    var key=(st.name+'|'+st.role).toLowerCase();
    if(!rows[key]){rows[key]={key:key,name:st.name,role:st.role,label:st.label,
      userId:String(userId||''),known:st.known,invoices:0,gross:0,subtotal:0,
      discount:0,couponDiscount:0,profit:0,lines:0,qty:0,activeDays:{},
      firstDate:'',lastDate:'',payments:{cash:0,bkash:0,nagad:0,card:0,baki:0,
      loyalty:0,giftcard:0,other:0},bakiInvoices:0,discountInvoices:0,
      returnsCount:0,refunds:0,returnsAttributedToSeller:0,
      quotations:0,quotationsConverted:0,quotationValue:0,
      voidLines:0,priceOverrides:0,pinFails:0,pinOks:0,loginFails:0,flags:[]};
      order.push(key);}
    if(userId&&!rows[key].userId)rows[key].userId=String(userId);
    return rows[key];}
  function inRange(d){d=String(d||'').slice(0,10);
    return (!r.from||d>=r.from)&&(!r.to||d<=r.to);}
  var saleByInvoice={};
  (sales||[]).forEach(function(sale){if(sale&&sale.invoice)saleByInvoice[sale.invoice]=sale;});
  (sales||[]).forEach(function(sale){
    if(!sale||sale.quotation||!inRange(sale.date))return;
    var row=rowFor(sale.soldBy,sale.soldById),d=String(sale.date).slice(0,10);
    row.invoices++;row.gross=round2(row.gross+(Number(sale.total)||0));
    row.subtotal=round2(row.subtotal+(Number(sale.subtotal)||
      (Number(sale.total)||0)+(Number(sale.discount)||0)));
    row.discount=round2(row.discount+(Number(sale.discount)||0));
    if(sale.coupon)row.couponDiscount=round2(row.couponDiscount+(Number(sale.coupon.amount)||0));
    if((Number(sale.discount)||0)>0||(sale.coupon&&Number(sale.coupon.amount)>0))row.discountInvoices++;
    row.profit=round2(row.profit+(Number(sale.profit)||0));
    row.activeDays[d]=true;
    if(!row.firstDate||d<row.firstDate)row.firstDate=d;
    if(!row.lastDate||d>row.lastDate)row.lastDate=d;
    (sale.items||[]).forEach(function(l){row.lines++;row.qty=round3(row.qty+(Number(l.qty)||0));});
    var gaveBaki=false;
    (sale.payments||[]).forEach(function(pay){
      var m=String(pay.method||'other').toLowerCase();
      if(!Object.prototype.hasOwnProperty.call(row.payments,m))m='other';
      row.payments[m]=round2(row.payments[m]+(Number(pay.amount)||0));
      if(m==='baki'&&Number(pay.amount)>0)gaveBaki=true;});
    if(gaveBaki)row.bakiInvoices++;});
  (returns||[]).forEach(function(ret){
    if(!ret||!inRange(ret.date))return;
    var inferred=!ret.processedBy;
    var orig=saleByInvoice[ret.invoice];
    var row=rowFor(ret.processedBy||(orig?orig.soldBy:''),ret.processedById);
    row.returnsCount++;row.refunds=round2(row.refunds+(Number(ret.refundTotal)||0));
    if(inferred)row.returnsAttributedToSeller++;});
  (quotations||[]).forEach(function(q){
    if(!q||!inRange(q.date))return;
    var row=rowFor(q.soldBy,q.soldById);
    row.quotations++;row.quotationValue=round2(row.quotationValue+(Number(q.total)||0));
    if(q.status==='converted')row.quotationsConverted++;});
  (audit||[]).forEach(function(a){
    if(!a||!inRange(String(a.at||'').slice(0,10)))return;
    var field={void_line:'voidLines',price_override:'priceOverrides',
      manager_pin_fail:'pinFails',manager_pin_ok:'pinOks',
      login_fail:'loginFails'}[a.action];
    if(!field)return;
    if(!parseStaffLabel(a.by).known)return; // unattributed audit never brands anyone
    rowFor(a.by)[field]++;});
  var list=order.map(function(k){return rows[k];});
  var totals={invoices:0,gross:0,discount:0,couponDiscount:0,profit:0,refunds:0,
    returnsCount:0,baki:0,cash:0,digital:0,quotations:0,quotationsConverted:0};
  list.forEach(function(row){
    row.activeDayCount=Object.keys(row.activeDays).length;delete row.activeDays;
    row.avgBasket=row.invoices?round2(row.gross/row.invoices):0;
    row.linesPerInvoice=row.invoices?round2(row.lines/row.invoices):0;
    row.discountRatePct=row.subtotal>0?round2((row.discount+row.couponDiscount)/row.subtotal*100):0;
    row.bakiSharePct=row.gross>0?round2(row.payments.baki/row.gross*100):0;
    row.refundRatePct=row.gross>0?round2(row.refunds/row.gross*100):0;
    row.profitMarginPct=row.gross>0?round2(row.profit/row.gross*100):0;
    row.cashCollected=row.payments.cash;
    row.digitalCollected=round2(row.payments.bkash+row.payments.nagad+row.payments.card);
    row.netAfterReturns=round2(row.gross-row.refunds);
    row.quotationConversionPct=row.quotations?round2(row.quotationsConverted/row.quotations*100):0;
    if(row.invoices>=5){
      if(row.discountRatePct>8)row.flags.push('high-discount');
      if(row.bakiSharePct>35)row.flags.push('high-baki');
      if(row.refunds>0&&row.refundRatePct>5)row.flags.push('high-returns');
      if(row.voidLines>=3&&row.voidLines/row.invoices>=0.3)row.flags.push('many-voids');
      if(row.priceOverrides>=3)row.flags.push('price-overrides');}
    if(row.pinFails>=3)row.flags.push('pin-fails');
    totals.invoices+=row.invoices;totals.gross=round2(totals.gross+row.gross);
    totals.discount=round2(totals.discount+row.discount);
    totals.couponDiscount=round2(totals.couponDiscount+row.couponDiscount);
    totals.profit=round2(totals.profit+row.profit);
    totals.refunds=round2(totals.refunds+row.refunds);
    totals.returnsCount+=row.returnsCount;
    totals.baki=round2(totals.baki+row.payments.baki);
    totals.cash=round2(totals.cash+row.payments.cash);
    totals.digital=round2(totals.digital+row.digitalCollected);
    totals.quotations+=row.quotations;
    totals.quotationsConverted+=row.quotationsConverted;});
  list.forEach(function(row){
    row.sharePct=totals.gross>0?round2(row.gross/totals.gross*100):0;});
  list.sort(function(a,b){return b.gross-a.gross||b.invoices-a.invoices;});
  totals.netAfterReturns=round2(totals.gross-totals.refunds);
  totals.avgBasket=totals.invoices?round2(totals.gross/totals.invoices):0;
  return {from:r.from,to:r.to,rows:list,totals:totals};}
function cashierCsv(report){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Staff','Role','User ID','Invoices','Gross sales','Share %','Avg basket',
    'Active days','Lines/invoice','Discount','Coupon discount','Discount rate %',
    'Baki given','Baki share %','Cash collected','Digital collected','Returns',
    'Refunds','Refund rate %','Net after returns','Profit est','Profit margin %',
    'Quotations','Converted','Void lines','Price overrides','PIN fails','Signals']];
  ((report&&report.rows)||[]).forEach(function(x){rows.push([x.name,x.role,x.userId,
    x.invoices,x.gross,x.sharePct,x.avgBasket,x.activeDayCount,x.linesPerInvoice,
    x.discount,x.couponDiscount,x.discountRatePct,x.payments.baki,x.bakiSharePct,
    x.cashCollected,x.digitalCollected,x.returnsCount,x.refunds,x.refundRatePct,
    x.netAfterReturns,x.profit,x.profitMarginPct,x.quotations,x.quotationsConverted,
    x.voidLines,x.priceOverrides,x.pinFails,(x.flags||[]).join(' | ')]);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}


/* Day-end closing (দিন শেষের হিসাব বন্ধ): the enterprise ritual that
   stops a shop drifting — before the shutter comes down, one screen
   checks everything that silently leaks money: held carts forgotten,
   expired batches still on the shelf, sync dead-letters, overdue
   recurring bills, old baki, low stock, stale backup — and the drawer
   is counted against expected cash with the variance signed by name.
   Blockers (expired stock, >1-day held carts, dead-letter sync) must
   be fixed or explicitly overridden with a note + supervisor PIN;
   warnings must be acknowledged; a second closing for the same date
   is a re-close that supersedes (never edits) the first. Pure: the
   record is a snapshot, so a future server can store/verify it as-is
   (CLS id = idempotency key) without recomputing from live tables. */
function closingNumber(branchId,seq){
  var n=String(Math.max(1,Number(seq)||1)); while(n.length<6)n='0'+n;
  return 'CLS-'+sanitizeBranchId(branchId)+'-'+n;}
function drawerForDate(data,date){
  data=data||{}; date=String(date||'').slice(0,10);
  function sum(list,fn){return round2((list||[]).reduce(function(a,x){return a+fn(x);},0));}
  var cashSales=sum(data.sales,function(s){return String(s.date||'').slice(0,10)===date?
    (s.payments||[]).filter(function(p){return p.method==='cash';})
      .reduce(function(y,p){return y+(Number(p.amount)||0);},0):0;});
  var cashRefunds=sum(data.returns,function(r){
    return String(r.date||'').slice(0,10)===date&&r.method==='cash'?(Number(r.refundTotal)||0):0;});
  var bakiCash=0;(data.customers||[]).forEach(function(c){(c.ledger||[]).forEach(function(l){
    if(String(l.date||'').slice(0,10)===date&&l.type==='payment'&&(!l.method||l.method==='cash'))
      bakiCash+=(Number(l.amount)||0);});});
  return drawerExpected({float:(data.shift&&data.shift.float)||0,cashSales:cashSales,
    cashRefunds:cashRefunds,bakiCash:round2(bakiCash),
    movements:(data.cashMovements||[]).filter(function(m){
      return String(m.date||'').slice(0,10)===date;}),
    cashExpenses:sum(data.expenses,function(x){
      return String(x.date||'').slice(0,10)===date&&!x.voided&&x.method==='cash'?
        (Number(x.amount)||0):0;}),
    giftCash:sum(data.giftCards,function(g){
      return String(g.issuedDate||'').slice(0,10)===date&&g.method==='cash'?
        (Number(g.amount)||0):0;}),
    purchaseReturnCash:sum(data.purchaseReturns,function(r){
      return String(r.date||'').slice(0,10)===date&&r.settlement==='cash'?
        (Number(r.refundAmount)||0):0;})});}
function dayEndSummary(data,date){
  var book=buildDayBook(data||{},date,date),t=book.totals;
  return {date:date,invoices:t.invoices,salesTotal:t.salesTotal,salesVat:t.salesVat,
    discount:t.salesDiscount,grossProfit:t.grossProfit,refunds:t.refunds,
    bakiGiven:t.bakiGiven,bakiCollected:t.bakiCollected,expenses:t.expenses,
    purchaseValue:t.purchaseValue,purchasePaid:t.purchasePaid,
    supplierPaid:t.supplierPaid,moneyIn:t.moneyIn,moneyOut:t.moneyOut,net:t.net,
    drawer:drawerForDate(data,date)};}
function dayEndChecklist(data,date,nowMs){
  data=data||{}; date=String(date||'').slice(0,10);
  var now=(typeof nowMs==='number'&&isFinite(nowMs))?nowMs:Date.now();
  var items=[];
  function add(id,level,labelBn,detail,count,amount,action,labelEn,detailEn){
    items.push({id:id,level:level,labelBn:labelBn,detail:detail||'',
      labelEn:labelEn||labelBn,detailEn:detailEn||detail||'',
      count:count||0,amount:round2(amount||0),action:action||''});}
  var already=(data.dayClosings||[]).filter(function(c){return c.date===date;});
  if(already.length)add('already-closed','warn','এই তারিখ আগেই বন্ধ করা হয়েছে',
    already[already.length-1].id+' — আবার বন্ধ করলে নতুন record আগেরটাকে supersede করবে (PIN + note লাগবে)',
    already.length,0,'Reports','This date is already closed',
    already[already.length-1].id+' — closing again supersedes the old record (PIN + note required)');
  var shift=data.shift||{};
  add('shift',shift.open?'warn':'ok','শিফট / Shift',
    shift.open?'শিফট এখনো খোলা (float ৳'+round2(shift.float)+') — দিন বন্ধ করলে শিফটও বন্ধ হবে'
      :'শিফট বন্ধ আছে',shift.open?1:0,shift.float||0,'Settings','Shift',
    shift.open?'Shift still open (float ৳'+round2(shift.float)+') — closing the day closes the shift too'
      :'Shift is closed');
  var holds=holdSummary(data.holds,now);
  add('holds',holds.expired?'block':(holds.count?'warn':'ok'),'ঝুলন্ত কার্ট / Held carts',
    holds.count?holds.count+'টি কার্ট ঝুলছে (৳'+holds.value+')'+
      (holds.expired?' — '+holds.expired+'টি ১ দিনের বেশি পুরনো, আগে recall/cancel করুন':'')
      :'কোনো ঝুলন্ত কার্ট নেই',holds.count,holds.value,'POS','Held carts',
    holds.count?holds.count+' cart(s) on hold (৳'+holds.value+')'+
      (holds.expired?' — '+holds.expired+' older than 1 day, recall/cancel first':'')
      :'No held carts');
  var expiredBatches=0,expiringSoon=0,expiredValue=0;
  (data.products||[]).forEach(function(p){(p.batches||[]).forEach(function(b){
    if(!(Number(b.qty)>0)||!b.expiry)return;
    var days=Math.round((Date.parse(String(b.expiry).slice(0,10)+'T00:00:00Z')-
      Date.parse(date+'T00:00:00Z'))/86400000); if(isNaN(days))days=null;
    if(days!=null&&days<0){expiredBatches++;
      expiredValue=round2(expiredValue+(Number(b.qty)||0)*(Number(b.cost!=null?b.cost:p.cost)||0));}
    else if(days!=null&&days<=7)expiringSoon++;});});
  add('expiry',expiredBatches?'block':(expiringSoon?'warn':'ok'),'মেয়াদ / Expiry',
    expiredBatches?expiredBatches+'টি batch-এর মেয়াদ শেষ (cost ৳'+expiredValue+') — write-off করুন'
      :(expiringSoon?expiringSoon+'টি batch ৭ দিনের মধ্যে মেয়াদ শেষ হবে':'মেয়াদ নিয়ে সমস্যা নেই'),
    expiredBatches||expiringSoon,expiredValue,'Inventory','Expiry',
    expiredBatches?expiredBatches+' batch(es) expired (cost ৳'+expiredValue+') — write them off'
      :(expiringSoon?expiringSoon+' batch(es) expire within 7 days':'No expiry problems'));
  var dead=(data.deadLetter||[]).length,outbox=(data.outbox||[]).length;
  add('sync',dead?'block':(outbox?'warn':'ok'),'Sync / অফলাইন কিউ',
    dead?dead+'টি sync event ব্যর্থ (dead-letter) — HQ হিসাব মিলবে না'
      :(outbox?outbox+'টি event sync বাকি — ইন্টারনেট পেলেই পাঠান':'সব sync হয়ে গেছে'),
    dead||outbox,0,'Settings','Sync / offline queue',
    dead?dead+' sync event(s) failed (dead-letter) — HQ accounts will not match'
      :(outbox?outbox+' event(s) waiting to sync — send when internet is back':'Everything is synced'));
  var bh=backupHealth(data.settings&&data.settings.lastBackupAt,now);
  add('backup',bh.status==='ok'?'ok':'warn','Backup',
    bh.labelBn+(bh.ageHours!=null?' ('+bh.ageHours+' ঘণ্টা আগে)':'')+
      ' — দিন বন্ধের পর Settings থেকে backup export করুন',0,0,'Settings','Backup',
    (bh.labelEn||bh.labelBn)+(bh.ageHours!=null?' ('+bh.ageHours+' hours ago)':'')+
      ' — export a backup from Settings after closing the day');
  var low=(data.products||[]).filter(function(p){
    return (Number(p.stock)||0)<=(Number(p.lowAt)||0);});
  add('low-stock',low.length?'warn':'ok','কম স্টক / Low stock',
    low.length?low.length+'টি পণ্য low-stock সীমার নিচে — কালকের অর্ডার ভাবুন'
      :'কোনো পণ্য low-stock নয়',low.length,0,'Inventory','Low stock',
    low.length?low.length+' product(s) below the low-stock limit — plan tomorrow’s order'
      :'No product is low on stock');
  var aging=bakiAgingSummary(data.customers,date);
  var oldBaki=round2((aging.buckets.d31_60||0)+(aging.buckets.d61_90||0)+(aging.buckets.d90p||0));
  add('baki',oldBaki>0||aging.overLimit?'warn':'ok','পুরনো বাকি / Old baki',
    'মোট বাকি ৳'+aging.total+' ('+aging.customers+' জন)'+
      (oldBaki>0?' — ৩০ দিনের বেশি পুরনো ৳'+oldBaki:'')+
      (aging.overLimit?' — '+aging.overLimit+' জন limit-এর বেশি':''),
    aging.customers,aging.total,'Customers','Old baki',
    'Total baki ৳'+aging.total+' ('+aging.customers+' people)'+
      (oldBaki>0?' — older than 30 days ৳'+oldBaki:'')+
      (aging.overLimit?' — '+aging.overLimit+' over their limit':''));
  var due=recurringDue(data.recurringExpenses,data.expenses,date.slice(0,7),date)
    .filter(function(d){return d.status==='overdue'||d.status==='due';});
  add('recurring',due.length?'warn':'ok','মাসিক খরচ / Recurring bills',
    due.length?due.map(function(d){return expenseHeadLabel(d.template.head)+
      ' ৳'+round2(d.template.amount)+' ('+d.dueDate+')';}).join(', ')
      :'আজ কোনো মাসিক খরচ বাকি নেই',due.length,
    due.reduce(function(a,d){return a+(Number(d.template.amount)||0);},0),'Reports','Recurring bills',
    due.length?due.map(function(d){return (EXPENSE_HEADS[d.template.head]&&EXPENSE_HEADS[d.template.head].en||d.template.head)+
      ' ৳'+round2(d.template.amount)+' ('+d.dueDate+')';}).join(', ')
      :'No monthly bill due today');
  var openPo=(data.purchaseOrders||[]).filter(function(po){
    var s=poStatus(po);return s==='open'||s==='partial';});
  var supplierDue=round2((data.suppliers||[]).reduce(function(a,x){
    return a+(Number(x.due)||0);},0));
  add('supplier',openPo.length?'warn':'ok','সাপ্লায়ার / Supplier',
    openPo.length+'টি PO খোলা/আংশিক · মোট supplier due ৳'+supplierDue,
    openPo.length,supplierDue,'Purchase','Supplier',
    openPo.length+' PO(s) open/partial · total supplier due ৳'+supplierDue);
  var giftLiability=round2((data.giftCards||[]).filter(function(g){return !g.voided;})
    .reduce(function(a,g){return a+(Number(g.balance)||0);},0));
  add('gift-liability','ok','গিফট কার্ড দায় / Gift liability',
    'অব্যবহৃত gift card balance ৳'+giftLiability+' (ভবিষ্যতে পণ্য দিতে হবে)',
    0,giftLiability,'Settings','Gift card liability',
    'Unused gift card balance ৳'+giftLiability+' (products must be given in future)');
  var blockers=items.filter(function(i){return i.level==='block';});
  var warnings=items.filter(function(i){return i.level==='warn';});
  return {date:date,items:items,blockers:blockers,warnings:warnings,
    ready:blockers.length===0,summary:dayEndSummary(data,date)};}
function makeDayEndClosing(data,input){
  data=data||{}; input=input||{};
  var errors=[],date=String(input.date||'').slice(0,10);
  var now=(typeof input.nowMs==='number'&&isFinite(input.nowMs))?input.nowMs:Date.now();
  var today=new Date(now).toISOString().slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||isNaN(Date.parse(date)))
    errors.push('Closing date is required (YYYY-MM-DD)');
  else if(date>today)errors.push('ভবিষ্যতের তারিখ বন্ধ করা যাবে না / Cannot close a future date');
  var denom=denominationCount(input.denominations);
  if(!denom.ok)errors=errors.concat(denom.errors);
  var countedRaw=input.countedCash;
  var counted=(countedRaw===''||countedRaw==null)?NaN:Number(countedRaw);
  if(denom.hasAny&&isNaN(counted))counted=denom.total;
  if(isNaN(counted)||counted<0)
    errors.push('ড্রয়ার গুনে নগদ টাকার পরিমাণ বসান / Count the drawer and enter counted cash');
  else if(denom.hasAny&&Math.abs(round2(counted)-denom.total)>0.01)
    errors.push('নোটের হিসাব ('+denominationText(denom.rows)+' = ৳'+denom.total+
      ') আর গোনা নগদ (৳'+round2(counted)+') মিলছে না — আবার গুনুন / '+
      'Denomination total does not match counted cash');
  var check=errors.length?null:dayEndChecklist(data,date,now);
  var note=String(input.note||'').trim();
  var already=check?(data.dayClosings||[]).filter(function(c){return c.date===date;}):[];
  var variance=check?round2(counted-check.summary.drawer.expected):0;
  var requiresPin=false,reasons=[];
  if(check&&check.blockers.length){
    if(!input.overrideBlockers)errors.push('আগে blocker ঠিক করুন: '+
      check.blockers.map(function(b){return b.labelBn;}).join(', ')+
      ' — অথবা override বেছে note + manager PIN দিন');
    else{requiresPin=true;reasons.push('blocker-override');
      if(!note)errors.push('Blocker override-এর কারণ note-এ লিখুন');}}
  if(check&&check.warnings.length&&!input.acknowledgeWarnings)
    errors.push('সতর্কতাগুলো দেখে "দেখেছি" টিক দিন / Acknowledge the warnings to close');
  if(already.length){requiresPin=true;reasons.push('re-close');
    if(!note)errors.push('আবার বন্ধ (re-close) করলে কারণ note-এ লিখুন');}
  if(check&&Math.abs(variance)>500){requiresPin=true;reasons.push('large-variance');
    if(!note)errors.push('নগদে ৳'+variance+' গরমিল — কারণ note-এ লিখুন (manager PIN লাগবে)');}
  if(errors.length)return {ok:false,errors:errors,record:null,
    requiresPin:requiresPin,checklist:check,variance:variance};
  var record={id:closingNumber(input.branchId||(data.settings&&data.settings.branchId),
      input.seq),date:date,branchId:sanitizeBranchId(
      input.branchId||(data.settings&&data.settings.branchId)),
    closedAt:new Date(now).toISOString(),closedBy:String(input.by||''),
    summary:check.summary,countedCash:round2(counted),
    denominations:denom.rows,denominationPieces:denom.pieces,
    expectedCash:check.summary.drawer.expected,variance:variance,
    checklist:check.items.map(function(i){return {id:i.id,level:i.level,
      labelBn:i.labelBn,detail:i.detail,count:i.count,amount:i.amount};}),
    overriddenBlockers:input.overrideBlockers?
      check.blockers.map(function(b){return b.id;}):[],
    acknowledgedWarnings:check.warnings.map(function(w){return w.id;}),
    requiresPin:requiresPin,pinReasons:reasons,note:note,
    supersedes:already.length?already[already.length-1].id:'',
    shiftWasOpen:!!(data.shift&&data.shift.open),status:'closed'};
  return {ok:true,errors:[],record:record,requiresPin:requiresPin,
    checklist:check,variance:variance};}
/* Cash denomination count (নোট গণনা): counting the drawer note by
   note is how a real shop proves the counted figure — a single typed
   total can be invented, a denomination breakdown can be re-counted
   by the owner. Bangladeshi notes/coins 1000..1. Pure: the closing
   record stores the rows, a server re-sums them the same way. */
var BD_DENOMINATIONS=[1000,500,200,100,50,20,10,5,2,1];
function denominationCount(counts){
  var errors=[],rows=[],total=0,pieces=0,hasAny=false;
  if(counts==null)return {ok:true,errors:errors,rows:rows,total:0,pieces:0,hasAny:false};
  var map={};
  if(Array.isArray(counts))counts.forEach(function(r){
    if(r)map[String(r.denom)]=r.count;});
  else if(typeof counts==='object')map=counts;
  else return {ok:false,errors:['নোটের হিসাব ঠিক নয় / Invalid denomination count'],
    rows:[],total:0,pieces:0,hasAny:false};
  Object.keys(map).forEach(function(k){
    if(BD_DENOMINATIONS.indexOf(Number(k))<0)
      errors.push('অজানা নোট ৳'+k+' / Unknown denomination '+k);});
  BD_DENOMINATIONS.forEach(function(d){
    var raw=map[String(d)];
    if(raw===''||raw==null)return;
    var n=Number(raw);
    if(isNaN(n)||n<0||Math.floor(n)!==n||n>99999){
      errors.push('৳'+d+' নোটের সংখ্যা ঠিক বসান (পূর্ণ সংখ্যা) / Enter a whole count for ৳'+d);
      return;}
    if(n>0){hasAny=true;pieces+=n;total=round2(total+d*n);
      rows.push({denom:d,count:n,amount:round2(d*n)});}});
  return {ok:errors.length===0,errors:errors,rows:rows,total:round2(total),
    pieces:pieces,hasAny:hasAny};}
function denominationText(rows){
  return (rows||[]).filter(function(r){return r&&Number(r.count)>0;})
    .map(function(r){return '৳'+r.denom+'×'+r.count+'='+round2(r.denom*r.count);})
    .join('; ');}
function dayClosingsCsv(records){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Closing ID','Date','Branch','Closed at','Closed by','Invoices',
    'Sales','Refunds','Baki given','Baki collected','Expenses','Money in',
    'Money out','Net','Expected cash','Counted cash','Variance',
    'Overridden blockers','Supersedes','Note','Denominations','Pieces']];
  (records||[]).forEach(function(r){var s=r.summary||{};
    rows.push([r.id,r.date,r.branchId,r.closedAt,r.closedBy,s.invoices||0,
      round2(s.salesTotal),round2(s.refunds),round2(s.bakiGiven),
      round2(s.bakiCollected),round2(s.expenses),round2(s.moneyIn),
      round2(s.moneyOut),round2(s.net),round2(r.expectedCash),
      round2(r.countedCash),round2(r.variance),
      (r.overriddenBlockers||[]).join(' | '),r.supersedes||'',r.note||'',
      denominationText(r.denominations),r.denominationPieces||0]);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}


/* Customer purchase history / top customers (কাস্টমার কেনাকাটার ইতিহাস):
   who actually keeps the shop alive, who is drifting away, and what
   each named customer buys — derived read-only from sales + returns,
   quotations excluded. Walk-in / unknown sales are kept in their own
   honest bucket, never credited to a named customer. Segments are
   plain documented thresholds (not a black-box score) so the owner
   can act: champion/loyal = protect, at-risk/dormant = win back,
   new = welcome, no-purchase = never bought in the window. Pure:
   a future server runs the same aggregation over its sales table. */
function customerDayDiff(fromDate,toDate){
  var a=Date.parse(String(fromDate||'').slice(0,10)+'T00:00:00Z');
  var b=Date.parse(String(toDate||'').slice(0,10)+'T00:00:00Z');
  if(isNaN(a)||isNaN(b))return null;
  return Math.round((b-a)/86400000);}
function customerSegment(row,today){
  if(!row||row.walkIn)return 'walk-in';
  if(!row.invoices)return 'no-purchase';
  var since=row.daysSinceLast;
  if(since!=null&&since>90)return 'dormant';
  if(row.invoices>=3&&since!=null&&since>60)return 'at-risk';
  if(row.invoices>=10&&row.netAfterReturns>=50000&&(since==null||since<=30))return 'champion';
  if(row.invoices>=5&&(since==null||since<=60))return 'loyal';
  var age=customerDayDiff(row.firstDate,today);
  if(row.invoices<=2&&age!=null&&age<=30)return 'new';
  return 'regular';}
var CUSTOMER_SEGMENTS={champion:'🏆 Champion / সেরা',loyal:'⭐ Loyal / নিয়মিত',
  regular:'Regular / সাধারণ',new:'🆕 New / নতুন','at-risk':'⚠️ At-risk / হারানোর পথে',
  dormant:'💤 Dormant / অনেকদিন আসেননি','no-purchase':'No purchase / কেনাকাটা নেই',
  'walk-in':'Walk-in / নাম ছাড়া'};
function customerInsights(customers,sales,returns,opts){
  opts=opts||{};
  var r=statementRange(opts.from,opts.to);
  var today=String(opts.today||r.to||new Date().toISOString().slice(0,10)).slice(0,10);
  function inRange(d){d=String(d||'').slice(0,10);
    return d&&(!r.from||d>=r.from)&&(!r.to||d<=r.to);}
  var rows={},order=[];
  function rowFor(id,name,phone,walkIn){
    var key=String(id||'__walkin__');
    if(!rows[key]){rows[key]={customerId:key,name:name||'Walk-in / নাম ছাড়া',
      phone:phone||'',walkIn:!!walkIn,invoices:0,gross:0,discount:0,
      couponDiscount:0,profit:0,lines:0,qty:0,firstDate:'',lastDate:'',
      activeDays:{},payments:{cash:0,bkash:0,nagad:0,card:0,baki:0,loyalty:0,giftcard:0,other:0},
      bakiInvoices:0,returnsCount:0,refunds:0,products:{},
      currentDue:0,limit:0,points:0};order.push(key);}
    return rows[key];}
  (customers||[]).forEach(function(c){
    if(!c||c.walkIn)return;
    var row=rowFor(c.id,c.name,c.phone,false);
    row.currentDue=round2(c.balance);row.limit=round2(c.limit);
    row.points=Number(c.points)||0;});
  var saleCustomer={};
  (sales||[]).forEach(function(sale){
    if(!sale||sale.quotation||!inRange(sale.date))return;
    var known=sale.customerId&&rows[sale.customerId];
    var row=known?rows[sale.customerId]:rowFor('__walkin__','Walk-in / নাম ছাড়া','',true);
    if(sale.invoice)saleCustomer[sale.invoice]=row.customerId;
    var d=String(sale.date).slice(0,10);
    row.invoices++;row.gross=round2(row.gross+(Number(sale.total)||0));
    row.discount=round2(row.discount+(Number(sale.discount)||0));
    if(sale.coupon)row.couponDiscount=round2(row.couponDiscount+(Number(sale.coupon.amount)||0));
    row.profit=round2(row.profit+(Number(sale.profit)||0));
    row.activeDays[d]=true;
    if(!row.firstDate||d<row.firstDate)row.firstDate=d;
    if(!row.lastDate||d>row.lastDate)row.lastDate=d;
    var gaveBaki=false;
    (sale.payments||[]).forEach(function(pay){
      var m=String(pay.method||'other').toLowerCase();
      if(!Object.prototype.hasOwnProperty.call(row.payments,m))m='other';
      row.payments[m]=round2(row.payments[m]+(Number(pay.amount)||0));
      if(m==='baki'&&Number(pay.amount)>0)gaveBaki=true;});
    if(gaveBaki)row.bakiInvoices++;
    (sale.items||[]).forEach(function(l){
      row.lines++;row.qty=round3(row.qty+(Number(l.qty)||0));
      var pid=String(l.productId||l.nameEn||l.nameBn||'unknown');
      if(!row.products[pid])row.products[pid]={productId:pid,
        name:String(l.nameBn||l.nameEn||pid),nameEn:String(l.nameEn||''),
        qty:0,revenue:0,times:0};
      var pr=row.products[pid];
      pr.qty=round3(pr.qty+(Number(l.qty)||0));
      pr.revenue=round2(pr.revenue+(Number(l.qty)||0)*(Number(l.price)||0));
      pr.times++;});});
  (returns||[]).forEach(function(ret){
    if(!ret||!inRange(ret.date))return;
    var id=(ret.customerId&&rows[ret.customerId])?ret.customerId:
      (saleCustomer[ret.invoice]||'__walkin__');
    var row=rows[id]||rowFor('__walkin__','Walk-in / নাম ছাড়া','',true);
    row.returnsCount++;row.refunds=round2(row.refunds+(Number(ret.refundTotal)||0));});
  var list=order.map(function(k){return rows[k];});
  var totals={invoices:0,gross:0,refunds:0,netAfterReturns:0,namedNet:0,
    walkInNet:0,customers:0,buyers:0,segments:{}};
  list.forEach(function(row){
    row.activeDayCount=Object.keys(row.activeDays).length;delete row.activeDays;
    row.netAfterReturns=round2(row.gross-row.refunds);
    row.avgBasket=row.invoices?round2(row.gross/row.invoices):0;
    row.linesPerInvoice=row.invoices?round2(row.lines/row.invoices):0;
    row.bakiSharePct=row.gross>0?round2(row.payments.baki/row.gross*100):0;
    row.refundRatePct=row.gross>0?round2(row.refunds/row.gross*100):0;
    row.daysSinceLast=row.lastDate?customerDayDiff(row.lastDate,today):null;
    row.topProducts=Object.keys(row.products).map(function(k){return row.products[k];})
      .sort(function(a,b){return b.revenue-a.revenue||b.qty-a.qty;}).slice(0,5);
    delete row.products;
    row.segment=customerSegment(row,today);
    row.segmentLabel=CUSTOMER_SEGMENTS[row.segment]||row.segment;
    totals.invoices+=row.invoices;totals.gross=round2(totals.gross+row.gross);
    totals.refunds=round2(totals.refunds+row.refunds);
    if(row.walkIn)totals.walkInNet=round2(totals.walkInNet+row.netAfterReturns);
    else{totals.customers++;totals.namedNet=round2(totals.namedNet+row.netAfterReturns);
      if(row.invoices)totals.buyers++;}
    totals.segments[row.segment]=(totals.segments[row.segment]||0)+1;});
  totals.netAfterReturns=round2(totals.gross-totals.refunds);
  list.forEach(function(row){
    row.sharePct=totals.netAfterReturns>0?
      round2(row.netAfterReturns/totals.netAfterReturns*100):0;});
  var sort=String(opts.sort||'net');
  list.sort(function(a,b){
    if(sort==='invoices')return b.invoices-a.invoices||b.netAfterReturns-a.netAfterReturns;
    if(sort==='recent')return String(b.lastDate).localeCompare(String(a.lastDate))||
      b.netAfterReturns-a.netAfterReturns;
    if(sort==='basket')return b.avgBasket-a.avgBasket||b.invoices-a.invoices;
    return b.netAfterReturns-a.netAfterReturns||b.invoices-a.invoices;});
  var seg=String(opts.segment||'all');
  var filtered=seg==='all'?list:list.filter(function(x){return x.segment===seg;});
  var q=String(opts.query||'').trim().toLowerCase();
  if(q)filtered=filtered.filter(function(x){
    return (x.name+' '+x.phone+' '+x.customerId).toLowerCase().indexOf(q)>=0;});
  var limit=Math.max(0,Number(opts.limit)||0);
  return {from:r.from,to:r.to,today:today,rows:limit?filtered.slice(0,limit):filtered,
    allRows:list,totals:totals};}
function customerHistory(customerId,sales,returns,opts){
  opts=opts||{};
  var r=statementRange(opts.from,opts.to);
  function inRange(d){d=String(d||'').slice(0,10);
    return d&&(!r.from||d>=r.from)&&(!r.to||d<=r.to);}
  var entries=[],gross=0,refunds=0,invoices=0;
  (sales||[]).forEach(function(sale){
    if(!sale||sale.quotation||sale.customerId!==customerId||!inRange(sale.date))return;
    invoices++;gross=round2(gross+(Number(sale.total)||0));
    entries.push({type:'sale',date:String(sale.date).slice(0,10),
      invoice:sale.invoice||'',total:round2(sale.total),
      discount:round2(sale.discount),
      items:(sale.items||[]).map(function(l){return {productId:l.productId||'',
        name:String(l.nameBn||l.nameEn||l.productId||''),nameEn:String(l.nameEn||''),
        qty:Number(l.qty)||0,price:round2(l.price),
        lineTotal:round2((Number(l.qty)||0)*(Number(l.price)||0))};}),
      payments:(sale.payments||[]).map(function(pay){
        return {method:String(pay.method||''),amount:round2(pay.amount)};})});});
  (returns||[]).forEach(function(ret){
    if(!ret||ret.customerId!==customerId||!inRange(ret.date))return;
    refunds=round2(refunds+(Number(ret.refundTotal)||0));
    entries.push({type:'return',date:String(ret.date).slice(0,10),
      invoice:ret.invoice||'',total:round2(-(Number(ret.refundTotal)||0)),
      method:String(ret.method||''),items:(ret.items||[]).map(function(l){
        return {productId:l.productId||'',
          name:String(l.nameBn||l.nameEn||l.productId||''),nameEn:String(l.nameEn||''),
          qty:Number(l.qty)||0};})});});
  entries.sort(function(a,b){return b.date.localeCompare(a.date)||
    String(b.invoice).localeCompare(String(a.invoice));});
  var limit=Math.max(0,Number(opts.limit)||0);
  return {customerId:customerId,from:r.from,to:r.to,
    entries:limit?entries.slice(0,limit):entries,
    summary:{invoices:invoices,gross:gross,refunds:refunds,
      netAfterReturns:round2(gross-refunds),
      avgBasket:invoices?round2(gross/invoices):0}};}
function customerInsightsCsv(report){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Customer ID','Name','Phone','Segment','Invoices','Gross',
    'Refunds','Net after returns','Share %','Avg basket','First purchase',
    'Last purchase','Days since last','Active days','Baki given','Baki share %',
    'Current due','Limit','Points','Discount','Profit est','Top products']];
  ((report&&report.rows)||[]).forEach(function(x){rows.push([x.customerId,x.name,
    x.phone,x.segment,x.invoices,x.gross,x.refunds,x.netAfterReturns,x.sharePct,
    x.avgBasket,x.firstDate,x.lastDate,x.daysSinceLast==null?'':x.daysSinceLast,
    x.activeDayCount,x.payments.baki,x.bakiSharePct,x.currentDue,x.limit,x.points,
    round2(x.discount+x.couponDiscount),x.profit,
    (x.topProducts||[]).map(function(p){return p.name+' x'+p.qty;}).join(' | ')]);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}


/* Backdating / period lock (বন্ধ তারিখে লেনদেন আটকানো): once a day is
   closed, its snapshot is the signed truth. Any money/stock entry dated
   on or before the latest closed date would silently make that snapshot
   wrong, so it is blocked by default; a manager may override only with
   a written reason, which is recorded and puts that date on the
   re-close queue until a newer closing supersedes it. Quotations are
   exempt (no money/stock). Pure: a future server enforces the same rule
   on its ledger table with the same override record shape. */
function latestClosedDate(closings){
  var best='',id='',bestAt='';
  (closings||[]).forEach(function(c){
    var d=String((c&&c.date)||'').slice(0,10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(d))return;
    if(d>best||(d===best&&String(c.closedAt||'')>=bestAt)){
      best=d;id=c.id||id;bestAt=String(c.closedAt||'');}
  });
  return {date:best,closingId:id};}
function closedDateLock(closings,date){
  var d=String(date||'').slice(0,10),last=latestClosedDate(closings);
  var locked=!!(last.date&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&d<=last.date);
  return {locked:locked,date:d,latestClosedDate:last.date,closingId:last.closingId,
    requiresPin:locked,requiresReason:locked,
    labelBn:locked?('🔒 '+d+' তারিখ বন্ধ ('+last.closingId+') — এই তারিখে লেনদেন বসালে বন্ধ হিসাব মিলবে না')
      :'তারিখ খোলা আছে',
    labelEn:locked?('Date '+d+' is closed ('+last.closingId+') — entry needs manager PIN + reason, then re-close')
      :'Date is open'};}
function lockOverrideCheck(reason){
  var r=String(reason||'').trim();
  if(r.length<4)return {ok:false,errors:['বন্ধ তারিখে লেনদেনের কারণ লিখুন (কমপক্ষে ৪ অক্ষর) / Write the reason for entering into a closed date']};
  return {ok:true,errors:[],reason:r};}
function makeLockOverride(closings,input){
  input=input||{};
  var lock=closedDateLock(closings,input.date);
  if(!lock.locked)return {ok:false,errors:['তারিখ বন্ধ নয় — override লাগবে না'],record:null,lock:lock};
  var chk=lockOverrideCheck(input.reason);
  if(!chk.ok)return {ok:false,errors:chk.errors,record:null,lock:lock};
  var now=(typeof input.nowMs==='number'&&isFinite(input.nowMs))?input.nowMs:Date.now();
  return {ok:true,errors:[],lock:lock,record:{
    id:'LKO-'+sanitizeBranchId(input.branchId)+'-'+now.toString(36).toUpperCase(),
    date:lock.date,closingId:lock.closingId,action:String(input.action||'entry'),
    reason:chk.reason,by:String(input.by||''),at:new Date(now).toISOString()}};}
function pendingReclose(closings,overrides){
  var byDate={};
  (overrides||[]).forEach(function(o){
    var d=String((o&&o.date)||'').slice(0,10); if(!d)return;
    var newer=(closings||[]).some(function(c){
      return String(c.date||'').slice(0,10)===d&&String(c.closedAt||'')>String(o.at||'');});
    if(newer)return;
    if(!byDate[d])byDate[d]={date:d,overrides:0,actions:{},lastAt:'',closingId:o.closingId||''};
    byDate[d].overrides++;byDate[d].actions[o.action||'entry']=true;
    if(String(o.at||'')>byDate[d].lastAt)byDate[d].lastAt=o.at;});
  return Object.keys(byDate).sort().map(function(d){var r=byDate[d];
    r.actions=Object.keys(r.actions);return r;});}
function lockOverridesCsv(records){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Override ID','Entry date','Closing ID','Action','Reason','By','At']];
  (records||[]).forEach(function(r){rows.push([r.id,r.date,r.closingId,r.action,
    r.reason,r.by,r.at]);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}


/* Membership / plan scaffold (মেম্বারশিপ প্ল্যান): the frontend stays
   exactly as-is; this is the data contract a future server/database +
   bKash/Nagad billing will enforce. Prices are PROPOSED demo figures
   (owner has not finalised them) and enforcement defaults OFF, so no
   existing feature is ever blocked in the demo — planCheck reports
   included vs required tier, and only an owner-enabled enforcement
   flag turns a missing feature into a refusal. Pure: the server can
   run the same checks against its subscriptions table. */
var PLAN_TIERS=['basic','pro','enterprise'];
var PLANS={
  basic:{tier:'basic',labelBn:'বেসিক',labelEn:'Basic',monthly:500,
    limits:{products:500,customers:1000,staff:3,branches:1,invoicesPerMonth:2000}},
  pro:{tier:'pro',labelBn:'প্রো',labelEn:'Pro',monthly:1200,
    limits:{products:5000,customers:10000,staff:10,branches:3,invoicesPerMonth:10000}},
  enterprise:{tier:'enterprise',labelBn:'এন্টারপ্রাইজ',labelEn:'Enterprise',monthly:2500,
    limits:{products:0,customers:0,staff:0,branches:0,invoicesPerMonth:0}}};
var PLAN_FEATURES=[
  {key:'pos_billing',labelBn:'POS বিলিং ও বারকোড',labelEn:'POS billing & barcode',minTier:'basic'},
  {key:'inventory',labelBn:'ইনভেন্টরি ও ব্যাচ/মেয়াদ',labelEn:'Inventory & batch/expiry',minTier:'basic'},
  {key:'baki',labelBn:'বাকি খাতা',labelEn:'Baki khata (credit)',minTier:'basic'},
  {key:'quotation',labelBn:'কোটেশন',labelEn:'Quotation',minTier:'basic'},
  {key:'reports',labelBn:'বেসিক রিপোর্ট ও ডে-বুক',labelEn:'Reports & day-book',minTier:'basic'},
  {key:'loyalty_coupon',labelBn:'লয়্যালটি ও কুপন',labelEn:'Loyalty & coupons',minTier:'pro'},
  {key:'gift_cards',labelBn:'গিফট কার্ড / স্টোর ক্রেডিট',labelEn:'Gift cards / store credit',minTier:'pro'},
  {key:'price_control',labelBn:'দাম নিয়ন্ত্রণ ও ইতিহাস',labelEn:'Price control & history',minTier:'pro'},
  {key:'day_end',labelBn:'দিন-শেষ ক্লোজিং (Z)',labelEn:'Day-end closing',minTier:'pro'},
  {key:'staff_rbac',labelBn:'স্টাফ PIN ও রোল',labelEn:'Staff PIN & roles',minTier:'pro'},
  {key:'abc_dead_stock',labelBn:'ABC / ডেড-স্টক বিশ্লেষণ',labelEn:'ABC / dead-stock',minTier:'pro'},
  {key:'supplier_import',labelBn:'সাপ্লায়ার প্রাইস-লিস্ট ইমপোর্ট',labelEn:'Supplier price-list import',minTier:'pro'},
  {key:'multi_branch',labelBn:'মাল্টি-ব্রাঞ্চ সিঙ্ক ও ট্রান্সফার',labelEn:'Multi-branch sync & transfer',minTier:'enterprise'},
  {key:'period_lock',labelBn:'বন্ধ তারিখের তালা',labelEn:'Period lock',minTier:'enterprise'},
  {key:'cashier_performance',labelBn:'ক্যাশিয়ার পারফরম্যান্স',labelEn:'Cashier performance',minTier:'enterprise'},
  {key:'customer_insights',labelBn:'টপ কাস্টমার ও হিস্ট্রি',labelEn:'Top customers & history',minTier:'enterprise'}];
function planRank(tier){var i=PLAN_TIERS.indexOf(String(tier||''));return i<0?2:i;}
function planDef(tier){return PLANS[PLAN_TIERS[planRank(tier)]];}
function normalizePlan(plan){
  plan=(plan&&typeof plan==='object')?plan:{};
  var tier=PLAN_TIERS.indexOf(plan.tier)>=0?plan.tier:'enterprise';
  var status=['trial','active','past_due','cancelled'].indexOf(plan.status)>=0?plan.status:'trial';
  function dt(v){v=String(v||'').slice(0,10);return /^\d{4}-\d{2}-\d{2}$/.test(v)?v:'';}
  return {tier:tier,status:status,billingCycle:plan.billingCycle==='yearly'?'yearly':'monthly',
    startedAt:dt(plan.startedAt),renewsAt:dt(plan.renewsAt),
    enforcement:plan.enforcement===true};}
function planFeature(key){for(var i=0;i<PLAN_FEATURES.length;i++)
  if(PLAN_FEATURES[i].key===key)return PLAN_FEATURES[i];return null;}
function planCheck(plan,featureKey){
  var p=normalizePlan(plan),f=planFeature(featureKey);
  if(!f)return {ok:false,allowed:false,included:false,unknownFeature:true,
    tier:p.tier,requiredTier:'',enforcement:p.enforcement,
    reasonBn:'অজানা ফিচার: '+featureKey,reasonEn:'Unknown feature: '+featureKey};
  var included=planRank(p.tier)>=planRank(f.minTier);
  var allowed=included||!p.enforcement;
  return {ok:allowed,allowed:allowed,included:included,unknownFeature:false,
    tier:p.tier,requiredTier:f.minTier,enforcement:p.enforcement,
    reasonBn:included?('✅ '+f.labelBn+' — '+planDef(p.tier).labelBn+' প্ল্যানে আছে')
      :('🔒 '+f.labelBn+' — '+planDef(f.minTier).labelBn+' প্ল্যান লাগবে'+(p.enforcement?'':' (preview: enforcement বন্ধ, তাই এখন আটকানো হচ্ছে না)')),
    reasonEn:included?(f.labelEn+' included in '+planDef(p.tier).labelEn)
      :(f.labelEn+' requires '+planDef(f.minTier).labelEn+(p.enforcement?'':' (preview only, not blocked)'))};}
function planUsage(data,today){
  data=data||{};today=String(today||'').slice(0,10);
  var month=today.slice(0,7),branches={};
  if(data.settings&&data.settings.branchId)branches[data.settings.branchId]=1;
  (data.sales||[]).forEach(function(x){if(x&&x.branchId)branches[x.branchId]=1;});
  (data.transfers||[]).forEach(function(x){if(!x)return;
    if(x.fromBranch)branches[x.fromBranch]=1;if(x.toBranch)branches[x.toBranch]=1;});
  return {products:(data.products||[]).length,
    customers:(data.customers||[]).filter(function(c){return c&&!c.walkIn;}).length,
    staff:(data.users||[]).filter(function(u){return u&&u.active!==false;}).length,
    branches:Math.max(1,Object.keys(branches).length),
    invoicesPerMonth:(data.sales||[]).filter(function(x){
      return x&&!x.quotation&&String(x.date||'').slice(0,7)===month;}).length,
    month:month};}
var PLAN_RESOURCES=[['products','পণ্য','Products'],['customers','কাস্টমার','Customers'],
  ['staff','স্টাফ','Staff'],['branches','শাখা','Branches'],
  ['invoicesPerMonth','এই মাসের ইনভয়েস','Invoices this month']];
function planLimitStatus(data,today){
  var p=normalizePlan(data&&data.plan),def=planDef(p.tier),usage=planUsage(data,today);
  return PLAN_RESOURCES.map(function(r){
    var used=usage[r[0]],limit=def.limits[r[0]]||0;
    var pct=limit?Math.round(used/limit*1000)/10:0;
    return {resource:r[0],labelBn:r[1],labelEn:r[2],used:used,limit:limit,
      unlimited:!limit,pct:pct,
      status:!limit?'unlimited':(used>limit?'over':(pct>=80?'warn':'ok'))};});}
function recommendedPlan(data,today){
  var usage=planUsage(data,today);
  for(var i=0;i<PLAN_TIERS.length;i++){var def=PLANS[PLAN_TIERS[i]],fits=true;
    PLAN_RESOURCES.forEach(function(r){var lim=def.limits[r[0]];
      if(lim&&usage[r[0]]>lim)fits=false;});
    if(fits)return def.tier;}
  return 'enterprise';}
function planSummary(data,today){
  data=data||{};today=String(today||'').slice(0,10);
  var p=normalizePlan(data.plan),def=planDef(p.tier);
  var limits=planLimitStatus(data,today);
  var daysLeft=null,expiryStatus='none';
  if(p.renewsAt&&/^\d{4}-\d{2}-\d{2}$/.test(today)){
    daysLeft=Math.round((Date.parse(p.renewsAt+'T00:00:00Z')-
      Date.parse(today+'T00:00:00Z'))/86400000);
    expiryStatus=daysLeft<0?'expired':(daysLeft<=7?'expiring':'active');}
  return {plan:p,def:def,usage:planUsage(data,today),limits:limits,
    overLimits:limits.filter(function(x){return x.status==='over';}),
    warnLimits:limits.filter(function(x){return x.status==='warn';}),
    recommendedTier:recommendedPlan(data,today),
    monthlyPrice:def.monthly,yearlyPrice:def.monthly*10,
    price: p.billingCycle==='yearly'?def.monthly*10:def.monthly,
    daysLeft:daysLeft,expiryStatus:expiryStatus,
    features:PLAN_FEATURES.map(function(f){var c=planCheck(p,f.key);
      return {key:f.key,labelBn:f.labelBn,labelEn:f.labelEn,
        minTier:f.minTier,included:c.included};})};}
function validatePlanChange(input){
  input=input||{};var errors=[];
  if(PLAN_TIERS.indexOf(input.tier)<0)errors.push('প্ল্যান বেছে নিন (basic/pro/enterprise)');
  if(['trial','active','past_due','cancelled'].indexOf(input.status)<0)
    errors.push('স্ট্যাটাস ঠিক নয়');
  if(['monthly','yearly'].indexOf(input.billingCycle)<0)errors.push('বিলিং সাইকেল ঠিক নয়');
  var renews=String(input.renewsAt||'').slice(0,10);
  if(renews&&!/^\d{4}-\d{2}-\d{2}$/.test(renews))errors.push('Renew তারিখ ঠিক নয়');
  return {ok:errors.length===0,errors:errors,
    plan:errors.length?null:normalizePlan(input)};}
function planCsv(summary){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Plan','Status','Billing cycle','Price (proposed BDT)','Renews at','Recommended tier'],
    [summary.def.tier,summary.plan.status,summary.plan.billingCycle,
     summary.price,summary.plan.renewsAt,summary.recommendedTier],
    [],['Resource','Used','Limit','Used %','Status']];
  (summary.limits||[]).forEach(function(x){rows.push([x.labelEn,x.used,
    x.unlimited?'unlimited':x.limit,x.unlimited?'':x.pct,x.status]);});
  rows.push([],['Feature','Minimum tier','Included in current plan']);
  (summary.features||[]).forEach(function(f){
    rows.push([f.labelEn,f.minTier,f.included?'yes':'no']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}



/* Branch comparison (শাখা তুলনা): HQ view across branches from the records
   already in this browser / synced ledger. Read-only aggregate — no new
   collection, no sync event. A record's branch comes from its branchId,
   else from its branch-coded number (INV-/EXP-/CLS-...), else the current
   branch for sales/expenses/purchases made before branchId stamping, else
   an honest UNKNOWN bucket (never silently merged into a real branch).
   Quotations are excluded from sales. Previous-period net uses the same
   length window immediately before `from` (only when both dates given).
   A future server runs the same aggregate as a GROUP BY branch_id query. */
function branchOfRecord(rec,fallback){
  if(!rec)return fallback?sanitizeBranchId(fallback):'UNKNOWN';
  if(rec.branchId)return sanitizeBranchId(rec.branchId);
  var code=String(rec.invoice||rec.id||'').toUpperCase();
  var m=code.match(/^(?:INV|QTN|EXP|CLS|PRC|PO|PRT|ADJ|GC|HOLD)-(.+)-\d+$/);
  if(m)return sanitizeBranchId(m[1]);
  return fallback?sanitizeBranchId(fallback):'UNKNOWN';}
function branchComparison(data,opts){
  data=data||{};opts=opts||{};
  var r=statementRange(opts.from,opts.to);
  var current=sanitizeBranchId((data.settings&&data.settings.branchId)||'MAIN');
  var names={};names[current]=(data.settings&&data.settings.branchName)||current;
  if(opts.branchNames)Object.keys(opts.branchNames).forEach(function(k){
    names[sanitizeBranchId(k)]=String(opts.branchNames[k]||k);});
  function inRange(d){d=String(d||'').slice(0,10);
    return d&&(!r.from||d>=r.from)&&(!r.to||d<=r.to);}
  var prevFrom='',prevTo='',spanDays=0;
  if(r.from&&r.to){
    spanDays=Math.round((Date.parse(r.to+'T00:00:00Z')-
      Date.parse(r.from+'T00:00:00Z'))/86400000)+1;
    if(spanDays>0){
      prevTo=new Date(Date.parse(r.from+'T00:00:00Z')-86400000)
        .toISOString().slice(0,10);
      prevFrom=new Date(Date.parse(prevTo+'T00:00:00Z')-(spanDays-1)*86400000)
        .toISOString().slice(0,10);}}
  function inPrev(d){d=String(d||'').slice(0,10);
    return prevFrom&&d>=prevFrom&&d<=prevTo;}
  var rows={},order=[];
  function rowFor(branch){
    if(!rows[branch]){rows[branch]={branchId:branch,
      name:names[branch]||branch,isCurrent:branch===current,
      invoices:0,gross:0,discount:0,couponDiscount:0,profit:0,vat:0,
      payments:{cash:0,bkash:0,nagad:0,card:0,baki:0,loyalty:0,giftcard:0,other:0},
      returnsCount:0,refunds:0,expenses:0,expenseCount:0,
      purchaseValue:0,purchasePaid:0,purchaseDueAdded:0,
      closings:0,closingVariance:0,transfersIn:0,transfersOut:0,
      activeDays:{},firstSale:'',lastSale:'',prevGross:0,prevRefunds:0};
      order.push(branch);}
    return rows[branch];}
  rowFor(current);
  (data.sales||[]).forEach(function(sale){
    if(!sale||sale.quotation)return;
    var row=rowFor(branchOfRecord(sale,current));
    var d=String(sale.date||'').slice(0,10);
    if(inPrev(d)){row.prevGross=round2(row.prevGross+(Number(sale.total)||0));return;}
    if(!inRange(d))return;
    row.invoices++;row.gross=round2(row.gross+(Number(sale.total)||0));
    row.discount=round2(row.discount+(Number(sale.discount)||0));
    if(sale.coupon)row.couponDiscount=round2(row.couponDiscount+(Number(sale.coupon.amount)||0));
    row.profit=round2(row.profit+(Number(sale.profit)||0));
    row.vat=round2(row.vat+(Number(sale.vat)||0));
    row.activeDays[d]=true;
    if(!row.firstSale||d<row.firstSale)row.firstSale=d;
    if(!row.lastSale||d>row.lastSale)row.lastSale=d;
    (sale.payments||[]).forEach(function(pay){
      var m=String(pay.method||'other').toLowerCase();
      if(!Object.prototype.hasOwnProperty.call(row.payments,m))m='other';
      row.payments[m]=round2(row.payments[m]+(Number(pay.amount)||0));});});
  (data.returns||[]).forEach(function(ret){
    if(!ret)return;
    var row=rowFor(branchOfRecord(ret,current));
    if(inPrev(ret.date)){row.prevRefunds=round2(row.prevRefunds+(Number(ret.refundTotal)||0));return;}
    if(!inRange(ret.date))return;
    row.returnsCount++;row.refunds=round2(row.refunds+(Number(ret.refundTotal)||0));});
  (data.expenses||[]).forEach(function(x){
    if(!x||x.voided||!inRange(x.date))return;
    var row=rowFor(branchOfRecord(x,current));
    row.expenses=round2(row.expenses+(Number(x.amount)||0));row.expenseCount++;});
  (data.purchases||[]).forEach(function(x){
    if(!x||!inRange(x.date))return;
    var row=rowFor(branchOfRecord(x,current));
    var value=(Number(x.qty)||0)*(Number(x.cost)||0);
    if(x.value!=null)value=Number(x.value)||0;
    var paid=Number(x.paid)||0;
    row.purchaseValue=round2(row.purchaseValue+value);
    row.purchasePaid=round2(row.purchasePaid+paid);
    row.purchaseDueAdded=round2(row.purchaseDueAdded+
      Math.max(0,value-paid-(Number(x.creditUsed)||0)));});
  (data.dayClosings||[]).forEach(function(c){
    if(!c||!inRange(c.date))return;
    var row=rowFor(branchOfRecord(c,current));
    row.closings++;row.closingVariance=round2(row.closingVariance+(Number(c.variance)||0));});
  (data.transfers||[]).forEach(function(t){
    if(!t)return;
    var d=String(t.at||t.date||'').slice(0,10);
    if(!inRange(d))return;
    var v=transferValue(t);
    if(t.fromBranch)rowFor(sanitizeBranchId(t.fromBranch)).transfersOut=
      round2(rowFor(sanitizeBranchId(t.fromBranch)).transfersOut+v);
    if(t.toBranch)rowFor(sanitizeBranchId(t.toBranch)).transfersIn=
      round2(rowFor(sanitizeBranchId(t.toBranch)).transfersIn+v);});
  var list=order.map(function(k){return rows[k];});
  var totals={branches:list.length,invoices:0,gross:0,refunds:0,netAfterReturns:0,
    expenses:0,profit:0,baki:0,cash:0,digital:0,prevNet:0};
  list.forEach(function(row){
    row.activeDayCount=Object.keys(row.activeDays).length;delete row.activeDays;
    row.netAfterReturns=round2(row.gross-row.refunds);
    row.avgBasket=row.invoices?round2(row.gross/row.invoices):0;
    row.avgDailyNet=row.activeDayCount?round2(row.netAfterReturns/row.activeDayCount):0;
    row.bakiSharePct=row.gross>0?round2(row.payments.baki/row.gross*100):0;
    row.refundRatePct=row.gross>0?round2(row.refunds/row.gross*100):0;
    row.discountRatePct=(row.gross+row.discount+row.couponDiscount)>0?
      round2((row.discount+row.couponDiscount)/(row.gross+row.discount+row.couponDiscount)*100):0;
    row.profitMarginPct=row.gross>0?round2(row.profit/row.gross*100):0;
    row.expenseRatioPct=row.netAfterReturns>0?round2(row.expenses/row.netAfterReturns*100):null;
    row.cashCollected=row.payments.cash;
    row.digitalCollected=round2(row.payments.bkash+row.payments.nagad+row.payments.card);
    row.prevNet=round2(row.prevGross-row.prevRefunds);
    row.netChangePct=(prevFrom&&row.prevNet!==0)?
      round2((row.netAfterReturns-row.prevNet)/Math.abs(row.prevNet)*100):null;
    totals.invoices+=row.invoices;totals.gross=round2(totals.gross+row.gross);
    totals.refunds=round2(totals.refunds+row.refunds);
    totals.expenses=round2(totals.expenses+row.expenses);
    totals.profit=round2(totals.profit+row.profit);
    totals.baki=round2(totals.baki+row.payments.baki);
    totals.cash=round2(totals.cash+row.cashCollected);
    totals.digital=round2(totals.digital+row.digitalCollected);
    totals.prevNet=round2(totals.prevNet+row.prevNet);});
  totals.netAfterReturns=round2(totals.gross-totals.refunds);
  totals.avgBasket=totals.invoices?round2(totals.gross/totals.invoices):0;
  totals.netChangePct=(prevFrom&&totals.prevNet!==0)?
    round2((totals.netAfterReturns-totals.prevNet)/Math.abs(totals.prevNet)*100):null;
  list.forEach(function(row){
    row.sharePct=totals.netAfterReturns>0?
      round2(row.netAfterReturns/totals.netAfterReturns*100):0;});
  list.sort(function(a,b){return b.netAfterReturns-a.netAfterReturns||
    b.invoices-a.invoices||a.branchId.localeCompare(b.branchId);});
  return {from:r.from,to:r.to,prevFrom:prevFrom,prevTo:prevTo,spanDays:spanDays,
    currentBranch:current,rows:list,totals:totals};}
function branchComparisonCsv(report){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Branch ID','Branch name','Current branch','From','To','Invoices',
    'Gross','Refunds','Net after returns','Share %','Avg basket','Active days',
    'Avg daily net','Prev period net','Net change %','Discount','Coupon discount',
    'Discount rate %','Profit est','Margin %','VAT','Cash','Digital (bKash/Nagad/card)',
    'Baki given','Baki share %','Returns count','Refund rate %','Expenses',
    'Expense ratio %','Purchase value','Purchase paid','Supplier due added',
    'Day closings','Closing variance total','Transfers in (cost)','Transfers out (cost)',
    'First sale','Last sale']];
  ((report&&report.rows)||[]).forEach(function(x){rows.push([x.branchId,x.name,
    x.isCurrent?'yes':'no',report.from,report.to,x.invoices,x.gross,x.refunds,
    x.netAfterReturns,x.sharePct,x.avgBasket,x.activeDayCount,x.avgDailyNet,
    report.prevFrom?x.prevNet:'',x.netChangePct==null?'':x.netChangePct,
    x.discount,x.couponDiscount,x.discountRatePct,x.profit,x.profitMarginPct,x.vat,
    x.cashCollected,x.digitalCollected,x.payments.baki,x.bakiSharePct,
    x.returnsCount,x.refundRatePct,x.expenses,
    x.expenseRatioPct==null?'':x.expenseRatioPct,x.purchaseValue,x.purchasePaid,
    x.purchaseDueAdded,x.closings,x.closingVariance,x.transfersIn,x.transfersOut,
    x.firstSale,x.lastSale]);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}

/* Profit & Loss + VAT summary (লাভ-ক্ষতি হিসাব): the owner's statement for a
   period. Revenue is VAT-EXCLUSIVE (VAT collected is the government's money,
   not income — the older per-sale "profit est." is VAT-inclusive, so this
   statement will read lower and is the honest one). COGS comes from the cost
   frozen on each sale line; a restocked return reverses its COGS at the
   original invoice cost, a non-restock (damaged) return keeps the cost as a
   loss while the refund still reduces revenue. Operating expenses come from
   the expense vouchers by head; stock write-off/count-over are non-cash
   lines. Purchases, supplier payments, petty cash and baki collection are
   balance-sheet/cash movements, NOT profit — shown as memo only, never
   double-counted. VAT: output VAT by rate less sales-return VAT less
   input VAT extracted from VAT-inclusive purchase cost, plus purchase-
   return VAT (credit reversed); negative payable is carry-forward credit.
   Still an estimate for the accountant, not a Mushak return — coverage %
   says how many purchases actually carry VAT info. Pure: a server computes the same
   statement from the same records. */
function profitLossCore(data,f,t){
  function inRange(d){d=String(d||'').slice(0,10);return d&&(!f||d>=f)&&(!t||d<=t);}
  var m={invoices:0,grossSubtotal:0,discount:0,couponDiscount:0,salesTotal:0,
    vatCollected:0,cogsGross:0,cogsUnknownLines:0,returnsCount:0,refunds:0,
    returnVat:0,restockCogs:0,nonRestockRefund:0,stockLoss:0,stockGain:0,
    purchaseValue:0,purchaseReturns:0,vatByRate:{},inputVat:0,purchaseReturnVat:0,
    purchaseCount:0,purchasesWithVat:0,purchaseValueWithVat:0};
  var saleByInvoice={};
  (data.sales||[]).forEach(function(sale){
    if(sale&&sale.invoice)saleByInvoice[sale.invoice]=sale;});
  var productByIdMap={};
  (data.products||[]).forEach(function(pr){if(pr&&pr.id)productByIdMap[pr.id]=pr;});
  (data.sales||[]).forEach(function(sale){
    if(!sale||sale.quotation||!inRange(sale.date))return;
    var total=round2(sale.total),disc=round2(sale.discount);
    var coupon=sale.coupon?round2(sale.coupon.amount):0;
    m.invoices++;m.salesTotal=round2(m.salesTotal+total);
    m.discount=round2(m.discount+disc);m.couponDiscount=round2(m.couponDiscount+coupon);
    m.grossSubtotal=round2(m.grossSubtotal+(sale.subtotal!=null?round2(sale.subtotal)
      :round2(total+disc+coupon)));
    m.vatCollected=round2(m.vatCollected+(Number(sale.vat)||0));
    var discFactor=1-(Number(sale.discountPct)||0)/100;
    var afterDisc=round2((Number(sale.subtotal)||0)-disc);
    var couponFactor=afterDisc>0?Math.max(0,Math.min(1,total/afterDisc)):1;
    (sale.items||[]).forEach(function(l){
      var qty=Number(l.qty)||0;
      if(l.cost==null)m.cogsUnknownLines++;
      m.cogsGross=round2(m.cogsGross+(Number(l.cost)||0)*qty);
      var rate=Number(l.vatRate)||0;
      var lineFinal=round2((Number(l.price)||0)*qty*discFactor*couponFactor);
      var lineVat=rate>0?round2(lineFinal*rate/(100+rate)):0;
      var key=String(rate);
      if(!m.vatByRate[key])m.vatByRate[key]={rate:rate,baseExVat:0,vat:0,totalInclVat:0};
      var vr=m.vatByRate[key];
      vr.totalInclVat=round2(vr.totalInclVat+lineFinal);
      vr.vat=round2(vr.vat+lineVat);
      vr.baseExVat=round2(vr.baseExVat+(lineFinal-lineVat));});
  });
  (data.returns||[]).forEach(function(r){
    if(!r||!inRange(r.date))return;
    var refund=round2(r.refundTotal);if(refund<=0)return;
    m.returnsCount++;m.refunds=round2(m.refunds+refund);
    m.returnVat=round2(m.returnVat+(r.vatTotal!=null?round2(r.vatTotal)
      :(r.items||[]).reduce(function(a,l){return a+(Number(l.vat)||0);},0)));
    var orig=saleByInvoice[r.invoice];
    (r.items||[]).forEach(function(l){
      var qty=Number(l.qty)||0;
      if(l.restock===false){
        m.nonRestockRefund=round2(m.nonRestockRefund+(Number(l.refund)||0));return;}
      var sold=orig?(orig.items||[]).find(function(x){return x.productId===l.productId;}):null;
      var cost=sold&&sold.cost!=null?Number(sold.cost)||0
        :(productByIdMap[l.productId]?Number(productByIdMap[l.productId].cost)||0:0);
      m.restockCogs=round2(m.restockCogs+cost*qty);});
  });
  (data.stockAdjustments||[]).forEach(function(a){
    if(!a||!inRange(a.date))return;
    m.stockLoss=round2(m.stockLoss+(Number(a.loss)||0));
    m.stockGain=round2(m.stockGain+(Number(a.gain)||0));});
  (data.purchases||[]).forEach(function(x){
    if(!x||!inRange(x.date))return;
    var pv=round2((Number(x.qty)||0)*(Number(x.cost)||0));
    m.purchaseValue=round2(m.purchaseValue+pv);m.purchaseCount++;
    var iv=purchaseInputVat(x);
    if(iv.tracked){m.purchasesWithVat++;
      m.purchaseValueWithVat=round2(m.purchaseValueWithVat+pv);
      m.inputVat=round2(m.inputVat+iv.vatAmount);}});
  (data.purchaseReturns||[]).forEach(function(r){
    if(!r||!inRange(r.date))return;
    m.purchaseReturns=round2(m.purchaseReturns+(Number(r.value)||0));
    m.purchaseReturnVat=round2(m.purchaseReturnVat+(r.vatAmount!=null
      ?round2(r.vatAmount):inputVatCalc(r.value,r.vatRate).vatAmount));});
  var exp=summarizeExpenses(data.expenses||[],f,t,null);
  m.expenses=exp.total;m.expenseCount=exp.count;m.expensesByHead=exp.byHead;
  m.netSalesInclVat=round2(m.salesTotal-m.refunds);
  m.netVat=round2(m.vatCollected-m.returnVat);
  m.vatPayable=round2(m.netVat-m.inputVat+m.purchaseReturnVat);
  m.vatPayableDue=Math.max(0,m.vatPayable);
  m.vatCarryForward=round2(Math.max(0,-m.vatPayable));
  m.inputVatTracked=m.purchasesWithVat>0;
  m.inputVatCoveragePct=m.purchaseCount
    ?round2(m.purchasesWithVat/m.purchaseCount*100):null;
  m.netRevenueExVat=round2(m.netSalesInclVat-m.netVat);
  m.netCogs=round2(m.cogsGross-m.restockCogs);
  m.grossProfit=round2(m.netRevenueExVat-m.netCogs);
  m.netProfit=round2(m.grossProfit-m.expenses-m.stockLoss+m.stockGain);
  function pct(v){return m.netRevenueExVat>0?round2(v/m.netRevenueExVat*100):null;}
  m.grossMarginPct=pct(m.grossProfit);m.netMarginPct=pct(m.netProfit);
  m.expenseRatioPct=pct(m.expenses);
  m.vatRates=Object.keys(m.vatByRate).map(function(k){return m.vatByRate[k];})
    .sort(function(a,b){return b.rate-a.rate;});
  delete m.vatByRate;
  return m;
}
function buildProfitLoss(data,opts){
  data=data||{};opts=opts||{};
  var f=String(opts.from||''),t=String(opts.to||'');
  if(f&&t&&f>t){var tmp=f;f=t;t=tmp;}
  var spanDays=null,prevFrom='',prevTo='';
  if(f&&t){
    spanDays=Math.round((Date.parse(t+'T00:00:00Z')-Date.parse(f+'T00:00:00Z'))/864e5)+1;
    if(spanDays>0){
      prevTo=new Date(Date.parse(f+'T00:00:00Z')-864e5).toISOString().slice(0,10);
      prevFrom=new Date(Date.parse(prevTo+'T00:00:00Z')-(spanDays-1)*864e5)
        .toISOString().slice(0,10);}}
  var cur=profitLossCore(data,f,t);
  cur.from=f;cur.to=t;cur.spanDays=spanDays;
  cur.avgDailyNetSales=spanDays?round2(cur.netSalesInclVat/spanDays):null;
  cur.avgDailyNetProfit=spanDays?round2(cur.netProfit/spanDays):null;
  var fixed=round2(cur.expenses+cur.stockLoss-cur.stockGain);
  cur.fixedCosts=fixed;
  cur.breakEvenRevenueExVat=(cur.grossMarginPct!=null&&cur.grossMarginPct>0)
    ?round2(fixed/(cur.grossMarginPct/100)):null;
  cur.breakEvenDailyExVat=(cur.breakEvenRevenueExVat!=null&&spanDays)
    ?round2(cur.breakEvenRevenueExVat/spanDays):null;
  cur.vatSummary={outputVat:cur.vatCollected,returnVat:cur.returnVat,
    inputVat:cur.inputVat,purchaseReturnVat:cur.purchaseReturnVat,
    netVatPayable:cur.vatPayable,vatPayableDue:cur.vatPayableDue,
    vatCarryForward:cur.vatCarryForward,byRate:cur.vatRates,
    inputVatTracked:cur.inputVatTracked,
    inputVatCoveragePct:cur.inputVatCoveragePct,
    purchaseCount:cur.purchaseCount,purchasesWithVat:cur.purchasesWithVat};
  if(prevFrom){
    var prev=profitLossCore(data,prevFrom,prevTo);
    function delta(key){return prev[key]!==0
      ?round2((cur[key]-prev[key])/Math.abs(prev[key])*100):null;}
    cur.prev={from:prevFrom,to:prevTo,netSalesInclVat:prev.netSalesInclVat,
      grossProfit:prev.grossProfit,netProfit:prev.netProfit,expenses:prev.expenses,
      netSalesChangePct:delta('netSalesInclVat'),
      grossProfitChangePct:delta('grossProfit'),
      netProfitChangePct:delta('netProfit')};}
  else cur.prev=null;
  return cur;
}
function profitLossCsv(pl){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  pl=pl||{};
  var rows=[['Profit & Loss / লাভ-ক্ষতি','From',pl.from||'','To',pl.to||''],
    ['Section','Item','Amount (BDT)','Note'],
    ['Revenue','Gross sales (before discount)',pl.grossSubtotal||0,pl.invoices+' invoices'],
    ['Revenue','Discount',-(pl.discount||0),''],
    ['Revenue','Coupon discount',-(pl.couponDiscount||0),''],
    ['Revenue','Sales total (VAT incl.)',pl.salesTotal||0,''],
    ['Revenue','Sales returns / refunds',-(pl.refunds||0),pl.returnsCount+' returns'],
    ['Revenue','Net sales (VAT incl.)',pl.netSalesInclVat||0,''],
    ['Revenue','VAT collected less return VAT',-(pl.netVat||0),'not income'],
    ['Revenue','Net revenue (VAT excl.)',pl.netRevenueExVat||0,''],
    ['COGS','Cost of goods sold',-(pl.cogsGross||0),''],
    ['COGS','Restocked returns (COGS reversed)',pl.restockCogs||0,''],
    ['COGS','Net COGS',-(pl.netCogs||0),''],
    ['Profit','Gross profit',pl.grossProfit||0,(pl.grossMarginPct==null?'':pl.grossMarginPct+'% margin')],
    ['Expenses','Operating expenses total',-(pl.expenses||0),pl.expenseCount+' vouchers']];
  (pl.expensesByHead||[]).forEach(function(h){
    rows.push(['Expenses','  '+h.label,-h.total,h.count+' vouchers']);});
  rows.push(['Stock','Stock write-off / shrinkage',-(pl.stockLoss||0),'non-cash'],
    ['Stock','Count-over gain',pl.stockGain||0,'non-cash'],
    ['Profit','Net profit',pl.netProfit||0,(pl.netMarginPct==null?'':pl.netMarginPct+'% net margin')],
    ['Memo','Purchases in period (not an expense)',pl.purchaseValue||0,'balance-sheet'],
    ['Memo','Purchase returns',pl.purchaseReturns||0,''],
    ['Memo','Break-even revenue (VAT excl.)',pl.breakEvenRevenueExVat==null?'':pl.breakEvenRevenueExVat,''],
    ['VAT','Output VAT collected',pl.vatCollected||0,''],
    ['VAT','Sales return VAT',-(pl.returnVat||0),''],
    ['VAT','Input VAT on purchases (credit)',-(pl.inputVat||0),
      pl.inputVatTracked?((pl.purchasesWithVat||0)+' of '+(pl.purchaseCount||0)+' purchases tracked')
        :'not tracked on any purchase in period'],
    ['VAT','Purchase return VAT (credit reversed)',pl.purchaseReturnVat||0,''],
    ['VAT','Net VAT payable (estimate)',pl.vatPayable!=null?pl.vatPayable:(pl.netVat||0),
      'not a Mushak return'],
    ['VAT','VAT carry-forward credit',pl.vatCarryForward||0,'when input VAT exceeds output']);
  (pl.vatRates||[]).forEach(function(v){
    rows.push(['VAT','Rate '+v.rate+'% — base excl. VAT',v.baseExVat,'VAT '+v.vat]);});
  if(pl.prev)rows.push(['Previous period',pl.prev.from+' to '+pl.prev.to+' net sales',
    pl.prev.netSalesInclVat,'net profit '+pl.prev.netProfit]);
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}



/* Daily / Monthly report (দৈনিক/মাসিক রিপোর্ট): one printable A4 sheet
   for a day or a month — sales + invoices, payment split
   (cash/bKash/Nagad/card/baki), returns, purchases/stock-in,
   stock-out/sold qty, expenses, profit, top products and closing
   stock value. Pure over the same records; profit figures come from
   buildProfitLoss so this sheet can never disagree with P&L.
   Closing stock is the stock on hand when the report is made
   (labelled as such), valued at cost. Read-only. */
function periodRange(kind,value,today){
  today=String(today||new Date().toISOString().slice(0,10)).slice(0,10);
  if(kind==='month'){
    var m=/^\d{4}-\d{2}$/.test(String(value||''))?String(value):today.slice(0,7);
    var y=+m.slice(0,4),mo=+m.slice(5,7);
    var last=new Date(Date.UTC(y,mo,0)).getUTCDate();
    return {kind:'month',from:m+'-01',to:m+'-'+String(last).padStart(2,'0'),label:m};}
  var d=/^\d{4}-\d{2}-\d{2}$/.test(String(value||''))?String(value):today;
  return {kind:'day',from:d,to:d,label:d};
}
function buildPeriodReport(data,kind,value,today){
  data=data||{};
  var r=periodRange(kind,value,today),f=r.from,t=r.to;
  function inRange(d){d=String(d||'').slice(0,10);return d>=f&&d<=t;}
  var pl=buildProfitLoss(data,{from:f,to:t});
  var pay={cash:0,bkash:0,nagad:0,card:0,baki:0,loyalty:0,giftcard:0,other:0};
  var refundBy={cash:0,bkash:0,nagad:0,card:0,other:0};
  var soldQty=0,top={},days={};
  (data.sales||[]).forEach(function(sale){
    if(!sale||sale.quotation||!inRange(sale.date))return;
    var day=String(sale.date).slice(0,10);
    if(!days[day])days[day]={date:day,invoices:0,salesTotal:0};
    days[day].invoices++;days[day].salesTotal=round2(days[day].salesTotal+(Number(sale.total)||0));
    (sale.payments||[]).forEach(function(p){
      var m=Object.prototype.hasOwnProperty.call(pay,p.method)?p.method:'other';
      pay[m]=round2(pay[m]+(Number(p.amount)||0));});
    (sale.items||[]).forEach(function(l){
      var qty=Number(l.qty)||0;soldQty+=qty;
      var id=l.productId||l.nameEn||l.nameBn||'?';
      if(!top[id])top[id]={productId:id,nameBn:l.nameBn||'',nameEn:l.nameEn||'',
        qty:0,revenue:0,profit:0};
      top[id].qty+=qty;
      top[id].revenue=round2(top[id].revenue+(Number(l.price)||0)*qty);
      top[id].profit=round2(top[id].profit+((Number(l.price)||0)-(Number(l.cost)||0))*qty);});
  });
  var restockQty=0;
  (data.returns||[]).forEach(function(x){
    if(!x||!inRange(x.date))return;
    var m=Object.prototype.hasOwnProperty.call(refundBy,x.method)?x.method:'other';
    refundBy[m]=round2(refundBy[m]+(Number(x.refundTotal)||0));
    (x.items||[]).forEach(function(l){if(l.restock!==false)restockQty+=Number(l.qty)||0;});});
  var stockInQty=0,purchaseQty=0;
  (data.purchases||[]).forEach(function(x){
    if(x&&inRange(x.date))purchaseQty+=Number(x.qty)||0;});
  var purchaseReturnQty=0;
  (data.purchaseReturns||[]).forEach(function(x){
    if(x&&inRange(x.date))purchaseReturnQty+=Number(x.qty)||0;});
  stockInQty=purchaseQty-purchaseReturnQty;
  var closingQty=0,closingValue=0,closingRetail=0,productCount=0;
  (data.products||[]).forEach(function(p){
    if(!p)return;productCount++;
    var st=Number(p.stock)||0;closingQty+=st;
    closingValue=round2(closingValue+st*(Number(p.cost)||0));
    closingRetail=round2(closingRetail+st*(Number(p.price)||0));});
  var topProducts=Object.keys(top).map(function(k){return top[k];})
    .sort(function(a,b){return b.revenue-a.revenue||b.qty-a.qty;}).slice(0,10);
  return {kind:r.kind,label:r.label,from:f,to:t,
    invoices:pl.invoices,salesTotal:pl.salesTotal,grossSubtotal:pl.grossSubtotal,
    discount:round2(pl.discount+pl.couponDiscount),vatCollected:pl.vatCollected,
    payments:pay,paidTotal:round2(pay.cash+pay.bkash+pay.nagad+pay.card),
    returnsCount:pl.returnsCount,refunds:pl.refunds,refundsByMethod:refundBy,
    netSales:pl.netSalesInclVat,
    purchaseCount:pl.purchaseCount,purchaseValue:pl.purchaseValue,
    purchaseQty:purchaseQty,purchaseReturns:pl.purchaseReturns,
    purchaseReturnQty:purchaseReturnQty,stockInQty:stockInQty,
    soldQty:soldQty,restockQty:restockQty,stockOutQty:soldQty-restockQty,
    expenses:pl.expenses,expenseCount:pl.expenseCount,
    expensesByHead:pl.expensesByHead||[],
    netRevenueExVat:pl.netRevenueExVat,netCogs:pl.netCogs,
    grossProfit:pl.grossProfit,netProfit:pl.netProfit,
    grossMarginPct:pl.grossMarginPct,netMarginPct:pl.netMarginPct,
    stockLoss:pl.stockLoss,stockGain:pl.stockGain,
    topProducts:topProducts,
    closingStockQty:closingQty,closingStockValue:closingValue,
    closingStockRetail:closingRetail,productCount:productCount,
    days:Object.keys(days).sort().map(function(k){return days[k];})};
}
function periodReportCsv(rep){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  rep=rep||{};var p=rep.payments||{};
  var rows=[[(rep.kind==='month'?'Monthly Report / মাসিক রিপোর্ট':'Daily Report / দৈনিক রিপোর্ট'),
      rep.from||'',rep.to||''],
    ['Section','Item','Amount/Qty','Note'],
    ['Sales','Invoices',rep.invoices||0,''],
    ['Sales','Sales total (VAT incl.)',rep.salesTotal||0,''],
    ['Sales','Discount given',rep.discount||0,''],
    ['Sales','VAT collected',rep.vatCollected||0,''],
    ['Payment','Cash',p.cash||0,''],['Payment','bKash',p.bkash||0,''],
    ['Payment','Nagad',p.nagad||0,''],['Payment','Card',p.card||0,''],
    ['Payment','Baki (due)',p.baki||0,''],
    ['Payment','Loyalty/gift card/other',
      round2((p.loyalty||0)+(p.giftcard||0)+(p.other||0)),''],
    ['Returns','Returns count',rep.returnsCount||0,''],
    ['Returns','Refunds',rep.refunds||0,''],
    ['Sales','Net sales (after returns)',rep.netSales||0,''],
    ['Purchase','Purchases (stock in value)',rep.purchaseValue||0,
      (rep.purchaseCount||0)+' entries'],
    ['Purchase','Stock in qty (net of purchase returns)',rep.stockInQty||0,''],
    ['Purchase','Purchase returns',rep.purchaseReturns||0,''],
    ['Stock','Sold qty (stock out, net of restocked returns)',rep.stockOutQty||0,''],
    ['Stock','Closing stock qty (on hand now)',rep.closingStockQty||0,''],
    ['Stock','Closing stock value at cost',rep.closingStockValue||0,''],
    ['Expenses','Expenses total',rep.expenses||0,(rep.expenseCount||0)+' vouchers']];
  (rep.expensesByHead||[]).forEach(function(h){
    rows.push(['Expenses','  '+h.label,h.total,h.count+' vouchers']);});
  rows.push(['Profit','Gross profit',rep.grossProfit||0,''],
    ['Profit','Net profit',rep.netProfit||0,'']);
  (rep.topProducts||[]).forEach(function(x,i){
    rows.push(['Top products',(i+1)+'. '+(x.nameEn||x.nameBn),x.revenue,
      'qty '+x.qty+' · profit '+x.profit]);});
  (rep.days||[]).forEach(function(d){
    rows.push(['Day',d.date,d.salesTotal,d.invoices+' invoices']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}

/* Mushak-style VAT registers (মূসক রেজিস্টার): Mushak 6.1-style purchase
   register and 6.2-style sales register built from the same records the
   P&L VAT summary uses, so the three always agree: net payable here =
   sales-register VAT (returns negative) - purchase-register VAT
   (debit notes negative). Untracked legacy purchases show with VAT
   blank and are counted, never given an invented credit. This is an
   accountant's working register, NOT the official NBR Mushak register
   or 9.1 return — verify current NBR/EFD rules before filing. Pure. */
function vatRegisters(data,opts){
  data=data||{};opts=opts||{};
  var f=String(opts.from||''),t=String(opts.to||'');
  if(f&&t&&f>t){var tmp=f;f=t;t=tmp;}
  function inRange(d){d=String(d||'').slice(0,10);return d&&(!f||d>=f)&&(!t||d<=t);}
  var supById={},prodById={};
  (data.suppliers||[]).forEach(function(x){if(x&&x.id)supById[x.id]=x;});
  (data.products||[]).forEach(function(x){if(x&&x.id)prodById[x.id]=x;});
  var purchaseRows=[],untracked=0,untrackedValue=0;
  (data.purchases||[]).forEach(function(x){
    if(!x||!inRange(x.date))return;
    var total=round2((Number(x.qty)||0)*(Number(x.cost)||0));
    var iv=purchaseInputVat(x);
    if(!iv.tracked){untracked++;untrackedValue=round2(untrackedValue+total);}
    var prod=prodById[x.productId];
    purchaseRows.push({date:String(x.date).slice(0,10),type:'purchase',
      party:x.supplierName||(supById[x.supplierId]?supById[x.supplierId].name:'')||'—',
      ref:x.supplierInvoice||x.batchId||'',
      product:x.productName||(prod?(prod.nameBn||prod.nameEn):'')||'—',
      qty:Number(x.qty)||0,rate:iv.tracked?iv.rate:null,
      baseExVat:iv.tracked?round2(total-iv.vatAmount):null,
      vat:iv.tracked?iv.vatAmount:null,totalInclVat:total,tracked:iv.tracked});});
  (data.purchaseReturns||[]).forEach(function(r){
    if(!r||!inRange(r.date))return;
    var value=round2(r.value);
    var vat=r.vatAmount!=null?round2(r.vatAmount)
      :inputVatCalc(value,r.vatRate).vatAmount;
    purchaseRows.push({date:String(r.date).slice(0,10),type:'debit_note',
      party:r.supplierName||(supById[r.supplierId]?supById[r.supplierId].name:'')||'—',
      ref:r.id||'',product:r.productName||r.nameBn||r.nameEn||'—',
      qty:-(Number(r.qty)||0),rate:r.vatRate!=null?Number(r.vatRate):null,
      baseExVat:-round2(value-vat),vat:-vat,totalInclVat:-value,tracked:true});});
  purchaseRows.sort(function(a,b){return a.date<b.date?-1:a.date>b.date?1:0;});
  var salesRows=[];
  (data.sales||[]).forEach(function(sale){
    if(!sale||sale.quotation||!inRange(sale.date))return;
    var total=round2(sale.total),vat=round2(sale.vat);
    salesRows.push({date:String(sale.date).slice(0,10),type:'sale',
      party:sale.customerName||'Walk-in',ref:sale.invoice||'',
      items:(sale.items||[]).length,baseExVat:round2(total-vat),
      vat:vat,totalInclVat:total});});
  (data.returns||[]).forEach(function(r){
    if(!r||!inRange(r.date))return;
    var refund=round2(r.refundTotal);if(refund<=0)return;
    var vat=r.vatTotal!=null?round2(r.vatTotal)
      :(r.items||[]).reduce(function(a,l){return a+(Number(l.vat)||0);},0);
    vat=round2(vat);
    salesRows.push({date:String(r.date).slice(0,10),type:'credit_note',
      party:r.customerName||'—',ref:r.id||r.invoice||'',
      items:(r.items||[]).length,baseExVat:-round2(refund-vat),
      vat:-vat,totalInclVat:-refund});});
  salesRows.sort(function(a,b){return a.date<b.date?-1:a.date>b.date?1:0;});
  function sumRows(rows){var o={count:rows.length,baseExVat:0,vat:0,totalInclVat:0};
    rows.forEach(function(r){
      if(r.baseExVat!=null)o.baseExVat=round2(o.baseExVat+r.baseExVat);
      if(r.vat!=null)o.vat=round2(o.vat+r.vat);
      o.totalInclVat=round2(o.totalInclVat+r.totalInclVat);});return o;}
  var pt=sumRows(purchaseRows),st=sumRows(salesRows);
  var payable=round2(st.vat-pt.vat);
  return {from:f,to:t,purchaseRows:purchaseRows,salesRows:salesRows,
    purchaseTotals:pt,salesTotals:st,
    untrackedPurchases:untracked,untrackedValue:untrackedValue,
    netVatPayable:payable,vatPayableDue:Math.max(0,payable),
    vatCarryForward:round2(Math.max(0,-payable))};}
function vatRegisterCsv(reg){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  reg=reg||{};
  var rows=[['Mushak-style VAT registers (estimate - not an official NBR register/return)',
      'From',reg.from||'','To',reg.to||''],
    ['Register','Serial','Date','Type','Party','Ref / Invoice','Product / Items',
     'Qty','VAT rate %','Base excl. VAT','VAT','Total incl. VAT','Note']];
  (reg.purchaseRows||[]).forEach(function(r,i){rows.push(['Mushak 6.1-style purchase',
    i+1,r.date,r.type,r.party,r.ref,r.product,r.qty,
    r.rate==null?'':r.rate,r.baseExVat==null?'':r.baseExVat,
    r.vat==null?'':r.vat,r.totalInclVat,
    r.tracked?'':'VAT not tracked - no credit claimed']);});
  var pt=reg.purchaseTotals||{};
  rows.push(['Mushak 6.1-style purchase','','','TOTAL','','','','','',
    pt.baseExVat||0,pt.vat||0,pt.totalInclVat||0,
    (reg.untrackedPurchases||0)+' untracked purchases ('+(reg.untrackedValue||0)+')']);
  (reg.salesRows||[]).forEach(function(r,i){rows.push(['Mushak 6.2-style sales',
    i+1,r.date,r.type,r.party,r.ref,r.items+' items','','',
    r.baseExVat,r.vat,r.totalInclVat,'']);});
  var st=reg.salesTotals||{};
  rows.push(['Mushak 6.2-style sales','','','TOTAL','','','','','',
    st.baseExVat||0,st.vat||0,st.totalInclVat||0,''],
    ['VAT summary','','','Net VAT payable (sales VAT - purchase VAT)','','','','','',
     '',reg.netVatPayable||0,'','estimate only - verify NBR/EFD before filing'],
    ['VAT summary','','','Payable due / carry-forward credit','','','','','',
     '',reg.vatPayableDue||0,reg.vatCarryForward||0,'']);
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}

/* Cheque register (চেক রেজিস্টার / PDC): post-dated cheques received
   from customers against baki and issued to suppliers are tracked
   to clearing/bounce. Register only — clearing does NOT move baki
   or supplier due (record that payment separately) so money is
   never double-counted. A server keeps the same cheques table. */
function chequeNumber(branchId,seq){return 'CHQ-'+sanitizeBranchId(branchId)+'-'+String(seq).padStart(6,'0');}
function validDateStr(s){if(!/^\d{4}-\d{2}-\d{2}$/.test(String(s||'')))return false;
  var d=new Date(s+'T00:00:00Z');return !isNaN(d)&&d.toISOString().slice(0,10)===s;}
function makeCheque(input,existing,seq,branchId){
  input=input||{};existing=existing||[];var errors=[];
  var direction=input.direction==='out'?'out':'in';
  var party=String(input.party||'').trim();
  var bank=String(input.bank||'').trim();
  var chequeNo=String(input.chequeNo||'').trim().replace(/\s+/g,'');
  var amount=round2(Number(input.amount)||0);
  if(!party)errors.push('কার চেক / কার নামে — party name required');
  if(!bank)errors.push('ব্যাংকের নাম লাগবে / Bank name required');
  if(!chequeNo)errors.push('চেক নম্বর লাগবে / Cheque number required');
  if(!(amount>0))errors.push('পরিমাণ ০-এর বেশি হতে হবে / Amount must be over 0');
  if(!validDateStr(input.issueDate))errors.push('ইস্যুর তারিখ ঠিক নয় / Invalid issue date');
  if(!validDateStr(input.chequeDate))errors.push('চেকের তারিখ ঠিক নয় / Invalid cheque date');
  if(validDateStr(input.issueDate)&&validDateStr(input.chequeDate)&&input.chequeDate<input.issueDate)
    errors.push('চেকের তারিখ ইস্যুর আগের হতে পারে না / Cheque date before issue date');
  var dup=existing.some(function(c){return c.status!=='cancelled'&&c.direction===direction&&
    String(c.bank||'').trim().toLowerCase()===bank.toLowerCase()&&
    String(c.chequeNo||'').replace(/\s+/g,'')===chequeNo;});
  if(dup)errors.push('একই ব্যাংকের এই চেক নম্বর আগেই আছে / Duplicate cheque number for this bank');
  if(errors.length)return {ok:false,errors:errors};
  return {ok:true,cheque:{id:chequeNumber(branchId,seq),branchId:sanitizeBranchId(branchId),
    direction:direction,party:party,bank:bank,chequeNo:chequeNo,amount:amount,
    issueDate:input.issueDate,chequeDate:input.chequeDate,
    note:String(input.note||'').trim(),status:'pending',settledDate:'',
    bounceReason:'',by:String(input.by||''),createdAt:input.createdAt||''}};}
function chequeDueState(c,today){
  if(!c||c.status!=='pending')return c?c.status:'';
  today=today||new Date().toISOString().slice(0,10);
  if(c.chequeDate<today)return 'overdue';
  if(c.chequeDate===today)return 'due-today';
  var soon=new Date(today+'T00:00:00Z');soon.setUTCDate(soon.getUTCDate()+7);
  return c.chequeDate<=soon.toISOString().slice(0,10)?'due-soon':'pending';}
function transitionCheque(c,action,opts){
  opts=opts||{};
  if(!c)return {ok:false,errors:['চেক পাওয়া যায়নি / Cheque not found']};
  if(c.status!=='pending')return {ok:false,errors:['এই চেক আগেই '+c.status+' — বদলানো যাবে না / Already settled']};
  if(['cleared','bounced','cancelled'].indexOf(action)<0)
    return {ok:false,errors:['অজানা কাজ / Unknown action']};
  if(action==='bounced'&&!String(opts.reason||'').trim())
    return {ok:false,errors:['বাউন্সের কারণ লাগবে / Bounce reason required']};
  if(action==='cancelled'&&!String(opts.reason||'').trim())
    return {ok:false,errors:['বাতিলের কারণ লাগবে / Cancel reason required']};
  var out=Object.assign({},c,{status:action,
    settledDate:validDateStr(opts.date)?opts.date:new Date().toISOString().slice(0,10),
    bounceReason:action==='bounced'?String(opts.reason).trim():c.bounceReason||'',
    note:(c.note?c.note+' · ':'')+(action==='cancelled'?'Cancelled: '+String(opts.reason).trim():''),
    settledBy:String(opts.by||'')});
  return {ok:true,cheque:out};}
function summarizeCheques(list,today){
  var s={pendingIn:0,pendingOut:0,pendingInCount:0,pendingOutCount:0,
    overdue:0,overdueAmount:0,dueSoon:0,dueSoonAmount:0,
    clearedIn:0,clearedOut:0,bounced:0,bouncedAmount:0,cancelled:0};
  (list||[]).forEach(function(c){var a=Number(c.amount)||0;
    if(c.status==='pending'){
      if(c.direction==='out'){s.pendingOut=round2(s.pendingOut+a);s.pendingOutCount++;}
      else{s.pendingIn=round2(s.pendingIn+a);s.pendingInCount++;}
      var st=chequeDueState(c,today);
      if(st==='overdue'){s.overdue++;s.overdueAmount=round2(s.overdueAmount+a);}
      if(st==='due-today'||st==='due-soon'){s.dueSoon++;s.dueSoonAmount=round2(s.dueSoonAmount+a);}}
    else if(c.status==='cleared'){if(c.direction==='out')s.clearedOut=round2(s.clearedOut+a);
      else s.clearedIn=round2(s.clearedIn+a);}
    else if(c.status==='bounced'){s.bounced++;s.bouncedAmount=round2(s.bouncedAmount+a);}
    else if(c.status==='cancelled')s.cancelled++;});
  return s;}
function chequeCsv(list,today){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['ID','Direction','Party','Bank','Cheque No','Amount','Issue Date',
    'Cheque Date','Status','Due State','Settled Date','Bounce Reason','Note','By']];
  (list||[]).forEach(function(c){rows.push([c.id,c.direction==='out'?'issued':'received',
    c.party,c.bank,c.chequeNo,c.amount,c.issueDate,c.chequeDate,c.status,
    chequeDueState(c,today),c.settledDate||'',c.bounceReason||'',c.note||'',c.by||'']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}



/* Payroll & staff advance (বেতন ও অগ্রিম): monthly salary run per
   employee — basic + overtime + bonus, minus absence (basic/30 per
   day), advance recovery (FIFO against open advances) and other
   deductions = net pay. Paying a payroll also writes ONE salary
   expense voucher for the gross-minus-absence amount, so P&L,
   day-book and drawer agree; advance cash itself is NOT an expense
   (it is recovered later), so money is never double-counted.
   A server keeps the same payrolls + staffAdvances tables. */
function payrollNumber(branchId,seq){return 'PAY-'+sanitizeBranchId(branchId)+'-'+String(Math.max(1,Math.floor(Number(seq)||1))).padStart(6,'0');}
function advanceNumber(branchId,seq){return 'ADV-'+sanitizeBranchId(branchId)+'-'+String(Math.max(1,Math.floor(Number(seq)||1))).padStart(6,'0');}
function validMonthStr(s){return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s||''));}
function advanceBalance(a){return round2(Math.max(0,(Number(a&&a.amount)||0)-(Number(a&&a.recovered)||0)));}
function openAdvanceFor(list,employee){
  var name=String(employee||'').trim().toLowerCase();
  return round2((list||[]).filter(function(a){return !a.voided&&
    String(a.employee||'').trim().toLowerCase()===name;})
    .reduce(function(t,a){return t+advanceBalance(a);},0));}
function makeAdvance(input,seq,branchId){
  input=input||{};var errors=[];
  var employee=String(input.employee||'').trim();
  var amount=round2(Number(input.amount)||0);
  var method=String(input.method||'cash').trim().toLowerCase();
  var txnId=String(input.txnId||'').trim();
  if(!employee)errors.push('কর্মীর নাম লাগবে / Employee name required');
  if(!(amount>0))errors.push('পরিমাণ ০-এর বেশি হতে হবে / Amount must be over 0');
  if(!validDateStr(input.date))errors.push('তারিখ ঠিক নয় / Invalid date');
  if(['cash','bkash','nagad','bank'].indexOf(method)<0)errors.push('মাধ্যম ঠিক নয় / Invalid method');
  if(method!=='cash'&&!txnId)errors.push(method+' transaction ID required');
  if(errors.length)return {ok:false,errors:errors};
  return {ok:true,advance:{id:advanceNumber(branchId,seq),
    branchId:sanitizeBranchId(branchId),employee:employee,amount:amount,
    recovered:0,date:input.date,method:method,txnId:txnId,
    note:String(input.note||'').trim(),voided:false,voidReason:'',
    by:String(input.by||''),createdAt:input.createdAt||''}};}
function applyAdvanceRecovery(list,employee,amount){
  var left=round2(Number(amount)||0);
  var name=String(employee||'').trim().toLowerCase();
  var out=(list||[]).map(function(a){return Object.assign({},a);});
  out.filter(function(a){return !a.voided&&
      String(a.employee||'').trim().toLowerCase()===name&&advanceBalance(a)>0;})
    .sort(function(x,y){return String(x.date).localeCompare(String(y.date));})
    .forEach(function(a){if(left<=0)return;
      var take=Math.min(left,advanceBalance(a));
      a.recovered=round2((Number(a.recovered)||0)+take);left=round2(left-take);});
  return {advances:out,unrecovered:left};}
function reverseAdvanceRecovery(list,employee,amount){
  var left=round2(Number(amount)||0);
  var name=String(employee||'').trim().toLowerCase();
  var out=(list||[]).map(function(a){return Object.assign({},a);});
  out.filter(function(a){return !a.voided&&
      String(a.employee||'').trim().toLowerCase()===name&&(Number(a.recovered)||0)>0;})
    .sort(function(x,y){return String(y.date).localeCompare(String(x.date));})
    .forEach(function(a){if(left<=0)return;
      var give=Math.min(left,Number(a.recovered)||0);
      a.recovered=round2((Number(a.recovered)||0)-give);left=round2(left-give);});
  return {advances:out,unreversed:left};}
function makePayroll(input,existing,advances,seq,branchId){
  input=input||{};existing=existing||[];var errors=[];
  var employee=String(input.employee||'').trim();
  var month=String(input.month||'').trim();
  var basic=round2(Number(input.basic)||0);
  var otHours=Math.max(0,Number(input.overtimeHours)||0);
  var otRate=round2(Number(input.overtimeRate)||0);
  var bonus=round2(Number(input.bonus)||0);
  var absentDays=Math.max(0,Number(input.absentDays)||0);
  var advanceDeduct=round2(Number(input.advanceDeduct)||0);
  var otherDeduct=round2(Number(input.otherDeduct)||0);
  var method=String(input.method||'cash').trim().toLowerCase();
  var txnId=String(input.txnId||'').trim();
  if(!employee)errors.push('কর্মীর নাম লাগবে / Employee name required');
  if(!validMonthStr(month))errors.push('মাস ঠিক নয় (YYYY-MM) / Invalid month');
  if(!(basic>0))errors.push('মূল বেতন ০-এর বেশি হতে হবে / Basic salary must be over 0');
  if(otHours>0&&!(otRate>0))errors.push('ওভারটাইমের ঘণ্টা-দর লাগবে / Overtime rate required');
  if(absentDays>31)errors.push('অনুপস্থিতি ৩১ দিনের বেশি নয় / Absent days over 31');
  if(bonus<0||advanceDeduct<0||otherDeduct<0)errors.push('কাটা/বোনাস ঋণাত্মক নয় / Negative amount');
  if(!validDateStr(input.payDate))errors.push('পরিশোধের তারিখ ঠিক নয় / Invalid pay date');
  if(['cash','bkash','nagad','bank'].indexOf(method)<0)errors.push('মাধ্যম ঠিক নয় / Invalid method');
  if(method!=='cash'&&!txnId)errors.push(method+' transaction ID required');
  var dup=existing.some(function(p){return !p.voided&&p.month===month&&
    String(p.employee||'').trim().toLowerCase()===employee.toLowerCase();});
  if(dup)errors.push('এই কর্মীর '+month+' মাসের বেতন আগেই দেওয়া হয়েছে / Salary already paid for this month');
  var openAdv=openAdvanceFor(advances,employee);
  if(advanceDeduct>openAdv)errors.push('অগ্রিম কাটা খোলা অগ্রিমের ('+openAdv+') বেশি নয় / Advance deduction over open advance');
  var overtime=round2(otHours*otRate);
  var gross=round2(basic+overtime+bonus);
  var absenceDeduct=round2(basic/30*absentDays);
  var deductions=round2(absenceDeduct+advanceDeduct+otherDeduct);
  var net=round2(gross-deductions);
  if(net<0)errors.push('কাটা মোট বেতনের বেশি — net ঋণাত্মক হবে / Deductions over gross pay');
  if(errors.length)return {ok:false,errors:errors};
  return {ok:true,payroll:{id:payrollNumber(branchId,seq),
    branchId:sanitizeBranchId(branchId),employee:employee,month:month,
    basic:basic,overtimeHours:otHours,overtimeRate:otRate,overtime:overtime,
    bonus:bonus,absentDays:absentDays,absenceDeduct:absenceDeduct,
    advanceDeduct:advanceDeduct,otherDeduct:otherDeduct,gross:gross,
    deductions:deductions,net:net,
    expenseAmount:round2(gross-absenceDeduct-otherDeduct),
    payDate:input.payDate,method:method,txnId:txnId,
    note:String(input.note||'').trim(),voided:false,voidReason:'',
    expenseId:'',by:String(input.by||''),createdAt:input.createdAt||''}};}
function voidPayroll(p,reason){
  if(!p)return {ok:false,errors:['বেতন record পাওয়া যায়নি / Payroll not found']};
  if(p.voided)return {ok:false,errors:['আগেই বাতিল / Already voided']};
  if(!String(reason||'').trim())return {ok:false,errors:['বাতিলের কারণ লাগবে / Void reason required']};
  return {ok:true,payroll:Object.assign({},p,{voided:true,
    voidReason:String(reason).trim()})};}
function summarizePayroll(list,advances,month){
  var s={month:month||'',count:0,gross:0,net:0,overtime:0,bonus:0,
    absenceDeduct:0,advanceDeduct:0,otherDeduct:0,openAdvance:0,openAdvanceCount:0};
  (list||[]).forEach(function(p){if(p.voided)return;
    if(month&&p.month!==month)return;
    s.count++;s.gross=round2(s.gross+(Number(p.gross)||0));
    s.net=round2(s.net+(Number(p.net)||0));
    s.overtime=round2(s.overtime+(Number(p.overtime)||0));
    s.bonus=round2(s.bonus+(Number(p.bonus)||0));
    s.absenceDeduct=round2(s.absenceDeduct+(Number(p.absenceDeduct)||0));
    s.advanceDeduct=round2(s.advanceDeduct+(Number(p.advanceDeduct)||0));
    s.otherDeduct=round2(s.otherDeduct+(Number(p.otherDeduct)||0));});
  (advances||[]).forEach(function(a){if(a.voided)return;
    var b=advanceBalance(a);if(b>0){s.openAdvance=round2(s.openAdvance+b);s.openAdvanceCount++;}});
  return s;}
function payrollCsv(list){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['ID','Employee','Month','Basic','Overtime Hours','Overtime',
    'Bonus','Gross','Absent Days','Absence Deduct','Advance Deduct',
    'Other Deduct','Net Pay','Pay Date','Method','Txn ID','Status','Note','By']];
  (list||[]).forEach(function(p){rows.push([p.id,p.employee,p.month,p.basic,
    p.overtimeHours,p.overtime,p.bonus,p.gross,p.absentDays,p.absenceDeduct,
    p.advanceDeduct,p.otherDeduct,p.net,p.payDate,p.method,p.txnId||'',
    p.voided?'voided':'paid',p.note||'',p.by||'']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}
function advanceCsv(list){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['ID','Employee','Amount','Recovered','Balance','Date','Method',
    'Txn ID','Status','Note','By']];
  (list||[]).forEach(function(a){rows.push([a.id,a.employee,a.amount,
    a.recovered||0,advanceBalance(a),a.date,a.method,a.txnId||'',
    a.voided?'voided':(advanceBalance(a)>0?'open':'recovered'),
    a.note||'',a.by||'']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}


/* Bank & MFS accounts (ব্যাংক ও মোবাইল ব্যাংকিং হিসাব): named bank /
   bKash / Nagad / card-settlement accounts with opening balance.
   Book balance = opening + manual account transactions (cash deposit
   from drawer, withdrawal to drawer, account-to-account transfer,
   interest; fees debit the source) + derived method flows from the
   day-book (sales, refunds, baki collected, purchases, supplier
   payments, expenses, gift cards) and non-cash staff advances, but
   ONLY from the account opening date and ONLY when it is the single
   active account of its type — with two bKash accounts the app cannot
   know which wallet a sale hit, so it refuses to guess and flags it.
   Deposits/withdrawals also write the matching drawer cash movement,
   so drawer, day-book and account balance agree; a transfer is not
   income or expense. Fees/interest move the account balance only
   (not P&L) until a server posts them to the ledger. A server maps
   this 1:1 to money_accounts + account_txns tables. */
var ACCOUNT_TYPES={bank:'ব্যাংক / Bank',bkash:'bKash',nagad:'Nagad',card:'কার্ড সেটেলমেন্ট / Card'};
var ACCOUNT_TXN_TYPES={deposit:'জমা / Deposit (drawer → account)',
  withdraw:'তোলা / Withdraw (account → drawer)',
  transfer:'স্থানান্তর / Transfer (account → account)',
  interest:'মুনাফা/সুদ / Interest credited'};
function accountNumber(branchId,seq){return 'ACC-'+sanitizeBranchId(branchId)+'-'+String(Math.max(1,Math.floor(Number(seq)||1))).padStart(6,'0');}
function accountTxnNumber(branchId,seq){return 'ATX-'+sanitizeBranchId(branchId)+'-'+String(Math.max(1,Math.floor(Number(seq)||1))).padStart(6,'0');}
function maskAccountNo(no){var s=String(no||'').replace(/\s+/g,'');
  if(!s)return ''; if(s.length<=4)return '••'+s;
  return '••'+s.slice(-4);}
function makeMoneyAccount(input,existing,seq,branchId){
  input=input||{};var errors=[];
  var name=String(input.name||'').trim();
  var type=String(input.type||'').trim().toLowerCase();
  var opening=round2(Number(input.openingBalance)||0);
  if(!name)errors.push('অ্যাকাউন্টের নাম লাগবে / Account name required');
  if(!ACCOUNT_TYPES[type])errors.push('অ্যাকাউন্টের ধরন ঠিক নয় / Invalid account type');
  if(opening<0)errors.push('শুরুর ব্যালান্স ঋণাত্মক নয় / Opening balance cannot be negative');
  if(!validDateStr(input.openingDate))errors.push('শুরুর তারিখ ঠিক নয় / Invalid opening date');
  var dup=(existing||[]).some(function(a){return a.active!==false&&a.type===type&&
    String(a.name||'').trim().toLowerCase()===name.toLowerCase();});
  if(dup)errors.push('একই নামের এই ধরনের অ্যাকাউন্ট আগেই আছে / Account already exists');
  if(errors.length)return {ok:false,errors:errors};
  return {ok:true,account:{id:accountNumber(branchId,seq),
    branchId:sanitizeBranchId(branchId),name:name,type:type,
    accountNo:String(input.accountNo||'').trim(),
    openingBalance:opening,openingDate:input.openingDate,active:true,
    lastStatement:null,by:String(input.by||''),createdAt:input.createdAt||''}};}
function accountTxnEffect(t){
  /* Signed effect per account id for one manual transaction. */
  var out={},amt=round2(t&&t.amount),fee=round2(t&&t.fee);
  if(!t||t.voided||!(amt>0))return out;
  if(t.type==='deposit'&&t.toAccountId)out[t.toAccountId]=round2(amt-fee);
  else if(t.type==='withdraw'&&t.fromAccountId)out[t.fromAccountId]=round2(-(amt+fee));
  else if(t.type==='transfer'){
    if(t.fromAccountId)out[t.fromAccountId]=round2(-(amt+fee));
    if(t.toAccountId)out[t.toAccountId]=round2((out[t.toAccountId]||0)+amt);}
  else if(t.type==='interest'&&t.toAccountId)out[t.toAccountId]=amt;
  return out;}
function accountBalances(accounts,txns,data){
  accounts=(accounts||[]).filter(Boolean);data=data||{};
  var typeCount={};accounts.forEach(function(a){
    if(a.active!==false)typeCount[a.type]=(typeCount[a.type]||0)+1;});
  var book=buildDayBook(data,'','');
  return accounts.map(function(a){
    var manual=0,manualIn=0,manualOut=0;
    (txns||[]).forEach(function(t){var e=accountTxnEffect(t)[a.id];
      if(e){manual=round2(manual+e);
        if(e>0)manualIn=round2(manualIn+e);else manualOut=round2(manualOut-e);}});
    var derived=0,derivedIn=0,derivedOut=0;
    var autoAllocated=a.active!==false&&typeCount[a.type]===1;
    if(autoAllocated){
      book.entries.forEach(function(e){
        if(e.nonCash||e.method!==a.type)return;
        if(String(e.date||'').slice(0,10)<String(a.openingDate||''))return;
        derivedIn=round2(derivedIn+(Number(e.in)||0));
        derivedOut=round2(derivedOut+(Number(e.out)||0));});
      (data.staffAdvances||[]).forEach(function(x){
        if(x.voided||x.method!==a.type)return;
        if(String(x.date||'').slice(0,10)<String(a.openingDate||''))return;
        derivedOut=round2(derivedOut+(Number(x.amount)||0));});
      derived=round2(derivedIn-derivedOut);}
    var opening=round2(a.openingBalance);
    return {id:a.id,name:a.name,type:a.type,accountNo:a.accountNo||'',
      maskedNo:maskAccountNo(a.accountNo),openingBalance:opening,
      openingDate:a.openingDate,active:a.active!==false,
      manualNet:manual,manualIn:manualIn,manualOut:manualOut,
      derivedNet:derived,derivedIn:derivedIn,derivedOut:derivedOut,
      autoAllocated:autoAllocated,
      balance:round2(opening+manual+derived),
      lastStatement:a.lastStatement||null};});}
function makeAccountTxn(input,accounts,txns,balances,seq,branchId){
  input=input||{};var errors=[];
  var type=String(input.type||'').trim().toLowerCase();
  var amount=round2(Number(input.amount)||0);
  var fee=round2(Number(input.fee)||0);
  var fromId=String(input.fromAccountId||''),toId=String(input.toAccountId||'');
  var ref=String(input.ref||'').trim();
  function find(id){return (accounts||[]).find(function(a){return a.id===id&&a.active!==false;});}
  if(!ACCOUNT_TXN_TYPES[type])errors.push('লেনদেনের ধরন ঠিক নয় / Invalid transaction type');
  if(!(amount>0))errors.push('পরিমাণ ০-এর বেশি হতে হবে / Amount must be over 0');
  if(fee<0)errors.push('ফি ঋণাত্মক নয় / Fee cannot be negative');
  if(type==='deposit'&&fee>=amount&&amount>0)
    errors.push('ফি জমার পরিমাণের সমান/বেশি হতে পারে না / Fee must be under deposit amount');
  if(type==='interest'&&fee>0)errors.push('মুনাফায় ফি বসবে না / No fee on interest');
  if(!validDateStr(input.date))errors.push('তারিখ ঠিক নয় / Invalid date');
  if((type==='deposit'||type==='interest')&&!find(toId))
    errors.push('কোন অ্যাকাউন্টে জমা হবে বাছুন / Choose destination account');
  if((type==='withdraw'||type==='transfer')&&!find(fromId))
    errors.push('কোন অ্যাকাউন্ট থেকে যাবে বাছুন / Choose source account');
  if(type==='transfer'){if(!find(toId))errors.push('কোন অ্যাকাউন্টে যাবে বাছুন / Choose destination account');
    if(fromId&&fromId===toId)errors.push('একই অ্যাকাউন্টে স্থানান্তর হবে না / Same-account transfer');}
  if(ref&&(txns||[]).some(function(t){return !t.voided&&
      String(t.ref||'').trim().toLowerCase()===ref.toLowerCase();}))
    errors.push('এই slip/Txn ref আগেই লেখা হয়েছে / Duplicate slip/Txn ref');
  if((type==='withdraw'||type==='transfer')&&balances){
    var bal=(balances||[]).find(function(b){return b.id===fromId;});
    if(bal&&round2(amount+fee)>bal.balance)
      errors.push('অ্যাকাউন্টে যথেষ্ট ব্যালান্স নেই (আছে '+bal.balance+') / Insufficient account balance');}
  if(errors.length)return {ok:false,errors:errors};
  return {ok:true,txn:{id:accountTxnNumber(branchId,seq),
    branchId:sanitizeBranchId(branchId),type:type,amount:amount,fee:fee,
    fromAccountId:(type==='withdraw'||type==='transfer')?fromId:'',
    toAccountId:(type==='deposit'||type==='transfer'||type==='interest')?toId:'',
    date:input.date,ref:ref,note:String(input.note||'').trim(),
    voided:false,voidReason:'',by:String(input.by||''),
    createdAt:input.createdAt||''}};}
function voidAccountTxn(t,reason){
  if(!t)return {ok:false,errors:['লেনদেন পাওয়া যায়নি / Transaction not found']};
  if(t.voided)return {ok:false,errors:['আগেই বাতিল / Already voided']};
  if(!String(reason||'').trim())return {ok:false,errors:['বাতিলের কারণ লাগবে / Void reason required']};
  return {ok:true,txn:Object.assign({},t,{voided:true,
    voidReason:String(reason).trim()})};}
function reconcileAccount(bookBalance,statementBalance){
  var book=round2(bookBalance),stmt=round2(statementBalance);
  var diff=round2(stmt-book);
  return {bookBalance:book,statementBalance:stmt,diff:diff,
    status:diff===0?'matched':(diff>0?'statement_higher':'statement_lower')};}
function summarizeAccounts(rows){
  var s={count:0,totalBalance:0,byType:{},unallocated:0,negative:0};
  (rows||[]).forEach(function(r){if(!r.active)return;s.count++;
    s.totalBalance=round2(s.totalBalance+r.balance);
    s.byType[r.type]=round2((s.byType[r.type]||0)+r.balance);
    if(!r.autoAllocated)s.unallocated++;
    if(r.balance<0)s.negative++;});
  return s;}
function moneyAccountsCsv(rows){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var out=[['Account ID','Name','Type','Account No (masked)','Opening Date',
    'Opening Balance','Manual Net','Derived Method Net','Book Balance',
    'Auto Allocated','Statement Balance','Statement Diff']];
  (rows||[]).forEach(function(r){out.push([r.id,r.name,r.type,r.maskedNo,
    r.openingDate,r.openingBalance,r.manualNet,r.derivedNet,r.balance,
    r.autoAllocated?'yes':'no',
    r.lastStatement?r.lastStatement.statementBalance:'',
    r.lastStatement?r.lastStatement.diff:'']);});
  return out.map(function(r){return r.map(q).join(',');}).join('\n');}
function accountTxnsCsv(list,accounts){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  function nm(id){var a=(accounts||[]).find(function(x){return x.id===id;});
    return a?a.name+' ('+a.type+')':(id||'');}
  var out=[['Txn ID','Date','Type','From','To','Amount','Fee','Ref','Status','Note','By']];
  (list||[]).forEach(function(t){out.push([t.id,t.date,t.type,
    nm(t.fromAccountId),nm(t.toAccountId),t.amount,t.fee||0,t.ref||'',
    t.voided?'voided':'posted',t.note||'',t.by||'']);});
  return out.map(function(r){return r.map(q).join(',');}).join('\n');}



/* Fixed assets & depreciation (সম্পদ ও অবচয়): fridge, shelf, POS
   terminal, generator — capital items are not a one-month expense.
   Straight-line over useful life to salvage value; book value is
   derived from purchase month, never stored. Posting a month writes
   one non-cash expense voucher per asset (head/method depreciation),
   so P&L carries the cost while drawer/day-book money never moves.
   Disposal records proceeds + gain/loss in the register only — cash
   received is recorded in its own flow, never double-counted. */
var ASSET_CATEGORIES={fridge:'ফ্রিজ/ফ্রিজার',shelf:'তাক/আসবাব',pos:'POS/কম্পিউটার',
  generator:'জেনারেটর/IPS',vehicle:'যানবাহন',ac:'এসি/ফ্যান',other:'অন্যান্য'};
function assetNumber(branchId,seq){return 'AST-'+sanitizeBranchId(branchId)+'-'+
  String(Math.max(1,Math.floor(Number(seq)||1))).padStart(4,'0');}
function monthDiff(a,b){ /* whole months b-a for YYYY-MM */
  return (Number(b.slice(0,4))-Number(a.slice(0,4)))*12+
    (Number(b.slice(5,7))-Number(a.slice(5,7)));}
function makeFixedAsset(input,existing,seq,branchId){
  input=input||{};var errors=[];
  var name=String(input.name||'').trim();
  if(!name)errors.push('সম্পদের নাম লাগবে / Asset name required');
  var cat=String(input.category||'other').trim().toLowerCase();
  if(!ASSET_CATEGORIES[cat])errors.push('ধরন ঠিক নয় / Invalid category');
  var cost=round2(Number(input.cost)||0);
  if(!(cost>0))errors.push('কেনা দাম ০-এর বেশি হতে হবে / Cost must be over 0');
  var salvage=round2(Number(input.salvage)||0);
  if(salvage<0||salvage>=cost)errors.push('শেষ মূল্য (salvage) কেনা দামের কম হতে হবে / Salvage must be under cost');
  var life=Math.floor(Number(input.lifeMonths)||0);
  if(life<1||life>600)errors.push('আয়ু ১–৬০০ মাস / Life must be 1-600 months');
  if(!validDateStr(input.purchaseDate))errors.push('কেনার তারিখ ঠিক নয় / Invalid purchase date');
  var serial=String(input.serial||'').trim();
  if(serial&&(existing||[]).some(function(a){return a.status!=='disposed'&&
      String(a.serial||'').trim().toLowerCase()===serial.toLowerCase();}))
    errors.push('এই serial নম্বরের সম্পদ আগেই আছে / Duplicate serial');
  if(errors.length)return {ok:false,errors:errors};
  return {ok:true,asset:{id:assetNumber(branchId,seq),
    branchId:sanitizeBranchId(branchId),name:name,category:cat,cost:cost,
    salvage:salvage,lifeMonths:life,purchaseDate:input.purchaseDate,
    location:String(input.location||'').trim(),serial:serial,
    note:String(input.note||'').trim(),status:'active',
    disposedDate:'',disposalProceeds:0,disposalNote:'',
    by:String(input.by||''),createdAt:input.createdAt||''}};}
function assetMonthlyDepreciation(a){
  if(!a||!(a.lifeMonths>0))return 0;
  return round2((round2(a.cost)-round2(a.salvage))/a.lifeMonths);}
function assetBookValue(a,asOfMonth){
  /* Months elapsed from purchase month (purchase month counts 0 —
     first depreciation is the following month-end posting). */
  var cost=round2(a&&a.cost),salv=round2(a&&a.salvage);
  var m=String(asOfMonth||'').slice(0,7);
  var pm=String(a&&a.purchaseDate||'').slice(0,7);
  var elapsed=(m&&pm)?Math.max(0,monthDiff(pm,m)):0;
  var capped=Math.min(elapsed,Math.max(0,Math.floor(Number(a&&a.lifeMonths)||0)));
  var accum=round2(Math.min(cost-salv,assetMonthlyDepreciation(a)*capped));
  return {elapsedMonths:elapsed,accumulated:accum,
    bookValue:round2(cost-accum),monthly:assetMonthlyDepreciation(a),
    fullyDepreciated:capped>=(Number(a&&a.lifeMonths)||0)};}
function depreciationPlan(assets,month,expenses){
  /* Lines still to post for YYYY-MM: active, bought before/at month,
     not disposed before month, not fully depreciated, not posted. */
  var m=String(month||'').slice(0,7);
  if(!/^\d{4}-\d{2}$/.test(m))return [];
  var posted={};(expenses||[]).forEach(function(x){
    if(x&&!x.voided&&x.recurringId)posted[x.recurringId]=true;});
  return (assets||[]).filter(function(a){return a&&a.status!=='disposed';})
    .map(function(a){
      var pm=String(a.purchaseDate||'').slice(0,7);
      var bv=assetBookValue(a,m);
      var amt=0;
      if(pm<m&&bv.elapsedMonths<=a.lifeMonths)
        amt=round2(Math.min(bv.monthly,
          round2(a.cost)-round2(a.salvage)-round2(
            assetMonthlyDepreciation(a)*Math.max(0,bv.elapsedMonths-1))));
      return {assetId:a.id,name:a.name,month:m,amount:Math.max(0,amt),
        key:'DEP-'+a.id+'-'+m,alreadyPosted:!!posted['DEP-'+a.id+'-'+m]};})
    .filter(function(l){return l.amount>0;});}
function disposeAsset(a,input){
  if(!a)return {ok:false,errors:['সম্পদ পাওয়া যায়নি / Asset not found']};
  if(a.status==='disposed')return {ok:false,errors:['আগেই বিক্রি/বাদ হয়েছে / Already disposed']};
  input=input||{};
  if(!validDateStr(input.date))return {ok:false,errors:['তারিখ ঠিক নয় / Invalid date']};
  if(input.date<String(a.purchaseDate||''))
    return {ok:false,errors:['বিক্রির তারিখ কেনার আগের নয় / Disposal before purchase']};
  var proceeds=round2(Number(input.proceeds)||0);
  if(proceeds<0)return {ok:false,errors:['বিক্রির টাকা ঋণাত্মক নয় / Proceeds cannot be negative']};
  var bv=assetBookValue(a,String(input.date).slice(0,7)).bookValue;
  var out=Object.assign({},a,{status:'disposed',disposedDate:input.date,
    disposalProceeds:proceeds,disposalNote:String(input.note||'').trim(),
    bookValueAtDisposal:bv,gainLoss:round2(proceeds-bv)});
  return {ok:true,asset:out};}
function summarizeAssets(assets,asOfMonth){
  var s={count:0,disposed:0,totalCost:0,totalBookValue:0,
    totalAccumulated:0,monthlyDepreciation:0,byCategory:{}};
  (assets||[]).forEach(function(a){if(!a)return;
    if(a.status==='disposed'){s.disposed++;return;}
    var bv=assetBookValue(a,asOfMonth);s.count++;
    s.totalCost=round2(s.totalCost+round2(a.cost));
    s.totalBookValue=round2(s.totalBookValue+bv.bookValue);
    s.totalAccumulated=round2(s.totalAccumulated+bv.accumulated);
    if(!bv.fullyDepreciated)
      s.monthlyDepreciation=round2(s.monthlyDepreciation+bv.monthly);
    s.byCategory[a.category]=round2((s.byCategory[a.category]||0)+bv.bookValue);});
  return s;}
function fixedAssetsCsv(assets,asOfMonth){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var out=[['Asset ID','Name','Category','Purchase Date','Cost','Salvage',
    'Life Months','Monthly Depreciation','Accumulated','Book Value',
    'Location','Serial','Status','Disposed Date','Proceeds','Gain/Loss']];
  (assets||[]).forEach(function(a){var bv=assetBookValue(a,asOfMonth);
    out.push([a.id,a.name,ASSET_CATEGORIES[a.category]||a.category,
      a.purchaseDate,a.cost,a.salvage,a.lifeMonths,bv.monthly,
      bv.accumulated,bv.bookValue,a.location||'',a.serial||'',a.status,
      a.disposedDate||'',a.status==='disposed'?a.disposalProceeds:'',
      a.status==='disposed'?a.gainLoss:'']);});
  return out.map(function(r){return r.map(q).join(',');}).join('\n');}

/* ---------- Sales heatmap & peak hours (read-only) ----------
   Weekday (Sat-first, BD week) x hour-of-day net sales. Timestamps
   are stored UTC (`at`); opts.tzOffsetMinutes (default +360, Dhaka)
   converts to shop-local weekday/hour. Records without a usable
   timestamp land in an honest unknown-time bucket — never guessed
   into an hour. Quotations excluded; returns subtract in the hour
   they were processed. No new collection, no sync event. */
var HEAT_WEEKDAYS=[{dow:6,bn:'শনিবার',en:'Saturday'},{dow:0,bn:'রবিবার',en:'Sunday'},
  {dow:1,bn:'সোমবার',en:'Monday'},{dow:2,bn:'মঙ্গলবার',en:'Tuesday'},
  {dow:3,bn:'বুধবার',en:'Wednesday'},{dow:4,bn:'বৃহস্পতিবার',en:'Thursday'},
  {dow:5,bn:'শুক্রবার',en:'Friday'}];
function heatHourLabel(h){h=((Number(h)||0)%24+24)%24;
  function p(n){return (n<10?'0':'')+n;}
  return p(h)+':00–'+p((h+1)%24)+':00';}
function salesHeatmap(data,opts){
  data=data||{};opts=opts||{};
  var r=statementRange(opts.from,opts.to);
  var offset=(opts.tzOffsetMinutes==null?360:Number(opts.tzOffsetMinutes))||0;
  function inRange(d){return d&&(!r.from||d>=r.from)&&(!r.to||d<=r.to);}
  function slotOf(rec){
    var ts=Date.parse(rec&&rec.at||'');
    if(!isNaN(ts)){var local=new Date(ts+offset*60000);
      return {date:local.toISOString().slice(0,10),dow:local.getUTCDay(),
        hour:local.getUTCHours(),known:true};}
    var d=String((rec&&rec.date)||'').slice(0,10);
    if(/^\d{4}-\d{2}-\d{2}$/.test(d))
      return {date:d,dow:new Date(d+'T00:00:00Z').getUTCDay(),hour:null,known:false};
    return null;}
  function blank(){return {invoices:0,gross:0,returnsCount:0,refunds:0,net:0};}
  var cells={},weekdayTotals={},hourTotals={},unknown=blank();
  HEAT_WEEKDAYS.forEach(function(w){cells[w.dow]={};weekdayTotals[w.dow]=blank();
    for(var h=0;h<24;h++){cells[w.dow][h]=blank();
      if(!hourTotals[h])hourTotals[h]=blank();}});
  var totals=blank();
  function add(rec,amount,isReturn){
    var s=slotOf(rec);if(!s||!inRange(s.date))return;
    var targets=[totals];
    if(s.known)targets.push(cells[s.dow][s.hour],weekdayTotals[s.dow],hourTotals[s.hour]);
    else targets.push(unknown);
    targets.forEach(function(t){
      if(isReturn){t.returnsCount++;t.refunds=round2(t.refunds+amount);}
      else{t.invoices++;t.gross=round2(t.gross+amount);}
      t.net=round2(t.gross-t.refunds);});}
  (data.sales||[]).forEach(function(sale){
    if(!sale||sale.quotation)return;
    add(sale,Number(sale.total)||0,false);});
  (data.returns||[]).forEach(function(ret){
    if(!ret)return;
    add(ret,Number(ret.refundTotal)||0,true);});
  /* How many times each weekday occurs in the range, so a weekday
     that appears 5 times is not unfairly "bigger" than one with 4. */
  var occurrences={};HEAT_WEEKDAYS.forEach(function(w){occurrences[w.dow]=0;});
  var spanDays=0;
  if(r.from&&r.to){var t0=Date.parse(r.from+'T00:00:00Z'),
      t1=Date.parse(r.to+'T00:00:00Z');
    if(!isNaN(t0)&&!isNaN(t1)&&t1>=t0){spanDays=Math.round((t1-t0)/86400000)+1;
      for(var i=0;i<spanDays;i++)
        occurrences[new Date(t0+i*86400000).getUTCDay()]++;}}
  var slots=[];
  HEAT_WEEKDAYS.forEach(function(w){for(var h=0;h<24;h++){
    var c=cells[w.dow][h];
    if(c.invoices||c.returnsCount)slots.push({dow:w.dow,weekdayBn:w.bn,
      weekdayEn:w.en,hour:h,hourLabel:heatHourLabel(h),invoices:c.invoices,
      gross:c.gross,returnsCount:c.returnsCount,refunds:c.refunds,net:c.net,
      sharePct:totals.net>0?round2(c.net/totals.net*100):0,
      avgPerOccurrence:occurrences[w.dow]?
        round2(c.net/occurrences[w.dow]):null});}});
  slots.sort(function(a,b){return b.net-a.net||b.invoices-a.invoices||
    a.dow-b.dow||a.hour-b.hour;});
  var weekdayRows=HEAT_WEEKDAYS.map(function(w){var t=weekdayTotals[w.dow];
    return {dow:w.dow,bn:w.bn,en:w.en,occurrences:occurrences[w.dow],
      invoices:t.invoices,gross:t.gross,returnsCount:t.returnsCount,
      refunds:t.refunds,net:t.net,
      sharePct:totals.net>0?round2(t.net/totals.net*100):0,
      avgPerDay:occurrences[w.dow]?round2(t.net/occurrences[w.dow]):null,
      avgBasket:t.invoices?round2(t.gross/t.invoices):0};});
  var hourRows=[];for(var hh=0;hh<24;hh++){var ht=hourTotals[hh];
    hourRows.push({hour:hh,hourLabel:heatHourLabel(hh),invoices:ht.invoices,
      gross:ht.gross,returnsCount:ht.returnsCount,refunds:ht.refunds,net:ht.net,
      sharePct:totals.net>0?round2(ht.net/totals.net*100):0});}
  var peakWeekday=weekdayRows.slice().sort(function(a,b){
    return (b.avgPerDay==null?b.net:b.avgPerDay)-
      (a.avgPerDay==null?a.net:a.avgPerDay);})[0]||null;
  var peakHour=hourRows.slice().sort(function(a,b){
    return b.net-a.net||b.invoices-a.invoices;})[0]||null;
  if(peakHour&&!peakHour.invoices&&!peakHour.returnsCount)peakHour=null;
  if(peakWeekday&&!peakWeekday.invoices&&!peakWeekday.returnsCount)peakWeekday=null;
  var top3=slots.slice(0,3).reduce(function(a,s){return a+s.net;},0);
  var activeHours=hourRows.filter(function(x){return x.invoices||x.returnsCount;})
    .map(function(x){return x.hour;});
  return {from:r.from,to:r.to,spanDays:spanDays,tzOffsetMinutes:offset,
    cells:cells,weekdayRows:weekdayRows,hourRows:hourRows,slots:slots,
    topSlots:slots.slice(0,5),peakCell:slots[0]||null,
    peakWeekday:peakWeekday,peakHour:peakHour,unknown:unknown,totals:totals,
    top3SharePct:totals.net>0?round2(top3/totals.net*100):0,
    minHour:activeHours.length?Math.min.apply(null,activeHours):8,
    maxHour:activeHours.length?Math.max.apply(null,activeHours):22};}
function salesHeatmapCsv(report){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Weekday','Weekday (Bangla)','Hour','From','To','Invoices','Gross',
    'Returns','Refunds','Net','Share %','Avg net per occurrence']];
  ((report&&report.slots)||[]).forEach(function(s){rows.push([s.weekdayEn,
    s.weekdayBn,s.hourLabel,report.from,report.to,s.invoices,s.gross,
    s.returnsCount,s.refunds,s.net,s.sharePct,
    s.avgPerOccurrence==null?'':s.avgPerOccurrence]);});
  var u=report&&report.unknown;
  if(u&&(u.invoices||u.returnsCount))rows.push(['Unknown time','সময় জানা নেই','',
    report.from,report.to,u.invoices,u.gross,u.returnsCount,u.refunds,u.net,'','']);
  return rows.map(function(row){return row.map(q).join(',');}).join('\n');}

/* ---------- Balance sheet snapshot (read-only) ----------
   সম্পদ = দায় + মালিকানা, derived live from the collections the
   shop already keeps — no new collection, no sync event. Honesty
   rules so nothing is double-counted: inventory at COST (retail
   is a memo), pending cheques are memo only (the baki / supplier
   due behind them is still counted), open-PO commitment and the
   all-time VAT estimate are memo only (VAT payments to NBR are
   not a recorded flow yet, so counting it as a liability would
   overstate forever), negative bank/MFS balances reclassify to
   overdraft liability, customer advance (negative baki) is a
   liability. Drawer cash is today's expected drawer only —
   yesterday's cash must sit in a money account or it is missing,
   and the warnings say so. Equity is the residual (owner capital
   + retained profit), labelled as such, never invented. */
function buildBalanceSheet(data,opts){
  data=data||{};opts=opts||{};
  var asOf=validDateStr(opts.asOf)?opts.asOf:'';
  function sum(list,fn){return round2((list||[]).reduce(function(a,x){
    return a+(fn(x)||0);},0));}
  var invCost=0,invRetail=0,negStock=0,stockedProducts=0;
  (data.products||[]).forEach(function(p){if(!p)return;
    var st=Number(p.stock)||0;
    if(st<0)negStock++;
    if(st>0){stockedProducts++;
      invCost=round2(invCost+st*(Number(p.cost)||0));
      invRetail=round2(invRetail+st*(Number(p.price)||0));}});
  var baki=0,bakiCount=0,custAdvance=0,points=0;
  (data.customers||[]).forEach(function(c){if(!c)return;
    var b=round2(c.balance);
    if(b>0){baki=round2(baki+b);bakiCount++;}
    else if(b<0)custAdvance=round2(custAdvance-b);
    points+=Math.max(0,Math.floor(Number(c.points)||0));});
  var loyaltyLiability=round2(points*loyaltyCfg(data.settings).pointValue);
  var acctRows=accountBalances(data.moneyAccounts,data.accountTxns,data);
  var bankPositive=0,overdraft=0,unallocated=0,acctByType={};
  acctRows.forEach(function(r){if(!r.active)return;
    if(r.balance>=0){bankPositive=round2(bankPositive+r.balance);
      acctByType[r.type]=round2((acctByType[r.type]||0)+r.balance);}
    else overdraft=round2(overdraft-r.balance);
    if(!r.autoAllocated)unallocated++;});
  var drawerCash=opts.drawerCash!=null?round2(opts.drawerCash)
    :(asOf?drawerForDate(data,asOf).expected:0);
  var supplierDue=0,supplierCredit=0;
  (data.suppliers||[]).forEach(function(x){if(!x)return;
    supplierDue=round2(supplierDue+Math.max(0,round2(x.due)));
    supplierCredit=round2(supplierCredit+
      Math.max(0,round2(x.creditBalance)));});
  var gift=giftSummary(data.giftCards,asOf||undefined);
  var advanceAsset=sum(data.staffAdvances,function(a){
    return a&&!a.voided?advanceBalance(a):0;});
  var assetSum=summarizeAssets(data.fixedAssets,
    asOf?asOf.slice(0,7):undefined);
  var cheques=summarizeCheques(data.cheques,asOf||undefined);
  var openPo=sum(data.purchaseOrders,function(po){
    return po&&poStatus(po)!=='cancelled'&&poStatus(po)!=='received'
      ?Math.max(0,(Number(po.total)||0)-(Number(po.receivedValue)||0)):0;});
  var vatMemo=0;
  try{vatMemo=round2(vatRegisters(data,{}).netVatPayable);}catch(e){vatMemo=0;}
  var assetLines=[
    {key:'inventory',bn:'মজুদ পণ্য (cost দরে)',en:'Inventory at cost',
     amount:invCost,note:stockedProducts+' পণ্যে স্টক আছে',noteEn:stockedProducts+' products in stock'},
    {key:'baki',bn:'কাস্টমার বাকি পাওনা',en:'Customer baki receivable',
     amount:baki,note:bakiCount+' কাস্টমার',noteEn:bakiCount+' customers'},
    {key:'bank',bn:'ব্যাংক / bKash / Nagad / কার্ড',en:'Bank & MFS balances',
     amount:bankPositive,note:acctRows.filter(function(r){
       return r.active;}).length+' অ্যাকাউন্ট',
     noteEn:acctRows.filter(function(r){return r.active;}).length+' accounts'},
    {key:'drawer',bn:'ড্রয়ারে নগদ (আজকের expected)',en:'Drawer cash (today, expected)',
     amount:drawerCash,note:'float + আজকের নগদ চলাচল',noteEn:'float + today’s cash movement'},
    {key:'supplierCredit',bn:'সাপ্লায়ারের কাছে জমা (credit)',
     en:'Supplier credit balance',amount:supplierCredit,note:''},
    {key:'staffAdvance',bn:'কর্মীর অগ্রিম পাওনা',en:'Staff advances outstanding',
     amount:advanceAsset,note:''},
    {key:'fixedAssets',bn:'সম্পদ (অবচয় বাদে book value)',
     en:'Fixed assets at book value',amount:assetSum.totalBookValue,
     note:assetSum.count+' সম্পদ',noteEn:assetSum.count+' assets'}];
  var liabilityLines=[
    {key:'supplierDue',bn:'সাপ্লায়ার বাকি দেয়',en:'Supplier due payable',
     amount:supplierDue,note:''},
    {key:'giftCards',bn:'গিফট কার্ড / স্টোর ক্রেডিট দায়',
     en:'Gift card liability',amount:gift.outstanding,
     note:(gift.active+gift.partial)+' কার্ড চালু',noteEn:(gift.active+gift.partial)+' cards active'},
    {key:'loyalty',bn:'লয়ালটি পয়েন্ট দায়',en:'Loyalty points liability',
     amount:loyaltyLiability,note:points+' pts'},
    {key:'customerAdvance',bn:'কাস্টমারের অগ্রিম জমা',
     en:'Customer advances',amount:custAdvance,note:''},
    {key:'overdraft',bn:'ব্যাংক/MFS ঋণাত্মক ব্যালান্স (overdraft)',
     en:'Account overdraft',amount:overdraft,note:''}];
  var totalAssets=sum(assetLines,function(l){return l.amount;});
  var totalLiabilities=sum(liabilityLines,function(l){return l.amount;});
  var equity=round2(totalAssets-totalLiabilities);
  var currentAssets=round2(totalAssets-assetSum.totalBookValue);
  var workingCapital=round2(currentAssets-totalLiabilities);
  assetLines.forEach(function(l){l.sharePct=totalAssets>0
    ?round2(l.amount/totalAssets*100):0;});
  liabilityLines.forEach(function(l){l.sharePct=totalLiabilities>0
    ?round2(l.amount/totalLiabilities*100):0;});
  var warnings=[],warningsEn=[];
  if(!acctRows.some(function(r){return r.active;})){warnings.push('কোনো ব্যাংক/bKash/Nagad অ্যাকাউন্ট যোগ করা নেই — '+
      'ডিজিটাল টাকা ও আগের দিনের নগদ এই ছবিতে নেই, সম্পদ কম দেখাবে। '+
      'Reports → Bank & MFS থেকে অ্যাকাউন্ট যোগ করুন।');
    warningsEn.push('No bank/bKash/Nagad account added — digital money and '+
      'previous days’ cash are missing from this picture, so assets look lower. '+
      'Add an account from Reports → Bank & MFS.');}
  if(unallocated){warnings.push(unallocated+'টি অ্যাকাউন্টে বিক্রির টাকা '+
    'auto যোগ হয় না (একই ধরনের একাধিক অ্যাকাউন্ট) — ব্যালান্স হাতে মেলান।');
    warningsEn.push('Sales money does not auto-add to '+unallocated+' account(s) '+
    '(more than one account of the same type) — reconcile the balance by hand.');}
  if(negStock){warnings.push(negStock+'টি পণ্যের স্টক ঋণাত্মক — '+
    'মজুদের মূল্যে ধরা হয়নি; Stock Count দিয়ে ঠিক করুন।');
    warningsEn.push(negStock+' product(s) have negative stock — not counted '+
    'in inventory value; fix with Stock Count.');}
  if(drawerCash<0){warnings.push('ড্রয়ারের expected নগদ ঋণাত্মক — '+
    'float/খরচ/পেটি ক্যাশের লেখা যাচাই করুন।');
    warningsEn.push('Expected drawer cash is negative — check the float, '+
    'expense and petty-cash entries.');}
  if(equity<0){warnings.push('দায় সম্পদের চেয়ে বেশি — মালিকানা ঋণাত্মক। '+
    'সাপ্লায়ার বাকি ও বাকি আদায়ে আগে নজর দিন।');
    warningsEn.push('Liabilities exceed assets — net worth is negative. '+
    'Look at supplier due and baki collection first.');}
  return {asOf:asOf,assetLines:assetLines,liabilityLines:liabilityLines,
    totalAssets:totalAssets,totalLiabilities:totalLiabilities,
    equity:equity,currentAssets:currentAssets,
    workingCapital:workingCapital,
    currentRatio:totalLiabilities>0
      ?round2(currentAssets/totalLiabilities):null,
    debtRatioPct:totalAssets>0
      ?round2(totalLiabilities/totalAssets*100):null,
    equityRatioPct:totalAssets>0?round2(equity/totalAssets*100):null,
    balanced:round2(totalLiabilities+equity)===totalAssets,
    memo:{inventoryAtRetail:invRetail,
      potentialMargin:round2(invRetail-invCost),
      pendingChequesIn:cheques.pendingIn,
      pendingChequesOut:cheques.pendingOut,
      openPurchaseOrders:openPo,vatPayableEstimate:vatMemo,
      expiredGiftBalance:gift.expiredBalance},
    warnings:warnings,warningsEn:warningsEn};}
function balanceSheetCsv(bs){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  var rows=[['Section','Item (Bangla)','Item','Amount (BDT)','Share %','Note']];
  ((bs&&bs.assetLines)||[]).forEach(function(l){rows.push(['Assets',
    l.bn,l.en,l.amount,l.sharePct,l.note||'']);});
  rows.push(['Assets','মোট সম্পদ','Total assets',
    bs?bs.totalAssets:0,'','']);
  ((bs&&bs.liabilityLines)||[]).forEach(function(l){rows.push(['Liabilities',
    l.bn,l.en,l.amount,l.sharePct,l.note||'']);});
  rows.push(['Liabilities','মোট দায়','Total liabilities',
    bs?bs.totalLiabilities:0,'','']);
  rows.push(['Equity','মালিকানা (সম্পদ − দায়, অবশিষ্ট)',
    'Owner equity (residual)',bs?bs.equity:0,
    bs&&bs.equityRatioPct!=null?bs.equityRatioPct:'','']);
  rows.push(['Check','দায় + মালিকানা = সম্পদ',
    'Liabilities + equity = assets',
    bs?round2(bs.totalLiabilities+bs.equity):0,'',
    bs&&bs.balanced?'balanced':'NOT balanced']);
  if(bs){rows.push(['Memo (not in totals)','মজুদ বিক্রয়মূল্যে',
      'Inventory at retail',bs.memo.inventoryAtRetail,'','']);
    rows.push(['Memo (not in totals)','অপেক্ষমাণ চেক (পাওনা)',
      'Pending cheques in',bs.memo.pendingChequesIn,'',
      'baki already counted']);
    rows.push(['Memo (not in totals)','অপেক্ষমাণ চেক (দেয়)',
      'Pending cheques out',bs.memo.pendingChequesOut,'',
      'supplier due already counted']);
    rows.push(['Memo (not in totals)','খোলা PO অঙ্গীকার',
      'Open purchase orders',bs.memo.openPurchaseOrders,'','']);
    rows.push(['Memo (not in totals)','VAT দেয় (আনুমানিক, সর্বমোট)',
      'VAT payable estimate (all-time)',bs.memo.vatPayableEstimate,'',
      'NBR payments not recorded yet']);}
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}

/* ---------- Cash flow statement (read-only, direct method) ----------
   নগদ প্রবাহ: where the money actually moved in the period, from
   the cash legs the shop already records (day-book entries, staff
   advances, account interest/fees). Honesty rules: baki given,
   supplier due added, gift/loyalty redemption, depreciation and
   stock loss are non-cash and stay out; account deposit/withdraw
   principal is an internal drawer<->account move (the matching
   petty movement is removed, only the fee is real money out);
   fixed-asset purchases/disposal proceeds have no payment leg in
   the register, so they are memo only — recording them again in
   petty cash/account is what puts them in the net. */
function buildCashFlow(data,opts){
  data=data||{};opts=opts||{};
  var f=String(opts.from||''),t=String(opts.to||'');
  if(f&&t&&f>t){var tmp=f;f=t;t=tmp;}
  function inRange(d){d=String(d||'').slice(0,10);
    return d&&(!f||d>=f)&&(!t||d<=t);}
  var book=buildDayBook(data,f,t);
  var flows=[]; /* {date,section,key,method,amount signed} */
  function flow(date,section,key,method,amount){
    amount=round2(amount);if(!amount)return;
    flows.push({date:String(date||'').slice(0,10),section:section,
      key:key,method:String(method||'cash').toLowerCase(),amount:amount});}
  var typeMap={sale:['operating','salesReceipts'],
    baki_collected:['operating','bakiCollected'],
    gift_issued:['operating','giftIssued'],
    purchase_return_refund:['operating','purchaseReturnRefund'],
    refund:['operating','refunds'],
    purchase_paid:['operating','purchasePaid'],
    supplier_payment:['operating','supplierPaid'],
    expense:['operating','expenses'],
    petty_in:['other','pettyIn'],petty_out:['other','pettyOut']};
  /* Internal drawer<->account principal: deposit wrote a petty_out,
     withdraw a petty_in of the same amount/date — consume those
     petty legs so gross in/out and net both stay honest. */
  var internalByDate={},internalPrincipal=0;
  (data.accountTxns||[]).forEach(function(x){
    if(!x||x.voided||!inRange(x.date))return;
    if(x.type!=='deposit'&&x.type!=='withdraw')return;
    var d=String(x.date).slice(0,10),amt=round2(x.amount);
    internalPrincipal=round2(internalPrincipal+amt);
    var slot=internalByDate[d]||(internalByDate[d]={in:0,out:0});
    if(x.type==='withdraw')slot.in=round2(slot.in+amt);
    else slot.out=round2(slot.out+amt);});
  book.entries.forEach(function(e){
    if(e.nonCash)return;
    var amt=(e.in||0)-(e.out||0);
    var slot=internalByDate[String(e.date||'').slice(0,10)];
    if(slot&&e.type==='petty_in'&&slot.in>0){
      var takeIn=Math.min(slot.in,amt);slot.in=round2(slot.in-takeIn);
      amt=round2(amt-takeIn);}
    if(slot&&e.type==='petty_out'&&slot.out>0){
      var takeOut=Math.min(slot.out,-amt);slot.out=round2(slot.out-takeOut);
      amt=round2(amt+takeOut);}
    var m=typeMap[e.type]||['other',amt>=0?'otherIn':'otherOut'];
    flow(e.date,m[0],m[1],e.method,amt);});
  var voidedAdvances=0;
  (data.staffAdvances||[]).forEach(function(a){
    if(!a||!inRange(a.date))return;
    if(a.voided){voidedAdvances=round2(voidedAdvances+(Number(a.amount)||0));return;}
    flow(a.date,'operating','staffAdvances',a.method,-(Number(a.amount)||0));});
  var acctType={};(data.moneyAccounts||[]).forEach(function(a){
    if(a&&a.id)acctType[a.id]=a.type;});
  (data.accountTxns||[]).forEach(function(x){
    if(!x||x.voided||!inRange(x.date))return;
    var amt=round2(x.amount),fee=round2(x.fee);
    if(x.type==='interest')
      flow(x.date,'other','interest',acctType[x.toAccountId]||'bank',amt);
    if(fee>0)flow(x.date,'other','accountFees',
      acctType[x.fromAccountId]||acctType[x.toAccountId]||'bank',-fee);});
  var lineDefs=[
    ['operating','salesReceipts','বিক্রির টাকা পেয়েছেন','Sales receipts (cash/digital)'],
    ['operating','bakiCollected','বাকি আদায়','Baki collected'],
    ['operating','giftIssued','গিফট কার্ড বিক্রি (দায়)','Gift cards issued (liability)'],
    ['operating','purchaseReturnRefund','সাপ্লায়ার ফেরতের টাকা','Supplier return refunds'],
    ['operating','refunds','কাস্টমার ফেরত','Customer refunds'],
    ['operating','purchasePaid','ক্রয়ে পরিশোধ','Paid at purchase'],
    ['operating','supplierPaid','সাপ্লায়ার বাকি পরিশোধ','Supplier payments'],
    ['operating','expenses','খরচ (বেতনসহ voucher)','Expenses incl. salary vouchers'],
    ['operating','staffAdvances','কর্মীর অগ্রিম দেওয়া','Staff advances paid'],
    ['other','pettyIn','পেটি ক্যাশ জমা (মালিক/অন্যান্য)','Petty cash in (owner/other)'],
    ['other','pettyOut','পেটি ক্যাশ বের','Petty cash out'],
    ['other','interest','অ্যাকাউন্ট মুনাফা/সুদ','Account interest'],
    ['other','accountFees','অ্যাকাউন্ট ফি','Account fees'],
    ['other','otherIn','অন্যান্য ঢুকেছে','Other money in'],
    ['other','otherOut','অন্যান্য বেরিয়েছে','Other money out']];
  var lines=lineDefs.map(function(d){
    var amt=round2(flows.filter(function(x){
      return x.section===d[0]&&x.key===d[1];})
      .reduce(function(a,x){return a+x.amount;},0));
    return {section:d[0],key:d[1],bn:d[2],en:d[3],amount:amt};});
  function secNet(sec){return round2(lines.filter(function(l){
    return l.section===sec;}).reduce(function(a,l){return a+l.amount;},0));}
  var operatingNet=secNet('operating'),otherNet=secNet('other');
  var totalIn=round2(flows.filter(function(x){return x.amount>0;})
    .reduce(function(a,x){return a+x.amount;},0));
  var totalOut=round2(-flows.filter(function(x){return x.amount<0;})
    .reduce(function(a,x){return a+x.amount;},0));
  var byMethod={};
  flows.forEach(function(x){var r=byMethod[x.method]||
    (byMethod[x.method]={method:x.method,in:0,out:0,net:0});
    if(x.amount>0)r.in=round2(r.in+x.amount);
    else r.out=round2(r.out-x.amount);r.net=round2(r.in-r.out);});
  var methodRows=Object.keys(byMethod).sort().map(function(k){
    return byMethod[k];}).filter(function(r){return r.in||r.out;});
  var dayMap={};
  flows.forEach(function(x){if(!x.date)return;
    var d=dayMap[x.date]||(dayMap[x.date]={date:x.date,in:0,out:0,net:0});
    if(x.amount>0)d.in=round2(d.in+x.amount);
    else d.out=round2(d.out-x.amount);d.net=round2(d.in-d.out);});
  var cum=0;
  var daily=Object.keys(dayMap).sort().map(function(k){
    var d=dayMap[k];cum=round2(cum+d.net);d.cumulative=cum;return d;});
  var spanDays=(f&&t)?Math.round((Date.parse(t+'T00:00:00Z')-
    Date.parse(f+'T00:00:00Z'))/864e5)+1:null;
  var assetPurchases=0,disposalProceeds=0;
  (data.fixedAssets||[]).forEach(function(a){if(!a)return;
    if(inRange(a.purchaseDate))
      assetPurchases=round2(assetPurchases+(Number(a.cost)||0));
    if(a.status==='disposed'&&inRange(a.disposedDate))
      disposalProceeds=round2(disposalProceeds+
        (Number(a.disposalProceeds)||0));});
  var bt=book.totals;
  var warnings=[],warningsEn=[];
  if(operatingNet<0){warnings.push('পরিচালন নগদ প্রবাহ ঋণাত্মক — '+
    'বিক্রি/আদায়ের চেয়ে ক্রয়, সাপ্লায়ার পরিশোধ ও খরচে বেশি টাকা '+
    'বেরিয়েছে। বাকি আদায় ও ক্রয়ের গতি আগে দেখুন।');
    warningsEn.push('Operating cash flow is negative — more money went out '+
    'on purchases, supplier payments and expenses than came in from sales '+
    'and collections. Check baki collection and purchase pace first.');}
  if(voidedAdvances>0){warnings.push('বাতিল অগ্রিম '+voidedAdvances+
    ' টাকা এই সময়ে আছে — ফেরতের টাকা পেটি ক্যাশে লেখা থাকলে '+
    'নিটে সেটা ঢুকেছে, মূল অগ্রিম ধরা হয়নি।');
    warningsEn.push('Voided advances of '+voidedAdvances+' fall in this '+
    'period — if the refund was written in petty cash it is in the net, '+
    'the original advance is not counted.');}
  if(assetPurchases>0||disposalProceeds>0){
    warnings.push('সম্পদ কেনা/বিক্রির টাকা memo লাইনে — register-এ '+
      'payment লেখা থাকে না; পেটি ক্যাশ/অ্যাকাউন্টে লিখলেই নিটে ঢুকবে।');
    warningsEn.push('Asset purchase/sale money is on the memo line — the '+
      'register holds no payment; write it in petty cash or an account '+
      'and it enters the net.');}
  return {from:f,to:t,spanDays:spanDays,lines:lines,
    operatingNet:operatingNet,otherNet:otherNet,
    netChange:round2(operatingNet+otherNet),
    totalIn:totalIn,totalOut:totalOut,
    avgDailyNet:spanDays?round2((operatingNet+otherNet)/spanDays):null,
    methodRows:methodRows,daily:daily,
    positiveDays:daily.filter(function(d){return d.net>0;}).length,
    negativeDays:daily.filter(function(d){return d.net<0;}).length,
    bestDay:daily.slice().sort(function(a,b){return b.net-a.net;})[0]||null,
    worstDay:daily.slice().sort(function(a,b){return a.net-b.net;})[0]||null,
    memo:{bakiGiven:bt.bakiGiven,supplierDueAdded:bt.supplierDueAdded,
      giftRedeemed:bt.giftRedeemed,internalPrincipal:internalPrincipal,
      assetPurchases:assetPurchases,disposalProceeds:disposalProceeds,
      voidedAdvances:voidedAdvances},
    warnings:warnings,warningsEn:warningsEn};}
function cashFlowCsv(cf){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  cf=cf||{};
  var rows=[['Cash Flow / নগদ প্রবাহ','From',cf.from||'','To',cf.to||''],
    ['Section','Item (Bangla)','Item','Amount (BDT)']];
  (cf.lines||[]).forEach(function(l){rows.push([l.section,l.bn,l.en,l.amount]);});
  rows.push(['operating','পরিচালন নিট','Net operating cash flow',cf.operatingNet||0],
    ['other','অন্যান্য নিট','Net other cash flow',cf.otherNet||0],
    ['total','মোট নগদ পরিবর্তন','Net change in recorded money',cf.netChange||0],
    ['total','মোট ঢুকেছে / বেরিয়েছে','Total in / out',
      (cf.totalIn||0)+' / '+(cf.totalOut||0)]);
  (cf.methodRows||[]).forEach(function(m){rows.push(['method',m.method,
    'in '+m.in+' out '+m.out,m.net]);});
  if(cf.memo){rows.push(
    ['Memo (not in net)','বাকি দেওয়া (non-cash)','Baki given',cf.memo.bakiGiven],
    ['Memo (not in net)','সাপ্লায়ার বাকি বেড়েছে','Supplier due added',cf.memo.supplierDueAdded],
    ['Memo (not in net)','ড্রয়ার↔অ্যাকাউন্ট অভ্যন্তরীণ','Internal principal excluded',cf.memo.internalPrincipal],
    ['Memo (not in net)','সম্পদ কেনা (register)','Asset purchases',cf.memo.assetPurchases],
    ['Memo (not in net)','সম্পদ বিক্রির টাকা','Disposal proceeds',cf.memo.disposalProceeds]);}
  (cf.daily||[]).forEach(function(d){rows.push(['daily',d.date,
    'in '+d.in+' out '+d.out+' cumulative '+d.cumulative,d.net]);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}



/* ---------- Financial health ratios (read-only) ----------
   আর্থিক স্বাস্থ্য: the three statements read together — P&L margins
   for the period, balance-sheet liquidity/leverage today, cash-flow
   quality for the period, and the working-capital cycle in days
   (মজুদ দিন + বাকি দিন − সাপ্লায়ার দিন). Every ratio is derived
   from buildProfitLoss / buildBalanceSheet / buildCashFlow so the
   panels can never disagree; no new collection, no sync event.
   Benchmarks are plain super-shop rules of thumb, labelled as
   such — a status is a prompt to look, never a verdict. Days
   ratios need a dated period; without one they stay null (—),
   never guessed. */
function buildFinancialRatios(data,opts){
  data=data||{};opts=opts||{};
  var pl=buildProfitLoss(data,{from:opts.from,to:opts.to});
  var bs=buildBalanceSheet(data,{asOf:opts.asOf,
    drawerCash:opts.drawerCash});
  var cf=buildCashFlow(data,{from:opts.from,to:opts.to});
  var span=pl.spanDays||null;
  function lineAmt(lines,key){var l=(lines||[]).filter(function(x){
    return x.key===key;})[0];return l?l.amount:0;}
  var inventory=lineAmt(bs.assetLines,'inventory');
  var baki=lineAmt(bs.assetLines,'baki');
  var cashLike=round2(lineAmt(bs.assetLines,'bank')+
    lineAmt(bs.assetLines,'drawer'));
  var supplierDue=lineAmt(bs.liabilityLines,'supplierDue');
  var quickAssets=round2(bs.currentAssets-inventory);
  function div(a,b){return b>0?round2(a/b):null;}
  function pctOf(a,b){return b>0?round2(a/b*100):null;}
  function days(balance,flow){return (span&&flow>0)
    ?round2(balance/(flow/span)):null;}
  var invDays=days(inventory,pl.netCogs);
  var recDays=days(baki,pl.netSalesInclVat);
  var payDays=days(supplierDue,pl.purchaseValue);
  var ccc=(invDays!=null&&recDays!=null&&payDays!=null)
    ?round2(invDays+recDays-payDays):null;
  /* status: hi = higher is healthier, lo = lower is healthier */
  function hi(v,good,watch){return v==null?'na'
    :v>=good?'good':v>=watch?'watch':'risk';}
  function lo(v,good,watch){return v==null?'na'
    :v<=good?'good':v<=watch?'watch':'risk';}
  var ratios=[
    {key:'grossMargin',group:'লাভ / Profitability',bn:'মোট লাভের হার',
     en:'Gross margin',value:pl.grossMarginPct,unit:'%',
     status:hi(pl.grossMarginPct,18,10),benchmark:'≥18% সুস্থ',benchmarkEn:'≥18% healthy',
     advice:'কম হলে দাম/cost/ছাড়ের হিসাব দেখুন।',adviceEn:'If low, check price, cost and discount.'},
    {key:'netMargin',group:'লাভ / Profitability',bn:'নিট লাভের হার',
     en:'Net margin',value:pl.netMarginPct,unit:'%',
     status:hi(pl.netMarginPct,5,0),benchmark:'≥5% সুস্থ',benchmarkEn:'≥5% healthy',
     advice:'ঋণাত্মক মানে খরচ লাভ খেয়ে ফেলছে।',adviceEn:'Negative means expenses are eating the profit.'},
    {key:'expenseRatio',group:'লাভ / Profitability',bn:'খরচের হার',
     en:'Expense ratio',value:pl.expenseRatioPct,unit:'%',
     status:lo(pl.expenseRatioPct,10,15),benchmark:'≤10% সুস্থ',benchmarkEn:'≤10% healthy',
     advice:'বেশি হলে বড় খরচের খাত আগে দেখুন।',adviceEn:'If high, look at the biggest expense heads first.'},
    {key:'roa',group:'লাভ / Profitability',bn:'সম্পদে লাভ (এই সময়ে)',
     en:'Return on assets (period)',
     value:pctOf(pl.netProfit,bs.totalAssets),unit:'%',
     status:hi(pctOf(pl.netProfit,bs.totalAssets),3,0),
     benchmark:'≥3% (সময় অনুযায়ী)',benchmarkEn:'≥3% (for the period)',
     advice:'সময় যত লম্বা, অঙ্ক তত বড় — একই মাপের সময় মেলান।',adviceEn:'Longer periods give bigger numbers — compare equal lengths.'},
    {key:'currentRatio',group:'তারল্য / Liquidity',bn:'চলতি অনুপাত',
     en:'Current ratio',value:bs.currentRatio,unit:'x',
     status:hi(bs.currentRatio,1.5,1),benchmark:'≥1.5 : 1 সুস্থ',benchmarkEn:'≥1.5 : 1 healthy',
     advice:'1-এর নিচে চলতি দায় চলতি সম্পদের বেশি।',adviceEn:'Below 1, current liabilities exceed current assets.'},
    {key:'quickRatio',group:'তারল্য / Liquidity',bn:'দ্রুত অনুপাত (মজুদ বাদে)',
     en:'Quick ratio',value:div(quickAssets,bs.totalLiabilities),
     unit:'x',status:hi(div(quickAssets,bs.totalLiabilities),1,0.6),
     benchmark:'≥1 : 1 সুস্থ',benchmarkEn:'≥1 : 1 healthy',
     advice:'মজুদ বিক্রি না করেই দায় মেটানো যায় কিনা।',adviceEn:'Can liabilities be paid without selling inventory?'},
    {key:'cashRatio',group:'তারল্য / Liquidity',bn:'নগদ অনুপাত',
     en:'Cash ratio',value:div(cashLike,bs.totalLiabilities),unit:'x',
     status:hi(div(cashLike,bs.totalLiabilities),0.3,0.1),
     benchmark:'≥0.3 : 1 সুস্থ',benchmarkEn:'≥0.3 : 1 healthy',
     advice:'ব্যাংক+ড্রয়ারের টাকা দায়ের কত অংশ এখনই মেটাতে পারে।',adviceEn:'How much of the liabilities bank + drawer cash can pay right now.'},
    {key:'debtRatio',group:'দায় / Leverage',bn:'দায়ের হার',
     en:'Debt ratio',value:bs.debtRatioPct,unit:'%',
     status:lo(bs.debtRatioPct,50,70),benchmark:'≤50% সুস্থ',benchmarkEn:'≤50% healthy',
     advice:'বেশি মানে দোকান অন্যের টাকায় চলছে।',adviceEn:'High means the shop runs on other people’s money.'},
    {key:'inventoryDays',group:'কার্যকরী মূলধন / Working capital',
     bn:'মজুদ দিন',en:'Inventory days',value:invDays,unit:'দিন',
     status:lo(invDays,45,75),benchmark:'≤45 দিন সুস্থ',benchmarkEn:'≤45 days healthy',
     advice:'বেশি দিন মানে তাকে টাকা আটকে আছে — ABC/dead-stock দেখুন।',adviceEn:'More days means money stuck on shelves — see ABC/dead-stock.'},
    {key:'receivableDays',group:'কার্যকরী মূলধন / Working capital',
     bn:'বাকি আদায়ের দিন',en:'Receivable (baki) days',value:recDays,
     unit:'দিন',status:lo(recDays,15,30),benchmark:'≤15 দিন সুস্থ',benchmarkEn:'≤15 days healthy',
     advice:'বেশি হলে বাকি আদায়ে জোর দিন, নতুন বাকিতে সাবধান।',adviceEn:'If high, push baki collection and be careful with new baki.'},
    {key:'payableDays',group:'কার্যকরী মূলধন / Working capital',
     bn:'সাপ্লায়ার পরিশোধের দিন',en:'Payable days',value:payDays,
     unit:'দিন',status:lo(payDays,60,90),benchmark:'≤60 দিন নিরাপদ',benchmarkEn:'≤60 days safe',
     advice:'খুব বেশি দিন সাপ্লায়ার সম্পর্ক ও সরবরাহে ঝুঁকি।',adviceEn:'Too many days risks the supplier relationship and supply.'},
    {key:'ccc',group:'কার্যকরী মূলধন / Working capital',
     bn:'নগদ চক্র (মজুদ+বাকি−সাপ্লায়ার)',en:'Cash conversion cycle',
     value:ccc,unit:'দিন',status:lo(ccc,30,60),
     benchmark:'≤30 দিন সুস্থ',benchmarkEn:'≤30 days healthy',
     advice:'যত কম, নিজের টাকা তত কম দিন আটকে থাকে।',adviceEn:'The lower, the fewer days your own money stays stuck.'},
    {key:'operatingCashMargin',group:'নগদ মান / Cash quality',
     bn:'পরিচালন নগদ হার',en:'Operating cash margin',
     value:pctOf(cf.operatingNet,pl.netSalesInclVat),unit:'%',
     status:hi(pctOf(cf.operatingNet,pl.netSalesInclVat),5,0),
     benchmark:'≥5% সুস্থ',benchmarkEn:'≥5% healthy',
     advice:'বিক্রির কত অংশ আসলে নগদ হয়ে থাকল।',adviceEn:'How much of sales actually stayed as cash.'},
    {key:'cashConversion',group:'নগদ মান / Cash quality',
     bn:'লাভ থেকে নগদ রূপান্তর',en:'Cash conversion of profit',
     value:pl.netProfit>0?round2(cf.operatingNet/pl.netProfit):null,
     unit:'x',
     status:hi(pl.netProfit>0
       ?round2(cf.operatingNet/pl.netProfit):null,0.8,0),
     benchmark:'≥0.8x সুস্থ',benchmarkEn:'≥0.8x healthy',
     advice:'কম মানে লাভ কাগজে, টাকা বাকি/মজুদে আটকে।',adviceEn:'Low means profit on paper, money stuck in baki/inventory.'}];
  var scored=ratios.filter(function(r){return r.status!=='na';});
  var points=scored.reduce(function(a,r){
    return a+(r.status==='good'?2:r.status==='watch'?1:0);},0);
  var scorePct=scored.length
    ?Math.round(points/(scored.length*2)*100):null;
  var warnings=[],warningsEn=[];
  if(!span){warnings.push('তারিখের সময় বেছে নিলে মজুদ/বাকি/সাপ্লায়ার '+
    'দিন ও নগদ চক্র হিসাব হবে — তারিখ ছাড়া দিনের অনুপাত অনুমান করা হয়নি।');
    warningsEn.push('Choose a date period to calculate inventory/baki/' +
    'supplier days and the cash cycle — day ratios are not guessed without dates.');}
  else if(span<7)warnings.push('সময় মাত্র '+span+' দিন — অনুপাতগুলো '+
    'অস্থির হতে পারে; অন্তত ৩০ দিনের সময়ে বিচার করা ভালো।');
  if(bs.equity<0)warnings.push('মালিকানা ঋণাত্মক — অনুপাতের আগে '+
    'সাপ্লায়ার বাকি ও বাকি আদায় ঠিক করুন।');
  if(pl.netProfit>0&&cf.operatingNet<0){warnings.push(
    'লাভ ধনাত্মক কিন্তু পরিচালন নগদ ঋণাত্মক — টাকা বাকি/মজুদে '+
    'আটকে আছে, আদায় ও ক্রয়ের গতি দেখুন।');
    warningsEn.push('Profit is positive but operating cash is negative — '+
    'money is stuck in baki/inventory; check collections and purchase pace.');}
  return {from:pl.from,to:pl.to,spanDays:span,ratios:ratios,
    scorePct:scorePct,
    grade:scorePct==null?'—':scorePct>=75?'সুস্থ':scorePct>=50
      ?'মোটামুটি':scorePct>=30?'ঝুঁকিতে':'সংকটে',
    gradeEn:scorePct==null?'—':scorePct>=75?'Healthy':scorePct>=50
      ?'Fair':scorePct>=30?'At risk':'Critical',
    counts:{good:ratios.filter(function(r){return r.status==='good';}).length,
      watch:ratios.filter(function(r){return r.status==='watch';}).length,
      risk:ratios.filter(function(r){return r.status==='risk';}).length,
      na:ratios.filter(function(r){return r.status==='na';}).length},
    inputs:{netSalesInclVat:pl.netSalesInclVat,netProfit:pl.netProfit,
      operatingNet:cf.operatingNet,totalAssets:bs.totalAssets,
      totalLiabilities:bs.totalLiabilities,equity:bs.equity,
      inventory:inventory,baki:baki,cashLike:cashLike,
      supplierDue:supplierDue,workingCapital:bs.workingCapital},
    warnings:warnings,warningsEn:warningsEn};}
function financialRatiosCsv(rep){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  rep=rep||{};
  var rows=[['Financial Health Ratios / আর্থিক স্বাস্থ্য','From',
      rep.from||'','To',rep.to||'','Score %',
      rep.scorePct==null?'':rep.scorePct,'Grade',rep.grade||''],
    ['Group','Ratio (Bangla)','Ratio','Value','Unit','Status',
     'Benchmark (rule of thumb)','Advice']];
  (rep.ratios||[]).forEach(function(r){rows.push([r.group,r.bn,r.en,
    r.value==null?'':r.value,r.unit,r.status,r.benchmark,r.advice]);});
  (rep.warnings||[]).forEach(function(w){
    rows.push(['Warning',w,'','','','','','']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}

/* ---------- Product & category profitability (read-only) ----------
   পণ্য/ক্যাটাগরি লাভ: which products and categories actually earn.
   Revenue per line uses the SAME allocation as profitLossCore
   (sale discount % then coupon factor, VAT extracted per line
   rate), returns subtract refund ex-VAT and reverse COGS only
   when restocked (original line cost, else current product
   cost) — so row totals agree with the P&L gross profit for
   the period. Unknown-cost lines are counted and flagged,
   never silently treated as free stock. No new collection,
   no sync event; a server computes the same from order lines. */
function productProfitability(data,opts){
  data=data||{};opts=opts||{};
  var f=String(opts.from||''),t=String(opts.to||'');
  if(f&&t&&f>t){var tmp=f;f=t;t=tmp;}
  function inRange(d){d=String(d||'').slice(0,10);
    return d&&(!f||d>=f)&&(!t||d<=t);}
  var prodById={},saleByInvoice={};
  (data.products||[]).forEach(function(x){if(x&&x.id)prodById[x.id]=x;});
  (data.sales||[]).forEach(function(x){
    if(x&&x.invoice)saleByInvoice[x.invoice]=x;});
  var rows={},order=[];
  function rowFor(id,line){
    var key=String(id||'unknown');
    if(!rows[key]){var pr=prodById[id]||{};
      rows[key]={productId:key,
        nameBn:(line&&line.nameBn)||pr.nameBn||pr.nameEn||key,
        nameEn:(line&&line.nameEn)||pr.nameEn||pr.nameBn||key,
        category:pr.category||'Other',unit:pr.unit||'pcs',
        soldQty:0,returnQty:0,netQty:0,revenueExVat:0,
        refundExVat:0,netRevenueExVat:0,cogs:0,restockCogs:0,
        netCogs:0,grossProfit:0,marginPct:null,
        revenueSharePct:null,profitSharePct:null,
        unknownCostLines:0,status:'na'};
      order.push(key);}
    return rows[key];}
  (data.sales||[]).forEach(function(sale){
    if(!sale||sale.quotation||!inRange(sale.date))return;
    var total=round2(sale.total),disc=round2(sale.discount);
    var discFactor=1-(Number(sale.discountPct)||0)/100;
    var afterDisc=round2((Number(sale.subtotal)||0)-disc);
    var couponFactor=afterDisc>0
      ?Math.max(0,Math.min(1,total/afterDisc)):1;
    (sale.items||[]).forEach(function(l){
      var qty=Number(l.qty)||0;if(qty===0)return;
      var r=rowFor(l.productId,l);
      var lineFinal=round2((Number(l.price)||0)*qty
        *discFactor*couponFactor);
      var rate=Number(l.vatRate)||0;
      var lineVat=rate>0?round2(lineFinal*rate/(100+rate)):0;
      r.soldQty=round2(r.soldQty+qty);
      r.revenueExVat=round2(r.revenueExVat+lineFinal-lineVat);
      if(l.cost==null)r.unknownCostLines++;
      r.cogs=round2(r.cogs+(Number(l.cost)||0)*qty);});});
  (data.returns||[]).forEach(function(ret){
    if(!ret||!inRange(ret.date))return;
    if(round2(ret.refundTotal)<=0)return;
    var orig=saleByInvoice[ret.invoice];
    (ret.items||[]).forEach(function(l){
      var qty=Number(l.qty)||0;if(qty===0)return;
      var r=rowFor(l.productId,l);
      var refund=Number(l.refund)||0;
      var sold=orig?(orig.items||[]).find(function(x){
        return x.productId===l.productId;}):null;
      var rate=sold?Number(sold.vatRate)||0:0;
      var vat=l.vat!=null?Number(l.vat)||0
        :(rate>0?round2(refund*rate/(100+rate)):0);
      r.returnQty=round2(r.returnQty+qty);
      r.refundExVat=round2(r.refundExVat+refund-vat);
      if(l.restock!==false){
        var cost=sold&&sold.cost!=null?Number(sold.cost)||0
          :(prodById[l.productId]
            ?Number(prodById[l.productId].cost)||0:0);
        if(sold&&sold.cost==null&&!prodById[l.productId])
          r.unknownCostLines++;
        r.restockCogs=round2(r.restockCogs+cost*qty);}});});
  var list=order.map(function(k){return rows[k];});
  var totals={netRevenueExVat:0,netCogs:0,grossProfit:0,
    soldQty:0,returnQty:0,unknownCostLines:0};
  list.forEach(function(r){
    r.netQty=round2(r.soldQty-r.returnQty);
    r.netRevenueExVat=round2(r.revenueExVat-r.refundExVat);
    r.netCogs=round2(r.cogs-r.restockCogs);
    r.grossProfit=round2(r.netRevenueExVat-r.netCogs);
    totals.netRevenueExVat=round2(totals.netRevenueExVat+r.netRevenueExVat);
    totals.netCogs=round2(totals.netCogs+r.netCogs);
    totals.grossProfit=round2(totals.grossProfit+r.grossProfit);
    totals.soldQty=round2(totals.soldQty+r.soldQty);
    totals.returnQty=round2(totals.returnQty+r.returnQty);
    totals.unknownCostLines+=r.unknownCostLines;});
  function finish(r){
    r.marginPct=r.netRevenueExVat>0
      ?round2(r.grossProfit/r.netRevenueExVat*100):null;
    r.revenueSharePct=totals.netRevenueExVat>0
      ?round2(r.netRevenueExVat/totals.netRevenueExVat*100):null;
    r.profitSharePct=totals.grossProfit>0
      ?round2(r.grossProfit/totals.grossProfit*100):null;
    r.status=r.netRevenueExVat<=0?'na'
      :r.grossProfit<0?'loss':r.marginPct<10?'thin'
      :r.marginPct<18?'watch':'healthy';
    return r;}
  list.forEach(finish);
  list.sort(function(a,b){return b.grossProfit-a.grossProfit
    ||b.netRevenueExVat-a.netRevenueExVat;});
  var catMap={},cats=[];
  list.forEach(function(r){
    if(!catMap[r.category]){catMap[r.category]={category:r.category,
      products:0,soldQty:0,returnQty:0,netQty:0,netRevenueExVat:0,
      netCogs:0,grossProfit:0,marginPct:null,revenueSharePct:null,
      profitSharePct:null,unknownCostLines:0,status:'na'};
      cats.push(catMap[r.category]);}
    var c=catMap[r.category];c.products++;
    c.soldQty=round2(c.soldQty+r.soldQty);
    c.returnQty=round2(c.returnQty+r.returnQty);
    c.netQty=round2(c.netQty+r.netQty);
    c.netRevenueExVat=round2(c.netRevenueExVat+r.netRevenueExVat);
    c.netCogs=round2(c.netCogs+r.netCogs);
    c.grossProfit=round2(c.grossProfit+r.grossProfit);
    c.unknownCostLines+=r.unknownCostLines;});
  cats.forEach(finish);
  cats.sort(function(a,b){return b.grossProfit-a.grossProfit;});
  var loss=list.filter(function(r){return r.status==='loss';});
  var thin=list.filter(function(r){return r.status==='thin';});
  var warnings=[];
  if(loss.length)warnings.push(loss.length+'টি পণ্যে লোকসান — '+
    'দাম cost-এর নিচে, বেশি ছাড়, বা cost ভুল কিনা দেখুন: '+
    loss.slice(0,3).map(function(r){return r.nameBn;}).join(', '));
  if(thin.length)warnings.push(thin.length+'টি পণ্যের margin '+
    '10%-এর নিচে — ছাড়/কুপনে এগুলো সহজে লোকসানে যাবে।');
  if(totals.unknownCostLines)warnings.push(totals.unknownCostLines+
    'টি বিক্রির লাইনে cost ছিল না — ওই পণ্যের লাভ বেশি দেখাতে '+
    'পারে; পণ্যের cost বসিয়ে নিন।');
  if(!list.length)warnings.push('এই সময়ে বিক্রি নেই — তারিখ '+
    'বদলে দেখুন।');
  return {from:f,to:t,rows:list,categories:cats,totals:totals,
    marginPct:totals.netRevenueExVat>0
      ?round2(totals.grossProfit/totals.netRevenueExVat*100):null,
    counts:{products:list.length,categories:cats.length,
      loss:loss.length,thin:thin.length,
      healthy:list.filter(function(r){
        return r.status==='healthy';}).length},
    topProduct:list.length?list[0]:null,
    bottomProduct:list.length?list[list.length-1]:null,
    topCategory:cats.length?cats[0]:null,warnings:warnings};}
function productProfitabilityCsv(rep){
  function q(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"';}
  rep=rep||{};var tot=rep.totals||{};
  var rows=[['Product & Category Profitability / পণ্য ও ক্যাটাগরি লাভ',
      'From',rep.from||'','To',rep.to||'','Net revenue ex-VAT',
      tot.netRevenueExVat||0,'Net COGS',tot.netCogs||0,
      'Gross profit',tot.grossProfit||0,'Margin %',
      rep.marginPct==null?'':rep.marginPct],
    ['Section','Product/Category','Category','Sold qty','Return qty',
     'Net qty','Net revenue ex-VAT','Net COGS','Gross profit',
     'Margin %','Revenue share %','Profit share %','Status',
     'Unknown-cost lines']];
  (rep.categories||[]).forEach(function(c){rows.push(['Category',
    c.category,c.category,c.soldQty,c.returnQty,c.netQty,
    c.netRevenueExVat,c.netCogs,c.grossProfit,
    c.marginPct==null?'':c.marginPct,
    c.revenueSharePct==null?'':c.revenueSharePct,
    c.profitSharePct==null?'':c.profitSharePct,c.status,
    c.unknownCostLines]);});
  (rep.rows||[]).forEach(function(r){rows.push(['Product',
    (r.nameBn||'')+' / '+(r.nameEn||''),r.category,r.soldQty,
    r.returnQty,r.netQty,r.netRevenueExVat,r.netCogs,r.grossProfit,
    r.marginPct==null?'':r.marginPct,
    r.revenueSharePct==null?'':r.revenueSharePct,
    r.profitSharePct==null?'':r.profitSharePct,r.status,
    r.unknownCostLines]);});
  (rep.warnings||[]).forEach(function(w){
    rows.push(['Warning',w,'','','','','','','','','','','','']);});
  return rows.map(function(r){return r.map(q).join(',');}).join('\n');}


/* ---- Language toggle: full-site Bangla <-> English ----
   TR_PAIRS rows are [originalMixed, pureBangla, pureEnglish]. The DOM
   walker in the UI section translates every rendered text node and
   placeholder/title/aria-label by exact match, so static HTML and
   dynamically rendered panels both switch. New UI text should either
   use data-bn/data-en attributes or LB(bn,en) in render code, or add a
   TR_PAIRS row. Proper nouns, product names, ৳ and IDs are exempt. */
var TR_PAIRS=[
["সাহায্য","সাহায্য","Help"],
["🔎 কী জানতে চান লিখুন… (যেমন: বাকি, বারকোড, রিপোর্ট)","🔎 কী জানতে চান লিখুন… (যেমন: বাকি, বারকোড, রিপোর্ট)","🔎 Type what you want to know… (e.g. baki, barcode, reports)"],
['📅 দৈনিক রিপোর্ট / Daily Report','📅 দৈনিক রিপোর্ট','📅 Daily Report'],
['🗓️ মাসিক রিপোর্ট / Monthly Report','🗓️ মাসিক রিপোর্ট','🗓️ Monthly Report'],
['⬇ CSV','⬇ CSV','⬇ CSV'],
["50 × 25 mm","50 × 25 mm","50 × 25 mm"],
["38 × 25 mm","38 × 25 mm","38 × 25 mm"],
["60 × 40 mm","60 × 40 mm","60 × 40 mm"],
["A4","A4","A4"],
["58mm","58mm","58mm"],["80mm","80mm","80mm"],
["Inventory tasks","ইনভেন্টরির কাজ","Inventory tasks"],
["পণ্যের নাম বা বারকোড লিখুন…","পণ্যের নাম বা বারকোড লিখুন…","Type a product name or barcode…"],
['Collapse or expand sidebar','সাইডবার ছোট বা বড় করুন','Collapse or expand sidebar'],
["বিক্রি মোড","বিক্রি মোড","Sale mode"],
["কোটেশন মোড — স্টক কমবে না, পেমেন্ট নেওয়া হবে না","কোটেশন মোড — স্টক কমবে না, পেমেন্ট নেওয়া হবে না","Quotation mode — stock will NOT change, no payment taken"],
["💵 Cash ৳","💵 নগদ ৳","💵 Cash ৳"],
["🤲 কাস্টমার দিলেন ৳ (tendered)","🤲 কাস্টমার দিলেন ৳","🤲 Customer gave ৳ (tendered)"],
["📱 bKash ৳","📱 বিকাশ ৳","📱 bKash ৳"],
["📱 Nagad ৳","📱 নগদ (Nagad) ৳","📱 Nagad ৳"],
["💳 Card ৳","💳 কার্ড ৳","💳 Card ৳"],
["📒 Baki (credit) ৳","📒 বাকি (খাতায়) ৳","📒 Baki (credit) ৳"],
["Sale or quotation mode","বিক্রি বা কোটেশন মোড","Sale or quotation mode"],
["(10%, min ৳500, max ৳200),","(10%, সর্বনিম্ন ৳500, সর্বোচ্চ ৳200),","(10%, min ৳500, max ৳200),"],
["(ঐচ্ছিক — মোট নিজে গোনা নগদে বসবে, record-এ থেকে যাবে)","(ঐচ্ছিক — মোট নিজে গোনা নগদে বসবে, রেকর্ডে থেকে যাবে)","(Optional — the total will be entered as the cash you counted yourself, and will stay in the record)"],
["(৳50, min ৳1,000, প্রতি কাস্টমার ১ বার)।","(৳50, সর্বনিম্ন ৳1,000, প্রতি কাস্টমার ১ বার)।","(৳50, min ৳1,000, once per customer)."],
["); an event clears only when the Sheet acks it, duplicates are ignored by UUID, and conflicts land in the dead-letter below for HQ review — billing never blocks. Architecture:","); কোনো ইভেন্ট তখনই শেষ হবে যখন Sheet সেটি গ্রহণ নিশ্চিত করবে, UUID দিয়ে ডুপ্লিকেট উপেক্ষা করা হয়, এবং দ্বন্দ্বগুলো HQ পর্যালোচনার জন্য নিচের ডেড-লেটারে যাবে — বিলিং কখনো আটকায় না। কাঠামো:","); an event clears only when the Sheet acks it, duplicates are ignored by UUID, and conflicts land in the dead-letter below for HQ review — billing never blocks. Architecture:"],
["+ Staff যোগ করুন","+ স্টাফ যোগ করুন","+ Add staff"],
["+ কুপন তৈরি করুন","+ কুপন তৈরি করুন","+ Create coupon"],
["+ নতুন কাস্টমার","+ নতুন কাস্টমার","+ New customer"],
["+ নতুন কাস্টমার যোগ করুন","+ নতুন কাস্টমার যোগ করুন","+ Add new customer"],
["+ লাইন যোগ করুন","+ লাইন যোগ করুন","+ Add line"],
[", আর stock/supplier due কখনোই বদলাবে না। মেলা পণ্যের preferred supplier হিসেবে বেছে নেওয়া supplier বসবে এবং প্রতিটি বদল price history-তে (PRC) record হবে।",", আর স্টক/সাপ্লায়ারের বাকি কখনোই বদলাবে না। মেলা পণ্যের পছন্দের সাপ্লায়ার হিসেবে বেছে নেওয়া সাপ্লায়ার বসবে এবং প্রতিটি বদল দামের ইতিহাসে (PRC) রেকর্ড হবে।",", and stock/supplier due will never change. The supplier chosen as the preferred supplier for matched products will be set, and every change will be recorded in the price history (PRC)."],
[", ড্রয়ার/ব্যাংক ব্যালান্সে প্রভাব পড়বে না, একই মাস দুইবার বসবে না। সম্পদ বিক্রি/বাদ দিলে লাভ-ক্ষতি register-এ থাকবে; বিক্রির নগদ পেলে পেটি ক্যাশ/অ্যাকাউন্টে আলাদা লিখুন।",", ড্রয়ার/ব্যাংক ব্যালান্সে প্রভাব পড়বে না, একই মাস দুইবার বসবে না। সম্পদ বিক্রি/বাদ দিলে লাভ-ক্ষতি রেজিস্টারে থাকবে; বিক্রির নগদ পেলে পেটি ক্যাশ/অ্যাকাউন্টে আলাদা লিখুন।",", it will not affect the drawer/bank balance, and the same month will not be entered twice. If an asset is sold/removed, the profit/loss will stay in the register; if you receive cash from the sale, record it separately in petty cash/account."],
[", নাহলে দুইবার হবে। বাতিলে manager PIN + কারণ লাগবে, অগ্রিম ফেরত যাবে।",", নাহলে দুইবার হবে। বাতিলে ম্যানেজার PIN + কারণ লাগবে, অগ্রিম ফেরত যাবে।",", otherwise it will happen twice. Cancellation will need a manager PIN + reason, and the advance will be returned."],
["-কে ফোন/WhatsApp-এ ডাকুন। নাম ছাড়া (walk-in) বিক্রি আলাদা লাইনে থাকে, কারো নামে যোগ হয় না।","-কে ফোন/WhatsApp-এ ডাকুন। নাম ছাড়া (ওয়াক-ইন) বিক্রি আলাদা লাইনে থাকে, কারো নামে যোগ হয় না।","- call them by phone/WhatsApp. Sales without a name (walk-in) stay on a separate line and are not added to anyone's name."],
["-কে যত্নে রাখুন,","-কে যত্নে রাখুন,","- keep it safe,"],
["0 = no cap","0 = কোনো সীমা নেই","0 = no cap"],
["0 = unlimited","0 = সীমাহীন","0 = unlimited"],
["01XXXXXXXXX","01XXXXXXXXX","01XXXXXXXXX"],
["38 × 25 mm roll","38 × 25 mm রোল","38 × 25 mm roll"],
["50 × 25 mm roll","50 × 25 mm রোল","50 × 25 mm roll"],
["60 × 40 mm roll","60 × 40 mm রোল","60 × 40 mm roll"],
["; কাস্টমার কেনাকাটায় code বললে বাকি থেকে কাটবে, আংশিক ব্যবহারেও বাকি থাকবে। নগদ ফেরত দেওয়া হয় না। ফেরতের সময় POS return-এ “স্টোর ক্রেডিট” বেছে নিলেও কার্ড তৈরি হয়।","; কাস্টমার কেনাকাটায় কোড বললে বাকি থেকে কাটবে, আংশিক ব্যবহারেও বাকি থাকবে। নগদ ফেরত দেওয়া হয় না। ফেরতের সময় POS রিটার্নে “স্টোর ক্রেডিট” বেছে নিলেও কার্ড তৈরি হয়।","; if the customer gives the code while shopping, it will be deducted from the balance, and the remainder will stay even after partial use. No cash refund is given. A card is also created if you choose “Store credit” in POS return at the time of a return."],
["A4 sheet 3 × 7 (63.5 × 38.1 mm)","A4 শিট 3 × 7 (63.5 × 38.1 mm)","A4 sheet 3 × 7 (63.5 × 38.1 mm)"],
["ABC filter","এবিসি ফিল্টার","ABC filter"],
["ARCHITECTURE.md","ARCHITECTURE.md","ARCHITECTURE.md"],
["Active","সক্রিয়","Active"],
["Add movement","মুভমেন্ট যোগ করুন","Add movement"],
["Address","ঠিকানা","Address"],
["Adjust","সমন্বয় করুন","Adjust"],
["All","সব","All"],
["Amount ৳","পরিমাণ ৳","Amount ৳"],
["Amount ৳ *","পরিমাণ ৳ *","Amount ৳ *"],
["Any method","যেকোনো পদ্ধতি","Any method"],
["Apply","প্রয়োগ করুন","Apply"],
["Apply না করা পর্যন্ত কোনো দাম বদলাবে না","প্রয়োগ না করা পর্যন্ত কোনো দাম বদলাবে না","No price will change until you apply it"],
["BIN","BIN","BIN"],
["Backup & Restore / ব্যাকআপ","ব্যাকআপ ও রিস্টোর","Backup & Restore"],
["Baki","বাকি","Due"],
["Baki (credit) ৳","বাকি (ক্রেডিট) ৳","Due (credit) ৳"],
["Baki balance","বাকির ব্যালান্স","Due balance"],
["Bank","ব্যাংক","Bank"],
["Bank refund","ব্যাংকে ফেরত","Bank refund"],
["Barcode","বারকোড","Barcode"],
["Barcode তৈরি করুন","বারকোড তৈরি করুন","Create barcode"],
["Batch","ব্যাচ","Batch"],
["Batch expiry","ব্যাচের মেয়াদ শেষ","Batch expiry"],
["Branch ID (শাখা)","শাখা ID","Branch ID"],
["Branch Transfer — শাখায় পাঠানো / শাখা থেকে গ্রহণ","শাখা স্থানান্তর — শাখায় পাঠানো / শাখা থেকে গ্রহণ","Branch Transfer — send to branch / receive from branch"],
["Branch name","শাখার নাম","Branch name"],
["Branch sync token","শাখা সিঙ্ক টোকেন","Branch sync token"],
["Bulk apply করুন (PIN লাগবে)","একসঙ্গে প্রয়োগ করুন (PIN লাগবে)","Bulk apply (PIN required)"],
["Bulk category","একসঙ্গে ক্যাটাগরি","Bulk category"],
["Bulk বদল % (+ বাড়বে / − কমবে)","একসঙ্গে বদল % (+ বাড়বে / − কমবে)","Bulk change % (+ increase / − decrease)"],
["CSV download","CSV ডাউনলোড","CSV download"],
["CSV এক্সপোর্ট","CSV এক্সপোর্ট","CSV export"],
["CSV ফাইল / File","CSV ফাইল","CSV file"],
["Cancel","বাতিল","Cancel"],
["Cancelled","বাতিল হয়েছে","Cancelled"],
["Card","কার্ড","Card"],
["Card Txn / Approval *","কার্ড লেনদেন / অনুমোদন *","Card Txn / Approval *"],
["Card ৳","কার্ড ৳","Card ৳"],
["Cash","নগদ","Cash"],
["Cash refund","নগদ ফেরত","Cash refund"],
["Cash ৳","নগদ ৳","Cash ৳"],
["Cash-out over ৳1,000 needs manager PIN. Movements are audit-logged and counted in the expected drawer cash.","৳1,000-এর বেশি নগদ তোলায় ম্যানেজার PIN লাগবে। মুভমেন্টগুলো অডিট লগে থাকে এবং প্রত্যাশিত ড্রয়ার নগদে গোনা হয়।","Cash-out over ৳1,000 needs manager PIN. Movements are audit-logged and counted in the expected drawer cash."],
["Cashier","ক্যাশিয়ার","Cashier"],
["Cashier শুধু POS, বিক্রি/কোটেশন ও কাস্টমার/বাকি দেখবে; Manager সব screen (staff বাদে); Owner সবকিছু, staff PIN reset/deactivate সহ। PIN hashed হয়ে save হয়, ৫ বার ভুল PIN-এ ৫ মিনিট lock; ক্যাশিয়ার একবার লগইনে ১২ ঘণ্টা সেশন (idle auto-lock নেই, হাতে লক করা যাবে), ম্যানেজার/মালিক প্রতিবার লগইন ও ১৫ মিনিট idle হলে auto-lock। Demo PIN — Owner 1234 · Manager 2222 · Cashier 1111 (আসল দোকানে বদলে নিন)।","ক্যাশিয়ার শুধু POS, বিক্রি/কোটেশন ও কাস্টমার/বাকি দেখবে; ম্যানেজার সব স্ক্রিন (স্টাফ বাদে); মালিক সবকিছু, স্টাফ PIN রিসেট/নিষ্ক্রিয় করাসহ। PIN হ্যাশ হয়ে সেভ হয়, ৫ বার ভুল PIN-এ ৫ মিনিট লক; ক্যাশিয়ার একবার লগইনে ১২ ঘণ্টার সেশন (নিষ্ক্রিয় অটো-লক নেই, হাতে লক করা যাবে), ম্যানেজার/মালিক প্রতিবার লগইন ও ১৫ মিনিট নিষ্ক্রিয় থাকলে অটো-লক। ডেমো PIN — মালিক 1234 · ম্যানেজার 2222 · ক্যাশিয়ার 1111 (আসল দোকানে বদলে নিন)।","Cashier will only see POS, sales/quotations and customers/due; Manager all screens (except staff); Owner everything, including staff PIN reset/deactivate. PIN is saved hashed, 5 wrong PINs lock for 5 minutes; a cashier signs in once for a 12-hour session (no idle auto-lock, manual lock still works), while manager/owner sign in every time and auto-lock after 15 minutes idle. Demo PIN — Owner 1234 · Manager 2222 · Cashier 1111 (change it in a real shop)."],
["Category","ক্যাটাগরি","Category"],
["Clear filters","ফিল্টার মুছুন","Clear filters"],
["Close shift (variance)","শিফট বন্ধ করুন (পার্থক্য)","Close shift (variance)"],
["Code *","কোড *","Code *"],
["Code বসালে balance দেখাবে","কোড বসালে ব্যালান্স দেখাবে","Entering the code will show the balance"],
["Confirm sale","বিক্রি নিশ্চিত করুন","Confirm sale"],
["Cost","ক্রয়মূল্য","Cost"],
["Cost / Wholesale","ক্রয়মূল্য / পাইকারি","Cost / Wholesale"],
["Cost ৳","ক্রয়মূল্য ৳","Cost ৳"],
["Counted cash at close ৳","বন্ধের সময় গোনা নগদ ৳","Counted cash at close ৳"],
["Critical (৬০+ দিন / সীমা ছাড়ানো)","গুরুতর (৬০+ দিন / সীমা ছাড়ানো)","Critical (60+ days / over the limit)"],
["Customer","কাস্টমার","Customer"],
["Damaged — নষ্ট/ভাঙা","ক্ষতিগ্রস্ত — নষ্ট/ভাঙা","Damaged — spoiled/broken"],
["Date","তারিখ","Date"],
["Default VAT %","ডিফল্ট VAT %","Default VAT %"],
["Demo PIN — Owner 1234 · Manager 2222 · Cashier 1111। ক্যাশিয়ার একবার লগইনে ১২ ঘণ্টা; ম্যানেজার/মালিক প্রতিবার লগইন, ১৫ মিনিট idle হলে auto-lock।","ডেমো PIN — মালিক 1234 · ম্যানেজার 2222 · ক্যাশিয়ার 1111। ক্যাশিয়ার একবার লগইনে ১২ ঘণ্টা; ম্যানেজার/মালিক প্রতিবার লগইন, ১৫ মিনিট নিষ্ক্রিয় থাকলে অটো-লক।","Demo PIN — Owner 1234 · Manager 2222 · Cashier 1111. Cashier signs in once for 12 hours; manager/owner sign in every time, 15 minutes idle auto-locks."],
["Device","ডিভাইস","Device"],
["Due (৮–৩০ দিন)","বাকি (৮–৩০ দিন)","Due (8–30 days)"],
["Due / Credit","বাকি / ক্রেডিট","Due / Credit"],
["Due থেকে কাটুন","বাকি থেকে কাটুন","Deduct from due"],
["Due থেকে কাটুন / Debit note (credit জমতে পারে)","বাকি থেকে কাটুন / ডেবিট নোট (ক্রেডিট জমতে পারে)","Deduct from due / Debit note (credit may accumulate)"],
["EN","EN","EN"],
["End date","শেষের তারিখ","End date"],
["Enforcement preview চালু (server এলে আসল gating; এখন শুধু সতর্কতা)","এনফোর্সমেন্ট প্রিভিউ চালু (সার্ভার এলে আসল গেটিং; এখন শুধু সতর্কতা)","Enforcement preview on (real gating when the server arrives; for now only a warning)"],
["English","ইংরেজি","English"],
["Events_<BRANCH>","Events_<BRANCH>","Events_<BRANCH>"],
["Every sale, return, purchase and cash movement becomes an append-only event in this branch's outbox (online or offline). Sync sends events to this branch's own Sheet partition (","প্রতিটি বিক্রি, ফেরত, কেনাকাটা ও নগদ মুভমেন্ট এই শাখার আউটবক্সে শুধু-যোগ-হওয়া ইভেন্ট হয় (অনলাইন বা অফলাইন)। সিঙ্ক ইভেন্টগুলো এই শাখার নিজের Sheet পার্টিশনে পাঠায় (","Every sale, return, purchase and cash movement becomes an append-only event in this branch's outbox (online or offline). Sync sends events to this branch's own Sheet partition ("],
["Expected date","প্রত্যাশিত তারিখ","Expected date"],
["Expired — মেয়াদ শেষ","মেয়াদোত্তীর্ণ — মেয়াদ শেষ","Expired — expiry over"],
["Expiry","মেয়াদ শেষ","Expiry"],
["Expiry ≤30d","মেয়াদ শেষ ≤30 দিন","Expiry ≤30d"],
["Export = পুরো দোকানের data (পণ্য, কাস্টমার/বাকি, বিক্রি, কোটেশন, staff) একটা JSON file-এ, checksum সহ — file নষ্ট/বদল হলে restore আটকে যাবে। Branch sync token ও plain PIN file-এ যায় না। Restore করলে current data বদলে backup-এর data বসবে, তাই আগে export করে নিন। দুটোতেই manager/owner PIN লাগবে। সপ্তাহে অন্তত একবার backup নিয়ে Google Drive/pen-drive-এ রাখুন।","এক্সপোর্ট = পুরো দোকানের ডেটা (পণ্য, কাস্টমার/বাকি, বিক্রি, কোটেশন, স্টাফ) একটা JSON ফাইলে, চেকসামসহ — ফাইল নষ্ট/বদল হলে রিস্টোর আটকে যাবে। শাখা সিঙ্ক টোকেন ও খোলা PIN ফাইলে যায় না। রিস্টোর করলে বর্তমান ডেটা বদলে ব্যাকআপের ডেটা বসবে, তাই আগে এক্সপোর্ট করে নিন। দুটোতেই ম্যানেজার/মালিক PIN লাগবে। সপ্তাহে অন্তত একবার ব্যাকআপ নিয়ে Google ড্রাইভ/পেন-ড্রাইভে রাখুন।","Export = all the shop's data (products, customers/due, sales, quotations, staff) in one JSON file, with a checksum — if the file is corrupted/changed, restore will be blocked. The branch sync token and plain PIN do not go into the file. Restoring will replace the current data with the backup data, so export first. Both need a manager/owner PIN. Take a backup at least once a week and keep it in Google Drive/a pen drive."],
["FLAT50","FLAT50","FLAT50"],
["Filter","ফিল্টার","Filter"],
["Flat ৳","নির্দিষ্ট ৳","Flat ৳"],
["From","থেকে","From"],
["GC-MAIN-000001-XXXX","GC-MAIN-000001-XXXX","GC-MAIN-000001-XXXX"],
["Google Sheet = optional sync/mirror.","Google Sheet = ঐচ্ছিক সিঙ্ক/মিরর।","Google Sheet = optional sync/mirror."],
["Google Sheet sync URL (Apps Script Web App — multi-branch event log, see SETUP-SHEET.md)","Google Sheet সিঙ্কের ঠিকানা (অ্যাপস স্ক্রিপ্ট ওয়েব অ্যাপ — বহু শাখার ইভেন্ট লগ, SETUP-SHEET.md দেখুন)","Google Sheet sync URL (Apps Script Web App — multi-branch event log, see SETUP-SHEET.md)"],
["HQ থেকে Catalog Pull করুন","হেড অফিস থেকে ক্যাটালগ টেনে আনুন","Pull Catalog from HQ"],
["ID","ID","ID"],
["ID / তারিখ","ID / তারিখ","ID / Date"],
["In — change top-up / owner cash","জমা — ভাংতি পূরণ / মালিকের নগদ","In — change top-up / owner cash"],
["Input VAT","ইনপুট VAT","Input VAT"],
["Invoice খুঁজুন","ইনভয়েস খুঁজুন","Search invoice"],
["Label qty","লেবেলের পরিমাণ","Label qty"],
["Label size","লেবেলের আকার","Label size"],
["Last 7 days sales (৳)","গত ৭ দিনের বিক্রি (৳)","Last 7 days sales (৳)"],
["Lead days","আসতে লাগা দিন","Lead days"],
["Lead days (supplier আসতে দিন)","আসতে লাগা দিন (সাপ্লায়ার আসতে কত দিন)","Lead days (days for supplier to arrive)"],
["Ledger (recent)","খতিয়ান (সাম্প্রতিক)","Ledger (recent)"],
["Limit","সীমা","Limit"],
["Local demo system of record.","স্থানীয় ডেমো রেকর্ড ব্যবস্থা।","Local demo system of record."],
["Login / ঢুকুন","ঢুকুন","Login"],
["Lost/stolen — হারানো/চুরি","হারানো/চুরি","Lost/stolen"],
["Low at","কমের সীমা","Low at"],
["Low at / Reorder point ভিত্তি","কমের সীমা / আবার অর্ডারের পয়েন্টের ভিত্তি","Low at / Reorder point basis"],
["Low stock","কম স্টক","Low stock"],
["Loyalty max redeem % of bill","বিলের সর্বোচ্চ লয়্যালটি ভাঙানোর %","Loyalty max redeem % of bill"],
["Loyalty min redeem pts","সর্বনিম্ন লয়্যালটি ভাঙানোর পয়েন্ট","Loyalty min redeem pts"],
["Loyalty point value ৳","লয়্যালটি পয়েন্টের মূল্য ৳","Loyalty point value ৳"],
["Manager","ম্যানেজার","Manager"],
["Max discount cap ৳","সর্বোচ্চ ডিসকাউন্টের সীমা ৳","Max discount cap ৳"],
["Method","পদ্ধতি","Method"],
["Minimum bill ৳","সর্বনিম্ন বিল ৳","Minimum bill ৳"],
["Multi-branch sync outbox","বহু শাখার সিঙ্ক আউটবক্স","Multi-branch sync outbox"],
["Nagad","Nagad","Nagad"],
["Nagad Txn ID *","Nagad লেনদেন ID *","Nagad Txn ID *"],
["Nagad refund","Nagad ফেরত","Nagad refund"],
["Nagad ৳","Nagad ৳","Nagad ৳"],
["Name (English)","নাম (ইংরেজি)","Name (English)"],
["Named customer only","শুধু নামসহ কাস্টমার","Named customer only"],
["Nearest batch (FEFO)","সবচেয়ে কাছের ব্যাচ (FEFO)","Nearest batch (FEFO)"],
["New purchase — updates stock + batch, supplier due","নতুন কেনাকাটা — স্টক + ব্যাচ হালনাগাদ হয়, সাপ্লায়ারের বাকি","New purchase — updates stock + batch, supplier due"],
["No lines yet — product বেছে + লাইন যোগ করুন চাপুন।","এখনো কোনো লাইন নেই — পণ্য বেছে + লাইন যোগ করুন চাপুন।","No lines yet — choose a product and press + Add line."],
["No purchase","কেনাকাটা নেই","No purchase"],
["Note","নোট","Note"],
["Note (optional)","নোট (ঐচ্ছিক)","Note (optional)"],
["Note (গরমিল/override/re-close-এ বাধ্যতামূলক)","নোট (গরমিল/ওভাররাইড/আবার বন্ধ করায় বাধ্যতামূলক)","Note (required for mismatch/override/re-close)"],
["Note / কে করেছেন","নোট / কে করেছেন","Note / Who did it"],
["OFF","OFF","OFF"],
["Online mode","অনলাইন মোড","Online mode"],
["Open shift","শিফট খুলুন","Open shift"],
["Opening float ৳","শুরুর ভাংতি ৳","Opening float ৳"],
["Original invoice নম্বর","আসল ইনভয়েস নম্বর","Original invoice number"],
["Out — খরচ / bank deposit","বাইরে — খরচ / ব্যাংকে জমা","Out — expense / bank deposit"],
["Overdue (৩১–৬০ দিন)","মেয়াদ পেরিয়েছে (৩১–৬০ দিন)","Overdue (31–60 days)"],
["Owner","মালিক","Owner"],
["PIN","PIN","PIN"],
["PIN (4–6 digits)","PIN (4–6 সংখ্যা)","PIN (4–6 digits)"],
["PNG / JPG / WebP / GIF — ছবি নিজে ছোট (সর্বোচ্চ 512px) হয়ে save হবে। Save settings চাপলেই logo header, mobile header ও 80mm/A4 memo-receipt-এ বসবে; Remove করে Save করলে সব জায়গা থেকে উঠে যাবে, শুধু দোকানের নাম থাকবে।","PNG / JPG / WebP / GIF — ছবি নিজে ছোট (সর্বোচ্চ 512px) হয়ে সেভ হবে। সেটিংস সেভ চাপলেই লোগো হেডার, মোবাইল হেডার ও 80mm/A4 মেমো-রসিদে বসবে; সরিয়ে সেভ করলে সব জায়গা থেকে উঠে যাবে, শুধু দোকানের নাম থাকবে।","PNG / JPG / WebP / GIF — the image will automatically be shrunk (maximum 512px) and saved. As soon as you press Save settings, the logo will appear in the header, mobile header and 80mm/A4 memo-receipt; if you remove it and Save, it will be removed from everywhere and only the shop name will remain."],
["PO তৈরি করুন","পিও তৈরি করুন","Create PO"],
["POS","POS","POS"],
["POS / বিক্রি","POS / বিক্রি","POS / Sales"],
["POS/কম্পিউটার","POS/কম্পিউটার","POS/Computer"],
["Pack size","প্যাকের আকার","Pack size"],
["Pack size (একবারে কত করে)","প্যাকের আকার (একবারে কত করে)","Pack size (how many at a time)"],
["Paid now ৳","এখন পরিশোধ ৳","Paid now ৳"],
["Paid via","পরিশোধের মাধ্যম","Paid via"],
["Past due","মেয়াদ পেরিয়েছে","Past due"],
["Payment","পেমেন্ট","Payment"],
["Per-customer limit","প্রতি-কাস্টমারের সীমা","Per-customer limit"],
["Percent %","শতকরা %","Percent %"],
["Percent বা flat টাকার কুপন — minimum bill, সর্বোচ্চ ছাড়ের cap, মেয়াদ, মোট ও প্রতি-কাস্টমার ব্যবহারের limit সহ। POS-এ কোড বসালেই ছাড় cart total-এ দেখাবে; ব্যবহার শুধু সম্পূর্ণ sale-এ গুনবে, quotation-এ নয়। Demo:","শতকরা বা নির্দিষ্ট টাকার কুপন — সর্বনিম্ন বিল, সর্বোচ্চ ছাড়ের সীমা, মেয়াদ, মোট ও প্রতি-কাস্টমার ব্যবহারের সীমাসহ। POS-এ কোড বসালেই ছাড় কার্টের মোটে দেখাবে; ব্যবহার শুধু সম্পূর্ণ বিক্রিতে গুনবে, কোটেশনে নয়। ডেমো:","A percent or flat-amount coupon — with a minimum bill, maximum discount cap, expiry, and total and per-customer usage limits. As soon as you enter the code in POS, the discount will show in the cart total; usage will count only on a completed sale, not on a quotation. Demo:"],
["Petty cash / খুচরা খরচ (drawer in–out)","খুচরা খরচ (ড্রয়ারে জমা–খরচ)","Petty cash (drawer in–out)"],
["Phone","ফোন","Phone"],
["Preview","আগাম দেখুন","Preview"],
["Price","দাম","Price"],
["Price ৳ *","দাম ৳ *","Price ৳ *"],
["Product","পণ্য","Product"],
["Purchases","কেনাকাটা","Purchases"],
["Qty","পরিমাণ","Qty"],
["Qty *","পরিমাণ *","Qty *"],
["Qty * (কেজি হলে ২.৫)","পরিমাণ * (কেজি হলে ২.৫)","Qty * (2.5 if in kg)"],
["Queue খালি করুন","কিউ খালি করুন","Clear queue"],
["Queue-তে যোগ করুন","কিউতে যোগ করুন","Add to queue"],
["Quotation List","কোটেশনের তালিকা","Quotation List"],
["Reason *","কারণ *","Reason *"],
["Regular","নিয়মিত","Regular"],
["Remove logo / লোগো সরান","লোগো সরান","Remove logo"],
["Renew তারিখ","নবায়নের তারিখ","Renew date"],
["Reorder point","আবার অর্ডারের পয়েন্ট","Reorder point"],
["Reset demo data","ডেমো তথ্য রিসেট করুন","Reset demo data"],
["Role","ভূমিকা","Role"],
["Round করুন","রাউন্ড করুন","Round"],
["Round নয় (পয়সা পর্যন্ত)","রাউন্ড নয় (পয়সা পর্যন্ত)","No rounding (to the paisa)"],
["Sales List","বিক্রির তালিকা","Sales List"],
["Save customer","কাস্টমার সেভ করুন","Save customer"],
["Save purchase","কেনাকাটা সেভ করুন","Save purchase"],
["Save settings","সেটিংস সেভ করুন","Save settings"],
["Search invoice / customer / phone / item / txn","ইনভয়েস / কাস্টমার / ফোন / পণ্য / লেনদেন খুঁজুন","Search invoice / customer / phone / item / txn"],
["Segment","সেগমেন্ট","Segment"],
["Serial নম্বর","সিরিয়াল নম্বর","Serial number"],
["Settlement","নিষ্পত্তি","Settlement"],
["Shop name (EN)","দোকানের নাম (ইংরেজি)","Shop name (EN)"],
["Shop name (বাংলা)","দোকানের নাম (বাংলা)","Shop name (Bangla)"],
["Slip / Txn ref","স্লিপ / লেনদেনের রেফারেন্স","Slip / Txn ref"],
["Split payment —","ভাগ করে পেমেন্ট —","Split payment —"],
["Staff","কর্মী","Staff"],
["Staff / কর্মী — login & roles (RBAC)","কর্মী — লগইন ও ভূমিকা (RBAC)","Staff — login & roles (RBAC)"],
["Staff name","কর্মীর নাম","Staff name"],
["Start date","শুরুর তারিখ","Start date"],
["Statement","স্টেটমেন্ট","Statement"],
["Statement / Receive payment","স্টেটমেন্ট / পেমেন্ট গ্রহণ","Statement / Receive payment"],
["Statement তারিখ","স্টেটমেন্টের তারিখ","Statement date"],
["Statement ব্যালান্স ৳","স্টেটমেন্ট ব্যালান্স ৳","Statement balance ৳"],
["Statement মেলান — অ্যাকাউন্ট","স্টেটমেন্ট মেলান — অ্যাকাউন্ট","Reconcile statement — account"],
["Status","অবস্থা","Status"],
["Stock","স্টক","Stock"],
["Stock count — গুনে মেলান","স্টক গণনা — গুনে মেলান","Stock count — count and reconcile"],
["Stock qty (একক অনুযায়ী)","স্টকের পরিমাণ (একক অনুযায়ী)","Stock qty (by unit)"],
["Super Shop POS","সুপার শপ POS","Super Shop POS"],
["Super Shop POS ·","সুপার শপ POS ·","Super Shop POS ·"],
["Super Shop POS — আল-মদিনা সুপার শপ","সুপার শপ POS — আল-মদিনা সুপার শপ","Super Shop POS — Al-Madina Super Shop"],
["Supplier","সাপ্লায়ার","Supplier"],
["Supplier (reorder)","সাপ্লায়ার (আবার অর্ডার)","Supplier (reorder)"],
["Supplier due","সাপ্লায়ারের বাকি","Supplier due"],
["Supplier due ৳ (auto)","সাপ্লায়ারের বাকি ৳ (স্বয়ংক্রিয়)","Supplier due ৳ (auto)"],
["Supplier invoice / challan নম্বর (ঐচ্ছিক)","সাপ্লায়ারের ইনভয়েস / চালান নম্বর (ঐচ্ছিক)","Supplier invoice / challan number (optional)"],
["Target","লক্ষ্য","Target"],
["Target stock (par)","লক্ষ্য স্টক (নির্ধারিত মাত্রা)","Target stock (par)"],
["Target stock / Par level","লক্ষ্য স্টক / নির্ধারিত মাত্রা","Target stock / Par level"],
["To","পর্যন্ত","To"],
["Total","মোট","Total"],
["Total usage limit","মোট ব্যবহারের সীমা","Total usage limit"],
["Total ৳ (auto)","মোট ৳ (স্বয়ংক্রিয়)","Total ৳ (auto)"],
["Transaction ID","লেনদেন ID","Transaction ID"],
["Transfer ID","স্থানান্তর ID","Transfer ID"],
["Trial","ট্রায়াল","Trial"],
["Txn ID (bKash/Nagad/Bank refund)","লেনদেন ID (bKash/Nagad/ব্যাংক ফেরত)","Txn ID (bKash/Nagad/Bank refund)"],
["Txn ID (bKash/Nagad/Bank/Card)","লেনদেন ID (bKash/Nagad/ব্যাংক/কার্ড)","Txn ID (bKash/Nagad/Bank/Card)"],
["Txn ID (bKash/Nagad/bank/card)","লেনদেন ID (bKash/Nagad/ব্যাংক/কার্ড)","Txn ID (bKash/Nagad/bank/card)"],
["Txn ID (bKash/Nagad/card)","লেনদেন ID (bKash/Nagad/কার্ড)","Txn ID (bKash/Nagad/card)"],
["Txn ID (নগদ ছাড়া)","লেনদেন ID (নগদ ছাড়া)","Txn ID (excluding cash)"],
["Type","ধরন","Type"],
["Unit cost ৳ (খালি = পণ্যের cost)","একক খরচ ৳ (খালি = পণ্যের খরচ)","Unit cost ৳ (empty = product cost)"],
["Unit cost ৳ *","একক খরচ ৳ *","Unit cost ৳ *"],
["Upload shop logo","দোকানের লোগো আপলোড করুন","Upload shop logo"],
["VAT","VAT","VAT"],
["VAT %","VAT %","VAT %"],
["Value *","মান *","Value *"],
["Void, discount >10%, baki over limit, return — manager/owner role লাগবে; cashier হলে supervisor PIN চাইবে।","বাতিল, ডিসকাউন্ট >10%, সীমার বেশি বাকি, ফেরত — ম্যানেজার/মালিকের ভূমিকা লাগবে; ক্যাশিয়ার হলে সুপারভাইজারের PIN চাইবে।","Void, discount >10%, baki over limit, return — manager/owner role required; if cashier, supervisor PIN will be asked."],
["WELCOME10","WELCOME10","WELCOME10"],
["Walk-in","সরাসরি আসা গ্রাহক","Walk-in"],
["Wholesale ৳","পাইকারি ৳","Wholesale ৳"],
["Write-off — বাদ দিন (মেয়াদ শেষ/নষ্ট/হারানো)","হিসাব থেকে বাদ — বাদ দিন (মেয়াদ শেষ/নষ্ট/হারানো)","Write-off — remove (expired/damaged/lost)"],
["approval code","অনুমোদনের কোড","approval code"],
["bKash","bKash","bKash"],
["bKash Txn ID *","bKash লেনদেন ID *","bKash Txn ID *"],
["bKash refund","bKash ফেরত","bKash refund"],
["bKash ৳","bKash ৳","bKash ৳"],
["bKash/Nagad/Bank txn","bKash/Nagad/ব্যাংক লেনদেন","bKash/Nagad/Bank txn"],
["barcode,name,cost,price,wholesale,packSize","barcode,name,cost,price,wholesale,packSize","barcode,name,cost,price,wholesale,packSize"],
["8801001000011,Miniket Rice,450,495,470,12","8801001000011,Miniket Rice,450,495,470,12","8801001000011,Miniket Rice,450,495,470,12"],
["credit","ক্রেডিট","credit"],
["e.g. 100","যেমন: 100","e.g. 100"],
["e.g. 1000","যেমন: 1000","e.g. 1000"],
["e.g. 15","যেমন: 15","e.g. 15"],
["e.g. 200","যেমন: 200","e.g. 200"],
["e.g. 3","যেমন: 3","e.g. 3"],
["e.g. 42","যেমন: 42","e.g. 42"],
["e.g. 5 বা -10","যেমন: 5 বা -10","e.g. 5 or -10"],
["e.g. 5000","যেমন: 5000","e.g. 5000"],
["e.g. BKX123456","যেমন: BKX123456","e.g. BKX123456"],
["e.g. EID15","যেমন: EID15","e.g. EID15"],
["e.g. INV-12345678","যেমন: INV-12345678","e.g. INV-12345678"],
["e.g. MIRPUR-01","যেমন: MIRPUR-01","e.g. MIRPUR-01"],
["e.g. Mirpur 10 Branch","যেমন: মিরপুর 10 শাখা","e.g. Mirpur 10 Branch"],
["e.g. NGD123456","যেমন: NGD123456","e.g. NGD123456"],
["e.g. Rahim, QTN, চাল, bkash…","যেমন: রহিম, QTN, চাল, bKash…","e.g. Rahim, QTN, rice, bkash…"],
["e.g. WELCOME10","যেমন: WELCOME10","e.g. WELCOME10"],
["e.g. rickshaw fare, bank deposit","যেমন: রিকশা ভাড়া, ব্যাংকে জমা","e.g. rickshaw fare, bank deposit"],
["e.g. supplier invoice অনুযায়ী","যেমন: সাপ্লায়ারের ইনভয়েস অনুযায়ী","e.g. as per supplier invoice"],
["e.g. আব্দুল হক","যেমন: আব্দুল হক","e.g. Abdul Haq"],
["e.g. ঈদ উপহার","যেমন: ঈদ উপহার","e.g. Eid gift"],
["e.g. ফ্রিজ নষ্ট, দুধ ফেলে দেওয়া হয়েছে","যেমন: ফ্রিজ নষ্ট, দুধ ফেলে দেওয়া হয়েছে","e.g. fridge broke down, milk was thrown away"],
["e.g. বাসা ১২, রোড ৩, মিরপুর","যেমন: বাসা ১২, রোড ৩, মিরপুর","e.g. House 12, Road 3, Mirpur"],
["e.g. সাকিব হাসান","যেমন: সাকিব হাসান","e.g. Sakib Hasan"],
["from HQ (Apps Script BRANCH_TOKENS)","প্রধান কার্যালয় থেকে (Apps Script BRANCH_TOKENS)","from HQ (Apps Script BRANCH_TOKENS)"],
["https://script.google.com/macros/s/…/exec","https://script.google.com/macros/s/…/exec","https://script.google.com/macros/s/…/exec"],
["only. Verify current NBR EFD/VAT requirements before legal/commercial use.","শুধু। আইনি/বাণিজ্যিক ব্যবহারের আগে বর্তমান NBR EFD/VAT শর্ত যাচাই করুন।","only. Verify current NBR EFD/VAT requirements before legal/commercial use."],
["post-dated চেক","পরবর্তী তারিখের চেক","post-dated cheque"],
["statement ব্যালান্স","স্টেটমেন্ট ব্যালান্স","statement balance"],
["style","স্টাইল","style"],
["। এখানে যোগ করলে কেনা দাম আয়ু (মাস) জুড়ে","। এখানে যোগ করলে কেনা দাম আয়ু (মাস) জুড়ে",". If added here, the purchase price over its lifespan (months)"],
["অগ্রিম","অগ্রিম","Advance"],
["অগ্রিম কাটা ৳","অগ্রিম কাটা ৳","Advance deduction ৳"],
["অগ্রিম ৳ / Advance *","অগ্রিম ৳ *","Advance ৳ *"],
["অথবা CSV এখানে paste করুন / Paste CSV","অথবা CSV এখানে পেস্ট করুন","Or paste CSV here"],
["অনুপস্থিতি (দিন)","অনুপস্থিতি (দিন)","Absence (days)"],
["অন্য branch ID (যেমন MIRPUR-02) *","অন্য শাখার ID (যেমন MIRPUR-02) *","Other branch ID (e.g. MIRPUR-02) *"],
["অন্যান্য","অন্যান্য","Other"],
["অন্যান্য / Other","অন্যান্য","Other"],
["অন্যান্য কাটা ৳","অন্যান্য কাটা ৳","Other deduction ৳"],
["অন্যান্য খরচে বাধ্যতামূলক","অন্যান্য খরচে বাধ্যতামূলক","Mandatory for other expenses"],
["অবচয় বসান","অবচয় বসান","Apply depreciation"],
["অবচয়ের মাস / Month","অবচয়ের মাস","Depreciation month"],
["অবস্থা","অবস্থা","Status"],
["অর্ডার সাজেশন","অর্ডার সাজেশন","Order suggestions"],
["অ্যাকাউন্ট থাকলে বিক্রির টাকা কোনটায় গেল app অনুমান করবে না — তখন auto যোগ বন্ধ থাকবে, জমা/তোলা হাতে লিখতে হবে। মাস শেষে","অ্যাকাউন্ট থাকলে বিক্রির টাকা কোনটায় গেল অ্যাপ অনুমান করবে না — তখন স্বয়ংক্রিয় যোগ বন্ধ থাকবে, জমা/তোলা হাতে লিখতে হবে। মাস শেষে","If there is an account, the app will not guess which one the sales money went into — then automatic addition will stay off, and deposits/withdrawals will have to be entered manually. At month end"],
["অ্যাকাউন্ট নম্বর (শেষ ৪ দেখাবে)","অ্যাকাউন্ট নম্বর (শেষ ৪ দেখাবে)","Account number (last 4 will be shown)"],
["অ্যাকাউন্ট যোগ করুন আজকের ব্যালান্স দিয়ে। এরপর ওই মাধ্যমে","অ্যাকাউন্ট যোগ করুন আজকের ব্যালান্স দিয়ে। এরপর ওই মাধ্যমে","Add the account with today's balance. After that, through that medium"],
["অ্যাকাউন্টের নাম *","অ্যাকাউন্টের নাম *","Account name *"],
["আগে → পরে","আগে → পরে","Before → After"],
["আগের কাস্টমারই select করুন","আগের কাস্টমারই বেছে নিন","Select the previous customer"],
["আগের বাকি থাকলে manager PIN লাগবে। একই মোবাইলে দুই কাস্টমার হবে না।","আগের বাকি থাকলে ম্যানেজার PIN লাগবে। একই মোবাইলে দুই কাস্টমার হবে না।","If there is a previous due, a manager PIN will be required. Two customers cannot share the same mobile number."],
["আগের বাকি ৳ / Opening baki","আগের বাকি ৳","Opening due ৳"],
["আজকের ব্যালান্স","আজকের ব্যালান্স","Today's balance"],
["আনুমানিক খরচ","আনুমানিক খরচ","Estimated expense"],
["আয়ু (মাস) *","আয়ু (মাস) *","Lifespan (months) *"],
["আল-মদিনা সুপার শপ","আল-মদিনা সুপার শপ","Al-Madina Super Shop"],
["আলাদা করে recurring salary খরচও লিখবেন না","আলাদা করে পুনরাবৃত্ত বেতনের খরচও লিখবেন না","Do not also enter the recurring salary expense separately"],
["ইউটিলিটি / Utilities","ইউটিলিটি","Utilities"],
["ইনভেন্টরি","ইনভেন্টরি","Inventory"],
["ইন্টারনেট/মোবাইল","ইন্টারনেট/মোবাইল","Internet/Mobile"],
["ইস্যুর তারিখ / Issue date","ইস্যুর তারিখ","Issue date"],
["উপহার, অগ্রিম টাকা বা ফেরতের বদলে কার্ড দিন — টাকা আজ এলেও এটা","উপহার, অগ্রিম টাকা বা ফেরতের বদলে কার্ড দিন — টাকা আজ এলেও এটা","Give a card in exchange for a gift, advance money or a return — even if the money comes today, this is"],
["এক মাসের খরচ নয়","এক মাসের খরচ নয়","Not one month's expense"],
["একক / Unit","একক","Unit"],
["এখানে লিখুন — তারিখের ৭ দিন আগে থেকে সতর্কতা, মেয়াদ পেরোলে লাল। ক্লিয়ার/বাউন্স/বাতিলে manager PIN লাগবে, বাউন্সে কারণ বাধ্যতামূলক।","এখানে লিখুন — তারিখের ৭ দিন আগে থেকে সতর্কতা, মেয়াদ পেরোলে লাল। ক্লিয়ার/বাউন্স/বাতিলে ম্যানেজার PIN লাগবে, বাউন্সে কারণ বাধ্যতামূলক।","Enter here — a warning from 7 days before the date, red after the deadline passes. A manager PIN will be required to clear/bounce/cancel, and a reason is mandatory for a bounce."],
["এটা শুধু tracking register — ক্লিয়ার হলে বাকি আদায় / supplier payment আলাদা করে লিখতে হবে, নাহলে হিসাব দুইবার হবে।","এটা শুধু ট্র্যাকিং রেজিস্টার — ক্লিয়ার হলে বাকি আদায় / সাপ্লায়ার পেমেন্ট আলাদা করে লিখতে হবে, নাহলে হিসাব দুইবার হবে।","This is only a tracking register — when it clears, the due collection / supplier payment must be entered separately, otherwise it will be counted twice."],
["এন্টারপ্রাইজ / Enterprise — ৳2,500","এন্টারপ্রাইজ — ৳2,500","Enterprise — ৳2,500"],
["এন্টারপ্রাইজ ৳2,500/মাস","এন্টারপ্রাইজ ৳2,500/মাস","Enterprise ৳2,500/month"],
["এসি/ফ্যান","এসি/ফ্যান","AC/Fan"],
["ঐচ্ছিক","ঐচ্ছিক","Optional"],
["ওভারটাইম ঘণ্টা","ওভারটাইম ঘণ্টা","Overtime hours"],
["ওভারটাইম দর ৳/ঘণ্টা","ওভারটাইম দর ৳/ঘণ্টা","Overtime rate ৳/hour"],
["কম স্টক","কম স্টক","Low stock"],
["কর্মী / Employee *","কর্মী *","Employee *"],
["কর্মীকে","কর্মীকে","to the employee"],
["কর্মীর নাম","কর্মীর নাম","Employee name"],
["কাকে / Payee","কাকে","Payee"],
["কাকে দেওয়া হলো / Payee","কাকে দেওয়া হলো","Payee"],
["কাজ / Mode","কাজ","Mode"],
["কাজ / Type","কাজ","Type"],
["কার / Party *","কার *","Party *"],
["কার জন্য / Recipient","কার জন্য","Recipient"],
["কারণ","কারণ","Reason"],
["কারণ / Reason","কারণ","Reason"],
["কারণ / Reason *","কারণ *","Reason *"],
["কারণ / কে","কারণ / কে","Reason / Who"],
["কারণ লিখুন","কারণ লিখুন","Enter the reason"],
["কার্ট","কার্ট","Cart"],
["কার্ট যেমন আছে তেমনই থাকবে — save করলেই এই কাস্টমার POS-এ select হয়ে যাবে।","কার্ট যেমন আছে তেমনই থাকবে — সেভ করলেই এই কাস্টমার POS-এ বেছে নেওয়া হয়ে যাবে।","The cart will stay as it is — as soon as you save, this customer will be selected in the POS."],
["কার্ড সেটেলমেন্ট / Card","কার্ড সেটেলমেন্ট","Card settlement"],
["কাস্টমার","কাস্টমার","Customer"],
["কাস্টমার / বাকি","কাস্টমার / বাকি","Customer / Due"],
["কাস্টমার দিলেন ৳ (tendered)","কাস্টমার দিলেন ৳","Customer gave ৳ (tendered)"],
["কাস্টমার বা সাপ্লায়ারের নাম","কাস্টমার বা সাপ্লায়ারের নাম","Customer or supplier name"],
["কে দোকানটা চালিয়ে রাখছেন, কে হারিয়ে যাচ্ছেন — তারিখের মধ্যে প্রতিটি নাম-করা কাস্টমারের কেনাকাটা, ফেরত বাদে আসল খরচ, গড় বিল, শেষ কবে এসেছেন, প্রিয় পণ্য।","কে দোকানটা চালিয়ে রাখছেন, কে হারিয়ে যাচ্ছেন — তারিখের মধ্যে প্রতিটি নাম-করা কাস্টমারের কেনাকাটা, ফেরত বাদে আসল খরচ, গড় বিল, শেষ কবে এসেছেন, প্রিয় পণ্য।","Who is keeping the shop running, who is disappearing — within the dates, each named customer's purchases, actual spending excluding returns, average bill, when they last came, favourite product."],
["কেজি / kg (খোলা ওজন)","কেজি (খোলা ওজন)","kg (loose weight)"],
["কেন অগ্রিম","কেন অগ্রিম","Why advance"],
["কেনা দাম ৳ *","কেনা দাম ৳ *","Purchase price ৳ *"],
["কেনার তারিখ","কেনার তারিখ","Purchase date"],
["কোটেশন (স্টক কমবে না)","কোটেশন (স্টক কমবে না)","Quotation (stock will not decrease)"],
["কোথা থেকে / From","কোথা থেকে","From"],
["কোথায় / To","কোথায়","Where"],
["কোথায় আছে / Location","কোথায় আছে","Location"],
["কোন বাকি/বিলের বিপরীতে","কোন বাকি/বিলের বিপরীতে","Against which due/bill"],
["ক্রয়","ক্রয়","Purchase"],
["ক্রয়ে VAT হার % / Input VAT","ক্রয়ে VAT হার %","Input VAT rate %"],
["ক্রেতা / Buyer","ক্রেতা","Buyer"],
["খাত / Head","খাত","Head"],
["খুঁজুন / Search","খুঁজুন","Search"],
["খেয়াল:","খেয়াল:","Note:"],
["খোলা/নিজের প্যাকেট করা পণ্যে label লাগান — POS-এ scan করলেই পণ্য উঠবে। Barcode না থাকলে তৈরি করে নিন, একই barcode দুই পণ্যে চলবে না।","খোলা/নিজের প্যাকেট করা পণ্যে লেবেল লাগান — POS-এ স্ক্যান করলেই পণ্য উঠবে। বারকোড না থাকলে তৈরি করে নিন, একই বারকোড দুই পণ্যে চলবে না।","Put a label on loose/self-packed products — scanning in the POS will bring up the product. If there is no barcode, create one; the same barcode cannot be used for two products."],
["গত দিনের আসল বিক্রি (return বাদে) থেকে প্রতিদিন কত বিক্রি হয়, স্টক কত দিন চলবে, আর কত অর্ডার করা উচিত — pack size অনুযায়ী গোল করে, খোলা PO-তে আসছে এমন পরিমাণ বাদ দিয়ে হিসাব হয়। পরিমাণ বদলে supplier অনুযায়ী এক চাপে PO তৈরি করুন; স্টক ও supplier due বদলাবে শুধু গ্রহণের সময়।","গত দিনের আসল বিক্রি (ফেরত বাদে) থেকে প্রতিদিন কত বিক্রি হয়, স্টক কত দিন চলবে, আর কত অর্ডার করা উচিত — প্যাকের আকার অনুযায়ী গোল করে, খোলা পিও-তে আসছে এমন পরিমাণ বাদ দিয়ে হিসাব হয়। পরিমাণ বদলে সাপ্লায়ার অনুযায়ী এক চাপে পিও তৈরি করুন; স্টক ও সাপ্লায়ারের বাকি বদলাবে শুধু গ্রহণের সময়।","From past days' actual sales (excluding returns), how much sells each day, how many days the stock will last, and how much should be ordered — calculated by rounding to pack size and excluding quantities already coming in open POs. Change the quantity and create a PO by supplier with one tap; stock and supplier due will change only at the time of receipt."],
["গুনে পাওয়া পরিমাণ / Counted qty","গুনে পাওয়া পরিমাণ","Counted quantity"],
["গুনে বসান","গুনে বসান","Count and enter"],
["গ্রহণ করুন (Transfer In)","গ্রহণ করুন (ট্রান্সফার ইন)","Receive (Transfer In)"],
["গ্রহণের সময়: পাঠানো branch-এর Transfer ID (TRF-…)","গ্রহণের সময়: পাঠানো শাখার ট্রান্সফার ID (TRF-…)","At receipt: the sending branch's Transfer ID (TRF-…)"],
["চাপলে ওই কাস্টমারের সব invoice ও ফেরত দেখাবে।","চাপলে ওই কাস্টমারের সব ইনভয়েস ও ফেরত দেখাবে।","Tapping will show all invoices and returns for that customer."],
["চাপলে প্রতিটি লাইন দেখাবে (কোন পণ্য মিলেছে, পুরনো → নতুন cost, কত % বদল, margin সতর্কতা) —","চাপলে প্রতিটি লাইন দেখাবে (কোন পণ্য মিলেছে, পুরনো → নতুন খরচ, কত % বদল, মার্জিন সতর্কতা) —","Tapping will show each line (which product matched, old → new cost, how much % changed, margin warning) —"],
["চাপুন — আগের বাকি, প্রতিটা বাকি/পরিশোধ, মোট বাকি স্বাক্ষরের জায়গাসহ A4-তে ছাপা হবে। CSV-ও নেওয়া যাবে।","চাপুন — আগের বাকি, প্রতিটা বাকি/পরিশোধ, মোট বাকি স্বাক্ষরের জায়গাসহ A4-তে ছাপা হবে। CSV-ও নেওয়া যাবে।","Tap — the opening due, each due/payment, and total due will be printed on A4 with a place for signature. A CSV can also be taken."],
["চাপুন — এটা","চাপুন — এটা","Tap — this"],
["চেক নম্বর / Cheque No *","চেক নম্বর *","Cheque No *"],
["চেকআউট / পেমেন্ট","চেকআউট / পেমেন্ট","Checkout / Payment"],
["চেকের তারিখ / Cheque date","চেকের তারিখ","Cheque date"],
["জমা slip / txn নম্বর","জমা স্লিপ / লেনদেন নম্বর","Deposit slip / transaction number"],
["জমা — ড্রয়ার → অ্যাকাউন্ট","জমা — ড্রয়ার → অ্যাকাউন্ট","Deposit — drawer → account"],
["জেনারেটর/IPS","জেনারেটর/IPS","Generator/IPS"],
["টি / pcs (packed)","টি (প্যাকেট করা)","pcs (packed)"],
["ঠিকানা / Address","ঠিকানা","Address"],
["ডজন / dozen","ডজন","dozen"],
["ডিসকাউন্ট %","ডিসকাউন্ট %","Discount %"],
["ডিসকাউন্ট ৳","ডিসকাউন্ট ৳","Discount ৳"],
["ড্যাশবোর্ড","ড্যাশবোর্ড","Dashboard"],
["ড্রয়ার গুনে নগদ ৳ / Counted cash","ড্রয়ার গুনে নগদ ৳","Counted cash in drawer ৳"],
["ড্রয়ার থেকে জমা","ড্রয়ার থেকে জমা","Deposit from drawer"],
["ড্রয়ারে যোগ হবে — পেটি ক্যাশে আলাদা লিখবেন না। একই ধরনের","ড্রয়ারে যোগ হবে — পেটি ক্যাশে আলাদা লিখবেন না। একই ধরনের","It will be added to the drawer — do not enter it separately in petty cash. Of the same type"],
["তাক/আসবাব","তাক/আসবাব","Shelf/furniture"],
["তারিখ","তারিখ","Date"],
["তারিখ / Date","তারিখ","Date"],
["তারিখ বেছে (খালি রাখলে শুরু থেকে আজ পর্যন্ত) কাস্টমারের পাশে","তারিখ বেছে (খালি রাখলে শুরু থেকে আজ পর্যন্ত) কাস্টমারের পাশে","Choosing a date (if left empty, from the beginning until today) beside the customer"],
["তুললে","তুললে","when withdrawn"],
["তোলা — অ্যাকাউন্ট → ড্রয়ার","তোলা — অ্যাকাউন্ট → ড্রয়ার","Withdrawal — Account → Drawer"],
["থেকে / From","থেকে","From"],
["দাম আগে → পরে","দাম আগে → পরে","Price before → after"],
["দাম ছাপান","দাম ছাপান","Print price"],
["দাম, cost বা wholesale বদলালে কারণসহ record থাকবে — কে, কবে, কত থেকে কত, margin কত হলো। Cost-এর নিচে দাম বা ১০%+ বড় বদলে manager PIN লাগবে। Bulk % বদলের আগে preview দেখুন, apply না করা পর্যন্ত কিছু বদলাবে না।","দাম, খরচের দাম বা পাইকারি দাম বদলালে কারণসহ রেকর্ড থাকবে — কে, কবে, কত থেকে কত, মার্জিন কত হলো। খরচের দামের নিচে দাম বা ১০%+ বড় বদলে ম্যানেজার PIN লাগবে। একসঙ্গে % বদলের আগে প্রিভিউ দেখুন, প্রয়োগ না করা পর্যন্ত কিছু বদলাবে না।","If the price, cost or wholesale price changes, a record with the reason will be kept — who, when, from how much to how much, and what the margin became. A price below cost or a big change of 10%+ will need a manager PIN. Before a bulk % change, check the preview; nothing will change until you apply it."],
["দিক / Branch","দিক","Branch"],
["দিক / Direction","দিক","Direction"],
["দিলে এখানে লিখুন (নগদ হলে ড্রয়ার থেকে নিজে কমবে), মাস শেষে","দিলে এখানে লিখুন (নগদ হলে ড্রয়ার থেকে নিজে কমবে), মাস শেষে","If you give it, write it here (if cash, it will automatically be deducted from the drawer), at month-end"],
["দিলে ড্রয়ার থেকে নিজে কমবে,","দিলে ড্রয়ার থেকে নিজে কমবে,","If given, it will automatically be deducted from the drawer,"],
["দুটি","দুটি","two"],
["দেওয়ার সময় মূল বেতন + ওভারটাইম + বোনাস থেকে অনুপস্থিতি (মূল/৩০ × দিন), অগ্রিম ও অন্যান্য কাটা বাদ দিয়ে net নিজে হিসাব হবে। একই কর্মীর একই মাসের বেতন দুইবার দেওয়া যাবে না। বেতন দিলে salary খরচের voucher নিজে তৈরি হবে —","দেওয়ার সময় মূল বেতন + ওভারটাইম + বোনাস থেকে অনুপস্থিতি (মূল/৩০ × দিন), অগ্রিম ও অন্যান্য কাটা বাদ দিয়ে নিট নিজে হিসাব হবে। একই কর্মীর একই মাসের বেতন দুইবার দেওয়া যাবে না। বেতন দিলে বেতন খরচের ভাউচার নিজে তৈরি হবে —","When paying, the net will be calculated automatically after deducting absence (basic/30 × days), advances and other deductions from basic salary + overtime + bonus. The same employee's salary for the same month cannot be paid twice. When salary is paid, a salary expense voucher will be created automatically —"],
["দেয় মোট ৳","দেয় মোট ৳","Total payable ৳"],
["দোকান বন্ধের আগে: ড্রয়ার গুনুন, নিচের checklist দেখুন (🔴 blocker ঠিক করুন, 🟠 সতর্কতা দেখে টিক দিন), তারপর দিন বন্ধ করুন। গরমিল ৳500-এর বেশি, blocker override বা একই তারিখ আবার বন্ধ হলে note + manager PIN লাগবে। দিন বন্ধ হলে খোলা শিফটও বন্ধ হবে — শেষে backup export করতে ভুলবেন না।","দোকান বন্ধের আগে: ড্রয়ার গুনুন, নিচের চেকলিস্ট দেখুন (🔴 বাধা ঠিক করুন, 🟠 সতর্কতা দেখে টিক দিন), তারপর দিন বন্ধ করুন। গরমিল ৳500-এর বেশি, বাধা পেরিয়ে যাওয়া বা একই তারিখ আবার বন্ধ হলে নোট + ম্যানেজার PIN লাগবে। দিন বন্ধ হলে খোলা শিফটও বন্ধ হবে — শেষে ব্যাকআপ এক্সপোর্ট করতে ভুলবেন না।","Before closing the shop: count the drawer, check the checklist below (🔴 fix blockers, 🟠 review warnings and tick them), then close the day. If the discrepancy is more than ৳500, a blocker is overridden, or the same date is closed again, a note + manager PIN will be needed. When the day is closed, any open shift will also close — don't forget to export a backup at the end."],
["দোকান ভাড়া / Rent","দোকান ভাড়া","Rent"],
["দোকানের","দোকানের","the shop’s"],
["দোকানের নাম ছাপান","দোকানের নাম ছাপান","Print shop name"],
["দোকানের লোগো / Shop logo","দোকানের লোগো","Shop logo"],
["ধরন / Category","ধরন","Category"],
["ধরন / Type","ধরন","Type"],
["নগদ / Cash","নগদ","Cash"],
["নগদ খরচ নয়","নগদ খরচ নয়","Not a cash expense"],
["নতুন cost ৳ / New cost","নতুন খরচের দাম ৳","New cost ৳"],
["নতুন wholesale ৳","নতুন পাইকারি দাম ৳","New wholesale ৳"],
["নতুন কাস্টমার / Quick-add customer","নতুন কাস্টমার","Quick-add customer"],
["নতুন দাম ৳ / New price","নতুন দাম ৳","New price ৳"],
["নতুন বাকি (০–৭ দিন)","নতুন বাকি (০–৭ দিন)","New dues (0–7 days)"],
["নম্বর নেই","নম্বর নেই","No number"],
["নষ্ট, মেয়াদ শেষ, ভুল বা খারাপ মানের মাল ফেরত দিলে stock কমবে (FEFO batch থেকে)।","নষ্ট, মেয়াদ শেষ, ভুল বা খারাপ মানের মাল ফেরত দিলে স্টক কমবে (আগে মেয়াদ শেষ হওয়া ব্যাচ থেকে)।","Returning damaged, expired, wrong or poor-quality goods will reduce stock (from the FEFO batch)."],
["নাম (বাংলা) *","নাম (বাংলা) *","Name (Bangla) *"],
["নাম / Name *","নাম *","Name *"],
["নাম / ফোন / HOLD নম্বর","নাম / ফোন / হোল্ড নম্বর","Name / Phone / HOLD number"],
["নাম / বারকোড খুঁজুন… (Enter = বারকোড)","নাম / বারকোড খুঁজুন… (এন্টার = বারকোড)","Search name / barcode… (Enter = barcode)"],
["নাম / মোবাইল","নাম / মোবাইল","Name / Mobile"],
["নিকটতম ৳1","নিকটতম ৳1","Nearest ৳1"],
["নিকটতম ৳10","নিকটতম ৳10","Nearest ৳10"],
["নিকটতম ৳5","নিকটতম ৳5","Nearest ৳5"],
["নিজে নিজে ব্যালান্সে যোগ-বিয়োগ হবে (শুরুর তারিখ থেকে)।","নিজে নিজে ব্যালান্সে যোগ-বিয়োগ হবে (শুরুর তারিখ থেকে)।","It will automatically be added to or deducted from the balance (from the start date)."],
["নিজের নাম বেছে PIN দিন। Role অনুযায়ী screen খুলবে — cashier শুধু বিক্রির screen পাবেন, reports/settings নয়।","নিজের নাম বেছে PIN দিন। ভূমিকা অনুযায়ী পর্দা খুলবে — ক্যাশিয়ার শুধু বিক্রির পর্দা পাবেন, রিপোর্ট/সেটিংস নয়।","Choose your name and enter your PIN. Screens will open according to role — a cashier will only get the sales screen, not reports/settings."],
["নোট / Note","নোট","Note"],
["নোট অনুযায়ী সংখ্যা বসালে মোট নিজে গোনা নগদে বসবে।","নোট অনুযায়ী সংখ্যা বসালে মোট নিজে গোনা নগদে বসবে।","Entering the count by denomination will automatically put the total into counted cash."],
["পণ্য","পণ্য","Product"],
["পণ্য যোগ করুন","পণ্য যোগ করুন","Add product"],
["পরিবর্তন","পরিবর্তন","Change"],
["পরিবহন / Transport","পরিবহন","Transport"],
["পরিমাণ ৳","পরিমাণ ৳","Amount ৳"],
["পরিমাণ ৳ *","পরিমাণ ৳ *","Amount ৳ *"],
["পরিমাণ ৳ / Amount","পরিমাণ ৳","Amount ৳"],
["পরিমাণ ৳ / Amount *","পরিমাণ ৳ *","Amount ৳ *"],
["পরিশোধ করুন","পরিশোধ করুন","Pay"],
["পরিশোধের তারিখ","পরিশোধের তারিখ","Payment date"],
["পর্যন্ত / To","পর্যন্ত","To"],
["পর্যন্ত / to","পর্যন্ত","to"],
["পাঠান (Transfer Out)","পাঠান (বাইরে স্থানান্তর)","Send (Transfer Out)"],
["পুরনো পণ্যে supplier বসানো না থাকলে Reorder Plan থেকে PO তৈরি হবে না। এখানে পণ্য বেছে supplier, target stock, lead days আর pack size বসিয়ে সেভ করুন।","পুরনো পণ্যে সাপ্লায়ার বসানো না থাকলে রিঅর্ডার পরিকল্পনা থেকে ক্রয় আদেশ তৈরি হবে না। এখানে পণ্য বেছে সাপ্লায়ার, লক্ষ্য স্টক, সরবরাহ পেতে লাগা দিন আর প্যাকের আকার বসিয়ে সেভ করুন।","If a supplier is not set on an old product, a PO cannot be created from the Reorder Plan. Here, choose the product and set the supplier, target stock, lead days and pack size, then save."],
["প্যাকেট / packet","প্যাকেট","packet"],
["প্রতি মাসে / Recurring head","প্রতি মাসে","Recurring head"],
["প্রতিটা খরচ voucher হিসেবে লিখুন (EXP- নম্বর)। নগদ খরচ ড্রয়ারের হিসাব থেকে কমবে, সব খরচ হিসাব খাতায় যাবে। একই টাকা পেটি ক্যাশেও লিখবেন না। ৳5,000-এর বেশি হলে manager PIN লাগবে।","প্রতিটা খরচ ভাউচার হিসেবে লিখুন (EXP- নম্বর)। নগদ খরচ ড্রয়ারের হিসাব থেকে কমবে, সব খরচ হিসাব খাতায় যাবে। একই টাকা পেটি ক্যাশেও লিখবেন না। ৳5,000-এর বেশি হলে ম্যানেজার PIN লাগবে।","Record every expense as a voucher (EXP- number). Cash expenses will be deducted from the drawer account, and all expenses will go to the ledger. Do not also record the same money in petty cash. If it is over ৳5,000, a manager PIN will be needed."],
["প্রস্তাবিত প্যাকেজ (চূড়ান্ত দাম মালিক ঠিক করবেন):","প্রস্তাবিত প্যাকেজ (চূড়ান্ত দাম মালিক ঠিক করবেন):","Suggested packages (the owner will decide the final price):"],
["প্রো / Pro — ৳1,200","প্রো — ৳1,200","Pro — ৳1,200"],
["প্রো ৳1,200/মাস","প্রো ৳1,200/মাস","Pro ৳1,200/month"],
["প্ল্যান / Plan","প্ল্যান","Plan"],
["প্ল্যান save করুন (PIN লাগবে)","প্ল্যান সেভ করুন (PIN লাগবে)","Save the plan (PIN required)"],
["ফি/চার্জ ৳","ফি/চার্জ ৳","Fee/charge ৳"],
["ফেরত / Return","ফেরত","Return"],
["ফ্রিজ, তাক, POS কম্পিউটার, জেনারেটর — বড় কেনাকাটা","ফ্রিজ, তাক, POS কম্পিউটার, জেনারেটর — বড় কেনাকাটা","Fridge, shelves, POS computer, generator — big purchases"],
["ফ্রিজ/ফ্রিজার","ফ্রিজ/ফ্রিজার","Fridge/freezer"],
["বক্স / box","বক্স","box"],
["বড় গড় বিল","বড় গড় বিল","Large average bill"],
["বসিয়ে মিলিয়ে দেখুন, গরমিল থাকলে লাল-হলুদ চিপে দেখাবে।","বসিয়ে মিলিয়ে দেখুন, গরমিল থাকলে লাল-হলুদ চিপে দেখাবে।","Set it and check the match; if there is a discrepancy, it will show in a red-yellow chip."],
["বাংলা","বাংলা","Bangla"],
["বাকি","বাকি","Due"],
["বাকি লিমিট ৳ / Baki limit","বাকি লিমিট ৳","Baki limit ৳"],
["বাকি → Card","বাকি → কার্ড","Due → Card"],
["বাকি → Cash","বাকি → নগদ","Due → Cash"],
["বাকি → Nagad","বাকি → Nagad","Due → Nagad"],
["বাকি → bKash","বাকি → bKash","Due → bKash"],
["বাকি → বাকি খাতা","বাকি → বাকি খাতা","Due → Due ledger"],
["বাকির বিপরীতে কাস্টমারের দেওয়া বা সাপ্লায়ারকে দেওয়া","বাকির বিপরীতে কাস্টমারের দেওয়া বা সাপ্লায়ারকে দেওয়া","Given by a customer or paid to a supplier against dues"],
["বাজেট বসান / Set budget","বাজেট বসান","Set budget"],
["বাজেট ৳/মাস","বাজেট ৳/মাস","Budget ৳/month"],
["বাদ দেওয়ার পরিমাণ / Write-off qty","বাদ দেওয়ার পরিমাণ","Write-off qty"],
["বাৎসরিক / Yearly (২ মাস ফ্রি)","বাৎসরিক (২ মাস ফ্রি)","Yearly (2 months free)"],
["বিক্রি / কোটেশন","বিক্রি / কোটেশন","Sale / Quotation"],
["বিক্রি দেখুন গত","বিক্রি দেখুন গত","View sales for the last"],
["বিক্রি নয়, দোকানের দায়","বিক্রি নয়, দোকানের দায়","Not a sale, a liability of the shop"],
["বিক্রি, বাকি আদায়, খরচ, supplier payment","বিক্রি, বাকি আদায়, খরচ, সাপ্লায়ার পেমেন্ট","Sales, due collection, expenses, supplier payment"],
["বিক্রি/কোটেশন","বিক্রি/কোটেশন","Sale/Quotation"],
["বিক্রির গতি","বিক্রির গতি","Sales pace"],
["বিলিং / Billing","বিলিং","Billing"],
["বেছে নিলে আগে supplier due কমবে, বাকি টাকা supplier","বেছে নিলে আগে সাপ্লায়ারের পাওনা কমবে, বাকি টাকা সাপ্লায়ার","If selected, the supplier due will decrease first, the remaining money supplier"],
["বেতন","বেতন","Salary"],
["বেতন / Salary","বেতন","Salary"],
["বেশি পাওয়া পণ্যের মেয়াদ / Expiry (count over)","বেশি পাওয়া পণ্যের মেয়াদ","Expiry (count over)"],
["বেসিক / Basic — ৳500","বেসিক — ৳500","Basic — ৳500"],
["বেসিক ৳500/মাস","বেসিক ৳500/মাস","Basic ৳500/month"],
["বোনাস ৳","বোনাস ৳","Bonus ৳"],
["ব্যাংক / Bank","ব্যাংক","Bank"],
["ব্যাংক / Bank *","ব্যাংক *","Bank *"],
["ব্যাংক / bKash / Nagad / কার্ড","ব্যাংক / bKash / Nagad / কার্ড","Bank / bKash / Nagad / Card"],
["ব্যাংক/MFS statement অনুযায়ী","ব্যাংক/MFS বিবরণী অনুযায়ী","As per bank/MFS statement"],
["ভাষা","ভাষা","Language"],
["Language / ভাষা","ভাষা","Language"],
["মাধ্যম / Method","মাধ্যম","Method"],
["মার্কেটিং / Marketing","মার্কেটিং","Marketing"],
["মাস / Month *","মাস *","Month *"],
["মাসিক / Monthly","মাসিক","Monthly"],
["মাসিক অবচয়","মাসিক অবচয়","Monthly depreciation"],
["মাসিক বাজেট — খাত","মাসিক বাজেট — খাত","Monthly budget — category"],
["মাসের কত তারিখে / Due day (1-28)","মাসের কত তারিখে (1-28)","Due day (1-28)"],
["মিটার / metre","মিটার","metre"],
["মুছুন / Clear","মুছুন","Clear"],
["মুনাফা/সুদ জমা","মুনাফা/সুদ জমা","Profit/interest credited"],
["মূল বেতন ৳ / Basic *","মূল বেতন ৳ *","Basic salary ৳ *"],
["মূল্য (cost)","মূল্য (ক্রয়মূল্য)","Value (cost)"],
["মেয়াদ / Expiry","মেয়াদ","Expiry"],
["মেয়াদ শেষ / নষ্ট / হারানো পণ্য কারণসহ বাদ দিন, অথবা তাকে গুনে আসল সংখ্যা বসান — কম-বেশি নিজে হিসাব হয়ে FEFO batch থেকে মিলবে, ক্ষতি টাকায় (cost দরে) রিপোর্ট ও হিসাব খাতায় দেখাবে। Manager/Owner ছাড়া হবে না, প্রতিটা audit-এ থাকবে।","মেয়াদ শেষ / নষ্ট / হারানো পণ্য কারণসহ বাদ দিন, অথবা তাকে গুনে আসল সংখ্যা বসান — কম-বেশি নিজে হিসাব হয়ে FEFO ব্যাচ থেকে মিলবে, ক্ষতি টাকায় (ক্রয়মূল্যের দরে) রিপোর্ট ও হিসাব খাতায় দেখাবে। ম্যানেজার/মালিক ছাড়া হবে না, প্রতিটা অডিটে থাকবে।","Write off expired / damaged / lost products with a reason, or count them and enter the actual quantity — the difference will be calculated automatically and matched from the FEFO batch, and the loss in money (at cost price) will show in reports and the day-book. Only a manager/owner can do this, and every one will be in the audit."],
["মেয়াদ শেষের পথে","মেয়াদ শেষের পথে","Nearing expiry"],
["মেরামত / Repair","মেরামত","Repair"],
["মোবাইল / Mobile *","মোবাইল *","Mobile *"],
["মোবাইল / Phone","মোবাইল","Phone"],
["যানবাহন","যানবাহন","Vehicle"],
["যিনি টাকা দিলেন","যিনি টাকা দিলেন","The person who paid"],
["যিনি ব্যবহার করবেন","যিনি ব্যবহার করবেন","The person who will use it"],
["যেকোনো একটা বদলালেই বাকি দুটো নিজে মিলে যাবে। Cart line-এও দাম × পরিমাণ = মোট — তিনটাই edit করা যায়।","যেকোনো একটা বদলালেই বাকি দুটো নিজে মিলে যাবে। কার্ট লাইনেও দাম × পরিমাণ = মোট — তিনটাই এডিট করা যায়।","Changing any one will automatically adjust the other two. In cart lines too, price × quantity = total — all three can be edited."],
["যেমন ফ্রিজ 96, কম্পিউটার 60","যেমন ফ্রিজ 96, কম্পিউটার 60","Example: fridge 96, computer 60"],
["যেমন ১৫","যেমন ১৫","Example: 15"],
["যেমন: 1234567","যেমন: 1234567","Example: 1234567"],
["যেমন: Dutch-Bangla Bank","যেমন: Dutch-Bangla Bank","Example: Dutch-Bangla Bank"],
["যেমন: Dutch-Bangla চলতি / দোকানের bKash","যেমন: Dutch-Bangla চলতি / দোকানের bKash","Example: Dutch-Bangla current account / shop bKash"],
["যেমন: টাকা আনতে গেছেন","যেমন: টাকা আনতে গেছেন","Example: gone to collect money"],
["যেমন: ডিসপ্লে ফ্রিজ / POS কম্পিউটার","যেমন: ডিসপ্লে ফ্রিজ / POS কম্পিউটার","Example: display fridge / POS computer"],
["যেমন: দোকান মালিক","যেমন: দোকান মালিক","Example: shop owner"],
["যেমন: রহিম ভাই, কাউন্টার ২, ফোনে অর্ডার","যেমন: রহিম ভাই, কাউন্টার ২, ফোনে অর্ডার","Example: Rahim bhai, counter 2, phone order"],
["যেমন: স্টাফ বেতন","যেমন: স্টাফ বেতন","Example: staff salary"],
["রিপোর্ট","রিপোর্ট","Report"],
["লাইসেন্স/কর/ফি","লাইসেন্স/কর/ফি","Licence/tax/fees"],
["লিটার / litre (খোলা)","লিটার (খোলা)","litre (loose)"],
["শিফট","শিফট","Shift"],
["শুধু A","শুধু A","Only A"],
["শুধু B","শুধু B","Only B"],
["শুধু C","শুধু C","Only C"],
["শুরুর তারিখ","শুরুর তারিখ","Start date"],
["শুরুর ব্যালান্স ৳ *","শুরুর ব্যালান্স ৳ *","Opening balance ৳ *"],
["শেষ মূল্য (salvage) ৳","শেষ মূল্য (অবশিষ্ট মূল্য) ৳","End value (salvage) ৳"],
["শেষ ১৮০ দিন","শেষ ১৮০ দিন","Last 180 days"],
["শেষ ৩০ দিন","শেষ ৩০ দিন","Last 30 days"],
["শেষ ৬০ দিন","শেষ ৬০ দিন","Last 60 days"],
["শেষ ৯০ দিন","শেষ ৯০ দিন","Last 90 days"],
["সব segment","সব সেগমেন্ট","All segments"],
["সব কাস্টমার","সব কাস্টমার","All customers"],
["সব পণ্য","সব পণ্য","All products"],["Product pages","পণ্যের পেজ","Product pages"],
["সবচেয়ে বেশি খরচ","সবচেয়ে বেশি খরচ","Highest expense"],
["সবচেয়ে বেশি বার","সবচেয়ে বেশি বার","Most frequent"],
["সম্পদের নাম *","সম্পদের নাম *","Asset name *"],
["সরান","সরান","Remove"],
["সাজান / Sort","সাজান","Sort"],
["সাপ্লায়ার নতুন cost-এর তালিকা পাঠালে CSV ফাইল তুলুন বা লেখা paste করুন। Column:","সাপ্লায়ার নতুন ক্রয়মূল্যের তালিকা পাঠালে CSV ফাইল তুলুন বা লেখা পেস্ট করুন। কলাম:","When a supplier sends a new cost list, upload a CSV file or paste the text. Columns:"],
["সাম্প্রতিক এসেছেন","সাম্প্রতিক এসেছেন","Came recently"],
["সিঙ্ক করুন","সিঙ্ক করুন","Sync"],
["সেটিংস","সেটিংস","Settings"],
["সেভ করুন / Apply adjustment","সেভ করুন","Apply adjustment"],
["সেভ করুন / Save reorder settings","সেভ করুন","Save reorder settings"],
["স্টক","স্টক","Stock"],
["স্টক রাখতে চাই","স্টক রাখতে চাই","I want to keep stock"],
["স্ট্যাটাস / Status","স্ট্যাটাস","Status"],
["স্থানান্তর — অ্যাকাউন্ট → অ্যাকাউন্ট","স্থানান্তর — অ্যাকাউন্ট → অ্যাকাউন্ট","Transfer — account → account"],
["হিসাব খাতা — থেকে / Day-book from","হিসাব খাতা — থেকে","Day-book from"],
["হিসেবে জমবে — পরের ক্রয়ে due বাড়ার আগে credit থেকে কাটবে। নগদ/bKash/Nagad/bank refund নিলে টাকা ফেরত আসবে (bKash/Nagad/bank-এ Txn ID বাধ্যতামূলক)। ৳5,000-এর বেশি হলে manager PIN লাগবে।","হিসেবে জমবে — পরের ক্রয়ে বকেয়া বাড়ার আগে ক্রেডিট থেকে কাটবে। নগদ/bKash/Nagad/ব্যাংকে রিফান্ড নিলে টাকা ফেরত আসবে (bKash/Nagad/ব্যাংকে লেনদেন ID বাধ্যতামূলক)। ৳5,000-এর বেশি হলে ম্যানেজার PIN লাগবে।","will be kept as credit — on the next purchase it will be deducted from credit before the due increases. If refunded in cash/bKash/Nagad/bank, the money will be returned (Txn ID is mandatory for bKash/Nagad/bank). If over ৳5,000, a manager PIN will be required."],
["হিসেবে লাভ-ক্ষতিতে যাবে, বই মূল্য নিজে কমবে। মাস শেষে","হিসেবে লাভ-ক্ষতিতে যাবে, বই মূল্য নিজে কমবে। মাস শেষে","will be recorded in profit and loss, and the book value will reduce automatically. At the end of the month"],
["হোল্ড","হোল্ড","Hold"],
["১২ মাস","১২ মাস","12 months"],
["১৪ দিন","১৪ দিন","14 days"],
["১৪ দিনের","১৪ দিনের","14-day"],
["২৪ মাস","২৪ মাস","24 months"],
["৩০ দিন","৩০ দিন","30 days"],
["৩০ দিনের","৩০ দিনের","30-day"],
["৬ মাস","৬ মাস","6 months"],
["৬০ দিন","৬০ দিন","60 days"],
["৭ দিন","৭ দিন","7 days"],
["৭ দিনের","৭ দিনের","7-day"],
["৳1","৳1","৳1"],
["৳1 নোটের সংখ্যা","৳1 নোটের সংখ্যা","Number of ৳1 notes"],
["৳10","৳10","৳10"],
["৳10 নোটের সংখ্যা","৳10 নোটের সংখ্যা","Number of ৳10 notes"],
["৳100","৳100","৳100"],
["৳100 নোটের সংখ্যা","৳100 নোটের সংখ্যা","Number of ৳100 notes"],
["৳1000","৳1000","৳1000"],
["৳1000 নোটের সংখ্যা","৳1000 নোটের সংখ্যা","Number of ৳1000 notes"],
["৳2","৳2","৳2"],
["৳2 নোটের সংখ্যা","৳2 নোটের সংখ্যা","Number of ৳2 notes"],
["৳20","৳20","৳20"],
["৳20 নোটের সংখ্যা","৳20 নোটের সংখ্যা","Number of ৳20 notes"],
["৳200","৳200","৳200"],
["৳200 নোটের সংখ্যা","৳200 নোটের সংখ্যা","Number of ৳200 notes"],
["৳5","৳5","৳5"],
["৳5 নোটের সংখ্যা","৳5 নোটের সংখ্যা","Number of ৳5 notes"],
["৳50","৳50","৳50"],
["৳50 নোটের সংখ্যা","৳50 নোটের সংখ্যা","Number of ৳50 notes"],
["৳500","৳500","৳500"],
["৳500 নোটের সংখ্যা","৳500 নোটের সংখ্যা","Number of ৳500 notes"],
["— cost বাধ্যতামূলক, বাকিগুলো ঐচ্ছিক।","— খরচ বাধ্যতামূলক, বাকিগুলো ঐচ্ছিক।","— cost is required, the rest are optional."],
["— বছরে নিলে ২ মাস ফ্রি (১০ মাসের দাম)। এখন এটা demo/preview: enforcement বন্ধ থাকলে কোনো ফিচার আটকাবে না; server/database এলে এই একই প্ল্যান-তথ্য দিয়ে login, bKash/Nagad পেমেন্ট ও আসল gating চালু হবে, frontend বদলাতে হবে না।","— বছরে নিলে ২ মাস ফ্রি (১০ মাসের দাম)। এখন এটা ডেমো/প্রিভিউ: প্রয়োগ বন্ধ থাকলে কোনো ফিচার আটকাবে না; সার্ভার/ডেটাবেস এলে এই একই প্ল্যান-তথ্য দিয়ে লগইন, bKash/Nagad পেমেন্ট ও আসল গেটিং চালু হবে, ফ্রন্টএন্ড বদলাতে হবে না।","— 2 months free on yearly billing (price of 10 months). For now this is a demo/preview: while enforcement is off, no feature will be blocked; when the server/database arrives, login, bKash/Nagad payment and real gating will be enabled using this same plan data, with no need to change the frontend."],
["↩️ Supplier return / Debit note — সাপ্লায়ারকে মাল ফেরত","↩️ সাপ্লায়ার ফেরত / ডেবিট নোট — সাপ্লায়ারকে মাল ফেরত","↩️ Supplier return / Debit note — return goods to the supplier"],
["↩️ ফেরত সেভ করুন","↩️ ফেরত সেভ করুন","↩️ Save return"],
["⏰ বাকি বয়স ও Reminder / Baki Aging","⏰ বাকি বয়স ও স্মরণ / বাকির বয়স","⏰ Credit Age & Reminder / Credit Aging"],
["⏸ Hold নাম / Name","⏸ হোল্ডের নাম / নাম","⏸ Hold name / Name"],
["● Online","● অনলাইন","● Online"],
["⚖️ Balance Sheet CSV","⚖️ ব্যালান্স শিট CSV","⚖️ Balance Sheet CSV"],
["⚠ EFD / Mushak compliance: the A4 print is Mushak 6.3-","⚠ EFD / Mushak মানা: এ৪ ছাপাটি Mushak ৬.৩-","⚠ EFD / Mushak compliance: the A4 print is Mushak 6.3-"],
["⚠️ At-risk","⚠️ ঝুঁকিতে","⚠️ At-risk"],
["⚠️ At-risk (৩+ বার কিনে ৬০+ দিন আসেননি)/💤 Dormant (৯০+ দিন)","⚠️ ঝুঁকিতে (৩+ বার কিনে ৬০+ দিন আসেননি)/💤 নিষ্ক্রিয় (৯০+ দিন)","⚠️ At-risk (bought 3+ times but not visited in 60+ days)/💤 Dormant (90+ days)"],
["✅ Apply করুন","✅ প্রয়োগ করুন","✅ Apply"],
["✅ মিলিয়ে দেখুন / Reconcile","✅ মিলিয়ে দেখুন","✅ Reconcile"],
["⬆ Backup restore…","⬆ ব্যাকআপ ফেরত আনুন…","⬆ Backup restore…"],
["⬆ দিয়েছি (সাপ্লায়ার)","⬆ দিয়েছি (সাপ্লায়ার)","⬆ Paid out (supplier)"],
["⬇ ABC / Dead-stock CSV","⬇ এবিসি / মৃত-স্টক CSV","⬇ ABC / Dead-stock CSV"],
["⬇ Account CSV","⬇ অ্যাকাউন্ট CSV","⬇ Account CSV"],
["⬇ Advance CSV","⬇ অগ্রিম CSV","⬇ Advance CSV"],
["⬇ Asset CSV","⬇ সম্পদ CSV","⬇ Asset CSV"],
["⬇ Backup export (JSON)","⬇ ব্যাকআপ এক্সপোর্ট (JSON)","⬇ Backup export (JSON)"],
["⬇ Branch CSV","⬇ শাখা CSV","⬇ Branch CSV"],
["⬇ Cashier CSV","⬇ ক্যাশিয়ার CSV","⬇ Cashier CSV"],
["⬇ Cheque CSV","⬇ চেক CSV","⬇ Cheque CSV"],
["⬇ Day-closing CSV","⬇ দিন-বন্ধ CSV","⬇ Day-closing CSV"],
["⬇ Debit note CSV","⬇ ডেবিট নোট CSV","⬇ Debit note CSV"],
["⬇ Heatmap CSV","⬇ হিটম্যাপ CSV","⬇ Heatmap CSV"],
["⬇ Payroll CSV","⬇ বেতন CSV","⬇ Payroll CSV"],
["⬇ Plan CSV","⬇ প্ল্যান CSV","⬇ Plan CSV"],
["⬇ Price history CSV","⬇ দামের ইতিহাস CSV","⬇ Price history CSV"],
["⬇ Profit & Loss CSV","⬇ লাভ ও ক্ষতি CSV","⬇ Profit & Loss CSV"],
["⬇ Template CSV","⬇ টেমপ্লেট CSV","⬇ Template CSV"],
["⬇ Top Customers CSV","⬇ সেরা কাস্টমার CSV","⬇ Top Customers CSV"],
["⬇ Txn CSV","⬇ লেনদেন CSV","⬇ Txn CSV"],
["⬇ গিফট কার্ড CSV","⬇ গিফট কার্ড CSV","⬇ Gift card CSV"],
["⬇ পেয়েছি (কাস্টমার)","⬇ পেয়েছি (কাস্টমার)","⬇ Received (customer)"],
["⬇ বাকি Aging CSV","⬇ বাকির বয়স CSV","⬇ Credit Aging CSV"],
["⭐ Loyal","⭐ অনুগত","⭐ Loyal"],
["⭐ Loyalty earn (pts / ৳100)","⭐ লয়্যালটি আয় (পয়েন্ট / ৳১০০)","⭐ Loyalty earn (pts / ৳100)"],
["⭐ Loyalty points redeem","⭐ লয়্যালটি পয়েন্ট খরচ","⭐ Loyalty points redeem"],
["🆕 New","🆕 নতুন","🆕 New"],
["🌙 দিন বন্ধ করুন / Close day","🌙 দিন বন্ধ করুন","🌙 Close day"],
["🌙 দিন শেষের হিসাব বন্ধ / Day-End Closing","🌙 দিন শেষের হিসাব বন্ধ","🌙 Day-End Closing"],
["🎁 কার্ড ইস্যু করুন","🎁 কার্ড ইস্যু করুন","🎁 Issue card"],
["🎁 গিফট কার্ড Code","🎁 গিফট কার্ড কোড","🎁 Gift card code"],
["🎁 গিফট কার্ড ও স্টোর ক্রেডিট / Gift Cards","🎁 গিফট কার্ড ও স্টোর ক্রেডিট","🎁 Gift Cards & Store Credit"],
["🎁 গিফট কার্ড থেকে ৳","🎁 গিফট কার্ড থেকে ৳","🎁 From gift card ৳"],
["🎟 Coupons / প্রমোশন কুপন","🎟 প্রমোশন কুপন","🎟 Coupons"],
["🎟 কুপন কোড / Coupon","🎟 কুপন কোড","🎟 Coupon code"],
["🏆 Champion","🏆 চ্যাম্পিয়ন","🏆 Champion"],
["🏆 Champion/⭐ Loyal","🏆 চ্যাম্পিয়ন/⭐ অনুগত","🏆 Champion/⭐ Loyal"],
["🏆 সেরা কাস্টমার ও কেনাকাটার ইতিহাস / Top Customers & Purchase History","🏆 সেরা কাস্টমার ও কেনাকাটার ইতিহাস","🏆 Top Customers & Purchase History"],
["🏦 অ্যাকাউন্ট যোগ করুন","🏦 অ্যাকাউন্ট যোগ করুন","🏦 Add account"],
["🏦 চেক রেজিস্টার / Cheque Register (PDC)","🏦 চেক রেজিস্টার (PDC)","🏦 Cheque Register (PDC)"],
["🏦 চেক লিখুন / Save cheque","🏦 চেক লিখুন","🏦 Save cheque"],
["🏦 ব্যাংক ও মোবাইল ব্যাংকিং / Bank & MFS Accounts","🏦 ব্যাংক ও মোবাইল ব্যাংকিং","🏦 Bank & MFS Accounts"],
["🏦 লিখুন / Save","🏦 লিখুন","🏦 Save"],
["🏪 শাখা তুলনা — থেকে / Branch from","🏪 শাখা তুলনা — থেকে","🏪 Branch comparison — from"],
["🏷 Barcode Label Print — বারকোড লেবেল ছাপান","🏷 বারকোড লেবেল ছাপান","🏷 Barcode Label Print"],
["🏷️ Product Profitability CSV","🏷️ পণ্যের লাভজনকতা CSV","🏷️ Product Profitability CSV"],
["🏷️ Supplier price list import — সাপ্লায়ারের নতুন দামের তালিকা (CSV)","🏷️ সাপ্লায়ারের নতুন দামের তালিকা ইমপোর্ট (CSV)","🏷️ Supplier price list import (CSV)"],
["🐢 শুধু Slow","🐢 শুধু ধীর","🐢 Slow only"],
["👁 Preview দেখুন","👁 প্রিভিউ দেখুন","👁 View preview"],
["👥 ক্যাশিয়ার রিপোর্ট — থেকে / Staff from","👥 ক্যাশিয়ার রিপোর্ট — থেকে","👥 Cashier report — from"],
["👥 বেতন ও অগ্রিম / Payroll & Staff Advance","👥 বেতন ও অগ্রিম","👥 Payroll & Staff Advance"],
["👥 বেতন দিন / Pay salary","👥 বেতন দিন","👥 Pay salary"],
["💎 মেম্বারশিপ প্ল্যান / Membership plan","💎 মেম্বারশিপ প্ল্যান","💎 Membership plan"],
["💤 Dormant","💤 নিষ্ক্রিয়","💤 Dormant"],
["💧 Cash Flow CSV","💧 নগদ প্রবাহ CSV","💧 Cash Flow CSV"],
["💲 দাম বদল ও ইতিহাস — Price Control","💲 দাম বদল ও ইতিহাস — দাম নিয়ন্ত্রণ","💲 Price changes and history — Price Control"],
["💲 দাম বদল সেভ করুন","💲 দাম বদল সেভ করুন","💲 Save price change"],
["💵 নোট অনুযায়ী গুনুন / Count by denomination","💵 নোট অনুযায়ী গুনুন","💵 Count by denomination"],
["💸 Supplier payment — সাপ্লায়ারের বাকি পরিশোধ","💸 সাপ্লায়ারের বাকি পরিশোধ","💸 Supplier payment — pay supplier dues"],
["💸 অগ্রিম লিখুন / Save advance","💸 অগ্রিম লিখুন","💸 Save advance"],
["📊 ABC সময় / Window","📊 এবিসি সময়","📊 ABC Window"],
["📒 Day-book CSV","📒 দিনের খাতা CSV","📒 Day-book CSV"],
["📚 Mushak 6.1/6.2 Register CSV","📚 Mushak ৬.১/৬.২ রেজিস্টার CSV","📚 Mushak 6.1/6.2 Register CSV"],
["📦 Purchase Order (PO) — অর্ডার আগে, স্টক আসবে গ্রহণের সময়","📦 ক্রয় অর্ডার (PO) — অর্ডার আগে, স্টক আসবে গ্রহণের সময়","📦 Purchase Order (PO) — order first, stock arrives on receipt"],
["🔁 Recurring যোগ করুন","🔁 পুনরাবৃত্তি যোগ করুন","🔁 Add recurring"],
["🔁 Reorder Plan — বিক্রির গতি দেখে অর্ডার সাজেশন","🔁 পুনঃঅর্ডার প্ল্যান — বিক্রির গতি দেখে অর্ডার সাজেশন","🔁 Reorder Plan — order suggestions based on sales pace"],
["🔁 Reorder Settings — পণ্যের supplier ও অর্ডার সেটিং","🔁 পুনঃঅর্ডার সেটিংস — পণ্যের সাপ্লায়ার ও অর্ডার সেটিং","🔁 Reorder Settings — product supplier and order settings"],
["🔎 Held cart খুঁজুন","🔎 ধরে রাখা কার্ট খুঁজুন","🔎 Search held carts"],
["🔒 Lock","🔒 লক","🔒 Lock"],
["🔒 Lock / লক করুন","🔒 লক করুন","🔒 Lock"],
["🔒 Staff Login / কর্মী লগইন","🔒 কর্মী লগইন","🔒 Staff Login"],
["🔥 বিক্রির ভিড় — থেকে / Heatmap from","🔥 বিক্রির ভিড় — থেকে","🔥 Sales heatmap — from"],
["🔴 Blocker override (manager PIN লাগবে)","🔴 বাধা অতিক্রম (ম্যানেজারের PIN লাগবে)","🔴 Blocker override (manager PIN required)"],
["🕘 History","🕘 ইতিহাস","🕘 History"],
["🖨 Label Print","🖨 লেবেল ছাপান","🖨 Label Print"],
["🗄️ এই মাসের অবচয় বসান / Post depreciation","🗄️ এই মাসের অবচয় বসান","🗄️ Post depreciation"],
["🗄️ সম্পদ ও অবচয় / Fixed Assets & Depreciation","🗄️ সম্পদ ও অবচয়","🗄️ Fixed Assets & Depreciation"],
["🗄️ সম্পদ যোগ করুন","🗄️ সম্পদ যোগ করুন","🗄️ Add asset"],
["🟠 সতর্কতাগুলো দেখেছি / Warnings seen","🟠 সতর্কতাগুলো দেখেছি","🟠 Warnings seen"],
["🧊 শুধু Dead","🧊 শুধু মৃত","🧊 Dead only"],
["🧮 Stock Count & Write-off — স্টক গণনা ও বাদ দেওয়া","🧮 স্টক গণনা ও বাদ দেওয়া","🧮 Stock Count & Write-off"],
["🧮 লাভ-ক্ষতি — থেকে / P&L from","🧮 লাভ-ক্ষতি — থেকে","🧮 Profit & loss — from"],
["🧾 Statement","🧾 বিবরণী","🧾 Statement"],
["🧾 Statement: তারিখ বেছে (খালি = শুরু থেকে আজ) সাপ্লায়ারের পাশে চাপুন — ক্রয় বাকি, পরিশোধ আর মোট পাওনা A4-তে ছাপা হবে, CSV-ও হবে।","🧾 বিবরণী: তারিখ বেছে (খালি = শুরু থেকে আজ) সাপ্লায়ারের পাশে চাপুন — ক্রয় বাকি, পরিশোধ আর মোট পাওনা এ৪-তে ছাপা হবে, CSV-ও হবে।","🧾 Statement: choose a date (blank = from the start to today) and tap beside a supplier — purchase dues, payments and total receivable will print on A4, and a CSV will be made too."],
["🧾 খরচ লিখুন / Save expense","🧾 খরচ লিখুন","🧾 Save expense"],
["🧾 খরচের খাত / Expenses — ভাড়া, বেতন, বিল","🧾 খরচের খাত — ভাড়া, বেতন, বিল","🧾 Expenses — rent, salary, bills"],
["🧾 বাকি বিবরণী / Customer Statement","🧾 বাকি বিবরণী","🧾 Customer Statement"],
["🩺 Financial Ratios CSV","🩺 আর্থিক অনুপাত CSV","🩺 Financial Ratios CSV"],
["Cart empty — tap a product or scan barcode.","কার্ট খালি — পণ্যে চাপ দিন বা বারকোড স্ক্যান করুন।","Cart empty — tap a product or scan a barcode."],
["No products found","কোনো পণ্য পাওয়া যায়নি","No products found"],
["সব","সব","All"],
["Settings saved","সেটিংস সংরক্ষিত হয়েছে","Settings saved"],
["Wrong PIN — action cancelled","ভুল PIN — কাজ বাতিল হয়েছে","Wrong PIN — action cancelled"]
,
["Add expense","খরচ যোগ করুন","Add expense"]
,
["FEFO first","FEFO আগে","FEFO first"],
["🏷 Label","🏷 লেবেল","🏷 Label"],
["unit cost","একক খরচ","unit cost"],
["No supplier payments yet.","এখনো সাপ্লায়ারকে কোনো পেমেন্ট দেওয়া হয়নি।","No supplier payments yet."],
["All statuses","সব অবস্থা","All statuses"],
["Paid","পরিশোধিত","Paid"],
["Partial — baki due","আংশিক — বাকি আছে","Partial — baki due"],
["Full baki","পুরো বাকি","Full baki"],
["Invoices","ইনভয়েস","Invoices"],
["matching filters","ফিল্টারে মিলেছে","matching filters"],
["Received / Baki due","পেয়েছি / বাকি","Received / Baki due"],
["Invoice","ইনভয়েস","Invoice"],
["Items","পণ্য","Items"],
["Paid / Baki","পরিশোধ / বাকি","Paid / Baki"],
["Actions","কাজ","Actions"],
["No sales match — make one from the POS screen first.","কোনো বিক্রি মেলেনি — আগে POS পর্দা থেকে বিক্রি করুন।","No sales match — make one from the POS screen first."],
["cash","নগদ","cash"],
["Void (PIN)","বাতিল (PIN)","Void (PIN)"],
["💬 WhatsApp reminder","💬 WhatsApp মনে করানো","💬 WhatsApp reminder"],
["📋 SMS copy","📋 SMS কপি","📋 SMS copy"],
["Receive","গ্রহণ করুন","Receive"],
["Backup","ব্যাকআপ","Backup"],
["Gift cards issued (liability)","দেওয়া গিফট কার্ড (দায়)","Gift cards issued (liability)"],
["Gross margin","মোট লাভের হার","Gross margin"],
["Net margin","নিট লাভের হার","Net margin"],
["Expense ratio","খরচের অনুপাত","Expense ratio"],
["Current ratio","চলতি অনুপাত","Current ratio"],
["Quick ratio","দ্রুত অনুপাত","Quick ratio"],
["Cash ratio","নগদ অনুপাত","Cash ratio"],
["Debt ratio","ঋণের অনুপাত","Debt ratio"],
["Receivable (baki) days","বাকি আদায়ের দিন","Receivable (baki) days"],
["Payable days","দেনা শোধের দিন","Payable days"],
["Cash conversion cycle","নগদ রূপান্তর চক্র","Cash conversion cycle"],
["Operating cash margin","পরিচালন নগদ হার","Operating cash margin"],
["Cash conversion of profit","লাভের নগদ রূপান্তর","Cash conversion of profit"],
["Class","শ্রেণি","Class"],
["Share","অংশ","Share"],
["🧊 Dead","🧊 মৃত স্টক","🧊 Dead"],
["Sales by payment","পেমেন্ট অনুযায়ী বিক্রি","Sales by payment"],
["No sales yet — make a sale in POS.","এখনো বিক্রি নেই — POS থেকে বিক্রি করুন।","No sales yet — make a sale in POS."],
["Sales by category","ক্যাটাগরি অনুযায়ী বিক্রি","Sales by category"],
["Profit (demo estimate)","লাভ (ডেমো আনুমানিক)","Profit (demo estimate)"],
["Baki ageing","বাকির বয়স","Baki ageing"],
["Balance","ব্যালান্স","Balance"],
["Age","বয়স","Age"],
["Bucket","ভাগ","Bucket"],
["Code","কোড","Code"],
["Offer","অফার","Offer"],
["Min bill","সর্বনিম্ন বিল","Min bill"],
["Used","ব্যবহৃত","Used"],
["Given","দেওয়া হয়েছে","Given"],
["Audit log","অডিট লগ","Audit log"],
["Reset PIN","PIN রিসেট","Reset PIN"],
["Deactivate","নিষ্ক্রিয় করুন","Deactivate"],
["owner","মালিক","owner"],
["manager","ম্যানেজার","manager"],
["cashier","ক্যাশিয়ার","cashier"],
["Closed","বন্ধ","Closed"],
["Expected cash in drawer now:","এখন ড্রয়ারে প্রত্যাশিত নগদ:","Expected cash in drawer now:"],
["No sync conflicts.","কোনো সিঙ্ক দ্বন্দ্ব নেই।","No sync conflicts."],
["Owner / মালিক · owner","মালিক · মালিক","Owner · owner"],
["Supplier বাছুন","সাপ্লায়ার বাছুন","Select supplier"],
["Supplier (reorder-এর জন্য)","সাপ্লায়ার (আবার অর্ডারের জন্য)","Supplier (for reorder)"],
["VATসহ","VATসহ","incl. VAT"],
["0/দিন","০/দিন","0/day"],
["🟠 কম / Low","🟠 কম","🟠 Low"],
["⚪ বিক্রি নেই / Dead","⚪ বিক্রি নেই","⚪ Dead"],
["🟢 ঠিক আছে / OK","🟢 ঠিক আছে","🟢 OK"]
,
["চাল ও ডাল","চাল ও ডাল","Rice & Lentils"],
["তেল ও মসলা","তেল ও মসলা","Oil & Spices"],
["দুধ ও ডিম","দুধ ও ডিম","Milk & Eggs"],
["স্ন্যাকস","স্ন্যাকস","Snacks"],
["পানীয়","পানীয়","Beverages"],
["পরিষ্কার","পরিষ্কার","Cleaning"],
["ব্যক্তিগত যত্ন","ব্যক্তিগত যত্ন","Personal Care"],
["হিমায়িত","হিমায়িত","Frozen"],
["Supplier (reorder-এর জন্য)","সরবরাহকারী (আবার অর্ডারের জন্য)","Supplier (for reorder)"],
["ঢাকা হোলসেল ট্রেডার্স","ঢাকা হোলসেল ট্রেডার্স","Dhaka Wholesale Traders"],
["মিরপুর ডিস্ট্রিবিউশন","মিরপুর ডিস্ট্রিবিউশন","Mirpur Distribution"],
["Supplier বাছুন","সরবরাহকারী বাছুন","Select supplier"],
["Reason বেছে দিন / Reason *","কারণ বেছে দিন / কারণ *","Choose a reason / Reason *"],
["Supplierের দাম বদলেছে / Supplier cost changed","সরবরাহকারীর দাম বদলেছে","Supplier cost changed"],
["বাজারদর বদলেছে / Market price changed","বাজারদর বদলেছে","Market price changed"],
["অফার / প্রমোশন / Promotion","অফার / প্রমোশন","Promotion"],
["Stock ছাড় (clearance) / Clearance","মজুদ ছাড় (ছাড়ে বিক্রি)","Clearance"],
["ভুল দাম ঠিক করা / Price correction","ভুল দাম ঠিক করা","Price correction"],
["এখন: দাম","এখন: দাম","Now: price"],
["/টি · cost ৳420.00 · wholesale ৳470.00 · margin","/টি · খরচ ৳420.00 · পাইকারি ৳470.00 · লাভের হার","/pc · cost ৳420.00 · wholesale ৳470.00 · margin"],
["সব category / All","সব শ্রেণি","All categories"],
["Bulk: category বেছে % বসালে preview দেখাবে — apply না করা to কোনো দাম বদলাবে না।","একসঙ্গে: শ্রেণি বেছে % বসালে আগাম ফল দেখাবে — প্রয়োগ না করা পর্যন্ত কোনো দাম বদলাবে না।","Bulk: choose a category and enter % to see a preview — no price will change until you apply."],
["এখনো কোনো দাম বদলের record নেই — দাম বদলালে Reasonসহ এখানে ইতিহাস থাকবে।","এখনো কোনো দাম বদলের নথি নেই — দাম বদলালে কারণসহ এখানে ইতিহাস থাকবে।","No price-change records yet — when a price changes, its history with the reason will appear here."],
["সিস্টেমে Stock: 48 pcs · cost ৳420.00/টি · Stockের মূল্য ৳20,160.00 · বাদ দিলে FEFO (আগের Expiryের batch) From কমবে","সিস্টেমে মজুদ: 48 pcs · খরচ ৳420.00/টি · মজুদের মূল্য ৳20,160.00 · বাদ দিলে FEFO (আগের মেয়াদ শেষের ব্যাচ) থেকে কমবে","Stock in system: 48 pcs · cost ৳420.00/pc · stock value ৳20,160.00 · if removed, it will be deducted from FEFO (earliest-expiry batch)"],
["এই মাসে: write-off 0 pcs · ক্ষতি ৳0.00 (write-off ৳0.00 + গণনায় কম ৳0.00) · গণনায় বেশি ৳0.00 · মিলেছে 0 pcs গণনা · মোট 0 pcs adjustment","এই মাসে: বাতিল 0 pcs · ক্ষতি ৳0.00 (বাতিল ৳0.00 + গণনায় কম ৳0.00) · গণনায় বেশি ৳0.00 · মিলেছে 0 pcs গণনা · মোট 0 pcs সমন্বয়","This month: write-off 0 pcs · loss ৳0.00 (write-off ৳0.00 + count shortage ৳0.00) · count surplus ৳0.00 · matched 0 pcs counted · total 0 pcs adjustment"],
["এখনো কোনো stock count / write-off হয়নি","এখনো কোনো মজুদ গণনা / বাতিল হয়নি","No stock count / write-off yet"],
["Queue খালি — উপরে Product বেছে “Queue-তে যোগ করুন”, অথবা সরাসরি Print চাপলে বেছে নেওয়া Productের label ছাপা হবে।","সারি খালি — উপরে পণ্য বেছে “সারিতে যোগ করুন”, অথবা সরাসরি ছাপুন চাপলে বেছে নেওয়া পণ্যের লেবেল ছাপা হবে।","Queue empty — select a product above and choose “Add to queue”, or press Print directly to print the selected product's label."],
["আপনার branch: MAIN · পথে আছে (in transit): 0 pcs transfer","আপনার শাখা: MAIN · পথে আছে: 0 pcs স্থানান্তর","Your branch: MAIN · in transit: 0 pcs transfer"],
["এখনো কোনো branch transfer হয়নি","এখনো কোনো শাখা স্থানান্তর হয়নি","No branch transfer yet"],
["ঢাকা হোলসেল ট্রেডার্স (due ৳24,500.00)","ঢাকা হোলসেল ট্রেডার্স (বাকি ৳24,500.00)","Dhaka Wholesale Traders (due ৳24,500.00)"],
["মিরপুর ডিস্ট্রিবিউশন (due ৳8,200.00)","মিরপুর ডিস্ট্রিবিউশন (বাকি ৳8,200.00)","Mirpur Distribution (due ৳8,200.00)"],
["VATসহ","VATসহ","Including VAT"],
["ধরুন (Supplierকে যা দেবেন)। Qty ও দাম বসালে input VAT এখানে দেখাবে। Supplierের invoice/challan নম্বর দিলে প্রমাণ হিসেবে থাকবে।","ধরুন (সরবরাহকারীকে যা দেবেন)। পরিমাণ ও দাম বসালে আগত VAT এখানে দেখাবে। সরবরাহকারীর চালান নম্বর দিলে প্রমাণ হিসেবে থাকবে।","Assume (what you will pay the supplier). Enter quantity and price and input VAT will show here. If you give the supplier's invoice/challan number, it will remain as proof."],
["Productে অর্ডার দরকার · Estimated expense","পণ্যে অর্ডার দরকার · আনুমানিক খরচ","Products need ordering · Estimated expense"],
["· 2 supplier · 0 জরুরি/শেষ · 23 dead/বেশি Stock","· 2 সরবরাহকারী · 0 জরুরি/শেষ · 23 মৃত/বেশি মজুদ","· 2 suppliers · 0 urgent/out · 23 dead/excess stock"],
["· 2 Product · আনুমানিক ৳9,822.00","· 2 পণ্য · আনুমানিক ৳9,822.00","· 2 products · estimated ৳9,822.00"],
["এই supplier-এর PO তৈরি করুন","এই সরবরাহকারীর PO তৈরি করুন","Create PO for this supplier"],
["· 3 Product · আনুমানিক ৳2,490.00","· 3 পণ্য · আনুমানিক ৳2,490.00","· 3 products · estimated ৳2,490.00"],
["🟠 কম / Low","🟠 কম","🟠 Low"],
["0/দিন","0/দিন","0/day"],
["⚪ বিক্রি নেই / Dead","⚪ বিক্রি নেই","⚪ No sales / Dead"],
["🟢 ঠিক আছে / OK","🟢 ঠিক আছে","🟢 OK"],
["ক্ষতিগ্রস্ত / ভাঙা / Damaged","ক্ষতিগ্রস্ত / ভাঙা","Damaged"],
["ভুল Product এসেছে / Wrong item","ভুল পণ্য এসেছে","Wrong item"],
["কম ডেলিভারি / Short delivery","কম ডেলিভারি","Short delivery"],
["মান খারাপ / Poor quality","মান খারাপ","Poor quality"],
["এখনো কোনো supplier return নেই — নষ্ট/Expiry/ভুল মাল Return দিলে এখানে debit note হবে।","এখনো কোনো সরবরাহকারী ফেরত নেই — নষ্ট/মেয়াদ শেষ/ভুল মাল ফেরত দিলে এখানে ডেবিট নোট হবে।","No supplier returns yet — returning damaged/expired/wrong goods will create a debit note here."],
["Supplier বাছুন / Select supplier","সরবরাহকারী বাছুন","Select supplier"],
["এখনো Purchase নেই — উপরে supplier ও Product বেছে প্রথম Purchase Save reorder settings।","এখনো কেনাকাটা নেই — উপরে সরবরাহকারী ও পণ্য বেছে প্রথম কেনাকাটা সংরক্ষণ করুন, আবার অর্ডারের সেটিংস ঠিক করুন।","No purchases yet — select a supplier and product above, save the first purchase and set reorder settings."],
["মোট Due ৳5,430.00","মোট বাকি ৳5,430.00","Total due ৳5,430.00"],
["· 3 জন Customer","· 3 জন ক্রেতা","· 3 customers"],
["০–7 days: ৳2,230.00","০–7 দিন: ৳2,230.00","0–7 days: ৳2,230.00"],
["৮–30 days: ৳3,200.00","৮–30 দিন: ৳3,200.00","8–30 days: ৳3,200.00"],
["৩১–60 days: ৳0.00","৩১–60 দিন: ৳0.00","31–60 days: ৳0.00"],
["৬১–৯০ দিন: ৳0.00","৬১–৯০ দিন: ৳0.00","61–90 days: ৳0.00"],
["৯০+ দিন: ৳0.00","৯০+ দিন: ৳0.00","90+ days: ৳0.00"],
["Date জানা নেই: ৳0.00","তারিখ জানা নেই: ৳0.00","Date unknown: ৳0.00"],
["WhatsApp বাটন শুধু বার্তা সাজিয়ে WhatsApp খোলে — পাঠানো আপনার হাতে। SMS লেখা copy হয়। ৩ দিনের মধ্যে আবার reminder দিলে সতর্কবার্তা দেখাবে।","WhatsApp বাটন শুধু বার্তা সাজিয়ে WhatsApp খোলে — পাঠানো আপনার হাতে। খুদে বার্তার লেখা নকল হয়। ৩ দিনের মধ্যে আবার মনে করালে সতর্কবার্তা দেখাবে।","The WhatsApp button only prepares the message and opens WhatsApp — sending is up to you. The SMS text is copied. Reminding again within 3 days will show a warning."],
["এই সময়ে মোট","এই সময়ে মোট","Total in this period"],
["(0 invoice, Return বাদে) · নাম-করা Customer ৳0.00 (0/4 জন কিনেছেন) · walk-in ৳0.00","(0 চালান, ফেরত বাদে) · নাম-করা ক্রেতা ৳0.00 (0/4 জন কিনেছেন) · সরাসরি আসা ক্রেতা ৳0.00","(0 invoices, excluding returns) · named customers ৳0.00 (0/4 bought) · walk-in ৳0.00"],
["খরচ (Return বাদে)","খরচ (ফেরত বাদে)","Expense (excluding returns)"],
["শেষ Purchases","শেষ কেনাকাটা","Last purchases"],
["প্রিয় Product","প্রিয় পণ্য","Favourite product"],
["রহিম উদ্দিন","রহিম উদ্দিন","Rahim Uddin"],
["0 দিন","0 দিন","0 days"],
["0% · গড় ৳0.00","0% · গড় ৳0.00","0% · average ৳0.00"],
["0% Dueতে","0% বাকিতে","0% on due"],
["এখন Due ৳1,450.00","এখন বাকি ৳1,450.00","Due now ৳1,450.00"],
["ফাতেমা বেগম","ফাতেমা বেগম","Fatema Begum"],
["এখন Due ৳3,200.00","এখন বাকি ৳3,200.00","Due now ৳3,200.00"],
["করিম শেখ","করিম শেখ","Karim Sheikh"],
["নুসরাত জাহান","নুসরাত জাহান","Nusrat Jahan"],
["এখন Due ৳780.00","এখন বাকি ৳780.00","Due now ৳780.00"],
["চালু Cardে মোট দায়","চালু কার্ডে মোট দায়","Total liability on active cards"],
["(1 pcs Card) · মোট ইস্যু ৳1,000.00 · ব্যবহৃত ৳350.00","(1 pcs কার্ড) · মোট ইস্যু ৳1,000.00 · ব্যবহৃত ৳350.00","(1 pcs card) · total issued ৳1,000.00 · used ৳350.00"],
["Demo card — checkout-এ code বসিয়ে test করুন","ডেমো কার্ড — বিলের সময় কোড বসিয়ে পরীক্ষা করুন","Demo card — enter the code at checkout to test"],
["🟡 আংশিক Due","🟡 আংশিক বাকি","🟡 Partial due"],
["🖨 ছাপুন","🖨 ছাপুন","🖨 Print"],
["সবচেয়ে পুরোনো Due 6 দিনের","সবচেয়ে পুরোনো বাকি 6 দিনের","Oldest due is 6 days old"],
["এখনো কোনো পরিশোধ নেই","এখনো কোনো পরিশোধ নেই","No payments yet"],
["বার্তা দেখুন","বার্তা দেখুন","View message"],
["আসসালামু আলাইকুম রহিম উদ্দিন, Al-Madina Super Shop From মনে করিয়ে দিচ্ছি — আপনার বর্তমান Due ৳1,450.00। সবচেয়ে পুরোনো Dueটি 6 দিনের (2026-12-20)। সুবিধামতো সময়ে দোকানে এসে অথবা bKash/Nagad-এ পরিশোধ করলে কৃতজ্ঞ থাকব। হিসাব নিয়ে কোনো প্রশ্ন বা ভুল মনে হলে জানাবেন, বিবরণী দেখিয়ে দেব। ধন্যবাদ।","আসসালামু আলাইকুম রহিম উদ্দিন, Al-Madina Super Shop থেকে মনে করিয়ে দিচ্ছি — আপনার বর্তমান বাকি ৳1,450.00। সবচেয়ে পুরোনো বাকিটি 6 দিনের (2026-12-20)। সুবিধামতো সময়ে দোকানে এসে অথবা bKash/Nagad-এ পরিশোধ করলে কৃতজ্ঞ থাকব। হিসাব নিয়ে কোনো প্রশ্ন বা ভুল মনে হলে জানাবেন, বিবরণী দেখিয়ে দেব। ধন্যবাদ।","Assalamu alaikum Rahim Uddin, a reminder from Al-Madina Super Shop — your current due is ৳1,450.00. The oldest due is 6 days old (2026-12-20). I would be grateful if you could pay at a convenient time at the shop or via bKash/Nagad. If you have any question about the account or think there is a mistake, please let me know and I will show the details. Thank you."],
["সবচেয়ে পুরোনো Due 12 দিনের","সবচেয়ে পুরোনো বাকি 12 দিনের","Oldest due is 12 days old"],
["আসসালামু আলাইকুম ফাতেমা বেগম, Al-Madina Super Shop From মনে করিয়ে দিচ্ছি — আপনার বর্তমান Due ৳3,200.00। সবচেয়ে পুরোনো Dueটি 12 দিনের (2026-12-14)। সুবিধামতো সময়ে দোকানে এসে অথবা bKash/Nagad-এ পরিশোধ করলে কৃতজ্ঞ থাকব। হিসাব নিয়ে কোনো প্রশ্ন বা ভুল মনে হলে জানাবেন, বিবরণী দেখিয়ে দেব। ধন্যবাদ।","আসসালামু আলাইকুম ফাতেমা বেগম, Al-Madina Super Shop থেকে মনে করিয়ে দিচ্ছি — আপনার বর্তমান বাকি ৳3,200.00। সবচেয়ে পুরোনো বাকিটি 12 দিনের (2026-12-14)। সুবিধামতো সময়ে দোকানে এসে অথবা bKash/Nagad-এ পরিশোধ করলে কৃতজ্ঞ থাকব। হিসাব নিয়ে কোনো প্রশ্ন বা ভুল মনে হলে জানাবেন, বিবরণী দেখিয়ে দেব। ধন্যবাদ।","Assalamu alaikum Fatema Begum, a reminder from Al-Madina Super Shop — your current due is ৳3,200.00. The oldest due is 12 days old (2026-12-14). I would be grateful if you could pay at a convenient time at the shop or via bKash/Nagad. If you have any question about the account or think there is a mistake, please let me know and I will show the details. Thank you."],
["সবচেয়ে পুরোনো Due 3 দিনের","সবচেয়ে পুরোনো বাকি 3 দিনের","Oldest due is 3 days old"],
["আসসালামু আলাইকুম নুসরাত জাহান, Al-Madina Super Shop From মনে করিয়ে দিচ্ছি — আপনার বর্তমান Due ৳780.00। সবচেয়ে পুরোনো Dueটি 3 দিনের (2026-12-23)। সুবিধামতো সময়ে দোকানে এসে অথবা bKash/Nagad-এ পরিশোধ করলে কৃতজ্ঞ থাকব। হিসাব নিয়ে কোনো প্রশ্ন বা ভুল মনে হলে জানাবেন, বিবরণী দেখিয়ে দেব। ধন্যবাদ।","আসসালামু আলাইকুম নুসরাত জাহান, Al-Madina Super Shop থেকে মনে করিয়ে দিচ্ছি — আপনার বর্তমান বাকি ৳780.00। সবচেয়ে পুরোনো বাকিটি 3 দিনের (2026-12-23)। সুবিধামতো সময়ে দোকানে এসে অথবা bKash/Nagad-এ পরিশোধ করলে কৃতজ্ঞ থাকব। হিসাব নিয়ে কোনো প্রশ্ন বা ভুল মনে হলে জানাবেন, বিবরণী দেখিয়ে দেব। ধন্যবাদ।","Assalamu alaikum Nusrat Jahan, a reminder from Al-Madina Super Shop — your current due is ৳780.00. The oldest due is 3 days old (2026-12-23). I would be grateful if you could pay at a convenient time at the shop or via bKash/Nagad. If you have any question about the account or think there is a mistake, please let me know and I will show the details. Thank you."],
["Shop rent · দোকান Owner / Shop owner","দোকান ভাড়া · দোকান মালিক","Shop rent · Shop owner"],
["Salary · স্টাফ Salary / Staff salary","বেতন · কর্মী বেতন","Salary · Staff salary"],
["Utilities · বিদ্যুৎ বিল / Electricity","সেবা বিল · বিদ্যুৎ বিল","Utilities · Electricity"],
["আজকের হিসাব (2026-12-26): বিক্রি","আজকের হিসাব (2026-12-26): বিক্রি","Today's accounts (2026-12-26): sales"],
["(0 invoice · লাভ est. ৳0.00) · Return −৳0.00 · Due দেওয়া ৳0.00 · Due আদায় ৳0.00 · খরচ −৳0.00 · টাকা ঢুকেছে ৳0.00 · বেরিয়েছে ৳0.00 ·","(0 চালান · লাভ আনুমানিক ৳0.00) · ফেরত −৳0.00 · বাকি দেওয়া ৳0.00 · বাকি আদায় ৳0.00 · খরচ −৳0.00 · টাকা ঢুকেছে ৳0.00 · বেরিয়েছে ৳0.00 ·","(0 invoices · estimated profit ৳0.00) · returns −৳0.00 · due given ৳0.00 · due collected ৳0.00 · expense −৳0.00 · money in ৳0.00 · money out ৳0.00 ·"],
["নিট ৳0.00","নিট ৳0.00","Net ৳0.00"],
["ড্রয়ারে থাকার কথা","ড্রয়ারে থাকার কথা","Expected in drawer"],
["(float ৳0.00 + নগদ বিক্রি ৳0.00 − Cash refund ৳0.00 + Due Cash ৳0.00 + পেটি ৳0.00/−৳0.00 − নগদ খরচ ৳0.00 + gift Cash ৳0.00)","(শুরুর নগদ ৳0.00 + নগদ বিক্রি ৳0.00 − নগদ ফেরত ৳0.00 + বাকির নগদ ৳0.00 + খুচরা নগদ ৳0.00/−৳0.00 − নগদ খরচ ৳0.00 + উপহার কার্ডের নগদ ৳0.00)","(float ৳0.00 + cash sales ৳0.00 − cash refunds ৳0.00 + due cash ৳0.00 + petty ৳0.00/−৳0.00 − cash expenses ৳0.00 + gift cash ৳0.00)"],
["— ড্রয়ার গুনে উপরে Qty বসান","— ড্রয়ার গুনে উপরে পরিমাণ বসান","— count the drawer and enter the quantity above"],
["বন্ধ Dateের তালা / Period lock:","বন্ধ তারিখের তালা:","Period lock:"],
["এখনো কোনো দিন বন্ধ হয়নি — প্রথম দিন বন্ধ করলেই তালা চালু হবে।","এখনো কোনো দিন বন্ধ হয়নি — প্রথম দিন বন্ধ করলেই তালা চালু হবে।","No day has been closed yet — the lock will activate when the first day is closed."],
["পরীক্ষা / Check","পরীক্ষা","Check"],
["To ঠিক করবেন","যা ঠিক করবেন","To fix"],
["Shift বন্ধ আছে","পালা বন্ধ আছে","Shift is closed"],
["ঝুলন্ত Cart / Held carts","ঝুলন্ত ঝুড়ি","Held carts"],
["কোনো ঝুলন্ত Cart নেই","কোনো ঝুলন্ত ঝুড়ি নেই","No held carts"],
["6 pcs batch 7-day মধ্যে Expiry হবে","6 pcs ব্যাচ 7 দিনের মধ্যে মেয়াদ শেষ হবে","6 pcs batches will expire within 7 days"],
["Sync / অফলাইন কিউ","মিলকরণ / অফলাইন সারি","Sync / offline queue"],
["সব sync হয়ে গেছে","সব মিলিয়ে দেওয়া হয়েছে","Everything is synced"],
["কখনো backup নেওয়া হয়নি — দিন বন্ধের পর Settings From backup export করুন","কখনো সংরক্ষণ নেওয়া হয়নি — দিন বন্ধের পর সেটিংস থেকে সংরক্ষণ রপ্তানি করুন","Never backed up — after closing the day, export a backup from Settings"],
["2 pcs Product low-stock Limitর নিচে — কালকের অর্ডার ভাবুন","2 pcs পণ্য কম-মজুদ সীমার নিচে — কালকের অর্ডার ভাবুন","2 pcs products below the low-stock limit — think about tomorrow's order"],
["পুরনো Due / Old baki","পুরনো বাকি","Old dues"],
["মোট Due ৳5430 (3 জন)","মোট বাকি ৳5430 (3 জন)","Total due ৳5430 (3 people)"],
["Monthly খরচ / Recurring bills","মাসিক খরচ / নিয়মিত বিল","Monthly expenses / Recurring bills"],
["Rent / Shop rent ৳15000 (2026-12-01), Salary / Salary ৳18000 (2026-12-05), Utilities (বিদ্যুৎ/পানি/গ্যাস) / Utilities ৳3500 (2026-12-10)","ভাড়া / দোকান ভাড়া ৳15000 (2026-12-01), বেতন / বেতন ৳18000 (2026-12-05), সেবা বিল (বিদ্যুৎ/পানি/গ্যাস) / সেবা বিল ৳3500 (2026-12-10)","Rent / Shop rent ৳15000 (2026-12-01), Salary / Salary ৳18000 (2026-12-05), Utilities (electricity/water/gas) / Utilities ৳3500 (2026-12-10)"],
["0 pcs PO খোলা/আংশিক · মোট supplier due ৳32700","0 pcs PO খোলা/আংশিক · মোট সরবরাহকারী বাকি ৳32700","0 pcs PO open/partial · total supplier due ৳32700"],
["গিফট Card দায় / Gift liability","উপহার কার্ডের দায়","Gift liability"],
["অব্যবহৃত gift card balance ৳650 (ভবিষ্যতে Product দিতে হবে)","অব্যবহৃত উপহার কার্ডের জমা ৳650 (ভবিষ্যতে পণ্য দিতে হবে)","Unused gift card balance ৳650 (products must be given in future)"],
["এখনো কোনো দিন বন্ধ করা হয়নি — আজ রাতে প্রথমটা করুন, প্রতিদিনের অভ্যাস হলে টাকার গরমিল লুকাতে পারবে না।","এখনো কোনো দিন বন্ধ করা হয়নি — আজ রাতে প্রথমটা করুন, প্রতিদিনের অভ্যাস হলে টাকার গরমিল লুকাতে পারবে না।","No day has been closed yet — do the first one tonight; as a daily habit it will leave no room to hide cash discrepancies."],
["⬇ পাবো (pending) ৳0.00 · 0 pcs","⬇ পাবো (অপেক্ষমাণ) ৳0.00 · 0 pcs","⬇ Receivable (pending) ৳0.00 · 0 pcs"],
["⬆ দেবো (pending) ৳0.00 · 0 pcs","⬆ দেবো (অপেক্ষমাণ) ৳0.00 · 0 pcs","⬆ Payable (pending) ৳0.00 · 0 pcs"],
["🏦 এখনো কোনো চেক লেখা হয়নি — Customerের কাছ From Dueর বিপরীতে বা Supplierকে দেওয়া post-dated চেক উপরে লিখুন, Date এলেই এখানে সতর্কতা দেখাবে।","🏦 এখনো কোনো চেক লেখা হয়নি — ক্রেতার কাছ থেকে বাকির বিপরীতে বা সরবরাহকারীকে দেওয়া পরের তারিখের চেক উপরে লিখুন, তারিখ এলেই এখানে সতর্কতা দেখাবে।","🏦 No cheques written yet — record above post-dated cheques received from customers against dues or given to suppliers, and a warning will show here when the date arrives."],
["👥 2026-12 Salary 0 জন · net ৳0.00","👥 2026-12 বেতন 0 জন · নিট ৳0.00","👥 2026-12 salary 0 people · net ৳0.00"],
["মোট (gross) ৳0.00","মোট (সর্বমোট) ৳0.00","Total (gross) ৳0.00"],
["👥 এখনো Salary বা Advance লেখা হয়নি — To the employee Advance দিলে উপরে লিখুন, মাস শেষে Salary দেওয়ার সময় Advance কেটে net হিসাব নিজে হবে, payslip-ও ছাপা যাবে।","👥 এখনো বেতন বা অগ্রিম লেখা হয়নি — কর্মীকে অগ্রিম দিলে উপরে লিখুন, মাস শেষে বেতন দেওয়ার সময় অগ্রিম কেটে নিট হিসাব নিজে হবে, বেতন-রশিদও ছাপা যাবে।","👥 No salary or advance recorded yet — if you give an employee an advance, record it above; at month-end when paying salary the advance will be deducted and the net calculated automatically, and a payslip can be printed."],
["— বাছুন / Choose —","— বাছুন —","— Choose —"],
["🏦 মোট ব্যালান্স ৳0.00 · 0 pcs অ্যাকাউন্ট","🏦 মোট জমা ৳0.00 · 0 pcs অ্যাকাউন্ট","🏦 Total balance ৳0.00 · 0 pcs accounts"],
["🏦 এখনো কোনো Bank/bKash/Nagad অ্যাকাউন্ট যোগ হয়নি — উপরে of the shop আসল অ্যাকাউন্ট যোগ করুন (Today's balance শুরুর ব্যালান্স হিসেবে)। তারপর ওই Methodে বিক্রি/খরচের টাকা নিজে নিজে ব্যালান্সে যোগ-বিয়োগ হবে, ড্রয়ার From Bankে জমা দিলেও হিসাব মিলবে।","🏦 এখনো কোনো ব্যাংক/bKash/Nagad অ্যাকাউন্ট যোগ হয়নি — উপরে দোকানের আসল অ্যাকাউন্ট যোগ করুন (আজকের জমা শুরুর জমা হিসেবে)। তারপর ওই মাধ্যমে বিক্রি/খরচের টাকা নিজে নিজে জমায় যোগ-বিয়োগ হবে, ড্রয়ার থেকে ব্যাংকে জমা দিলেও হিসাব মিলবে।","🏦 No Bank/bKash/Nagad account added yet — add the shop's real account above (today's balance as the opening balance). Then sales/expense money through that method will add to or subtract from the balance automatically, and depositing from the drawer to the bank will also reconcile."],
["🗄️ বই মূল্য ৳2,22,749.98 · 3 pcs সম্পদ","🗄️ বই মূল্য ৳2,22,749.98 · 3 pcs সম্পদ","🗄️ Book value ৳2,22,749.98 · 3 pcs assets"],
["কেনা দাম ৳2,70,000.00","কেনা দাম ৳2,70,000.00","Purchase price ৳2,70,000.00"],
["জমা অবচয় ৳47,250.02","জমা অবচয় ৳47,250.02","Accumulated depreciation ৳47,250.02"],
["⏳ 2026-12 Apply depreciationো Due: ৳2,750.00 (3 pcs)","⏳ 2026-12 অবচয় প্রয়োগের বাকি: ৳2,750.00 (3 pcs)","⏳ 2026-12 depreciation due to apply: ৳2,750.00 (3 pcs)"],
["সম্পদ","সম্পদ","Asset"],
["কেনা দাম","কেনা দাম","Purchase price"],
["জমা অবচয়","জমা অবচয়","Accumulated depreciation"],
["বই মূল্য","বই মূল্য","Book value"],
["ডিসপ্লে ফ্রিজ (demo)","ডিসপ্লে ফ্রিজ (ডেমো)","Display fridge (demo)"],
["AST-MAIN-0001 · কেনা 2025-07-04 · of the shop সামনে · S/N FR-DEMO-01","AST-MAIN-0001 · কেনা 2025-07-04 · দোকানের সামনে · S/N FR-DEMO-01","AST-MAIN-0001 · bought 2025-07-04 · front of the shop · S/N FR-DEMO-01"],
["চলছে · 17/96 মাস","চলছে · 17/96 মাস","Running · 17/96 months"],
["বিক্রি/বাদ","বিক্রি/বাদ","Sell/remove"],
["তাক ও গন্ডোলা সেট (demo)","তাক ও গন্ডোলা সেট (ডেমো)","Shelf and gondola set (demo)"],
["AST-MAIN-0002 · কেনা 2025-01-05 · পুরো দোকান","AST-MAIN-0002 · কেনা 2025-01-05 · পুরো দোকান","AST-MAIN-0002 · bought 2025-01-05 · whole shop"],
["চলছে · 23/120 মাস","চলছে · 23/120 মাস","Running · 23/120 months"],
["POS কম্পিউটার + প্রিন্টার (demo)","POS কম্পিউটার + প্রিন্টার (ডেমো)","POS computer + printer (demo)"],
["AST-MAIN-0003 · কেনা 2025-12-26 · ক্যাশ কাউন্টার · S/N POS-DEMO-01","AST-MAIN-0003 · কেনা 2025-12-26 · নগদ কাউন্টার · S/N POS-DEMO-01","AST-MAIN-0003 · bought 2025-12-26 · cash counter · S/N POS-DEMO-01"],
["চলছে · 12/60 মাস","চলছে · 12/60 মাস","Running · 12/60 months"],
["🧮 লাভ-ক্ষতি হিসাব / Profit & Loss — 2026-12-01 → 2026-12-26","🧮 লাভ-ক্ষতি হিসাব — 2026-12-01 → 2026-12-26","🧮 Profit & Loss — 2026-12-01 → 2026-12-26"],
["VAT বাদ দিয়ে আসল আয় From হিসাব — VAT সরকারের টাকা, of the shop আয় নয়। Purchase, Supplier পরিশোধ, পেটি ক্যাশ আর Due আদায় লাভের হিসাবে ঢোকে না (ওগুলো হিসাব খাতায় আছে), তাই একই টাকা দুইবার ধরা হয় না।","VAT বাদ দিয়ে আসল আয় থেকে হিসাব — VAT সরকারের টাকা, দোকানের আয় নয়। কেনাকাটা, সরবরাহকারী পরিশোধ, খুচরা নগদ আর বাকি আদায় লাভের হিসাবে ঢোকে না (ওগুলো হিসাব খাতায় আছে), তাই একই টাকা দুইবার ধরা হয় না।","Calculated from real income excluding VAT — VAT is the government's money, not the shop's income. Purchases, supplier payments, petty cash and due collection do not enter the profit calculation (they are in the day-book), so the same money is not counted twice."],
["নিট বিক্রি (VATসহ)","নিট বিক্রি (VATসহ)","Net sales (including VAT)"],
["0 invoice · Return −৳0.00 আগের সময়ের তুলনায়","0 চালান · ফেরত −৳0.00 আগের সময়ের তুলনায়","0 invoices · returns −৳0.00 compared with the previous period"],
["মোট লাভ / Gross profit","মোট লাভ","Gross profit"],
["নিট লাভ / Net profit","নিট লাভ","Net profit"],
["— · খরচ −৳0.00","— · খরচ −৳0.00","— · expense −৳0.00"],
["দিনে গড় নিট বিক্রি","দিনে গড় নিট বিক্রি","Average net sales per day"],
["Break-even: margin ধনাত্মক হলে দেখাবে","সম-বিন্দু: লাভের হার ধনাত্মক হলে দেখাবে","Break-even: will show if margin is positive"],
["এই সময়ে বিক্রি বা খরচ নেই — বিক্রি হলেই লাভ-ক্ষতির হিসাব এখানে আসবে। Date বদলে আগের সময় দেখুন।","এই সময়ে বিক্রি বা খরচ নেই — বিক্রি হলেই লাভ-ক্ষতির হিসাব এখানে আসবে। তারিখ বদলে আগের সময় দেখুন।","No sales or expenses in this period — once there are sales, the profit-and-loss account will appear here. Change the date to see an earlier period."],
["📚 মূসক রেজিস্টার / Mushak-style VAT Registers — 2026-12-01 → 2026-12-26","📚 মূসক রেজিস্টার — 2026-12-01 → 2026-12-26","📚 Mushak-style VAT Registers — 2026-12-01 → 2026-12-26"],
["লাভ-ক্ষতির একই Dateের হিসাব:","লাভ-ক্ষতির একই তারিখের হিসাব:","Same dates as profit & loss:"],
["৬.১ Purchase রেজিস্টার","৬.১ কেনাকাটা রেজিস্টার","6.1 Purchase register"],
["(Supplier চালানসহ, Return debit note ঋণাত্মক) আর","(সরবরাহকারী চালানসহ, ফেরত ডেবিট নোট ঋণাত্মক) আর","(including supplier invoices, return debit notes negative) and"],
["৬.২ বিPurchase রেজিস্টার","৬.২ বিক্রি রেজিস্টার","6.2 Sales register"],
["(invoice অনুযায়ী, Return credit note ঋণাত্মক)। দুই রেজিস্টারের VAT বিয়োগফলই উপরের দেয় VAT — হিসাবরক্ষককে CSV দিলে তিনি মিলিয়ে নিতে পারবেন। এটা","(চালান অনুযায়ী, ফেরত ক্রেডিট নোট ঋণাত্মক)। দুই রেজিস্টারের VAT বিয়োগফলই উপরের দেয় VAT — হিসাবরক্ষককে CSV দিলে তিনি মিলিয়ে নিতে পারবেন। এটা","(by invoice, return credit notes negative). The difference between the two registers' VAT is the VAT payable above — give the accountant the CSV and they can reconcile it. This is"],
["আনুমানিক working register","আনুমানিক কার্যকরী রেজিস্টার","an estimated working register"],
[", অফিসিয়াল NBR মূসক রেজিস্টার/৯.১ রিটার্ন নয়।",", অফিসিয়াল NBR মূসক রেজিস্টার/৯.১ রিটার্ন নয়।",", not an official NBR Mushak register/9.1 return."],
["৬.১ Purchase VAT (credit):","৬.১ কেনাকাটা VAT (ক্রেডিট):","6.1 Purchase VAT (credit):"],
["· 0 লাইন","· 0 লাইন","· 0 lines"],
["৬.২ বিPurchase VAT:","৬.২ বিক্রি VAT:","6.2 Sales VAT:"],
["দেয় VAT (আনুমানিক):","দেয় VAT (আনুমানিক):","VAT payable (estimated):"],
["মূসক ৬.১-ধাঁচের Purchase রেজিস্টার / Purchase register","মূসক ৬.১-ধাঁচের কেনাকাটা রেজিস্টার","Mushak 6.1-style purchase register"],
["এই সময়ে Purchase নেই — Purchaseের সময় VAT হার ও Supplier চালান নম্বর বসালে রেজিস্টার নিজে তৈরি হবে।","এই সময়ে কেনাকাটা নেই — কেনাকাটার সময় VAT হার ও সরবরাহকারী চালান নম্বর বসালে রেজিস্টার নিজে তৈরি হবে।","No purchases in this period — enter the VAT rate and supplier invoice number at purchase time and the register will be created automatically."],
["মূসক ৬.২-ধাঁচের বিPurchase রেজিস্টার / Sales register","মূসক ৬.২-ধাঁচের বিক্রি রেজিস্টার","Mushak 6.2-style sales register"],
["এই সময়ে বিক্রি নেই — বিক্রি হলেই invoice অনুযায়ী রেজিস্টার তৈরি হবে।","এই সময়ে বিক্রি নেই — বিক্রি হলেই চালান অনুযায়ী রেজিস্টার তৈরি হবে।","No sales in this period — once there are sales, the register will be created by invoice."],
["⚖️ ব্যালান্স শিট / Balance Sheet — of the shop মোট সম্পদ, দায় ও Ownerানা (আজ 2026-12-26)","⚖️ ব্যালান্স শিট — দোকানের মোট সম্পদ, দায় ও মালিকানা (আজ 2026-12-26)","⚖️ Balance Sheet — the shop's total assets, liabilities and ownership (today 2026-12-26)"],
["এখন এই মুহূর্তে of the shop ছবি:","এখন এই মুহূর্তে দোকানের ছবি:","A picture of the shop at this moment:"],
["সম্পদ = দায় + Ownerানা","সম্পদ = দায় + মালিকানা","Assets = liabilities + ownership"],
["। মজুদ","। মজুদ",". Inventory"],
["cost দরে","খরচ দরে","at cost price"],
["(বিCost নিচে memo), অপেক্ষমাণ চেক ও VAT আনুমানিক মোটে ধরা হয়নি — নইলে একই টাকা দুইবার হতো। Ownerানা = সম্পদ − দায় (মূলধন ও জমা লাভ মিলিয়ে অবশিষ্ট)। Bank ঋণ নিতে বা অংশীদার বোঝাতে এই ছবিই প্রথমে লাগে।","(বিক্রয়মূল্য নিচে স্মারক), অপেক্ষমাণ চেক ও VAT আনুমানিক মোটে ধরা হয়নি — নইলে একই টাকা দুইবার হতো। মালিকানা = সম্পদ − দায় (মূলধন ও জমা লাভ মিলিয়ে অবশিষ্ট)। ব্যাংক ঋণ নিতে বা অংশীদার বোঝাতে এই ছবিই প্রথমে লাগে।","(selling price in memo below), pending cheques and estimated VAT are not included in the total — otherwise the same money would be counted twice. Ownership = assets − liabilities (the remainder of capital plus accumulated profit). This picture is needed first for a bank loan or to explain to a partner."],
["মোট সম্পদ / Assets","মোট সম্পদ","Total assets"],
["চলতি সম্পদ ৳2,00,940.00","চলতি সম্পদ ৳2,00,940.00","Current assets ৳2,00,940.00"],
["মোট দায় / Liabilities","মোট দায়","Total liabilities"],
["সম্পদের 7.96%","সম্পদের 7.96%","7.96% of assets"],
["Ownerানা / Net worth","মালিকানা","Net worth"],
["সম্পদের 92.04% নিজের","সম্পদের 92.04% নিজের","92.04% of assets is own"],
["কার্যকরী মূলধন / Working capital","কার্যকরী মূলধন","Working capital"],
["Current ratio 5.96 : 1 ✅ সুস্থ","চলতি অনুপাত 5.96 : 1 ✅ সুস্থ","Current ratio 5.96 : 1 ✅ healthy"],
["মজুদ 46%","মজুদ 46%","Inventory 46%"],
["Due পাওনা 1%","বাকি পাওনা 1%","Due receivable 1%"],
["সম্পদ 53%","সম্পদ 53%","Assets 53%"],
["সম্পদ / Assets","সম্পদ","Assets"],
["টাকা","টাকা","Amount"],
["ভাগ","ভাগ","Share"],
["মজুদ Product (cost দরে)","মজুদ পণ্য (খরচ দরে)","Inventory products (at cost)"],
["29 Productে Stock আছে","29 পণ্যে মজুদ আছে","29 products in stock"],
["Customer Due পাওনা","ক্রেতা বাকি পাওনা","Customer due receivable"],
["0 অ্যাকাউন্ট","0 অ্যাকাউন্ট","0 accounts"],
["ড্রয়ারে নগদ (আজকের expected)","ড্রয়ারে নগদ (আজকের প্রত্যাশিত)","Cash in drawer (today's expected)"],
["float + আজকের নগদ চলাচল","শুরুর নগদ + আজকের নগদ চলাচল","float + today's cash movement"],
["Supplierের কাছে জমা (credit)","সরবরাহকারীর কাছে জমা (ক্রেডিট)","Deposit with supplier (credit)"],
["Staffর Advance পাওনা","কর্মীর অগ্রিম পাওনা","Staff advance receivable"],
["সম্পদ (অবচয় বাদে book value)","সম্পদ (অবচয় বাদে বই মূল্য)","Assets (book value after depreciation)"],
["3 সম্পদ","3 সম্পদ","3 assets"],
["মোট সম্পদ","মোট সম্পদ","Total assets"],
["দায় ও Ownerানা / Liabilities & equity","দায় ও মালিকানা","Liabilities & equity"],
["Supplier Due দেয়","সরবরাহকারী বাকি দেয়","Supplier due payable"],
["গিফট Card / স্টোর credit দায়","উপহার কার্ড / দোকান ক্রেডিট দায়","Gift cards / store credit liability"],
["1 Card চালু","1 কার্ড চালু","1 card active"],
["লয়ালটি পয়েন্ট দায়","আনুগত্য পয়েন্ট দায়","Loyalty points liability"],
["Customerের Advance জমা","ক্রেতার অগ্রিম জমা","Customer advance deposits"],
["Bank/MFS ঋণাত্মক ব্যালান্স (overdraft)","ব্যাংক/মোবাইল আর্থিক সেবা ঋণাত্মক জমা (অতিরিক্ত তোলা)","Bank/MFS negative balance (overdraft)"],
["মোট দায়","মোট দায়","Total liabilities"],
["Ownerানা (অবশিষ্ট)","মালিকানা (অবশিষ্ট)","Ownership (remainder)"],
["মূলধন + জমা লাভ","মূলধন + জমা লাভ","Capital + accumulated profit"],
["দায় + Ownerানা ✅ মিলেছে","দায় + মালিকানা ✅ মিলেছে","Liabilities + ownership ✅ matched"],
["Memo (মোটে ধরা হয়নি): মজুদ বিCostে ৳2,37,195.00 (সম্ভাব্য মার্জিন ৳41,685.00) · অপেক্ষমাণ চেক পাওনা ৳0.00 / দেয় ৳0.00 (Due/Supplier দায়ে আগেই আছে) · খোলা PO অঙ্গীকার ৳0.00 · VAT দেয় আনুমানিক (সর্বমোট) ৳0.00 (NBR-এ পরিশোধ লেখার ব্যবস্থা এলে দায়ে ঢুকবে)","স্মারক (মোটে ধরা হয়নি): মজুদ বিক্রয়মূল্যে ৳2,37,195.00 (সম্ভাব্য লাভের অংশ ৳41,685.00) · অপেক্ষমাণ চেক পাওনা ৳0.00 / দেয় ৳0.00 (বাকি/সরবরাহকারী দায়ে আগেই আছে) · খোলা PO অঙ্গীকার ৳0.00 · VAT দেয় আনুমানিক (সর্বমোট) ৳0.00 (NBR-এ পরিশোধ লেখার ব্যবস্থা এলে দায়ে ঢুকবে)","Memo (not included in total): inventory at selling price ৳2,37,195.00 (possible margin ৳41,685.00) · pending cheques receivable ৳0.00 / payable ৳0.00 (already in due/supplier liabilities) · open PO commitment ৳0.00 · estimated VAT payable (total) ৳0.00 (will enter liabilities when recording payment to NBR is available)"],
["⚠️ কোনো Bank/bKash/Nagad অ্যাকাউন্ট যোগ করা নেই — ডিজিটাল টাকা ও আগের দিনের নগদ এই ছবিতে নেই, সম্পদ কম দেখাবে। Reports → Bank & MFS From অ্যাকাউন্ট যোগ করুন।","⚠️ কোনো ব্যাংক/bKash/Nagad অ্যাকাউন্ট যোগ করা নেই — ডিজিটাল টাকা ও আগের দিনের নগদ এই ছবিতে নেই, সম্পদ কম দেখাবে। প্রতিবেদন → ব্যাংক ও মোবাইল আর্থিক সেবা থেকে অ্যাকাউন্ট যোগ করুন।","⚠️ No Bank/bKash/Nagad account added — digital money and previous days' cash are not in this picture, so assets will look lower. Add an account from Reports → Bank & MFS."],
["💧 নগদ প্রবাহ / Cash Flow — 2026-12-01 → 2026-12-26","💧 নগদ প্রবাহ — 2026-12-01 → 2026-12-26","💧 Cash Flow — 2026-12-01 → 2026-12-26"],
["লাভ আর নগদ এক নয়: এই প্যানেলে","লাভ আর নগদ এক নয়: এই প্যানেলে","Profit and cash are not the same: in this panel"],
["আসলে টাকা From এলো, To গেল","আসলে টাকা কোথা থেকে এলো, কোথায় গেল","where money actually came from and went"],
["(লাভ-ক্ষতির একই Date)। Due দেওয়া, Supplier Due, অবচয় — non-cash, এখানে নেই। ড্রয়ার↔Bank জমা/তোলা অভ্যন্তরীণ Removeো, নিটে ধরা হয়নি (শুধু ফি)।","(লাভ-ক্ষতির একই তারিখ)। বাকি দেওয়া, সরবরাহকারী বাকি, অবচয় — নগদ নয়, এখানে নেই। ড্রয়ার↔ব্যাংক জমা/তোলা অভ্যন্তরীণ সরানো, নিটে ধরা হয়নি (শুধু ফি)।","(same dates as profit & loss). Due given, supplier due, depreciation — non-cash, not here. Drawer↔bank deposits/withdrawals are internal moves, not counted in net (only fees)."],
["পরিচালন নিট / Operating","পরিচালন নিট","Operating net"],
["বিক্রি+আদায় − Purchase/খরচ/Return","বিক্রি+আদায় − কেনাকাটা/খরচ/ফেরত","Sales+collection − purchases/expenses/returns"],
["মোট নগদ Change / Net change","মোট নগদ পরিবর্তন","Net cash change"],
["ঢুকেছে ৳1,000.00 · বেরিয়েছে ৳0.00","ঢুকেছে ৳1,000.00 · বেরিয়েছে ৳0.00","In ৳1,000.00 · out ৳0.00"],
["দিনে গড় নিট","দিনে গড় নিট","Average net per day"],
["1 দিন ধনাত্মক · 0 দিন ঋণাত্মক","1 দিন ধনাত্মক · 0 দিন ঋণাত্মক","1 day positive · 0 days negative"],
["সেরা / খারাপ দিন","সেরা / খারাপ দিন","Best / worst day"],
["2026-12-06 · খারাপ 2026-12-06 ৳1,000.00","2026-12-06 · খারাপ 2026-12-06 ৳1,000.00","2026-12-06 · worst 2026-12-06 ৳1,000.00"],
["ঢুকেছে ৳1,000.00","ঢুকেছে ৳1,000.00","In ৳1,000.00"],
["বেরিয়েছে ৳0.00","বেরিয়েছে ৳0.00","Out ৳0.00"],
["খাত / Item","খাত","Item"],
["গিফট Card বিক্রি (দায়)","উপহার কার্ড বিক্রি (দায়)","Gift card sales (liability)"],
["পরিচালন নিট / Operating net","পরিচালন নিট","Operating net"],
["শেষ 1 লেনদেনের দিনের নিট (সবুজ ধনাত্মক, লাল ঋণাত্মক) — বারে চাপ/hover করলে Date ও জমা নিট দেখাবে।","শেষ 1 লেনদেনের দিনের নিট (সবুজ ধনাত্মক, লাল ঋণাত্মক) — বারে চাপ/উপরে ধরলে তারিখ ও জমা নিট দেখাবে।","Net of the last 1 transaction day (green positive, red negative) — press/hover a bar to see the date and cumulative net."],
["Memo (নিটে ধরা হয়নি): Due দেওয়া ৳0.00 · Supplier Due বেড়েছে ৳0.00 · ড্রয়ার↔অ্যাকাউন্ট অভ্যন্তরীণ ৳0.00","স্মারক (নিটে ধরা হয়নি): বাকি দেওয়া ৳0.00 · সরবরাহকারী বাকি বেড়েছে ৳0.00 · ড্রয়ার↔অ্যাকাউন্ট অভ্যন্তরীণ ৳0.00","Memo (not counted in net): due given ৳0.00 · supplier due increased ৳0.00 · drawer↔account internal ৳0.00"],
["🩺 আর্থিক স্বাস্থ্য / Financial Ratios — লাভ, তারল্য, দায় ও নগদ চক্র এক নজরে","🩺 আর্থিক স্বাস্থ্য — লাভ, তারল্য, দায় ও নগদ চক্র এক নজরে","🩺 Financial Ratios — profitability, liquidity, leverage and cash cycle at a glance"],
["উপরের তিন হিসাব (লাভ-ক্ষতি, ব্যালান্স শিট, নগদ প্রবাহ) মিলিয়ে অনুপাত — একই Dateের সময়, ব্যালান্স আজকের। মানদণ্ডগুলো সুপার শপের সাধারণ নিয়ম (rule of thumb), চূড়ান্ত রায় নয়: 🔴 দেখলে ওই খাতটা আগে খুলে দেখুন।","উপরের তিন হিসাব (লাভ-ক্ষতি, ব্যালান্স শিট, নগদ প্রবাহ) মিলিয়ে অনুপাত — একই তারিখের সময়, ব্যালান্স আজকের। মানদণ্ডগুলো সুপার শপের সাধারণ নিয়ম, চূড়ান্ত রায় নয়: 🔴 দেখলে ওই খাতটা আগে খুলে দেখুন।","Ratios combining the three accounts above (profit & loss, balance sheet, cash flow) — same date period, balance as of today. The benchmarks are general super-shop rules of thumb, not a final verdict: if you see 🔴, open that item first."],
["স্বাস্থ্য স্কোর / Health score","স্বাস্থ্য স্কোর","Health score"],
["মোটামুটি · ✅ 2 · ⚠️ 1 · 🔴 2 · — 9","মোটামুটি · ✅ 2 · ⚠️ 1 · 🔴 2 · — 9","Fair · ✅ 2 · ⚠️ 1 · 🔴 2 · — 9"],
["নগদ চক্র / Cash cycle","নগদ চক্র","Cash cycle"],
["মজুদ + Due − Supplier দিন","মজুদ + বাকি − সরবরাহকারী দিন","Inventory + due − supplier days"],
["চলতি / দ্রুত অনুপাত","চলতি / দ্রুত অনুপাত","Current / quick ratio"],
["দায় মেটানোর ক্ষমতা","দায় মেটানোর ক্ষমতা","Ability to meet liabilities"],
["নিট লাভের হার / নগদ হার","নিট লাভের হার / নগদ হার","Net profit rate / cash rate"],
["কাগজের লাভ বনাম আসল নগদ","কাগজের লাভ বনাম আসল নগদ","Paper profit versus real cash"],
["লাভ / Profitability","লাভ","Profitability"],
["অনুপাত / Ratio","অনুপাত","Ratio"],
["মান","মান","Value"],
["মানদণ্ড ও করণীয়","মানদণ্ড ও করণীয়","Benchmark and action"],
["মোট লাভের হার","মোট লাভের হার","Gross profit rate"],
["— তথ্য নেই","— তথ্য নেই","— no data"],
["≥18% সুস্থ — কম হলে দাম/cost/ছাড়ের হিসাব দেখুন।","≥18% সুস্থ — কম হলে দাম/খরচ/ছাড়ের হিসাব দেখুন।","≥18% healthy — if lower, check price/cost/discount calculations."],
["নিট লাভের হার","নিট লাভের হার","Net profit rate"],
["≥5% সুস্থ — ঋণাত্মক মানে খরচ লাভ খেয়ে ফেলছে।","≥5% সুস্থ — ঋণাত্মক মানে খরচ লাভ খেয়ে ফেলছে।","≥5% healthy — negative means expenses are eating the profit."],
["খরচের হার","খরচের হার","Expense rate"],
["≤10% সুস্থ — বেশি হলে বড় খরচের খাত আগে দেখুন।","≤10% সুস্থ — বেশি হলে বড় খরচের খাত আগে দেখুন।","≤10% healthy — if higher, look at the biggest expense items first."],
["সম্পদে লাভ (এই সময়ে)","সম্পদে লাভ (এই সময়ে)","Return on assets (this period)"],
["⚠️ নজর দিন","⚠️ নজর দিন","⚠️ Watch"],
["≥3% (সময় অনুযায়ী) — সময় যত লম্বা, অঙ্ক তত বড় — একই মাপের সময় মেলান।","≥3% (সময় অনুযায়ী) — সময় যত লম্বা, অঙ্ক তত বড় — একই মাপের সময় মেলান।","≥3% (by period) — the longer the period, the bigger the figure — compare equal-length periods."],
["তারল্য / Liquidity","তারল্য","Liquidity"],
["চলতি অনুপাত","চলতি অনুপাত","Current ratio"],
["✅ সুস্থ","✅ সুস্থ","✅ Healthy"],
["≥1.5 : 1 সুস্থ — 1-এর নিচে চলতি দায় চলতি সম্পদের বেশি।","≥1.5 : 1 সুস্থ — 1-এর নিচে চলতি দায় চলতি সম্পদের বেশি।","≥1.5 : 1 healthy — below 1, current liabilities exceed current assets."],
["দ্রুত অনুপাত (মজুদ বাদে)","দ্রুত অনুপাত (মজুদ বাদে)","Quick ratio (excluding inventory)"],
["🔴 ঝুঁকি","🔴 ঝুঁকি","🔴 Risk"],
["≥1 : 1 সুস্থ — মজুদ বিক্রি না করেই দায় মেটানো যায় কিনা।","≥1 : 1 সুস্থ — মজুদ বিক্রি না করেই দায় মেটানো যায় কিনা।","≥1 : 1 healthy — whether liabilities can be met without selling inventory."],
["নগদ অনুপাত","নগদ অনুপাত","Cash ratio"],
["≥0.3 : 1 সুস্থ — Bank+ড্রয়ারের টাকা দায়ের কত অংশ এখনই মেটাতে পারে।","≥0.3 : 1 সুস্থ — ব্যাংক+ড্রয়ারের টাকা দায়ের কত অংশ এখনই মেটাতে পারে।","≥0.3 : 1 healthy — how much of liabilities bank+drawer money can meet right now."],
["দায় / Leverage","দায়","Leverage"],
["দায়ের হার","দায়ের হার","Liability rate"],
["≤50% সুস্থ — বেশি মানে দোকান অন্যের টাকায় চলছে।","≤50% সুস্থ — বেশি মানে দোকান অন্যের টাকায় চলছে।","≤50% healthy — higher means the shop runs on others' money."],
["মজুদ দিন","মজুদ দিন","Inventory days"],
["≤45 দিন সুস্থ — বেশি দিন মানে তাকে টাকা আটকে আছে — ABC/dead-stock দেখুন।","≤45 দিন সুস্থ — বেশি দিন মানে তাকে টাকা আটকে আছে — ABC/মৃত-মজুদ দেখুন।","≤45 days healthy — more days means money stuck on shelves — check ABC/dead stock."],
["Due আদায়ের দিন","বাকি আদায়ের দিন","Due collection days"],
["≤15 দিন সুস্থ — বেশি হলে Due আদায়ে জোর দিন, নতুন Dueতে সাবধান।","≤15 দিন সুস্থ — বেশি হলে বাকি আদায়ে জোর দিন, নতুন বাকিতে সাবধান।","≤15 days healthy — if higher, push due collection and be careful with new dues."],
["Supplier পরিশোধের দিন","সরবরাহকারী পরিশোধের দিন","Supplier payment days"],
["≤60 দিন নিরাপদ — খুব বেশি দিন Supplier সম্পর্ক ও সরবরাহে ঝুঁকি।","≤60 দিন নিরাপদ — খুব বেশি দিন সরবরাহকারী সম্পর্ক ও সরবরাহে ঝুঁকি।","≤60 days safe — too many days risks supplier relationships and supply."],
["নগদ চক্র (মজুদ+Due−Supplier)","নগদ চক্র (মজুদ+বাকি−সরবরাহকারী)","Cash cycle (inventory+due−supplier)"],
["≤30 দিন সুস্থ — যত কম, নিজের টাকা তত কম দিন আটকে থাকে।","≤30 দিন সুস্থ — যত কম, নিজের টাকা তত কম দিন আটকে থাকে।","≤30 days healthy — the less, the fewer days your own money stays stuck."],
["নগদ মান / Cash quality","নগদ মান","Cash quality"],
["পরিচালন নগদ হার","পরিচালন নগদ হার","Operating cash rate"],
["≥5% সুস্থ — বিক্রির কত অংশ আসলে নগদ হয়ে থাকল।","≥5% সুস্থ — বিক্রির কত অংশ আসলে নগদ হয়ে থাকল।","≥5% healthy — how much of sales actually remained as cash."],
["লাভ From নগদ রূপান্তর","লাভ থেকে নগদ রূপান্তর","Profit-to-cash conversion"],
["≥0.8x সুস্থ — কম মানে লাভ কাগজে, টাকা Due/মজুদে আটকে।","≥0.8x সুস্থ — কম মানে লাভ কাগজে, টাকা বাকি/মজুদে আটকে।","≥0.8x healthy — lower means profit on paper, money stuck in dues/inventory."],
["🏷️ Product ও Category লাভ / Product & Category Profitability — কোন Product আসলে লাভ দেয়","🏷️ পণ্য ও শ্রেণি লাভ — কোন পণ্য আসলে লাভ দেয়","🏷️ Product & Category Profitability — which products actually make profit"],
["লাভ-ক্ষতির একই Dateের সময়। আয় VAT বাদে, ছাড় ও কুপন প্রতিটি লাইনে ভাগ করা; Return বাদ, restock হলে cost-ও Return — মোট লাভ P&L-এর মোট লাভের সঙ্গে মিলবে। 🔴 লোকসান আর ⚠️ 10%-এর নিচে margin আগে দেখুন।","লাভ-ক্ষতির একই তারিখের সময়। আয় VAT বাদে, ছাড় ও কুপন প্রতিটি লাইনে ভাগ করা; ফেরত বাদ, আবার মজুদে ফিরলে খরচও ফেরত — মোট লাভ লাভ-ক্ষতির মোট লাভের সঙ্গে মিলবে। 🔴 লোকসান আর ⚠️ 10%-এর নিচে লাভের হার আগে দেখুন।","Same date period as profit & loss. Income excludes VAT, discounts and coupons are split across each line; returns excluded, and if restocked the cost also returns — gross profit will match the P&L gross profit. Look first at 🔴 losses and ⚠️ margins below 10%."],
["margin — · আয় (VAT বাদে) ৳0.00","লাভের হার — · আয় (VAT বাদে) ৳0.00","margin — · income (excluding VAT) ৳0.00"],
["সেরা Product / Top product","সেরা পণ্য","Top product"],
["এই সময়ে বিক্রি নেই","এই সময়ে বিক্রি নেই","No sales in this period"],
["সেরা Category / Top category","সেরা শ্রেণি","Top category"],
["লোকসানি / পাতলা margin","লোকসানি / পাতলা লাভের হার","Loss-making / thin margin"],
["0 Productের মধ্যে · ✅ সুস্থ 0","0 পণ্যের মধ্যে · ✅ সুস্থ 0","Out of 0 products · ✅ healthy 0"],
["🏷️ এই সময়ে বিক্রি নেই — Date বদলালে Product অনুযায়ী লাভের ছবি আসবে।","🏷️ এই সময়ে বিক্রি নেই — তারিখ বদলালে পণ্য অনুযায়ী লাভের ছবি আসবে।","🏷️ No sales in this period — change the date and the product-wise profit picture will appear."],
["⚠️ এই সময়ে বিক্রি নেই — Date বদলে দেখুন।","⚠️ এই সময়ে বিক্রি নেই — তারিখ বদলে দেখুন।","⚠️ No sales in this period — change the date and check."],
["🔥 বিক্রির ভিড় / Sales Heatmap — কোন দিন, কোন ঘণ্টায় বিক্রি বেশি (2026-11-29 → 2026-12-26)","🔥 বিক্রির ভিড় — কোন দিন, কোন ঘণ্টায় বিক্রি বেশি (2026-11-29 → 2026-12-26)","🔥 Sales Heatmap — which days and hours sell most (2026-11-29 → 2026-12-26)"],
["ঘর যত গাঢ়, ওই দিন-ঘণ্টায় নিট বিক্রি (Return বাদে) তত বেশি — সংখ্যাও লেখা আছে, রঙই একমাত্র ইঙ্গিত নয়। ভিড়ের আগে স্টাফ ও Stock তৈরি রাখুন, ফাঁকা সময়ে ডেলিভারি/গোছগাছ সারুন। কোটেশন ধরা হয় না; সময় লেখা নেই এমন পুরনো বিক্রি কোনো ঘণ্টায় অনুমান করে বসানো হয় না।","ঘর যত গাঢ়, ওই দিন-ঘণ্টায় নিট বিক্রি (ফেরত বাদে) তত বেশি — সংখ্যাও লেখা আছে, রঙই একমাত্র ইঙ্গিত নয়। ভিড়ের আগে কর্মী ও মজুদ তৈরি রাখুন, ফাঁকা সময়ে ডেলিভারি/গোছগাছ সারুন। কোটেশন ধরা হয় না; সময় লেখা নেই এমন পুরনো বিক্রি কোনো ঘণ্টায় অনুমান করে বসানো হয় না।","The darker the cell, the higher the net sales (excluding returns) in that day-hour — numbers are also written, colour is not the only signal. Keep staff and stock ready before rushes, and do deliveries/tidying in quiet times. Quotations are not counted; old sales without a recorded time are not guessed into any hour."],
["এই সময়ে কোনো বিক্রি নেই — বিক্রি হলেই দিন-ঘণ্টা অনুযায়ী ভিড়ের ছবি এখানে দেখা যাবে। Date বাড়িয়ে (যেমন শেষ ২৮ দিন) দেখুন।","এই সময়ে কোনো বিক্রি নেই — বিক্রি হলেই দিন-ঘণ্টা অনুযায়ী ভিড়ের ছবি এখানে দেখা যাবে। তারিখ বাড়িয়ে (যেমন শেষ ২৮ দিন) দেখুন।","No sales in this period — once there are sales, the day-hour rush picture will show here. Extend the date (for example the last 28 days) and check."],
["🏪 শাখা তুলনা / Branch Comparison — কোন শাখা কেমন চলছে (2026-11-27 → 2026-12-26)","🏪 শাখা তুলনা — কোন শাখা কেমন চলছে (2026-11-27 → 2026-12-26)","🏪 Branch Comparison — how each branch is doing (2026-11-27 → 2026-12-26)"],
["সব শাখা মিলে নিট বিক্রি","সব শাখা মিলে নিট বিক্রি","Net sales across all branches"],
["(0 invoice · 1 শাখা · গড় বিল ৳0.00) · আগের একই-দৈর্ঘ্যের সময় (2026-10-28 → 2026-11-26) নিট ৳0.00","(0 চালান · 1 শাখা · গড় বিল ৳0.00) · আগের একই-দৈর্ঘ্যের সময় (2026-10-28 → 2026-11-26) নিট ৳0.00","(0 invoices · 1 branch · average bill ৳0.00) · previous same-length period (2026-10-28 → 2026-11-26) net ৳0.00"],
["এই browser-এ থাকা / sync হওয়া record Fromই হিসাব — অন্য শাখার বিক্রি এখানে sync না হলে দেখাবে না। Branch লেখা নেই এমন পুরনো record বর্তমান শাখায়, চেনা না গেলে UNKNOWN-এ যাবে — কোনো শাখায় চুপচাপ মেশানো হয় না। কোটেশন বিক্রিতে ধরা হয় না।","এই ব্রাউজারে থাকা / মিলিয়ে দেওয়া নথি থেকেই হিসাব — অন্য শাখার বিক্রি এখানে মিলিয়ে না দিলে দেখাবে না। শাখা লেখা নেই এমন পুরনো নথি বর্তমান শাখায়, চেনা না গেলে অজানা-তে যাবে — কোনো শাখায় চুপচাপ মেশানো হয় না। কোটেশন বিক্রিতে ধরা হয় না।","Calculated only from records in this browser / synced here — another branch's sales will not show unless synced here. Old records without a branch go to the current branch, or to UNKNOWN if unrecognisable — never silently mixed into a branch. Quotations are not counted as sales."],
["এই সময়ে কোনো বিক্রি নেই — বিক্রি হলেই শাখা অনুযায়ী তুলনা দেখা যাবে। অন্য শাখা যোগ হলে তার record sync হলেই এখানে আসবে।","এই সময়ে কোনো বিক্রি নেই — বিক্রি হলেই শাখা অনুযায়ী তুলনা দেখা যাবে। অন্য শাখা যোগ হলে তার নথি মিলিয়ে দিলেই এখানে আসবে।","No sales in this period — once there are sales, branch-wise comparison will show. When another branch is added, its records will appear here once synced."],
["📊 ABC / Dead-stock — কোন Product টাকা আনে, কোনটা তাকে আটকে আছে (শেষ 90 দিন)","📊 ABC / মৃত-মজুদ — কোন পণ্য টাকা আনে, কোনটা তাকে আটকে আছে (শেষ 90 দিন)","📊 ABC / Dead-stock — which products bring money, which are stuck on shelves (last 90 days)"],
["A = মোট বিক্রির প্রথম ~৮০% আনে এমন Product (কখনো stock-out নয়) · B = পরের ~১৫% · C = Due সব। Dead = Stock আছে কিন্তু 60+ দিন বিক্রি নেই — ওই টাকা তাকে আটকে আছে। Slow = বর্তমান গতিতে ৯০+ দিনের Stock।","A = মোট বিক্রির প্রথম ~৮০% আনে এমন পণ্য (কখনো মজুদ-শেষ নয়) · B = পরের ~১৫% · C = বাকি সব। মৃত = মজুদ আছে কিন্তু 60+ দিন বিক্রি নেই — ওই টাকা তাকে আটকে আছে। ধীর = বর্তমান গতিতে ৯০+ দিনের মজুদ।","A = products bringing the first ~80% of total sales (never out of stock) · B = next ~15% · C = all the rest. Dead = in stock but no sales for 60+ days — that money is stuck on shelves. Slow = 90+ days of stock at the current rate."],
["🧊 Dead: 29 Product · ৳1,95,510.00 আটকে (Stockের 100%)","🧊 মৃত: 29 পণ্য · ৳1,95,510.00 আটকে (মজুদের 100%)","🧊 Dead: 29 products · ৳1,95,510.00 stuck (100% of stock)"],
["এই সময়ে বিক্রি নেই — বিক্রি হলেই A/B/C ভাগ দেখা যাবে। Stock থাকা Product ততদিন Dead হিসেবে দেখাবে।","এই সময়ে বিক্রি নেই — বিক্রি হলেই A/B/C ভাগ দেখা যাবে। মজুদ থাকা পণ্য ততদিন মৃত হিসেবে দেখাবে।","No sales in this period — once there are sales, the A/B/C split will show. Products in stock will show as Dead until then."],
["বিক্রি (90d)","বিক্রি (90দিন)","Sales (90d)"],
["Net বিক্রি","নিট বিক্রি","Net sales"],
["লাভ (est.)","লাভ (আনুমানিক)","Profit (est.)"],
["আটকে থাকা টাকা","আটকে থাকা টাকা","Stuck money"],
["শেষ বিক্রি","শেষ বিক্রি","Last sale"],
["করণীয়","করণীয়","Action"],
["কখনো নয়","কখনো নয়","Never"],
["🏷 Discount/bundle করে ছাড়ুন","🏷 ছাড়/একত্রে দিয়ে ছাড়ুন","🏷 Clear with discount/bundle"],
["📒 হিসাব খাতা / Accounts Day-Book — 2026-12-26 → 2026-12-26","📒 হিসাব খাতা — 2026-12-26 → 2026-12-26","📒 Accounts Day-Book — 2026-12-26 → 2026-12-26"],
["বিক্রি","বিক্রি","Sales"],
["(0 invoice · VAT ৳0.00 · discount ৳0.00 · profit est. ৳0.00) · টাকা ঢুকেছে","(0 চালান · VAT ৳0.00 · ছাড় ৳0.00 · লাভ আনুমানিক ৳0.00) · টাকা ঢুকেছে","(0 invoices · VAT ৳0.00 · discount ৳0.00 · estimated profit ৳0.00) · money in"],
["· টাকা বেরিয়েছে","· টাকা বেরিয়েছে","· money out"],
["Due দেওয়া ৳0.00 · Due আদায় ৳0.00 · Return ৳0.00 · Purchase ৳0.00 (পরিশোধ ৳0.00 · Supplier Due +৳0.00) · Supplier পরিশোধ ৳0.00 · পেটি ক্যাশ +৳0.00 / −৳0.00","বাকি দেওয়া ৳0.00 · বাকি আদায় ৳0.00 · ফেরত ৳0.00 · কেনাকাটা ৳0.00 (পরিশোধ ৳0.00 · সরবরাহকারী বাকি +৳0.00) · সরবরাহকারী পরিশোধ ৳0.00 · খুচরা নগদ +৳0.00 / −৳0.00","Due given ৳0.00 · due collected ৳0.00 · returns ৳0.00 · purchases ৳0.00 (paid ৳0.00 · supplier due +৳0.00) · supplier payments ৳0.00 · petty cash +৳0.00 / −৳0.00"],
["এই সময়ে কোনো টাকার লেনদেন নেই।","এই সময়ে কোনো টাকার লেনদেন নেই।","No money transactions in this period."],
["👥 Cashier / Staff Performance — কে কত বেচলেন, To নজর দেবেন (2026-11-27 → 2026-12-26)","👥 ক্যাশিয়ার / কর্মী পারফরম্যান্স — কে কত বেচলেন, কোথায় নজর দেবেন (2026-11-27 → 2026-12-26)","👥 Cashier / Staff Performance — who sold how much, where to watch (2026-11-27 → 2026-12-26)"],
["মোট বিক্রি","মোট বিক্রি","Total sales"],
["(0 invoice · গড় বিল ৳0.00) · Return −৳0.00 · নিট","(0 চালান · গড় বিল ৳0.00) · ফেরত −৳0.00 · নিট","(0 invoices · average bill ৳0.00) · returns −৳0.00 · net"],
["· Due দেওয়া ৳0.00 · Cash ৳0.00 · ডিজিটাল ৳0.00","· বাকি দেওয়া ৳0.00 · নগদ ৳0.00 · ডিজিটাল ৳0.00","· due given ৳0.00 · cash ৳0.00 · digital ৳0.00"],
["⚠️ Signal মানে প্রমাণ নয় — শুধু To আগে দেখবেন তার ইঙ্গিত (কমপক্ষে ৫টি invoice হলে তবেই signal আসে)। পুরনো Returnে কে process করেছেন লেখা না থাকলে মূল বিBuyerর নামে ধরা হয়েছে।","⚠️ সংকেত মানে প্রমাণ নয় — শুধু কোথায় আগে দেখবেন তার ইঙ্গিত (কমপক্ষে ৫টি চালান হলে তবেই সংকেত আসে)। পুরনো ফেরতে কে প্রক্রিয়া করেছেন লেখা না থাকলে মূল বিক্রেতার নামে ধরা হয়েছে।","⚠️ A signal is not proof — only a hint of where to look first (signals appear only with at least 5 invoices). If an old return does not record who processed it, it is counted under the original seller."],
["এই সময়ে কোনো বিক্রি নেই — বিক্রি হলেই Staff অনুযায়ী হিসাব দেখা যাবে।","এই সময়ে কোনো বিক্রি নেই — বিক্রি হলেই কর্মী অনুযায়ী হিসাব দেখা যাবে।","No sales in this period — once there are sales, staff-wise accounts will show."],
["No returns yet — POS screen From invoice নম্বর দিয়ে Return নিন।","এখনো ফেরত নেই — POS পর্দা থেকে চালান নম্বর দিয়ে ফেরত নিন।","No returns yet — take a return from the POS screen using the invoice number."],
["রহিম উদ্দিন 120 pts, ফাতেমা বেগম 260 pts","রহিম উদ্দিন 120 পয়েন্ট, ফাতেমা বেগম 260 পয়েন্ট","Rahim Uddin 120 pts, Fatema Begum 260 pts"],
["🎟 Coupons / কুপন","🎟 কুপন","🎟 Coupons"],
["ঢাকা হোলসেল ট্রেডার্স ৳24,500.00 · মিরপুর ডিস্ট্রিবিউশন ৳8,200.00 · Fresh Foods BD ৳0.00","ঢাকা হোলসেল ট্রেডার্স ৳24,500.00 · মিরপুর ডিস্ট্রিবিউশন ৳8,200.00 · Fresh Foods BD ৳0.00","Dhaka Wholesale Traders ৳24,500.00 · Mirpur Distribution ৳8,200.00 · Fresh Foods BD ৳0.00"],
["🧮 Stock count & write-off / Stock ক্ষতি","🧮 মজুদ গণনা ও বাতিল / মজুদ ক্ষতি","🧮 Stock count & write-off / Stock loss"],
["এই মাসে ক্ষতি","এই মাসে ক্ষতি","Loss this month"],
["(write-off ৳0.00 · গণনায় কম ৳0.00) · গণনায় বেশি ৳0.00 · মিলেছে 0 pcs গণনা · সর্বমোট ক্ষতি ৳0.00 (0 pcs adjustment)","(বাতিল ৳0.00 · গণনায় কম ৳0.00) · গণনায় বেশি ৳0.00 · মিলেছে 0 pcs গণনা · সর্বমোট ক্ষতি ৳0.00 (0 pcs সমন্বয়)","(write-off ৳0.00 · count shortage ৳0.00) · count surplus ৳0.00 · matched 0 pcs counted · total loss ৳0.00 (0 pcs adjustment)"],
["এখনো কোনো write-off/count হয়নি — Inventory From করুন।","এখনো কোনো বাতিল/গণনা হয়নি — মজুদ থেকে করুন।","No write-off/count yet — do it from Inventory."],
["কোনো লোগো নেই — header ও memo/receipt-এ শুধু of the shop নাম দেখায়।","কোনো লোগো নেই — শিরোনাম ও স্মারক/রশিদে শুধু দোকানের নাম দেখায়।","No logo — only the shop name shows in the header and memo/receipt."],
["Owner / Owner (আপনি)","মালিক (আপনি)","Owner (you)"],
["শর্ত","শর্ত","Terms"],
["বন্ধ করুন","বন্ধ করুন","Close"],
["বর্তমান Plan:","বর্তমান পরিকল্পনা:","Current plan:"],
["এন্টারপ্রাইজ (Enterprise) · trial · প্রস্তাবিত দাম ৳2,500/মাস · ব্যবহার অনুযায়ী সাজেস্টেড:","এন্টারপ্রাইজ · পরীক্ষামূলক · প্রস্তাবিত দাম ৳2,500/মাস · ব্যবহার অনুযায়ী প্রস্তাবিত:","Enterprise · trial · proposed price ৳2,500/month · suggested by usage:"],
["বেসিক","বেসিক","Basic"],
["Renew: 2027-01-25 (30 দিন Due)","নবায়ন: 2027-01-25 (30 দিন বাকি)","Renew: 2027-01-25 (30 days due)"],
["ব্যবহার / Usage","ব্যবহার","Usage"],
["ব্যবহৃত","ব্যবহৃত","Used"],
["Limitহীন","সীমাহীন","Unlimited"],
["স্টাফ / Staff","কর্মী","Staff"],
["শাখা / Branches","শাখা","Branches"],
["এই মাসের ইনভয়েস / Invoices this month","এই মাসের চালান","Invoices this month"],
["ফিচার ম্যাট্রিক্স / Feature matrix","ফিচার তালিকা","Feature matrix"],
["ফিচার","ফিচার","Feature"],
["কোন Plan From","কোন পরিকল্পনা থেকে","From which plan"],
["বর্তমান Planে","বর্তমান পরিকল্পনায়","In current plan"],
["POS Billing ও Barcode / POS billing & barcode","POS বিল ও বারকোড","POS billing & barcode"],
["✅ আছে","✅ আছে","✅ Included"],
["Inventory ও Batch/Expiry / Inventory & batch/expiry","মজুদ ও ব্যাচ/মেয়াদ শেষ","Inventory & batch/expiry"],
["Due খাতা / Baki khata (credit)","বাকি খাতা (ধার)","Due ledger (credit)"],
["কোটেশন / Quotation","কোটেশন","Quotation"],
["বেসিক Report ও ডে-বুক / Reports & day-book","বেসিক প্রতিবেদন ও দিন-খাতা","Basic reports & day-book"],
["লয়্যালটি ও কুপন / Loyalty & coupons","আনুগত্য ও কুপন","Loyalty & coupons"],
["প্রো","প্রো","Pro"],
["গিফট Card / স্টোর credit / Gift cards / store credit","উপহার কার্ড / দোকান ক্রেডিট","Gift cards / store credit"],
["দাম নিয়ন্ত্রণ ও ইতিহাস / Price control & history","দাম নিয়ন্ত্রণ ও ইতিহাস","Price control & history"],
["দিন-শেষ ক্লোজিং (Z) / Day-end closing","দিন-শেষ বন্ধ (Z)","Day-end closing (Z)"],
["স্টাফ PIN ও রোল / Staff PIN & roles","কর্মী PIN ও ভূমিকা","Staff PIN & roles"],
["ABC / ডেড-Stock বিশ্লেষণ / ABC / dead-stock","ABC / মৃত-মজুদ বিশ্লেষণ","ABC / dead-stock analysis"],
["Supplier প্রাইস-লিস্ট ইমপোর্ট / Supplier price-list import","সরবরাহকারী দাম-তালিকা আমদানি","Supplier price-list import"],
["মাল্টি-ব্রাঞ্চ সিঙ্ক ও ট্রান্সফার / Multi-branch sync & transfer","একাধিক-শাখা মিলকরণ ও স্থানান্তর","Multi-branch sync & transfer"],
["এন্টারপ্রাইজ","এন্টারপ্রাইজ","Enterprise"],
["বন্ধ Dateের তালা / Period lock","বন্ধ তারিখের তালা","Period lock"],
["Cashier পারফরম্যান্স / Cashier performance","ক্যাশিয়ার পারফরম্যান্স","Cashier performance"],
["টপ Customer ও হিস্ট্রি / Top customers & history","শীর্ষ ক্রেতা ও ইতিহাস","Top customers & history"],
["⚠️ এখনো backup নেওয়া হয়নি — আজই একটা export করে নিরাপদ জায়গায় রাখুন।","⚠️ এখনো সংরক্ষণ নেওয়া হয়নি — আজই একটা রপ্তানি করে নিরাপদ জায়গায় রাখুন।","⚠️ No backup taken yet — export one today and keep it somewhere safe."],
["No petty-cash movements yet — rickshaw fare, bank deposit, change top-up এখানে লিখুন।","এখনো খুচরা নগদ চলাচল নেই — রিকশা ভাড়া, ব্যাংক জমা, খুচরা টাকা পূরণ এখানে লিখুন।","No petty-cash movements yet — record rickshaw fare, bank deposit and change top-up here."],
["এখনো catalog pull হয়নি।","এখনো তালিকা টানা হয়নি।","Catalog not pulled yet."],
["কোনো আসন্ন transfer অপেক্ষায় নেই। Pull catalog চাপলে HQ From আসন্ন transfer দেখাবে।","কোনো আসন্ন স্থানান্তর অপেক্ষায় নেই। তালিকা টানুন চাপলে প্রধান কার্যালয় থেকে আসন্ন স্থানান্তর দেখাবে।","No incoming transfer waiting. Press Pull catalog to show incoming transfers from HQ."],
["স্বাগতম, Owner / Owner (owner)","স্বাগতম, মালিক (মালিক)","Welcome, Owner (owner)"],
["Reports groups","রিপোর্টের দল","Reports groups"],
["কারণ বেছে দিন / Reason *","কারণ বেছে দিন","Choose a reason"],
["Split payment","পেমেন্ট","Split payment"],
["Collapse or expand this group","এই দল গুটিয়ে/খুলে রাখুন","Collapse or expand this group"],
["Demo","ডেমো","Demo"],
["Real / আসল","আসল","Real"],
["Shop code","দোকানের কোড","Shop code"],
["Membership Apps Script URL","মেম্বারশিপ অ্যাপস স্ক্রিপ্টের ঠিকানা","Membership Apps Script URL"],
["DHK-001","DHK-001","DHK-001"]
];
var TR_MAP={bn:{},en:{}};
TR_PAIRS.forEach(function(r){TR_MAP.bn[r[0]]=r[1];if(TR_MAP.bn[r[2]]===undefined)TR_MAP.bn[r[2]]=r[1];
  TR_MAP.en[r[0]]=r[2];if(TR_MAP.en[r[1]]===undefined)TR_MAP.en[r[1]]=r[2];});
/* generic words whose contextual translations collide */
[['সেভ করুন','Save'],['কাজ','Action'],['ধরন','Type'],['দিক','Direction'],['পর্যন্ত','To'],['কর্মীর নাম','Staff name']]
 .forEach(function(p){TR_MAP.en[p[0]]=p[1];TR_MAP.bn[p[1]]=p[0];});
var TR_PHRASE={bn:null,en:null};
function trPhraseRe(lang){
  if(TR_PHRASE[lang])return TR_PHRASE[lang];
  var seen={},parts=[],targets={};
  TR_PAIRS.forEach(function(r){var f=lang==='en'?r[1]:r[2],t=lang==='en'?r[2]:r[1];
    (targets[f]=targets[f]||{})[t]=1;});
  TR_PAIRS.forEach(function(r){
    var from=lang==='en'?r[1]:r[2];
    if(from&&from.length>=6&&!seen[from]&&Object.keys(targets[from]).length===1&&!/^[\d\s.,:%+\-\/()]+$/.test(from)){seen[from]=1;parts.push(from);}});
  parts.sort(function(a,b){return b.length-a.length;});
  var esc=function(x){return x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');};
  TR_PHRASE[lang]=new RegExp(parts.map(esc).join('|'),'g');
  return TR_PHRASE[lang];
}
var TR_UNITS=[['টি','pcs'],['কেজি','kg'],['লিটার','litre'],['গ্রাম','g'],['মিলি','ml'],['ডজন','dozen'],['প্যাকেট','packet'],['বক্স','box'],['মিটার','metre']];
/* Explicit composed-string fragments [bangla, english]. Applied with a
   word-boundary guard so a fragment never matches inside a longer word
   (the old unguarded fallback turned অব্যবহৃত into অUsed and বিক্রয়
   into বিCost). Inflected forms get their own row. */
var TR_PHRASE_EXTRA=[
['অব্যবহৃত','unused'],['বিক্রয়মূল্যে','at selling price'],['বিক্রয়মূল্য','selling price'],['আছে','is'],['পেটি','petty'],['খাতা','khata'],['তালিকা','list'],['বিশ্লেষণ','analysis'],['পারফরম্যান্স','performance'],['হিস্ট্রি','history'],['স্কোর','score'],['চক্র','cycle'],['লেনদেনের','of transactions'],['লেনদেন','transactions'],['গণনায়','in counting'],['গণনা','count'],['মিলেছে','matched'],['আংশিক','partial'],['বেড়েছে','increased'],['অভ্যন্তরীণ','internal'],['সরানো','transfer'],['অঙ্গীকার','commitment'],['সম্ভাব্য','possible'],['মার্জিন','margin'],['মূলধন','capital'],['অবশিষ্ট','residual'],['ঋণ','loan'],['অংশীদার','partner'],['ছবিই','picture'],['আজকের','today’s'],['মানদণ্ডগুলো','the benchmarks'],['সাধারণ','general'],['নিয়ম','rules'],['চূড়ান্ত','final'],['রায়','verdict'],['খাতটা','that head'],['ইস্যু','issued'],['বাদে','excluding'],['অনুযায়ী','according to'],['দুই','two'],['এটা','this'],['নয়','not'],['আসল','real'],['ঢোকে','enters'],['তাই','so'],['একই','the same'],['দুইবার','twice'],['বিক্রয়','sales'],['বিক্রিতে','in sales'],['বিক্রির','sales'],
['বিক্রি','sales'],['ক্রয়ের','purchase'],['ক্রয়ে','in purchase'],['ক্রয়','purchase'],
['দোকানের','the shop’s'],['কর্মীকে','to the employee'],['কোথায়','where'],
['পণ্যের','product'],['পণ্যে','products'],['পণ্য','products'],['সম্পদের','of assets'],
['সম্পদ','assets'],['অ্যাকাউন্টে','in the account'],['অ্যাকাউন্ট','account'],
['বেতনের','salary'],['বেতন','salary'],['খরচের','of expenses'],['খরচ','expenses'],
['সর্বমোট','grand total'],['সাবটোটাল','subtotal'],['মোট','total'],['বাজেট','budget'],
['ভাউচার','voucher'],['নিট','net'],['ফেরতে','in returns'],['ফেরত','returns'],
['বাকি','baki'],['দেওয়া','given'],['আদায়','collected'],['পরিশোধ','payment'],
['স্টকের','of stock'],['স্টক','stock'],['দাম','price'],['মূল্য','value'],
['লাভ','profit'],['ক্ষতি','loss'],['আয়','income'],['তারিখ','date'],['দিন','days'],
['জন','people'],['কিনেছেন','bought'],['নাম-করা','named'],['কার্ড','card'],
['গিফট','gift'],['দায়','liability'],['মজুদ','inventory'],['পাওনা','receivable'],
['দেয়','payable'],['ঋণাত্মক','negative'],['ধনাত্মক','positive'],['আনুমানিক','estimated'],
['অপেক্ষমাণ','pending'],['চেক','cheque'],['শিট','sheet'],['ব্যালান্স','balance'],
['নগদ','cash'],['প্রবাহ','flow'],['স্বাস্থ্য','health'],['শতাংশ','percent'],
['গড়','average'],['বিল','bill'],['তুলনায়','compared'],['আগের','previous'],
['উপরে','above'],['উপরের','above'],['নিচে','below'],['নিচের','below'],
['থেকে','from'],['পর্যন্ত','to'],['ক্যাশিয়ার','cashier'],
['ম্যানেজার','manager'],['মালিক','owner'],['ঝুলন্ত','held'],['মাসিক','monthly'],
['শিফট','shift'],['বন্ধ','closed'],['অবচয়','depreciation'],
['রেজিস্টার','register'],['রেজিস্টারের','of the register'],['চালানসহ','with challan'],
['চালান','challan'],['হিসাবরক্ষককে','to the accountant'],['বিয়োগফলই','difference is'],
['সরকারের','the government’s'],['ভবিষ্যতে','in future'],['দিতে হবে','must be given'],




['কারণ','reason'],['ছাড়','discount'],
['ঘণ্টা','hours'],['মাসে','per month'],
['মাসের','of the month'],





['বাকি','remaining']];
var TR_EXTRA_RE={bn:null,en:null};
function trExtraRe(lang){
  if(TR_EXTRA_RE[lang])return TR_EXTRA_RE[lang];
  var seen={},parts=[];
  TR_PHRASE_EXTRA.forEach(function(p){
    var from=lang==='en'?p[0]:p[1];
    if(from&&!seen[from]){seen[from]=1;parts.push(from);}
    if(lang==='bn'&&/^[a-z]/.test(from)){var cap=from.charAt(0).toUpperCase()+from.slice(1);
      if(!seen[cap]){seen[cap]=1;parts.push(cap);}}});
  parts.sort(function(a,b){return b.length-a.length;});
  var esc=function(x){return x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');};
  TR_EXTRA_RE[lang]=new RegExp(parts.map(esc).join('|'),'g');
  return TR_EXTRA_RE[lang];
}
function trExtraLookup(m,lang){
  for(var i=0;i<TR_PHRASE_EXTRA.length;i++){
    var p=TR_PHRASE_EXTRA[i];
    if(lang==='en'&&p[0]===m)return p[1];
    if(lang==='bn'&&(p[1]===m||p[1]===m.charAt(0).toLowerCase()+m.slice(1)))return p[0];}
  return m;
}
/* Boundary guard: a phrase may only replace a whole word/phrase, never
   the inside of a longer same-script word. */
function trBoundaryOk(whole,off,m,lang){
  var before=off>0?whole.charAt(off-1):'';
  var after=off+m.length<whole.length?whole.charAt(off+m.length):'';
  var re=lang==='en'?/[\u0980-\u09FF]/:/[A-Za-z]/;
  return !re.test(before)&&!re.test(after);
}
function translateString(str,lang){
  if(str==null)return str;
  var s=String(str),trim=s.trim();
  if(!trim)return s;
  var hit=(TR_MAP[lang]||{})[trim];
  if(hit!==undefined)return s.replace(trim,hit);
  /* composed dynamic strings: known UI phrases first, then explicit
     fragments for what remains, both boundary-guarded, then units */
  var out=s.replace(trPhraseRe(lang),function(m,off,whole){
    return trBoundaryOk(whole,off,m,lang)?((TR_MAP[lang]||{})[m]||m):m;});
  out=out.replace(trExtraRe(lang),function(m,off,whole){
    return trBoundaryOk(whole,off,m,lang)?trExtraLookup(m,lang):m;});
  TR_UNITS.forEach(function(u){
    if(lang==='en'){out=out.replace(new RegExp('(\\d)\\s*'+u[0]+'(?![\\u0980-\\u09FF])','g'),'$1 '+u[1]);
      out=out.replace(new RegExp('/'+u[0]+'(?![\\u0980-\\u09FF])','g'),'/'+u[1]);}
    else{out=out.replace(new RegExp('(\\d)\\s*'+u[1]+'\\b','g'),'$1 '+u[0]);
      out=out.replace(new RegExp('/'+u[1]+'\\b','g'),'/'+u[0]);}});
  return out;
}

/* Receipt paper formats: 58mm / 80mm thermal + A4. Pure spec so print
   layout is testable; unknown formats fall back to 80mm (previous default). */
function receiptFormatSpec(format){
  if(format===true||format==='a4')return{format:'a4',a4:true,page:'A4',margin:'14mm',width:'',fontPx:13,h1Px:20,logoMaxW:'170px',logoMaxH:'90px',imgPx:34,cellPad:'4px'};
  if(format==='58'||format===58)return{format:'58',a4:false,page:'58mm auto',margin:'2mm',width:'48mm',fontPx:9,h1Px:12,logoMaxW:'36mm',logoMaxH:'16mm',imgPx:22,cellPad:'2px'};
  return{format:'80',a4:false,page:'80mm auto',margin:'4mm',width:'72mm',fontPx:11,h1Px:15,logoMaxW:'48mm',logoMaxH:'24mm',imgPx:34,cellPad:'4px'};
}
var Pure={round2:round2,calcTotals:calcTotals,fefoAllocate:fefoAllocate,applyFefoToBatches:applyFefoToBatches,
  splitBalance:splitBalance,checkDuplicateTxn:checkDuplicateTxn,validatePayments:validatePayments,
  checkBakiLimit:checkBakiLimit,calcReturn:calcReturn,validateCashMovement:validateCashMovement,drawerExpected:drawerExpected,quotationStockEffect:quotationStockEffect,enqueueSale:enqueueSale,
  syncQueue:syncQueue,generateUUID:generateUUID,sanitizeBranchId:sanitizeBranchId,branchInvoice:branchInvoice,
  fnv1a:fnv1a,makeEvent:makeEvent,verifyEvent:verifyEvent,enqueueEvent:enqueueEvent,applyAcks:applyAcks,
  decideMasterUpdate:decideMasterUpdate,quotationNumber:quotationNumber,docPaymentSummary:docPaymentSummary,quotationStatus:quotationStatus,searchDocuments:searchDocuments,summarizeDocuments:summarizeDocuments,quotationConversionCheck:quotationConversionCheck,normalizeBdPhone:normalizeBdPhone,validateCustomer:validateCustomer,makeCustomer:makeCustomer,discountSync:discountSync,lineSync:lineSync,fillRemaining:fillRemaining,purchaseSync:purchaseSync,validateLogoDataUrl:validateLogoDataUrl,validateProductImageDataUrl:validateProductImageDataUrl,PRODUCT_IMAGE_MAX_CHARS:PRODUCT_IMAGE_MAX_CHARS,logoImgHtml:logoImgHtml,canAccess:canAccess,canDo:canDo,defaultScreenFor:defaultScreenFor,pinHash:pinHash,makeUser:makeUser,defaultUsers:defaultUsers,validateUserInput:validateUserInput,verifyPin:verifyPin,loginAttempt:loginAttempt,loginAttemptsLeft:loginAttemptsLeft,lastLoginFor:lastLoginFor,pinClearDue:pinClearDue,PIN_CLEAR_MS:PIN_CLEAR_MS,supervisorPinOk:supervisorPinOk,sessionExpired:sessionExpired,makeCashierSession:makeCashierSession,validateCashierSession:validateCashierSession,sessionFp:sessionFp,idleAutoLockDue:idleAutoLockDue,CASHIER_SESSION_MS:CASHIER_SESSION_MS,makeBackup:makeBackup,validateBackup:validateBackup,restoreBackup:restoreBackup,backupCounts:backupCounts,BACKUP_SCHEMA:BACKUP_SCHEMA,transferNumber:transferNumber,validateTransfer:validateTransfer,makeTransfer:makeTransfer,transferValue:transferValue,mergeCatalog:mergeCatalog,catalogPayload:catalogPayload,mergeCustomers:mergeCustomers,pendingInbound:pendingInbound,loyaltyCfg:loyaltyCfg,loyaltyEarn:loyaltyEarn,loyaltyRedeemCheck:loyaltyRedeemCheck,applyLoyalty:applyLoyalty,normalizeCouponCode:normalizeCouponCode,validateCouponInput:validateCouponInput,makeCoupon:makeCoupon,couponCheck:couponCheck,applyCouponUsage:applyCouponUsage,totalsWithCoupon:totalsWithCoupon,poNumber:poNumber,makePurchaseOrder:makePurchaseOrder,poStatus:poStatus,receivePurchaseOrder:receivePurchaseOrder,cancelPurchaseOrder:cancelPurchaseOrder,supplierPaymentCheck:supplierPaymentCheck,applySupplierPayment:applySupplierPayment,nextBackoffMs:nextBackoffMs,autoSyncRetryMs:autoSyncRetryMs,autoSyncDecision:autoSyncDecision,autoSyncStatus:autoSyncStatus,replayEvents:replayEvents,ean13CheckDigit:ean13CheckDigit,isValidEan13:isValidEan13,makeInternalBarcode:makeInternalBarcode,encodeCode128:encodeCode128,barcodeSvg:barcodeSvg,LABEL_SIZES:LABEL_SIZES,labelPlan:labelPlan,labelSearch:labelSearch,searchStock:searchStock,stockSearchSummary:stockSearchSummary,stockSearchNorm:stockSearchNorm,clampLabelQty:clampLabelQty,duplicateBarcodes:duplicateBarcodes,normalizeScannedCode:normalizeScannedCode,cameraScanDecision:cameraScanDecision,pwaInstallDecision:pwaInstallDecision,HELP_TOPICS:HELP_TOPICS,helpSearch:helpSearch,setupChecklist:setupChecklist,validateSetup:validateSetup,CAMERA_SCAN_COOLDOWN_MS:CAMERA_SCAN_COOLDOWN_MS,buildDayBook:buildDayBook,dayBookCsv:dayBookCsv,stockAdjustmentNumber:stockAdjustmentNumber,makeStockAdjustment:makeStockAdjustment,summarizeStockAdjustments:summarizeStockAdjustments,STOCK_WRITEOFF_REASONS:STOCK_WRITEOFF_REASONS,amountInWordsEn:amountInWordsEn,amountInWordsBn:amountInWordsBn,UNITS:UNITS,round3:round3,normalizeUnit:normalizeUnit,isFractionalUnit:isFractionalUnit,unitLabel:unitLabel,fmtQty:fmtQty,validateQtyForUnit:validateQtyForUnit,qtyForAmount:qtyForAmount,quickWeights:quickWeights,EXPENSE_HEADS:EXPENSE_HEADS,expenseHeadLabel:expenseHeadLabel,expenseHeadLabelLang:expenseHeadLabelLang,expenseNumber:expenseNumber,makeExpense:makeExpense,voidExpense:voidExpense,summarizeExpenses:summarizeExpenses,makeRecurringExpense:makeRecurringExpense,recurringDue:recurringDue,buildCustomerStatement:buildCustomerStatement,buildSupplierStatement:buildSupplierStatement,statementCsv:statementCsv,reorderCfg:reorderCfg,salesVelocity:salesVelocity,onOrderQty:onOrderQty,reorderPlan:reorderPlan,reorderGroups:reorderGroups,reorderCsv:reorderCsv,holdNumber:holdNumber,makeHold:makeHold,holdAge:holdAge,holdSummary:holdSummary,searchHolds:searchHolds,mergeCartLines:mergeCartLines,holdRecallCheck:holdRecallCheck,migrateHold:migrateHold,bakiDayDiff:bakiDayDiff,BAKI_BUCKETS:BAKI_BUCKETS,bakiAging:bakiAging,bakiAgingSummary:bakiAgingSummary,bakiReminder:bakiReminder,bakiAgingCsv:bakiAgingCsv,abcAnalysis:abcAnalysis,abcCsv:abcCsv,normalizeGiftCode:normalizeGiftCode,giftExpiryDate:giftExpiryDate,giftCardCode:giftCardCode,makeGiftCard:makeGiftCard,giftCardStatus:giftCardStatus,findGiftCard:findGiftCard,giftRedeemCheck:giftRedeemCheck,applyGiftRedeem:applyGiftRedeem,voidGiftCard:voidGiftCard,giftSummary:giftSummary,giftCsv:giftCsv,purchaseReturnNumber:purchaseReturnNumber,
  PURCHASE_RETURN_REASONS:PURCHASE_RETURN_REASONS,PURCHASE_RETURN_SETTLEMENTS:PURCHASE_RETURN_SETTLEMENTS,
  purchaseReturnReasonLabel:purchaseReturnReasonLabel,makePurchaseReturn:makePurchaseReturn,
  applyPurchaseReturnToSupplier:applyPurchaseReturnToSupplier,applySupplierCredit:applySupplierCredit,
  summarizePurchaseReturns:summarizePurchaseReturns,purchaseReturnCsv:purchaseReturnCsv,
  PRICE_CHANGE_REASONS:PRICE_CHANGE_REASONS,priceChangeNumber:priceChangeNumber,
  priceReasonLabel:priceReasonLabel,marginPct:marginPct,makePriceChange:makePriceChange,
  applyPriceChange:applyPriceChange,bulkPricePlan:bulkPricePlan,
  summarizePriceChanges:summarizePriceChanges,priceHistoryCsv:priceHistoryCsv,
  backupHealth:backupHealth,dataHealth:dataHealth,HANDOVER_VARIANCE_NOTE:HANDOVER_VARIANCE_NOTE,handoverNumber:handoverNumber,shiftHandoverSummary:shiftHandoverSummary,makeShiftHandover:makeShiftHandover,acceptShiftHandover:acceptShiftHandover,handoversCsv:handoversCsv,ownerDailySummary:ownerDailySummary,invoiceWhatsAppMemo:invoiceWhatsAppMemo,SNAPSHOT_KEEP:SNAPSHOT_KEEP,snapshotDateKey:snapshotDateKey,pruneSnapshotDates:pruneSnapshotDates,dailyBackupDecision:dailyBackupDecision,snapshotMeta:snapshotMeta,parseSupplierPriceList:parseSupplierPriceList,
  supplierPriceListTemplate:supplierPriceListTemplate,
  planSupplierPriceImport:planSupplierPriceImport,
  applySupplierPriceImport:applySupplierPriceImport,
  parseProductImport:parseProductImport,parseProductImportXlsx:parseProductImportXlsx,
  productImportTemplate:productImportTemplate,productImportTemplateXls:productImportTemplateXls,
  planProductImport:planProductImport,applyProductImport:applyProductImport,
  parseStaffLabel:parseStaffLabel,
  cashierPerformance:cashierPerformance,cashierCsv:cashierCsv,
  closingNumber:closingNumber,drawerForDate:drawerForDate,dayEndSummary:dayEndSummary,
  dayEndChecklist:dayEndChecklist,makeDayEndClosing:makeDayEndClosing,
  dayClosingsCsv:dayClosingsCsv,BD_DENOMINATIONS:BD_DENOMINATIONS,
  denominationCount:denominationCount,denominationText:denominationText,
  CUSTOMER_SEGMENTS:CUSTOMER_SEGMENTS,customerSegment:customerSegment,
  customerInsights:customerInsights,customerHistory:customerHistory,
  customerInsightsCsv:customerInsightsCsv,
  latestClosedDate:latestClosedDate,closedDateLock:closedDateLock,
  lockOverrideCheck:lockOverrideCheck,makeLockOverride:makeLockOverride,
  pendingReclose:pendingReclose,lockOverridesCsv:lockOverridesCsv,
  PLANS:PLANS,PLAN_TIERS:PLAN_TIERS,PLAN_FEATURES:PLAN_FEATURES,
  planRank:planRank,planDef:planDef,normalizePlan:normalizePlan,
  planCheck:planCheck,planUsage:planUsage,planLimitStatus:planLimitStatus,
  recommendedPlan:recommendedPlan,planSummary:planSummary,
  validatePlanChange:validatePlanChange,planCsv:planCsv,
  branchOfRecord:branchOfRecord,branchComparison:branchComparison,
  branchComparisonCsv:branchComparisonCsv,
  buildProfitLoss:buildProfitLoss,profitLossCsv:profitLossCsv,periodRange:periodRange,buildPeriodReport:buildPeriodReport,periodReportCsv:periodReportCsv,inputVatCalc:inputVatCalc,purchaseInputVat:purchaseInputVat,vatRegisters:vatRegisters,vatRegisterCsv:vatRegisterCsv,
  chequeNumber:chequeNumber,makeCheque:makeCheque,chequeDueState:chequeDueState,
  transitionCheque:transitionCheque,summarizeCheques:summarizeCheques,chequeCsv:chequeCsv,
  payrollNumber:payrollNumber,advanceNumber:advanceNumber,validMonthStr:validMonthStr,
  advanceBalance:advanceBalance,openAdvanceFor:openAdvanceFor,makeAdvance:makeAdvance,
  applyAdvanceRecovery:applyAdvanceRecovery,reverseAdvanceRecovery:reverseAdvanceRecovery,
  makePayroll:makePayroll,voidPayroll:voidPayroll,summarizePayroll:summarizePayroll,
  payrollCsv:payrollCsv,advanceCsv:advanceCsv,
  ACCOUNT_TYPES:ACCOUNT_TYPES,ACCOUNT_TXN_TYPES:ACCOUNT_TXN_TYPES,
  accountNumber:accountNumber,accountTxnNumber:accountTxnNumber,
  maskAccountNo:maskAccountNo,makeMoneyAccount:makeMoneyAccount,
  accountTxnEffect:accountTxnEffect,accountBalances:accountBalances,
  makeAccountTxn:makeAccountTxn,voidAccountTxn:voidAccountTxn,
  reconcileAccount:reconcileAccount,summarizeAccounts:summarizeAccounts,
  moneyAccountsCsv:moneyAccountsCsv,accountTxnsCsv:accountTxnsCsv,
  ASSET_CATEGORIES:ASSET_CATEGORIES,assetNumber:assetNumber,
  makeFixedAsset:makeFixedAsset,assetMonthlyDepreciation:assetMonthlyDepreciation,
  assetBookValue:assetBookValue,depreciationPlan:depreciationPlan,
  disposeAsset:disposeAsset,summarizeAssets:summarizeAssets,
  fixedAssetsCsv:fixedAssetsCsv,
  HEAT_WEEKDAYS:HEAT_WEEKDAYS,heatHourLabel:heatHourLabel,
  salesHeatmap:salesHeatmap,salesHeatmapCsv:salesHeatmapCsv,
  buildBalanceSheet:buildBalanceSheet,balanceSheetCsv:balanceSheetCsv,
  buildCashFlow:buildCashFlow,cashFlowCsv:cashFlowCsv,
  buildFinancialRatios:buildFinancialRatios,
  financialRatiosCsv:financialRatiosCsv,
  productProfitability:productProfitability,
  productProfitabilityCsv:productProfitabilityCsv,TR_PAIRS:TR_PAIRS,translateString:translateString,
  POS_PAGE_SIZE:POS_PAGE_SIZE,paginateList:paginateList,pageWindow:pageWindow,receiptFormatSpec:receiptFormatSpec};
if(typeof module!=='undefined'&&module.exports){module.exports=Pure;}
if(typeof window!=='undefined'){window.POSLogic=Pure;}

/* ---------- Browser UI (skipped in Node) ---------- */
if(typeof document!=='undefined'){
var LS_KEY='supershop_pos_v1';
var IMG=function(id){return 'https://images.unsplash.com/photo-'+id+'?auto=format&fit=crop&w=400&q=80';};
function seed(){
  var today=new Date(); function d(offset){var x=new Date(today);x.setDate(x.getDate()+(Number(offset)||0));return x.toISOString().slice(0,10);}
  var P=[
   ['P01','মিনিকেট চাল ৫ কেজি','Miniket Rice 5kg','8801001000011','চাল ও ডাল',420,495,470,0,48,10,'1586201375761-83865001e31c',90],
   ['P02','নাজিরশাইল চাল ১ কেজি','Nazirshail Rice 1kg','8801001000028','চাল ও ডাল',72,85,80,0,120,20,'1586201375761-83865001e31c',80],
   ['P03','মসুর ডাল ১ কেজি','Red Lentil 1kg','8801001000035','চাল ও ডাল',118,140,132,0,65,15,'1515543904379-3d757afe72e4',120],
   ['P04','সয়াবিন তেল ৫ লিটার','Soybean Oil 5L','8801001000042','তেল ও মসলা',780,895,860,5,36,8,'1474979266404-7eaacbcd87c5',180],
   ['P05','সরিষার তেল ১ লিটার','Mustard Oil 1L','8801001000059','তেল ও মসলা',255,300,285,5,42,10,'1474979266404-7eaacbcd87c5',150],
   ['P06','চিনি ১ কেজি','Sugar 1kg','8801001000066','তেল ও মসলা',108,125,118,0,8,20,'1581441363689-1790c1c5a2c8',200],
   ['P07','লবণ ১ কেজি','Salt 1kg','8801001000073','তেল ও মসলা',32,42,38,0,90,20,'1626200419199-391ae4be7a41',300],
   ['P08','হলুদ গুঁড়া ২০০ গ্রাম','Turmeric Powder 200g','8801001000080','তেল ও মসলা',58,75,68,5,55,12,'1615485500834-bc10199bc727',160],
   ['P09','তরল দুধ ১ লিটার','Liquid Milk 1L','8801001000097','দুধ ও ডিম',82,95,90,0,28,10,'1550583724-b2692b85b150',4],
   ['P10','ডিম ১২টি','Eggs 12 pcs','8801001000103','দুধ ও ডিম',132,155,145,0,40,10,'1582722872445-44dc5f7e3c8f',12],
   ['P11','পাউরুটি বড়','White Bread Large','8801001000110','দুধ ও ডিম',48,60,55,5,22,8,'1509440159596-0249088772ff',3],
   ['P12','দই ৫০০ গ্রাম','Yogurt 500g','8801001000127','দুধ ও ডিম',72,90,82,5,18,6,'1488477181946-6428a0291777',6],
   ['P13','চানাচুর ৩০০ গ্রাম','Chanachur 300g','8801001000134','স্ন্যাকস',68,90,80,15,70,15,'1566478989037-eec170784d0b',60],
   ['P14','বিস্কুট ফ্যামিলি প্যাক','Biscuit Family Pack','8801001000141','স্ন্যাকস',95,120,110,15,6,15,'1499636136210-6f4ee915583e',45],
   ['P15','ইনস্ট্যান্ট নুডলস ৮ প্যাক','Instant Noodles 8pk','8801001000158','স্ন্যাকস',150,185,170,15,44,10,'1585032226651-759b368d7246',90],
   ['P16','চা পাতা ৪০০ গ্রাম','Tea Leaves 400g','8801001000165','পানীয়',185,230,215,5,33,8,'1544787219-7f47ccb76574',240],
   ['P17','কফি ১০০ গ্রাম','Coffee 100g','8801001000172','পানীয়',240,320,290,15,20,6,'1559056199-641a0ac8b55e',180],
   ['P18','মিনারেল ওয়াটার ২ লিটার','Mineral Water 2L','8801001000189','পানীয়',28,40,35,15,110,24,'1548839140-29a749e1cf4d',365],
   ['P19','কাপড় ধোয়ার পাউডার ১ কেজি','Detergent Powder 1kg','8801001000196','পরিষ্কার',165,210,195,15,38,8,'1610557892470-55d9e80cf0bce',365],
   ['P20','বাসন ধোয়ার লিকুইড','Dishwash Liquid 500ml','8801001000202','পরিষ্কার',78,105,95,15,46,10,'1585421514738-01798e348b17',300],
   ['P21','সাবান ১০০ গ্রাম','Bath Soap 100g','8801001000219','ব্যক্তিগত যত্ন',42,58,52,15,85,20,'1600857544200-b2f666a9a2ec',400],
   ['P22','শ্যাম্পু ৩৪০ মিলি','Shampoo 340ml','8801001000226','ব্যক্তিগত যত্ন',210,285,260,15,26,8,'1556228720-195a672e8a03',400],
   ['P23','টুথপেস্ট ২০০ গ্রাম','Toothpaste 200g','8801001000233','ব্যক্তিগত যত্ন',118,155,140,15,52,12,'1559591937-abc3a5f04e63',400],
   ['P24','ফ্রোজেন পরোটা ১০টি','Frozen Paratha 10pcs','8801001000240','হিমায়িত',140,180,165,5,30,8,'1565557623262-b51c2513a641',30],
   ['P25','মুরগি ১ কেজি (ফ্রোজেন)','Frozen Chicken 1kg','8801001000257','হিমায়িত',285,340,320,0,16,6,'1587593810167-a84920ea0781',20],
   ['P26','আটা ২ কেজি','Atta Flour 2kg','8801001000264','চাল ও ডাল',105,128,120,0,58,12,'1509440159596-0249088772ff',60],
   ['P27','খোলা মিনিকেট চাল (কেজি)','Loose Miniket Rice (per kg)','8801001000271','চাল ও ডাল',78,92,88,0,250.5,30,'1586201375761-83865001e31c',60,'kg'],
   ['P28','খোলা চিনি (কেজি)','Loose Sugar (per kg)','8801001000288','তেল ও মসলা',102,118,112,0,80,15,'1581441363689-1790c1c5a2c8',120,'kg'],
   ['P29','খোলা সয়াবিন তেল (লিটার)','Loose Soybean Oil (per litre)','8801001000295','তেল ও মসলা',165,185,178,5,60,10,'1474979266404-7eaacbcd87c5',90,'litre']
  ];
  /* P columns: id,nameBn,nameEn,barcode,category,cost,price,wholesale,vatRate,stock,lowAt,imageId,expiryDays[,unit] */
  var products=P.map(function(r,i){
    var half=Math.floor(r[9]/2);
    return {id:r[0],nameBn:r[1],nameEn:r[2],barcode:r[3],category:r[4],cost:r[5],price:r[6],wholesale:r[7],
      vatRate:r[8],stock:r[9],lowAt:r[10],unit:r[13]||'pcs',image:IMG(r[11]),
      supplierId:(r[4]==='দুধ ও ডিম'||r[4]==='হিমায়িত')?'S03':(r[4]==='পরিষ্কার'||r[4]==='ব্যক্তিগত যত্ন')?'S02':'S01',
      parLevel:Math.round(r[10]*3),leadDays:(r[4]==='দুধ ও ডিম')?1:2,
      packSize:(r[13]==='kg'||r[13]==='litre')?5:((r[9]>=40)?12:6),
      batches:[{id:r[0]+'-B1',qty:half,expiry:d(Math.min(r[12],14)),cost:r[5]},
               {id:r[0]+'-B2',qty:r[9]-half,expiry:d(r[12]),cost:r[5]}]};
  });
  return {
    products:products,
    customers:[
      {id:'C01',name:'রহিম উদ্দিন',phone:'01711000001',balance:1450,limit:5000,points:120,loyaltyLedger:[{date:d(-6),type:'earn',points:120,note:'Opening points'}],ledger:[{date:d(-6),type:'baki',amount:1450,note:'Opening baki'}]},
      {id:'C02',name:'ফাতেমা বেগম',phone:'01822000002',balance:3200,limit:4000,points:260,loyaltyLedger:[{date:d(-12),type:'earn',points:260,note:'Opening points'}],ledger:[{date:d(-12),type:'baki',amount:3200,note:'Opening baki'}]},
      {id:'C03',name:'করিম শেখ',phone:'01933000003',balance:0,limit:10000,points:0,loyaltyLedger:[],ledger:[]},
      {id:'C04',name:'নুসরাত জাহান',phone:'01644000004',balance:780,limit:3000,ledger:[{date:d(-3),type:'baki',amount:780,note:'Opening baki'}]},
      {id:'C05',name:'Walk-in Customer',phone:'',balance:0,limit:0,walkIn:true,ledger:[]}
    ],
    suppliers:[
      {id:'S01',name:'ঢাকা হোলসেল ট্রেডার্স',phone:'01755000011',due:24500,creditBalance:0,ledger:[]},
      {id:'S02',name:'মিরপুর ডিস্ট্রিবিউশন',phone:'01866000012',due:8200,creditBalance:0,ledger:[]},
      {id:'S03',name:'Fresh Foods BD',phone:'01977000013',due:0,creditBalance:0,ledger:[]}
    ],
    coupons:[{id:'CPN-WELCOME10',code:'WELCOME10',type:'percent',value:10,minBill:500,maxDiscount:200,startDate:'',endDate:'',usageLimit:0,perCustomerLimit:0,active:true,usedCount:0,usage:[]},{id:'CPN-FLAT50',code:'FLAT50',type:'flat',value:50,minBill:1000,maxDiscount:0,startDate:'',endDate:'',usageLimit:100,perCustomerLimit:1,active:true,usedCount:0,usage:[]}],sales:[],quotations:[],quoteSeq:0,purchases:[],purchaseOrders:[],poSeq:0,supplierPayments:[],returns:[],transfers:[],transferSeq:0,stockAdjustments:[],adjSeq:0,expenses:[],expenseSeq:0,recurringExpenses:[{id:'REC-RENT',head:'rent',amount:15000,payee:'দোকান মালিক / Shop owner',dueDay:1,active:true},{id:'REC-SALARY',head:'salary',amount:18000,payee:'স্টাফ বেতন / Staff salary',dueDay:5,active:true},{id:'REC-ELEC',head:'utilities',amount:3500,payee:'বিদ্যুৎ বিল / Electricity',dueDay:10,active:true}],cashMovements:[],audit:[],queue:[],outbox:[],deadLetter:[],deviceSeq:0,holds:[],holdSeq:0,giftCards:[{id:'GC-MAIN-000001-DEMO',code:'GC-MAIN-000001-DEMO',branchId:'MAIN',amount:1000,balance:650,method:'cash',txnId:'',buyer:'রহিম উদ্দিন',recipient:'ঈদ উপহার (demo)',phone:'01711000001',note:'Demo card — checkout-এ code বসিয়ে test করুন',customerId:'C01',sourceInvoice:'',issuedDate:d(-20),expiryDate:d(345),expiryMonths:12,voided:false,voidReason:'',voidedAt:'',ledger:[{date:d(-20),type:'issue',amount:1000,note:'Issued via cash'},{date:d(-5),type:'redeem',amount:-350,note:'demo'}]}],giftSeq:1,purchaseReturns:[],prtSeq:0,priceChanges:[],priceSeq:0,dayClosings:[],closingSeq:0,cheques:[],chequeSeq:0,payrolls:[],payrollSeq:0,staffAdvances:[],advanceSeq:0,moneyAccounts:[],accountSeq:0,accountTxns:[],accountTxnSeq:0,
    handovers:[],handoverSeq:0,fixedAssets:[{id:'AST-MAIN-0001',branchId:'MAIN',name:'ডিসপ্লে ফ্রিজ (demo)',category:'fridge',cost:85000,salvage:5000,lifeMonths:96,purchaseDate:d(-540),location:'দোকানের সামনে',serial:'FR-DEMO-01',note:'Demo asset',status:'active',disposedDate:'',disposalProceeds:0,disposalNote:'',by:'',createdAt:''},{id:'AST-MAIN-0002',branchId:'MAIN',name:'তাক ও গন্ডোলা সেট (demo)',category:'shelf',cost:120000,salvage:10000,lifeMonths:120,purchaseDate:d(-720),location:'পুরো দোকান',serial:'',note:'Demo asset',status:'active',disposedDate:'',disposalProceeds:0,disposalNote:'',by:'',createdAt:''},{id:'AST-MAIN-0003',branchId:'MAIN',name:'POS কম্পিউটার + প্রিন্টার (demo)',category:'pos',cost:65000,salvage:5000,lifeMonths:60,purchaseDate:d(-365),location:'ক্যাশ কাউন্টার',serial:'POS-DEMO-01',note:'Demo asset',status:'active',disposedDate:'',disposalProceeds:0,disposalNote:'',by:'',createdAt:''}],assetSeq:3,lockOverrides:[],plan:{tier:'enterprise',status:'trial',billingCycle:'monthly',startedAt:d(0),renewsAt:d(30),enforcement:false},syncedUuids:[],users:defaultUsers('1234'),
    settings:{shopName:'আল-মদিনা সুপার শপ',shopNameEn:'Al-Madina Super Shop',address:'মিরপুর ১০, ঢাকা-১২১৬',bin:'001234567-0101',vatDefault:5,sheetUrl:'',managerPin:'1234',branchId:'MAIN',branchName:'Main Branch',branchToken:'',deviceId:'',logo:'',autoSync:false,lastSyncAt:'',receiptSize:'',setupDoneAt:'',membershipMode:'demo',shopCode:'DEMO',membershipApiUrl:'',subscription:null,loyaltyEarnPer100:1,loyaltyPointValue:1,loyaltyMinRedeem:50,loyaltyMaxPct:20,expenseBudgets:{rent:15000,salary:20000,utilities:5000,internet:1500,transport:3000,marketing:2000}},
    shift:{open:false,float:0,openedAt:null},
    lang:'bn',onlineOverride:true
  };
}
var state;
try{state=JSON.parse(localStorage.getItem(LS_KEY))||seed();}catch(e){state=seed();} /* initial load; all later writes go through DataLayer */
if(!state.products||!state.products.length)state=seed();
state.products.forEach(function(p){p.unit=normalizeUnit(p.unit);p.stock=round3(p.stock);
  var rc=reorderCfg(p);p.parLevel=rc.parLevel;p.leadDays=rc.leadDays;p.packSize=rc.packSize;
  if(typeof p.supplierId!=='string')p.supplierId='';}); // units + reorder defaults for older saved products
state.customers.forEach(function(c){if(c.walkIn===undefined)c.walkIn=(c.id==='C05'||!c.phone);if(!Array.isArray(c.ledger))c.ledger=[];if(typeof c.points!=='number')c.points=0;if(!Array.isArray(c.loyaltyLedger))c.loyaltyLedger=[];if(!Array.isArray(c.reminders))c.reminders=[];});
if(!Array.isArray(state.quotations))state.quotations=[]; // quotations now saved (Sales/Quotation List)
if(typeof state.quoteSeq!=='number')state.quoteSeq=state.quotations.length;
if(!Array.isArray(state.returns))state.returns=[]; // migrate older saved state
if(!Array.isArray(state.cashMovements))state.cashMovements=[];
if(!Array.isArray(state.transfers))state.transfers=[];
if(state.coupons===undefined)state.coupons=[{id:'CPN-WELCOME10',code:'WELCOME10',type:'percent',value:10,minBill:500,maxDiscount:200,startDate:'',endDate:'',usageLimit:0,perCustomerLimit:0,active:true,usedCount:0,usage:[]},{id:'CPN-FLAT50',code:'FLAT50',type:'flat',value:50,minBill:1000,maxDiscount:0,startDate:'',endDate:'',usageLimit:100,perCustomerLimit:1,active:true,usedCount:0,usage:[]}];
if(!Array.isArray(state.coupons))state.coupons=[];state.coupons.forEach(function(c){if(!Array.isArray(c.usage))c.usage=[];if(typeof c.usedCount!=='number')c.usedCount=c.usage.length;if(c.active===undefined)c.active=true;});
if(typeof state.transferSeq!=='number')state.transferSeq=state.transfers.length;
if(!Array.isArray(state.purchaseOrders))state.purchaseOrders=[];
if(typeof state.poSeq!=='number')state.poSeq=state.purchaseOrders.length;
if(!Array.isArray(state.supplierPayments))state.supplierPayments=[];
if(!Array.isArray(state.stockAdjustments))state.stockAdjustments=[];
if(typeof state.adjSeq!=='number')state.adjSeq=state.stockAdjustments.length;
if(!Array.isArray(state.expenses))state.expenses=[];
if(typeof state.expenseSeq!=='number')state.expenseSeq=state.expenses.length;
if(state.recurringExpenses===undefined)state.recurringExpenses=[{id:'REC-RENT',head:'rent',amount:15000,payee:'দোকান মালিক / Shop owner',dueDay:1,active:true},{id:'REC-SALARY',head:'salary',amount:18000,payee:'স্টাফ বেতন / Staff salary',dueDay:5,active:true},{id:'REC-ELEC',head:'utilities',amount:3500,payee:'বিদ্যুৎ বিল / Electricity',dueDay:10,active:true}];
if(!Array.isArray(state.recurringExpenses))state.recurringExpenses=[];
(state.suppliers||[]).forEach(function(x){if(!Array.isArray(x.ledger))x.ledger=[];if(typeof x.creditBalance!=='number')x.creditBalance=0;});
if(!Array.isArray(state.outbox))state.outbox=[];
if(!Array.isArray(state.deadLetter))state.deadLetter=[];
if(typeof state.deviceSeq!=='number')state.deviceSeq=0;
if(!Array.isArray(state.holds))state.holds=[];
state.holds=state.holds.map(function(h,i){return migrateHold(h,i,state.settings&&state.settings.branchId);});
if(typeof state.holdSeq!=='number'||state.holdSeq<state.holds.length)state.holdSeq=state.holds.length;
if(!Array.isArray(state.giftCards))state.giftCards=[]; // existing shops start with no fake liability
if(typeof state.giftSeq!=='number'||state.giftSeq<state.giftCards.length)state.giftSeq=state.giftCards.length;
if(!Array.isArray(state.purchaseReturns))state.purchaseReturns=[]; // existing shops start with no debit notes
if(typeof state.prtSeq!=='number'||state.prtSeq<state.purchaseReturns.length)state.prtSeq=state.purchaseReturns.length;
if(!Array.isArray(state.priceChanges))state.priceChanges=[]; // price history starts empty, never invented
if(typeof state.priceSeq!=='number'||state.priceSeq<state.priceChanges.length)state.priceSeq=state.priceChanges.length;
if(!Array.isArray(state.dayClosings))state.dayClosings=[]; // closing history starts empty, never invented
if(typeof state.closingSeq!=='number'||state.closingSeq<state.dayClosings.length)state.closingSeq=state.dayClosings.length;
if(!Array.isArray(state.cheques))state.cheques=[]; // PDC register starts empty, never invented
if(typeof state.chequeSeq!=='number'||state.chequeSeq<state.cheques.length)state.chequeSeq=state.cheques.length;
if(!Array.isArray(state.payrolls))state.payrolls=[]; // payroll starts empty, never invented
if(typeof state.payrollSeq!=='number'||state.payrollSeq<state.payrolls.length)state.payrollSeq=state.payrolls.length;
if(!Array.isArray(state.staffAdvances))state.staffAdvances=[];
if(typeof state.advanceSeq!=='number'||state.advanceSeq<state.staffAdvances.length)state.advanceSeq=state.staffAdvances.length;
if(!Array.isArray(state.moneyAccounts))state.moneyAccounts=[]; // bank/MFS accounts start empty, never invented
if(typeof state.accountSeq!=='number'||state.accountSeq<state.moneyAccounts.length)state.accountSeq=state.moneyAccounts.length;
if(!Array.isArray(state.accountTxns))state.accountTxns=[];
if(typeof state.accountTxnSeq!=='number'||state.accountTxnSeq<state.accountTxns.length)state.accountTxnSeq=state.accountTxns.length;
if(!Array.isArray(state.fixedAssets))state.fixedAssets=[]; // asset register starts empty, never invented
if(typeof state.assetSeq!=='number'||state.assetSeq<state.fixedAssets.length)state.assetSeq=state.fixedAssets.length;
if(!Array.isArray(state.lockOverrides))state.lockOverrides=[]; // closed-date overrides start empty
if(!Array.isArray(state.handovers))state.handovers=[]; // handover history starts empty, never invented
if(typeof state.handoverSeq!=='number'||state.handoverSeq<state.handovers.length)state.handoverSeq=state.handovers.length;
state.plan=normalizePlan(state.plan); // membership scaffold: existing shops default enterprise trial, enforcement off
state.settings=state.settings||{};
if(!state.settings.branchId)state.settings.branchId='MAIN';
if(!state.settings.branchName)state.settings.branchName='Main Branch';
if(!state.settings.expenseBudgets||typeof state.settings.expenseBudgets!=='object')state.settings.expenseBudgets={rent:15000,salary:20000,utilities:5000,internet:1500,transport:3000,marketing:2000};
state.settings.autoSync=state.settings.autoSync===true; // demo default OFF; only a manual ON persists
if(state.settings.membershipMode!=='real')state.settings.membershipMode='demo';
if(typeof state.settings.shopCode!=='string'||!state.settings.shopCode)state.settings.shopCode='DEMO';
if(typeof state.settings.membershipApiUrl!=='string')state.settings.membershipApiUrl='';
if(!state.settings.subscription||typeof state.settings.subscription!=='object')state.settings.subscription=null;
if(typeof state.settings.lastSyncAt!=='string')state.settings.lastSyncAt='';
if(!state.settings.deviceId)state.settings.deviceId='DEV-'+generateUUID().slice(0,8).toUpperCase();
if(state.settings.loyaltyEarnPer100==null)state.settings.loyaltyEarnPer100=1;if(state.settings.loyaltyPointValue==null)state.settings.loyaltyPointValue=1;if(state.settings.loyaltyMinRedeem==null)state.settings.loyaltyMinRedeem=50;if(state.settings.loyaltyMaxPct==null)state.settings.loyaltyMaxPct=20;
if(typeof state.settings.logo!=='string'||!validateLogoDataUrl(state.settings.logo).ok)state.settings.logo='';
if(!Array.isArray(state.users)||!state.users.length)
  state.users=defaultUsers(state.settings.managerPin||'1234'); // existing manager PIN becomes the owner PIN
state.users.forEach(function(u){if(u.active===undefined)u.active=true;
  if(typeof u.fails!=='number')u.fails=0;if(typeof u.lockedUntil!=='number')u.lockedUntil=0;});
// migrate legacy offline sale queue into the event outbox (nothing is lost)
(state.queue||[]).forEach(function(sale){
  state.deviceSeq++;
  state.outbox=enqueueEvent(state.outbox,makeEvent({branchId:state.settings.branchId,
    deviceId:state.settings.deviceId,deviceSeq:state.deviceSeq,type:'SALE_CREATED',
    entityId:sale.invoice,payload:sale}));
});
state.queue=[];
/* DataLayer: the ONLY place screens' data touches storage. Swap this
   adapter for fetch() calls to a server/database (with membership login)
   later — screens, cart and reports keep working unchanged. */
var DataLayer={
  load:function(){try{return JSON.parse(localStorage.getItem(LS_KEY));}catch(e){return null;}},
  save:function(st){try{localStorage.setItem(LS_KEY,JSON.stringify(st));return true;}catch(e){return false;}},
  clear:function(){try{localStorage.removeItem(LS_KEY);}catch(e){}},
  exportBackup:function(st){return makeBackup(st);},
  importBackup:function(text){
    var obj; try{obj=JSON.parse(text);}catch(e){return {ok:false,errors:['File is not valid JSON']}; }
    return restoreBackup(obj);}
};
function save(){return DataLayer.save(state);}
/* Cashier session: minimal record in localStorage, absolute 12h from
   sign-in, restored across refresh/tab close inside that window.
   Manager/owner: nothing stored or restored — PIN every time, plus
   15-min idle auto-lock. Legacy sessionStorage record is discarded. */
var SESSION_KEY='supershop_pos_session',CASHIER_SESSION_KEY='supershop_pos_cashier_session_v1',
  currentUser=null,lastActiveMs=Date.now(),sessionIssuedAt=0,sessionExpiresAt=0;
function clearStoredSession(){
  try{localStorage.removeItem(CASHIER_SESSION_KEY);}catch(e){}
  try{sessionStorage.removeItem(SESSION_KEY);}catch(e){}}
try{try{sessionStorage.removeItem(SESSION_KEY);}catch(e){}
  var sess=JSON.parse(localStorage.getItem(CASHIER_SESSION_KEY)||'null');
  var restored=validateCashierSession(sess,state.users,Date.now());
  if(restored){currentUser=restored.user;sessionIssuedAt=restored.issuedAt;
    sessionExpiresAt=restored.expiresAt;lastActiveMs=Date.now();}
  else if(sess)clearStoredSession();
}catch(e){currentUser=null;clearStoredSession();}
function persistSession(){
  if(currentUser&&currentUser.role==='cashier'&&sessionExpiresAt>Date.now()){
    try{var rec={v:1,userId:currentUser.id,role:'cashier',
       issuedAt:sessionIssuedAt,expiresAt:sessionExpiresAt};
      var fp=sessionFp(currentUser); if(fp)rec.fp=fp;
      localStorage.setItem(CASHIER_SESSION_KEY,JSON.stringify(rec));}catch(e){}
  }else clearStoredSession();
}
function audit(action,detail){state.audit.unshift({at:new Date().toISOString(),action:action,detail:detail,
  by:currentUser?currentUser.name+' ('+currentUser.role+')':'—'});state.audit=state.audit.slice(0,200);}
function emitEvent(type,entityId,payload,baseVersion){
  state.deviceSeq=(state.deviceSeq||0)+1;
  var ev=makeEvent({branchId:state.settings.branchId,deviceId:state.settings.deviceId,
    deviceSeq:state.deviceSeq,type:type,entityId:entityId,baseVersion:baseVersion,payload:payload});
  state.outbox=enqueueEvent(state.outbox,ev);
  if(typeof queueAutoSync==='function')queueAutoSync(); // no-op while OFF
  return ev;
}
var labelQueue=[];var cart=[],activeCat='সব',posPage=1,posPageKey='',invFilter='all',isQuotation=false,lastSale=null,pendingQuoteId=null,histTab='sales',appliedCouponCode='';
var I18N={
 bn:{dashboard:'ড্যাশবোর্ড',pos:'POS / বিক্রি',history:'বিক্রি / কোটেশন',inventory:'ইনভেন্টরি',purchase:'ক্রয়',customers:'কাস্টমার / বাকি',reports:'রিপোর্ট',settings:'সেটিংস',help:'সাহায্য',
  todaySales:'আজকের বিক্রি',stockValue:'স্টকের মূল্য',lowStock:'কম স্টক',expiring:'মেয়াদ শেষের পথে',search:'নাম / বারকোড খুঁজুন… (Enter = বারকোড)',
  cart:'কার্ট',checkout:'চেকআউট / পেমেন্ট',hold:'হোল্ড',recall:'রিকল',quotation:'কোটেশন (স্টক কমবে না)',discount:'ডিসকাউন্ট %',
  total:'সর্বমোট',subtotal:'সাবটোটাল',vat:'ভ্যাট (অন্তর্ভুক্ত)',online:'অনলাইন',offline:'অফলাইন',queued:'কিউতে',sync:'সিঙ্ক করুন',
  addProduct:'পণ্য যোগ করুন',exportCsv:'CSV এক্সপোর্ট',shift:'শিফট',language:'ভাষা',customer:'কাস্টমার',baki:'বাকি',returns:'ফেরত / Return'},
 en:{dashboard:'Dashboard',pos:'POS / Sell',history:'Sales / Quotations',inventory:'Inventory',purchase:'Purchase',customers:'Customers / Baki',reports:'Reports',settings:'Settings',help:'Help',
  todaySales:"Today's Sales",stockValue:'Stock Value',lowStock:'Low Stock',expiring:'Expiring Soon',search:'Search name / barcode… (Enter = barcode)',
  cart:'Cart',checkout:'Checkout / Pay',hold:'Hold',recall:'Recall',quotation:'Quotation (no stock change)',discount:'Discount %',
  total:'Total',subtotal:'Subtotal',vat:'VAT (inclusive)',online:'Online',offline:'Offline',queued:'queued',sync:'Sync Now',
  addProduct:'Add Product',exportCsv:'Export CSV',shift:'Shift',language:'Language',customer:'Customer',baki:'Baki',returns:'Sales Return'}
};
function t(k){return (I18N[state.lang]||I18N.bn)[k]||k;}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function money(n){return '৳'+(Number(n)||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});}
function $(id){return document.getElementById(id);}
function isOnline(){return state.onlineOverride!==false && navigator.onLine;}
function daysTo(dateStr){return Math.ceil((new Date(dateStr)-new Date(new Date().toISOString().slice(0,10)))/86400000);}
function productById(id){return state.products.find(function(p){return p.id===id;});}
function toast(msg){var el=$('toast');el.textContent=translateString(msg,state.lang);el.classList.add('show');setTimeout(function(){el.classList.remove('show');},3200);}
function requirePin(reason){
  // A logged-in manager/owner is already authorised; a cashier needs a
  // supervisor (manager/owner) PIN typed in — standard POS override.
  if(currentUser&&canDo(currentUser.role,'override')){
    audit('manager_pin_ok',reason+' — authorised by role');save();return true;}
  var pin=window.prompt('Manager/Owner PIN required — '+reason);
  if(pin&&supervisorPinOk(state.users,pin)){audit('manager_pin_ok',reason+' — supervisor PIN');save();return true;}
  audit('manager_pin_fail',reason);save();toast('Wrong PIN — action cancelled');return false;
}

function guardClosedDate(date,action,opts){
  opts=opts||{};
  var lock=closedDateLock(state.dayClosings,date);
  if(!lock.locked)return true;
  var reason=window.prompt(lock.labelBn+'\nকারণ লিখুন (manager PIN লাগবে, পরে '+lock.date+' আবার বন্ধ করতে হবে) — '+action);
  if(reason===null){toast('বন্ধ তারিখে লেনদেন বাতিল — '+lock.date);return false;}
  var r=makeLockOverride(state.dayClosings,{date:date,action:action,reason:reason,
    branchId:state.settings.branchId,nowMs:Date.now(),
    by:currentUser?currentUser.name+' ('+currentUser.role+')':''});
  if(!r.ok){toast(r.errors.join(' · '));return false;}
  if(!opts.pinAlready&&!requirePin('closed-date override '+lock.date+' ('+action+')'))return false;
  if(!Array.isArray(state.lockOverrides))state.lockOverrides=[];
  state.lockOverrides.unshift(r.record);
  emitEvent('LOCK_OVERRIDE',r.record.id,r.record);
  audit('lock_override',r.record.id+' '+lock.date+' '+action+' — '+r.record.reason);
  toast('🔓 Override লেখা হয়েছে — কাজ শেষে Reports থেকে '+lock.date+' আবার বন্ধ (re-close) করুন');
  return true;
}

/* navigation */
function showScreen(name){
  if(!currentUser){lockApp(lastLockReason?lastLockReason.bn:null,lastLockReason?lastLockReason.en:null);return;}
  if(!canAccess(currentUser.role,name)){
    toast('এই screen-এ আপনার access নেই — '+currentUser.role+' role');
    name=defaultScreenFor(currentUser.role);}
  document.querySelectorAll('.screen').forEach(function(s){s.classList.toggle('active',s.id==='screen-'+name);});
  document.querySelectorAll('[data-nav]').forEach(function(b){b.classList.toggle('active',b.dataset.nav===name);});
  if(name==='dashboard'){renderDashboard();renderSetupPanel();}
  if(name==='pos')renderPOS();
  if(name==='inventory')renderInventory();
  if(name==='purchase')renderPurchase();
  if(name==='customers')renderCustomers();
  if(name==='history')renderHistory();
  if(name==='reports')renderReports();
  if(name==='settings'){logoDirty=false;pendingLogo='';renderSettings();}
  if(name==='help')renderHelp();
}

/* LB(bn,en): pick the current language in render code (new UI text). */
function LB(bn,en){return state.lang==='en'?en:bn;}
/* Seeded names like "Owner / মালিক": show only the current language side. */
function pickName(name){
  var parts=String(name||'').split(' / ');
  if(parts.length<2)return String(name||'');
  var bn=parts.filter(function(x){return /[\u0980-\u09FF]/.test(x);})[0];
  var en=parts.filter(function(x){return !/[\u0980-\u09FF]/.test(x);})[0];
  return state.lang==='en'?(en||name):(bn||name);}
function roleLabel(role){
  var m={owner:['মালিক','Owner'],manager:['ম্যানেজার','Manager'],
    cashier:['সেলসম্যান','Salesman']}[role];
  return m?LB(m[0],m[1]):String(role||'');}
var trObserver=null,trBusy=false;
function translateDom(root){
  if(!root||trBusy)return; trBusy=true;
  try{
    var lang=state.lang;
    root.querySelectorAll('[data-bn][data-en]').forEach(function(el){
      var v=lang==='en'?el.getAttribute('data-en'):el.getAttribute('data-bn');
      if(v!=null&&el.textContent!==v)el.textContent=v;});
    var walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:function(n){
      var p=n.parentNode; if(!p)return NodeFilter.FILTER_REJECT;
      var tag=p.nodeName;
      if(tag==='SCRIPT'||tag==='STYLE'||tag==='TEXTAREA')return NodeFilter.FILTER_REJECT;
      if(p.closest&&p.closest('[data-bn][data-en]'))return NodeFilter.FILTER_REJECT;
      if(p.closest&&p.closest('.baki-preview small'))return NodeFilter.FILTER_REJECT;
      /* Login identity/error/countdown are LB()-rendered pure already;
         the walker must not re-translate them (it turned the branch
         name "Main Branch" into "Main দিক" in Bangla mode, run61 live). */
      if(p.closest&&p.closest('#login-identity,#login-error,#login-pin-count,#login-countdown,#login-pin-status,#login-shield-row'))return NodeFilter.FILTER_REJECT;
      if(p.closest&&p.closest('#lbl-results,#lbl-status,#lbl-summary,#lbl-total,#lbl-queue,#lbl-preview,#inv-stock-summary,#inv-stock-category,#help-list,#help-search'))return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;}});
    var nodes=[]; while(walker.nextNode())nodes.push(walker.currentNode);
    nodes.forEach(function(n){var v=translateString(n.nodeValue,lang); if(v!==n.nodeValue)n.nodeValue=v;});
    root.querySelectorAll('[placeholder],[title],[aria-label]').forEach(function(el){
      ['placeholder','title','aria-label'].forEach(function(a){
        if(el.hasAttribute(a)){var v=translateString(el.getAttribute(a),lang);
          if(v!==el.getAttribute(a))el.setAttribute(a,v);}});});
  }finally{trBusy=false;}
}
function startLangObserver(){
  if(trObserver||typeof MutationObserver==='undefined')return;
  var queued=false;
  trObserver=new MutationObserver(function(){
    if(trBusy||queued)return; queued=true;
    requestAnimationFrame(function(){queued=false;translateDom(document.body);});});
  trObserver.observe(document.body,{childList:true,subtree:true,characterData:true});
}

function applyLang(){
  document.documentElement.lang=state.lang==='bn'?'bn':'en';
  document.querySelectorAll('[data-i18n]').forEach(function(el){el.textContent=t(el.dataset.i18n);});
  var s=$('pos-search'); if(s)s.placeholder=t('search');
  $('lang-toggle').textContent=state.lang==='bn'?'EN':'বাংলা';
  var ll=$('login-lang'); if(ll)ll.textContent=state.lang==='bn'?'EN':'বাংলা';
  translateDom(document.body);startLangObserver();
  if(typeof window!=='undefined'&&window.renderPwaStatus)window.renderPwaStatus();
  if($('help-list'))renderHelp();
  if($('setup-checklist'))renderSetupPanel();
  if($('data-health-list'))renderDataHealth();
  var lm=$('login-modal');
  if(lm&&lm.classList.contains('open')&&state.users){
    var sel=$('login-user'),keep=sel?sel.value:'';
    if(sel){var staffList=(typeof membershipVerified!=='undefined'&&membershipVerified&&membershipVerified.staff)
      ?membershipVerified.staff
      :state.users.filter(function(u){return u.active&&!u.membershipShopCode&&!/^STF-/.test(String(u.id));});
      sel.innerHTML=staffList.map(function(u){
      var nm2=pickName(u.name),rl2=roleLabel(u.role);return '<option value="'+esc(u.id)+'">'+esc(nm2===rl2?nm2:nm2+' — '+rl2)+'</option>';}).join('');
      if(keep)sel.value=keep;}
    updateLoginIdentity();updatePinDots();
    var le=$('login-error');
    if(le&&lastLockReason)le.textContent=LB(lastLockReason.bn,lastLockReason.en);}
  applyRoleUI();renderStatus();
  if(state.products&&$('lbl-product'))renderLabels();
  if(state.products&&$('ph-product'))renderProductPhoto();
  document.querySelectorAll('[data-prod-search]').forEach(function(box){
    box.placeholder=LB('পণ্যের নাম বা বারকোড লিখুন…','Type a product name or barcode…');});
  var iss=$('inv-stock-search');
  if(iss)iss.placeholder=LB('🔎 নাম / বারকোড / ক্যাটাগরি লিখুন… (যেমন: চাল, rice, বারকোড)',
    '🔎 Type name / barcode / category… (e.g. rice, চাল, barcode)');
}
/* Run87 Help screen: searchable topic cards from HELP_TOPICS (same source
   as the PDF manual). One topic open at a time; a jump button goes to the
   real screen when the role may open it. */
var HELP_GO={sale:'pos',barcode:'pos','product-add':'inventory',import:'inventory',
  stock:'inventory',baki:'customers',reports:'reports','day-end':'reports',
  sync:'settings',membership:'settings',print:'inventory',backup:'settings',setup:'settings','data-health':'settings',handover:'settings',owner:'dashboard'};
var helpOpenId='';
function renderHelp(){
  var box=$('help-list'); if(!box)return;
  var qEl=$('help-search');
  if(qEl)qEl.placeholder=LB('🔎 কী জানতে চান লিখুন… (যেমন: বাকি, বারকোড, রিপোর্ট)',
    '🔎 Type what you want to know… (e.g. baki, barcode, reports)');
  var list=helpSearch(HELP_TOPICS,qEl?qEl.value:'');
  if(!list.length){box.innerHTML='<p class="muted help-none">'+
    esc(LB('কিছু পাওয়া যায়নি — অন্য শব্দে খুঁজুন।','Nothing found — try another word.'))+'</p>';return;}
  box.innerHTML=list.map(function(tp){
    var open=helpOpenId===tp.id;
    var go=HELP_GO[tp.id];
    var goBtn=(go&&currentUser&&canAccess(currentUser.role,go))
      ?'<button type="button" class="btn btn-primary help-go" data-help-go="'+go+'">'+
        esc(LB('➡ এখনই খুলুন','➡ Open it now'))+'</button>':'';
    return '<div class="help-card'+(open?' open':'')+'">'+
      '<button type="button" class="help-head" data-help-topic="'+tp.id+'" aria-expanded="'+open+'">'+
      '<span class="help-ico" aria-hidden="true">'+tp.icon+'</span>'+
      '<span class="help-head-text"><strong>'+esc(LB(tp.bn,tp.en))+'</strong>'+
      '<small>'+esc(LB(tp.purposeBn,tp.purposeEn))+'</small></span>'+
      '<span class="help-chev" aria-hidden="true">'+(open?'▴':'▾')+'</span></button>'+
      (open?'<div class="help-body"><ol class="help-steps">'+
        tp.steps.map(function(st){return '<li>'+esc(LB(st[0],st[1]))+'</li>';}).join('')+
        '</ol><p class="help-tip">💡 '+esc(LB(tp.tipBn,tp.tipEn))+'</p>'+goBtn+'</div>':'')+
      '</div>';}).join('');
  box.querySelectorAll('[data-help-topic]').forEach(function(b){
    b.onclick=function(){helpOpenId=(helpOpenId===b.dataset.helpTopic)?'':b.dataset.helpTopic;renderHelp();};});
  box.querySelectorAll('[data-help-go]').forEach(function(b){
    b.onclick=function(){showScreen(b.dataset.helpGo);};});
}
function renderStatus(){
  var on=isOnline();
  $('net-chip').textContent=(on?'● '+t('online'):'● '+t('offline'))+' · '+state.outbox.length+' '+t('queued')+
    ' · '+LB('অটো সিঙ্ক ','Auto-sync ')+((membershipMode()==='real'||state.settings.autoSync===true)?'ON':'OFF');
  $('net-chip').className='chip '+(on?'chip-on':'chip-off');
  $('offline-toggle').checked=state.onlineOverride!==false;
  var pp=$('pos-online-pill');
  if(pp){pp.textContent=on?LB('● অনলাইন','● Online'):LB('● অফলাইন — পরে সিঙ্ক হবে','● Offline — will sync later');
    pp.className='pos-pill '+(on?'pos-pill-on':'pos-pill-off');}
  if(typeof renderAutoSyncStatus==='function')renderAutoSyncStatus();
  applyBranding();
}
/* Shop logo: pendingLogo/logoDirty hold an unsaved upload or removal from
   Settings; nothing changes in the header or on prints until Save. */
var pendingLogo='',logoDirty=false;
function applyBranding(){
  var name=state.lang==='bn'?state.settings.shopName:state.settings.shopNameEn;
  $('shop-title').textContent=name;$('shop-title').title=name;
  var mob=$('mobile-shop-title'); if(mob){mob.textContent=name;mob.title=name;}
  document.title=name+' — Super Shop POS';
  var logo=(state.settings.logo&&validateLogoDataUrl(state.settings.logo).ok)?state.settings.logo:'';
  [['shop-logo','brand-icon'],['shop-logo-mobile','brand-icon-mobile']].forEach(function(pair){
    var img=$(pair[0]); if(!img)return;
    if(logo){img.src=logo;img.alt=name;img.style.display='';}
    else{img.removeAttribute('src');img.style.display='none';}
    if(pair[1]&&$(pair[1]))$(pair[1]).style.display=logo?'none':'';
  });
  var loginLogo=$('login-logo');
  if(loginLogo){loginLogo.src=logo||'logo.svg';loginLogo.alt=name;}
  var loginSub=$('login-shop-name'); if(loginSub)loginSub.textContent=name;
}
function updateLogoPreview(){
  var effective=logoDirty?pendingLogo:(state.settings.logo||'');
  var img=$('set-logo-preview'); if(!img)return;
  if(effective){img.src=effective;img.style.display='';}
  else{img.removeAttribute('src');img.style.display='none';}
  $('set-logo-status').textContent=logoDirty
    ?(pendingLogo?LB('নতুন লোগো বেছে নেওয়া হয়েছে — Save settings চাপলেই header ও memo/receipt-এ বসবে।','New logo chosen — press Save settings and it appears in the header and memo/receipt.')
                 :LB('লোগো সরানো হবে — Save settings চাপলেই header ও memo/receipt থেকে উঠে যাবে।','Logo will be removed — press Save settings and it leaves the header and memo/receipt.'))
    :(effective?LB('বর্তমান লোগো — header ও memo/receipt-এ দেখাচ্ছে।','Current logo — showing in the header and memo/receipt.')
               :LB('কোনো লোগো নেই — header ও memo/receipt-এ শুধু দোকানের নাম দেখায়।','No logo — only the shop name shows in the header and memo/receipt.'));
  $('set-logo-remove').disabled=!effective;
}


/* ===== Membership production (run82) =====
   Demo stays separate: shop code DEMO verifies locally against the demo
   staff, auto-sync toggle defaults OFF. Real (paid) shop: shop code ->
   Verify (membership Apps Script) -> Owner/Manager/Salesman dropdown ->
   PIN verified server-side (salesman = cashier permissions). First real
   login lists ONLY Owner; the Owner then adds staff (server addStaff +
   local mirror). Expiry: 7-day read-only grace, then login blocked.
   Subscription management is NOT here — membership-admin.html (Omi only).
   Pure rules live in membership.js (window.PosMembership). */
var membershipVerified=null; /* {shopCode,shopName,subscription,staff,firstLogin} */
function memCore(){return (typeof window!=='undefined'&&window.PosMembership)||null;}
function membershipMode(){return state.settings.membershipMode==='real'?'real':'demo';}
function membershipApiUrl(){return String(state.settings.membershipApiUrl||'').trim();}
function memRoleToPos(role){return role==='salesman'?'cashier':role;}
function memRoleLabel(role){
  return {owner:LB('মালিক (Owner)','Owner'),manager:LB('ম্যানেজার (Manager)','Manager'),
    salesman:LB('সেলসম্যান (Salesman)','Salesman'),cashier:LB('ক্যাশিয়ার (Salesman)','Salesman')}[role]||role;}
function membershipSub(){return membershipVerified?membershipVerified.subscription
  :(state.settings.subscription||null);}
function membershipReadOnly(){
  var s=membershipSub(); return !!(s&&s.readOnly);}
function guardMembershipWrite(what){
  if(!membershipReadOnly())return true;
  toast(LB('⛔ মেয়াদ শেষ — গ্রেসে শুধু দেখা যাবে, নতুন বিক্রি/এন্ট্রি বন্ধ। রিনিউ করুন।',
    '⛔ Expired — read-only grace; new sales/entries are blocked. Please renew.'));
  return false;}
function renderMembershipBanner(){
  var el=$('membership-banner'); if(!el)return;
  var s=membershipSub();
  if(membershipMode()!=='real'||!s||s.code==='active'){el.hidden=true;el.textContent='';return;}
  var M=memCore(),label='';
  if(M&&s.expiresAt){var st=M.subscriptionStatus({expiresAt:s.expiresAt,
    status:s.code==='suspended'?'suspended':'active'},new Date().toISOString().slice(0,10));
    label=state.lang==='en'?st.labelEn:st.labelBn;}
  else label=s.code||'';
  el.hidden=false;
  el.className='membership-banner'+((s.code==='expired'||s.code==='suspended')?' is-blocked':'');
  el.textContent=(s.code==='grace'?'⏳ ':'💎 ')+label+
    (state.settings.shopCode?' · '+state.settings.shopCode:'');}
function membershipFetch(action,extra){
  var url=membershipApiUrl();
  if(!/^https:\/\/script\.google\.com\//.test(url))
    return Promise.reject(new Error(LB('Membership Apps Script URL সেট করা নেই (Settings → মেম্বারশিপ)',
      'Membership Apps Script URL is not set (Settings → Membership)')));
  var body=Object.assign({action:action},extra||{});
  return fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},
    body:JSON.stringify(body)}).then(function(r){return r.json();})
    .then(function(j){if(!j||!j.ok)throw new Error((j&&j.error)||'Membership server error');return j;});}
var lastLoginShopStatus=null;
function LBP(bn,en){return {bn:bn,en:en};}
function setLoginShopStatus(text,ok){
  var el=$('login-shop-status'); if(!el)return;
  lastLoginShopStatus=text?{text:text,ok:ok}:null;
  el.textContent=(text&&typeof text==='object')?(state.lang==='bn'?text.bn:text.en):(text||'');
  el.className='login-shop-status '+(ok===true?'is-ok':ok===false?'is-err':'');}
function refreshLoginShopStatus(){
  if(lastLoginShopStatus)setLoginShopStatus(lastLoginShopStatus.text,lastLoginShopStatus.ok);}
function fillLoginStaffOptions(list){
  var sel=$('login-user'); if(!sel)return;
  sel.innerHTML=(list||[]).map(function(u){
    var nm=pickName(u.name),rl=roleLabel(memRoleToPos(u.role));
    return '<option value="'+esc(u.id)+'">'+esc(nm===rl?nm:nm+' — '+rl)+'</option>';}).join('');
  updateLoginIdentity();updatePinDots();}
function verifyShopCode(){
  var M=memCore(),input=$('login-shop-code');
  var code=M?M.normalizeShopCode(input?input.value:''):String(input?input.value:'').toUpperCase().trim();
  if(input)input.value=code;
  if(membershipMode()==='demo'){
    if(code&&code!=='DEMO'&&code!==M.normalizeShopCode(state.settings.shopCode||'DEMO')){
      setLoginShopStatus(LBP('❌ সঠিক দোকানের কোড দিন',
        '❌ Enter the correct shop code'),false);
      return Promise.resolve(false);}
    membershipVerified={shopCode:'DEMO',shopName:state.settings.shopName,subscription:null,
      firstLogin:false,staff:state.users.filter(function(u){return u.active&&!u.membershipShopCode&&!/^STF-/.test(String(u.id));})};
    fillLoginStaffOptions(membershipVerified.staff);
    setLoginShopStatus(LBP('✅ দোকান যাচাই হয়েছে — কর্মী বেছে PIN দিন',
      '✅ Shop verified — pick staff and enter PIN'),true);
    var p=$('login-pin'); if(p&&!p.disabled)p.focus();
    return Promise.resolve(true);}
  if(!M||!M.validShopCode(code)){
    setLoginShopStatus(LBP('❌ সঠিক shop code দিন','❌ Enter a valid shop code'),false);
    return Promise.resolve(false);}
  setLoginShopStatus(LBP('⏳ যাচাই হচ্ছে…','⏳ Verifying…'),null);
  return membershipFetch('verifyShop',{shopCode:code}).then(function(j){
    membershipVerified={shopCode:code,shopName:(j.shop&&j.shop.shopName)||'',
      subscription:j.subscription||null,firstLogin:!!j.firstLogin,staff:j.staff||[]};
    state.settings.shopCode=code;state.settings.subscription=j.subscription||null;save();
    fillLoginStaffOptions(membershipVerified.staff);
    var s=j.subscription||{};
    if(s.code==='expired'||s.code==='suspended'||s.code==='none'){
      setLoginShopStatus(s.code==='suspended'
        ?LBP('⛔ সাবস্ক্রিপশন স্থগিত — provider-এর সঙ্গে যোগাযোগ করুন','⛔ Subscription suspended — contact the provider')
        :LBP('⛔ মেয়াদ ও গ্রেস শেষ — রিনিউ ছাড়া ঢোকা যাবে না','⛔ Subscription and grace ended — renewal required'),false);}
    else setLoginShopStatus(LBP(
      '✅ '+membershipVerified.shopName+' · '+(j.firstLogin?'প্রথম লগইন — শুধু Owner':'দোকান যাচাই হয়েছে')+
        (s.code==='grace'?' · ⏳ গ্রেসে শুধু দেখা যাবে':s.expiresAt?' · মেয়াদ '+s.expiresAt:''),
      '✅ '+membershipVerified.shopName+' · '+(j.firstLogin?'First login — Owner only':'Shop verified')+
        (s.code==='grace'?' · ⏳ read-only grace':s.expiresAt?' · until '+s.expiresAt:'')),true);
    renderMembershipBanner();
    var pin=$('login-pin'); if(pin&&!pin.disabled)pin.focus();
    return true;
  }).catch(function(e){
    membershipVerified=null;
    setLoginShopStatus('❌ '+e.message,false);return false;});}
function finishLogin(user,note){
  currentUser=user;lastActiveMs=Date.now();
  var cs=makeCashierSession(user,lastActiveMs);
  sessionIssuedAt=cs?cs.issuedAt:0;sessionExpiresAt=cs?cs.expiresAt:0;
  persistSession();
  audit('login_ok',user.name+' ('+user.role+')'+(note?' · '+note:'')+(cs?' · cashier 12h session':''));save();
  $('login-modal').classList.remove('open');$('login-error').textContent='';
  document.body.classList.remove('login-locked');setLoginShield(false);
  if(loginClockTimer){clearInterval(loginClockTimer);loginClockTimer=null;}
  clearLoginPin();updateLoginGate();renderMembershipBanner();
  applyRoleUI();showScreen(defaultScreenFor(user.role));
  var until=sessionExpiresAt?new Date(sessionExpiresAt):null;
  var hhmm=until?String(until.getHours()).padStart(2,'0')+':'+String(until.getMinutes()).padStart(2,'0'):'';
  maybeAutoSnapshot();
  toast(LB('স্বাগতম, ','Welcome, ')+pickName(user.name)+' ('+roleLabel(user.role)+')'+
    (until?LB(' · ১২ ঘণ্টার সেশন, '+bnDigits(hhmm)+' পর্যন্ত',' · 12-hour session until '+hhmm):''));}
function doRealLogin(){
  var sel=$('login-user'),pinEl=$('login-pin');
  if(!membershipVerified||membershipVerified.shopCode!==state.settings.shopCode){
    $('login-error').textContent=LB('আগে shop code দিয়ে Verify করুন','Verify the shop code first');
    var sc=$('login-shop-code'); if(sc)sc.focus(); return;}
  var s=membershipVerified.subscription||{};
  if(s.code==='expired'||s.code==='suspended'||s.code==='none'){
    $('login-error').textContent=LB('সাবস্ক্রিপশন চালু নেই — রিনিউ/provider-এর সঙ্গে যোগাযোগ করুন',
      'No active subscription — please renew / contact the provider');return;}
  if(!pinEl||pinEl.value.length<4){
    $('login-error').textContent=LB('PIN কমপক্ষে ৪ সংখ্যার দিন','Enter a PIN of at least 4 digits');return;}
  var staffId=sel?sel.value:'',pin=pinEl.value;
  var btn=$('login-btn'); if(btn)btn.disabled=true;
  membershipFetch('verifyPin',{shopCode:membershipVerified.shopCode,staffId:staffId,pin:pin})
  .then(function(j){
    if(btn)btn.disabled=false;
    membershipVerified.subscription=j.subscription||membershipVerified.subscription;
    state.settings.subscription=membershipVerified.subscription;
    var role=memRoleToPos(j.staff.role);
    var user=state.users.find(function(u){return u.id===j.staff.id;});
    if(!user){user=makeUser(j.staff.id,j.staff.name,role,pin,'salt-'+j.staff.id);
      state.users.push(user);}
    user.membershipShopCode=membershipVerified.shopCode;
    user.name=j.staff.name;user.role=role;user.active=true;
    user.salt='salt-'+user.id;user.pinHash=pinHash(pin,user.salt);
    user.fails=0;user.lockedUntil=0;
    save();finishLogin(user,'membership '+membershipVerified.shopCode);
  }).catch(function(e){
    if(btn)btn.disabled=false;
    audit('login_fail','membership '+membershipVerified.shopCode+' — '+e.message);save();
    $('login-error').textContent='❌ '+e.message;
    if(pinEl)pinEl.value='';updatePinDots();});}
function renderMembershipSettings(){
  if($('mem-mode'))$('mem-mode').value=membershipMode();
  if($('mem-shop-code'))$('mem-shop-code').value=state.settings.shopCode||'DEMO';
  if($('mem-api-url'))$('mem-api-url').value=membershipApiUrl();
  var el=$('mem-status'); if(!el)return;
  var M=memCore(),pol=M?M.syncPolicy(membershipMode(),state.settings.autoSync===true):null;
  var s=membershipSub();
  el.textContent=(membershipMode()==='real'
    ?LB('আসল মোড: অটো সিঙ্ক সবসময় চালু, টগল লুকানো। ','Real mode: auto-sync always on, toggle hidden. ')
    :LB('ডেমো মোড: অটো সিঙ্ক টগল বন্ধ থাকে, নিজে চালু করতে হয়। ','Demo mode: auto-sync toggle stays OFF until switched on. '))
    +(pol?(state.lang==='en'?pol.labelEn:pol.labelBn):'')
    +(s&&s.expiresAt?LB(' · মেয়াদ ',' · expires ')+s.expiresAt+' ('+s.code+')':'');}
function exitExportObject(){
  var M=memCore(); if(!M)return null;
  return M.exportAll({pos:state,admin:{
    shops:[{shopCode:state.settings.shopCode||'',shopName:state.settings.shopName,
      shopNameEn:state.settings.shopNameEn,address:state.settings.address,bin:state.settings.bin}],
    subscriptions:state.settings.subscription?[Object.assign(
      {shopCode:state.settings.shopCode},state.settings.subscription)]:[],
    payments:[],staff:[]}},new Date().toISOString());}

/* login / lock / staff (RBAC) */
function applyRoleUI(){
  document.querySelectorAll('[data-nav]').forEach(function(b){
    b.style.display=(currentUser&&canAccess(currentUser.role,b.dataset.nav))?'':'none';});
  var label=currentUser?pickName(currentUser.name)+' · '+roleLabel(currentUser.role):'';
  if(currentUser&&currentUser.role==='cashier'&&sessionExpiresAt){
    var d=new Date(sessionExpiresAt);
    var hhmm=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
    label+=' · 🕐 '+LB(bnDigits(hhmm)+' পর্যন্ত','until '+hhmm);}
  var chip=$('user-chip'); if(chip)chip.textContent=label;
  var mchip=$('mobile-user-chip'); if(mchip)mchip.textContent=label;
}
function bnDigits(s){return state.lang==='bn'
  ?String(s).replace(/[0-9]/g,function(d){return '০১২৩৪৫৬৭৮৯'[+d];}):String(s);}
var loginCountdownTimer=null;
function selectedLoginUser(){var sel=$('login-user');
  return sel?state.users.find(function(u){return u.id===sel.value;}):null;}
/* Gate the card by real state: a locked account cannot even type a PIN
   (live mm:ss countdown until it frees), and Sign-in stays disabled
   until a 4-6 digit PIN is present, so an accidental empty submit can
   never burn one of the 5 attempts. loginAttempt rules unchanged. */
function updateLoginGate(){
  var user=selectedLoginUser(),pin=$('login-pin'),btn=$('login-btn'),cd=$('login-countdown');
  var remain=user?Math.max(0,(Number(user.lockedUntil)||0)-Date.now()):0;
  var locked=remain>0;
  if(pin)pin.disabled=locked;
  if(btn)btn.disabled=locked||!pin||pin.value.length<4;
  if(cd){cd.hidden=!locked;
    if(locked){var s=Math.ceil(remain/1000);
      cd.textContent='⏳ '+bnDigits(String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0'));}}
  var modal=$('login-modal'),open=modal&&modal.classList.contains('open');
  if(locked&&open&&!loginCountdownTimer){
    loginCountdownTimer=setInterval(function(){
      var u=selectedLoginUser();
      if(!u||(Number(u.lockedUntil)||0)<=Date.now()){
        clearInterval(loginCountdownTimer);loginCountdownTimer=null;
        updateLoginIdentity();updatePinDots();
        var p=$('login-pin'); if(p&&!p.disabled)p.focus();return;}
      updateLoginIdentity();
    },500);}
  if((!locked||!open)&&loginCountdownTimer){
    clearInterval(loginCountdownTimer);loginCountdownTimer=null;}
}
function updatePinDots(){
  var pin=$('login-pin'),dots=$('login-pin-dots'); if(!dots)return;
  var n=pin?Math.min(pin.value.length,6):0;
  Array.prototype.forEach.call(dots.children,function(d,i){
    d.className=i<n?('filled'+(i===n-1?' latest':'')):'';});
  var cnt=$('login-pin-count');
  if(cnt)cnt.textContent=n?LB(bnDigits(n)+'টি সংখ্যা দেওয়া হয়েছে',
    n+(n===1?' digit':' digits')+' entered'):'';
  /* Premium ready-state: gold dots + status pill once the PIN is long
     enough to submit; before that it counts down the digits still
     needed. Length only — the digits themselves are never shown. */
  dots.classList.toggle('is-ready',n>=4);
  if(pin)pin.classList.toggle('is-ready',n>=4);
  var st=$('login-pin-status');
  if(st){st.classList.toggle('is-ready',n>=4&&!loginPinBlockNotice);
    st.classList.toggle('is-blocked',!!loginPinBlockNotice);
    st.classList.toggle('is-cleared',n===0&&loginPinClearedNotice&&!loginPinBlockNotice);
    st.textContent=loginPinBlockNotice?LB('⛔ PIN কপি/পেস্ট বন্ধ — নিজে টাইপ করুন','⛔ PIN copy/paste blocked — type it yourself')
      :n>=4?LB('✓ PIN প্রস্তুত','✓ PIN ready')
      :n>0?LB('আরও '+bnDigits(4-n)+'টি সংখ্যা',(4-n)+' more digit'+((4-n)===1?'':'s'))
      :loginPinClearedNotice?LB('⏳ PIN মুছে গেছে — আবার দিন','⏳ PIN cleared — enter again')
      :LB('৪–৬ সংখ্যার PIN','4–6 digit PIN');}
  var btn=$('login-btn'); if(btn)btn.classList.toggle('is-ready',n>=4);
  updateLoginGate();
}
var loginPinClearTimer=null,loginPinClearedNotice=false,loginPinBlockNotice=false;
function cancelLoginPinClear(){
  if(loginPinClearTimer){clearTimeout(loginPinClearTimer);loginPinClearTimer=null;}}
function armLoginPinClear(){
  cancelLoginPinClear();loginPinClearedNotice=false;loginPinBlockNotice=false;
  var pin=$('login-pin'); if(!pin||!pin.value)return;
  var typedAt=Date.now();
  loginPinClearTimer=setTimeout(function(){
    loginPinClearTimer=null;
    var m=$('login-modal'),p=$('login-pin');
    if(m&&m.classList.contains('open')&&p&&p.value&&pinClearDue(typedAt,Date.now())){
      loginPinClearedNotice=true;clearLoginPin();}
  },PIN_CLEAR_MS);
}
function clearLoginPin(){
  cancelLoginPinClear();
  var pin=$('login-pin'); if(pin){pin.value='';pin.removeAttribute('aria-invalid');}
  var dots=$('login-pin-dots'); if(dots)dots.classList.remove('is-error');
  updatePinDots();
}
var loginClockTimer=null;
function updateLoginClock(){
  var c=$('login-clock'); if(!c)return;
  var d=new Date(),hh=String(d.getHours()).padStart(2,'0'),mm=String(d.getMinutes()).padStart(2,'0');
  c.textContent='🕐 '+bnDigits(String(d.getDate()).padStart(2,'0')+'/'+String(d.getMonth()+1).padStart(2,'0')+' '+hh+':'+mm);
}
/* Shield row: real attempts-left pips (gold = still available, red
   hollow = burned by a wrong PIN) + live secure-session clock. */
function updateLoginShieldRow(user){
  var left=loginAttemptsLeft(user,Date.now());
  var locked=!!(user&&(Number(user.lockedUntil)||0)>Date.now());
  var at=$('login-attempts');
  if(at)at.textContent=locked?LB('🔒 অ্যাকাউন্ট লক আছে','🔒 Account locked')
    :LB('🛡️ আরও '+bnDigits(left)+' বার চেষ্টা বাকি',
        '🛡️ '+left+' attempt'+(left===1?'':'s')+' left before lock');
  var pips=$('login-pips');
  if(pips){pips.className='login-pips'+(locked?' is-locked':left<=2?' is-low':'');
    Array.prototype.forEach.call(pips.children,function(d,i){
      d.className=i<left?'on':'';});}
  updateLoginClock();
  var modal=$('login-modal'),open=modal&&modal.classList.contains('open');
  if(open&&!loginClockTimer)loginClockTimer=setInterval(updateLoginClock,15000);
  if(!open&&loginClockTimer){clearInterval(loginClockTimer);loginClockTimer=null;}
}
function updateLoginIdentity(){
  var sel=$('login-user'); if(!sel)return;
  var user=state.users.find(function(u){return u.id===sel.value;});
  var av=$('login-avatar'),nm=$('login-id-name'),rl=$('login-id-role');
  var lastEl=$('login-last');
  if(!user){if(nm)nm.textContent='—';if(rl)rl.textContent='—';if(lastEl)lastEl.textContent='';updateLoginShieldRow(null);updateLoginGate();return;}
  if(lastEl){var iso=lastLoginFor(state.audit,user);
    if(!iso)lastEl.textContent='🕘 '+LB('আগের সফল লগইনের রেকর্ড নেই','No previous successful sign-in on record');
    else{var ld=new Date(iso),nowD=new Date();
      var sameDay=ld.toDateString()===nowD.toDateString();
      var yest=new Date(nowD);yest.setDate(yest.getDate()-1);
      var when=sameDay?LB('আজ ','today '):ld.toDateString()===yest.toDateString()?LB('গতকাল ','yesterday ')
        :bnDigits(String(ld.getDate()).padStart(2,'0')+'/'+String(ld.getMonth()+1).padStart(2,'0'))+' ';
      lastEl.textContent='🕘 '+LB('শেষ সফল লগইন: ','Last successful sign-in: ')+when
        +bnDigits(String(ld.getHours()).padStart(2,'0')+':'+String(ld.getMinutes()).padStart(2,'0'));}}
  var access={owner:LB('সব স্ক্রিনের অনুমতি','Access to every screen'),
    manager:LB('কর্মী ছাড়া সব স্ক্রিন','Every screen except staff'),
    cashier:LB('বিক্রি, কোটেশন ও বাকি','Sales, quotations and baki')}[user.role]||'';
  var locked=user.lockedUntil>Date.now();
  var branch=(state.settings&&state.settings.branchName)||'';
  if(av)av.textContent=pickName(user.name).charAt(0)||'👤';
  if(nm)nm.textContent=pickName(user.name);
  if(rl)rl.textContent=roleLabel(user.role)+' · '+access+(branch?' · 🏪 '+branch:'')+(locked
    ?' · 🔒 '+LB('লক আছে, আরও ','locked, ')+bnDigits(Math.ceil((user.lockedUntil-Date.now())/60000))+LB(' মিনিট',' min left'):'');
  var box=$('login-identity'); if(box)box.classList.toggle('is-locked',locked);
  updateLoginShieldRow(user);
  updateLoginGate();
}
var lastLockReason=null;
/* Privacy shield: while locked, the shop behind the card is blurred,
   non-interactive and hidden from assistive tech (inert + aria-hidden),
   so sales/baki figures cannot be read or tabbed to. Removed on login.
   The login modal and bottom nav handling: modal is outside .layout. */
function setLoginShield(on){
  document.querySelectorAll('.layout,.bottom-nav').forEach(function(el){
    if(on){el.setAttribute('aria-hidden','true');el.inert=true;}
    else{el.removeAttribute('aria-hidden');el.inert=false;}});
}
function lockApp(reasonBn,reasonEn){
  currentUser=null;sessionIssuedAt=0;sessionExpiresAt=0;persistSession();applyRoleUI();
  var sel=$('login-user');
  if(sel)sel.innerHTML=(membershipMode()==='real'?[]:state.users.filter(function(u){return u.active&&!u.membershipShopCode&&!/^STF-/.test(String(u.id));})).map(function(u){
    var nm2=pickName(u.name),rl2=roleLabel(u.role);return '<option value="'+esc(u.id)+'">'+esc(nm2===rl2?nm2:nm2+' — '+rl2)+'</option>';}).join('');
  var pin=$('login-pin'); if(pin)pin.value='';
  membershipVerified=null;
  var sc=$('login-shop-code');
  if(sc)sc.value=membershipMode()==='real'?(state.settings.shopCode||''):'';
  setLoginShopStatus(LBP('দোকানের কোড যাচাই করুন, তারপর কর্মী বেছে PIN দিন',
        'Verify the shop code, then pick staff and enter PIN'),null);
  cancelLoginPinClear();loginPinClearedNotice=false;loginPinBlockNotice=false;
  lastLockReason=reasonBn?{bn:reasonBn,en:reasonEn||reasonBn}:null;
  var err=$('login-error'); if(err)err.textContent=lastLockReason?LB(lastLockReason.bn,lastLockReason.en):'';
  var modal=$('login-modal'); if(modal)modal.classList.add('open');
  document.body.classList.add('login-locked');setLoginShield(true);
  updateLoginIdentity();updatePinDots();
  if(pin&&!pin.disabled)pin.focus(); else if(sel)sel.focus();
}
function doLogin(){
  if(membershipMode()==='real'){doRealLogin();return;}
  var user=state.users.find(function(u){return u.id===$('login-user').value;});
  if(user&&(Number(user.lockedUntil)||0)>Date.now()){updateLoginIdentity();return;}
  if(!$('login-pin')||$('login-pin').value.length<4){
    $('login-error').textContent=LB('PIN কমপক্ষে ৪ সংখ্যার দিন','Enter a PIN of at least 4 digits');
    var p0=$('login-pin'); if(p0)p0.focus();return;}
  var r=loginAttempt(user,$('login-pin').value,Date.now());
  if(user){user.fails=r.fails;user.lockedUntil=r.lockedUntil;}
  if(!r.ok){audit('login_fail',(user?user.name:'?')+' — '+r.error);save();
    lastLockReason=null;
    var mLocked=/try again in (\d+) min/.exec(r.error),mWrong=/Wrong PIN \((\d+)\/5\)/.exec(r.error);
    var left=mWrong?Math.max(0,5-Number(mWrong[1])):0;
    $('login-error').textContent=mLocked?LB('অনেকবার ভুল PIN — আরও '+bnDigits(mLocked[1])+' মিনিট পর চেষ্টা করুন','Locked after too many wrong PINs — try again in '+mLocked[1]+' min')
      :mWrong?LB('ভুল PIN ('+bnDigits(mWrong[1])+'/৫) — লক হওয়ার আগে আরও '+bnDigits(left)+' বার চেষ্টা বাকি','Wrong PIN ('+mWrong[1]+'/5) — '+left+' attempt'+(left===1?'':'s')+' left before lock')
      :LB('অনেকবার ভুল PIN — ৫ মিনিটের জন্য লক হয়েছে','Too many wrong PINs — locked for 5 minutes');
    var dotsEl=$('login-pin-dots'); if(dotsEl)dotsEl.classList.add('is-error');
    $('login-pin').setAttribute('aria-invalid','true');
    $('login-pin').value='';updatePinDots();updateLoginIdentity();
    if(dotsEl)dotsEl.classList.add('is-error');
    var box=document.querySelector('.login-box');
    if(box){box.classList.remove('login-shake');void box.offsetWidth;box.classList.add('login-shake');}
    return;}
  currentUser=user;lastActiveMs=Date.now();
  var cs=makeCashierSession(user,lastActiveMs);
  sessionIssuedAt=cs?cs.issuedAt:0;sessionExpiresAt=cs?cs.expiresAt:0;
  persistSession();
  audit('login_ok',user.name+' ('+user.role+')'+(cs?' · cashier 12h session':''));save();
  $('login-modal').classList.remove('open');$('login-error').textContent='';
  document.body.classList.remove('login-locked');setLoginShield(false);
  if(loginClockTimer){clearInterval(loginClockTimer);loginClockTimer=null;}
  clearLoginPin();updateLoginGate();
  applyRoleUI();showScreen(defaultScreenFor(user.role));
  var until=sessionExpiresAt?new Date(sessionExpiresAt):null;
  var hhmm=until?String(until.getHours()).padStart(2,'0')+':'+String(until.getMinutes()).padStart(2,'0'):'';
  maybeAutoSnapshot();
  toast(LB('স্বাগতম, ','Welcome, ')+pickName(user.name)+' ('+roleLabel(user.role)+')'+
    (until?LB(' · ১২ ঘণ্টার সেশন, '+bnDigits(hhmm)+' পর্যন্ত',' · 12-hour session until '+hhmm):''));
}
function checkSessionExpiry(){
  if(!currentUser)return false;
  var now=Date.now();
  if(currentUser.role==='cashier'){
    if(sessionExpiresAt&&now>=sessionExpiresAt){
      audit('auto_lock','cashier 12h session ended');save();
      lockApp('ক্যাশিয়ারের ১২ ঘণ্টার সেশন শেষ — আবার PIN দিয়ে লগইন করুন।',
        'Cashier 12-hour session ended — sign in again with your PIN.');
      return true;}
    return false;}
  if(idleAutoLockDue(currentUser.role,lastActiveMs,now)){
    audit('auto_lock','15 min idle');save();
    lockApp('১৫ মিনিট নিষ্ক্রিয় থাকায় অটো-লক হয়েছে — PIN দিন।',
      'Auto-locked after 15 minutes idle — enter your PIN.');
    return true;}
  return false;
}
function renderUsers(){
  var box=$('users-list'); if(!box)return;
  if(!currentUser||!canDo(currentUser.role,'users')){
    box.innerHTML='<p class="muted">Staff accounts শুধু Owner পরিচালনা করতে পারেন। '+
      'Cashier: POS, বিক্রি/কোটেশন, কাস্টমার/বাকি। Manager: সব screen, staff বাদে।</p>';
    var form=$('add-user-form'); if(form)form.style.display='none';return;}
  var f=$('add-user-form'); if(f)f.style.display='';
  box.innerHTML='<table class="table dense"><thead><tr><th>Staff</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>'+
    state.users.map(function(u){
      return '<tr><td>'+esc(u.name)+(currentUser&&u.id===currentUser.id?' (আপনি)':'')+'</td><td>'+esc(u.role)+'</td>'+
        '<td>'+(u.active?'Active':'Inactive')+(u.lockedUntil>Date.now()?' · locked':'')+'</td>'+
        '<td><button class="mini-btn" data-user-reset="'+esc(u.id)+'">Reset PIN</button> '+
        '<button class="mini-btn" data-user-toggle="'+esc(u.id)+'">'+(u.active?'Deactivate':'Activate')+'</button></td></tr>';
    }).join('')+'</tbody></table>';
  box.querySelectorAll('[data-user-toggle]').forEach(function(b){b.onclick=function(){
    var u=state.users.find(function(x){return x.id===b.dataset.userToggle;});if(!u)return;
    if(u.active&&u.id===currentUser.id){toast('নিজের account deactivate করা যাবে না');return;}
    if(u.active&&u.role==='owner'&&state.users.filter(function(x){return x.active&&x.role==='owner';}).length<=1){
      toast('শেষ active Owner deactivate করা যাবে না');return;}
    u.active=!u.active;u.fails=0;u.lockedUntil=0;
    audit(u.active?'user_activated':'user_deactivated',u.name+' ('+u.role+')');save();renderUsers();};});
  box.querySelectorAll('[data-user-reset]').forEach(function(b){b.onclick=function(){
    var u=state.users.find(function(x){return x.id===b.dataset.userReset;});if(!u)return;
    var pin=window.prompt('New PIN for '+u.name+' (4–6 digits)');
    if(pin===null)return;
    if(!/^\d{4,6}$/.test(pin)){toast('PIN must be 4–6 digits');return;}
    u.salt='salt-'+u.id+'-'+Date.now().toString(36);u.pinHash=pinHash(pin,u.salt);
    u.fails=0;u.lockedUntil=0;audit('user_pin_reset',u.name+' ('+u.role+')');save();renderUsers();
    toast('PIN reset for '+u.name);};});
}

/* dashboard */
function renderDashboard(){renderOwnerSummary();
  var today=new Date().toISOString().slice(0,10);
  var todays=state.sales.filter(function(s){return s.date===today;});
  var salesTotal=todays.reduce(function(a,s){return a+s.total;},0);
  var stockVal=state.products.reduce(function(a,p){return a+p.stock*p.cost;},0);
  var low=state.products.filter(function(p){return p.stock<=p.lowAt;});
  var exp=[];state.products.forEach(function(p){p.batches.forEach(function(b){if(b.qty>0&&daysTo(b.expiry)<=7)exp.push({p:p,b:b});});});
  var bakiTotal=state.customers.reduce(function(a,c){return a+c.balance;},0);
  var dd=$('dash-date'); if(dd)dd.textContent=new Date().toLocaleDateString(state.lang==='bn'?'bn-BD':'en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  var gh=function(icon,bn,en,cls){return '<div class="dash-group-head '+cls+'"><span aria-hidden="true">'+icon+'</span>'+LB(bn,en)+'</div>';};
  $('dash-cards').innerHTML=gh('💰','আজ ও টাকা','Today & money','dash-g-money')+
    card(t('todaySales'),money(salesTotal),todays.length+LB('টি ইনভয়েস',' invoices'))+
    card(t('stockValue'),money(stockVal),state.products.length+LB('টি পণ্য',' products'))+
    gh('📦','স্টক সতর্কতা','Stock alerts','dash-g-stock')+card(t('lowStock'),low.length,low.slice(0,3).map(function(p){return esc(p.nameBn);}).join(', '))+
    card(t('expiring'),exp.length,LB('≤ ৭ দিনে','≤ 7 days'))+
    gh('👥','বাকি ও কাস্টমার','Baki & customers','dash-g-baki')+card(LB('বাকি পাওনা','Baki receivable'),money(bakiTotal),state.customers.filter(function(c){return c.balance>0;}).length+LB(' জন কাস্টমার',' customers'))+
    (function(){var bs=bakiAgingSummary(state.customers,today);return card(LB('⏰ বাকি মেয়াদোত্তীর্ণ (৩০+ দিন)','⏰ Baki overdue (30+ days)'),money(round2(bs.buckets.d31_60+bs.buckets.d61_90+bs.buckets.d90p)),(bs.overdue+bs.critical)+LB(' জন কাস্টমার · কাস্টমার পর্দায় মনে করান',' customers · remind from Customers screen'));})()+
    (function(){var ab=abcAnalysis(state.products,state.sales,state.returns,{windowDays:90,today:today});
      return card(LB('🧊 মৃত স্টক (৬০+ দিন বিক্রি নেই)','🧊 Dead stock (no sale in 60+ days)'),money(ab.deadCapital),
        ab.deadCount+LB('টি পণ্য · স্টকের ',' products · ')+ab.deadShareOfStockPct+LB('% টাকা আটকে · রিপোর্টে ABC','% of stock money stuck · ABC in Reports'));})()+
    (function(){var gs=giftSummary(state.giftCards,today);return card(LB('🎁 গিফট কার্ড দায়','🎁 Gift card liability'),money(gs.outstanding),(gs.active+gs.partial)+LB('টি কার্ড চালু',' cards active')+(gs.expiring30?' · ⚠️ '+gs.expiring30+LB('টি ৩০ দিনে শেষ (',' expire in 30 days (')+money(gs.expiring30Amount)+')':'') +LB(' · কাস্টমার পর্দায়',' · Customers screen'));})()+
    gh('🛡️','সিস্টেম ও প্ল্যান','System & plan','dash-g-system')+(function(){var bh=backupHealth(state.settings.lastBackupAt,Date.now());
      return card(LB('💾 ব্যাকআপ / ডেটা সুরক্ষা','💾 Backup / data safety'),state.lang==='en'?(bh.labelEn||bh.labelBn):bh.labelBn,
        bh.status==='never'?LB('সেটিংস → আজই ব্যাকআপ এক্সপোর্ট করুন','Settings → export a backup today'):
        (LB('শেষ ব্যাকআপ ','Last backup ')+bh.ageHours+LB(' ঘণ্টা আগে',' hours ago')+(bh.due?LB(' · সেটিংস থেকে এক্সপোর্ট করুন',' · export from Settings'):LB(' · ঠিক আছে',' · OK'))));})()+
    (function(){var ps=planSummary(state,today);
      return card(LB('💎 প্ল্যান','💎 Plan'),(state.lang==='en'?(ps.def.labelEn||ps.def.labelBn):ps.def.labelBn)+' · '+ps.plan.status,
        (ps.expiryStatus==='expired'?LB('⚠️ নবায়নের তারিখ পেরিয়ে গেছে · ','⚠️ Renewal date passed · '):ps.expiryStatus==='expiring'?'⚠️ '+ps.daysLeft+LB(' দিনে নবায়ন · ',' days to renew · '):'')+
        (ps.overLimits.length?LB('⚠️ সীমা ছাড়িয়েছে: ','⚠️ Over limit: ')+ps.overLimits.map(function(x){return state.lang==='en'?(x.labelEn||x.labelBn):x.labelBn;}).join(', ')+' · ':'')+
        LB('প্রস্তাবিত ৳','Proposed ৳')+ps.price+'/'+(ps.plan.billingCycle==='yearly'?LB('বছর','year'):LB('মাস','month'))+LB(' · সেটিংসে বিস্তারিত',' · details in Settings'));})()+
    card(LB('সিঙ্ক আউটবক্স (','Sync outbox (')+esc(state.settings.branchId)+')',state.outbox.length+LB('টি ইভেন্ট',' events'),isOnline()?LB('অনলাইন','Online'):LB('অফলাইন — পরে সিঙ্ক হবে','Offline — will sync'))+
    (function(){var hs=holdSummary(state.holds,Date.now());return card(LB('⏸ হোল্ড করা কার্ট','⏸ Held carts'),hs.count+' · '+money(hs.value),(hs.expired?hs.expired+LB('টি মেয়াদোত্তীর্ণ (১ দিনের বেশি) · ',' expired (>1 day) · '):'')+(hs.stale?hs.stale+LB('টি পুরনো (৪ ঘণ্টার বেশি)',' stale (>4h)'):LB('POS থেকে রিকল করুন','Recall from POS')));})();
  // 7-day bar chart
  var days=[];for(var i=6;i>=0;i--){var dt=new Date();dt.setDate(dt.getDate()-i);var ds=dt.toISOString().slice(0,10);
    days.push({label:ds.slice(5),value:state.sales.filter(function(s){return s.date===ds;}).reduce(function(a,s){return a+s.total;},0)});}
  var max=Math.max.apply(null,days.map(function(d){return d.value;}).concat([1]));
  $('dash-chart').innerHTML=days.map(function(d){
    return '<div class="bar-col"><div class="bar" style="height:'+Math.max(4,Math.round(d.value/max*140))+'px" title="'+money(d.value)+'"></div><span>'+d.label+'</span><small>'+Math.round(d.value)+'</small></div>';
  }).join('');
  $('dash-low').innerHTML=low.length?low.map(function(p){return '<tr><td>'+esc(p.nameBn)+'</td><td>'+p.stock+'</td><td>'+p.lowAt+'</td></tr>';}).join(''):'<tr><td colspan="3">—</td></tr>';
  $('dash-exp').innerHTML=exp.length?exp.map(function(x){return '<tr><td>'+esc(x.p.nameBn)+'</td><td>'+esc(x.b.id)+'</td><td>'+x.b.qty+'</td><td>'+x.b.expiry+' ('+daysTo(x.b.expiry)+'d)</td></tr>';}).join(''):'<tr><td colspan="4">—</td></tr>';
  renderStatus();
}
/* Run93 owner summary panel (dashboard top): WhatsApp/copy daily text. */
function renderOwnerSummary(){
  var box=$('owner-summary-box'); if(!box||typeof state==='undefined'||!state)return;
  var s=ownerDailySummary(state,new Date().toISOString().slice(0,10));
  var en=state.lang==='en';
  var alerts=en?s.alertsEn:s.alertsBn;
  box.innerHTML='<div class="owner-sum-head"><h3>'+LB('👑 মালিকের আজকের সারাংশ','👑 Owner daily summary')+'</h3>'+
    '<span class="muted">'+esc(s.date)+'</span></div>'+
    '<div class="owner-sum-grid">'+
    '<div><span>'+LB('আজকের বিক্রি','Sales today')+'</span><strong>'+money(s.salesTotal)+'</strong><small>'+s.invoices+LB('টি ইনভয়েস',' invoices')+'</small></div>'+
    '<div><span>'+LB('আনুমানিক লাভ','Est. profit')+'</span><strong>'+money(s.profit)+'</strong><small>'+LB('খরচ ','Expenses ')+money(s.expenses)+'</small></div>'+
    '<div><span>'+LB('বাকি পাওনা','Baki receivable')+'</span><strong>'+money(s.bakiTotal)+'</strong><small>'+LB('৩০+ দিনের ','30+ days ')+money(s.overdueAmt)+'</small></div>'+
    '<div><span>'+LB('নগদ আজ','Cash today')+'</span><strong>'+money(s.payments.cash)+'</strong><small>bKash '+money(s.payments.bkash)+' · Nagad '+money(s.payments.nagad)+'</small></div></div>'+
    '<p class="owner-sum-alerts">'+(alerts.length?'⚠️ '+esc(alerts.join(' · ')):LB('✅ কোনো সতর্কতা নেই','✅ No alerts'))+'</p>'+
    '<div class="owner-sum-btns"><a class="btn btn-primary" target="_blank" rel="noopener" href="'+(en?s.whatsappUrlEn:s.whatsappUrlBn)+'">'+LB('💬 WhatsApp-এ পাঠান','💬 Send on WhatsApp')+'</a>'+
    '<button type="button" class="btn btn-ghost" id="owner-sum-copy">'+LB('📋 Copy করুন','📋 Copy summary')+'</button>'+
    '<button type="button" class="btn btn-ghost" data-nav="help">'+LB('❓ সাহায্য','❓ Help')+'</button></div>';
  var cp=$('owner-sum-copy');
  if(cp)cp.onclick=function(){var txt=en?s.textEn:s.textBn;
    var done=function(){toast(LB('সারাংশ copy হয়েছে — যেকোনো জায়গায় paste করুন','Summary copied — paste it anywhere'));};
    if(navigator.clipboard&&navigator.clipboard.writeText)
      navigator.clipboard.writeText(txt).then(done,function(){toast(txt);});
    else toast(txt);};
  box.querySelectorAll('[data-nav]').forEach(function(b){b.onclick=function(){showScreen(b.dataset.nav);};});
}
function card(label,value,sub){return '<div class="stat-card"><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong><small>'+esc(sub||'')+'</small></div>';}

/* POS */
function categories(){var set=[LB('সব','All')];state.products.forEach(function(p){if(set.indexOf(p.category)<0)set.push(p.category);});return set;}
function renderPOS(){
  if(activeCat==='সব'||activeCat==='All')activeCat=LB('সব','All');
  $('cat-rail').innerHTML=categories().map(function(c){
    return '<button class="cat-btn'+(c===activeCat?' active':'')+'" data-cat="'+esc(c)+'">'+esc(c)+'</button>';}).join('');
  document.querySelectorAll('[data-cat]').forEach(function(b){b.onclick=function(){activeCat=b.dataset.cat;renderPOS();};});
  var q=($('pos-search').value||'').trim().toLowerCase();
  var list=state.products.filter(function(p){
    if(activeCat!==LB('সব','All')&&activeCat!=='সব'&&activeCat!=='All'&&p.category!==activeCat)return false;
    if(!q)return true;
    return (p.nameBn+' '+p.nameEn+' '+p.barcode).toLowerCase().indexOf(q)>=0;
  });
  var pd=$('pos-date');
  if(pd)pd.textContent='📅 '+new Date().toLocaleDateString(state.lang==='bn'?'bn-BD':'en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric'});
  var pc=$('pos-product-count');
  if(pc)pc.textContent=list.length+LB('টি পণ্য',' products');
  /* Run70: category/search change restarts at page 1; at most
     POS_PAGE_SIZE (10) products show, numbered pages below. */
  var pageKey=activeCat+'|'+q;
  if(pageKey!==posPageKey){posPageKey=pageKey;posPage=1;}
  var pg=paginateList(list,posPage,POS_PAGE_SIZE);posPage=pg.page;
  $('product-grid').innerHTML=pg.items.map(function(p){
    var initial=esc(((state.lang==='bn'?p.nameBn:p.nameEn)||p.nameEn||p.nameBn||'?').trim().charAt(0).toUpperCase());
    var out=!(Number(p.stock)>0),low=!out&&Number(p.stock)<=(Number(p.lowAt)||0);
    var stockPill=out?'<span class="tile-stock tile-stock-out">'+LB('স্টক শেষ','Out of stock')+'</span>'
      :'<span class="tile-stock '+(low?'tile-stock-low':'tile-stock-in')+'">'+(low?LB('⚠️ কম স্টক ','⚠️ Low '):LB('স্টক ','Stock '))+fmtQty(p.stock,p.unit,state.lang)+'</span>';
    return '<button class="tile'+(out?' tile-outofstock':'')+'" data-add="'+p.id+'"'+
      (out&&!isQuotation?' disabled aria-disabled="true" title="'+LB('স্টক শেষ — বিক্রি করা যাবে না','Out of stock — cannot sell')+'"':'')+'>'+
      '<span class="tile-img"><span class="tile-initial">'+initial+'</span>'+
      (p.image?'<img src="'+esc(p.image)+'" alt="" loading="lazy" onerror="this.remove()">':'')+
      '<span class="tile-price">'+money(p.price)+'<small>/'+unitLabel(p.unit,state.lang)+'</small></span>'+stockPill+
      (out?'<span class="tile-ribbon">'+LB('স্টক শেষ','Out of stock')+'</span>':'')+'</span>'+
      '<span class="tile-body"><span class="tile-cat">'+esc(p.category||'')+'</span>'+
      '<span class="tile-name">'+esc(state.lang==='bn'?p.nameBn:p.nameEn)+'</span>'+
      '<span class="tile-meta">'+(p.barcode?'▦ '+esc(p.barcode):'')+(p.vatRate?(p.barcode?' · ':'')+'VAT '+p.vatRate+'%':'')+'</span></span></button>';
  }).join('')||'<div class="cart-empty"><span class="cart-empty-icon" aria-hidden="true">🔍</span><strong>'+LB('কোনো পণ্য পাওয়া যায়নি','No products found')+'</strong><span>'+LB('নাম বা বারকোড বদলে আবার খুঁজুন।','Try another name or barcode.')+'</span></div>';
  document.querySelectorAll('[data-add]').forEach(function(b){b.onclick=function(){addToCart(b.dataset.add,1);};});
  var pager=$('pos-pager');
  if(pager){
    if(pg.pages<=1){pager.innerHTML=pg.total?'<span class="pos-pager-info">'+
      LB(bnDigits(pg.from)+'–'+bnDigits(pg.to)+' / '+bnDigits(pg.total)+'টি পণ্য',
         pg.from+'–'+pg.to+' of '+pg.total+' products')+'</span>':'';}
    else{
      var nums=pageWindow(pg.page,pg.pages).map(function(n){
        if(n==='…')return '<span class="pos-page-ellipsis" aria-hidden="true">…</span>';
        return '<button type="button" class="pos-page-btn'+(n===pg.page?' active':'')+
          '" data-pos-page="'+n+'"'+(n===pg.page?' aria-current="page"':'')+
          ' aria-label="'+LB(bnDigits(n)+' নম্বর পেজ','Page '+n)+'">'+bnDigits(n)+'</button>';
      }).join('');
      pager.innerHTML='<button type="button" class="pos-page-btn pos-page-nav" data-pos-page="'+(pg.page-1)+'"'+
        (pg.page<=1?' disabled':'')+'>'+LB('‹ আগের','‹ Prev')+'</button>'+nums+
        '<button type="button" class="pos-page-btn pos-page-nav" data-pos-page="'+(pg.page+1)+'"'+
        (pg.page>=pg.pages?' disabled':'')+'>'+LB('পরের ›','Next ›')+'</button>'+
        '<span class="pos-pager-info">'+LB(bnDigits(pg.from)+'–'+bnDigits(pg.to)+' / '+bnDigits(pg.total)+'টি পণ্য',
          pg.from+'–'+pg.to+' of '+pg.total+' products')+'</span>';
      pager.querySelectorAll('[data-pos-page]').forEach(function(b){
        b.onclick=function(){posPage=Number(b.dataset.posPage)||1;renderPOS();
          var g=$('product-grid');if(g&&g.scrollIntoView)g.scrollIntoView({block:'start'});};});
    }
  }
  var custSel=$('pos-customer');
  var cur=custSel.value;
  custSel.innerHTML=state.customers.map(function(c){return '<option value="'+c.id+'">'+esc(c.name)+(c.phone?' · '+esc(c.phone):'')+'</option>';}).join('');
  if(cur)custSel.value=cur;
  renderCart();renderStatus();
}

/* Run85 camera barcode scanner: phone/tablet camera via the browser's own
   BarcodeDetector (no library, nothing uploaded). Keeps scanning so a
   basket adds item after item; Done/close stops every track. Browsers
   without it (or no permission) fall back to typing / USB scanner (F2). */
var cameraStream=null,cameraTimer=null,cameraLastScan=null,cameraBusy=false;
function cameraStatus(msg){var el=$('camera-status');if(el)el.textContent=msg;}
function stopCameraScan(){
  if(cameraTimer){clearInterval(cameraTimer);cameraTimer=null;}
  if(cameraStream){cameraStream.getTracks().forEach(function(t){t.stop();});cameraStream=null;}
  var v=$('camera-video');if(v)v.srcObject=null;
  var m=$('camera-modal');if(m)m.classList.remove('open');
}
function cameraScanOnce(detector){
  if(cameraBusy||!cameraStream)return; cameraBusy=true;
  var v=$('camera-video');
  detector.detect(v).then(function(codes){
    cameraBusy=false;
    if(!codes||!codes.length||!cameraStream)return;
    var d=cameraScanDecision(state.products,codes[0].rawValue,cameraLastScan,Date.now());
    if(d.action==='ignore'||d.action==='duplicate')return;
    cameraLastScan={code:d.code,at:Date.now()};
    if(d.action==='add'){
      addToCart(d.product.id,1);
      if(navigator.vibrate)navigator.vibrate(60);
      cameraStatus(LB('✅ কার্টে উঠেছে: ','✅ Added to cart: ')+
        (state.lang==='en'?d.product.nameEn:d.product.nameBn)+
        LB(' — পরেরটা স্ক্যান করুন, শেষ হলে “হয়ে গেছে” চাপুন',' — scan the next one, tap Done when finished'));
    }else{
      if(navigator.vibrate)navigator.vibrate([40,40,40]);
      cameraStatus(LB('⚠️ এই বারকোডের পণ্য পাওয়া যায়নি: ','⚠️ No product with this barcode: ')+d.code+
        LB(' — Inventory-তে পণ্যটা যোগ করুন, অথবা অন্য পণ্য স্ক্যান করুন',' — add it in Inventory, or scan another product'));
    }
  }).catch(function(){cameraBusy=false;});
}
function openCameraScan(){
  var m=$('camera-modal');if(!m)return;
  m.classList.add('open');cameraLastScan=null;
  var torch=$('camera-torch');if(torch)torch.hidden=true;
  if(!('BarcodeDetector' in window)||!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){
    cameraStatus(LB('এই ব্রাউজারে ক্যামেরা স্ক্যান চলবে না। USB স্ক্যানার ব্যবহার করুন, অথবা বন্ধ করে বারকোড লিখে Enter চাপুন (F2)। Android-এর Chrome-এ ক্যামেরা স্ক্যান চলে।',
      'Camera scanning is not available in this browser. Use a USB scanner, or close this and type the barcode then press Enter (F2). Camera scanning works in Chrome on Android.'));
    return;
  }
  cameraStatus(LB('ক্যামেরা চালু হচ্ছে… অনুমতি চাইলে Allow চাপুন।','Starting the camera… tap Allow if asked.'));
  var detector;
  try{detector=new BarcodeDetector({formats:['ean_13','ean_8','upc_a','upc_e','code_128','code_39','qr_code']});}
  catch(e){detector=new BarcodeDetector();}
  navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false})
  .then(function(stream){
    cameraStream=stream;
    var v=$('camera-video');v.srcObject=stream;
    var track=stream.getVideoTracks()[0];
    if(track&&track.getCapabilities&&track.getCapabilities().torch&&torch)torch.hidden=false;
    cameraStatus(LB('বারকোডটা ক্যামেরার সামনে ধরুন — পণ্য নিজে কার্টে উঠবে।','Hold the barcode in front of the camera — the product adds itself to the cart.'));
    return v.play();
  }).then(function(){
    if(cameraTimer)clearInterval(cameraTimer);
    cameraTimer=setInterval(function(){cameraScanOnce(detector);},250);
  }).catch(function(){
    cameraStatus(LB('ক্যামেরা খোলা যায়নি — অনুমতি দেওয়া হয়নি, অথবা ক্যামেরা নেই। ব্রাউজারের সেটিংসে এই সাইটের ক্যামেরা Allow করুন, অথবা বন্ধ করে বারকোড লিখে Enter চাপুন (F2)।',
      'Could not open the camera — permission was denied, or there is no camera. Allow camera for this site in browser settings, or close this and type the barcode then press Enter (F2).'));
  });
}

function addToCart(id,qty){
  var p=productById(id);if(!p)return;
  var line=cart.find(function(l){return l.productId===id;});
  var next=round3((line?line.qty:0)+qty);
  if(!isQuotation&&next>p.stock){toast(LB('স্টক মাত্র ','Only ')+fmtQty(p.stock,p.unit,state.lang)+LB(' আছে — এর বেশি বিক্রি করা যাবে না (',' in stock — cannot sell more (')+(state.lang==='en'?p.nameEn:p.nameBn)+')');return;}
  if(line)line.qty=next;else cart.push({productId:id,nameBn:p.nameBn,nameEn:p.nameEn,price:p.price,cost:p.cost,vatRate:p.vatRate,unit:normalizeUnit(p.unit),qty:round3(qty)});
  renderCart();
}
function currentCoupon(){var code=normalizeCouponCode(appliedCouponCode);
  return code?(state.coupons||[]).find(function(c){return normalizeCouponCode(c.code)===code;})||null:null;}
function couponForCart(baseTot){
  var c=currentCoupon(); if(!c)return {ok:false,amount:0,errors:appliedCouponCode?['Coupon not found']:[]};
  var cust=state.customers.find(function(x){return x.id===$('pos-customer').value;});
  return couponCheck(c,baseTot.total,new Date().toISOString().slice(0,10),cust&&!cust.walkIn?cust.id:'');
}
function cartTotals(){var base=calcTotals(cart,Number($('pos-discount').value)||0);
  var chk=couponForCart(base);
  var tot=totalsWithCoupon(base,chk.ok?chk.amount:0);
  tot.couponCode=chk.ok?chk.code:'';tot.couponError=appliedCouponCode&&!chk.ok?chk.errors.join('; '):'';
  return tot;}
function renderCart(){
  updatePosMode();
  var cust=state.customers.find(function(c){return c.id===$('pos-customer').value;})||state.customers[0];
  $('baki-chip').textContent=cust?(LB('বাকি: ','Baki: ')+money(cust.balance)+LB(' / সীমা ',' / limit ')+money(cust.limit)+' · ⭐ '+(cust.points||0)+LB(' পয়েন্ট',' pts')):'';
  $('baki-chip').className='chip '+((cust&&cust.balance>=cust.limit&&cust.limit>0)?'chip-off':'chip-amber');
  $('cart-lines').innerHTML=cart.length?cart.map(function(l,i){
    return '<div class="cart-line"><div class="cart-line-head"><strong>'+esc(state.lang==='bn'?l.nameBn:l.nameEn)+'</strong>'+
    '<b class="line-total">'+money(round2(l.price*l.qty))+'</b>'+
    '<button class="void-btn" data-void="'+i+'" title="'+LB('বাতিল (PIN)','Void (PIN)')+'" aria-label="'+LB('বাতিল (PIN)','Void (PIN)')+'">✕</button></div>'+
    '<div class="line-fields">'+
    '<label>'+LB('দাম ৳','Price ৳')+'<input type="number" step="any" min="0" data-line-price="'+i+'" value="'+l.price+'" aria-label="'+LB('একক দাম','Unit price')+'"></label>'+
    '<span class="line-x">×</span>'+
    '<label>'+LB('পরিমাণ','Quantity')+' ('+unitLabel(l.unit,state.lang)+')<input type="number" step="any" min="0" data-line-qty="'+i+'" value="'+l.qty+'" aria-label="'+LB('পরিমাণ','Quantity')+'"></label>'+
    '<span class="line-x">=</span>'+
    '<label>'+LB('মোট ৳','Total ৳')+(isFractionalUnit(l.unit)?LB(' (টাকা বসালে ওজন হবে)',' (enter money to get weight)'):'')+'<input type="number" step="any" min="0" data-line-total="'+i+'" value="'+round2(l.price*l.qty)+'" aria-label="'+LB('লাইনের মোট','Line total')+'"></label>'+
    '<div class="qty-ctrl"><button data-dec="'+i+'">−</button><button data-inc="'+i+'">+</button></div>'+
    '</div>'+(quickWeights(l.unit).length?'<div class="qw-row">'+quickWeights(l.unit).map(function(w){
      return '<button class="mini-btn'+(l.qty===w.qty?' qw-on':'')+'" data-qw="'+i+':'+w.qty+'">'+w.label+'</button>';}).join('')+'</div>':'')+
    '</div>';
  }).join(''):'<div class="cart-empty"><span class="cart-empty-icon" aria-hidden="true">🧺</span><strong>'+LB('কার্ট খালি','Cart is empty')+'</strong><span>'+LB('পণ্যে চাপ দিন, অথবা বারকোড স্ক্যান করে Enter চাপুন।','Tap a product, or scan a barcode and press Enter.')+'</span></div>';
  [['qty','data-line-qty'],['price','data-line-price'],['total','data-line-total']].forEach(function(pair){
    document.querySelectorAll('['+pair[1]+']').forEach(function(inp){
      inp.addEventListener('change',function(){editCartLine(+inp.getAttribute(pair[1]),pair[0],inp.value);});
      inp.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();inp.blur();}});
    });});
  document.querySelectorAll('[data-inc]').forEach(function(b){b.onclick=function(){var l=cart[+b.dataset.inc];addToCart(l.productId,isFractionalUnit(l.unit)?0.25:1);};});
  document.querySelectorAll('[data-dec]').forEach(function(b){b.onclick=function(){var l=cart[+b.dataset.dec];l.qty=round3(l.qty-(isFractionalUnit(l.unit)?0.25:1));if(l.qty<=0)cart.splice(+b.dataset.dec,1);renderCart();};});
  document.querySelectorAll('[data-qw]').forEach(function(b){b.onclick=function(){
    var parts=b.dataset.qw.split(':'),l=cart[+parts[0]],p=l&&productById(l.productId),w=Number(parts[1]);
    if(!l)return;
    if(!isQuotation&&p&&w>p.stock){toast(LB('স্টক মাত্র ','Only ')+fmtQty(p.stock,p.unit,state.lang)+LB(' আছে — এর বেশি বিক্রি করা যাবে না (',' in stock — cannot sell more (')+(state.lang==='en'?l.nameEn:l.nameBn)+')');return;}
    l.qty=w;save();renderCart();};});
  document.querySelectorAll('[data-void]').forEach(function(b){b.onclick=function(){
    if(!requirePin('void cart line'))return;
    audit('void_line',cart[+b.dataset.void].nameEn);cart.splice(+b.dataset.void,1);save();renderCart();};});
  var tot=cartTotals();
  if(document.activeElement!==$('pos-discount-amt'))$('pos-discount-amt').value=tot.discount||'';
  if(document.activeElement!==$('pos-payable'))$('pos-payable').value=tot.total||'';
  var cs=$('coupon-status');
  if(cs)cs.textContent=tot.couponCode?('🎟 '+tot.couponCode+LB(' বসেছে: −',' applied: −')+money(tot.couponDiscount))
    :(tot.couponError?('🎟 '+tot.couponError):'');
  if(cs)cs.className=tot.couponError?'danger':'muted';
  var stripQty=cart.reduce(function(a,l){return a+(Number(l.qty)||0);},0);
  $('cart-totals').innerHTML=
    '<div class="totals-strip" role="group" aria-label="'+LB('মোটের সারাংশ','Totals summary')+'">'+
    '<div class="strip-cell"><span>'+LB('পরিমাণ','Qty')+'</span><b>'+(Math.round(stripQty*1000)/1000)+'</b></div>'+
    '<div class="strip-cell"><span>'+LB('মোট দাম','Gross')+'</span><b>'+money(tot.subtotal)+'</b></div>'+
    '<div class="strip-cell strip-disc"><span>'+LB('ছাড়','Discount')+'</span><b>−'+money((tot.discount||0)+(tot.couponDiscount||0))+'</b></div>'+
    '<div class="strip-cell strip-net"><span>'+LB('দেয়','Net')+'</span><b>'+money(tot.total)+'</b></div></div>'+
    '<div><span>'+t('subtotal')+'</span><b>'+money(tot.subtotal)+'</b></div>'+
    '<div><span>'+t('discount')+'</span><b>−'+money(tot.discount)+'</b></div>'+
    (tot.couponDiscount?'<div><span>🎟 '+LB('কুপন','Coupon')+' '+esc(tot.couponCode)+'</span><b>−'+money(tot.couponDiscount)+'</b></div>':'')+
    '<div><span>'+t('vat')+'</span><b>'+money(tot.vat)+'</b></div>'+
    '<div class="grand"><span>'+t('total')+'</span><b>'+money(tot.total)+'</b></div>';
  var cb=$('checkout-btn');
  if(cb)cb.textContent=isQuotation?LB('📋 কোটেশন সেভ করুন · ','📋 Save quotation · ')+money(tot.total)
    :LB('🧾 চেকআউট · ','🧾 Checkout · ')+money(tot.total);
  var mini=$('pos-cart-total-mini'); if(mini)mini.textContent=money(tot.total);
  var cp=$('pos-cart-pill');
  if(cp)cp.textContent=LB('🧺 কার্ট ','🧺 Cart ')+cart.length+LB('টি লাইন · ',' lines · ')+money(tot.total);
  var hc=$('pos-held-count');
  if(hc)hc.textContent=state.holds.length?String(state.holds.length):'';
  var hp=$('pos-held-pill');
  if(hp){var hs2=holdSummary(state.holds,Date.now());
    hp.textContent=LB('⏸ হোল্ড ','⏸ Held ')+hs2.count+' · '+money(hs2.value);}
  renderHolds();
}

/* Named hold / park UI */
function currentCustomer(){return state.customers.find(function(c){return c.id===$('pos-customer').value;})||null;}
function snapshotHold(name,note){
  var cust=currentCustomer(),tot=cartTotals();
  state.holdSeq=(state.holdSeq||0)+1;
  var r=makeHold({name:name,note:note,cart:cart,
    customerId:cust?cust.id:'',customerName:cust&&!cust.walkIn?cust.name:'',
    customerPhone:cust?cust.phone:'',discount:Number($('pos-discount').value)||0,
    couponCode:appliedCouponCode,quotation:isQuotation,total:tot.total,
    heldBy:currentUser?currentUser.name+' ('+currentUser.role+')':'',
    branchId:state.settings.branchId,deviceId:state.settings.deviceId},
    state.holds,state.holdSeq);
  if(!r.ok){state.holdSeq--;return r;}
  state.holds.push(r.hold);return r;
}
function clearCartState(){
  cart=[];appliedCouponCode='';pendingQuoteId=null;
  var ci=$('coupon-code');if(ci)ci.value='';
  $('pos-discount').value=0;$('pos-discount-amt').value='';$('pos-payable').value='';
  isQuotation=false;var qt=$('quotation-toggle');if(qt)qt.checked=false;
  var walk=state.customers.find(function(c){return c.walkIn;});
  if(walk)$('pos-customer').value=walk.id;
}
function parkCart(){
  if(!cart.length){toast(LB('কার্ট খালি — হোল্ড করার কিছু নেই','Cart is empty — nothing to hold'));return;}
  var nameEl=$('hold-name'),noteEl=$('hold-note');
  var r=snapshotHold(nameEl?nameEl.value:'',noteEl?noteEl.value:'');
  if(!r.ok){toast(r.errors.join('; '));return;}
  audit('hold_parked',r.hold.id+' "'+r.hold.name+'" '+money(r.hold.total)+' ('+r.hold.lineCount+' lines)');
  if(nameEl)nameEl.value='';if(noteEl)noteEl.value='';
  clearCartState();save();renderCart();
  toast(LB('⏸ হোল্ড হয়েছে: ','⏸ Held: ')+r.hold.name+' · '+money(r.hold.total));
}
function applyHold(h){
  cart=JSON.parse(JSON.stringify(h.cart||[]));
  $('pos-discount').value=h.discount||0;
  appliedCouponCode=h.couponCode||'';
  var ci=$('coupon-code');if(ci)ci.value=appliedCouponCode;
  isQuotation=!!h.quotation;var qt=$('quotation-toggle');if(qt)qt.checked=isQuotation;
  pendingQuoteId=null;
  if(h.customerId&&state.customers.some(function(c){return c.id===h.customerId;}))
    $('pos-customer').value=h.customerId;
}
function recallHold(id,mode){
  var idx=state.holds.findIndex(function(h){return h.id===id;});
  if(idx<0)return;
  var h=state.holds[idx];
  var chk=holdRecallCheck(h,state.products);
  if(mode==='merge'){
    if(!cart.length){recallHold(id,'recall');return;}
    cart=mergeCartLines(cart,h.cart);
    state.holds.splice(idx,1);
    audit('hold_merged',h.id+' "'+h.name+'" merged into current cart '+money(h.total));
    save();renderCart();
    toast('➕ Merged held cart: '+h.name+(chk.warnings.length?' · ⚠ '+chk.warnings[0]:''));
    return;
  }
  var swapped='';
  if(cart.length){
    var cust=currentCustomer();
    var base=(cust&&!cust.walkIn?cust.name:'Current cart')+' (swap)';
    var r=snapshotHold(base,'Recall-এর সময় auto-park');
    if(!r.ok){toast(r.errors.join('; '));return;}
    swapped=r.hold.name;
    audit('hold_parked',r.hold.id+' "'+r.hold.name+'" auto-parked on recall swap '+money(r.hold.total));
    idx=state.holds.findIndex(function(x){return x.id===id;});
  }
  state.holds.splice(idx,1);
  applyHold(h);
  audit('hold_recalled',h.id+' "'+h.name+'" '+money(h.total)+(swapped?' · swapped with "'+swapped+'"':''));
  save();renderCart();
  toast('▶ Recalled: '+h.name+' · '+money(h.total)+
    (swapped?' · আগের cart "'+swapped+'" নামে held':'')+
    (chk.warnings.length?' · ⚠ '+chk.warnings.join(' · '):''));
}
function deleteHold(id){
  var idx=state.holds.findIndex(function(h){return h.id===id;});
  if(idx<0)return;
  var h=state.holds[idx];
  if(!requirePin('delete held cart '+h.id+' "'+h.name+'" '+money(h.total)))return;
  state.holds.splice(idx,1);
  audit('hold_deleted',h.id+' "'+h.name+'" '+money(h.total));
  save();renderCart();toast('Held cart deleted: '+h.name);
}
function renderHolds(){
  var box=$('hold-list');if(!box)return;
  var qEl=$('hold-search'),q=qEl?qEl.value:'';
  var rows=searchHolds(state.holds,q),sum=holdSummary(state.holds,Date.now());
  if(!state.holds.length){box.innerHTML='';return;}
  box.innerHTML='<div class="hold-head"><strong>⏸ Held carts ('+sum.count+')</strong>'+
    '<span>'+money(sum.value)+(sum.expired?' · <span class="danger">'+sum.expired+' expired</span>':'')+
    (sum.stale?' · '+sum.stale+' stale':'')+'</span></div>'+
    (rows.length?rows.map(function(h){
      var age=holdAge(h,Date.now());
      var cls=age.status==='expired'?' hold-expired':age.status==='stale'?' hold-stale':'';
      return '<div class="hold-card'+cls+'"><div class="hold-main"><strong>'+esc(h.name)+'</strong>'+
      '<small>'+esc(h.id)+' · '+h.lineCount+' lines · '+fmtQty(h.itemCount,'pcs')+' items · <b>'+money(h.total)+'</b>'+
      (h.quotation?' · Quotation':'')+(h.couponCode?' · 🎟 '+esc(h.couponCode):'')+
      (h.discount?' · −'+h.discount+'%':'')+'</small>'+
      '<small>'+(h.customerName?esc(h.customerName)+(h.customerPhone?' · '+esc(h.customerPhone):'')+' · ':'')+
      esc(state.lang==='en'?(age.labelEn||age.label):age.label)+(h.heldBy?' · '+esc(h.heldBy):'')+(h.note?' · '+esc(h.note):'')+'</small></div>'+
      '<div class="hold-actions"><button class="mini-btn" type="button" data-recall="'+esc(h.id)+'">▶ Recall</button>'+
      '<button class="mini-btn" type="button" data-holdmerge="'+esc(h.id)+'">➕ Merge</button>'+
      '<button class="mini-btn" type="button" data-holddel="'+esc(h.id)+'">🗑</button></div></div>';
    }).join(''):'<p class="muted">এই খোঁজে কোনো held cart নেই।</p>');
  box.querySelectorAll('[data-recall]').forEach(function(b){b.onclick=function(){recallHold(b.dataset.recall,'recall');};});
  box.querySelectorAll('[data-holdmerge]').forEach(function(b){b.onclick=function(){recallHold(b.dataset.holdmerge,'merge');};});
  box.querySelectorAll('[data-holddel]').forEach(function(b){b.onclick=function(){deleteHold(b.dataset.holddel);};});
}

function editCartLine(i,field,value){
  var l=cart[i];if(!l)return;
  var r=lineSync(l,field,value,l.unit);
  if(!r.ok){toast(r.errors.join('; '));renderCart();return;}
  if(r.qty>0){var vq=validateQtyForUnit(r.qty,l.unit);
    if(!vq.ok){toast(vq.errors.join('; ')+' ('+l.nameBn+')');renderCart();return;}}
  var p=productById(l.productId);
  if(!isQuotation&&p&&r.qty>p.stock){toast('Stock মাত্র '+fmtQty(p.stock,p.unit)+' — এর বেশি বিক্রি করা যাবে না ('+l.nameBn+')');renderCart();return;}
  if(r.price<(Number(l.cost)||0)&&r.price!==l.price&&!requirePin('price below cost '+money(r.price)+' < cost '+money(l.cost)+' ('+l.nameEn+')')){renderCart();return;}
  if(field!=='qty'&&r.price!==l.price)audit('price_override',l.nameEn+' '+money(l.price)+' -> '+money(r.price)+' (qty '+r.qty+', line '+money(r.total)+')');
  l.qty=r.qty;l.price=r.price;
  if(l.qty<=0)cart.splice(i,1);
  save();renderCart();
}
function syncDiscountFrom(field){
  var sub=calcTotals(cart,0).subtotal;
  var src=field==='amount'?$('pos-discount-amt'):field==='total'?$('pos-payable'):$('pos-discount');
  var r=discountSync(sub,field,src.value);
  $('pos-discount').value=r.discountPct;
  renderCart();
}

/* checkout / split payment */
function updatePosMode(){
  var chip=$('pos-mode-chip');
  if(chip){chip.textContent=isQuotation?LB('📋 কোটেশন মোড','📋 Quotation mode')
    :LB('🧾 বিক্রি মোড','🧾 Sale mode');
    chip.className='chip '+(isQuotation?'chip-amber':'chip-on');}
  var btn=$('checkout-btn');
  if(btn)btn.textContent=isQuotation?LB('কোটেশন সেভ করুন','Save quotation'):t('checkout');
  var ms=$('pos-mode-sale'),mq=$('pos-mode-quote');
  if(ms){ms.classList.toggle('active',!isQuotation);ms.setAttribute('aria-pressed',String(!isQuotation));}
  if(mq){mq.classList.toggle('active',isQuotation);mq.setAttribute('aria-pressed',String(isQuotation));}
  var scr=$('screen-pos');
  if(scr)scr.classList.toggle('pos-mode-quotation',isQuotation);
  var qt=$('quotation-toggle');
  if(qt&&qt.checked!==isQuotation)qt.checked=isQuotation;
}
/* One entry point for sale/quotation mode: segmented switch, checkbox
   and F-keys all land here so chip, tiles (out-of-stock), checkout
   label and terms can never disagree. */
function setPosMode(quote,announce){
  isQuotation=!!quote;
  renderPOS();
  if(announce)toast(isQuotation?LB('কোটেশন মোড — স্টক কমবে না, পেমেন্ট নেওয়া হবে না','Quotation mode — stock will NOT change, no payment taken')
    :LB('বিক্রি মোড','Sale mode'));
}
function openCheckout(){
  if(!guardMembershipWrite('checkout'))return;
  if(!cart.length){toast('Cart is empty');return;}
  var disc=Number($('pos-discount').value)||0;
  if(disc>10&&!requirePin('discount '+disc+'% > 10%'))return;
  var tot=cartTotals();
  $('pay-title').textContent=isQuotation?LB('কোটেশন','Quotation'):LB('পেমেন্ট','Split payment');
  $('quote-terms').hidden=!isQuotation;
  $('pay-grid').style.display=isQuotation?'none':'';
  $('pay-fill-row').style.display=isQuotation?'none':'';
  $('pay-balance').style.display=isQuotation?'none':'';
  $('pay-total').textContent=money(tot.total)+(isQuotation?LB(' (কোটেশন — স্টক কমবে না)',' (Quotation — no stock change)'):'');
  ['cash','bkash','nagad','card','baki'].forEach(function(m){$('pay-'+m).value='';var tx=$('txn-'+m);if(tx)tx.value='';});
  var lp=$('pay-loyalty-points');if(lp)lp.value='';
  ['pay-gift-code','pay-gift-amount'].forEach(function(id){var el=$(id);if(el)el.value='';});var gh=$('gift-hint');if(gh)gh.textContent=LB('Code বসালে balance দেখাবে','Enter a code to see the balance');var cust0=state.customers.find(function(c){return c.id===$('pos-customer').value;});var lh=$('loyalty-hint');if(lh)lh.textContent=cust0&&!cust0.walkIn?('⭐ '+(cust0.points||0)+' points · min '+loyaltyCfg(state.settings).minRedeem+' · max '+loyaltyCfg(state.settings).maxPct+'% of bill'):'Named customer only';
  $('pay-cash').value=isQuotation?'':tot.total;
  $('pay-tendered').value=isQuotation?'':tot.total;
  $('pay-confirm').textContent=isQuotation?LB('কোটেশন সেভ করুন (পেমেন্ট নয়)','Save quotation (no payment)'):LB('বিক্রি নিশ্চিত করুন','Confirm sale');
  $('pay-error').textContent='';updatePayBalance();
  $('pay-modal').classList.add('open');
}
function loyaltyRedeemPoints(){var el=$('pay-loyalty-points');return el?Math.floor(Number(el.value)||0):0;}
function readPayments(){
  var pays=['cash','bkash','nagad','card','baki'].map(function(m){
    var tx=$('txn-'+m);
    return {method:m,amount:Number($('pay-'+m).value)||0,txnId:tx?tx.value.trim():''};
  });
  var giftAmt=Number(($('pay-gift-amount')||{}).value)||0;
  var giftCode=normalizeGiftCode(($('pay-gift-code')||{}).value);
  if(giftAmt>0||giftCode)pays.push({method:'giftcard',amount:round2(giftAmt),txnId:giftCode});
  var pts=loyaltyRedeemPoints();
  if(pts>0)pays.push({method:'loyalty',amount:round2(pts*loyaltyCfg(state.settings).pointValue),points:pts,txnId:''});
  return pays.filter(function(p){return p.amount>0;});
}
function updatePayBalance(){
  var tot=cartTotals();var bal=splitBalance(tot.total,readPayments());
  $('pay-balance').innerHTML='মোট <b>'+money(tot.total)+'</b> · দেওয়া হয়েছে <b>'+money(bal.paid)+'</b>'+
    (bal.remaining>0?' · <span class="danger">বাকি আছে '+money(bal.remaining)+'</span>':'')+
    (bal.change?' · <span class="change-ok">ফেরত দিতে হবে '+money(bal.change)+'</span>':'')+
    (bal.balanced?' · <span class="change-ok">✓ মিলেছে</span>':'');
  document.querySelectorAll('[data-fill]').forEach(function(b){
    b.disabled=bal.remaining<=0;b.textContent='বাকি '+money(Math.max(0,bal.remaining))+' → '+b.getAttribute('data-fill-label');});
}
function fillPayRemaining(method){
  var tot=cartTotals();
  var next=fillRemaining(tot.total,readPayments(),method);
  ['cash','bkash','nagad','card','baki'].forEach(function(m){
    var hit=next.find(function(p){return p.method===m;});
    $('pay-'+m).value=hit?hit.amount:'';});
  if(method==='cash')$('pay-tendered').value=$('pay-cash').value;
  updatePayBalance();
}
function existingTxnIds(){
  var ids=[];state.sales.forEach(function(s){(s.payments||[]).forEach(function(p){if(p.txnId&&['bkash','nagad','card'].indexOf(p.method)>=0)ids.push(p.txnId);});});
  (state.giftCards||[]).forEach(function(g){if(g.txnId)ids.push(g.txnId);});
  (state.expenses||[]).forEach(function(x){if(x.txnId&&!x.voided)ids.push(x.txnId);});return ids;
}
function confirmCheckout(){
  for(var ci=0;ci<cart.length;ci++){var cl=cart[ci],vq2=validateQtyForUnit(cl.qty,cl.unit);
    if(!vq2.ok){$('pay-error').textContent=vq2.errors.join('; ')+' ('+cl.nameBn+')';return;}
    var cp=productById(cl.productId);
    if(!isQuotation&&cp&&cl.qty>cp.stock){$('pay-error').textContent='Stock মাত্র '+fmtQty(cp.stock,cp.unit)+' — '+cl.nameBn;return;}}
  var tot=cartTotals();var payments=isQuotation?[]:readPayments();
  var cust=state.customers.find(function(c){return c.id===$('pos-customer').value;});
  // A quotation is not a payment: no split-payment validation, nothing owed yet.
  var v=isQuotation?{ok:true,balance:{change:0}}:validatePayments(tot.total,payments,existingTxnIds());
  if(!v.ok){$('pay-error').textContent=v.errors.join(' · ');return;}
  if(appliedCouponCode&&!tot.couponCode){$('pay-error').textContent=tot.couponError||'Coupon is not valid on this bill — remove it or fix the bill';return;}
  var bakiPay=payments.find(function(p){return p.method==='baki';});
  var loyaltyPay=payments.find(function(p){return p.method==='loyalty';});
  var giftPay=payments.find(function(p){return p.method==='giftcard';});
  var giftCard=null;
  if(!isQuotation&&giftPay){
    giftCard=findGiftCard(state.giftCards,giftPay.txnId);
    var gc=giftRedeemCheck(giftCard,giftPay.amount,tot.total,new Date().toISOString().slice(0,10));
    if(!gc.ok){$('pay-error').textContent=gc.errors.join(' · ');return;}
    if(v.balance.change>0){$('pay-error').textContent='Gift card দিয়ে ফেরত নগদ দেওয়া যাবে না — payment ঠিক বিলের সমান করুন (change 0)';return;}
  }
  if(!isQuotation&&loyaltyRedeemPoints()>0){
    var lc=loyaltyRedeemCheck(cust,tot.total,loyaltyRedeemPoints(),state.settings);
    if(!lc.ok){$('pay-error').textContent=lc.errors.join(' · ');return;}
  }
  if(bakiPay){
    if(!cust||cust.walkIn){$('pay-error').textContent='Select a named customer for baki';return;}
    var chk=checkBakiLimit(cust,bakiPay.amount);
    if(chk.requiresPin&&!requirePin('baki over limit by '+money(chk.overBy))){$('pay-error').textContent='Baki over limit — manager PIN required';return;}
  }
  if(!isQuotation&&!guardClosedDate(new Date().toISOString().slice(0,10),'sale')){$('pay-error').textContent='বন্ধ তারিখে বিক্রি বাতিল — override ছাড়া হবে না';return;}
  var sale={uuid:generateUUID(),branchId:sanitizeBranchId(state.settings.branchId),invoice:branchInvoice(state.settings.branchId,(state.deviceSeq||0)+1),
    date:new Date().toISOString().slice(0,10),at:new Date().toISOString(),
    customerId:cust?cust.id:'',customerName:cust?cust.name:'Walk-in',customerPhone:cust?cust.phone||'':'',
    items:JSON.parse(JSON.stringify(cart)),discountPct:tot.discountPct,
    subtotal:tot.subtotal,discount:tot.discount,vat:tot.vat,netExVat:tot.netExVat,total:tot.total,
    payments:payments,change:v.balance.change,quotation:isQuotation,coupon:tot.couponCode?{code:tot.couponCode,amount:tot.couponDiscount}:null,
    soldBy:currentUser?currentUser.name+' ('+currentUser.role+')':'',
    soldById:currentUser?currentUser.id:'',
    profit:round2(cart.reduce(function(a,l){return a+(l.price-l.cost)*l.qty;},0)-tot.discount-(tot.couponDiscount||0))};
  if(isQuotation){
    state.products=quotationStockEffect(state.products,cart); // explicitly no stock change
    // Bug fix: quotations were never saved and reused the next sale's invoice
    // number. They now get their own QTN-<branch>-<seq> number, a 7-day
    // validity, a saved record for the Quotation List, and a sync event.
    state.quoteSeq=(state.quoteSeq||0)+1;
    sale.invoice=quotationNumber(state.settings.branchId,state.quoteSeq);
    sale.status='open';
    sale.validUntil=new Date(Date.now()+7*864e5).toISOString().slice(0,10);
    state.quotations.unshift(sale);
    emitEvent('QUOTATION_CREATED',sale.invoice,sale);
    audit('quotation',sale.invoice+' '+money(sale.total)+' valid till '+sale.validUntil);
  }else{
    cart.forEach(function(l){
      var p=productById(l.productId);if(!p)return;
      var res=applyFefoToBatches(p.batches,l.qty);p.batches=res.batches;
      p.stock=Math.max(0,round3(p.stock-l.qty));
    });
    if(cust&&!cust.walkIn){
      var redeemPts=loyaltyPay?loyaltyPay.points:0;
      var earnPts=loyaltyEarn(sale.total,loyaltyPay?loyaltyPay.amount:0,state.settings);
      sale.loyalty={earn:earnPts,redeem:redeemPts,redeemAmount:loyaltyPay?loyaltyPay.amount:0};
      var updatedCust=applyLoyalty(cust,earnPts,redeemPts,sale.invoice,sale.date);
      cust.points=updatedCust.points;cust.loyaltyLedger=updatedCust.loyaltyLedger;
      if(earnPts||redeemPts){emitEvent('LOYALTY_MOVEMENT',sale.invoice,{customerId:cust.id,invoice:sale.invoice,earn:earnPts,redeem:redeemPts,balance:cust.points});
        audit('loyalty',cust.name+' earn '+earnPts+' redeem '+redeemPts+' balance '+cust.points+' pts · '+sale.invoice);}
    }
    if(bakiPay&&cust){cust.balance=round2(cust.balance+bakiPay.amount);
      cust.ledger.push({date:sale.date,type:'baki',amount:bakiPay.amount,note:sale.invoice});}
    if(sale.coupon){
      var ci=state.coupons.findIndex(function(c){return normalizeCouponCode(c.code)===sale.coupon.code;});
      if(ci>=0){state.coupons[ci]=applyCouponUsage(state.coupons[ci],sale.invoice,cust&&!cust.walkIn?cust.id:'',sale.date,sale.coupon.amount);
        emitEvent('COUPON_REDEEMED',sale.invoice,{code:sale.coupon.code,amount:sale.coupon.amount,customerId:cust?cust.id:'',usedCount:state.coupons[ci].usedCount});
        audit('coupon_redeemed',sale.coupon.code+' −'+money(sale.coupon.amount)+' · '+sale.invoice);}}
    if(giftPay&&giftCard){
      var gi=state.giftCards.findIndex(function(x){return x.code===giftCard.code;});
      state.giftCards[gi]=applyGiftRedeem(giftCard,giftPay.amount,sale.invoice,sale.date);
      sale.giftCard={code:giftCard.code,amount:giftPay.amount,balanceAfter:state.giftCards[gi].balance};
      emitEvent('GIFT_CARD_REDEEMED',giftCard.code,{code:giftCard.code,invoice:sale.invoice,amount:giftPay.amount,balanceAfter:state.giftCards[gi].balance});
      audit('gift_redeemed',giftCard.code+' −'+money(giftPay.amount)+' · '+sale.invoice+' · balance '+money(state.giftCards[gi].balance));}
    state.sales.unshift(sale);
    emitEvent('SALE_CREATED',sale.invoice,sale);
    if(pendingQuoteId){
      var pq=state.quotations.find(function(q){return q.invoice===pendingQuoteId;});
      if(pq&&quotationStatus(pq)==='open'){
        pq.status='converted';pq.convertedInvoice=sale.invoice;
        emitEvent('QUOTATION_CONVERTED',pq.invoice,{quotation:pq.invoice,invoice:sale.invoice});
        audit('quotation_converted',pq.invoice+' -> '+sale.invoice);
      }
      pendingQuoteId=null;
    }
    audit(isOnline()?'sale':'sale_queued_offline',sale.invoice+' '+money(sale.total)+' · outbox '+state.outbox.length);
  }
  lastSale=sale;cart=[];appliedCouponCode='';var ci2=$('coupon-code');if(ci2)ci2.value='';$('pos-discount').value=0;$('pos-discount-amt').value='';$('pos-payable').value='';
  $('pay-modal').classList.remove('open');save();renderPOS();renderStatus();
  toast((isQuotation?'Quotation ':'Sale ')+sale.invoice+' saved · '+money(sale.total)+(sale.change?' · Change '+money(sale.change):''));
  var waMemo=invoiceWhatsAppMemo(sale,state.settings);
  $('last-sale').innerHTML='<button class="mini-btn" id="print-thermal">Print 80mm Receipt</button> '+
    '<button class="mini-btn" id="print-thermal58">Print 58mm Receipt</button> '+
    '<button class="mini-btn" id="print-mushak">Print A4 Mushak 6.3-style</button> '+
    '<a class="mini-btn" id="wa-memo" target="_blank" rel="noopener" href="'+esc(state.lang==='en'?waMemo.whatsappUrlEn:waMemo.whatsappUrlBn)+'">'+LB('💬 WhatsApp মেমো','💬 WhatsApp memo')+'</a> <span>'+esc(sale.invoice)+' · '+money(sale.total)+'</span>';
  $('print-thermal').onclick=function(){printReceipt(sale,'80');};
  $('print-thermal58').onclick=function(){printReceipt(sale,'58');};
  $('print-mushak').onclick=function(){printReceipt(sale,true);};
}

/* sales return / refund against original invoice */
var returnSale=null;
function findReturnSale(){
  var q=($('return-invoice').value||'').trim().toLowerCase();
  returnSale=q?state.sales.find(function(s){return s.invoice.toLowerCase()===q;})||null:null;
  var box=$('return-box');
  if(!q){box.innerHTML='';return;}
  if(!returnSale){box.innerHTML='<p class="danger">Invoice পাওয়া যায়নি — আগে একটি sale করুন, তারপর সেই invoice নম্বর দিন।</p>';return;}
  var already={};
  state.returns.filter(function(r){return r.invoice===returnSale.invoice;})
    .forEach(function(r){r.items.forEach(function(l){already[l.productId]=(already[l.productId]||0)+l.qty;});});
  box.innerHTML='<p class="muted">'+esc(returnSale.invoice)+' · '+esc(returnSale.customerName)+' · '+money(returnSale.total)+
    (returnSale.discountPct?' · discount '+returnSale.discountPct+'%':'')+'</p>'+
    returnSale.items.map(function(l,i){
      var max=l.qty-(already[l.productId]||0);
      return '<div class="cart-line"><div><strong>'+esc(state.lang==='bn'?l.nameBn:l.nameEn)+'</strong>'+
      '<small>sold '+fmtQty(l.qty,l.unit)+' · already returned '+fmtQty(already[l.productId]||0,l.unit)+' · '+money(l.price)+'/'+unitLabel(l.unit)+'</small></div>'+
      '<div class="qty-ctrl"><input type="number" step="any" min="0" max="'+max+'" value="0" id="ret-qty-'+i+'" style="width:64px" aria-label="Return qty">'+
      '<label class="check-row"><input type="checkbox" id="ret-restock-'+i+'" checked> Restock</label></div></div>';
    }).join('')+
    '<label>Refund method <select id="return-method">'+
    '<option value="cash">Cash</option><option value="bkash">bKash</option><option value="nagad">Nagad</option>'+
    '<option value="baki-adjust">Baki থেকে কাটুন (credit adjust)</option>'+
    '<option value="store-credit">🎁 স্টোর ক্রেডিট / Gift card দিন (নগদ ফেরত নয়)</option></select></label>'+
    '<label>কারণ / Reason <input id="return-reason" placeholder="e.g. damaged, wrong item"></label>'+
    '<p id="return-error" class="danger"></p>'+
    '<button class="btn btn-amber" id="return-confirm">Process return (Manager PIN)</button>';
  $('return-confirm').onclick=processReturn;
}
function processReturn(){
  if(!returnSale)return;
  var items=returnSale.items.map(function(l,i){
    return {productId:l.productId,qty:Number($('ret-qty-'+i).value)||0,restock:$('ret-restock-'+i).checked};
  });
  var res=calcReturn(returnSale,items,state.returns);
  if(!res.ok){$('return-error').textContent=res.errors.join(' · ');return;}
  var method=$('return-method').value;
  var cust=state.customers.find(function(c){return c.id===returnSale.customerId;});
  if(method==='baki-adjust'&&(!cust||cust.id==='C05')){
    $('return-error').textContent='Baki adjust-এর জন্য named customer-এর sale লাগবে';return;}
  if(!requirePin('sales return '+returnSale.invoice+' refund '+money(res.refundTotal)))return;
  if(!guardClosedDate(new Date().toISOString().slice(0,10),'sales return '+returnSale.invoice,{pinAlready:true}))return;
  res.lines.forEach(function(l){
    if(!l.restock)return; // damaged / not resalable: refund only, no shelf stock
    var p=productById(l.productId);if(!p)return;
    p.stock+=l.qty;
    var batch=p.batches.filter(function(b){return b.qty>0;})
      .sort(function(a,b){return a.expiry.localeCompare(b.expiry);})[0]||p.batches[0];
    if(batch)batch.qty+=l.qty;
    else p.batches.push({id:p.id+'-RET'+Date.now().toString().slice(-5),qty:l.qty,
      expiry:new Date(Date.now()+90*864e5).toISOString().slice(0,10),cost:p.cost});
  });
  if(method==='baki-adjust'&&cust){
    cust.balance=round2(Math.max(0,cust.balance-res.refundTotal));
    cust.ledger.push({date:new Date().toISOString().slice(0,10),type:'return',amount:res.refundTotal,note:returnSale.invoice});
  }
  var giftCode='';
  if(method==='store-credit'){
    state.giftSeq=(state.giftSeq||0)+1;
    var gr=makeGiftCard({amount:res.refundTotal,method:'store-credit',expiryMonths:12,
      buyer:returnSale.customerName,recipient:returnSale.customerName,
      customerId:returnSale.customerId||'',sourceInvoice:returnSale.invoice,
      note:'Return store credit'},state.giftCards,state.giftSeq,state.settings.branchId,
      new Date().toISOString().slice(0,10),existingTxnIds());
    if(!gr.ok){state.giftSeq--;$('return-error').textContent=gr.errors.join(' · ');return;}
    giftCode=gr.card.code;state.giftCards.unshift(gr.card);
    emitEvent('GIFT_CARD_ISSUED',giftCode,gr.card);
    audit('gift_issued',giftCode+' '+money(res.refundTotal)+' store credit vs return '+returnSale.invoice);}
  var rec={id:'RET-'+Date.now().toString().slice(-8),branchId:sanitizeBranchId(state.settings.branchId),invoice:returnSale.invoice,giftCode:giftCode,
    processedBy:currentUser?currentUser.name+' ('+currentUser.role+')':'',
    processedById:currentUser?currentUser.id:'',
    date:new Date().toISOString().slice(0,10),at:new Date().toISOString(),
    customerId:returnSale.customerId||'',customerName:returnSale.customerName,items:res.lines,refundTotal:res.refundTotal,
    vatTotal:res.vatTotal,method:method,reason:($('return-reason').value||'').trim()};
  state.returns.unshift(rec);
  emitEvent('SALE_RETURNED',rec.invoice,{id:rec.id,invoice:rec.invoice,customerId:rec.customerId||'',items:rec.items,refundTotal:rec.refundTotal,method:method,reason:rec.reason||''});
  audit('sales_return',rec.id+' vs '+rec.invoice+' refund '+money(rec.refundTotal)+' via '+method+(rec.reason?' — '+rec.reason:''));
  save();returnSale=null;$('return-invoice').value='';$('return-box').innerHTML='';
  renderPOS();toast('Return '+rec.id+' saved · Refund '+money(rec.refundTotal)+' ('+method+')'+(giftCode?' · 🎁 '+giftCode:''));
}

/* print */
function printReceipt(sale,format){
  var spec=receiptFormatSpec(format),a4=spec.a4;
  var s=state.settings;
  var rows=sale.items.map(function(l){
    var lineVat=l.vatRate?round2(l.price*l.qty*(1-sale.discountPct/100)*l.vatRate/(100+l.vatRate)):0;
    var mp=productById(l.productId);return '<tr><td>'+productImgHtml(mp,'memo-prod-img')+esc(l.nameBn)+' / '+esc(l.nameEn)+'</td><td>'+fmtQty(l.qty,l.unit)+'</td><td>'+money(l.price)+'</td><td>'+(l.vatRate||0)+'%</td><td>'+money(lineVat)+'</td><td>'+money(l.price*l.qty)+'</td></tr>';
  }).join('');
  var pays=sale.payments.map(function(p){return '<div>'+esc(p.method.toUpperCase())+': '+money(p.amount)+(p.txnId?' · Txn '+esc(p.txnId):'')+'</div>';}).join('');
  var html='<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><title>'+esc(sale.invoice)+'</title><style>'+
    '@page{size:'+spec.page+';margin:'+spec.margin+'}'+
    'body{font-family:"Hind Siliguri",Inter,sans-serif;color:#111;font-size:'+spec.fontPx+'px;'+(spec.width?'width:'+spec.width:'')+'}'+
    'h1{font-size:'+spec.h1Px+'px;margin:0;text-align:center} .c{text-align:center} table{width:100%;border-collapse:collapse;margin:10px 0}'+
    'th,td{border-bottom:1px solid #999;padding:'+spec.cellPad+';text-align:left} td:nth-child(n+2),th:nth-child(n+2){text-align:right}'+
    '.tot{text-align:right} .sig{margin-top:44px;display:flex;justify-content:space-between} .line{border-top:1px solid #111;padding-top:4px;width:40%}'+
    '.memo-prod-img{width:'+spec.imgPx+'px;height:'+spec.imgPx+'px;object-fit:cover;border-radius:6px;vertical-align:middle;margin-right:6px}'+'.shop-logo-print{display:block;margin:0 auto 6px;max-width:'+spec.logoMaxW+';max-height:'+spec.logoMaxH+';object-fit:contain}'+
    '</style></head><body>'+
    logoImgHtml(s.logo,'shop-logo-print',s.shopName)+
    '<h1>'+esc(s.shopName)+' / '+esc(s.shopNameEn)+'</h1><div class="c">'+esc(s.address)+'<br>BIN: '+esc(s.bin)+'</div>'+
    '<h2 class="c">'+(a4?'কর চালানপত্র (Mushak 6.3-style) / Tax Invoice':'রসিদ / Receipt')+(sale.quotation?' — QUOTATION':'')+'</h2>'+
    '<div>Invoice: '+esc(sale.invoice)+' · Date: '+esc(sale.date)+'<br>Customer: '+esc(sale.customerName)+'</div>'+
    '<table><tr><th>পণ্য / Item</th><th>Qty</th><th>Rate</th><th>VAT%</th><th>VAT</th><th>Amount</th></tr>'+rows+'</table>'+
    '<div class="tot">Subtotal: '+money(sale.subtotal)+'<br>Discount: −'+money(sale.discount)+(sale.coupon?'<br>🎟 Coupon '+esc(sale.coupon.code)+': −'+money(sale.coupon.amount):'')+
    '<br>Net (ex-VAT): '+money(sale.netExVat)+'<br>VAT (inclusive split): '+money(sale.vat)+
    '<br><strong>Total: '+money(sale.total)+'</strong>'+(sale.change?'<br>Change: '+money(sale.change):'')+'</div>'+
    '<div style="margin-top:8px"><strong>Payments</strong>'+pays+'</div>'+
    '<p>কথায়: '+esc(amountInWordsBn(sale.total))+'<br>In words: '+esc(amountInWordsEn(sale.total))+'</p>'+
    (a4?'<div class="sig"><div class="line">ক্রেতার স্বাক্ষর / Buyer signature</div><div class="line">বিক্রেতার স্বাক্ষর / Seller signature</div></div>'+
      '<p style="font-size:10px;color:#555">Mushak 6.3-style layout for demo — verify current NBR/EFD compliance before legal use.</p>':'<p class="c">ধন্যবাদ! আবার আসবেন।</p>')+
    '<script>window.onload=function(){window.print();}<\/script></body></html>';
  var w=window.open('','_blank');if(!w){toast('Popup blocked — allow popups to print');return;}
  w.document.write(html);w.document.close();
}


/* Sales List + Quotation List (saved, searchable, view/print/convert) */
function histDocs(){return histTab==='sales'?state.sales:state.quotations;}
function renderHistory(){
  document.querySelectorAll('[data-histtab]').forEach(function(b){
    b.classList.toggle('active',b.dataset.histtab===histTab);
    b.textContent=(b.dataset.histtab==='sales'?'Sales List / বিক্রির তালিকা':'Quotation List / কোটেশনের তালিকা')+
      ' ('+(b.dataset.histtab==='sales'?state.sales.length:state.quotations.length)+')';});
  var statusSel=$('hist-status'), curStatus=statusSel.value;
  var opts=histTab==='sales'
    ?[['','All statuses'],['paid','Paid'],['partial','Partial — baki due'],['baki','Full baki']]
    :[['','All statuses'],['open','Open'],['converted','Converted'],['expired','Expired'],['cancelled','Cancelled']];
  statusSel.innerHTML=opts.map(function(o){return '<option value="'+o[0]+'">'+o[1]+'</option>';}).join('');
  statusSel.value=opts.some(function(o){return o[0]===curStatus;})?curStatus:'';
  $('hist-method-wrap').style.display=histTab==='sales'?'':'none';
  var docs=searchDocuments(histDocs(),{query:$('hist-search').value,from:$('hist-from').value,
    to:$('hist-to').value,status:statusSel.value,
    method:histTab==='sales'?$('hist-method').value:''});
  var sum=summarizeDocuments(docs);
  $('hist-summary').innerHTML=
    card(histTab==='sales'?'Invoices':'Quotations',sum.count,'matching filters')+
    card('Total',money(sum.total),'VAT '+money(sum.vat)+' · discount '+money(sum.discount))+
    (histTab==='sales'
      ?card('Received / Baki due',money(sum.paidNow),money(sum.baki)+' still owed as baki')
      :card('Open value',money(summarizeDocuments(state.quotations.filter(function(q){
          return quotationStatus(q)==='open';})).total),'open quotations, not yet sales'));
  $('hist-head').innerHTML='<tr><th>'+(histTab==='sales'?'Invoice':'Quotation')+'</th><th>Date</th><th>Customer</th>'+
    '<th>Items</th><th>Total</th><th>'+(histTab==='sales'?'Paid / Baki':'Valid till')+'</th><th>Status</th><th>Actions</th></tr>';
  $('hist-table').innerHTML=docs.map(function(d){
    var st=d.quotation?quotationStatus(d):docPaymentSummary(d).status;
    var pay=docPaymentSummary(d);
    var chipCls=(st==='paid'||st==='open')?'chip-on':(st==='partial'||st==='expired')?'chip-amber':'chip-off';
    var waRow=invoiceWhatsAppMemo(d,state.settings);
    var acts='<button class="mini-btn" data-hview="'+esc(d.invoice)+'">View</button> '+
      '<button class="mini-btn" data-hprint="'+esc(d.invoice)+'">Print</button> '+
      '<a class="mini-btn" target="_blank" rel="noopener" href="'+esc(state.lang==='en'?waRow.whatsappUrlEn:waRow.whatsappUrlBn)+'">💬 WhatsApp</a> ';
    if(histTab==='sales')acts+='<button class="mini-btn" data-hreturn="'+esc(d.invoice)+'">Return</button>';
    else{
      if(st==='open'||st==='expired')acts+='<button class="mini-btn" data-hconvert="'+esc(d.invoice)+'">Convert to sale</button> ';
      acts+='<button class="mini-btn" data-hdup="'+esc(d.invoice)+'">Duplicate</button> ';
      if(st==='open')acts+='<button class="mini-btn" data-hcancel="'+esc(d.invoice)+'">Cancel</button>';
    }
    return '<tr><td><strong>'+esc(d.invoice)+'</strong>'+(d.convertedInvoice?'<br><small>→ '+esc(d.convertedInvoice)+'</small>':'')+
      '</td><td>'+esc(d.date)+'</td><td>'+esc(d.customerName)+(d.customerPhone?'<br><small>'+esc(d.customerPhone)+'</small>':'')+
      '</td><td>'+(d.items||[]).reduce(function(a,l){return a+(Number(l.qty)||0);},0)+'</td><td>'+money(d.total)+'</td><td>'+
      (histTab==='sales'?money(pay.paidNow)+(pay.baki?' / <span class="danger">'+money(pay.baki)+' baki</span>':''):esc(d.validUntil||'—'))+
      '</td><td><span class="chip '+chipCls+'">'+esc(st)+'</span></td><td class="hist-acts">'+acts+'</td></tr>';
  }).join('')||'<tr><td colspan="8" class="muted">No '+(histTab==='sales'?'sales':'quotations')+
    ' match — '+(histDocs().length?'try clearing the filters.':'make one from the POS screen first.')+'</td></tr>';
  function findDoc(inv){return histDocs().find(function(d){return d.invoice===inv;});}
  document.querySelectorAll('[data-hview]').forEach(function(b){b.onclick=function(){viewDocument(findDoc(b.dataset.hview));};});
  document.querySelectorAll('[data-hprint]').forEach(function(b){b.onclick=function(){var d=findDoc(b.dataset.hprint);if(d)printReceipt(d,true);};});
  document.querySelectorAll('[data-hreturn]').forEach(function(b){b.onclick=function(){
    showScreen('pos');$('return-invoice').value=b.dataset.hreturn;findReturnSale();};});
  document.querySelectorAll('[data-hconvert]').forEach(function(b){b.onclick=function(){convertQuotation(findDoc(b.dataset.hconvert));};});
  document.querySelectorAll('[data-hdup]').forEach(function(b){b.onclick=function(){duplicateQuotation(findDoc(b.dataset.hdup));};});
  document.querySelectorAll('[data-hcancel]').forEach(function(b){b.onclick=function(){
    var q=findDoc(b.dataset.hcancel);if(!q)return;
    if(!requirePin('cancel quotation '+q.invoice))return;
    q.status='cancelled';emitEvent('QUOTATION_CANCELLED',q.invoice,{quotation:q.invoice});
    audit('quotation_cancelled',q.invoice);save();renderHistory();toast('Quotation '+q.invoice+' cancelled');};});
  renderStatus();
}
function viewDocument(d){
  if(!d)return;
  var pay=docPaymentSummary(d);
  $('hist-detail').innerHTML='<h3>'+esc(d.invoice)+' · '+esc(d.customerName)+
    (d.customerPhone?' · '+esc(d.customerPhone):'')+' · '+esc(d.date)+
    (d.quotation?' · '+esc(quotationStatus(d))+(d.validUntil?' · valid till '+esc(d.validUntil):''):'')+'</h3>'+
    '<div class="table-wrap"><table class="table dense"><thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead><tbody>'+
    (d.items||[]).map(function(l){return '<tr><td>'+esc(l.nameBn)+' / '+esc(l.nameEn)+'</td><td>'+l.qty+'</td><td>'+
      money(l.price)+'</td><td>'+money(l.price*l.qty)+'</td></tr>';}).join('')+'</tbody></table></div>'+
    '<p>Subtotal '+money(d.subtotal)+' · Discount −'+money(d.discount)+' ('+(d.discountPct||0)+'%) · VAT (inclusive) '+
    money(d.vat)+' · <strong>Total '+money(d.total)+'</strong>'+
    (d.quotation?'':'<br>Received '+money(pay.paidNow)+(pay.baki?' · Baki due '+money(pay.baki):'')+
      ' · Payments: '+((d.payments||[]).map(function(p){return esc(p.method)+' '+money(p.amount)+
        (p.txnId?' ('+esc(p.txnId)+')':'');}).join(', ')||'—'))+'</p>'+
    '<div class="btn-row"><button class="mini-btn" id="hd-print80">Print 80mm</button>'+
    '<button class="mini-btn" id="hd-print58">Print 58mm</button>'+
    '<button class="mini-btn" id="hd-printa4">Print A4</button>'+
    '<a class="mini-btn" id="hd-wa" target="_blank" rel="noopener" href="'+esc(state.lang==='en'?invoiceWhatsAppMemo(d,state.settings).whatsappUrlEn:invoiceWhatsAppMemo(d,state.settings).whatsappUrlBn)+'">'+LB('💬 WhatsApp মেমো','💬 WhatsApp memo')+'</a></div>';
  $('hd-print80').onclick=function(){printReceipt(d,'80');};
  $('hd-print58').onclick=function(){printReceipt(d,'58');};
  $('hd-printa4').onclick=function(){printReceipt(d,true);};
  $('hist-detail').scrollIntoView({behavior:'smooth',block:'nearest'});
}
function convertQuotation(q){
  if(!q)return;
  var chk=quotationConversionCheck(q,state.products);
  if(!chk.ok){
    toast('Stock কম: '+chk.shortages.map(function(l){
      return (state.lang==='bn'?l.nameBn:l.nameEn)+' need '+l.qty+', have '+l.stock;}).join('; ')+
      ' — purchase first, then convert');
    viewDocument(q);return;
  }
  cart=JSON.parse(JSON.stringify(q.items));
  pendingQuoteId=q.invoice;isQuotation=false;$('quotation-toggle').checked=false;
  showScreen('pos');
  if(q.customerId)$('pos-customer').value=q.customerId;
  $('pos-discount').value=q.discountPct||0;
  renderCart();
  toast(q.invoice+' loaded in cart at quoted prices'+
    (chk.priceChanges.length?' (price changed since quote: '+chk.priceChanges.map(function(l){
      return l.nameEn+' '+money(l.quotedPrice)+'→'+money(l.currentPrice);}).join(', ')+')':'')+
    ' — checkout to complete the sale');
}
function duplicateQuotation(q){
  if(!q)return;
  var copy=JSON.parse(JSON.stringify(q));
  state.quoteSeq=(state.quoteSeq||0)+1;
  copy.uuid=generateUUID();copy.invoice=quotationNumber(state.settings.branchId,state.quoteSeq);
  copy.date=new Date().toISOString().slice(0,10);copy.at=new Date().toISOString();
  copy.status='open';delete copy.convertedInvoice;
  copy.validUntil=new Date(Date.now()+7*864e5).toISOString().slice(0,10);
  state.quotations.unshift(copy);
  emitEvent('QUOTATION_CREATED',copy.invoice,copy);
  audit('quotation_duplicated',q.invoice+' -> '+copy.invoice);
  save();renderHistory();toast('Duplicated as '+copy.invoice+' (valid till '+copy.validUntil+')');
}

/* inventory */
/* Inventory hub: one task open at a time, so the screen is never a
   wall of panels. Every feature stays — batch/expiry/FEFO stock table,
   add product, label wizard, count/write-off, price, reorder, transfer. */
var INV_PANELS=['stock','label','add','import','count','price','reorder','transfer','photo'];
function showInvPanel(key,scroll){
  if(INV_PANELS.indexOf(key)<0)key='stock';
  document.querySelectorAll('[data-invpanel-body]').forEach(function(el){
    el.hidden=el.dataset.invpanelBody!==key;});
  document.querySelectorAll('[data-invpanel]').forEach(function(b){
    var on=b.dataset.invpanel===key;
    b.classList.toggle('is-active',on);
    b.setAttribute('aria-expanded',on?'true':'false');});
  if(scroll){var el=document.querySelector('[data-invpanel-body="'+key+'"]');
    if(el&&el.scrollIntoView)el.scrollIntoView({behavior:'smooth',block:'start'});}
}
/* Run74: every Inventory product selector = dropdown PLUS type-to-search
   box (name/barcode, live filter). filteredProductsFor reads the search
   box paired with a select; empty query = full list, exact barcode first. */
function filteredProductsFor(selectId){
  var box=document.querySelector('[data-prod-search="'+selectId+'"]');
  return labelSearch(state.products,box?box.value:'',99999);
}
function noProductOption(){return '<option value="" disabled>'+LB('কোনো পণ্য পাওয়া যায়নি — নাম বা বারকোড বদলে লিখুন','No product found — try another name or barcode')+'</option>';}
function renderInventory(){renderTransfers();renderProductPhoto();renderLabels();renderStockAdjust();renderReorderSettings();renderPriceControl();
  var nps=$('np-supplier');if(nps){var keepNps=nps.value;nps.innerHTML='<option value="">Supplier (reorder-এর জন্য)</option>'+state.suppliers.map(function(x){return '<option value="'+x.id+'">'+esc(x.name)+'</option>';}).join('');nps.value=keepNps;}
  /* Run80: View Stock search + category + sort over the filter chips */
  var issBox=$('inv-stock-search'),issCat=$('inv-stock-category'),issSort=$('inv-stock-sort');
  if(issBox)issBox.placeholder=LB('🔎 নাম / বারকোড / ক্যাটাগরি লিখুন… (যেমন: চাল, rice, বারকোড)',
    '🔎 Type name / barcode / category… (e.g. rice, চাল, barcode)');
  if(issCat){
    var cats=[];state.products.forEach(function(p){
      var c=String(p.category||'');if(c&&cats.indexOf(c)<0)cats.push(c);});
    cats.sort();
    var keepCat=issCat.value;
    issCat.innerHTML='<option value="">'+LB('সব ক্যাটাগরি','All categories')+'</option>'+
      cats.map(function(c){return '<option value="'+esc(c)+'">'+esc(c)+'</option>';}).join('');
    if(cats.indexOf(keepCat)>=0)issCat.value=keepCat;}
  document.querySelectorAll('[data-invfilter]').forEach(function(b){
    var on=b.dataset.invfilter===invFilter;
    b.classList.toggle('is-active',on);b.setAttribute('aria-pressed',on?'true':'false');});
  var stockQuery=issBox?issBox.value:'';
  var list=searchStock(state.products,stockQuery,{filter:invFilter,
    category:issCat?issCat.value:'',sort:issSort?issSort.value:'match'});
  var issSum=$('inv-stock-summary');
  if(issSum){var ss=stockSearchSummary(list);
    issSum.textContent=LB('দেখাচ্ছে ','Showing ')+bnDigits(ss.count)+
      LB('টি পণ্য (মোট ',' of ')+bnDigits(state.products.length)+
      LB('টির মধ্যে) · স্টক ',' products · stock ')+bnDigits(ss.stockQty)+
      LB(' · ক্রয়মূল্যে ',' · at cost ')+money(ss.costValue)+
      LB(' · বিক্রয়মূল্যে ',' · at selling price ')+money(ss.retailValue)+
      (ss.lowCount?LB(' · কম স্টক ',' · low ')+bnDigits(ss.lowCount):'')+
      (ss.outCount?LB(' · স্টক শেষ ',' · out of stock ')+bnDigits(ss.outCount):'');}
  var issClear=$('inv-stock-clear');
  if(issClear)issClear.hidden=!String(stockQuery||'').trim();
  var exactCode=stockSearchNorm(stockQuery);
  $('inv-table').innerHTML=list.length?list.map(function(p){
    var nearest=p.batches.filter(function(b){return b.qty>0;}).sort(function(a,b){return a.expiry.localeCompare(b.expiry);})[0];
    return '<tr'+(exactCode&&stockSearchNorm(p.barcode)===exactCode?' class="inv-exact"':'')+'><td>'+productImgHtml(p,'prod-thumb')+'<strong>'+esc(p.nameBn)+'</strong><br><small>'+esc(p.nameEn)+' · '+esc(p.barcode)+' · '+money(p.price)+'/'+unitLabel(p.unit)+'</small></td>'+
    '<td>'+esc(p.category)+'</td><td>'+money(p.cost)+'</td><td>'+money(p.price)+'<br><small>WS '+money(p.wholesale)+'</small></td>'+
    '<td>'+p.vatRate+'%</td><td class="'+(p.stock<=p.lowAt?'danger':'')+'">'+fmtQty(p.stock,p.unit)+'</td>'+
    '<td>'+(nearest?esc(nearest.id)+' · '+nearest.expiry+' ('+daysTo(nearest.expiry)+'d)':'—')+'<br><small>FEFO first</small></td>'+
    '<td><button class="mini-btn" data-adj="'+p.id+':1">+1</button> <button class="mini-btn" data-adj="'+p.id+':-1">−1</button> <button class="mini-btn" data-label="'+p.id+'">🏷 Label</button> <button class="mini-btn" data-photo="'+p.id+'">📷 '+LB('ছবি','Photo')+'</button></td></tr>';
  }).join('')
  :'<tr><td colspan="8" class="inv-no-result">'+LB('🔎 কোনো পণ্য পাওয়া যায়নি — নাম, বারকোড বা ক্যাটাগরি বদলে লিখুন, অথবা “মুছুন” চেপে সব পণ্য দেখুন।','🔎 No product found — try another name, barcode or category, or tap Clear to see all products.')+'</td></tr>';
  document.querySelectorAll('[data-adj]').forEach(function(b){b.onclick=function(){
    var parts=b.dataset.adj.split(':');var p=productById(parts[0]);
    var delta=(+parts[1])*(isFractionalUnit(p.unit)?0.5:1);
    p.stock=Math.max(0,round3(p.stock+delta));
    if(delta>0){var last=p.batches[p.batches.length-1];if(last)last.qty+=delta;}
    else{var res=applyFefoToBatches(p.batches,Math.abs(delta));p.batches=res.batches;}
    emitEvent('STOCK_ADJUSTED',p.id,{productId:p.id,delta:delta,reason:'manual',stockAfter:p.stock});
    audit('stock_adjust',p.nameEn+' '+(delta>0?'+':'')+delta);save();renderInventory();renderStatus();};});
  document.querySelectorAll('[data-photo]').forEach(function(b){b.onclick=function(){
    var p=productById(b.dataset.photo); if(!p)return;
    var sb=$('ph-search'); if(sb)sb.value='';
    renderProductPhoto(); $('ph-product').value=p.id; renderProductPhoto();
    showInvPanel('photo',true);
  };});
  document.querySelectorAll('[data-label]').forEach(function(b){b.onclick=function(){
    var p=productById(b.dataset.label); if(!p)return;
    $('lbl-product').value=p.id;
    $('lbl-qty').value=Math.min(500,Math.max(1,Math.floor(Number(p.stock)||1)));
    showInvPanel('label');renderLabels();
    var panel=$('label-panel'); if(panel&&panel.scrollIntoView)panel.scrollIntoView({behavior:'smooth'});
  };});
}


/* stock count & write-off (Inventory): reason-coded shrinkage control.
   Manager/owner only (Inventory screen already is; requirePin audits the
   authorisation). The record, the STOCK_ADJUSTED sync event and the
   day-book non-cash loss all carry the same id/value, so branch, HQ and
   accounts agree. */
var ADJ_REASON_LABEL={expired:'মেয়াদ শেষ / Expired',damaged:'নষ্ট / Damaged',
  lost:'হারানো / Lost',count_short:'গণনায় কম / Count short',
  count_over:'গণনায় বেশি / Count over',verified:'গণনায় মিলেছে / Verified'};
function renderStockAdjust(){
  var sel=$('adj-product'); if(!sel)return;
  var cur=sel.value;
  var adjList=filteredProductsFor('adj-product');
  sel.innerHTML=adjList.length?adjList.map(function(p){
    return '<option value="'+p.id+'">'+esc(p.nameBn)+' · stock '+fmtQty(p.stock,p.unit)+' · cost '+money(p.cost)+'/'+unitLabel(p.unit)+'</option>';}).join(''):noProductOption();
  if(cur&&adjList.some(function(p){return p.id===cur;}))sel.value=cur;
  var mode=$('adj-mode')?$('adj-mode').value:'writeoff';
  var show=function(id,on){var el=$(id);if(el)el.style.display=on?'':'none';};
  show('adj-qty-wrap',mode==='writeoff');show('adj-reason-wrap',mode==='writeoff');
  show('adj-counted-wrap',mode==='count');show('adj-expiry-wrap',mode==='count');
  var p=productById(sel.value);
  $('adj-status').textContent=p?(LB('সিস্টেমে স্টক: ','Stock in system: ')+fmtQty(p.stock,p.unit,state.lang)+' · '+LB('ক্রয়মূল্য ','cost ')+money(p.cost)+'/'+unitLabel(p.unit)+
    LB(' · স্টকের মূল্য ',' · stock value ')+money(p.stock*p.cost)+
    (mode==='count'?LB(' · তাকে গুনে আসল সংখ্যাটা বসান',' · count the shelf and enter the actual quantity')
      :LB(' · বাদ দিলে FEFO (আগের মেয়াদের ব্যাচ) থেকে কমবে',' · if removed, it will be deducted from FEFO (earliest-expiry batch)'))):'';
  var month=new Date().toISOString().slice(0,7);
  var sum=summarizeStockAdjustments(state.stockAdjustments,month+'-01',month+'-31');
  $('adj-summary').textContent=LB('এই মাসে: write-off ','This month: write-off ')+sum.writeOffQty+LB('টি · ক্ষতি ',' · loss ')+money(sum.totalLoss)+
    ' (write-off '+money(sum.writeOffLoss)+' + '+LB('গণনায় কম ','count short ')+money(sum.countShortLoss)+')'+
    ' · '+LB('গণনায় বেশি ','count over ')+money(sum.countOverGain)+' · '+LB('মিলেছে ','matched ')+sum.verified+LB('টি গণনা · মোট ',' counts · total ')+sum.count+LB('টি adjustment',' adjustments');
  $('adj-table').innerHTML=(state.stockAdjustments||[]).length?
    state.stockAdjustments.slice(0,20).map(function(a){
      return '<tr><td><strong>'+esc(a.id)+'</strong></td><td>'+esc(a.date)+'</td>'+
      '<td>'+esc(a.nameBn||a.nameEn)+'</td><td>'+esc(ADJ_REASON_LABEL[a.reason]||a.reason)+'</td>'+
      '<td>'+a.systemQty+' → '+a.stockAfter+'</td>'+
      '<td class="'+(a.delta<0?'danger':'')+'">'+(a.delta>0?'+':'')+a.delta+'</td>'+
      '<td>'+(a.loss?'−'+money(a.loss):(a.gain?'+'+money(a.gain):money(0)))+'</td>'+
      '<td>'+esc(a.note||'—')+(a.by?'<br><small>'+esc(a.by)+'</small>':'')+'</td></tr>';}).join('')
    :'<tr><td colspan="8">এখনো কোনো stock count / write-off হয়নি</td></tr>';
}
function applyStockAdjust(){
  var p=productById($('adj-product').value); if(!p){toast('Select a product');return;}
  var mode=$('adj-mode').value;
  var r=makeStockAdjustment({mode:mode,qty:$('adj-qty').value,
    countedQty:$('adj-counted').value,reason:$('adj-reason').value,
    note:$('adj-note').value,expiry:$('adj-expiry').value},
    p,state.settings.branchId,(state.adjSeq||0)+1,new Date().toISOString().slice(0,10));
  if(!r.ok){toast(r.errors.join(' · '));return;}
  var a=r.adjustment;
  if(!requirePin('stock adjustment '+a.id+' '+p.nameEn+' '+(a.delta>0?'+':'')+a.delta+
    ' ('+a.reason+', '+money(Math.abs(a.valueDelta))+')'))return;
  if(!guardClosedDate(new Date().toISOString().slice(0,10),'stock adjustment '+a.id,{pinAlready:true}))return;
  var i=state.products.findIndex(function(x){return x.id===p.id;});
  state.products[i]=r.product;
  state.adjSeq=(state.adjSeq||0)+1;
  a.at=new Date().toISOString(); a.by=currentUser?currentUser.name+' ('+currentUser.role+')':'';
  state.stockAdjustments.unshift(a);
  emitEvent('STOCK_ADJUSTED',a.id,{productId:a.productId,delta:a.delta,reason:a.reason,
    mode:a.mode,adjustmentId:a.id,systemQty:a.systemQty,stockAfter:a.stockAfter,
    unitCost:a.unitCost,valueDelta:a.valueDelta,note:a.note});
  audit('stock_'+a.reason,a.id+' '+p.nameEn+' '+a.systemQty+' -> '+a.stockAfter+
    ' ('+(a.delta>0?'+':'')+a.delta+', '+money(a.valueDelta)+')'+(a.note?' · '+a.note:''));
  $('adj-qty').value='';$('adj-counted').value='';$('adj-note').value='';
  save();renderInventory();renderStatus();
  toast(a.reason==='verified'
    ?'🧮 গণনায় মিলেছে — '+p.nameBn+' স্টক '+a.stockAfter+' ঠিক আছে'
    :'🧮 '+a.id+' সেভ হয়েছে — স্টক '+a.systemQty+' → '+a.stockAfter+
     (a.loss?' · ক্ষতি '+money(a.loss):(a.gain?' · বেশি '+money(a.gain):'')));
}

/* Barcode label print (Inventory): queue products, preview, print roll
   or A4 labels with shop/name/price + Code 128 bars. Generating a code
   for a product without one assigns a unique internal EAN-13 and emits
   PRODUCT_BARCODE_GENERATED; printing itself moves no stock or money. */
function labelHtml(p,opts){
  opts=opts||{};
  var code=String(p.barcode||'');
  return '<div class="lbl">'+
    (opts.shop?'<div class="lbl-shop">'+esc(state.settings.shopNameEn||state.settings.shopName)+'</div>':'')+
    '<div class="lbl-name">'+esc(p.nameBn)+'</div>'+
    '<div class="lbl-name-en">'+esc(p.nameEn)+'</div>'+
    barcodeSvg(code,opts.barHeight||40)+
    '<div class="lbl-code">'+esc(code)+'</div>'+
    (opts.price?'<div class="lbl-price">'+money(p.price)+'</div>':'')+
  '</div>';
}
function renderLabels(){
  var sel=$('lbl-product'); if(!sel)return;
  var cur=sel.value;
  sel.innerHTML=state.products.map(function(p){
    return '<option value="'+p.id+'">'+esc(p.nameBn)+' · '+
      esc(p.barcode||LB('বারকোড নেই','no barcode'))+' · '+
      LB('স্টক ','stock ')+bnDigits(p.stock)+'</option>';}).join('');
  if(cur&&productById(cur))sel.value=cur;
  var p=productById(sel.value);
  /* step 1 tap-list: search results, selected one highlighted */
  var search=$('lbl-search');
  if(search)search.placeholder=LB('পণ্যের নাম বা বারকোড লিখুন…','Type a product name or barcode…');
  var hits=labelSearch(state.products,search?search.value:'',8);
  var res=$('lbl-results');
  if(res)res.innerHTML=hits.length?hits.map(function(x){
      var on=p&&x.id===p.id;
      return '<button type="button" class="lbl-result'+(on?' is-selected':'')+
        '" data-lbl-pick="'+x.id+'" aria-pressed="'+(on?'true':'false')+'">'+
        '<span class="lbl-result-name">'+esc(state.lang==='en'?(x.nameEn||x.nameBn):x.nameBn)+
        (on?' ✓':'')+'</span><small>'+
        (x.barcode?'▦ '+esc(x.barcode):LB('বারকোড নেই','No barcode yet'))+
        ' · '+LB('স্টক ','Stock ')+bnDigits(x.stock)+' · '+money(x.price)+
        '</small></button>';}).join('')
    :'<p class="lbl-no-result">'+LB('কোনো পণ্য পাওয়া যায়নি — নাম বা বারকোড বদলে আবার লিখুন।','No product found — try another name or barcode.')+'</p>';
  if(res)res.querySelectorAll('[data-lbl-pick]').forEach(function(b){
    b.onclick=function(){sel.value=b.dataset.lblPick;renderLabels();};});
  var dups=duplicateBarcodes(state.products);
  var warn=[],needsCode=false;
  if(p&&!String(p.barcode||'').trim()){needsCode=true;
    warn.push(LB('⚠️ এই পণ্যের বারকোড নেই — নিচের বড় বোতামে চাপ দিয়ে তৈরি করুন।','⚠️ This product has no barcode — tap the big button below to create one.'));}
  if(p&&dups.indexOf(String(p.barcode))>=0){needsCode=true;
    warn.push(LB('⚠️ এই বারকোড অন্য পণ্যেও আছে — স্ক্যানে ভুল পণ্য উঠবে। নতুন বারকোড তৈরি করুন।','⚠️ This barcode is also on another product — scanning would raise the wrong product. Create a new barcode.'));}
  if(p&&/^\d{13}$/.test(String(p.barcode))&&!isValidEan13(p.barcode))
    warn.push(LB('⚠️ ১৩ সংখ্যার কোডের চেক ডিজিট মিলছে না (আসল EAN-13 নয়) — লেবেল Code 128 হিসেবে ছাপা হবে, স্ক্যানার পড়বে।','⚠️ The 13-digit code check digit does not match (not a real EAN-13) — the label prints as Code 128 and scanners will read it.'));
  $('lbl-status').textContent=warn.join(' ')||(p?(LB('✓ বারকোড: ','✓ Barcode: ')+p.barcode+
    ' · '+LB('দাম ','Price ')+money(p.price)+' · '+LB('স্টক ','Stock ')+bnDigits(p.stock)):'');
  $('lbl-status').classList.toggle('is-warn',warn.length>0);
  var gen=$('lbl-generate'); if(gen)gen.hidden=!needsCode;
  /* step 3 size cards mirror the hidden select the print code reads */
  document.querySelectorAll('[data-lbl-size]').forEach(function(b){
    var on=b.dataset.lblSize===$('lbl-size').value;
    b.classList.toggle('is-selected',on);b.setAttribute('aria-pressed',on?'true':'false');});
  document.querySelectorAll('[data-lbl-qty]').forEach(function(b){
    b.classList.toggle('is-selected',Number(b.dataset.lblQty)===clampLabelQty($('lbl-qty').value));});
  /* step 4 preview + plain summary of exactly what will print */
  $('lbl-preview').innerHTML=p?labelHtml(p,{shop:$('lbl-shop').checked,price:$('lbl-price').checked}):'';
  var qty=clampLabelQty($('lbl-qty').value);
  var size=LABEL_SIZES[$('lbl-size').value]||LABEL_SIZES.roll50;
  var sum=$('lbl-summary');
  if(sum)sum.textContent=p?(LB('ছাপা হবে: ','Will print: ')+
    (state.lang==='en'?(p.nameEn||p.nameBn):p.nameBn)+' × '+bnDigits(qty)+
    LB('টা লেবেল',' labels')+' · '+size.label+
    (labelQueue.length?LB(' (+ সারির ',' (+ queue ')+
      bnDigits(labelQueue.reduce(function(a,it){return a+it.qty;},0))+LB('টা)',' labels)'):'')):'';
  var plan=labelPlan(labelQueue,$('lbl-size').value);
  $('lbl-queue').innerHTML=labelQueue.length?labelQueue.map(function(it,idx){
    var q=productById(it.productId);
    return '<tr><td>'+esc(q?q.nameBn:it.productId)+'</td><td>'+esc(q?q.barcode:'')+'</td><td>'+bnDigits(it.qty)+'</td>'+
      '<td><button class="mini-btn" data-lbl-remove="'+idx+'">'+LB('সরান','Remove')+'</button></td></tr>';}).join('')
    :'<tr><td colspan="4">'+LB('সারি খালি — সরাসরি “এখনই লেবেল ছাপান” চাপলেই বেছে নেওয়া পণ্যের লেবেল ছাপা হবে।','Queue is empty — pressing “Print labels now” prints the selected product straight away.')+'</td></tr>';
  $('lbl-total').textContent=labelQueue.length?(LB('সারিতে মোট ','Queue total ')+
    bnDigits(plan.total)+LB('টা লেবেল',' labels')+' · '+plan.size.label+' · '+
    bnDigits(plan.pages)+LB(' পৃষ্ঠা/রোল',' pages/rolls')):'';
  document.querySelectorAll('[data-lbl-remove]').forEach(function(b){b.onclick=function(){
    labelQueue.splice(Number(b.dataset.lblRemove),1);renderLabels();};});
}
function addLabelToQueue(){
  var p=productById($('lbl-product').value); if(!p){toast('Select a product');return;}
  if(!String(p.barcode||'').trim()){toast(LB('আগে এই পণ্যের বারকোড তৈরি করুন','Create a barcode for this product first'));return;}
  var qty=Math.floor(Number($('lbl-qty').value)||0);
  var existing=labelQueue.find(function(it){return it.productId===p.id;});
  var next=labelQueue.map(function(it){return {productId:it.productId,qty:it.qty};});
  if(existing)next.find(function(it){return it.productId===p.id;}).qty+=qty;
  else next.push({productId:p.id,qty:qty});
  var plan=labelPlan(next,$('lbl-size').value);
  if(!plan.ok){toast(plan.errors.join(' · '));return;}
  labelQueue=next;renderLabels();toast(LB('সারিতে যোগ হয়েছে: ','Added to queue: ')+p.nameBn+' × '+bnDigits(qty));
}
function generateBarcodeForSelected(){
  var p=productById($('lbl-product').value); if(!p){toast('Select a product');return;}
  if(String(p.barcode||'').trim()&&duplicateBarcodes(state.products).indexOf(String(p.barcode))<0){
    toast(LB('বারকোড আগেই আছে: ','Barcode already exists: ')+p.barcode);return;}
  var codes=state.products.filter(function(x){return x.id!==p.id;}).map(function(x){return x.barcode;});
  var code=makeInternalBarcode(codes,state.products.length+1);
  if(!code){toast(LB('বারকোড তৈরি করা গেল না','Could not create a barcode'));return;}
  var old=p.barcode||''; p.barcode=code;
  emitEvent('PRODUCT_BARCODE_GENERATED',p.id,{productId:p.id,barcode:code,previousBarcode:old});
  audit('barcode_generated',p.nameEn+' -> '+code+(old?' (was '+old+')':''));
  save();renderInventory();toast(LB('নতুন বারকোড: ','New barcode: ')+code+LB(' — লেবেল ছাপিয়ে পণ্যে লাগান',' — print the label and stick it on the product'));
}
function printLabels(){
  var items=labelQueue.length?labelQueue.slice()
    :[{productId:$('lbl-product').value,qty:Math.floor(Number($('lbl-qty').value)||0)}];
  var plan=labelPlan(items,$('lbl-size').value);
  if(!plan.ok){toast(plan.errors.join(' · '));return;}
  var missing=plan.items.filter(function(it){var p=productById(it.productId);
    return !p||!String(p.barcode||'').trim()||!encodeCode128(p.barcode).ok;});
  if(missing.length){toast(LB('বারকোড ছাড়া পণ্য আছে — আগে বারকোড তৈরি করুন','A product has no barcode — create one first'));return;}
  var opts={shop:$('lbl-shop').checked,price:$('lbl-price').checked,
    barHeight:plan.size.h<=25?34:52};
  var labels='';
  plan.items.forEach(function(it){var p=productById(it.productId);
    for(var i=0;i<it.qty;i++)labels+=labelHtml(p,opts);});
  var s=plan.size;
  var html='<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><title>Barcode labels</title><style>'+
    '@page{size:'+s.page+';margin:'+s.margin+'}'+
    '*{box-sizing:border-box}body{margin:0;font-family:"Hind Siliguri",Inter,sans-serif;color:#111}'+
    '.sheet{display:grid;grid-template-columns:repeat('+s.cols+','+s.w+'mm);gap:0}'+
    '.lbl{width:'+s.w+'mm;height:'+s.h+'mm;padding:1.2mm 2mm;overflow:hidden;text-align:center;'+
    'page-break-inside:avoid;display:flex;flex-direction:column;justify-content:center}'+
    '.lbl-shop{font-size:8px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}'+
    '.lbl-name{font-size:10px;font-weight:700;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'+
    '.lbl-name-en{font-size:8px;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'+
    '.lbl svg{display:block;width:100%}'+
    '.lbl-code{font-size:9px;letter-spacing:.18em;line-height:1.2}'+
    '.lbl-price{font-size:12px;font-weight:800;line-height:1.15}'+
    '</style></head><body><div class="sheet">'+labels+'</div>'+
    '<script>window.onload=function(){window.print();}<\/script></body></html>';
  var w=window.open('','_blank');if(!w){toast(LB('পপআপ বন্ধ আছে — লেবেল ছাপাতে পপআপ অনুমতি দিন','Popup blocked — allow popups to print labels'));return;}
  w.document.write(html);w.document.close();
  emitEvent('LABELS_PRINTED',s.key,{size:s.key,total:plan.total,
    items:plan.items.map(function(it){var p=productById(it.productId);
      return {productId:it.productId,barcode:p?p.barcode:'',qty:it.qty};})});
  audit('labels_printed',plan.total+' labels · '+s.label);
  save();toast(bnDigits(plan.total)+LB('টা লেবেল ছাপাতে পাঠানো হয়েছে',' labels sent to print'));
}

/* Run74 product photo: upload (downscaled to max 512px, validated raster
   data URL), preview, change, remove — for a new product (pending) and for
   an existing product (saved at once). Shows on POS tile, stock list, memo. */
var pendingProductPhoto='';
function readProductPhotoFile(file,done){
  if(!file)return;
  if(['image/png','image/jpeg','image/webp','image/gif'].indexOf(file.type)<0){
    toast(LB('ছবি PNG, JPG, WebP বা GIF হতে হবে','Photo must be a PNG, JPG, WebP or GIF image'));return;}
  if(file.size>8*1024*1024){toast(LB('ছবি ৮MB-এর বেশি — ছোট ছবি দিন','Photo is over 8MB — use a smaller image'));return;}
  var reader=new FileReader();
  reader.onload=function(){
    var img=new Image();
    img.onload=function(){
      var scale=Math.min(1,512/Math.max(img.width,img.height));
      var canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(img.width*scale));
      canvas.height=Math.max(1,Math.round(img.height*scale));
      var ctx=canvas.getContext('2d');ctx.fillStyle='#fff';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(img,0,0,canvas.width,canvas.height);
      var dataUrl=canvas.toDataURL('image/jpeg',0.82);
      var v=validateProductImageDataUrl(dataUrl);
      if(!v.ok){toast(v.errors.join('; '));return;}
      done(dataUrl);
    };
    img.onerror=function(){toast(LB('ছবিটা পড়া গেল না','Could not read that image file'));};
    img.src=reader.result;
  };
  reader.onerror=function(){toast(LB('ছবিটা পড়া গেল না','Could not read that image file'));};
  reader.readAsDataURL(file);
}
function updateNewProductPhotoPreview(){
  var img=$('np-photo-preview'),empty=$('np-photo-empty'); if(!img)return;
  img.hidden=!pendingProductPhoto; if(pendingProductPhoto)img.src=pendingProductPhoto;
  if(empty)empty.hidden=!!pendingProductPhoto;
}
function renderProductPhoto(){
  var sel=$('ph-product'); if(!sel)return;
  var keep=sel.value,list=filteredProductsFor('ph-product');
  sel.innerHTML=list.length?list.map(function(p){
    return '<option value="'+esc(p.id)+'">'+esc(p.nameBn)+' · '+esc(p.barcode||'')+'</option>';}).join(''):noProductOption();
  if(keep&&list.some(function(p){return p.id===keep;}))sel.value=keep;
  var p=productById(sel.value);
  var img=$('ph-preview'),empty=$('ph-empty'),status=$('ph-status');
  var has=!!(p&&p.image&&validateProductImageDataUrl(p.image).ok);
  if(img){img.hidden=!has; if(has)img.src=p.image;}
  if(empty)empty.hidden=has;
  if(status)status.textContent=p?(has?LB('✓ ছবি আছে — POS, স্টক ও মেমোতে দেখাচ্ছে। বদলাতে নতুন ছবি দিন।','✓ Photo set — showing in POS, stock and memo. Add a new photo to change it.')
    :LB('এই পণ্যের ছবি নেই — “ছবি দিন / বদলান” চাপুন।','This product has no photo — tap “Add / change photo”.')):'';
  var sb=$('ph-search'); if(sb)sb.placeholder=LB('পণ্যের নাম বা বারকোড লিখুন…','Type a product name or barcode…');
}
function saveProductPhoto(p,dataUrl){
  var old=p.image||''; p.image=dataUrl;
  if(!save()){p.image=old;toast(LB('সেভ করা গেল না — ব্রাউজারের জায়গা ভরা। ছোট ছবি দিন বা ব্যাকআপ/সিঙ্ক করুন।','Could not save — browser storage is full. Use a smaller photo or sync/export first.'));return false;}
  emitEvent(dataUrl?'PRODUCT_PHOTO_SET':'PRODUCT_PHOTO_REMOVED',p.id,{productId:p.id,hasPhoto:!!dataUrl});
  audit(dataUrl?'product_photo_set':'product_photo_removed',p.nameEn);
  save();renderInventory();renderPOS();
  toast(dataUrl?LB('📷 ছবি সেভ হয়েছে: ','📷 Photo saved: ')+p.nameBn
               :LB('ছবি সরানো হয়েছে: ','Photo removed: ')+p.nameBn);
  return true;
}

/* branch transfer (Inventory screen): send deducts FEFO stock here and
   emits TRANSFER_OUT; receive adds stock here and emits TRANSFER_IN with
   the sender's transfer ID, so HQ replay pairs the two legs. */
function renderTransfers(){
  var sel=$('trf-product'); if(!sel)return;
  var trfKeep=sel.value,trfList=filteredProductsFor('trf-product');
  sel.innerHTML=trfList.length?trfList.map(function(p){return '<option value="'+p.id+'">'+esc(p.nameBn)+' · stock '+p.stock+'</option>';}).join(''):noProductOption();
  if(trfKeep&&productById(trfKeep))sel.value=trfKeep;
  var rows=state.transfers.slice(0,30).map(function(t){
    var it=(t.items||[])[0]||{};
    return '<tr><td><strong>'+esc(t.transferId)+'</strong><br><small>'+esc(String(t.at||'').slice(0,10))+'</small></td>'+
    '<td>'+(t.direction==='out'?'পাঠানো → '+esc(t.toBranch):'গ্রহণ ← '+esc(t.fromBranch))+'</td>'+
    '<td>'+esc(it.nameBn||it.productId||'')+'</td><td>'+(it.qty||0)+'</td><td>'+money(transferValue(t))+'</td>'+
    '<td>'+esc(t.status)+'</td></tr>';}).join('');
  $('trf-table').innerHTML=rows||'<tr><td colspan="6">এখনো কোনো branch transfer হয়নি</td></tr>';
  var pending=state.transfers.filter(function(t){return t.direction==='out'&&t.status==='in_transit';}).length;
  $('trf-status').textContent=LB('আপনার শাখা: ','Your branch: ')+state.settings.branchId+LB(' · পথে আছে: ',' · in transit: ')+pending+LB('টি স্থানান্তর',' transfers');
}
function sendTransfer(){
  var input={direction:'out',productId:$('trf-product').value,qty:Number($('trf-qty').value)||0,
    toBranch:$('trf-to').value,note:$('trf-note').value};
  var r=makeTransfer(input,state.products,state.settings.branchId,state.transfers,state.transferSeq+1);
  if(!r.ok){toast(r.errors.join(' · '));return;}
  var p=productById(input.productId);
  var res=applyFefoToBatches(p.batches,input.qty); p.batches=res.batches;
  p.stock=Math.max(0,(Number(p.stock)||0)-input.qty);
  state.transferSeq++; r.transfer.by=currentUser?currentUser.name:'';
  state.transfers.unshift(r.transfer);
  emitEvent('TRANSFER_OUT',r.transfer.transferId,{transferId:r.transfer.transferId,
    fromBranch:r.transfer.fromBranch,toBranch:r.transfer.toBranch,items:r.transfer.items,note:r.transfer.note});
  audit('transfer_out',r.transfer.transferId+' → '+r.transfer.toBranch+' · '+p.nameEn+' ×'+input.qty);
  save();renderInventory();renderStatus();
  toast('Transfer পাঠানো হয়েছে: '+r.transfer.transferId+' — এই ID গ্রহণকারী branch-কে দিন');
}
function receiveTransfer(){
  var input={direction:'in',productId:$('trf-product').value,qty:Number($('trf-qty').value)||0,
    transferId:$('trf-in-id').value,fromBranch:$('trf-to').value,note:$('trf-note').value};
  var r=makeTransfer(input,state.products,state.settings.branchId,state.transfers,0);
  if(!r.ok){toast(r.errors.join(' · '));return;}
  var p=productById(input.productId);
  p.stock=(Number(p.stock)||0)+input.qty;
  var expiry=new Date(Date.now()+180*86400000).toISOString().slice(0,10);
  p.batches.push({id:'TRF-'+Date.now().toString(36).toUpperCase(),qty:input.qty,expiry:expiry,cost:Number(p.cost)||0});
  r.transfer.by=currentUser?currentUser.name:'';
  state.transfers.unshift(r.transfer);
  emitEvent('TRANSFER_IN',r.transfer.transferId,{transferId:r.transfer.transferId,
    fromBranch:r.transfer.fromBranch,toBranch:r.transfer.toBranch,items:r.transfer.items,note:r.transfer.note});
  audit('transfer_in',r.transfer.transferId+' ← '+r.transfer.fromBranch+' · '+p.nameEn+' ×'+input.qty);
  save();renderInventory();renderStatus();
  toast('Transfer গ্রহণ হয়েছে: '+r.transfer.transferId+' · stock +'+input.qty);
}

/* purchase */
function updatePurVatHint(){
  var hint=$('pur-vat-hint'); if(!hint)return;
  var p=productById(($('pur-product')||{}).value);
  var vatEl=$('pur-vat-rate');
  if(vatEl&&p&&vatEl.dataset.touched!=='1')vatEl.value=p.vatRate||0;
  var qty=Number(($('pur-qty')||{}).value)||0,cost=Number(($('pur-cost')||{}).value)||0;
  var c=inputVatCalc(qty*cost,vatEl?vatEl.value:0);
  hint.innerHTML=LB('🧾 <b>ইনপুট ভ্যাট:</b> একক ক্রয়মূল্য <b>ভ্যাটসহ</b> ধরুন (সরবরাহকারীকে যা দেবেন)। ',
      '🧾 <b>Input VAT:</b> enter the unit cost <b>including VAT</b> (what you will pay the supplier). ')+
    (qty>0&&cost>0?(LB('মোট ','Total ')+money(c.totalInclVat)+LB(' = ভ্যাট ছাড়া ',' = excluding VAT ')+money(c.baseExVat)+
      LB(' + ইনপুট ভ্যাট <b>',' + input VAT <b>')+money(c.vatAmount)+'</b> ('+c.rate+'%)'+
      LB(' — এই ভ্যাট বিক্রির ভ্যাট থেকে বাদ যাবে।',' — this VAT will be deducted from sales VAT.'))
      :LB('পরিমাণ ও দাম বসালে ইনপুট ভ্যাট এখানে দেখাবে।','Enter quantity and price and the input VAT will show here.'))+
    LB(' সরবরাহকারীর চালান/ইনভয়েস নম্বর দিলে প্রমাণ হিসেবে থাকবে।',' Adding the supplier invoice/challan number keeps it as proof.');}
function renderPurchase(){
  $('pur-supplier').innerHTML=state.suppliers.map(function(s){return '<option value="'+s.id+'">'+esc(s.name)+' (due '+money(s.due)+')</option>';}).join('');
  $('pur-product').innerHTML=state.products.map(function(p){return '<option value="'+p.id+'">'+esc(p.nameBn)+' · stock '+fmtQty(p.stock,p.unit)+'</option>';}).join('');
  $('pur-table').innerHTML=state.purchases.slice(0,30).map(function(x){
    var iv=purchaseInputVat(x);
    return '<tr><td>'+esc(x.date)+(x.supplierInvoice?'<br><small>🧾 '+esc(x.supplierInvoice)+'</small>':'')+'</td><td>'+esc(x.supplierName)+'</td><td>'+esc(x.productName)+'</td><td class="num">'+x.qty+'</td><td class="num">'+money(x.cost)+'</td><td class="num">'+money(x.qty*x.cost)+'</td><td class="num">'+(iv.tracked?(money(iv.vatAmount)+'<br><small>'+iv.rate+'%</small>'):'<span class="muted">—</span>')+'</td><td>'+esc(x.batchId)+' · '+esc(x.expiry)+'</td></tr>';
  }).join('')||'<tr><td colspan="8">'+LB('এখনো কেনাকাটা নেই — উপরে সরবরাহকারী ও পণ্য বেছে প্রথম কেনাকাটা সেভ করুন।','No purchases yet — choose a supplier and products above and save the first purchase.')+'</td></tr>';
  updatePurVatHint();
  $('supplier-table').innerHTML=state.suppliers.map(function(s){
    return '<tr><td>'+esc(s.name)+'</td><td>'+esc(s.phone)+'</td><td>'+money(s.due)+
    ((Number(s.creditBalance)||0)>0?'<br><small>🎟 credit '+money(s.creditBalance)+'</small>':'')+'</td>'+
    '<td><button class="mini-btn" type="button" data-supstmt="'+s.id+'">🧾 Statement</button> '+
    '<button class="mini-btn" type="button" data-supstmtcsv="'+s.id+'">CSV</button></td></tr>';}).join('');
  document.querySelectorAll('[data-supstmt]').forEach(function(b){b.onclick=function(){
    printStatement(supplierStatementFromUi(b.dataset.supstmt));};});
  document.querySelectorAll('[data-supstmtcsv]').forEach(function(b){b.onclick=function(){
    var st=supplierStatementFromUi(b.dataset.supstmtcsv);
    downloadTextFile('supplier-statement-'+st.partyId+'.csv',statementCsv(st));
    audit('statement_csv','supplier '+st.partyName);save();toast('CSV download হয়েছে: '+st.partyName);};});
  renderPurchaseOrders(); renderSupplierPayments(); renderReorder(); renderPurchaseReturns(); renderSupplierPriceList();
}
var poLines=[];
function renderPoLines(){
  var box=$('po-lines'); if(!box)return;
  box.innerHTML=poLines.length?poLines.map(function(l,i){
    return '<div>'+esc(l.nameBn)+' ×'+l.qty+' @ '+money(l.cost)+' = <b>'+money(l.qty*l.cost)+'</b> '+
      '<button type="button" class="btn btn-ghost" data-po-remove="'+i+'">সরান</button></div>';}).join('')+
    '<div><b>PO total: '+money(poLines.reduce(function(a,l){return a+l.qty*l.cost;},0))+'</b></div>'
    :'No lines yet — product বেছে + লাইন যোগ করুন চাপুন।';
  box.querySelectorAll('[data-po-remove]').forEach(function(b){b.onclick=function(){
    poLines.splice(+b.dataset.poRemove,1);renderPoLines();};});
}
function renderPurchaseOrders(){
  if(!$('po-supplier'))return;
  var keepS=$('po-supplier').value,keepP=$('po-product').value;
  $('po-supplier').innerHTML=state.suppliers.map(function(x){return '<option value="'+x.id+'">'+esc(x.name)+' (due '+money(x.due)+')</option>';}).join('');
  if(keepS)$('po-supplier').value=keepS;
  $('po-product').innerHTML=state.products.map(function(x){return '<option value="'+x.id+'">'+esc(x.nameBn)+' · stock '+x.stock+'</option>';}).join('');
  if(keepP)$('po-product').value=keepP;
  renderPoLines();
  var today=new Date().toISOString().slice(0,10);
  $('po-list').innerHTML=(state.purchaseOrders||[]).length?state.purchaseOrders.slice(0,20).map(function(po){
    var st=poStatus(po),overdue=(st==='open'||st==='partial')&&po.expectedDate&&po.expectedDate<today;
    var lines=po.items.map(function(l){
      var rem=l.qty-(l.receivedQty||0);
      return '<div>'+esc(l.nameBn)+' — ordered '+l.qty+', received '+(l.receivedQty||0)+', remaining '+rem+' @ '+money(l.cost)+
        ((st==='open'||st==='partial')&&rem>0?' <input type="number" min="0" max="'+rem+'" value="'+rem+'" class="po-recv-qty" data-po="'+esc(po.id)+'" data-product="'+esc(l.productId)+'" aria-label="Receive qty">':'')+'</div>';}).join('');
    return '<div class="panel"><b>'+esc(po.id)+'</b> · '+esc(po.supplierName)+' · '+esc(po.date)+
      (po.expectedDate?' · expected '+esc(po.expectedDate):'')+(overdue?' <span class="chip chip-off">overdue</span>':'')+
      ' · <b>'+st+'</b> · total '+money(po.total)+' · received value '+money(po.receivedValue||0)+
      (po.note?' · '+esc(po.note):'')+lines+
      ((st==='open'||st==='partial')?'<label>Batch expiry <input type="date" class="po-recv-expiry" data-po="'+esc(po.id)+'"></label> '+
        '<button type="button" class="btn btn-primary" data-po-receive="'+esc(po.id)+'">গ্রহণ করুন (Receive)</button> ':'')+
      (st==='open'?'<button type="button" class="btn btn-ghost" data-po-cancel="'+esc(po.id)+'">PO বাতিল</button>':'')+'</div>';
  }).join(''):'<p class="muted">No purchase orders yet.</p>';
  $('po-list').querySelectorAll('[data-po-receive]').forEach(function(b){b.onclick=function(){receivePO(b.dataset.poReceive);};});
  $('po-list').querySelectorAll('[data-po-cancel]').forEach(function(b){b.onclick=function(){
    var i=state.purchaseOrders.findIndex(function(x){return x.id===b.dataset.poCancel;});
    var r=cancelPurchaseOrder(state.purchaseOrders[i]);
    if(!r.ok){toast(r.errors.join('; '));return;}
    state.purchaseOrders[i]=r.po;emitEvent('PO_CANCELLED',r.po.id,{supplierId:r.po.supplierId});
    audit('po_cancelled',r.po.id);save();renderPurchase();toast(r.po.id+' বাতিল হয়েছে');};});
}
function receivePO(poId){
  var i=state.purchaseOrders.findIndex(function(x){return x.id===poId;}); if(i<0)return;
  var expiryEl=document.querySelector('.po-recv-expiry[data-po="'+poId+'"]');
  var expiry=(expiryEl&&expiryEl.value)||new Date(Date.now()+90*864e5).toISOString().slice(0,10);
  var receipts=[];
  document.querySelectorAll('.po-recv-qty[data-po="'+poId+'"]').forEach(function(el){
    receipts.push({productId:el.dataset.product,qty:Number(el.value)||0,expiry:expiry});});
  var r=receivePurchaseOrder(state.purchaseOrders[i],receipts,new Date().toISOString().slice(0,10));
  if(!r.ok){toast(r.errors.join('; '));return;}
  var supIdx=state.suppliers.findIndex(function(x){return x.id===r.po.supplierId;});
  var creditLeft=supIdx>=0?Math.max(0,Number(state.suppliers[supIdx].creditBalance)||0):0;
  r.stockAdds.forEach(function(a){
    var p=productById(a.productId); if(!p)return;
    var batchId=p.id+'-B'+Date.now().toString().slice(-5)+Math.floor(Math.random()*90+10);
    p.batches.push({id:batchId,qty:a.qty,expiry:a.expiry,cost:a.cost});p.stock+=a.qty;p.cost=a.cost;
    var lineCredit=round2(Math.min(creditLeft,round2(a.qty*a.cost)));
    creditLeft=round2(creditLeft-lineCredit);
    var ivPo=inputVatCalc(a.qty*a.cost,p.vatRate);
    state.purchases.unshift({date:new Date().toISOString().slice(0,10),branchId:sanitizeBranchId(state.settings.branchId),supplierId:r.po.supplierId,supplierName:r.po.supplierName,
      productId:p.id,productName:p.nameBn,qty:a.qty,cost:a.cost,paid:0,creditUsed:lineCredit,batchId:batchId,expiry:a.expiry,poId:r.po.id,
      vatRate:ivPo.rate,vatAmount:ivPo.vatAmount,vatBase:ivPo.baseExVat,supplierInvoice:''});
    emitEvent('PURCHASE_RECEIVED',batchId,{productId:p.id,qty:a.qty,cost:a.cost,supplierName:r.po.supplierName,batchId:batchId,expiry:a.expiry,paid:0,creditUsed:lineCredit,poId:r.po.id,vatRate:ivPo.rate,vatAmount:ivPo.vatAmount});
  });
  var creditRes=supIdx>=0?applySupplierCredit(state.suppliers[supIdx],r.receivedValue,
    new Date().toISOString().slice(0,10)):null;
  if(creditRes)state.suppliers[supIdx]=creditRes.supplier;
  var dueAdded=creditRes?creditRes.dueAdded:r.receivedValue;
  var creditUsed=creditRes?creditRes.creditUsed:0;
  state.purchaseOrders[i]=r.po;
  emitEvent('PO_RECEIVED',r.po.id,{supplierId:r.po.supplierId,receivedValue:r.receivedValue,
    creditUsed:creditUsed,dueAdded:dueAdded,status:r.po.status,receipts:r.po.receipts});
  audit('po_received',r.po.id+' '+money(r.receivedValue)+' ('+r.po.status+')'+
    (creditUsed>0?' · supplier credit used '+money(creditUsed):''));
  save();renderPurchase();toast(r.po.id+' গ্রহণ হয়েছে — stock +, supplier due +'+money(dueAdded)+
    (creditUsed>0?' (credit থেকে কেটেছে '+money(creditUsed)+')':''));
}
function renderSupplierPayments(){
  if(!$('sp-supplier'))return;
  var keep=$('sp-supplier').value;
  $('sp-supplier').innerHTML=state.suppliers.map(function(x){return '<option value="'+x.id+'">'+esc(x.name)+' (due '+money(x.due)+')</option>';}).join('');
  if(keep)$('sp-supplier').value=keep;
  $('sp-list').innerHTML=(state.supplierPayments||[]).length?
    '<table class="table dense"><tr><th>Date</th><th>Supplier</th><th>Amount</th><th>Method</th><th>Txn</th><th>Due after</th></tr>'+
    state.supplierPayments.slice(0,20).map(function(x){return '<tr><td>'+esc(x.date)+'</td><td>'+esc(x.supplierName)+'</td><td>'+money(x.amount)+'</td><td>'+esc(x.method)+'</td><td>'+esc(x.txnId||'—')+'</td><td>'+money(x.dueAfter)+'</td></tr>';}).join('')+'</table>'
    :'<p class="muted">No supplier payments yet.</p>';
}



function renderPurchaseReturns(){
  if(!$('prt-supplier'))return;
  var keepS=$('prt-supplier').value,keepP=$('prt-product').value,keepR=$('prt-reason').value;
  $('prt-supplier').innerHTML=state.suppliers.map(function(x){
    return '<option value="'+x.id+'">'+esc(x.name)+' (due '+money(x.due)+
      ((Number(x.creditBalance)||0)>0?' · credit '+money(x.creditBalance):'')+')</option>';}).join('');
  if(keepS)$('prt-supplier').value=keepS;
  $('prt-product').innerHTML=state.products.map(function(x){
    return '<option value="'+x.id+'">'+esc(x.nameBn)+' · stock '+fmtQty(x.stock,x.unit)+
      ' · cost '+money(x.cost)+'</option>';}).join('');
  if(keepP)$('prt-product').value=keepP;
  $('prt-reason').innerHTML='<option value="">'+LB('কারণ বেছে দিন','Choose a reason')+' *</option>'+
    PURCHASE_RETURN_REASONS.map(function(r){
      return '<option value="'+r.id+'">'+esc(LB(r.bn,r.en))+'</option>';}).join('');
  if(keepR)$('prt-reason').value=keepR;
  var sum=summarizePurchaseReturns(state.purchaseReturns);
  var creditTotal=state.suppliers.reduce(function(a,x){return a+(Number(x.creditBalance)||0);},0);
  $('prt-summary').innerHTML=sum.count?
    (LB('মোট <b>','Total <b>')+sum.count+LB('</b>টি ডেবিট নোট · মূল্য <b>','</b> debit notes · value <b>')+money(sum.totalValue)+'</b>'+
     LB(' · বাকি কমেছে ',' · due reduced ')+money(sum.dueReduced)+LB(' · জমা হয়েছে ',' · credit added ')+money(sum.creditAdded)+
     LB(' · ফেরত টাকা এসেছে ',' · refund received ')+money(sum.refundAmount)+
     (creditTotal>0?LB(' · এখন সরবরাহকারীর জমা আছে <b>',' · supplier credit now <b>')+money(creditTotal)+LB('</b> (পরের কেনাকাটায় বাকি থেকে আগে কাটবে)','</b> (deducted from due first on the next purchase)'):''))
    :LB('এখনো কোনো সরবরাহকারী ফেরত নেই — নষ্ট/মেয়াদ শেষ/ভুল মাল ফেরত দিলে এখানে ডেবিট নোট হবে।','No supplier returns yet — returning damaged, expired or wrong goods will create a debit note here.');
  $('prt-list').innerHTML=(state.purchaseReturns||[]).length?
    '<table class="table dense"><tr><th>Debit note</th><th>তারিখ</th><th>Supplier</th><th>পণ্য</th><th>Qty</th><th>মূল্য</th><th>কারণ</th><th>Settlement</th><th>Due − / Credit + / Refund</th></tr>'+
    state.purchaseReturns.slice(0,20).map(function(r){
      return '<tr><td>'+esc(r.id)+'</td><td>'+esc(r.date)+'</td><td>'+esc(r.supplierName)+'</td><td>'+
        esc(r.productName)+'</td><td>'+fmtQty(r.qty,r.unit)+'</td><td>'+money(r.value)+'</td><td>'+
        esc(purchaseReturnReasonLabel(r.reason))+'</td><td>'+esc(r.settlement)+
        (r.txnId?' · '+esc(r.txnId):'')+'</td><td>'+
        (r.settlement==='due_adjust'?(money(r.dueReduced)+' / '+money(r.creditAdded)+' / —')
          :('— / — / '+money(r.refundAmount)))+'</td></tr>';}).join('')+'</table>'
    :'<p class="muted">No purchase returns yet.</p>';
}

/* Supplier price-list import UI (Purchase): preview is mandatory and
   bound to the exact supplier + CSV text previewed — editing either
   invalidates it, so a stale preview can never apply. All CSV text
   is escaped in the preview table. */
var splPlan=null,splPlanKey='';
function splCurrentKey(){
  return (($('spl-supplier')||{}).value||'')+'\n'+(($('spl-text')||{}).value||'');}
function invalidateSplPreview(msg){
  splPlan=null;splPlanKey='';
  var b=$('spl-apply'); if(b)b.disabled=true;
  if(msg&&$('spl-summary'))$('spl-summary').textContent=msg;}
function renderSupplierPriceList(){
  var sel=$('spl-supplier'); if(!sel)return;
  var keep=sel.value;
  sel.innerHTML='<option value="">Supplier বাছুন / Select supplier</option>'+
    state.suppliers.map(function(x){
      return '<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>';}).join('');
  if(keep)sel.value=keep;}
var SPL_STATUS={ready:'✅ মিলেছে / Ready',unmatched:'❌ পণ্য নেই / Unmatched',
  duplicate:'♻️ Duplicate — বাদ',invalid:'⚠️ ভুল / Invalid',
  ambiguous:'⚠️ একই নামে একাধিক / Ambiguous'};
function previewSupplierPriceList(){
  var supId=($('spl-supplier')||{}).value||'';
  if(!supId){toast('আগে supplier বেছে দিন / Select a supplier first');return;}
  var parsed=parseSupplierPriceList($('spl-text').value);
  if(!parsed.ok){invalidateSplPreview();
    $('spl-summary').textContent='⚠️ '+parsed.errors.join('; ');
    $('spl-preview').innerHTML='';return;}
  splPlan=planSupplierPriceImport(parsed.rows,state.products);
  splPlanKey=splCurrentKey();
  var s=splPlan.summary;
  $('spl-apply').disabled=!(s.ready>0);
  $('spl-summary').innerHTML='Preview: মোট <b>'+s.total+'</b> লাইন · ✅ apply হবে <b>'+s.ready+
    '</b> · ❌ মেলেনি '+s.unmatched+' · ♻️ duplicate '+s.duplicate+' · ⚠️ ভুল '+(s.invalid+s.ambiguous)+
    (s.marginWarnings?' · 🔴 margin সতর্কতা '+s.marginWarnings+'টি (নতুন cost ≥ বিক্রির দাম)':'')+
    (s.unchanged?' · অপরিবর্তিত '+s.unchanged+'টি':'')+
    (s.requiresPin?' · বড় বদল আছে — Apply-তে manager PIN লাগবে':'')+
    '। Apply না করা পর্যন্ত কিছু বদলাবে না।';
  $('spl-preview').innerHTML=splPlan.rows.length?
    '<table class="table dense"><tr><th>লাইন</th><th>CSV-তে</th><th>অবস্থা</th><th>পণ্য</th><th>Cost পুরনো → নতুন</th><th>নতুন price/WS/pack</th></tr>'+
    splPlan.rows.map(function(r){
      return '<tr><td>'+r.line+'</td><td>'+esc(r.barcode||'—')+'<br><small>'+esc(r.name||'')+
        '</small></td><td>'+esc(SPL_STATUS[r.status]||r.status)+
        (r.errors.length?'<br><small>'+esc(r.errors.join('; '))+'</small>':'')+
        (r.warnings.length?'<br><small>'+esc(r.warnings.join('; '))+'</small>':'')+
        '</td><td>'+esc(r.productName||'—')+
        (r.matchedBy?'<br><small>'+esc(r.matchedBy)+' দিয়ে মিলেছে</small>':'')+
        '</td><td>'+(r.oldCost===null?'—':money(r.oldCost))+' → <b>'+money(r.newCost)+'</b>'+
        (r.costChangePct===null?'':'<br><small>'+(r.costChangePct>0?'+':'')+r.costChangePct+'%</small>')+
        '</td><td>'+(r.price===null?'—':money(r.price))+' / '+
        (r.wholesale===null?'—':money(r.wholesale))+' / '+
        (r.packSize===null?'—':esc(r.packSize))+'</td></tr>';}).join('')+'</table>'
    :'<p class="muted">কোনো data লাইন নেই — header-এর নিচে পণ্যের লাইন দিন।</p>';}
function applySupplierPriceListFromUi(){
  if(!splPlan||splPlanKey!==splCurrentKey()){
    invalidateSplPreview('লেখা/supplier বদলেছে — আবার Preview চাপুন / Changed since preview, preview again');
    toast('আগে আবার Preview দেখুন / Preview again before applying');return;}
  var sup=state.suppliers.find(function(x){return x.id===$('spl-supplier').value;});
  if(!sup){toast('আগে supplier বেছে দিন / Select a supplier first');return;}
  if(!splPlan.summary.ready){toast('Apply করার মতো লাইন নেই');return;}
  if(splPlan.summary.requiresPin&&
     !requirePin('supplier price list import with large/margin-risk changes'))return;
  var today=new Date().toISOString().slice(0,10);
  var importId='SPL-'+today.replace(/-/g,'')+'-'+((state.priceSeq||0)+1);
  var r=applySupplierPriceImport(splPlan,state.products,{supplierId:sup.id,
    supplierName:sup.name,branchId:state.settings.branchId,
    seqStart:(state.priceSeq||0)+1,date:today,importId:importId,
    by:currentUser?currentUser.name+' ('+currentUser.role+')':''});
  state.products=r.products;
  state.priceSeq=r.nextSeq-1;
  state.priceChanges=r.records.concat(state.priceChanges||[]);
  r.records.forEach(function(rec){emitEvent('PRICE_CHANGED',rec.id,rec);});
  audit('supplier_price_import',importId+' '+sup.name+' · applied '+r.appliedCount+
    ' · skipped '+r.skipped+' · margin warnings '+r.warnings);
  save();invalidateSplPreview();
  $('spl-summary').textContent='✅ '+importId+': '+r.appliedCount+'টি পণ্যের দাম বদলেছে, '+
    r.skipped+' লাইন বাদ, margin সতর্কতা '+r.warnings+'টি। Stock ও supplier due বদলায়নি।';
  $('spl-preview').innerHTML='';
  renderPurchase();renderInventory();renderPOS();
  toast('🏷️ Price list apply হয়েছে: '+r.appliedCount+'টি পণ্য, '+r.skipped+
    ' লাইন বাদ'+(r.warnings?', ⚠️ margin সতর্কতা '+r.warnings+'টি':''));}


/* Product Excel/CSV import UI (Inventory hub): file or paste, preview
   bound to exact text+mode, apply only after preview. .xlsx is
   unzipped locally (no library, no upload anywhere). */
var impPlan=null,impPlanKey='',impParsedRows=null;
function impCurrentKey(){return (($('imp-mode')||{}).value||'update')+'\n'+
  (($('imp-text')||{}).value||'');}
function invalidateImpPreview(msg,keepParsed){impPlan=null;impPlanKey='';if(!keepParsed)impParsedRows=null;
  var b=$('imp-apply'); if(b)b.disabled=true;
  if(msg&&$('imp-summary'))$('imp-summary').textContent=msg;}
function previewProductImport(){
  var parsed=impParsedRows?{ok:true,rows:impParsedRows,errors:[]}:
    parseProductImport($('imp-text').value);
  if(!parsed.ok){invalidateImpPreview('',true);
    $('imp-summary').textContent='⚠️ '+parsed.errors.join('; ');
    $('imp-preview').innerHTML='';return;}
  impPlan=planProductImport(parsed.rows,state.products,
    {mode:($('imp-mode')||{}).value||'update'});
  impPlanKey=impCurrentKey();
  var s=impPlan.summary;
  $('imp-apply').disabled=!(s.ready>0);
  $('imp-summary').innerHTML=LB(
    'Preview: মোট <b>'+s.total+'</b> লাইন · 🆕 নতুন পণ্য <b>'+s.created+'</b> · ♻️ আপডেট <b>'+s.updated+'</b> · ⏭️ বাদ '+(s.exists+s.duplicate)+' · ⚠️ ভুল '+s.invalid+(s.marginWarnings?' · 🔴 margin সতর্কতা '+s.marginWarnings+'টি':'')+'। Apply না করা পর্যন্ত কিছু বদলাবে না।',
    'Preview: <b>'+s.total+'</b> rows · 🆕 new products <b>'+s.created+'</b> · ♻️ updates <b>'+s.updated+'</b> · ⏭️ skipped '+(s.exists+s.duplicate)+' · ⚠️ invalid '+s.invalid+(s.marginWarnings?' · 🔴 margin warnings '+s.marginWarnings:'')+'. Nothing changes until you apply.');
  var stLabel={new:LB('🆕 নতুন','🆕 New'),update:LB('♻️ আপডেট','♻️ Update'),
    exists:LB('⏭️ আগেই আছে','⏭️ Exists'),duplicate:LB('⏭️ Duplicate','⏭️ Duplicate'),
    invalid:LB('⚠️ ভুল','⚠️ Invalid')};
  $('imp-preview').innerHTML=impPlan.rows.length?
    '<table class="table dense"><tr><th>'+LB('লাইন','Line')+'</th><th>'+LB('পণ্য','Product')+'</th><th>'+LB('অবস্থা','Status')+'</th><th>'+LB('দাম / স্টক','Price / stock')+'</th></tr>'+
    impPlan.rows.slice(0,200).map(function(r){
      return '<tr><td>'+r.line+'</td><td>'+esc(r.nameBn||r.nameEn||'—')+
        '<br><small>'+esc(r.barcode||LB('barcode নেই — নিজে তৈরি হবে','no barcode — one will be generated'))+
        (r.category?' · '+esc(r.category):'')+'</small></td><td>'+
        esc(stLabel[r.status]||r.status)+
        (r.errors.length?'<br><small>'+esc(r.errors.join('; '))+'</small>':'')+
        (r.warnings.length?'<br><small>'+esc(r.warnings.join('; '))+'</small>':'')+
        '</td><td>'+money(r.price||0)+'<br><small>'+LB('স্টক','stock')+' '+
        (r.stock===null?'—':esc(r.stock))+' '+esc(unitLabel(r.unit,state.lang))+'</small></td></tr>';}).join('')+'</table>'+
    (impPlan.rows.length>200?'<p class="muted">'+LB('প্রথম ২০০ লাইন দেখানো হলো — মোট ','Showing first 200 rows of ')+impPlan.rows.length+'</p>':'')
    :'<p class="muted">'+LB('কোনো data লাইন নেই — header-এর নিচে পণ্যের লাইন দিন।','No data rows — add product rows under the header.')+'</p>';}
function applyProductImportFromUi(){
  if(!impPlan||impPlanKey!==impCurrentKey()){
    invalidateImpPreview(LB('লেখা/mode বদলেছে — আবার Preview চাপুন','Changed since preview — preview again'));
    toast(LB('আগে আবার Preview দেখুন','Preview again before applying'));return;}
  if(!impPlan.summary.ready){toast(LB('Apply করার মতো লাইন নেই','No rows to apply'));return;}
  var today=new Date().toISOString().slice(0,10);
  var importId='IMP-'+today.replace(/-/g,'')+'-'+Date.now().toString().slice(-4);
  var r=applyProductImport(impPlan,state.products,
    {today:today,importId:importId,idSeq:state.products.length+1});
  state.products=r.products;
  r.created.concat(r.updated).forEach(function(p){
    emitEvent('PRODUCT_UPSERT',p.id,catalogPayload(p),0);});
  audit('product_import',importId+' · created '+r.createdCount+
    ' · updated '+r.updatedCount+' · skipped '+r.skipped+' · mode '+impPlan.mode);
  save();invalidateImpPreview();
  $('imp-summary').textContent='✅ '+importId+': '+LB(
    r.createdCount+'টি নতুন পণ্য যোগ, '+r.updatedCount+'টি আপডেট, '+r.skipped+' লাইন বাদ।',
    r.createdCount+' new products added, '+r.updatedCount+' updated, '+r.skipped+' rows skipped.');
  $('imp-preview').innerHTML='';
  renderInventory();renderPOS();renderPurchase();
  toast('📥 '+LB('Import হয়েছে: '+r.createdCount+' নতুন, '+r.updatedCount+' আপডেট',
    'Imported: '+r.createdCount+' new, '+r.updatedCount+' updated'));}
function readXlsxProductRows(file,done){
  file.arrayBuffer().then(function(buf){
    var bytes=new Uint8Array(buf),view=new DataView(buf),entries={};
    var eocd=-1;
    for(var i=bytes.length-22;i>=Math.max(0,bytes.length-66000);i--){
      if(view.getUint32(i,true)===0x06054b50){eocd=i;break;}}
    if(eocd<0)throw new Error('not a zip');
    var count=view.getUint16(eocd+10,true),off=view.getUint32(eocd+16,true);
    for(var n=0;n<count;n++){
      if(view.getUint32(off,true)!==0x02014b50)break;
      var method=view.getUint16(off+10,true),
        compSize=view.getUint32(off+20,true),
        nameLen=view.getUint16(off+28,true),
        extraLen=view.getUint16(off+30,true),
        commentLen=view.getUint16(off+32,true),
        localOff=view.getUint32(off+42,true);
      var name=new TextDecoder().decode(bytes.subarray(off+46,off+46+nameLen));
      var lNameLen=view.getUint16(localOff+26,true),
        lExtraLen=view.getUint16(localOff+28,true);
      var dataStart=localOff+30+lNameLen+lExtraLen;
      entries[name]={method:method,
        data:bytes.subarray(dataStart,dataStart+compSize)};
      off+=46+nameLen+extraLen+commentLen;}
    function entryText(name){
      var e=entries[name]; if(!e)return Promise.resolve('');
      if(e.method===0)return Promise.resolve(new TextDecoder().decode(e.data));
      if(e.method!==8||typeof DecompressionStream==='undefined')
        return Promise.reject(new Error('inflate unsupported'));
      var ds=new DecompressionStream('deflate-raw');
      var writer=ds.writable.getWriter();
      writer.write(e.data); writer.close();
      var reader=ds.readable.getReader(),chunks=[],total=0;
      function pump(){return reader.read().then(function(r){
        if(r.done){var out=new Uint8Array(total),pos=0;
          chunks.forEach(function(c){out.set(c,pos);pos+=c.length;});
          return new TextDecoder().decode(out);}
        chunks.push(r.value);total+=r.value.length;return pump();});}
      return pump();}
    var sheetName=entries['xl/worksheets/sheet1.xml']?'xl/worksheets/sheet1.xml':
      Object.keys(entries).filter(function(k){
        return /^xl\/worksheets\/[^/]+\.xml$/.test(k);}).sort()[0];
    if(!sheetName)throw new Error('no sheet');
    return Promise.all([entryText('xl/sharedStrings.xml'),entryText(sheetName)]);
  }).then(function(parts){done(null,parseProductImportXlsx(parts[0],parts[1]));})
  .catch(function(err){done(err);});}

/* Price control UI (Inventory): single change + bulk % preview/apply +
   history. Every applied change writes a PRC record, a PRICE_CHANGED
   sync event and an audit line; below-cost / 10%+ jumps and any bulk
   run need supervisor authorisation (requirePin). */
function fillPriceControl(){
  var p=productById(($('prc-product')||{}).value); if(!p)return;
  $('prc-current').innerHTML='এখন: দাম <b>'+money(p.price)+'</b>/'+unitLabel(p.unit)+
    ' · cost '+money(p.cost)+' · wholesale '+money(p.wholesale)+
    ' · margin <b>'+(marginPct(p.price,p.cost)==null?'—':marginPct(p.price,p.cost)+'%')+'</b>'+
    ' · stock '+fmtQty(p.stock,p.unit)+
    (p.lastPriceChangeAt?' · শেষ বদল '+esc(p.lastPriceChangeAt)+' ('+esc(p.lastPriceChangeId||'')+')':'');
  $('prc-price').value=p.price;$('prc-cost').value=p.cost;$('prc-wholesale').value=p.wholesale;
}
function renderPriceControl(){
  var sel=$('prc-product'); if(!sel)return;
  var keep=sel.value;
  var prcList=filteredProductsFor('prc-product');
  sel.innerHTML=prcList.length?prcList.map(function(p){
    return '<option value="'+esc(p.id)+'">'+esc(p.nameBn)+' · '+money(p.price)+'/'+unitLabel(p.unit)+'</option>';}).join(''):noProductOption();
  if(keep&&productById(keep))sel.value=keep;
  var rs=$('prc-reason'),keepR=rs.value;
  rs.innerHTML='<option value="">'+LB('কারণ বেছে দিন','Choose a reason')+' *</option>'+PRICE_CHANGE_REASONS.map(function(r){
    return '<option value="'+r.id+'">'+esc(LB(r.bn,r.en))+'</option>';}).join('');
  if(keepR)rs.value=keepR;
  var bc=$('prc-bulk-category'),keepC=bc.value;
  bc.innerHTML='<option value="">সব category / All</option>'+categories().filter(function(c){return c!=='সব';})
    .map(function(c){return '<option value="'+esc(c)+'">'+esc(c)+'</option>';}).join('');
  if(keepC)bc.value=keepC;
  fillPriceControl(); renderBulkPreview();
  var sum=summarizePriceChanges(state.priceChanges);
  $('prc-summary').innerHTML=sum.count?
    (LB('মোট <b>','Total <b>')+sum.count+LB('</b>টি দাম বদল · বেড়েছে ','</b> price changes · up ')+sum.up+LB(' · কমেছে ',' · down ')+sum.down+
     (sum.belowCost?LB(' · ⚠️ ক্রয়মূল্যের নিচে ',' · ⚠️ below cost ')+sum.belowCost+LB('টি',''):'')+
     LB(' · স্টকের খুচরা মূল্যে প্রভাব ',' · retail stock value impact ')+money(sum.retailValueImpact))
    :LB('এখনো কোনো দাম বদলের নথি নেই — দাম বদলালে কারণসহ এখানে ইতিহাস থাকবে।','No price-change records yet — when a price changes, its history with the reason will appear here.');
  $('prc-table').innerHTML=(state.priceChanges||[]).length?
    state.priceChanges.slice(0,30).map(function(r){
      return '<tr><td>'+esc(r.id)+'<br><small>'+esc(r.date)+'</small></td><td>'+esc(r.productName)+
      '</td><td>'+money(r.oldPrice)+' → <b>'+money(r.newPrice)+'</b><br><small>'+
      (r.changePct>0?'+':'')+r.changePct+'% · margin '+(r.marginAfterPct==null?'—':r.marginAfterPct+'%')+
      (r.belowCost?' · ⚠️ below cost':'')+'</small></td><td>cost '+money(r.oldCost)+' → '+money(r.newCost)+
      '<br><small>WS '+money(r.oldWholesale)+' → '+money(r.newWholesale)+'</small></td><td>'+
      esc(priceReasonLabel(r.reason))+(r.bulkId?'<br><small>bulk '+esc(r.bulkId)+'</small>':'')+
      (r.note?'<br><small>'+esc(r.note)+'</small>':'')+'<br><small>'+esc(r.by||'')+'</small></td></tr>';}).join('')
    :'<tr><td colspan="5">—</td></tr>';
}
function applySinglePriceChange(){
  var p=productById(($('prc-product')||{}).value); if(!p)return;
  var r=makePriceChange({newPrice:$('prc-price').value,newCost:$('prc-cost').value,
    newWholesale:$('prc-wholesale').value,reason:$('prc-reason').value,note:$('prc-note').value},
    p,state.settings.branchId,(state.priceSeq||0)+1,new Date().toISOString().slice(0,10),
    currentUser?currentUser.name+' ('+currentUser.role+')':'');
  if(!r.ok){toast(r.errors.join('; '));return;}
  if(r.requiresPin&&!requirePin('price change '+(r.record.belowCost?'below cost ':'')+
      r.record.changePct+'% on '+p.nameEn))return;
  state.priceSeq=(state.priceSeq||0)+1;
  var idx=state.products.indexOf(p);state.products[idx]=applyPriceChange(p,r.record);
  state.priceChanges.unshift(r.record);
  emitEvent('PRICE_CHANGED',r.record.id,r.record);
  audit('price_change',r.record.id+' '+p.nameEn+' '+r.record.oldPrice+'→'+r.record.newPrice+
    ' ('+r.record.changePct+'%, '+r.record.reason+')');
  save();$('prc-note').value='';renderInventory();renderPOS();
  toast('💲 দাম বদল সেভ হয়েছে: '+p.nameBn+' '+money(r.record.oldPrice)+' → '+money(r.record.newPrice));
}
function bulkPlanFromUi(){
  return bulkPricePlan(state.products,{category:$('prc-bulk-category').value,
    pct:Number($('prc-bulk-pct').value)||0,roundTo:Number($('prc-bulk-round').value)||0});
}
function renderBulkPreview(){
  var box=$('prc-bulk-preview'); if(!box)return;
  var pct=Number(($('prc-bulk-pct')||{}).value)||0;
  if(!pct){box.innerHTML='<p class="muted">'+LB('একসঙ্গে: শ্রেণি বেছে % বসালে আগাম ফল দেখাবে — প্রয়োগ না করা পর্যন্ত কোনো দাম বদলাবে না।','Bulk: choose a category and enter % to see a preview — no price changes until you apply.')+'</p>';return;}
  var plan=bulkPlanFromUi();
  if(!plan.ok){box.innerHTML='<p class="muted">⚠️ '+esc(plan.errors.join('; '))+'</p>';return;}
  box.innerHTML='<p>'+LB('আগাম ফল: <b>','Preview: <b>')+plan.count+LB('</b> পণ্যের দাম বদলবে (','</b> product prices will change (')+(plan.pct>0?'+':'')+plan.pct+'%)'+
    (plan.belowCostCount?LB(' · ⚠️ ',' · ⚠️ ')+plan.belowCostCount+LB('টি ক্রয়মূল্যের নিচে যাবে',' will go below cost'):'')+
    ' · স্টকের খুচরা মূল্যে প্রভাব '+money(plan.retailValueImpact)+'</p>'+
    '<div class="table-wrap"><table class="table dense"><tr><th>পণ্য</th><th>আগে → পরে</th><th>Margin</th></tr>'+
    plan.rows.slice(0,15).map(function(r){return '<tr><td>'+esc(r.productName)+'</td><td>'+
      money(r.oldPrice)+' → <b>'+money(r.newPrice)+'</b></td><td>'+
      (r.marginAfterPct==null?'—':r.marginAfterPct+'%')+(r.belowCost?' ⚠️':'')+'</td></tr>';}).join('')+
    '</table></div>'+(plan.count>15?'<p class="muted">…আরও '+(plan.count-15)+'টি</p>':'');
}
function applyBulkPriceChange(){
  var plan=bulkPlanFromUi();
  if(!plan.ok){toast(plan.errors.join('; '));return;}
  if(!plan.count){toast('Bulk preview-তে বদলানোর মতো পণ্য নেই');return;}
  var reason=$('prc-reason').value;
  if(!reason){toast('Bulk দাম বদলের কারণ উপরে বেছে দিন / Reason required');return;}
  if(!requirePin('bulk price change '+plan.pct+'% on '+plan.count+' products'))return;
  var bulkId='BULK-'+new Date().toISOString().slice(0,10).replace(/-/g,'')+'-'+((state.priceSeq||0)+1);
  var today=new Date().toISOString().slice(0,10),applied=0;
  plan.rows.forEach(function(row){
    var p=productById(row.productId); if(!p)return;
    var r=makePriceChange({newPrice:row.newPrice,newWholesale:row.newWholesale,reason:reason,bulkId:bulkId,
      note:$('prc-note').value},p,state.settings.branchId,(state.priceSeq||0)+1,today,
      currentUser?currentUser.name+' ('+currentUser.role+')':'');
    if(!r.ok)return;
    state.priceSeq=(state.priceSeq||0)+1;
    state.products[state.products.indexOf(p)]=applyPriceChange(p,r.record);
    state.priceChanges.unshift(r.record);
    emitEvent('PRICE_CHANGED',r.record.id,r.record);applied++;});
  audit('price_bulk',bulkId+' '+plan.pct+'% · '+applied+' products · '+reason);
  save();renderInventory();renderPOS();
  toast('💲 Bulk দাম বদল হয়েছে: '+applied+' পণ্য ('+(plan.pct>0?'+':'')+plan.pct+'%)');
}

function renderReorderSettings(){
  var sel=$('rp-product'); if(!sel)return;
  var keep=sel.value;
  var rpList=filteredProductsFor('rp-product');
  sel.innerHTML=rpList.length?rpList.map(function(p){
    return '<option value="'+esc(p.id)+'">'+esc(p.nameBn)+(p.supplierId?'':' — supplier নেই')+'</option>';}).join(''):noProductOption();
  if(keep&&productById(keep))sel.value=keep;
  var sup=$('rp-supplier');
  sup.innerHTML='<option value="">Supplier বাছুন</option>'+state.suppliers.map(function(x){
    return '<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>';}).join('');
  fillReorderSettings();
}
function fillReorderSettings(){
  var p=productById(($('rp-product')||{}).value); if(!p)return;
  var cfg=reorderCfg(p);
  $('rp-supplier').value=cfg.supplierId;$('rp-low').value=cfg.lowAt;
  $('rp-par').value=cfg.parLevel;$('rp-lead').value=cfg.leadDays;$('rp-pack').value=cfg.packSize;
}
function saveReorderSettings(){
  var p=productById(($('rp-product')||{}).value); if(!p)return;
  p.supplierId=$('rp-supplier').value||'';
  p.lowAt=Math.max(0,Number($('rp-low').value)||0);
  p.parLevel=Math.max(0,Number($('rp-par').value)||0);
  p.leadDays=Math.max(0,Number($('rp-lead').value)||0);
  p.packSize=Math.max(0.001,Number($('rp-pack').value)||1);
  emitEvent('PRODUCT_REORDER_UPDATED',p.id,{productId:p.id,supplierId:p.supplierId,
    lowAt:p.lowAt,parLevel:p.parLevel,leadDays:p.leadDays,packSize:p.packSize});
  audit('reorder_settings',p.nameEn+' supplier '+(p.supplierId||'none')+' par '+p.parLevel+' pack '+p.packSize);
  save();renderInventory();toast('🔁 Reorder settings সেভ হয়েছে: '+p.nameBn);
}

/* Reorder plan UI: velocity-based suggestions grouped by preferred
   supplier; one tap creates a real PO (stock/due move only on receive,
   same as manual PO). Editable suggested qty per line before creating. */
function reorderFromUi(){
  var win=Number(($('reorder-window')||{}).value)||30;
  var cover=Number(($('reorder-cover')||{}).value)||14;
  return reorderPlan(state.products,state.sales,state.returns,state.purchaseOrders,
    {windowDays:win,coverDays:cover,today:new Date().toISOString().slice(0,10)});
}
var REORDER_STATUS={out:'⛔ শেষ / Out',critical:'🔴 জরুরি / Critical',low:'🟠 কম / Low',
  ok:'🟢 ঠিক আছে / OK',overstock:'🔵 বেশি / Overstock',dead:'⚪ বিক্রি নেই / Dead'};
function renderReorder(){
  var box=$('reorder-body'); if(!box)return;
  var rows=reorderFromUi(),groups=reorderGroups(rows,state.suppliers);
  var need=rows.filter(function(r){return r.suggested>0;});
  var est=need.reduce(function(a,r){return a+r.estCost;},0);
  $('reorder-summary').innerHTML='<b>'+need.length+'</b>'+LB(' পণ্যে অর্ডার দরকার · আনুমানিক খরচ <b>',' products need ordering · estimated cost <b>')+
    money(est)+'</b> · '+groups.length+LB(' সরবরাহকারী · ',' suppliers · ')+
    rows.filter(function(r){return r.status==='out'||r.status==='critical';}).length+LB(' জরুরি/শেষ · ',' urgent/out · ')+
    rows.filter(function(r){return r.status==='dead'||r.status==='overstock';}).length+LB(' মৃত/বেশি মজুদ',' dead/excess stock');
  box.innerHTML=rows.map(function(r){
    return '<tr><td>'+esc(state.lang==='en'?(r.nameEn||r.nameBn):r.nameBn)+'<br><small>'+esc(r.supplierId||LB('supplier নেই','no supplier'))+'</small></td>'+
    '<td>'+esc(pickName(REORDER_STATUS[r.status]||r.status))+'</td>'+
    '<td>'+fmtQty(r.onHand,r.unit)+(r.onOrder?' <small>(+'+fmtQty(r.onOrder,r.unit)+LB(' আসছে',' on order')+')</small>':'')+'</td>'+
    '<td>'+r.perDay+LB('/দিন','/day')+'<br><small>'+(r.daysCover==null?'—':r.daysCover+LB(' দিন চলবে',' days cover'))+'</small></td>'+
    '<td>'+fmtQty(r.reorderPoint,r.unit)+'</td><td>'+fmtQty(r.target,r.unit)+'</td>'+
    '<td>'+(r.suggested>0?'<input type="number" step="any" min="0" class="reorder-qty" data-product="'+esc(r.productId)+'" value="'+r.suggested+'" aria-label="Suggested qty"> <small>pack '+r.packSize+'</small>':'—')+'</td>'+
    '<td>'+(r.suggested>0?money(r.estCost):'—')+'</td></tr>';}).join('');
  $('reorder-groups').innerHTML=groups.length?groups.map(function(g){
    return '<div class="panel"><b>'+esc(g.supplierName)+'</b> · '+g.lines.length+LB(' পণ্য · আনুমানিক ',' products · est. ')+money(g.estCost)+
    (g.supplierId?' <button type="button" class="btn btn-primary" data-reorder-po="'+esc(g.supplierId)+'">'+LB('এই supplier-এর PO তৈরি করুন','Create PO for this supplier')+'</button>'
      :' <span class="chip chip-off">'+LB('আগে পণ্যে supplier বসান','Set a supplier on the product first')+'</span>')+'</div>';}).join('')
    :'<p class="muted">'+LB('এখন কোনো পণ্যে অর্ডার দরকার নেই।','No product needs ordering now.')+'</p>';
  $('reorder-groups').querySelectorAll('[data-reorder-po]').forEach(function(b){
    b.onclick=function(){createReorderPO(b.dataset.reorderPo);};});
}
function createReorderPO(supplierId){
  var rows=reorderFromUi().filter(function(r){return r.supplierId===supplierId&&r.suggested>0;});
  var items=[];
  rows.forEach(function(r){
    var el=document.querySelector('.reorder-qty[data-product="'+r.productId+'"]');
    var qty=round3(el?Number(el.value)||0:r.suggested);
    if(qty>0)items.push({productId:r.productId,nameBn:r.nameBn,nameEn:r.nameEn,qty:qty,cost:r.cost});});
  var sup=state.suppliers.find(function(x){return x.id===supplierId;});
  var lead=Math.max.apply(null,rows.map(function(r){return r.leadDays;}).concat([2]));
  var expected=new Date(Date.now()+lead*864e5).toISOString().slice(0,10);
  var r=makePurchaseOrder({supplierId:supplierId,supplierName:sup?sup.name:'',items:items,
    expectedDate:expected,note:'Reorder plan থেকে তৈরি (velocity-based)'},
    state.settings.branchId,(state.poSeq||0)+1,new Date().toISOString().slice(0,10));
  if(!r.ok){toast(r.errors.join('; '));return;}
  state.poSeq=(state.poSeq||0)+1;state.purchaseOrders.unshift(r.po);
  emitEvent('PO_CREATED',r.po.id,r.po);
  audit('reorder_po_created',r.po.id+' '+r.po.supplierName+' '+items.length+' lines '+money(r.po.total));
  save();renderPurchase();
  toast('📦 '+r.po.id+' তৈরি ('+items.length+' পণ্য, '+money(r.po.total)+') — গ্রহণের সময় stock/due বদলাবে');
}

/* quick-add customer (POS + Customers screen, cart is preserved) */
var quickAddReturnToPos=true, quickAddDuplicateId=null;
function openQuickAdd(fromPos){
  quickAddReturnToPos=!!fromPos; quickAddDuplicateId=null;
  ['qc-name','qc-phone','qc-address'].forEach(function(id){$(id).value='';});
  $('qc-limit').value='';$('qc-opening').value='';$('qc-error').textContent='';
  $('qc-use-existing').style.display='none';
  $('cust-modal').classList.add('open'); $('qc-name').focus();
}
function closeQuickAdd(){$('cust-modal').classList.remove('open');}
function selectCustomerInPos(id){
  renderPOS(); $('pos-customer').value=id; renderCart();
}
function saveQuickAdd(){
  var input={name:$('qc-name').value,phone:$('qc-phone').value,address:$('qc-address').value,
    limit:$('qc-limit').value,openingBalance:$('qc-opening').value};
  var id='C'+Date.now().toString(36).toUpperCase()+Math.floor(Math.random()*36).toString(36).toUpperCase();
  var r=makeCustomer(input,state.customers,id);
  if(!r.ok){
    $('qc-error').textContent=r.errors.join(' · ');
    if(r.duplicate){quickAddDuplicateId=r.duplicate.id;$('qc-use-existing').style.display='';}
    return;
  }
  if(r.customer.balance>0&&!requirePin('opening baki '+money(r.customer.balance)+' for '+r.customer.name))return;
  state.customers.push(r.customer);
  emitEvent('CUSTOMER_CREATED',r.customer.id,r.customer);
  audit('customer_created',r.customer.name+' '+r.customer.phone+' limit '+money(r.customer.limit)+
    (r.customer.balance?' opening baki '+money(r.customer.balance):''));
  save(); closeQuickAdd();
  if(quickAddReturnToPos)selectCustomerInPos(r.customer.id); else renderCustomers();
  toast('Customer added: '+r.customer.name+' · '+r.customer.phone);
}

/* customers */
function renderCustomers(){
  var today=new Date().toISOString().slice(0,10);
  var filterEl=$('baki-filter'),filter=filterEl?filterEl.value:'all';
  var summary=bakiAgingSummary(state.customers,today);
  var sumEl=$('baki-summary');
  if(sumEl){
    var bucketChips=BAKI_BUCKETS.map(function(b){
      return '<span class="chip'+(b[0]==='d61_90'||b[0]==='d90p'?' chip-off':b[0]==='d31_60'?' chip-amber':'')+'">'+(state.lang==='en'?b[2]:b[1])+': '+money(summary.buckets[b[0]])+'</span>';}).join(' ');
    sumEl.innerHTML='<strong>'+LB('মোট বাকি ','Total baki ')+money(summary.total)+'</strong> · '+summary.customers+' '+LB('জন কাস্টমার','customers')+
      (summary.overdue?' · <span class="chip chip-amber">'+LB('overdue (৩১–৬০ দিন) ','overdue (31–60 days) ')+summary.overdue+' '+LB('জন','people')+'</span>':'')+
      (summary.critical?' · <span class="chip chip-off">'+LB('critical (৬০+ দিন/সীমা ছাড়ানো) ','critical (60+ days/over limit) ')+summary.critical+' '+LB('জন','people')+'</span>':'')+
      (summary.noPhone?' · ⚠️ '+LB('নম্বর নেই ','no number ')+summary.noPhone+' '+LB('জন','people'):'')+
      '<div class="baki-buckets">'+bucketChips+'</div>'+
      '<small class="muted">'+LB('WhatsApp বাটন শুধু বার্তা সাজিয়ে WhatsApp খোলে — পাঠানো আপনার হাতে। SMS লেখা copy হয়। ৩ দিনের মধ্যে আবার reminder দিলে সতর্কবার্তা দেখাবে।','The WhatsApp button only prepares the message and opens WhatsApp — sending is in your hands. SMS text is copied. Reminding again within 3 days shows a warning.')+'</small>';
  }
  var agingById={};summary.rows.forEach(function(a){agingById[a.customerId]=a;});
  var list=state.customers.filter(function(c){
    if(filter==='all')return true;
    var a=agingById[c.id];
    if(filter==='nophone')return c.balance>0&&!(a&&a.phone);
    return a&&a.status===filter;});
  // oldest baki first when filtering; full list keeps entry order
  if(filter!=='all')list=list.slice().sort(function(x,y){
    var ax=agingById[x.id],ay=agingById[y.id];
    return ((ay&&ay.oldestDays!=null?ay.oldestDays:-1)-(ax&&ax.oldestDays!=null?ax.oldestDays:-1));});
  $('cust-table').innerHTML=list.map(function(c){
    var a=bakiAging(c,today);
    var ledger=c.ledger.slice(-4).map(function(l){return esc(l.date)+' '+esc(l.type)+' '+money(l.amount)+' '+esc(l.note||'');}).join('<br>');
    var ageHtml=c.balance>0?'<br><span class="chip '+(a.status==='critical'?'chip-off':a.status==='overdue'?'chip-amber':'')+'">'+
      (a.oldestDays!=null?'সবচেয়ে পুরোনো বাকি '+a.oldestDays+' দিনের':'বাকির তারিখ জানা নেই')+'</span>'+
      (a.overLimit?'<br><small>⚠️ সীমা ছাড়িয়েছে ('+a.utilisationPct+'%)</small>':'')+
      '<br><small>'+(a.lastPaymentDate?'শেষ পরিশোধ: '+esc(a.lastPaymentDate)+' ('+a.daysSincePayment+' দিন আগে)':'এখনো কোনো পরিশোধ নেই')+'</small>'+
      (a.lastReminder?'<br><small>শেষ reminder খোলা/copy: '+esc(String(a.lastReminder.date||'').slice(0,10))+' ('+esc(a.lastReminder.channel||'')+')'+(a.reminderTooSoon?' ⚠️ ৩ দিন হয়নি':'')+'</small>':'')
      :'';
    var rem=bakiReminder(c,state.settings.shopName,today);
    var remHtml=rem.ok?'<br><a class="mini-btn baki-wa" target="_blank" rel="noopener" href="'+esc(rem.whatsappUrl)+'" data-bakiwa="'+c.id+'">💬 WhatsApp reminder</a> '+
      '<button class="mini-btn" type="button" data-bakisms="'+c.id+'">📋 SMS copy</button>'+
      '<details class="baki-preview"><summary>'+LB('বার্তা দেখুন','See message')+'</summary><small>'+esc(rem.message)+'</small></details>'
      :(c.balance>0?'<br><small>⚠️ '+esc(rem.errors.join(' · '))+'</small>':'');
    return '<tr><td><strong>'+esc(c.name)+'</strong><br><small>'+esc(c.phone)+'</small><br><small>⭐ '+(c.points||0)+' pts</small>'+ageHtml+'</td><td>'+money(c.balance)+'</td><td>'+money(c.limit)+'</td>'+
    '<td><small>'+(ledger||'—')+'</small></td>'+
    '<td><button class="mini-btn" type="button" data-custstmt="'+c.id+'">🧾 Statement</button> <button class="mini-btn" type="button" data-custstmtcsv="'+c.id+'">CSV</button>'+remHtml+'<br><input type="number" min="0" placeholder="Pay ৳" id="paycust-'+c.id+'" style="width:90px"> <select id="paycust-method-'+c.id+'" aria-label="Baki payment method"><option value="cash">Cash</option><option value="bkash">bKash</option><option value="nagad">Nagad</option><option value="card">Card</option></select> <button class="mini-btn" data-custpay="'+c.id+'">Receive</button></td></tr>';
  }).join('')||'<tr><td colspan="5">এই filter-এ কোনো কাস্টমার নেই / No customers in this filter</td></tr>';
  function logReminder(id,channel){
    var c=state.customers.find(function(x){return x.id===id;});if(!c)return;
    if(!Array.isArray(c.reminders))c.reminders=[];
    c.reminders.push({date:today,at:new Date().toISOString(),channel:channel,
      amount:round2(c.balance),by:currentUser?currentUser.name+' ('+currentUser.role+')':''});
    audit('baki_reminder_'+channel,c.name+' '+money(c.balance));save();}
  document.querySelectorAll('[data-bakiwa]').forEach(function(b){
    b.onclick=function(){logReminder(b.dataset.bakiwa,'whatsapp_opened');
      toast('WhatsApp খুলেছে — বার্তাটি দেখে নিজে পাঠান');};});
  document.querySelectorAll('[data-bakisms]').forEach(function(b){b.onclick=function(){
    var c=state.customers.find(function(x){return x.id===b.dataset.bakisms;});
    var rem=bakiReminder(c,state.settings.shopName,today);if(!rem.ok){toast(rem.errors[0]);return;}
    function done(){logReminder(c.id,'sms_copied');renderCustomers();
      toast('SMS লেখা copy হয়েছে — Messages app-এ paste করে পাঠান');}
    if(navigator.clipboard&&navigator.clipboard.writeText)
      navigator.clipboard.writeText(rem.sms).then(done,function(){toast(rem.sms);});
    else toast(rem.sms);};});
  document.querySelectorAll('[data-custstmt]').forEach(function(b){b.onclick=function(){
    printStatement(customerStatementFromUi(b.dataset.custstmt));};});
  document.querySelectorAll('[data-custstmtcsv]').forEach(function(b){b.onclick=function(){
    var st=customerStatementFromUi(b.dataset.custstmtcsv);
    downloadTextFile('customer-statement-'+st.partyId+'.csv',statementCsv(st));
    audit('statement_csv','customer '+st.partyName);save();toast('CSV download হয়েছে: '+st.partyName);};});
  document.querySelectorAll('[data-custpay]').forEach(function(b){b.onclick=function(){
    var c=state.customers.find(function(x){return x.id===b.dataset.custpay;});
    var amt=Number($('paycust-'+c.id).value)||0;if(amt<=0){toast('Enter amount');return;}
    var methodEl=$('paycust-method-'+c.id),method=methodEl?methodEl.value:'cash';
    if(!guardClosedDate(new Date().toISOString().slice(0,10),'baki payment '+c.name))return;
    c.balance=round2(Math.max(0,c.balance-amt));
    c.ledger.push({date:new Date().toISOString().slice(0,10),at:new Date().toISOString(),type:'payment',amount:amt,method:method,note:'Baki payment'});
    emitEvent('BAKI_PAYMENT',c.id,{customerId:c.id,amount:amt,method:method,balance:c.balance});
    audit('baki_payment',c.name+' '+money(amt)+' via '+method);save();renderCustomers();toast('Payment received from '+c.name+' ('+method+')');};});
  renderCustomerInsights();
  renderGiftCards();
}



/* top customers + purchase history panel (Customers screen, read-only) */
var custHistId='';
function custInsightsFromUi(){
  var fromEl=$('cust-ins-from'),toEl=$('cust-ins-to');
  if(fromEl&&!fromEl.dataset.init){fromEl.dataset.init='1';
    var d=new Date();d.setDate(d.getDate()-89);
    fromEl.value=d.toISOString().slice(0,10);
    if(toEl)toEl.value=new Date().toISOString().slice(0,10);}
  return customerInsights(state.customers,state.sales,state.returns,{
    from:fromEl?fromEl.value:'',to:toEl?toEl.value:'',
    today:new Date().toISOString().slice(0,10),
    sort:$('cust-ins-sort')?$('cust-ins-sort').value:'net',
    segment:$('cust-ins-segment')?$('cust-ins-segment').value:'all',
    query:$('cust-ins-search')?$('cust-ins-search').value:''});}
function renderCustomerInsights(){
  var box=$('cust-ins-body');if(!box)return;
  var rep=custInsightsFromUi(),t=rep.totals;
  var segChips=Object.keys(CUSTOMER_SEGMENTS).filter(function(k){return t.segments[k];})
    .map(function(k){return '<span class="chip'+(k==='at-risk'?' chip-amber':k==='dormant'?' chip-off':'')+'">'+
      esc(pickName(CUSTOMER_SEGMENTS[k]))+': '+t.segments[k]+'</span>';}).join(' ');
  var rows=rep.rows.slice(0,50).map(function(x,i){
    var top=(x.topProducts||[]).slice(0,3).map(function(pr){
      return esc(pr.name)+' ×'+pr.qty;}).join(', ');
    return '<tr><td>'+(i+1)+'. <strong>'+esc(x.name)+'</strong>'+
      (x.phone?'<br><small>'+esc(x.phone)+'</small>':'')+
      '<br><span class="chip'+(x.segment==='at-risk'?' chip-amber':x.segment==='dormant'?' chip-off':'')+'">'+
      esc(pickName(x.segmentLabel))+'</span>'+(x.points?'<br><small>⭐ '+x.points+' pts</small>':'')+'</td>'+
      '<td>'+x.invoices+'<br><small>'+x.activeDayCount+LB(' দিন',' days')+'</small></td>'+
      '<td><b>'+money(x.netAfterReturns)+'</b><br><small>'+x.sharePct+'% · '+LB('গড় ','avg ')+money(x.avgBasket)+
      (x.refunds?LB('<br>ফেরত −','<br>returns −')+money(x.refunds):'')+'</small></td>'+
      '<td>'+(x.lastDate?esc(x.lastDate)+'<br><small>'+x.daysSinceLast+LB(' দিন আগে',' days ago')+'</small>':'—')+
      (x.firstDate?'<br><small>'+LB('প্রথম: ','first: ')+esc(x.firstDate)+'</small>':'')+'</td>'+
      '<td>'+money(x.payments.baki)+'<br><small>'+x.bakiSharePct+LB('% বাকিতে','% on baki')+'</small>'+
      (x.currentDue?'<br><small>'+LB('এখন বাকি ','due now ')+money(x.currentDue)+'</small>':'')+'</td>'+
      '<td><small>'+(top||'—')+'</small></td>'+
      '<td>'+(x.walkIn?'<small>'+LB('নাম ছাড়া বিক্রি','walk-in sales')+'</small>':
        '<button class="mini-btn" type="button" data-custhist="'+esc(x.customerId)+'">🕘 History</button>')+'</td></tr>';}).join('');
  box.innerHTML='<p>'+LB('এই সময়ে মোট ','Total this period ')+'<b>'+money(t.netAfterReturns)+'</b> ('+t.invoices+
    LB(' invoice, ফেরত বাদে) · নাম-করা কাস্টমার ',' invoices, after returns) · named customers ')+money(t.namedNet)+' ('+t.buyers+'/'+
    t.customers+LB(' জন কিনেছেন) · walk-in ',' bought) · walk-in ')+money(t.walkInNet)+'</p>'+
    (segChips?'<div class="baki-buckets">'+segChips+'</div>':'')+
    (rows?'<div class="table-wrap"><table class="table dense"><tr><th>'+LB('কাস্টমার','Customer')+'</th><th>Invoice</th>'+
      '<th>'+LB('খরচ (ফেরত বাদে)','Spent (after returns)')+'</th><th>'+LB('শেষ কেনাকাটা','Last purchase')+'</th><th>'+LB('বাকি','Baki')+'</th><th>'+LB('প্রিয় পণ্য','Favourite products')+'</th><th></th></tr>'+
      rows+'</table></div>'+(rep.rows.length>50?'<p class="muted">'+LB('প্রথম ৫০ জন দেখানো হলো — search/segment দিয়ে ছোট করুন, CSV-তে সবাই যাবে।','Showing the first 50 — narrow with search/segment; the CSV has everyone.')+'</p>':'')
      :'<p class="muted">'+LB('এই তারিখ/segment-এ কোনো কাস্টমার নেই — তারিখ বাড়িয়ে দেখুন। বিক্রির সময় কাস্টমার বেছে নিলেই এখানে ইতিহাস জমবে।','No customers in this date/segment — widen the dates. Picking a customer at sale time builds history here.')+'</p>');
  box.querySelectorAll('[data-custhist]').forEach(function(b){b.onclick=function(){
    custHistId=b.dataset.custhist;renderCustomerHistory();};});
  renderCustomerHistory();
}
function renderCustomerHistory(){
  var box=$('cust-ins-detail');if(!box)return;
  if(!custHistId){box.innerHTML='';return;}
  var c=state.customers.find(function(x){return x.id===custHistId;});
  if(!c){box.innerHTML='';custHistId='';return;}
  var fromEl=$('cust-ins-from'),toEl=$('cust-ins-to');
  var h=customerHistory(custHistId,state.sales,state.returns,{
    from:fromEl?fromEl.value:'',to:toEl?toEl.value:'',limit:50});
  var rows=h.entries.map(function(e){
    var items=e.items.map(function(l){return esc(l.name)+' ×'+l.qty+
      (l.lineTotal?' ('+money(l.lineTotal)+')':'');}).join(', ');
    var pays=(e.payments||[]).map(function(pay){return esc(pay.method)+' '+money(pay.amount);}).join(' · ');
    return '<tr'+(e.type==='return'?' style="opacity:.65"':'')+'><td>'+esc(e.date)+
      '<br><small>'+esc(e.invoice)+'</small></td><td><small>'+(items||'—')+
      (pays?'<br>'+pays:'')+(e.method?LB('<br>ফেরত: ','<br>refund: ')+esc(e.method):'')+'</small></td>'+
      '<td>'+(e.type==='return'?'↩️ ':'')+'<b>'+money(e.total)+'</b></td></tr>';}).join('');
  box.innerHTML='<h4>🕘 '+esc(c.name)+(c.phone?' · '+esc(c.phone):'')+LB(' — কেনাকাটার ইতিহাস',' — purchase history')+'</h4>'+
    '<p>'+h.summary.invoices+' invoice · '+LB('মোট ','gross ')+money(h.summary.gross)+
    (h.summary.refunds?LB(' · ফেরত −',' · returns −')+money(h.summary.refunds):'')+
    LB(' · আসল খরচ ',' · actual spent ')+'<b>'+money(h.summary.netAfterReturns)+'</b> · '+LB('গড় বিল ','avg bill ')+
    money(h.summary.avgBasket)+LB(' · এখন বাকি ',' · due now ')+money(c.balance)+' · ⭐ '+(c.points||0)+' pts</p>'+
    (rows?'<div class="table-wrap"><table class="table dense"><tr><th>'+LB('তারিখ / Invoice','Date / invoice')+'</th><th>'+LB('পণ্য ও পরিশোধ','Items & payment')+'</th><th>'+LB('টাকা','Amount')+'</th></tr>'+rows+'</table></div>'
      :'<p class="muted">'+LB('এই তারিখের মধ্যে এই কাস্টমারের কেনাকাটা নেই।','This customer has no purchases in these dates.')+'</p>');
}


/* gift card panel (Customers screen) */
function renderGiftCards(){
  var box=$('gift-body');if(!box)return;
  var today=new Date().toISOString().slice(0,10);
  var sum=giftSummary(state.giftCards,today);
  var rows=(state.giftCards||[]).slice(0,30).map(function(g){
    var st=giftCardStatus(g,today);
    var stHtml=st==='active'?LB('✅ চালু','✅ Active'):st==='partial'?LB('🟡 আংশিক বাকি','🟡 Partially used'):st==='exhausted'?LB('⚪ শেষ','⚪ Exhausted'):st==='expired'?LB('🔴 মেয়াদ শেষ','🔴 Expired'):LB('🚫 বাতিল','🚫 Void');
    return '<tr'+(st==='void'||st==='expired'?' style="opacity:.6"':'')+'><td><strong>'+esc(g.code)+'</strong><br><small>'+
      esc(g.buyer||'—')+(g.recipient?' → '+esc(g.recipient):'')+(g.phone?' · '+esc(g.phone):'')+
      (g.sourceInvoice?'<br>Return: '+esc(g.sourceInvoice):'')+(g.note?'<br>'+esc(g.note):'')+'</small></td>'+
      '<td>'+money(g.amount)+'</td><td><b>'+money(g.balance)+'</b></td><td>'+stHtml+'<br><small>'+LB('মেয়াদ: ','expires: ')+esc(g.expiryDate)+'</small></td>'+
      '<td>'+esc(g.method)+(g.txnId?'<br><small>'+esc(g.txnId)+'</small>':'')+'</td>'+
      '<td><button class="mini-btn" type="button" data-gift-print="'+esc(g.code)+'">'+LB('🖨 ছাপুন','🖨 Print')+'</button> '+
      ((st==='active'||st==='partial'||st==='expired')?'<button class="mini-btn" type="button" data-gift-void="'+esc(g.code)+'">Void (PIN)</button>':'')+'</td></tr>';}).join('');
  box.innerHTML='<p>চালু কার্ডে মোট দায় <b>'+money(sum.outstanding)+'</b> ('+(sum.active+sum.partial)+'টি কার্ড)'+
    ' · মোট ইস্যু '+money(sum.issued)+' · ব্যবহৃত '+money(sum.redeemed)+
    (sum.expiring30?' · ⚠️ ৩০ দিনে মেয়াদ শেষ: '+sum.expiring30+'টি ('+money(sum.expiring30Amount)+') — কাস্টমারকে মনে করিয়ে দিন':'')+
    (sum.expiredBalance?' · মেয়াদ-শেষ অব্যবহৃত '+money(sum.expiredBalance):'')+
    (sum.voidedBalance?' · বাতিল '+money(sum.voidedBalance):'')+'</p>'+
    (rows?'<div class="table-wrap"><table class="table dense"><tr><th>কার্ড / Code</th><th>পরিমাণ</th><th>বাকি</th><th>অবস্থা</th><th>মাধ্যম</th><th></th></tr>'+rows+'</table></div>'
      :'<p class="muted">কোনো গিফট কার্ড নেই — উপরে প্রথম কার্ডটি ইস্যু করুন (ঈদ/জন্মদিনের উপহার, অগ্রিম টাকা, ফেরতের স্টোর ক্রেডিট)।</p>');
  box.querySelectorAll('[data-gift-print]').forEach(function(b){b.onclick=function(){
    var g=findGiftCard(state.giftCards,b.dataset.giftPrint);if(g)printGiftCard(g);};});
  box.querySelectorAll('[data-gift-void]').forEach(function(b){b.onclick=function(){
    var g=findGiftCard(state.giftCards,b.dataset.giftVoid);if(!g)return;
    var reason=window.prompt('Void-এর কারণ লিখুন — '+g.code+' বাকি '+money(g.balance)+'\n(নগদ ফেরত দিলে পেটি ক্যাশ out-এও লিখুন)');
    if(reason===null)return;
    var r=voidGiftCard(g,reason,new Date().toISOString());
    if(!r.ok){toast(r.errors.join('; '));return;}
    if(!requirePin('void gift card '+g.code+' '+money(g.balance)))return;
    var idx=state.giftCards.findIndex(function(x){return x.code===g.code;});
    state.giftCards[idx]=r.card;
    emitEvent('GIFT_CARD_VOIDED',g.code,{code:g.code,balance:g.balance,reason:r.card.voidReason});
    audit('gift_void',g.code+' '+money(g.balance)+' — '+r.card.voidReason);
    save();renderGiftCards();toast('Void হয়েছে: '+g.code);};});
}
function printGiftCard(g){
  var s=state.settings;
  var html='<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><title>'+esc(g.code)+'</title><style>'+
    '@page{size:80mm auto;margin:4mm}body{font-family:"Hind Siliguri",Inter,sans-serif;color:#111;font-size:12px;width:72mm;text-align:center}'+
    '.code{font-size:16px;font-weight:700;letter-spacing:1px;border:2px dashed #111;padding:8px;margin:10px 0}'+
    '.amt{font-size:22px;font-weight:800}</style></head><body>'+
    logoImgHtml(s.logo,'',s.shopName)+
    '<h2 style="margin:4px 0">🎁 গিফট কার্ড / Gift Card</h2><div>'+esc(s.shopName)+' · '+esc(s.address)+'</div>'+
    '<div class="amt">'+money(g.balance)+'</div><div class="code">'+esc(g.code)+'</div>'+
    (g.recipient?'<div>কার জন্য: '+esc(g.recipient)+'</div>':'')+
    '<div>মেয়াদ: '+esc(g.expiryDate)+' পর্যন্ত</div>'+
    '<p style="font-size:10px">কেনাকাটার সময় এই code-টি কাউন্টারে বলুন। আংশিক ব্যবহার করা যাবে, বাকি টাকা কার্ডেই থাকবে। নগদ ফেরত দেওয়া হয় না। কার্ড হারালে code ছাড়া balance পাওয়া যাবে না।</p>'+
    '<script>window.onload=function(){window.print();}<\/script></body></html>';
  var w=window.open('','_blank');if(!w){toast('Popup blocked — allow popups to print');return;}
  w.document.write(html);w.document.close();
  audit('gift_printed',g.code+' '+money(g.balance));save();
}

/* customer / supplier statement print + CSV (read-only, audit only) */
function downloadTextFile(name,text){
  var blob=new Blob([text],{type:'text/csv;charset=utf-8'});
  var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;
  document.body.appendChild(a);a.click();a.remove();
  setTimeout(function(){URL.revokeObjectURL(a.href);},4000);
}
function printStatement(stmt){
  if(!stmt||!stmt.ok){toast('Statement তৈরি হয়নি');return;}
  var s=state.settings,isCust=stmt.kind==='customer';
  var rows=stmt.entries.map(function(e){
    return '<tr><td>'+esc(e.date)+'</td><td>'+esc(pickName(e.label))+(e.ref?'<br><small>'+esc(e.ref)+'</small>':'')+
      (e.method?'<br><small>'+esc(e.method)+'</small>':'')+(e.info?'<br><small>'+money(e.info)+'</small>':'')+
      '</td><td>'+(e.debit?money(e.debit):'')+'</td><td>'+(e.credit?money(e.credit):'')+
      '</td><td>'+money(e.balance)+'</td></tr>';}).join('');
  var html='<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><title>Statement — '+esc(stmt.partyName)+'</title><style>'+
    '@page{size:A4;margin:14mm}body{font-family:"Hind Siliguri",Inter,sans-serif;color:#111;font-size:13px}'+
    'h1{font-size:20px;margin:0;text-align:center}.c{text-align:center}table{width:100%;border-collapse:collapse;margin:12px 0}'+
    'th,td{border-bottom:1px solid #999;padding:5px;text-align:left;vertical-align:top}td:nth-child(n+3),th:nth-child(n+3){text-align:right}'+
    '.tot{text-align:right}.sig{margin-top:48px;display:flex;justify-content:space-between}.line{border-top:1px solid #111;padding-top:4px;width:40%}'+
    '.shop-logo-print{display:block;margin:0 auto 6px;max-width:170px;max-height:90px;object-fit:contain}</style></head><body>'+
    logoImgHtml(s.logo,'shop-logo-print',s.shopName)+
    '<h1>'+esc(s.shopName)+' / '+esc(s.shopNameEn)+'</h1><div class="c">'+esc(s.address)+'</div>'+
    '<h2 class="c">'+(isCust?'কাস্টমার বাকি বিবরণী / Customer Statement':'সাপ্লায়ার হিসাব বিবরণী / Supplier Statement')+'</h2>'+
    '<div><strong>'+esc(stmt.partyName)+'</strong>'+(stmt.phone?' · '+esc(stmt.phone):'')+
    '<br>সময়কাল / Period: '+esc(stmt.from||'শুরু থেকে')+' → '+esc(stmt.to||'আজ')+
    (isCust?'<br>বাকির সীমা / Limit: '+money(stmt.limit)+' · ⭐ '+stmt.points+' pts':'')+'</div>'+
    '<table><tr><th>তারিখ / Date</th><th>বিবরণ / Detail</th><th>বাকি বাড়ল / Debit</th><th>পরিশোধ / Credit</th><th>বাকি রইল / Balance</th></tr>'+
    '<tr><td></td><td><strong>আগের বাকি / Opening balance</strong></td><td></td><td></td><td><strong>'+money(stmt.opening)+'</strong></td></tr>'+
    (rows||'<tr><td colspan="5">এই সময়ে কোনো লেনদেন নেই / No transactions in this period</td></tr>')+'</table>'+
    '<div class="tot">মোট বাকি বাড়ল: '+money(stmt.totalDebit)+'<br>মোট পরিশোধ: '+money(stmt.totalCredit)+
    (isCust&&stmt.sales?'<br>এই সময়ে কেনাকাটা: '+stmt.sales.invoices+' invoice · '+money(stmt.sales.total)+
      ' (নগদ/অন্যান্য '+money(stmt.sales.paid)+' · বাকি '+money(stmt.sales.baki)+')':'')+
    '<br><strong>মোট বাকি / Closing balance: '+money(stmt.closing)+'</strong>'+
    (!isCust&&stmt.creditBalance>0?'<br>🎟 Supplier credit জমা: '+money(stmt.creditBalance)+' (পরের ক্রয়ে due থেকে আগে কাটবে)':'')+
    '<br>কথায়: '+esc(amountInWordsBn(stmt.closing))+'</div>'+
    '<div class="sig"><div class="line">'+(isCust?'কাস্টমারের স্বাক্ষর / Customer signature':'সাপ্লায়ারের স্বাক্ষর / Supplier signature')+
    '</div><div class="line">দোকানের পক্ষে / For the shop</div></div>'+
    '<script>window.onload=function(){window.print();}<\/script></body></html>';
  var w=window.open('','_blank');if(!w){toast('Popup blocked — allow popups to print');return;}
  w.document.write(html);w.document.close();
  audit('statement_printed',stmt.kind+' '+stmt.partyName+' closing '+money(stmt.closing));save();
}
function customerStatementFromUi(id){
  var c=state.customers.find(function(x){return x.id===id;});
  var fromEl=$('stmt-from'),toEl=$('stmt-to');
  return buildCustomerStatement(c,state.sales,fromEl?fromEl.value:'',toEl?toEl.value:'');
}
function supplierStatementFromUi(id){
  var x=state.suppliers.find(function(y){return y.id===id;});
  var fromEl=$('sup-stmt-from'),toEl=$('sup-stmt-to');
  return buildSupplierStatement(x,state.purchases,state.supplierPayments,
    fromEl?fromEl.value:'',toEl?toEl.value:'',state.purchaseReturns);
}

/* cash drawer */
function todayDrawer(){
  var today=new Date().toISOString().slice(0,10);
  var cashSales=state.sales.filter(function(s){return s.date===today;}).reduce(function(a,s){
    return a+s.payments.filter(function(x){return x.method==='cash';}).reduce(function(y,x){return y+x.amount;},0);},0);
  var cashRefunds=state.returns.filter(function(r){return r.date===today&&r.method==='cash';})
    .reduce(function(a,r){return a+(r.refundTotal||0);},0);
  var bakiCash=0; state.customers.forEach(function(c){(c.ledger||[]).forEach(function(l){
    if(l.date===today&&l.type==='payment'&&(!l.method||l.method==='cash'))bakiCash+=Number(l.amount)||0;});});
  var movements=state.cashMovements.filter(function(m){return m.date===today;});
  var cashExpenses=(state.expenses||[]).filter(function(x){return x.date===today&&!x.voided&&x.method==='cash';})
    .reduce(function(a,x){return a+(Number(x.amount)||0);},0);
  var giftCash=(state.giftCards||[]).filter(function(g){return g.issuedDate===today&&g.method==='cash';})
    .reduce(function(a,g){return a+(Number(g.amount)||0);},0);
  var prtCash=(state.purchaseReturns||[]).filter(function(r){return r.date===today&&r.settlement==='cash';})
    .reduce(function(a,r){return a+(Number(r.refundAmount)||0);},0);
  return drawerExpected({float:state.shift.float,cashSales:cashSales,cashRefunds:cashRefunds,
    bakiCash:bakiCash,movements:movements,cashExpenses:cashExpenses,giftCash:giftCash,
    purchaseReturnCash:prtCash});
}
function renderCashMovements(){
  var el=$('cash-movements'); if(!el)return;
  var d=todayDrawer();
  var rows=state.cashMovements.slice(0,10).map(function(m){
    return '<div><small>'+esc(m.date)+'</small> <b>'+(m.type==='in'?'＋ In':'－ Out')+'</b> '+money(m.amount)+' — '+esc(m.reason)+'</div>';}).join('');
  el.innerHTML='<p>Expected cash in drawer now: <b>'+money(d.expected)+'</b> <small>(float '+money(d.float)+
    ' + cash sales '+money(d.cashSales)+' − cash refunds '+money(d.cashRefunds)+' + baki cash '+money(d.bakiCash)+
    ' + petty in '+money(d.pettyIn)+' − petty out '+money(d.pettyOut)+' − cash expenses '+money(d.cashExpenses)+' + gift card cash '+money(d.giftCash)+(d.purchaseReturnCash?' + supplier return cash '+money(d.purchaseReturnCash):'')+')</small></p>'+
    (rows?'<div class="audit">'+rows+'</div>':'<p class="muted">No petty-cash movements yet — rickshaw fare, bank deposit, change top-up এখানে লিখুন।</p>');
}

/* expenses */
function renderExpenses(){
  var box=$('expense-body'); if(!box)return;
  var today=new Date().toISOString().slice(0,10),month=today.slice(0,7);
  var sum=summarizeExpenses(state.expenses,month+'-01',month+'-31',state.settings.expenseBudgets);
  var gross=state.sales.filter(function(x){return String(x.date||'').slice(0,7)===month;})
    .reduce(function(a,x){return a+(Number(x.profit)||0);},0);
  var due=recurringDue(state.recurringExpenses,state.expenses,month,today);
  function head(ico,title,purpose){return '<div class="exp-head"><span class="exp-ico">'+ico+'</span><div><h4>'+title+'</h4><p>'+purpose+'</p></div></div>';}
  var dueHtml=due.length?'<div class="table-wrap"><table class="table dense"><tr><th>'+LB('প্রতি মাসের বিল','Monthly bill')+'</th><th>'+LB('তারিখ','Due date')+'</th><th>'+LB('পরিমাণ','Amount')+'</th><th>'+LB('অবস্থা','Status')+'</th><th></th></tr>'+
    due.map(function(d){var st=d.status==='paid'?LB('✅ দেওয়া হয়েছে','✅ Paid')+' ('+esc(d.paidExpenseId)+')':
      d.status==='overdue'?LB('🔴 বাকি — তারিখ পেরিয়েছে','🔴 Overdue — date passed'):d.status==='due'?LB('🟠 আজই দিতে হবে','🟠 Due today'):LB('⏳ আসছে','⏳ Upcoming');
      return '<tr><td>'+esc(expenseHeadLabelLang(d.template.head,state.lang))+' · '+esc(pickName(d.template.payee))+'</td><td>'+esc(d.dueDate)+'</td><td>'+money(d.template.amount)+'</td><td>'+st+'</td><td>'+
      (d.status==='paid'?'':'<button class="mini-btn" type="button" data-exp-pay="'+esc(d.template.id)+'">'+LB('এখন দিন','Pay now')+'</button>')+'</td></tr>';}).join('')+'</table></div>'
    :'<p class="muted">'+LB('কোনো প্রতি মাসের বিল নেই — নিচের হলুদ ঘরে ভাড়া/বেতন যোগ করুন, প্রতি মাসে মনে করিয়ে দেবে।','No monthly bills yet — add rent or salary in the amber box below and it will remind you every month.')+'</p>';
  var headRows=sum.byHead.length?'<div class="table-wrap"><table class="table dense"><tr><th>'+LB('খাত','Head')+'</th><th>'+LB('এই মাসে খরচ','Spent this month')+'</th><th>'+LB('বাজেট','Budget')+'</th><th>'+LB('বাকি','Remaining')+'</th></tr>'+
    sum.byHead.map(function(r){return '<tr><td>'+esc(expenseHeadLabelLang(r.head,state.lang))+' ('+r.count+')</td><td><b>'+money(r.total)+'</b></td><td>'+
      (r.budget?money(r.budget):'—')+'</td><td>'+(r.budget?(r.overBudget?LB('🔴 বাজেটের বেশি ','🔴 Over budget by ')+money(-r.remaining):money(r.remaining)+' ('+r.usedPct+'% '+LB('ব্যবহৃত','used')+')'):'—')+'</td></tr>';}).join('')+'</table></div>'
    :'<p class="muted">'+LB('এই মাসে এখনো কোনো খরচ লেখা হয়নি।','No expenses recorded this month yet.')+'</p>';
  var list=(state.expenses||[]).slice(0,20);
  var listHtml=list.length?'<div class="table-wrap"><table class="table dense"><tr><th>'+LB('ভাউচার','Voucher')+'</th><th>'+LB('তারিখ','Date')+'</th><th>'+LB('খাত','Head')+'</th><th>'+LB('কাকে দেওয়া','Payee')+'</th><th>'+LB('মাধ্যম','Method')+'</th><th>'+LB('পরিমাণ','Amount')+'</th><th></th></tr>'+
    list.map(function(x,i){return '<tr'+(x.voided?' style="opacity:.55"':'')+'><td>'+esc(x.id)+'</td><td>'+esc(x.date)+'</td><td>'+esc(expenseHeadLabelLang(x.head,state.lang))+(x.note?' · '+esc(x.note):'')+'</td><td>'+esc(pickName(x.payee))+'</td><td>'+esc(x.method)+(x.txnId?' · '+esc(x.txnId):'')+'</td><td>'+money(x.amount)+(x.voided?' ('+LB('বাতিল','void')+': '+esc(x.voidReason)+')':'')+'</td><td>'+
      (x.voided?'':'<button class="mini-btn" type="button" data-exp-void="'+i+'">'+LB('বাতিল করুন','Void')+'</button>')+'</td></tr>';}).join('')+'</table></div>'
    :'<p class="muted">'+LB('কোনো খরচের ভাউচার নেই — উপরের সবুজ ঘরে প্রথমটা লিখুন।','No expense vouchers yet — write the first one in the green box above.')+'</p>';
  box.innerHTML=
    '<section class="exp-sec exp-summary">'+head('📊',LB('এই মাসের সারাংশ','This month at a glance'),
      LB('এই মাসে মোট কত খরচ হলো আর লাভ থেকে কত থাকল — এক নজরে।','Total spent this month and what remains after expenses — at a glance.'))+
    '<div class="exp-cards">'+
    '<div class="exp-card"><small>'+LB('এই মাসে মোট খরচ','Total expenses this month')+'</small><b>'+money(sum.total)+'</b></div>'+
    '<div class="exp-card"><small>'+LB('ভাউচার সংখ্যা','Vouchers')+'</small><b>'+sum.count+(sum.voidedCount?' <small>('+LB('বাতিল','void')+' '+sum.voidedCount+' · '+money(sum.voidedTotal)+')</small>':'')+'</b></div>'+
    '<div class="exp-card"><small>'+LB('এই মাসের মোট লাভ (আনুমানিক)','Gross profit this month (est.)')+'</small><b>'+money(gross)+'</b></div>'+
    '<div class="exp-card"><small>'+LB('খরচ বাদে থাকল','Left after expenses')+'</small><b>'+money(round2(gross-sum.total))+'</b></div>'+
    '</div></section>'+
    '<section class="exp-sec exp-budget">'+head('🎯',LB('খাত অনুযায়ী খরচ ও বাজেট','Spending and budget by head'),
      LB('কোন খাতে কত গেল, বাজেটের কতটা ব্যবহৃত হলো আর কত বাকি। বাজেট বসাতে নিচের বেগুনি ঘর খুলুন।','How much went to each head, how much of the budget is used and how much remains. Open the purple box below to set budgets.'))+headRows+'</section>'+
    '<section class="exp-sec exp-recurring">'+head('🔁',LB('প্রতি মাসের বিল — এই মাসে যা দিতে হবে','Monthly bills due this month')+' · '+month,
      LB('ভাড়া/বেতনের মতো নিয়মিত বিলের অবস্থা: দেওয়া হয়েছে, আজ দিতে হবে, নাকি তারিখ পেরিয়েছে। "এখন দিন" চাপলে উপরের সবুজ ফর্মে বসে যাবে।','Status of regular bills like rent and salary: paid, due today, or overdue. Tap "Pay now" to fill the green form above.'))+dueHtml+'</section>'+
    '<section class="exp-sec exp-list">'+head('🧾',LB('সাম্প্রতিক খরচের তালিকা','Recent expenses'),
      LB('শেষ ২০টি খরচের ভাউচার। ভুল হলে "বাতিল করুন" — কারণ ও ম্যানেজার PIN লাগবে, রেকর্ড থেকে যাবে।','The last 20 expense vouchers. Use "Void" for mistakes — a reason and manager PIN are required, and the record stays.'))+listHtml+'</section>';
  box.querySelectorAll('[data-exp-void]').forEach(function(b){b.onclick=function(){
    var x=state.expenses[+b.dataset.expVoid]; if(!x)return;
    var reason=window.prompt(LB('বাতিলের কারণ লিখুন','Write the void reason')+' — '+x.id+' '+money(x.amount));
    if(reason===null)return;
    var r=voidExpense(x,reason,new Date().toISOString());
    if(!r.ok){toast(r.errors.join('; '));return;}
    if(!requirePin('void expense '+x.id+' '+money(x.amount)))return;
    if(!guardClosedDate(x.date,'void expense '+x.id,{pinAlready:true}))return;
    state.expenses[+b.dataset.expVoid]=r.expense;
    emitEvent('EXPENSE_VOIDED',x.id,{id:x.id,amount:x.amount,head:x.head,reason:r.expense.voidReason});
    audit('expense_void',x.id+' '+money(x.amount)+' — '+r.expense.voidReason);
    save();renderReports();toast(LB('বাতিল হয়েছে: ','Voided: ')+x.id+LB(' — হিসাব থেকে বাদ, রেকর্ড থাকল',' — removed from totals, record kept'));};});
  box.querySelectorAll('[data-exp-pay]').forEach(function(b){b.onclick=function(){
    var t=(state.recurringExpenses||[]).find(function(x){return x.id===b.dataset.expPay;}); if(!t)return;
    $('exp-head').value=t.head;$('exp-payee').value=t.payee;$('exp-amount').value=t.amount;
    $('exp-recurring-id').value=t.id;$('exp-date').value=today;
    toast(LB('সবুজ ফর্মে বসেছে — মাধ্যম বেছে "খরচ লিখুন" চাপুন','Filled into the green form — choose the method and tap "Save expense"'));$('exp-amount').focus();
    var f=$('expense-form'); if(f&&f.scrollIntoView)f.scrollIntoView({behavior:'smooth',block:'center'});};});
}

/* day-end closing */

function lockStatusHtml(){
  var last=latestClosedDate(state.dayClosings);
  var pend=pendingReclose(state.dayClosings,state.lockOverrides);
  var html='<p>🔒 <b>বন্ধ তারিখের তালা / Period lock:</b> '+(last.date?
    ('<b>'+esc(last.date)+'</b> পর্যন্ত বন্ধ ('+esc(last.closingId)+') — ওই তারিখ বা আগের তারিখে বিক্রি/ফেরত/খরচ/বাকি/কেনাকাটা বসাতে manager PIN + কারণ লাগবে, তারপর re-close করতে হবে। Quotation-এ তালা নেই।')
    :'এখনো কোনো দিন বন্ধ হয়নি — প্রথম দিন বন্ধ করলেই তালা চালু হবে।')+'</p>';
  if(pend.length)html+='<p><b>🔴 Re-close বাকি:</b> '+pend.map(function(x){
    return esc(x.date)+' ('+x.overrides+'টি override: '+esc(x.actions.join(', '))+')';}).join(' · ')+
    ' — উপরে সেই তারিখ বেছে আবার দিন বন্ধ করুন।</p>';
  if((state.lockOverrides||[]).length)html+='<h4>🔓 Override ইতিহাস / Closed-date overrides</h4>'+
    '<div class="table-wrap"><table class="table dense"><tr><th>তারিখ</th><th>কাজ</th><th>কারণ</th><th>কে</th><th>কখন</th></tr>'+
    state.lockOverrides.slice(0,10).map(function(o){return '<tr><td>'+esc(o.date)+
      '<br><small>'+esc(o.closingId)+'</small></td><td>'+esc(o.action)+'</td><td>'+
      esc(o.reason)+'</td><td>'+esc(o.by||'—')+'</td><td><small>'+
      esc(String(o.at||'').slice(0,16).replace('T',' '))+'</small></td></tr>';}).join('')+
    '</table></div><p><button class="mini-btn" type="button" id="lock-csv">⬇ Override CSV</button></p>';
  return html;
}
function collectDenominations(){
  var out={};
  document.querySelectorAll('.denom-count').forEach(function(el){
    if(el.value!=='')out[el.getAttribute('data-denom')]=el.value;});
  return out;}
function updateDenomTotal(){
  var r=denominationCount(collectDenominations());
  document.querySelectorAll('.denom-count').forEach(function(el){
    var d=Number(el.getAttribute('data-denom')),n=Number(el.value)||0;
    var sub=el.parentNode.querySelector('.denom-sub');
    if(sub)sub.textContent=n>0?'= '+money(d*n):'';});
  var box=$('denom-total');
  if(box)box.innerHTML=r.hasAny?
    'নোট মোট <b>'+money(r.total)+'</b> · '+r.pieces+'টি নোট/কয়েন'+
    (r.ok?'':' · 🔴 '+esc(r.errors[0]))
    :'নোট অনুযায়ী সংখ্যা বসালে মোট নিজে গোনা নগদে বসবে।';
  if(r.hasAny&&r.ok&&$('dayend-counted'))$('dayend-counted').value=r.total;
  renderDayEnd();}
function renderDayEnd(){
  var box=$('dayend-body'); if(!box)return;
  var dateEl=$('dayend-date'),today=new Date().toISOString().slice(0,10);
  if(dateEl&&!dateEl.value)dateEl.value=today;
  var date=dateEl?dateEl.value:today;
  var check=dayEndChecklist(state,date,Date.now()),s=check.summary;
  var countedEl=$('dayend-counted');
  var counted=countedEl&&countedEl.value!==''?Number(countedEl.value):null;
  var variance=counted==null?null:round2(counted-s.drawer.expected);
  var icon={ok:'✅',warn:'🟠',block:'🔴'};
  box.innerHTML='<p>'+LB('আজকের হিসাব','Today’s accounts')+' ('+esc(date)+'): '+LB('বিক্রি','Sales')+' <b>'+money(s.salesTotal)+'</b> ('+
    s.invoices+' invoice · '+LB('লাভ আনু.','profit est.')+' '+money(s.grossProfit)+') · '+LB('ফেরত','Returns')+' −'+money(s.refunds)+
    ' · '+LB('বাকি দেওয়া','Baki given')+' '+money(s.bakiGiven)+' · '+LB('বাকি আদায়','Baki collected')+' '+money(s.bakiCollected)+
    ' · '+LB('খরচ','Expenses')+' −'+money(s.expenses)+' · '+LB('টাকা ঢুকেছে','Money in')+' '+money(s.moneyIn)+
    ' · '+LB('বেরিয়েছে','Money out')+' '+money(s.moneyOut)+' · <b>'+LB('নিট','Net')+' '+money(s.net)+'</b></p>'+
    '<p>'+LB('ড্রয়ারে থাকার কথা','Expected in drawer')+' <b>'+money(s.drawer.expected)+'</b> <small>(float '+money(s.drawer.float)+
    ' + '+LB('নগদ বিক্রি','cash sales')+' '+money(s.drawer.cashSales)+' − '+LB('নগদ ফেরত','cash refunds')+' '+money(s.drawer.cashRefunds)+
    ' + '+LB('বাকি নগদ','baki cash')+' '+money(s.drawer.bakiCash)+' + '+LB('পেটি','petty')+' '+money(s.drawer.pettyIn)+
    '/−'+money(s.drawer.pettyOut)+' − '+LB('নগদ খরচ','cash expenses')+' '+money(s.drawer.cashExpenses)+
    ' + '+LB('গিফট নগদ','gift card cash')+' '+money(s.drawer.giftCash)+')</small>'+
    (variance==null?LB(' — ড্রয়ার গুনে উপরে পরিমাণ বসান',' — count the drawer and enter the amount above'):
      ' · '+LB('গুনেছেন','Counted')+' <b>'+money(counted)+'</b> · '+LB('গরমিল','Variance')+' <b>'+(variance>0?'+':'')+money(variance)+'</b>'+
      (Math.abs(variance)>500?LB(' 🔴 ৳500-এর বেশি — note + manager PIN লাগবে',' 🔴 Over ৳500 — note + manager PIN required'):
        variance!==0?' 🟠':LB(' ✅ মিলেছে',' ✅ Matched')))+'</p>'+
    lockStatusHtml()+
    (check.blockers.length?'<p><b>🔴 '+check.blockers.length+LB('টি blocker',' blocker(s)')+'</b>'+LB(' — ঠিক না করে (বা override + PIN ছাড়া) দিন বন্ধ হবে না।',' — the day cannot close until fixed (or override + PIN).')+'</p>':'')+
    '<div class="table-wrap"><table class="table dense"><tr><th></th><th>'+LB('পরীক্ষা','Check')+'</th><th>'+LB('অবস্থা','Status')+'</th><th>'+LB('কোথায় ঠিক করবেন','Where to fix')+'</th></tr>'+
    check.items.map(function(i){return '<tr><td>'+icon[i.level]+'</td><td><b>'+esc(state.lang==='en'?i.labelEn:i.labelBn)+'</b></td><td>'+
      esc(state.lang==='en'?i.detailEn:i.detail)+'</td><td>'+esc(i.action)+'</td></tr>';}).join('')+'</table></div>'+
    ((state.dayClosings||[]).length?'<h4>'+LB('আগের বন্ধ','Past closings')+'</h4><div class="table-wrap"><table class="table dense"><tr><th>ID</th><th>'+LB('তারিখ','Date')+'</th><th>'+LB('বিক্রি','Sales')+'</th><th>'+LB('থাকার কথা','Expected')+'</th><th>'+LB('গোনা','Counted')+'</th><th>'+LB('গরমিল','Variance')+'</th><th>'+LB('কে বন্ধ করেছেন','Closed by')+'</th><th>Note</th></tr>'+
      state.dayClosings.slice(0,10).map(function(r){return '<tr><td>'+esc(r.id)+
        (r.supersedes?'<br><small>supersedes '+esc(r.supersedes)+'</small>':'')+'</td><td>'+esc(r.date)+
        '</td><td>'+money(r.summary?r.summary.salesTotal:0)+'</td><td>'+money(r.expectedCash)+
        '</td><td>'+money(r.countedCash)+((r.denominations||[]).length?'<br><small>'+esc(denominationText(r.denominations))+'</small>':'')+'</td><td>'+(r.variance>0?'+':'')+money(r.variance)+
        '</td><td>'+esc(r.closedBy||'—')+'<br><small>'+esc(String(r.closedAt||'').slice(0,16).replace('T',' '))+
        '</small></td><td>'+esc(r.note||'—')+
        ((r.overriddenBlockers||[]).length?'<br><small>override: '+esc(r.overriddenBlockers.join(', '))+'</small>':'')+
        '</td></tr>';}).join('')+'</table></div>'
      :'<p class="muted">'+LB('এখনো কোনো দিন বন্ধ করা হয়নি — আজ রাতে প্রথমটা করুন, প্রতিদিনের অভ্যাস হলে টাকার গরমিল লুকাতে পারবে না।','No day closed yet — do the first one tonight; a daily habit leaves nowhere for cash differences to hide.')+'</p>');
  var lc=$('lock-csv'); if(lc)lc.onclick=function(){
    downloadTextFile('lock-overrides.csv',lockOverridesCsv(state.lockOverrides));
    audit('lock_override_csv',(state.lockOverrides||[]).length+' overrides');save();
    toast('CSV download হয়েছে: lock-overrides.csv');};
}
function closeDayFromUi(){
  var date=$('dayend-date')?$('dayend-date').value:'';
  var input={date:date,countedCash:$('dayend-counted')?$('dayend-counted').value:'',
    note:$('dayend-note')?$('dayend-note').value:'',
    acknowledgeWarnings:!!($('dayend-ack')&&$('dayend-ack').checked),
    overrideBlockers:!!($('dayend-override')&&$('dayend-override').checked),
    denominations:collectDenominations(),
    branchId:state.settings.branchId,seq:(state.closingSeq||0)+1,nowMs:Date.now(),
    by:currentUser?currentUser.name+' ('+currentUser.role+')':''};
  var r=makeDayEndClosing(state,input);
  if(!r.ok){toast(r.errors.join(' · '));renderDayEnd();return;}
  if(r.requiresPin&&!requirePin('day-end closing '+r.record.id+' ('+
      r.record.pinReasons.join(', ')+')'))return;
  state.closingSeq=(state.closingSeq||0)+1;
  state.dayClosings.unshift(r.record);
  if(state.shift&&state.shift.open)state.shift={open:false,float:0,openedAt:null};
  emitEvent('DAY_CLOSED',r.record.id,r.record);
  audit('day_closed',r.record.id+' '+r.record.date+' sales '+money(r.record.summary.salesTotal)+
    ' expected '+money(r.record.expectedCash)+' counted '+money(r.record.countedCash)+
    ' variance '+money(r.record.variance)+
    ((r.record.denominations||[]).length?' notes '+denominationText(r.record.denominations):'')+
    (r.record.overriddenBlockers.length?' override '+r.record.overriddenBlockers.join(','):''));
  save();renderReports();renderSettings();takeSnapshot(true,'day-end');
  toast('🌙 দিন বন্ধ হয়েছে: '+r.record.id+' — এখন Settings থেকে backup export করে রাখুন');
}

/* reports */
function renderCheques(){
  var box=$('chq-body');if(!box)return;
  var today=new Date().toISOString().slice(0,10);
  ['chq-issue','chq-date'].forEach(function(id){var el=$(id);if(el&&!el.value)el.value=today;});
  var list=(state.cheques||[]).slice().sort(function(a,b){
    var pa=a.status==='pending'?0:1,pb=b.status==='pending'?0:1;
    return pa-pb||String(a.chequeDate).localeCompare(String(b.chequeDate));});
  var s=summarizeCheques(state.cheques,today);
  var chips='<div class="abc-chips chq-chips">'+
    '<span class="chip chip-on">⬇ '+LB('পাবো','To receive')+' (pending) '+money(s.pendingIn)+' · '+s.pendingInCount+LB('টি','')+'</span>'+
    '<span class="chip">⬆ '+LB('দেবো','To pay')+' (pending) '+money(s.pendingOut)+' · '+s.pendingOutCount+LB('টি','')+'</span>'+
    (s.dueSoon?'<span class="chip chip-amber">⏰ '+LB('৭ দিনে due ','due in 7 days ')+s.dueSoon+LB('টি','')+' · '+money(s.dueSoonAmount)+'</span>':'')+
    (s.overdue?'<span class="chip chip-off">🔴 '+LB('মেয়াদ পেরিয়েছে ','overdue ')+s.overdue+LB('টি','')+' · '+money(s.overdueAmount)+'</span>':'')+
    (s.bounced?'<span class="chip chip-off">↩️ '+LB('বাউন্স ','bounced ')+s.bounced+LB('টি','')+' · '+money(s.bouncedAmount)+'</span>':'')+
    '</div>';
  if(!list.length){box.innerHTML=chips+'<p class="muted chq-empty">'+LB('🏦 এখনো কোনো চেক লেখা হয়নি — কাস্টমারের কাছ থেকে বাকির বিপরীতে বা সাপ্লায়ারকে দেওয়া post-dated চেক উপরে লিখুন, তারিখ এলেই এখানে সতর্কতা দেখাবে।','🏦 No cheques written yet — record post-dated cheques received against baki or given to suppliers above; warnings appear here as dates approach.')+'</p>';return;}
  var labels={'pending':LB('⏳ অপেক্ষমাণ','⏳ Pending'),'due-soon':LB('⏰ শীঘ্রই due','⏰ Due soon'),'due-today':LB('📅 আজ due','📅 Due today'),
    'overdue':LB('🔴 মেয়াদ পেরিয়েছে','🔴 Overdue'),'cleared':LB('✅ ক্লিয়ার','✅ Cleared'),'bounced':LB('↩️ বাউন্স','↩️ Bounced'),'cancelled':LB('🚫 বাতিল','🚫 Cancelled')};
  box.innerHTML=chips+'<div class="table-wrap"><table class="table dense chq-table"><thead><tr>'+
    '<th>'+LB('চেকের তারিখ','Cheque date')+'</th><th>'+LB('দিক','Direction')+'</th><th>'+LB('কার','Party')+'</th><th>'+LB('ব্যাংক · নম্বর','Bank · number')+'</th>'+
    '<th class="num">'+LB('পরিমাণ','Amount')+'</th><th>'+LB('অবস্থা','Status')+'</th><th>'+LB('কাজ','Action')+'</th></tr></thead><tbody>'+
    list.slice(0,50).map(function(c){var st=chequeDueState(c,today);
      var cls=st==='overdue'||st==='bounced'?'chq-bad':(st==='due-soon'||st==='due-today'?'chq-soon':'');
      var chipCls=st==='cleared'?'chip-on':(st==='overdue'||st==='bounced'||st==='cancelled'?'chip-off':
        (st==='due-soon'||st==='due-today'?'chip-amber':''));
      return '<tr class="'+cls+'"><td>'+esc(c.chequeDate)+'<br><small>'+esc(c.id)+
        ' · '+LB('ইস্যু ','issued ')+esc(c.issueDate)+'</small></td>'+
        '<td>'+(c.direction==='out'?LB('⬆ দিয়েছি','⬆ Given'):LB('⬇ পেয়েছি','⬇ Received'))+'</td>'+
        '<td>'+esc(c.party)+(c.note?'<br><small>'+esc(c.note)+'</small>':'')+'</td>'+
        '<td>'+esc(c.bank)+'<br><small>'+esc(c.chequeNo)+'</small></td>'+
        '<td class="num"><b>'+money(c.amount)+'</b></td>'+
        '<td><span class="chip '+chipCls+'">'+labels[st]+'</span>'+
        (c.settledDate?'<br><small>'+esc(c.settledDate)+'</small>':'')+
        (c.bounceReason?'<br><small>'+esc(c.bounceReason)+'</small>':'')+'</td>'+
        '<td>'+(c.status==='pending'?
          '<button class="mini-btn" type="button" data-chq-clear="'+esc(c.id)+'">'+LB('✅ ক্লিয়ার','✅ Clear')+'</button> '+
          '<button class="mini-btn" type="button" data-chq-bounce="'+esc(c.id)+'">'+LB('↩️ বাউন্স','↩️ Bounce')+'</button> '+
          '<button class="mini-btn" type="button" data-chq-cancel="'+esc(c.id)+'">'+LB('বাতিল','Cancel')+'</button>':'—')+
        '</td></tr>';}).join('')+'</tbody></table></div>'+
    (list.length>50?'<p class="muted">'+LB('প্রথম ৫০টি দেখানো হচ্ছে — পুরোটা Cheque CSV-তে পাবেন।','Showing the first 50 — the full list is in the Cheque CSV.')+'</p>':'');
  [['data-chq-clear','cleared'],['data-chq-bounce','bounced'],['data-chq-cancel','cancelled']]
  .forEach(function(pair){
    box.querySelectorAll('['+pair[0]+']').forEach(function(btn){
      btn.onclick=function(){
        var id=btn.getAttribute(pair[0]);
        var c=(state.cheques||[]).find(function(x){return x.id===id;});if(!c)return;
        if(!requirePin('cheque '+pair[1]+' '+id))return;
        var reason='';
        if(pair[1]!=='cleared'){reason=window.prompt(pair[1]==='bounced'?
          'বাউন্সের কারণ লিখুন (যেমন: insufficient fund)':'বাতিলের কারণ লিখুন')||'';
          if(!reason.trim()){toast('কারণ ছাড়া হবে না');return;}}
        var r=transitionCheque(c,pair[1],{reason:reason,
          by:currentUser?currentUser.name:''});
        if(!r.ok){toast(r.errors.join(' · '));return;}
        state.cheques[state.cheques.indexOf(c)]=r.cheque;
        audit('cheque_'+pair[1],id+' '+c.party+' '+money(c.amount)+
          (reason?' — '+reason:''));
        save();renderCheques();renderStatus();
        toast(pair[1]==='cleared'?'✅ চেক ক্লিয়ার — এবার বাকি/supplier payment-ও লিখে নিন':
          pair[1]==='bounced'?'↩️ বাউন্স লেখা হয়েছে — পার্টিকে জানান':'চেক বাতিল হয়েছে');};});});
}

function printPayslip(pay){
  var s=state.settings;
  function row(k,v){return '<tr><td>'+k+'</td><td style="text-align:right">'+v+'</td></tr>';}
  var html='<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><title>'+esc(pay.id)+'</title><style>'+
    '@page{size:A5;margin:12mm}body{font-family:"Hind Siliguri",Inter,sans-serif;color:#111;font-size:13px}'+
    'table{width:100%;border-collapse:collapse}td{padding:5px 4px;border-bottom:1px solid #ddd}'+
    '.net{font-size:18px;font-weight:800}</style></head><body>'+
    logoImgHtml(s.logo,'',s.shopName)+
    '<h2 style="margin:4px 0">বেতন স্লিপ / Payslip — '+esc(pay.month)+'</h2>'+
    '<div>'+esc(s.shopName)+' · '+esc(s.address||'')+'</div>'+
    '<p><b>'+esc(pay.employee)+'</b> · '+esc(pay.id)+' · পরিশোধ '+esc(pay.payDate)+
    ' ('+esc(pay.method)+(pay.txnId?' · Txn '+esc(pay.txnId):'')+')</p><table>'+
    row('মূল বেতন / Basic',money(pay.basic))+
    (pay.overtime?row('ওভারটাইম / Overtime ('+pay.overtimeHours+' ঘণ্টা × '+money(pay.overtimeRate)+')',money(pay.overtime)):'')+
    (pay.bonus?row('বোনাস / Bonus',money(pay.bonus)):'')+
    row('<b>মোট / Gross</b>','<b>'+money(pay.gross)+'</b>')+
    (pay.absenceDeduct?row('অনুপস্থিতি কাটা ('+pay.absentDays+' দিন)','−'+money(pay.absenceDeduct)):'')+
    (pay.advanceDeduct?row('অগ্রিম কাটা / Advance recovery','−'+money(pay.advanceDeduct)):'')+
    (pay.otherDeduct?row('অন্যান্য কাটা / Other','−'+money(pay.otherDeduct)):'')+
    '<tr><td class="net">হাতে পাবেন / Net pay</td><td class="net" style="text-align:right">'+money(pay.net)+'</td></tr>'+
    '</table><p style="margin-top:28px">কর্মীর স্বাক্ষর: ______________&nbsp;&nbsp;&nbsp;মালিক/ম্যানেজার: ______________</p>'+
    '<script>window.onload=function(){window.print();}<\/script></body></html>';
  var w=window.open('','_blank');if(!w){toast('Popup blocked — allow popups to print');return;}
  w.document.write(html);w.document.close();
  audit('payslip_printed',pay.id+' '+pay.employee+' '+money(pay.net));save();
}
function renderPayroll(){
  var box=$('pay-body');if(!box)return;
  var today=new Date().toISOString().slice(0,10);
  ['adv-date','pay-date'].forEach(function(id){var el=$(id);if(el&&!el.value)el.value=today;});
  var monthEl=$('pay-month');if(monthEl&&!monthEl.value)monthEl.value=today.slice(0,7);
  var names={};(state.users||[]).forEach(function(u){if(u.name)names[u.name]=1;});
  (state.payrolls||[]).forEach(function(p){names[p.employee]=1;});
  (state.staffAdvances||[]).forEach(function(a){names[a.employee]=1;});
  var dl=$('staff-names');
  if(dl)dl.innerHTML=Object.keys(names).sort().map(function(n){
    return '<option value="'+esc(n)+'">';}).join('');
  var month=monthEl?monthEl.value:today.slice(0,7);
  var sum=summarizePayroll(state.payrolls,state.staffAdvances,month);
  var chips='<div class="abc-chips pay-chips">'+
    '<span class="chip chip-on">👥 '+esc(month)+' '+LB('বেতন','salary')+' '+sum.count+' '+LB('জন','people')+' · net '+money(sum.net)+'</span>'+
    '<span class="chip">'+LB('মোট (gross) ','Gross ')+money(sum.gross)+'</span>'+
    (sum.openAdvance?'<span class="chip chip-amber">💸 '+LB('খোলা অগ্রিম ','open advances ')+money(sum.openAdvance)+' · '+sum.openAdvanceCount+LB('টি','')+'</span>':'')+
    (sum.advanceDeduct?'<span class="chip">'+LB('অগ্রিম কাটা ','advance recovered ')+money(sum.advanceDeduct)+'</span>':'')+
    '</div>';
  var pays=(state.payrolls||[]).slice(0,50);
  var advs=(state.staffAdvances||[]).filter(function(a){return !a.voided;}).slice(0,50);
  if(!pays.length&&!advs.length){box.innerHTML=chips+
    '<p class="muted pay-empty">'+LB('👥 এখনো বেতন বা অগ্রিম লেখা হয়নি — কর্মীকে অগ্রিম দিলে উপরে লিখুন, মাস শেষে বেতন দেওয়ার সময় অগ্রিম কেটে net হিসাব নিজে হবে, payslip-ও ছাপা যাবে।','👥 No salary or advance written yet — record advances above; at month-end salary the advance is deducted and net calculated automatically, and a payslip can be printed.')+'</p>';return;}
  var html=chips;
  if(pays.length)html+='<div class="table-wrap"><table class="table dense pay-table"><thead><tr>'+
    '<th>'+LB('মাস · কর্মী','Month · employee')+'</th><th class="num">'+LB('মূল+OT+বোনাস','Basic+OT+bonus')+'</th><th class="num">'+LB('কাটা','Deductions')+'</th>'+
    '<th class="num">'+LB('Net বেতন','Net pay')+'</th><th>'+LB('পরিশোধ','Paid')+'</th><th>'+LB('কাজ','Action')+'</th></tr></thead><tbody>'+
    pays.map(function(p){
      return '<tr class="'+(p.voided?'pay-void':'')+'"><td><b>'+esc(p.employee)+'</b><br><small>'+
        esc(p.month)+' · '+esc(p.id)+'</small></td>'+
        '<td class="num">'+money(p.gross)+'<br><small>'+LB('মূল ','basic ')+money(p.basic)+
        (p.overtime?' · OT '+money(p.overtime):'')+(p.bonus?LB(' · বোনাস ',' · bonus ')+money(p.bonus):'')+'</small></td>'+
        '<td class="num">'+(p.deductions?'−'+money(p.deductions):'—')+'<br><small>'+
        [p.absenceDeduct?LB('অনুপস্থিতি ','absence ')+money(p.absenceDeduct):'',
         p.advanceDeduct?LB('অগ্রিম ','advance ')+money(p.advanceDeduct):'',
         p.otherDeduct?LB('অন্যান্য ','other ')+money(p.otherDeduct):''].filter(Boolean).join(' · ')+'</small></td>'+
        '<td class="num"><b>'+money(p.net)+'</b></td>'+
        '<td>'+esc(p.payDate)+'<br><small>'+esc(p.method)+
        (p.txnId?' · '+esc(p.txnId):'')+'</small>'+
        (p.voided?'<br><span class="chip chip-off">'+LB('বাতিল: ','Void: ')+esc(p.voidReason)+'</span>':'')+'</td>'+
        '<td>'+(p.voided?'—':'<button class="mini-btn" type="button" data-pay-slip="'+esc(p.id)+'">🧾 Payslip</button> '+
          '<button class="mini-btn" type="button" data-pay-void="'+esc(p.id)+'">'+LB('বাতিল','Void')+'</button>')+
        '</td></tr>';}).join('')+'</tbody></table></div>';
  if(advs.length)html+='<h4 class="pay-sub">'+LB('💸 অগ্রিম','💸 Advances')+'</h4><div class="table-wrap">'+
    '<table class="table dense pay-table"><thead><tr><th>'+LB('তারিখ · কর্মী','Date · employee')+'</th>'+
    '<th class="num">'+LB('অগ্রিম','Advance')+'</th><th class="num">'+LB('কাটা হয়েছে','Recovered')+'</th><th class="num">'+LB('বাকি','Balance')+'</th>'+
    '<th>'+LB('মাধ্যম','Method')+'</th><th>'+LB('কাজ','Action')+'</th></tr></thead><tbody>'+
    advs.map(function(a){var bal=advanceBalance(a);
      return '<tr><td><b>'+esc(a.employee)+'</b><br><small>'+esc(a.date)+' · '+esc(a.id)+
        (a.note?' · '+esc(a.note):'')+'</small></td>'+
        '<td class="num">'+money(a.amount)+'</td>'+
        '<td class="num">'+money(a.recovered||0)+'</td>'+
        '<td class="num"><b>'+money(bal)+'</b></td>'+
        '<td>'+esc(a.method)+(a.txnId?'<br><small>'+esc(a.txnId)+'</small>':'')+'</td>'+
        '<td>'+(bal>0&&!(Number(a.recovered)||0)?
          '<button class="mini-btn" type="button" data-adv-void="'+esc(a.id)+'">'+LB('বাতিল','Void')+'</button>':
          (bal>0?'<span class="chip chip-amber">'+LB('খোলা','Open')+'</span>':'<span class="chip chip-on">'+LB('শোধ','Settled')+'</span>'))+
        '</td></tr>';}).join('')+'</tbody></table></div>';
  box.innerHTML=html;
  box.querySelectorAll('[data-pay-slip]').forEach(function(btn){
    btn.onclick=function(){var p=(state.payrolls||[]).find(function(x){
      return x.id===btn.getAttribute('data-pay-slip');});if(p)printPayslip(p);};});
  box.querySelectorAll('[data-pay-void]').forEach(function(btn){
    btn.onclick=function(){
      var p=(state.payrolls||[]).find(function(x){
        return x.id===btn.getAttribute('data-pay-void');});if(!p)return;
      if(!requirePin('void payroll '+p.id))return;
      var reason=window.prompt('বেতন বাতিলের কারণ লিখুন')||'';
      var r=voidPayroll(p,reason);
      if(!r.ok){toast(r.errors.join(' · '));return;}
      state.payrolls[state.payrolls.indexOf(p)]=r.payroll;
      (p.expenseIds||[]).forEach(function(eid){
        var x=(state.expenses||[]).find(function(e){return e.id===eid;});
        if(x&&!x.voided){var v=voidExpense(x,'Payroll void: '+reason,
          new Date().toISOString().slice(0,10));
          if(v.ok)state.expenses[state.expenses.indexOf(x)]=v.expense;}});
      if(p.advanceDeduct>0)state.staffAdvances=
        reverseAdvanceRecovery(state.staffAdvances,p.employee,p.advanceDeduct).advances;
      audit('payroll_void',p.id+' '+p.employee+' '+p.month+' net '+money(p.net)+' — '+reason);
      save();renderReports();renderStatus();
      toast('বেতন বাতিল হয়েছে — অগ্রিম ও খরচ voucher ফেরত গেছে');};});
  box.querySelectorAll('[data-adv-void]').forEach(function(btn){
    btn.onclick=function(){
      var a=(state.staffAdvances||[]).find(function(x){
        return x.id===btn.getAttribute('data-adv-void');});if(!a)return;
      if((Number(a.recovered)||0)>0){toast('আংশিক কাটা অগ্রিম বাতিল হবে না');return;}
      if(!requirePin('void advance '+a.id))return;
      var reason=window.prompt('অগ্রিম বাতিলের কারণ লিখুন')||'';
      if(!reason.trim()){toast('কারণ ছাড়া হবে না');return;}
      a.voided=true;a.voidReason=reason.trim();
      if(a.method==='cash'){var m={id:'CM'+Date.now().toString().slice(-6),
        type:'in',amount:a.amount,reason:'অগ্রিম বাতিল ফেরত '+a.id+' '+a.employee,
        date:new Date().toISOString().slice(0,10),at:new Date().toISOString()};
        state.cashMovements.unshift(m);emitEvent('CASH_MOVEMENT',m.id,m);}
      audit('advance_void',a.id+' '+a.employee+' '+money(a.amount)+' — '+reason);
      save();renderReports();renderStatus();toast('অগ্রিম বাতিল হয়েছে');};});
}


function renderMoneyAccounts(){
  var box=$('acct-body');if(!box)return;
  var today=new Date().toISOString().slice(0,10);
  ['acct-open-date','atx-date','acct-stmt-date'].forEach(function(id){
    var el=$(id);if(el&&!el.value)el.value=today;});
  var rows=accountBalances(state.moneyAccounts,state.accountTxns,state);
  var sum=summarizeAccounts(rows);
  /* Populate account selects, preserving the cashier's current choice. */
  ['atx-from','atx-to','acct-stmt-account'].forEach(function(id){
    var el=$(id);if(!el)return;var cur=el.value;
    el.innerHTML='<option value="">— বাছুন / Choose —</option>'+
      rows.filter(function(r){return r.active;}).map(function(r){
        return '<option value="'+esc(r.id)+'">'+esc(r.name)+' ('+
          esc(ACCOUNT_TYPES[r.type]||r.type)+') · '+money(r.balance)+'</option>';}).join('');
    if(cur)el.value=cur;});
  var chips='<div class="abc-chips acct-chips">'+
    '<span class="chip chip-on">🏦 '+LB('মোট ব্যালান্স ','Total balance ')+money(sum.totalBalance)+
    ' · '+sum.count+LB('টি অ্যাকাউন্ট',' accounts')+'</span>'+
    Object.keys(sum.byType).sort().map(function(t){
      return '<span class="chip">'+esc(ACCOUNT_TYPES[t]||t)+' '+money(sum.byType[t])+'</span>';}).join('')+
    (sum.unallocated?'<span class="chip chip-amber">⚠️ '+sum.unallocated+
      LB('টি অ্যাকাউন্টে বিক্রির টাকা auto যোগ হয়নি — একই ধরনের একাধিক অ্যাকাউন্ট',' account(s) do not auto-receive sales money — more than one account of the same type')+'</span>':'')+
    (sum.negative?'<span class="chip chip-off">🔴 '+sum.negative+LB('টি অ্যাকাউন্ট ঋণাত্মক',' account(s) negative')+'</span>':'')+
    '</div>';
  if(!rows.length){box.innerHTML=chips+
    '<p class="muted acct-empty">'+LB('🏦 এখনো কোনো ব্যাংক/bKash/Nagad অ্যাকাউন্ট যোগ হয়নি — উপরে দোকানের আসল অ্যাকাউন্ট যোগ করুন (আজকের ব্যালান্স শুরুর ব্যালান্স হিসেবে)। তারপর ওই মাধ্যমে বিক্রি/খরচের টাকা নিজে নিজে ব্যালান্সে যোগ-বিয়োগ হবে, ড্রয়ার থেকে ব্যাংকে জমা দিলেও হিসাব মিলবে।','🏦 No bank/bKash/Nagad account added yet — add the shop’s real account above (today’s balance as the opening balance). Then sales/expense money through that method adds to or subtracts from the balance automatically, and drawer-to-bank deposits reconcile too.')+'</p>';return;}
  var html=chips+'<div class="table-wrap"><table class="table dense acct-table"><thead><tr>'+
    '<th>'+LB('অ্যাকাউন্ট','Account')+'</th><th class="num">'+LB('শুরুর ব্যালান্স','Opening balance')+'</th><th class="num">'+LB('জমা/তোলা (manual)','Deposits/withdrawals (manual)')+'</th>'+
    '<th class="num">'+LB('বিক্রি-খরচ (auto)','Sales-expenses (auto)')+'</th><th class="num">'+LB('বর্তমান ব্যালান্স','Current balance')+'</th><th>'+LB('Statement মিল','Statement match')+'</th></tr></thead><tbody>'+
    rows.map(function(r){
      var st=r.lastStatement;
      var stHtml=!st?'<span class="muted">'+LB('মেলানো হয়নি','Not reconciled')+'</span>':
        (st.diff===0?'<span class="chip chip-on">'+LB('✅ মিলেছে ','✅ Matched ')+esc(st.date)+'</span>':
        '<span class="chip chip-amber">'+LB('⚠️ গরমিল ','⚠️ Mismatch ')+(st.diff>0?'+':'−')+
          money(Math.abs(st.diff))+' · '+esc(st.date)+'</span>');
      return '<tr><td><span class="acct-pill acct-'+esc(r.type)+'">'+
        esc(pickName(ACCOUNT_TYPES[r.type]||r.type))+'</span> <b>'+esc(r.name)+'</b>'+
        (r.maskedNo?'<br><small>'+esc(r.maskedNo)+'</small>':'')+
        (r.autoAllocated?'':'<br><small class="acct-warn">'+LB('auto যোগ বন্ধ (একই ধরনের একাধিক)','auto-allocation off (multiple of same type)')+'</small>')+'</td>'+
        '<td class="num">'+money(r.openingBalance)+'<br><small>'+esc(r.openingDate)+'</small></td>'+
        '<td class="num">'+(r.manualNet?(r.manualNet>0?'+':'−')+money(Math.abs(r.manualNet)):'—')+'</td>'+
        '<td class="num">'+(r.autoAllocated?
          ((r.derivedNet>0?'+':r.derivedNet<0?'−':'')+money(Math.abs(r.derivedNet))+
          '<br><small>'+LB('ঢুকেছে ','in ')+money(r.derivedIn)+LB(' · বেরিয়েছে ',' · out ')+money(r.derivedOut)+'</small>'):'—')+'</td>'+
        '<td class="num acct-bal'+(r.balance<0?' acct-neg':'')+'"><b>'+money(r.balance)+'</b></td>'+
        '<td>'+stHtml+'</td></tr>';}).join('')+'</tbody></table></div>';
  var txns=(state.accountTxns||[]).slice(0,50);
  if(txns.length){
    function nm(id){var a=(state.moneyAccounts||[]).find(function(x){return x.id===id;});
      return a?a.name:(id||LB('ড্রয়ার','Drawer'));}
    html+='<h4 class="pay-sub">'+LB('🏦 জমা / তোলা / স্থানান্তর','🏦 Deposits / withdrawals / transfers')+'</h4><div class="table-wrap">'+
      '<table class="table dense acct-table"><thead><tr><th>'+LB('তারিখ · ধরন','Date · type')+'</th><th>'+LB('কোথা থেকে → কোথায়','From → to')+'</th>'+
      '<th class="num">'+LB('পরিমাণ','Amount')+'</th><th>Ref / Note</th><th>'+LB('কাজ','Action')+'</th></tr></thead><tbody>'+
      txns.map(function(t){
        return '<tr class="'+(t.voided?'pay-void':'')+'"><td><b>'+
          esc(pickName(ACCOUNT_TXN_TYPES[t.type]||t.type))+'</b><br><small>'+esc(t.date)+' · '+esc(t.id)+'</small></td>'+
          '<td>'+esc(t.type==='deposit'||t.type==='interest'?LB('ড্রয়ার/বাইরে','Drawer/outside'):nm(t.fromAccountId))+
          ' → '+esc(t.type==='withdraw'?LB('ড্রয়ার','Drawer'):nm(t.toAccountId))+'</td>'+
          '<td class="num"><b>'+money(t.amount)+'</b>'+
          (t.fee?'<br><small>'+LB('ফি −','fee −')+money(t.fee)+'</small>':'')+'</td>'+
          '<td>'+esc(t.ref||'')+(t.note?'<br><small>'+esc(t.note)+'</small>':'')+
          (t.voided?'<br><span class="chip chip-off">বাতিল: '+esc(t.voidReason)+'</span>':'')+'</td>'+
          '<td>'+(t.voided?'—':'<button class="mini-btn" type="button" data-atx-void="'+
            esc(t.id)+'">বাতিল</button>')+'</td></tr>';}).join('')+
      '</tbody></table></div>';}
  box.innerHTML=html;
  box.querySelectorAll('[data-atx-void]').forEach(function(btn){
    btn.onclick=function(){
      var t=(state.accountTxns||[]).find(function(x){
        return x.id===btn.getAttribute('data-atx-void');});if(!t)return;
      if(!requirePin('void account txn '+t.id))return;
      var reason=window.prompt('বাতিলের কারণ লিখুন')||'';
      var r=voidAccountTxn(t,reason);
      if(!r.ok){toast(r.errors.join(' · '));return;}
      state.accountTxns[state.accountTxns.indexOf(t)]=r.txn;
      /* Reverse the drawer leg so the till count agrees again. */
      if(t.type==='deposit'||t.type==='withdraw'){
        var m={id:'CM'+Date.now().toString().slice(-6),
          type:t.type==='deposit'?'in':'out',amount:t.amount,
          reason:'অ্যাকাউন্ট লেনদেন বাতিল ফেরত '+t.id,
          date:new Date().toISOString().slice(0,10),at:new Date().toISOString()};
        state.cashMovements.unshift(m);emitEvent('CASH_MOVEMENT',m.id,m);}
      audit('account_txn_void',t.id+' '+t.type+' '+money(t.amount)+' — '+reason);
      save();renderReports();renderStatus();
      toast('লেনদেন বাতিল হয়েছে — ড্রয়ার ও ব্যালান্স ফেরত গেছে');};});
}

function renderFixedAssets(){
  var box=$('asset-body');if(!box)return;
  var today=new Date().toISOString().slice(0,10),month=today.slice(0,7);
  var pd=$('asset-date');if(pd&&!pd.value)pd.value=today;
  var pm=$('asset-post-month');if(pm&&!pm.value)pm.value=month;
  var postMonth=pm&&pm.value?pm.value:month;
  var sum=summarizeAssets(state.fixedAssets,month);
  var plan=depreciationPlan(state.fixedAssets,postMonth,state.expenses);
  var due=plan.filter(function(l){return !l.alreadyPosted;});
  var dueTotal=round2(due.reduce(function(s,l){return s+l.amount;},0));
  var chips='<div class="abc-chips asset-chips">'+
    '<span class="chip chip-on">🗄️ '+LB('বই মূল্য ','Book value ')+money(sum.totalBookValue)+
    ' · '+sum.count+LB('টি সম্পদ',' assets')+'</span>'+
    '<span class="chip">'+LB('কেনা দাম ','Purchase cost ')+money(sum.totalCost)+'</span>'+
    '<span class="chip">'+LB('জমা অবচয় ','Accumulated depreciation ')+money(sum.totalAccumulated)+'</span>'+
    '<span class="chip">'+LB('মাসিক অবচয় ','Monthly depreciation ')+money(sum.monthlyDepreciation)+'</span>'+
    (due.length?'<span class="chip chip-amber">⏳ '+esc(postMonth)+
      LB(' অবচয় বসানো বাকি: ',' depreciation to post: ')+money(dueTotal)+' ('+due.length+LB('টি','')+')</span>':
      '<span class="chip">✅ '+esc(postMonth)+LB(' অবচয় বসানো আছে / বাকি নেই',' depreciation posted / nothing due')+'</span>')+
    (sum.disposed?'<span class="chip">'+LB('বিক্রি/বাদ ','sold/removed ')+sum.disposed+LB('টি','')+'</span>':'')+
    '</div>';
  if(!(state.fixedAssets||[]).length){box.innerHTML=chips+
    '<p class="muted asset-empty">'+LB('🗄️ এখনো কোনো সম্পদ যোগ হয়নি — ফ্রিজ, তাক, POS কম্পিউটার, জেনারেটর উপরে যোগ করুন। কেনা দাম এক মাসের খরচ না দেখিয়ে আয়ু জুড়ে মাসে মাসে অবচয় হিসেবে লাভ-ক্ষতিতে যাবে; ড্রয়ারের নগদে কোনো প্রভাব পড়বে না।','🗄️ No assets added yet — add the fridge, shelves, POS computer and generator above. The purchase cost goes to profit &amp; loss as monthly depreciation over its life, not as one month’s expense; drawer cash is unaffected.')+'</p>';return;}
  var html=chips+'<div class="table-wrap"><table class="table dense asset-table"><thead><tr>'+
    '<th>সম্পদ</th><th class="num">কেনা দাম</th><th class="num">মাসিক অবচয়</th>'+
    '<th class="num">জমা অবচয়</th><th class="num">বই মূল্য</th><th>অবস্থা</th><th>কাজ</th>'+
    '</tr></thead><tbody>'+
    state.fixedAssets.map(function(a){
      var bv=assetBookValue(a,month);
      var pct=a.lifeMonths?Math.min(100,Math.round(bv.elapsedMonths/a.lifeMonths*100)):0;
      var st=a.status==='disposed'?
        '<span class="chip chip-off">বিক্রি/বাদ '+esc(a.disposedDate)+' · '+
        money(a.disposalProceeds)+' ('+(a.gainLoss>=0?'লাভ ':'ক্ষতি ')+
        money(Math.abs(a.gainLoss||0))+')</span>':
        (bv.fullyDepreciated?'<span class="chip chip-amber">আয়ু শেষ — salvage মূল্যে আছে</span>':
        '<span class="chip chip-on">চলছে · '+bv.elapsedMonths+'/'+a.lifeMonths+' মাস</span>');
      return '<tr class="'+(a.status==='disposed'?'asset-gone':'')+'"><td>'+
        '<span class="acct-pill asset-pill">'+esc(ASSET_CATEGORIES[a.category]||a.category)+
        '</span> <b>'+esc(a.name)+'</b><br><small>'+esc(a.id)+' · কেনা '+
        esc(a.purchaseDate)+(a.location?' · '+esc(a.location):'')+
        (a.serial?' · S/N '+esc(a.serial):'')+'</small>'+
        '<div class="asset-life" aria-hidden="true"><span style="width:'+pct+'%"></span></div></td>'+
        '<td class="num">'+money(a.cost)+'<br><small>salvage '+money(a.salvage)+'</small></td>'+
        '<td class="num">'+money(bv.monthly)+'</td>'+
        '<td class="num">'+money(bv.accumulated)+'</td>'+
        '<td class="num asset-bv"><b>'+money(bv.bookValue)+'</b></td>'+
        '<td>'+st+'</td><td>'+(a.status==='disposed'?'—':
        '<button class="mini-btn" type="button" data-asset-dispose="'+esc(a.id)+
        '">বিক্রি/বাদ</button>')+'</td></tr>';}).join('')+
    '</tbody></table></div>';
  box.innerHTML=html;
  box.querySelectorAll('[data-asset-dispose]').forEach(function(btn){
    btn.onclick=function(){
      var a=(state.fixedAssets||[]).find(function(x){
        return x.id===btn.getAttribute('data-asset-dispose');});if(!a)return;
      if(!requirePin('dispose asset '+a.id))return;
      var proceeds=window.prompt(a.name+' — বিক্রি করে কত টাকা পেলেন? (বাদ দিলে 0)','0');
      if(proceeds===null)return;
      var note=window.prompt('Note (কাকে বিক্রি / কেন বাদ)','')||'';
      var r=disposeAsset(a,{date:new Date().toISOString().slice(0,10),
        proceeds:proceeds,note:note});
      if(!r.ok){toast(r.errors.join(' · '));return;}
      state.fixedAssets[state.fixedAssets.indexOf(a)]=r.asset;
      emitEvent('ASSET_DISPOSED',a.id,r.asset);
      audit('asset_disposed',a.id+' '+a.name+' proceeds '+money(r.asset.disposalProceeds)+
        ' book '+money(r.asset.bookValueAtDisposal)+' gain/loss '+money(r.asset.gainLoss));
      save();renderReports();renderStatus();
      toast('🗄️ সম্পদ বাদ হয়েছে — বিক্রির নগদ পেলে পেটি ক্যাশ/অ্যাকাউন্টে আলাদা লিখুন');};});
}

function renderReports(){
  var byPay={},byCat={},profit=0;
  state.sales.forEach(function(s){profit+=s.profit||0;
    s.payments.forEach(function(p){byPay[p.method]=(byPay[p.method]||0)+p.amount;});
    s.items.forEach(function(l){var p=productById(l.productId);var cat=p?p.category:'Other';byCat[cat]=(byCat[cat]||0)+l.price*l.qty;});});
  var low=state.products.filter(function(p){return p.stock<=p.lowAt;});
  var exp=[];state.products.forEach(function(p){p.batches.forEach(function(b){if(b.qty>0&&daysTo(b.expiry)<=30)exp.push(p.nameBn+' '+b.id+' '+b.expiry);});});
  var ageing=state.customers.filter(function(c){return c.balance>0;}).map(function(c){
    var oldest=c.ledger.filter(function(l){return l.type==='baki';})[0];
    var age=oldest?Math.max(0,-daysTo(oldest.date)):0;
    var bucket=age<=7?'0–7d':age<=30?'8–30d':'31d+';
    return '<tr><td>'+esc(c.name)+'</td><td>'+money(c.balance)+'</td><td>'+age+' '+LB('দিন','days')+'</td><td>'+bucket+'</td></tr>';}).join('');
  var today=new Date().toISOString().slice(0,10);
  var zSales=state.sales.filter(function(s){return s.date===today;});
  var zTotal=zSales.reduce(function(a,s){return a+s.total;},0);
  var zCash=zSales.reduce(function(a,s){return a+s.payments.filter(function(p){return p.method==='cash';}).reduce(function(x,p){return x+p.amount;},0);},0);
  var drawer=todayDrawer();
  var dbFromEl=$('daybook-from'),dbToEl=$('daybook-to');
  if(dbFromEl&&!dbFromEl.value)dbFromEl.value=today;
  if(dbToEl&&!dbToEl.value)dbToEl.value=today;
  var book=buildDayBook(state,dbFromEl?dbFromEl.value:today,dbToEl?dbToEl.value:today);
  var bt=book.totals;
  var dayBookHtml='<div class="panel"><h3>'+LB('📒 হিসাব খাতা','📒 Accounts Day-Book')+' — '+esc(book.from||'…')+' → '+esc(book.to||'…')+'</h3>'+
    '<p>'+LB('বিক্রি','Sales')+' <b>'+money(bt.salesTotal)+'</b> ('+bt.invoices+' invoice · VAT '+money(bt.salesVat)+' · discount '+money(bt.salesDiscount)+' · '+LB('লাভ আনু.','profit est.')+' '+money(bt.grossProfit)+')'+
    ' · '+LB('টাকা ঢুকেছে','Money in')+' <b>'+money(bt.moneyIn)+'</b> · '+LB('টাকা বেরিয়েছে','Money out')+' <b>'+money(bt.moneyOut)+'</b> · <b>'+LB('নিট','Net')+' '+money(bt.net)+'</b></p>'+
    '<p>'+LB('বাকি দেওয়া','Baki given')+' '+money(bt.bakiGiven)+' · '+LB('বাকি আদায়','Baki collected')+' '+money(bt.bakiCollected)+' · '+LB('ফেরত','Returns')+' '+money(bt.refunds)+
    ' · '+LB('ক্রয়','Purchases')+' '+money(bt.purchaseValue)+' ('+LB('পরিশোধ','paid')+' '+money(bt.purchasePaid)+' · '+LB('সাপ্লায়ার বাকি','supplier due')+' +'+money(bt.supplierDueAdded)+')'+
    ' · '+LB('সাপ্লায়ার পরিশোধ','Supplier payments')+' '+money(bt.supplierPaid)+' · '+LB('পেটি ক্যাশ','Petty cash')+' +'+money(bt.pettyIn)+' / −'+money(bt.pettyOut)+
    (bt.expenses?' · '+LB('খরচ','Expenses')+' −'+money(bt.expenses):'')+
    (bt.purchaseReturns?' · '+LB('সাপ্লায়ার ফেরত','Supplier returns')+' '+money(bt.purchaseReturns)+' (credit '+money(bt.purchaseReturnCredit)+' · refund '+money(bt.purchaseReturnRefund)+')':'')+
    (bt.supplierCreditUsed?' · '+LB('সাপ্লায়ার ক্রেডিট ব্যবহৃত','Supplier credit used')+' '+money(bt.supplierCreditUsed):'')+
    (bt.stockLoss||bt.stockGain?' · '+LB('স্টক ক্ষতি','Stock loss')+' (non-cash) −'+money(bt.stockLoss)+(bt.stockGain?' · '+LB('গণনায় বেশি','count over')+' +'+money(bt.stockGain):''):'')+'</p>'+
    (book.byMethod.length?'<table class="table dense"><tr><th>'+LB('মাধ্যম','Method')+'</th><th>'+LB('ঢুকেছে','In')+'</th><th>'+LB('বেরিয়েছে','Out')+'</th><th>'+LB('নিট','Net')+'</th></tr>'+
      book.byMethod.map(function(m){return '<tr><td>'+esc(m.method)+'</td><td>'+money(m.in)+'</td><td>'+money(m.out)+'</td><td><b>'+money(m.net)+'</b></td></tr>';}).join('')+'</table>'
      :'<p class="muted">'+LB('এই সময়ে কোনো টাকার লেনদেন নেই।','No money transactions in this period.')+'</p>')+
    (book.entries.length?'<div class="table-wrap"><table class="table dense"><tr><th>'+LB('তারিখ','Date')+'</th><th>'+LB('খাত','Head')+'</th><th>'+LB('Ref / কার','Ref / party')+'</th><th>'+LB('মাধ্যম','Method')+'</th><th>'+LB('ঢুকেছে','In')+'</th><th>'+LB('বেরিয়েছে','Out')+'</th></tr>'+
      book.entries.slice(-100).map(function(e){return '<tr><td>'+esc(e.date)+'</td><td>'+esc(pickName(e.label))+'</td><td>'+esc(e.ref||'')+(e.party?' · '+esc(e.party):'')+(e.txnId?' · Txn '+esc(e.txnId):'')+'</td><td>'+esc(e.method)+(e.nonCash?' (non-cash)':'')+'</td><td>'+(e.in?money(e.in):'')+'</td><td>'+(e.out?money(e.out):'')+'</td></tr>';}).join('')+'</table></div>'+
      (book.entries.length>100?'<p class="muted">'+LB('শেষ ১০০টি লেনদেন দেখানো হচ্ছে — পুরোটা CSV export-এ পাবেন।','Showing the last 100 transactions — the full list is in the CSV export.')+'</p>':'')
      :'')+'</div>';
  renderExpenses();renderDayEnd();renderCheques();renderPayroll();renderMoneyAccounts();renderFixedAssets();
  var abcWinEl=$('abc-window'),abcFilterEl=$('abc-filter');
  var abcWin=abcWinEl?Number(abcWinEl.value)||90:90;
  var abcFilter=abcFilterEl?abcFilterEl.value:'all';
  var abc=abcAnalysis(state.products,state.sales,state.returns,{windowDays:abcWin,today:today});
  var abcAction={'protect':LB('🛡 Stock-out হতে দেবেন না','🛡 Never stock out'),'watch':LB('👀 নজরে রাখুন','👀 Keep an eye'),
    'review':LB('🔍 রাখবেন কিনা ভাবুন','🔍 Decide whether to keep'),'clearance':LB('🏷 Discount/bundle করে ছাড়ুন','🏷 Clear with discount/bundle'),
    'stop-reorder':LB('✋ নতুন অর্ডার বন্ধ','✋ Stop reordering'),'restock-now':LB('🚨 এখনই restock','🚨 Restock now')};
  var abcRows=abc.rows.filter(function(r){
    return abcFilter==='all'||r.abcClass===abcFilter||r.status===abcFilter;});
  if(abcFilter==='dead')abcRows=abc.deadRows;
  var abcHtml='<div class="panel"><h3>'+LB('📊 ABC / ডেড-স্টক — কোন পণ্য টাকা আনে, কোনটা তাকে আটকে আছে','📊 ABC / Dead-stock — which products bring money, which sit stuck on shelves')+' ('+LB('শেষ','last')+' '+abc.windowDays+' '+LB('দিন','days')+')</h3>'+
    '<p class="muted">'+LB('A = মোট বিক্রির প্রথম ~৮০% আনে এমন পণ্য (কখনো stock-out নয়) · B = পরের ~১৫% · C = বাকি সব। ','A = products bringing the first ~80% of sales (never stock out) · B = next ~15% · C = the rest. ')+
    LB('Dead = স্টক আছে কিন্তু ','Dead = in stock but no sales for ')+abc.deadDays+LB('+ দিন বিক্রি নেই — ওই টাকা তাকে আটকে আছে। Slow = বর্তমান গতিতে ৯০+ দিনের স্টক।','+ days — that money is stuck on the shelf. Slow = 90+ days of stock at the current pace.')+'</p>'+
    '<div class="abc-chips">'+
    '<span class="chip chip-on">A: '+abc.classes.A.count+' '+LB('পণ্য','products')+' · '+money(abc.classes.A.revenue)+' ('+abc.classes.A.sharePct+'%)</span>'+
    '<span class="chip chip-amber">B: '+abc.classes.B.count+' '+LB('পণ্য','products')+' · '+money(abc.classes.B.revenue)+' ('+abc.classes.B.sharePct+'%)</span>'+
    '<span class="chip">C: '+abc.classes.C.count+' '+LB('পণ্য','products')+' · '+money(abc.classes.C.revenue)+' ('+abc.classes.C.sharePct+'%)</span>'+
    '<span class="chip chip-off">🧊 Dead: '+abc.deadCount+' '+LB('পণ্য','products')+' · '+money(abc.deadCapital)+' '+LB('আটকে','stuck')+' ('+LB('স্টকের','of stock')+' '+abc.deadShareOfStockPct+'%)</span>'+
    '<span class="chip chip-amber">🐢 Slow: '+abc.slowCount+' '+LB('পণ্য','products')+'</span></div>'+
    (abc.totalRevenue<=0?'<p class="muted">'+LB('এই সময়ে বিক্রি নেই — বিক্রি হলেই A/B/C ভাগ দেখা যাবে। স্টক থাকা পণ্য ততদিন Dead হিসেবে দেখাবে।','No sales in this period — the A/B/C split appears once sales happen. Stocked products show as Dead until then.')+'</p>':'')+
    (abcRows.length?'<div class="table-wrap"><table class="table dense"><tr><th>'+LB('পণ্য','Product')+'</th><th>Class</th><th>'+LB('অবস্থা','Status')+'</th><th>'+LB('বিক্রি','Sales')+' ('+abc.windowDays+'d)</th><th>'+LB('Net বিক্রি','Net sales')+'</th><th>Share</th><th>'+LB('লাভ (est.)','Profit (est.)')+'</th><th>'+LB('স্টক','Stock')+'</th><th>'+LB('আটকে থাকা টাকা','Money stuck')+'</th><th>'+LB('শেষ বিক্রি','Last sale')+'</th><th>'+LB('করণীয়','Action')+'</th></tr>'+
      abcRows.slice(0,60).map(function(r){return '<tr><td>'+esc(state.lang==='en'?(r.nameEn||r.nameBn):r.nameBn)+'</td><td><b>'+r.abcClass+'</b></td><td>'+
        (r.status==='dead'?'🧊 Dead':r.status==='slow'?'🐢 Slow':r.status==='out'?'⛔ Stock-out':r.status==='empty'?'—':LB('✅ চলছে','✅ Selling'))+
        '</td><td>'+fmtQty(r.soldQty,r.unit)+'</td><td>'+money(r.revenue)+'</td><td>'+r.sharePct+'%</td><td>'+money(r.profit)+
        (r.marginPct!=null?' ('+r.marginPct+'%)':'')+'</td><td>'+fmtQty(r.stock,r.unit)+'</td><td>'+money(r.capitalLocked)+'</td><td>'+
        (r.lastSaleDate?esc(r.lastSaleDate)+(r.daysSinceSale!=null?' ('+r.daysSinceSale+LB('d আগে','d ago')+')':''):LB('কখনো নয়','never'))+'</td><td>'+esc(abcAction[r.action]||r.action)+'</td></tr>';}).join('')+'</table></div>'+
      (abcRows.length>60?'<p class="muted">'+LB('প্রথম ৬০টি দেখানো হচ্ছে — পুরোটা ABC CSV-তে পাবেন।','Showing the first 60 — the full list is in the ABC CSV.')+'</p>':'')
      :'<p class="muted">'+LB('এই filter-এ কোনো পণ্য নেই।','No products in this filter.')+'</p>')+'</div>';
  var cfEl=$('cashier-from'),ctEl=$('cashier-to');
  if(cfEl&&!cfEl.value){var cfD=new Date();cfD.setDate(cfD.getDate()-29);
    cfEl.value=cfD.toISOString().slice(0,10);}
  if(ctEl&&!ctEl.value)ctEl.value=today;
  var perf=cashierPerformance(state.sales,state.returns,state.audit,state.quotations,
    cfEl?cfEl.value:'',ctEl?ctEl.value:'');
  var flagLabel={'high-discount':LB('⚠️ Discount বেশি','⚠️ High discount'),'high-baki':LB('⚠️ বাকি বেশি','⚠️ High baki'),
    'high-returns':LB('⚠️ ফেরত বেশি','⚠️ High returns'),'many-voids':LB('⚠️ Void বেশি','⚠️ Many voids'),
    'price-overrides':LB('⚠️ দাম বদল বেশি','⚠️ Many price changes'),'pin-fails':LB('⚠️ PIN ভুল বেশি','⚠️ Many PIN fails')};
  var cashierHtml='<div class="panel"><h3>'+LB('👥 ক্যাশিয়ার পারফরম্যান্স — কে কত বেচলেন, কোথায় নজর দেবেন','👥 Staff Performance — who sold how much, where to look')+' ('+
    esc(perf.from||'…')+' → '+esc(perf.to||'…')+')</h3>'+
    '<p class="muted">'+LB('মোট বিক্রি','Total sales')+' <b>'+money(perf.totals.gross)+'</b> ('+perf.totals.invoices+
    ' invoice · '+LB('গড় বিল','average bill')+' '+money(perf.totals.avgBasket)+') · '+LB('ফেরত','Returns')+' −'+money(perf.totals.refunds)+
    ' · '+LB('নিট','Net')+' <b>'+money(perf.totals.netAfterReturns)+'</b> · '+LB('বাকি দেওয়া','Baki given')+' '+money(perf.totals.baki)+
    ' · '+LB('নগদ','Cash')+' '+money(perf.totals.cash)+' · '+LB('ডিজিটাল','Digital')+' '+money(perf.totals.digital)+'</p>'+
    '<p class="muted">'+LB('⚠️ Signal মানে প্রমাণ নয় — শুধু কোথায় আগে দেখবেন তার ইঙ্গিত (কমপক্ষে ৫টি invoice হলে তবেই signal আসে)। ','⚠️ A signal is not proof — only a hint where to look first (signals need at least 5 invoices). ')+
    LB('পুরনো ফেরতে কে process করেছেন লেখা না থাকলে মূল বিক্রেতার নামে ধরা হয়েছে।','Old returns with no processor recorded count under the original seller.')+'</p>'+
    (perf.rows.length?'<div class="table-wrap"><table class="table dense"><tr><th>'+LB('কর্মী','Staff')+'</th><th>Invoice</th><th>'+LB('বিক্রি','Sales')+'</th><th>Share</th><th>'+LB('গড় বিল','Avg bill')+'</th><th>Discount</th><th>'+LB('বাকি','Baki')+'</th><th>'+LB('নগদ / ডিজিটাল','Cash / digital')+'</th><th>'+LB('ফেরত','Returns')+'</th><th>'+LB('নিট','Net')+'</th><th>'+LB('লাভ (est.)','Profit (est.)')+'</th><th>'+LB('Void / দাম বদল / PIN ভুল','Void / price change / PIN fails')+'</th><th>Signal</th></tr>'+
      perf.rows.map(function(x){return '<tr><td><b>'+esc(x.name)+'</b>'+(x.role?' <small>'+esc(x.role)+'</small>':'')+
        '<br><small>'+x.activeDayCount+LB(' দিন · ',' days · ')+x.linesPerInvoice+' line/bill'+
        (x.quotations?LB(' · কোটেশন ',' · quotations ')+x.quotations+' ('+x.quotationConversionPct+'% convert)':'')+'</small></td>'+
        '<td>'+x.invoices+'</td><td><b>'+money(x.gross)+'</b></td><td>'+x.sharePct+'%</td><td>'+money(x.avgBasket)+'</td>'+
        '<td>'+money(round2(x.discount+x.couponDiscount))+'<br><small>'+x.discountRatePct+'%</small></td>'+
        '<td>'+money(x.payments.baki)+'<br><small>'+x.bakiSharePct+'%</small></td>'+
        '<td>'+money(x.cashCollected)+' / '+money(x.digitalCollected)+'</td>'+
        '<td>'+x.returnsCount+LB('টি · −',' · −')+money(x.refunds)+'<br><small>'+x.refundRatePct+'%</small></td>'+
        '<td><b>'+money(x.netAfterReturns)+'</b></td>'+
        '<td>'+money(x.profit)+'<br><small>'+x.profitMarginPct+'%</small></td>'+
        '<td>'+x.voidLines+' / '+x.priceOverrides+' / '+x.pinFails+'</td>'+
        '<td>'+(x.flags.length?x.flags.map(function(f){return esc(flagLabel[f]||f);}).join('<br>'):'✅')+'</td></tr>';}).join('')+
      '</table></div>'
      :'<p class="muted">'+LB('এই সময়ে কোনো বিক্রি নেই — বিক্রি হলেই কর্মী অনুযায়ী হিসাব দেখা যাবে।','No sales in this period — staff-wise accounts appear once sales happen.')+'</p>')+'</div>';


  var hfEl=$('heat-from'),htEl=$('heat-to');
  if(hfEl&&!hfEl.value){var hfD=new Date();hfD.setDate(hfD.getDate()-27);
    hfEl.value=hfD.toISOString().slice(0,10);}
  if(htEl&&!htEl.value)htEl.value=today;
  var heat=salesHeatmap(state,{from:hfEl?hfEl.value:'',to:htEl?htEl.value:'',
    tzOffsetMinutes:-new Date().getTimezoneOffset()});
  function heatAmt(v){var a=Math.abs(v);
    var t=a>=1000?(Math.round(a/100)/10)+'k':String(Math.round(a));
    return (v<0?'−':'')+t;}
  var heatMax=heat.peakCell?Math.max(heat.peakCell.net,1):1;
  var heatHours=[];for(var hhi=heat.minHour;hhi<=heat.maxHour;hhi++)heatHours.push(hhi);
  var heatHtml='<div class="panel"><h3>'+LB('🔥 বিক্রির ভিড় — কোন দিন, কোন ঘণ্টায় বিক্রি বেশি','🔥 Sales Heatmap — which days and hours sell most')+' ('+
    esc(heat.from||'…')+' → '+esc(heat.to||'…')+')</h3>'+
    '<p class="muted">'+LB('ঘর যত গাঢ়, ওই দিন-ঘণ্টায় নিট বিক্রি (ফেরত বাদে) তত বেশি — সংখ্যাও লেখা আছে, রঙই একমাত্র ইঙ্গিত নয়। ','The darker the cell, the higher the net sales (after returns) that day-hour — numbers are printed too, colour is not the only signal. ')+
    LB('ভিড়ের আগে স্টাফ ও স্টক তৈরি রাখুন, ফাঁকা সময়ে ডেলিভারি/গোছগাছ সারুন। কোটেশন ধরা হয় না; ','Keep staff and stock ready before the rush; do deliveries and tidying in quiet hours. Quotations are not counted; ')+
    LB('সময় লেখা নেই এমন পুরনো বিক্রি কোনো ঘণ্টায় অনুমান করে বসানো হয় না।','old sales with no time recorded are never guessed into an hour.')+'</p>'+
    (heat.totals.invoices?
    '<div class="cards heat-cards">'+
    '<div class="stat-card"><span>'+LB('সবচেয়ে ভিড়ের সময়','Busiest time')+'</span><strong>'+
      esc(state.lang==='en'?heat.peakCell.weekdayEn:heat.peakCell.weekdayBn)+' '+esc(heat.peakCell.hourLabel)+'</strong><small>'+
      money(heat.peakCell.net)+LB(' নিট · ',' net · ')+heat.peakCell.invoices+' invoice · '+LB('মোটের ','of total ')+
      heat.peakCell.sharePct+'%</small></div>'+
    '<div class="stat-card"><span>'+LB('সেরা দিন (দিনপ্রতি গড়ে)','Best day (per-day average)')+'</span><strong>'+
      esc(state.lang==='en'?heat.peakWeekday.en:heat.peakWeekday.bn)+'</strong><small>'+
      (heat.peakWeekday.avgPerDay==null?money(heat.peakWeekday.net)+LB(' নিট',' net'):
        LB('দিনে গড় ','avg/day ')+money(heat.peakWeekday.avgPerDay))+' · '+heat.peakWeekday.invoices+
      ' invoice</small></div>'+
    '<div class="stat-card"><span>'+LB('সেরা ঘণ্টা (সব দিন মিলে)','Best hour (all days)')+'</span><strong>'+esc(heat.peakHour.hourLabel)+'</strong><small>'+money(heat.peakHour.net)+
      LB(' নিট · ',' net · ')+heat.peakHour.invoices+' invoice</small></div>'+
    '<div class="stat-card"><span>'+LB('শীর্ষ ৩ সময়েই','Top 3 slots alone')+'</span><strong>'+heat.top3SharePct+
      '%</strong><small>'+LB('মোট নিট ','total net ')+money(heat.totals.net)+' · '+heat.totals.invoices+
      ' invoice</small></div></div>'+
    '<div class="table-wrap"><table class="table dense heat-table"><tr><th class="heat-day">'+LB('দিন','Day')+'</th>'+
    heatHours.map(function(h){return '<th>'+(h<10?'0':'')+h+'</th>';}).join('')+
    '<th class="num">'+LB('দিনের নিট','Day net')+'</th></tr>'+
    heat.weekdayRows.map(function(w){
      return '<tr><td class="heat-day"><b>'+esc(state.lang==='en'?w.en:w.bn)+'</b><br><small>'+
        (w.avgPerDay==null?w.invoices+' invoice':LB('দিনে গড় ','avg/day ')+money(w.avgPerDay))+
        '</small></td>'+
        heatHours.map(function(h){var c=heat.cells[w.dow][h];
          var isPeak=heat.peakCell&&heat.peakCell.dow===w.dow&&heat.peakCell.hour===h;
          var alpha=c.net>0?Math.min(0.85,0.08+0.77*c.net/heatMax):0;
          var bg=c.net>0?'background:rgba(14,107,58,'+alpha.toFixed(2)+');'+
              (alpha>0.45?'color:#fff;':''):
            (c.net<0?'background:rgba(180,35,24,.18);':'');
          return '<td class="heat-cell'+(isPeak?' heat-peak':'')+'" style="'+bg+
            '" title="'+esc(state.lang==='en'?w.en:w.bn)+' '+esc(heatHourLabel(h))+LB(' — নিট ',' — net ')+money(c.net)+
            ' · '+c.invoices+' invoice'+(c.returnsCount?LB(' · ফেরত ',' · returns ')+c.returnsCount+LB('টি',''):'')+'">'+
            (c.invoices||c.returnsCount?heatAmt(c.net)+(isPeak?' 🔥':''):'·')+'</td>';}).join('')+
        '<td class="num"><b>'+money(w.net)+'</b><br><small>'+w.sharePct+'%</small></td></tr>';}).join('')+
    '<tr class="heat-total"><td class="heat-day">'+LB('ঘণ্টার নিট','Hour net')+'</td>'+
    heatHours.map(function(h){var x=heat.hourRows[h];
      return '<td>'+(x.invoices||x.returnsCount?heatAmt(x.net):'·')+'</td>';}).join('')+
    '<td class="num"><b>'+money(heat.totals.net)+'</b></td></tr></table></div>'+
    '<div class="heat-legend"><span>'+LB('কম','Less')+'</span><span class="heat-scale"></span><span>'+LB('বেশি','More')+'</span>'+
    '<span class="muted">'+LB('ঘরের সংখ্যা হাজারে (k) — পুরো টাকা দেখতে ঘরে চাপ/hover করুন। 🔥 = সবচেয়ে ভিড়ের ঘর।','Cell numbers are in thousands (k) — tap/hover a cell for the full amount. 🔥 = busiest cell.')+'</span></div>'+
    '<p class="muted">'+LB('👥 স্টাফ সাজেশন: ','👥 Staffing suggestion: ')+
    heat.topSlots.slice(0,3).map(function(s){return esc(state.lang==='en'?s.weekdayEn:s.weekdayBn)+' '+
      esc(s.hourLabel)+' ('+money(s.net)+')';}).join(' · ')+
    LB(' — এই সময়গুলোতে ক্যাশিয়ার বাড়তি রাখলে লাইন কমবে।',' — an extra cashier at these times will shorten queues.')+'</p>'+
    (heat.unknown.invoices?'<p class="muted">'+LB('🕘 সময় জানা নেই: ','🕘 Time unknown: ')+heat.unknown.invoices+
      ' invoice · '+money(heat.unknown.net)+LB(' নিট — পুরনো record, কোনো ঘণ্টায় ধরা হয়নি।',' net — old records, not placed in any hour.')+'</p>':'')
    :'<p class="muted heat-empty">'+LB('এই সময়ে কোনো বিক্রি নেই — বিক্রি হলেই দিন-ঘণ্টা অনুযায়ী ভিড়ের ছবি এখানে দেখা যাবে। তারিখ বাড়িয়ে (যেমন শেষ ২৮ দিন) দেখুন।','No sales in this period — the day-hour rush picture appears once sales happen. Widen the dates (e.g. last 28 days).')+'</p>')+
    '</div>';
  var bfEl=$('branch-from'),btEl2=$('branch-to');
  if(bfEl&&!bfEl.value){var bfD=new Date();bfD.setDate(bfD.getDate()-29);
    bfEl.value=bfD.toISOString().slice(0,10);}
  if(btEl2&&!btEl2.value)btEl2.value=today;
  var branchRep=branchComparison(state,{from:bfEl?bfEl.value:'',to:btEl2?btEl2.value:''});
  var branchHtml='<div class="panel"><h3>'+LB('🏪 শাখা তুলনা — কোন শাখা কেমন চলছে','🏪 Branch Comparison — how each branch is doing')+' ('+
    esc(branchRep.from||'…')+' → '+esc(branchRep.to||'…')+')</h3>'+
    '<p class="muted">'+LB('সব শাখা মিলে নিট বিক্রি ','Net sales across branches ')+'<b>'+money(branchRep.totals.netAfterReturns)+'</b> ('+
    branchRep.totals.invoices+' invoice · '+branchRep.totals.branches+LB(' শাখা · গড় বিল ',' branches · avg bill ')+
    money(branchRep.totals.avgBasket)+')'+
    (branchRep.prevFrom?LB(' · আগের একই-দৈর্ঘ্যের সময় (',' · previous same-length period (')+esc(branchRep.prevFrom)+' → '+
      esc(branchRep.prevTo)+LB(') নিট ',') net ')+money(branchRep.totals.prevNet)+
      (branchRep.totals.netChangePct!=null?' ('+(branchRep.totals.netChangePct>=0?'▲ +':'▼ ')+
        branchRep.totals.netChangePct+'%)':''):'')+'</p>'+
    '<p class="muted">'+LB('এই browser-এ থাকা / sync হওয়া record থেকেই হিসাব — অন্য শাখার বিক্রি এখানে sync না হলে দেখাবে না। ','Calculated from records in this browser / synced here — another branch’s sales show only once synced. ')+
    LB('Branch লেখা নেই এমন পুরনো record বর্তমান শাখায়, চেনা না গেলে UNKNOWN-এ যাবে — কোনো শাখায় চুপচাপ মেশানো হয় না। কোটেশন বিক্রিতে ধরা হয় না।','Old records with no branch go to the current branch, unrecognisable ones to UNKNOWN — never silently mixed into a branch. Quotations are not counted as sales.')+'</p>'+
    (branchRep.totals.invoices||branchRep.rows.length>1?
      '<div class="table-wrap"><table class="table dense"><tr><th>'+LB('শাখা','Branch')+'</th><th>Invoice</th><th>'+LB('নিট বিক্রি','Net sales')+'</th><th>Share</th><th>'+LB('গড় বিল / দিনে নিট','Avg bill / daily net')+'</th><th>'+LB('আগের সময়ের তুলনায়','Vs previous period')+'</th><th>'+LB('লাভ (est.)','Profit (est.)')+'</th><th>'+LB('বাকি','Baki')+'</th><th>'+LB('নগদ / ডিজিটাল','Cash / digital')+'</th><th>'+LB('ফেরত','Returns')+'</th><th>'+LB('খরচ','Expenses')+'</th><th>'+LB('ক্রয়','Purchases')+'</th><th>Transfer in/out</th><th>'+LB('দিন বন্ধ / গরমিল','Day closings / variance')+'</th></tr>'+
      branchRep.rows.map(function(x){return '<tr><td><b>'+esc(x.name)+'</b> <small>'+esc(x.branchId)+
        (x.isCurrent?LB(' · এই শাখা',' · this branch'):'')+'</small><br><small>'+x.activeDayCount+LB(' সক্রিয় দিন',' active days')+
        (x.lastSale?LB(' · শেষ বিক্রি ',' · last sale ')+esc(x.lastSale):'')+'</small></td>'+
        '<td>'+x.invoices+'</td><td><b>'+money(x.netAfterReturns)+'</b><br><small>'+LB('মোট ','gross ')+money(x.gross)+'</small></td>'+
        '<td>'+x.sharePct+'%</td><td>'+money(x.avgBasket)+'<br><small>'+LB('দিনে ','per day ')+money(x.avgDailyNet)+'</small></td>'+
        '<td>'+(x.netChangePct==null?'—':(x.netChangePct>=0?'▲ +':'▼ ')+x.netChangePct+'%<br><small>'+LB('আগে ','before ')+money(x.prevNet)+'</small>')+'</td>'+
        '<td>'+money(x.profit)+'<br><small>'+x.profitMarginPct+'%</small></td>'+
        '<td>'+money(x.payments.baki)+'<br><small>'+x.bakiSharePct+'%</small></td>'+
        '<td>'+money(x.cashCollected)+' / '+money(x.digitalCollected)+'</td>'+
        '<td>'+x.returnsCount+LB('টি · −',' · −')+money(x.refunds)+'<br><small>'+x.refundRatePct+'%</small></td>'+
        '<td>'+money(x.expenses)+(x.expenseRatioPct!=null?'<br><small>'+LB('নিটের ','of net ')+x.expenseRatioPct+'%</small>':'')+'</td>'+
        '<td>'+money(x.purchaseValue)+'<br><small>'+LB('বাকি +','due +')+money(x.purchaseDueAdded)+'</small></td>'+
        '<td>'+money(x.transfersIn)+' / '+money(x.transfersOut)+'</td>'+
        '<td>'+x.closings+LB(' দিন',' days')+'<br><small>'+LB('গরমিল ','variance ')+money(x.closingVariance)+'</small></td></tr>';}).join('')+
      '</table></div>'
      :'<p class="muted">'+LB('এই সময়ে কোনো বিক্রি নেই — বিক্রি হলেই শাখা অনুযায়ী তুলনা দেখা যাবে। অন্য শাখা যোগ হলে তার record sync হলেই এখানে আসবে।','No sales in this period — branch comparison appears once sales happen. A new branch appears here once its records sync.')+'</p>')+'</div>';
  var pfEl=$('pnl-from'),ptEl=$('pnl-to');
  if(pfEl&&!pfEl.value)pfEl.value=today.slice(0,8)+'01';
  if(ptEl&&!ptEl.value)ptEl.value=today;
  var pl=buildProfitLoss(state,{from:pfEl?pfEl.value:'',to:ptEl?ptEl.value:''});
  function plRow(label,amt,cls,note){return '<tr'+(cls?' class="'+cls+'"':'')+'><td>'+label+
    (note?' <small class="muted">'+note+'</small>':'')+'</td><td class="num">'+
    (amt<0?'−'+money(-amt):money(amt))+'</td></tr>';}
  function plDelta(v){return v==null?'':' ('+(v>=0?'▲ +':'▼ ')+v+'%)';}
  var pnlHtml='<div class="panel"><h3>'+LB('🧮 লাভ-ক্ষতি হিসাব','🧮 Profit &amp; Loss')+' — '+
    esc(pl.from||'…')+' → '+esc(pl.to||'…')+'</h3>'+
    '<p class="muted">'+LB('VAT বাদ দিয়ে আসল আয় থেকে হিসাব — VAT সরকারের টাকা, দোকানের আয় নয়। ','Calculated from real income excluding VAT — VAT is the government’s money, not the shop’s income. ')+
    LB('ক্রয়, সাপ্লায়ার পরিশোধ, পেটি ক্যাশ আর বাকি আদায় লাভের হিসাবে ঢোকে না (ওগুলো হিসাব খাতায় আছে), ','Purchases, supplier payments, petty cash and baki collection do not enter the profit calculation (they are in the day-book), ')+
    LB('তাই একই টাকা দুইবার ধরা হয় না।','so the same money is not counted twice.')+'</p>'+
    '<div class="cards pl-cards">'+
    '<div class="stat-card"><span>'+LB('নিট বিক্রি (VATসহ)','Net sales (incl. VAT)')+'</span><strong>'+money(pl.netSalesInclVat)+'</strong><small>'+
      pl.invoices+' invoice · '+LB('ফেরত','returns')+' −'+money(pl.refunds)+(pl.prev?plDelta(pl.prev.netSalesChangePct)+' '+LB('আগের সময়ের তুলনায়','vs previous period'):'')+'</small></div>'+
    '<div class="stat-card"><span>'+LB('মোট লাভ','Gross profit')+'</span><strong>'+money(pl.grossProfit)+'</strong><small>'+
      (pl.grossMarginPct==null?'—':pl.grossMarginPct+'% margin')+(pl.prev?plDelta(pl.prev.grossProfitChangePct):'')+'</small></div>'+
    '<div class="stat-card'+(pl.netProfit<0?' pl-loss':'')+'"><span>'+LB('নিট লাভ','Net profit')+'</span><strong>'+money(pl.netProfit)+'</strong><small>'+
      (pl.netMarginPct==null?'—':pl.netMarginPct+'% net margin')+' · '+LB('খরচ','expenses')+' −'+money(pl.expenses)+(pl.prev?plDelta(pl.prev.netProfitChangePct):'')+'</small></div>'+
    '<div class="stat-card"><span>'+LB('দিনে গড় নিট বিক্রি','Average daily net sales')+'</span><strong>'+(pl.avgDailyNetSales==null?'—':money(pl.avgDailyNetSales))+'</strong><small>'+
      (pl.breakEvenDailyExVat==null?LB('Break-even: margin ধনাত্মক হলে দেখাবে','Break-even: shows when margin is positive'):LB('Break-even দিনে (VAT ছাড়া) ','Break-even per day (ex-VAT) ')+money(pl.breakEvenDailyExVat))+'</small></div></div>'+
    (pl.invoices||pl.expenses||pl.purchaseCount?
    '<div class="table-wrap"><table class="table dense pl-table">'+
    plRow(LB('মোট বিক্রি (discount-এর আগে)','Gross sales (before discount)'),pl.grossSubtotal)+
    (pl.discount?plRow('Discount',-pl.discount):'')+
    (pl.couponDiscount?plRow('Coupon discount',-pl.couponDiscount):'')+
    plRow(LB('বিক্রি মোট (VATসহ)','Sales total (incl. VAT)'),pl.salesTotal,'pl-sub')+
    (pl.refunds?plRow(LB('ফেরত','Returns'),-pl.refunds,'',pl.returnsCount+LB('টি','')+(pl.nonRestockRefund?LB(' · restock ছাড়া ',' · no restock ')+money(pl.nonRestockRefund):'')):'')+
    plRow(LB('নিট বিক্রি (VATসহ)','Net sales (incl. VAT)'),pl.netSalesInclVat,'pl-sub')+
    plRow(LB('VAT (আদায় − ফেরতের VAT)','VAT (collected − return VAT)'),-pl.netVat,'',LB('আয় নয়','not income'))+
    plRow(LB('নিট আয় (VAT ছাড়া)','Net revenue (ex-VAT)'),pl.netRevenueExVat,'pl-sub')+
    plRow(LB('পণ্যের খরচ / COGS','Cost of goods / COGS'),-pl.cogsGross)+
    (pl.restockCogs?plRow(LB('Restock ফেরতে COGS ফেরত','COGS back on restocked returns'),pl.restockCogs):'')+
    plRow(LB('মোট লাভ','Gross profit'),pl.grossProfit,'pl-total',pl.grossMarginPct==null?'':pl.grossMarginPct+'%')+
    plRow(LB('পরিচালন খরচ','Operating expenses'),-pl.expenses,'',pl.expenseCount+' voucher')+
    (pl.expensesByHead||[]).map(function(h){return plRow('&nbsp;&nbsp;· '+esc(h.label),-h.total,'pl-detail',h.count+LB('টি',''));}).join('')+
    (pl.stockLoss?plRow(LB('স্টক বাদ/ঘাটতি (non-cash)','Stock write-off/shortage (non-cash)'),-pl.stockLoss):'')+
    (pl.stockGain?plRow(LB('গণনায় বেশি (non-cash)','Count over (non-cash)'),pl.stockGain):'')+
    plRow(pl.netProfit<0?LB('নিট ক্ষতি','Net loss'):LB('নিট লাভ','Net profit'),pl.netProfit,'pl-total '+(pl.netProfit<0?'pl-neg':'pl-pos'),pl.netMarginPct==null?'':pl.netMarginPct+'%')+
    '</table></div>'+
    '<p class="muted">Memo: '+LB('এই সময়ে ক্রয় ','purchases this period ')+money(pl.purchaseValue)+LB(' (খরচ নয় — স্টকে গেছে)',' (not an expense — went into stock)')+
    (pl.purchaseReturns?LB(' · সাপ্লায়ার ফেরত ',' · supplier returns ')+money(pl.purchaseReturns):'')+
    (pl.cogsUnknownLines?' · ⚠️ '+pl.cogsUnknownLines+LB('টি পুরনো line-এ cost লেখা নেই, COGS কম দেখাতে পারে',' old lines have no cost written, COGS may show low'):'')+'</p>'+
    '<h3 style="margin-top:14px">'+LB('🧾 VAT সারাংশ','🧾 VAT summary')+'</h3>'+
    '<div class="table-wrap"><table class="table dense pl-table"><tr><th>'+LB('VAT হার','VAT rate')+'</th><th class="num">'+LB('ভিত্তি (VAT ছাড়া)','Base (ex-VAT)')+'</th><th class="num">VAT</th><th class="num">'+LB('মোট (VATসহ)','Total (incl. VAT)')+'</th></tr>'+
    (pl.vatRates.length?pl.vatRates.map(function(v){return '<tr><td>'+v.rate+'%</td><td class="num">'+money(v.baseExVat)+'</td><td class="num">'+money(v.vat)+'</td><td class="num">'+money(v.totalInclVat)+'</td></tr>';}).join('')
      :'<tr><td colspan="4" class="muted">'+LB('এই সময়ে বিক্রি নেই।','No sales in this period.')+'</td></tr>')+
    '<tr><td>'+LB('আদায় করা VAT (output)','VAT collected (output)')+'</td><td class="num" colspan="2">'+money(pl.vatCollected)+'</td><td class="num"><small>'+LB('বিক্রি থেকে','from sales')+'</small></td></tr>'+
    (pl.returnVat?'<tr><td>'+LB('− বিক্রি ফেরতের VAT','− Sales return VAT')+'</td><td class="num" colspan="2">−'+money(pl.returnVat)+'</td><td></td></tr>':'')+
    '<tr><td>'+LB('− ক্রয়ের input VAT (credit)','− Purchase input VAT (credit)')+'</td><td class="num" colspan="2">−'+money(pl.inputVat)+'</td><td class="num"><small>'+(pl.inputVatTracked?(pl.purchasesWithVat+'/'+pl.purchaseCount+LB(' ক্রয়ে VAT লেখা আছে',' purchases have VAT written')):LB('কোনো ক্রয়ে VAT লেখা নেই','No purchase has VAT written'))+'</small></td></tr>'+
    (pl.purchaseReturnVat?'<tr><td>'+LB('+ সাপ্লায়ার ফেরতে VAT credit উল্টেছে','+ VAT credit reversed on supplier returns')+'</td><td class="num" colspan="2">+'+money(pl.purchaseReturnVat)+'</td><td></td></tr>':'')+
    '<tr class="pl-total"><td>'+(pl.vatPayable<0?LB('VAT credit সামনে যাবে','VAT credit carry-forward'):LB('দেয় VAT (আনুমানিক)','VAT payable (estimated)'))+'</td><td class="num" colspan="2">'+money(Math.abs(pl.vatPayable))+'</td><td class="num"><small>'+(pl.vatPayable<0?LB('input VAT বেশি — পরের সময়ে বাদ যাবে','input VAT is higher — deduct next period'):LB('আদায় − ফেরত − input VAT','collected − returns − input VAT'))+'</small></td></tr></table></div>'+
    '<p class="muted">'+(pl.inputVatTracked&&pl.inputVatCoveragePct<100
      ?'⚠️ '+LB('এই সময়ের মাত্র ','Only ')+pl.inputVatCoveragePct+LB('% ক্রয়ে VAT লেখা আছে — বাকিগুলোতে ক্রয়ের সময় VAT হার বসালে হিসাব ঠিক হবে। ','% of purchases this period have VAT written — enter the VAT rate at purchase time for the rest to fix the account. ')
      :'')+LB('এটা হিসাবরক্ষকের জন্য আনুমানিক অঙ্ক — Mushak রিটার্ন নয়; আসল রিটার্নে Mushak ৬.৩ চালান মিলিয়ে নিন।','This is an estimated figure for the accountant — not a Mushak return; reconcile with Mushak 6.3 challans for the real return.')+'</p>'
    :'<p class="muted">'+LB('এই সময়ে বিক্রি বা খরচ নেই — বিক্রি হলেই লাভ-ক্ষতির হিসাব এখানে আসবে। তারিখ বদলে আগের সময় দেখুন।','No sales or expenses in this period — the profit & loss account appears once sales happen. Change the dates to see an earlier period.')+'</p>')+
    '</div>';
  var reg=vatRegisters(state,{from:pfEl?pfEl.value:'',to:ptEl?ptEl.value:''});
  function regAmt(v){return v==null?'<span class="muted">—</span>'
    :(v<0?'−'+money(-v):money(v));}
  var regHtml='<div class="panel"><h3>'+LB('📚 মূসক রেজিস্টার','📚 Mushak-style VAT Registers')+' — '+
    esc(reg.from||'…')+' → '+esc(reg.to||'…')+'</h3>'+
    '<p class="muted">'+LB('লাভ-ক্ষতির একই তারিখের হিসাব: <b>৬.১ ক্রয় রেজিস্টার</b> (সাপ্লায়ার চালানসহ, ফেরত debit note ঋণাত্মক) আর ','Same dates as Profit &amp; Loss: <b>6.1 purchase register</b> (with supplier challans, return debit notes negative) and ')+
    LB('<b>৬.২ বিক্রয় রেজিস্টার</b> (invoice অনুযায়ী, ফেরত credit note ঋণাত্মক)। দুই রেজিস্টারের VAT বিয়োগফলই উপরের দেয় VAT — ','<b>6.2 sales register</b> (by invoice, return credit notes negative). The difference between the two registers’ VAT is the payable VAT above — ')+
    LB('হিসাবরক্ষককে CSV দিলে তিনি মিলিয়ে নিতে পারবেন। এটা <b>আনুমানিক working register</b>, অফিসিয়াল NBR মূসক রেজিস্টার/৯.১ রিটার্ন নয়।','give the CSV to your accountant to reconcile. This is an <b>estimated working register</b>, not the official NBR Mushak register/9.1 return.')+'</p>'+
    '<div class="abc-chips">'+
    '<span class="chip">'+LB('৬.১ ক্রয় VAT (credit)','6.1 purchase VAT (credit)')+': <b>'+money(reg.purchaseTotals.vat)+'</b> · '+reg.purchaseTotals.count+' '+LB('লাইন','lines')+'</span>'+
    '<span class="chip">'+LB('৬.২ বিক্রয় VAT','6.2 sales VAT')+': <b>'+money(reg.salesTotals.vat)+'</b> · '+reg.salesTotals.count+' '+LB('লাইন','lines')+'</span>'+
    '<span class="chip '+(reg.netVatPayable>0?'chip-amber':'chip-on')+'">'+
      (reg.netVatPayable<0?LB('Credit সামনে যাবে: ','Credit carry-forward: ')+'<b>'+money(reg.vatCarryForward)+'</b>'
        :LB('দেয় VAT (আনুমানিক): ','VAT payable (estimated): ')+'<b>'+money(reg.vatPayableDue)+'</b>')+'</span>'+
    (reg.untrackedPurchases?'<span class="chip chip-off">⚠️ '+reg.untrackedPurchases+
      LB('টি ক্রয়ে VAT লেখা নেই (',' purchases have no VAT written (')+money(reg.untrackedValue)+LB(') — credit ধরা হয়নি',') — no credit taken')+'</span>':'')+
    '</div>'+
    '<h3 style="margin-top:12px">'+LB('মূসক ৬.১-ধাঁচের ক্রয় রেজিস্টার','Mushak 6.1-style purchase register')+'</h3>'+
    (reg.purchaseRows.length?'<div class="table-wrap"><table class="table dense reg-table"><tr><th>'+LB('ক্রমিক','Serial')+'</th><th>'+LB('তারিখ','Date')+'</th><th>'+LB('সাপ্লায়ার / পণ্য','Supplier / product')+'</th><th>'+LB('চালান / Ref','Challan / ref')+'</th><th class="num">'+LB('পরিমাণ','Qty')+'</th><th class="num">'+LB('VAT হার','VAT rate')+'</th><th class="num">'+LB('ভিত্তি (VAT ছাড়া)','Base (ex-VAT)')+'</th><th class="num">Input VAT</th><th class="num">'+LB('মোট (VATসহ)','Total (incl. VAT)')+'</th></tr>'+
      reg.purchaseRows.slice(0,50).map(function(r,i){return '<tr'+(r.totalInclVat<0?' class="reg-neg"':'')+'><td class="reg-serial">'+(i+1)+'</td><td>'+esc(r.date)+'</td><td><b>'+esc(r.party)+'</b><br><small>'+esc(r.product)+(r.type==='debit_note'?' · ↩️ debit note':'')+'</small></td><td>'+esc(r.ref||'—')+'</td><td class="num">'+r.qty+'</td><td class="num">'+(r.rate==null?'—':r.rate+'%')+'</td><td class="num">'+regAmt(r.baseExVat)+'</td><td class="num">'+regAmt(r.vat)+'</td><td class="num">'+regAmt(r.totalInclVat)+'</td></tr>';}).join('')+
      '<tr class="pl-total"><td colspan="6">'+LB('মোট','Total')+'</td><td class="num">'+money(reg.purchaseTotals.baseExVat)+'</td><td class="num">'+money(reg.purchaseTotals.vat)+'</td><td class="num">'+money(reg.purchaseTotals.totalInclVat)+'</td></tr></table></div>'+
      (reg.purchaseRows.length>50?'<p class="muted">'+LB('প্রথম ৫০ লাইন দেখানো হচ্ছে — পুরোটা Mushak CSV-তে পাবেন।','Showing the first 50 lines — the full list is in the Mushak CSV.')+'</p>':'')
      :'<p class="muted">'+LB('এই সময়ে ক্রয় নেই — ক্রয়ের সময় VAT হার ও সাপ্লায়ার চালান নম্বর বসালে রেজিস্টার নিজে তৈরি হবে।','No purchases in this period — enter the VAT rate and supplier challan number when purchasing and the register builds itself.')+'</p>')+
    '<h3 style="margin-top:14px">'+LB('মূসক ৬.২-ধাঁচের বিক্রয় রেজিস্টার','Mushak 6.2-style sales register')+'</h3>'+
    (reg.salesRows.length?'<div class="table-wrap"><table class="table dense reg-table"><tr><th>'+LB('ক্রমিক','Serial')+'</th><th>'+LB('তারিখ','Date')+'</th><th>'+LB('কাস্টমার','Customer')+'</th><th>Invoice / Ref</th><th class="num">'+LB('ভিত্তি (VAT ছাড়া)','Base (ex-VAT)')+'</th><th class="num">Output VAT</th><th class="num">'+LB('মোট (VATসহ)','Total (incl. VAT)')+'</th></tr>'+
      reg.salesRows.slice(0,50).map(function(r,i){return '<tr'+(r.totalInclVat<0?' class="reg-neg"':'')+'><td class="reg-serial">'+(i+1)+'</td><td>'+esc(r.date)+'</td><td>'+esc(r.party)+(r.type==='credit_note'?' <small>↩️ credit note</small>':'')+'</td><td>'+esc(r.ref||'—')+'</td><td class="num">'+regAmt(r.baseExVat)+'</td><td class="num">'+regAmt(r.vat)+'</td><td class="num">'+regAmt(r.totalInclVat)+'</td></tr>';}).join('')+
      '<tr class="pl-total"><td colspan="4">'+LB('মোট','Total')+'</td><td class="num">'+money(reg.salesTotals.baseExVat)+'</td><td class="num">'+money(reg.salesTotals.vat)+'</td><td class="num">'+money(reg.salesTotals.totalInclVat)+'</td></tr></table></div>'+
      (reg.salesRows.length>50?'<p class="muted">'+LB('প্রথম ৫০ লাইন দেখানো হচ্ছে — পুরোটা Mushak CSV-তে পাবেন।','Showing the first 50 lines — the full list is in the Mushak CSV.')+'</p>':'')
      :'<p class="muted">'+LB('এই সময়ে বিক্রি নেই — বিক্রি হলেই invoice অনুযায়ী রেজিস্টার তৈরি হবে।','No sales in this period — the invoice-wise register builds itself once sales happen.')+'</p>')+
    '</div>';
  var bs=buildBalanceSheet(state,{asOf:today,drawerCash:drawer.expected});
  function bsRow(l){return '<tr><td>'+esc(state.lang==='en'?(l.en||l.bn):l.bn)+
    ((state.lang==='en'?l.noteEn:l.note)?' <small class="muted">'+esc(state.lang==='en'?l.noteEn:l.note)+'</small>':'')+
    '</td><td class="num">'+(l.amount<0?'−'+money(-l.amount):money(l.amount))+
    '</td><td class="num muted">'+l.sharePct+'%</td></tr>';}
  var bsComp=[[LB('মজুদ','Inventory'),bs.assetLines[0].amount,'#0e6b3a'],
    [LB('বাকি পাওনা','Baki receivable'),bs.assetLines[1].amount,'#e8a020'],
    [LB('ব্যাংক/ড্রয়ার','Bank/drawer'),round2(bs.assetLines[2].amount+bs.assetLines[3].amount),'#174ea6'],
    [LB('সম্পদ','Fixed assets'),bs.assetLines[6].amount,'#7a5af8'],
    [LB('অন্যান্য','Other'),round2(bs.assetLines[4].amount+bs.assetLines[5].amount),'#98a2b3']]
    .filter(function(x){return x[1]>0;});
  var bsCompTotal=bsComp.reduce(function(a,x){return a+x[1];},0);
  var bsHtml='<div class="panel"><h3>'+LB('⚖️ ব্যালান্স শিট','⚖️ Balance Sheet')+' — '+
    LB('দোকানের মোট সম্পদ, দায় ও মালিকানা','the shop’s total assets, liabilities and ownership')+' ('+LB('আজ','today')+' '+esc(today)+')</h3>'+
    '<p class="muted">'+LB('এখন এই মুহূর্তে দোকানের ছবি: <b>সম্পদ = দায় + মালিকানা</b>। ','A picture of the shop at this moment: <b>assets = liabilities + ownership</b>. ')+
    LB('মজুদ <b>cost দরে</b> (বিক্রয়মূল্য নিচে memo), অপেক্ষমাণ চেক ও VAT আনুমানিক ','Inventory <b>at cost</b> (selling price in the memo below); pending cheques and estimated VAT are ')+
    LB('মোটে ধরা হয়নি — নইলে একই টাকা দুইবার হতো। মালিকানা = সম্পদ − দায় ','not in the total — otherwise the same money would count twice. Ownership = assets − liabilities ')+
    LB('(মূলধন ও জমা লাভ মিলিয়ে অবশিষ্ট)। ব্যাংক ঋণ নিতে বা অংশীদার বোঝাতে ','(capital plus accumulated profit, the residual). For a bank loan or to explain to a partner, ')+
    LB('এই ছবিই প্রথমে লাগে।','this picture is the first thing needed.')+'</p>'+
    '<div class="cards pl-cards">'+
    '<div class="stat-card"><span>'+LB('মোট সম্পদ','Total assets')+'</span><strong>'+
      money(bs.totalAssets)+'</strong><small>'+LB('চলতি সম্পদ ','Current assets ')+
      money(bs.currentAssets)+'</small></div>'+
    '<div class="stat-card"><span>'+LB('মোট দায়','Total liabilities')+'</span><strong>'+
      money(bs.totalLiabilities)+'</strong><small>'+
      (bs.debtRatioPct==null?'—':LB('সম্পদের ','')+bs.debtRatioPct+'%'+LB('',' of assets'))+
      '</small></div>'+
    '<div class="stat-card'+(bs.equity<0?' pl-loss':'')+
      '"><span>'+LB('মালিকানা','Net worth')+'</span><strong>'+money(bs.equity)+
      '</strong><small>'+(bs.equityRatioPct==null?'—'
        :LB('সম্পদের ','')+bs.equityRatioPct+'%'+LB(' নিজের',' own'))+'</small></div>'+
    '<div class="stat-card'+(bs.workingCapital<0?' pl-loss':'')+
      '"><span>'+LB('কার্যকরী মূলধন','Working capital')+'</span><strong>'+
      money(bs.workingCapital)+'</strong><small>'+
      (bs.currentRatio==null?LB('দায় নেই — অনুপাত প্রযোজ্য নয়','No liabilities — ratio not applicable')
        :'Current ratio '+bs.currentRatio+' : 1'+
         (bs.currentRatio>=1.5?LB(' ✅ সুস্থ',' ✅ Healthy'):bs.currentRatio>=1
           ?LB(' ⚠️ টানটান',' ⚠️ Tight'):LB(' 🔴 চলতি দায় চলতি সম্পদের বেশি',' 🔴 Current liabilities exceed current assets')))+
      '</small></div></div>'+
    (bsCompTotal>0?'<div class="bs-comp" role="img" aria-label="'+LB('সম্পদের ভাগ: ','Asset mix: ')+
      bsComp.map(function(x){return x[0]+' '+
        Math.round(x[1]/bsCompTotal*100)+'%';}).join(', ')+'">'+
      bsComp.map(function(x){return '<span style="width:'+
        Math.max(2,x[1]/bsCompTotal*100)+'%;background:'+x[2]+
        '" title="'+esc(x[0])+' '+money(x[1])+'"></span>';}).join('')+
      '</div><div class="bs-legend">'+bsComp.map(function(x){
        return '<span><i style="background:'+x[2]+'"></i>'+esc(x[0])+' '+
          Math.round(x[1]/bsCompTotal*100)+'%</span>';}).join('')+'</div>':'')+
    '<div class="grid-2 bs-grid">'+
    '<div class="table-wrap"><table class="table dense pl-table bs-table">'+
    '<tr><th>'+LB('সম্পদ','Assets')+'</th><th class="num">'+LB('টাকা','Amount')+'</th><th class="num">'+LB('ভাগ','Share')+'</th></tr>'+
    bs.assetLines.map(bsRow).join('')+
    '<tr class="pl-total"><td>'+LB('মোট সম্পদ','Total assets')+'</td><td class="num">'+
    money(bs.totalAssets)+'</td><td class="num">100%</td></tr></table></div>'+
    '<div class="table-wrap"><table class="table dense pl-table bs-table">'+
    '<tr><th>'+LB('দায় ও মালিকানা','Liabilities &amp; equity')+'</th>'+
    '<th class="num">'+LB('টাকা','Amount')+'</th><th class="num">'+LB('ভাগ','Share')+'</th></tr>'+
    bs.liabilityLines.map(bsRow).join('')+
    '<tr class="pl-sub"><td>'+LB('মোট দায়','Total liabilities')+'</td><td class="num">'+
    money(bs.totalLiabilities)+'</td><td class="num">100%</td></tr>'+
    '<tr><td><b>'+LB('মালিকানা (অবশিষ্ট)','Ownership (residual)')+'</b> <small class="muted">'+LB('মূলধন + জমা লাভ','capital + accumulated profit')+'</small></td>'+
    '<td class="num"><b>'+money(bs.equity)+'</b></td><td class="num muted">'+
    (bs.equityRatioPct==null?'—':bs.equityRatioPct+'%')+'</td></tr>'+
    '<tr class="pl-total"><td>'+LB('দায় + মালিকানা ','Liabilities + ownership ')+(bs.balanced?LB('✅ মিলেছে','✅ Balanced'):LB('🔴 মেলেনি','🔴 Not balanced'))+
    '</td><td class="num">'+money(round2(bs.totalLiabilities+bs.equity))+
    '</td><td class="num"></td></tr></table></div></div>'+
    '<p class="muted">'+LB('Memo (মোটে ধরা হয়নি): মজুদ বিক্রয়মূল্যে ','Memo (not in total): inventory at selling price ')+
    money(bs.memo.inventoryAtRetail)+' ('+LB('সম্ভাব্য মার্জিন ','possible margin ')+
    money(bs.memo.potentialMargin)+') · '+LB('অপেক্ষমাণ চেক পাওনা ','pending cheques receivable ')+
    money(bs.memo.pendingChequesIn)+' / '+LB('দেয় ','payable ')+money(bs.memo.pendingChequesOut)+
    LB(' (বাকি/সাপ্লায়ার দায়ে আগেই আছে) · খোলা PO অঙ্গীকার ',' (already in baki/supplier liabilities) · open PO commitment ')+
    money(bs.memo.openPurchaseOrders)+' · '+LB('VAT দেয় আনুমানিক (সর্বমোট) ','estimated VAT payable (all-time) ')+
    money(Math.max(0,bs.memo.vatPayableEstimate))+
    LB(' (NBR-এ পরিশোধ লেখার ব্যবস্থা এলে দায়ে ঢুকবে)',' (enters liabilities once NBR payment recording exists)')+'</p>'+
    (state.lang==='en'?(bs.warningsEn||bs.warnings):bs.warnings).map(function(w){return '<p class="bs-warn">⚠️ '+esc(w)+'</p>';}).join('')+
    '</div>';

  var cfFlow=buildCashFlow(state,{from:pfEl?pfEl.value:'',to:ptEl?ptEl.value:''});
  function cfAmt(v){return v<0?'−'+money(-v):money(v);}
  var cfMaxDay=Math.max.apply(null,[1].concat(cfFlow.daily.map(function(d){
    return Math.abs(d.net);})));
  var cfHtml='<div class="panel"><h3>'+LB('💧 নগদ প্রবাহ','💧 Cash Flow')+' — '+
    esc(cfFlow.from||'…')+' → '+esc(cfFlow.to||'…')+'</h3>'+
    '<p class="muted">'+LB('লাভ আর নগদ এক নয়: এই প্যানেলে <b>আসলে টাকা ','Profit and cash are not the same: this panel shows <b>where money actually ')+
    LB('কোথা থেকে এলো, কোথায় গেল</b> (লাভ-ক্ষতির একই তারিখ)। বাকি দেওয়া, ','came from and where it went</b> (same dates as Profit &amp; Loss). Baki given, ')+
    LB('সাপ্লায়ার বাকি, অবচয় — non-cash, এখানে নেই। ড্রয়ার↔ব্যাংক জমা/তোলা ','supplier due and depreciation are non-cash, not here. Drawer↔bank deposits/withdrawals are ')+
    LB('অভ্যন্তরীণ সরানো, নিটে ধরা হয়নি (শুধু ফি)।','internal transfers, not in the net (fee only).')+'</p>'+
    '<div class="cards pl-cards">'+
    '<div class="stat-card'+(cfFlow.operatingNet<0?' pl-loss':'')+
      '"><span>'+LB('পরিচালন নিট','Operating net')+'</span><strong>'+
      cfAmt(cfFlow.operatingNet)+'</strong><small>'+LB('বিক্রি+আদায় − ক্রয়/খরচ/ফেরত','sales+collections − purchases/expenses/returns')+'</small></div>'+
    '<div class="stat-card'+(cfFlow.netChange<0?' pl-loss':'')+
      '"><span>'+LB('মোট নগদ পরিবর্তন','Net cash change')+'</span><strong>'+
      cfAmt(cfFlow.netChange)+'</strong><small>'+LB('ঢুকেছে ','in ')+money(cfFlow.totalIn)+
      ' · '+LB('বেরিয়েছে ','out ')+money(cfFlow.totalOut)+'</small></div>'+
    '<div class="stat-card"><span>'+LB('দিনে গড় নিট','Average daily net')+'</span><strong>'+
      (cfFlow.avgDailyNet==null?'—':cfAmt(cfFlow.avgDailyNet))+
      '</strong><small>'+cfFlow.positiveDays+' '+LB('দিন ধনাত্মক','positive days')+' · '+
      cfFlow.negativeDays+' '+LB('দিন ঋণাত্মক','negative days')+'</small></div>'+
    '<div class="stat-card"><span>'+LB('সেরা / খারাপ দিন','Best / worst day')+'</span><strong>'+
      (cfFlow.bestDay?cfAmt(cfFlow.bestDay.net):'—')+'</strong><small>'+
      (cfFlow.bestDay?esc(cfFlow.bestDay.date):'')+
      (cfFlow.worstDay?' · '+LB('খারাপ ','worst ')+esc(cfFlow.worstDay.date)+' '+
        cfAmt(cfFlow.worstDay.net):'')+'</small></div></div>'+
    (cfFlow.totalIn||cfFlow.totalOut?
    '<div class="cf-bar" role="img" aria-label="'+LB('ঢুকেছে ','in ')+money(cfFlow.totalIn)+
      LB(', বেরিয়েছে ',', out ')+money(cfFlow.totalOut)+'"><span class="cf-in" style="width:'+
      Math.max(2,cfFlow.totalIn/Math.max(1,cfFlow.totalIn+cfFlow.totalOut)*100)+
      '%"></span><span class="cf-out" style="width:'+
      Math.max(2,cfFlow.totalOut/Math.max(1,cfFlow.totalIn+cfFlow.totalOut)*100)+
      '%"></span></div><div class="bs-legend"><span><i style="background:#0e6b3a"></i>'+LB('ঢুকেছে ','in ')+
      money(cfFlow.totalIn)+'</span><span><i style="background:#c0392b"></i>'+LB('বেরিয়েছে ','out ')+
      money(cfFlow.totalOut)+'</span></div>'+
    '<div class="table-wrap"><table class="table dense pl-table cf-table">'+
    '<tr><th>'+LB('খাত','Item')+'</th><th class="num">'+LB('টাকা','Amount')+'</th></tr>'+
    cfFlow.lines.filter(function(l){return l.amount;}).map(function(l){
      return '<tr><td>'+esc(state.lang==='en'?l.en:l.bn)+
        '</td><td class="num">'+cfAmt(l.amount)+'</td></tr>';}).join('')+
    '<tr class="pl-sub"><td>'+LB('পরিচালন নিট','Operating net')+'</td><td class="num">'+
      cfAmt(cfFlow.operatingNet)+'</td></tr>'+
    '<tr class="pl-total"><td>'+LB('মোট নগদ পরিবর্তন','Net cash change')+'</td><td class="num">'+
      cfAmt(cfFlow.netChange)+'</td></tr></table></div>'+
    (cfFlow.methodRows.length?'<div class="abc-chips">'+cfFlow.methodRows.map(
      function(m){return '<span class="chip">'+esc(m.method)+': <b>'+
        cfAmt(m.net)+'</b> <small>(+'+money(m.in)+' / −'+money(m.out)+
        ')</small></span>';}).join('')+'</div>':'')+
    (cfFlow.daily.length?'<div class="cf-days" role="img" aria-label="'+LB('দিন অনুযায়ী নিট নগদ','Net cash by day')+'">'+
      cfFlow.daily.slice(-31).map(function(d){
        return '<span class="cf-day" title="'+esc(d.date)+' '+LB('নিট','net')+' '+cfAmt(d.net)+
          ' · '+LB('জমা','cumulative')+' '+cfAmt(d.cumulative)+'"><i class="'+
          (d.net<0?'cf-neg':'cf-pos')+'" style="height:'+
          Math.max(8,Math.abs(d.net)/cfMaxDay*100)+'%"></i><small>'+
          esc(d.date.slice(8))+'</small></span>';}).join('')+
      '</div><p class="muted">'+LB('শেষ ','Net of the last ')+Math.min(31,cfFlow.daily.length)+
      LB(' লেনদেনের দিনের নিট (সবুজ ধনাত্মক, লাল ঋণাত্মক) — বারে চাপ/hover করলে তারিখ ও জমা নিট দেখাবে।',' transaction days (green positive, red negative) — press/hover a bar for date and cumulative net.')+'</p>':'')
    :'<p class="cf-empty">'+LB('💧 এই সময়ে নগদ লেনদেন নেই — বিক্রি, বাকি আদায় বা খরচ লিখলেই প্রবাহের ছবি তৈরি হবে। তারিখ বদলে দেখুন।','💧 No cash transactions in this period — write a sale, baki collection or expense and the flow picture builds. Try different dates.')+'</p>')+
    '<p class="muted">'+LB('Memo (নিটে ধরা হয়নি): বাকি দেওয়া ','Memo (not in net): baki given ')+
    money(cfFlow.memo.bakiGiven)+' · '+LB('সাপ্লায়ার বাকি বেড়েছে ','supplier due increased ')+
    money(cfFlow.memo.supplierDueAdded)+' · '+LB('ড্রয়ার↔অ্যাকাউন্ট অভ্যন্তরীণ ','drawer↔account internal ')+
    money(cfFlow.memo.internalPrincipal)+
    (cfFlow.memo.assetPurchases?' · '+LB('সম্পদ কেনা (register) ','asset purchases (register) ')+
      money(cfFlow.memo.assetPurchases):'')+
    (cfFlow.memo.disposalProceeds?' · '+LB('সম্পদ বিক্রি ','asset sales ')+
      money(cfFlow.memo.disposalProceeds):'')+'</p>'+
    (state.lang==='en'?(cfFlow.warningsEn||cfFlow.warnings):cfFlow.warnings).map(function(w){return '<p class="bs-warn">⚠️ '+
      esc(w)+'</p>';}).join('')+'</div>';

  var fr=buildFinancialRatios(state,{from:pfEl?pfEl.value:'',
    to:ptEl?ptEl.value:'',asOf:today,drawerCash:drawer.expected});
  function frVal(r){return r.value==null?'—'
    :r.unit==='%'?r.value+'%':r.unit==='x'?r.value+' : 1'
    :r.value+' '+LB('দিন','days');}
  function frChip(r){var m={good:[LB('✅ সুস্থ','✅ Healthy'),'fr-good'],
      watch:[LB('⚠️ নজর দিন','⚠️ Watch'),'fr-watch'],risk:[LB('🔴 ঝুঁকি','🔴 Risk'),'fr-risk'],
      na:[LB('— তথ্য নেই','— No data'),'fr-na']}[r.status];
    return '<span class="fr-chip '+m[1]+'">'+m[0]+'</span>';}
  var frGroups=[];fr.ratios.forEach(function(r){
    if(frGroups.indexOf(r.group)<0)frGroups.push(r.group);});
  var frHtml='<div class="panel"><h3>'+LB('🩺 আর্থিক স্বাস্থ্য — লাভ, তারল্য, দায় ও নগদ চক্র এক নজরে','🩺 Financial Ratios — profit, liquidity, leverage and cash cycle at a glance')+'</h3>'+
    '<p class="muted">'+LB('উপরের তিন হিসাব (লাভ-ক্ষতি, ব্যালান্স শিট, নগদ ','Ratios combining the three statements above (profit &amp; loss, balance sheet, cash ')+
    LB('প্রবাহ) মিলিয়ে অনুপাত — একই তারিখের সময়, ব্যালান্স আজকের। ','flow) — same date period, balance as of today. ')+
    LB('মানদণ্ডগুলো সুপার শপের সাধারণ নিয়ম (rule of thumb), চূড়ান্ত ','Benchmarks are super-shop rules of thumb, not a final ')+
    LB('রায় নয়: 🔴 দেখলে ওই খাতটা আগে খুলে দেখুন।','verdict: if you see 🔴, open that head first.')+'</p>'+
    '<div class="cards pl-cards">'+
    '<div class="stat-card'+(fr.scorePct!=null&&fr.scorePct<50
      ?' pl-loss':'')+'"><span>'+LB('স্বাস্থ্য স্কোর','Health score')+'</span>'+
      '<strong>'+(fr.scorePct==null?'—':fr.scorePct+' / 100')+
      '</strong><small>'+esc(state.lang==='en'?(fr.gradeEn||fr.grade):fr.grade)+' · ✅ '+fr.counts.good+
      ' · ⚠️ '+fr.counts.watch+' · 🔴 '+fr.counts.risk+
      (fr.counts.na?' · — '+fr.counts.na:'')+'</small></div>'+
    '<div class="stat-card"><span>'+LB('নগদ চক্র','Cash cycle')+'</span><strong>'+
      (fr.ratios.filter(function(r){return r.key==='ccc';})[0].value==null
        ?'—':fr.ratios.filter(function(r){
          return r.key==='ccc';})[0].value+' '+LB('দিন','days'))+
      '</strong><small>'+LB('মজুদ + বাকি − সাপ্লায়ার দিন','inventory + baki − supplier days')+'</small></div>'+
    '<div class="stat-card"><span>'+LB('চলতি / দ্রুত অনুপাত','Current / quick ratio')+'</span><strong>'+
      frVal(fr.ratios.filter(function(r){
        return r.key==='currentRatio';})[0])+' · '+
      frVal(fr.ratios.filter(function(r){
        return r.key==='quickRatio';})[0])+
      '</strong><small>'+LB('দায় মেটানোর ক্ষমতা','ability to pay liabilities')+'</small></div>'+
    '<div class="stat-card"><span>'+LB('নিট লাভের হার / নগদ হার','Net margin / cash margin')+'</span><strong>'+
      frVal(fr.ratios.filter(function(r){
        return r.key==='netMargin';})[0])+' · '+
      frVal(fr.ratios.filter(function(r){
        return r.key==='operatingCashMargin';})[0])+
      '</strong><small>'+LB('কাগজের লাভ বনাম আসল নগদ','paper profit vs real cash')+'</small></div></div>'+
    (fr.scorePct==null?'':'<div class="fr-score" role="img" '+
      'aria-label="'+LB('স্বাস্থ্য স্কোর ','Health score ')+fr.scorePct+'%"><span style="width:'+
      Math.max(2,fr.scorePct)+'%"></span></div>')+
    frGroups.map(function(g){
      var gParts=String(g).split(' / ');
      return '<h3 style="margin-top:14px">'+esc(state.lang==='en'?(gParts[1]||g):gParts[0])+'</h3>'+
      '<div class="table-wrap"><table class="table dense pl-table fr-table">'+
      '<tr><th>'+LB('অনুপাত','Ratio')+'</th><th class="num">'+LB('মান','Value')+'</th>'+
      '<th>'+LB('অবস্থা','Status')+'</th><th class="fr-advice">'+LB('মানদণ্ড ও করণীয়','Benchmark &amp; action')+'</th></tr>'+
      fr.ratios.filter(function(r){return r.group===g;}).map(function(r){
        return '<tr><td>'+esc(state.lang==='en'?r.en:r.bn)+
          '</td><td class="num"><b>'+frVal(r)+'</b></td><td>'+
          frChip(r)+'</td><td class="fr-advice"><small>'+esc(state.lang==='en'?(r.benchmarkEn||r.benchmark):r.benchmark)+
          ' — '+esc(state.lang==='en'?(r.adviceEn||r.advice):r.advice)+'</small></td></tr>';}).join('')+
      '</table></div>';}).join('')+
    (state.lang==='en'?(fr.warningsEn||fr.warnings):fr.warnings).map(function(w){return '<p class="bs-warn">⚠️ '+
      esc(w)+'</p>';}).join('')+'</div>';

  var pp=productProfitability(state,{from:pfEl?pfEl.value:'',
    to:ptEl?ptEl.value:''});
  function ppChip(r){var m={healthy:[LB('✅ সুস্থ margin','✅ Healthy margin'),'fr-good'],
      watch:[LB('🟢 মোটামুটি','🟢 Fair'),'fr-good'],thin:[LB('⚠️ পাতলা margin','⚠️ Thin margin'),'fr-watch'],
      loss:[LB('🔴 লোকসান','🔴 Loss'),'fr-risk'],na:[LB('— বিক্রি নেই','— No sales'),'fr-na']}[r.status];
    return '<span class="fr-chip '+m[1]+'">'+m[0]+'</span>';}
  function ppBar(r){if(r.marginPct==null)return '—';
    var w=Math.max(2,Math.min(100,Math.abs(r.marginPct)));
    return '<span class="pp-margin"><b>'+r.marginPct+'%</b>'+
      '<span class="pp-bar" role="img" aria-label="margin '+
      r.marginPct+'%"><i class="'+
      (r.marginPct<0?'pp-neg':r.marginPct<10?'pp-thin':'pp-ok')+
      '" style="width:'+w+'%"></i></span></span>';}
  var ppHtml='<div class="panel"><h3>'+LB('🏷️ পণ্য ও ক্যাটাগরি লাভ — কোন পণ্য আসলে লাভ দেয়','🏷️ Product &amp; Category Profitability — which products actually make profit')+'</h3>'+
    '<p class="muted">'+LB('লাভ-ক্ষতির একই তারিখের সময়। আয় VAT বাদে, ','Same dates as Profit &amp; Loss. Revenue excludes VAT; ')+
    LB('ছাড় ও কুপন প্রতিটি লাইনে ভাগ করা; ফেরত বাদ, restock হলে ','discount and coupon are split per line; returns deducted, and on restock ')+
    LB('cost-ও ফেরত — মোট লাভ P&amp;L-এর মোট লাভের সঙ্গে মিলবে। ','cost comes back too — gross profit matches the P&amp;L gross profit. ')+
    LB('🔴 লোকসান আর ⚠️ 10%-এর নিচে margin আগে দেখুন।','Look at 🔴 losses and ⚠️ margins under 10% first.')+'</p>'+
    '<div class="cards pl-cards">'+
    '<div class="stat-card'+(pp.totals.grossProfit<0?' pl-loss':'')+
    '"><span>'+LB('মোট লাভ','Gross profit')+'</span><strong>'+
    money(pp.totals.grossProfit)+'</strong><small>margin '+
    (pp.marginPct==null?'—':pp.marginPct+'%')+' · '+LB('আয় (VAT বাদে) ','revenue (ex-VAT) ')+
    money(pp.totals.netRevenueExVat)+'</small></div>'+
    '<div class="stat-card"><span>'+LB('সেরা পণ্য','Top product')+'</span><strong>'+
    (pp.topProduct?esc(state.lang==='en'?(pp.topProduct.nameEn||pp.topProduct.nameBn):pp.topProduct.nameBn):'—')+'</strong><small>'+
    (pp.topProduct?money(pp.topProduct.grossProfit)+' '+LB('লাভ','profit')+' · margin '+
      (pp.topProduct.marginPct==null?'—':pp.topProduct.marginPct+'%')
      :LB('এই সময়ে বিক্রি নেই','No sales in this period'))+'</small></div>'+
    '<div class="stat-card"><span>'+LB('সেরা ক্যাটাগরি','Top category')+'</span>'+
    '<strong>'+(pp.topCategory?esc(pp.topCategory.category):'—')+
    '</strong><small>'+(pp.topCategory
      ?money(pp.topCategory.grossProfit)+' '+LB('লাভ','profit')+' · '+
        pp.topCategory.products+' '+LB('পণ্য','products'):'—')+'</small></div>'+
    '<div class="stat-card'+(pp.counts.loss?' pl-loss':'')+
    '"><span>'+LB('লোকসানি / পাতলা margin','Loss-making / thin margin')+'</span><strong>'+
    pp.counts.loss+' / '+pp.counts.thin+'</strong><small>'+
    LB('মোট ','of ')+pp.counts.products+' '+LB('পণ্যের মধ্যে','products')+' · ✅ '+LB('সুস্থ ','healthy ')+
    pp.counts.healthy+'</small></div></div>'+
    (pp.categories.length?'<h3 style="margin-top:14px">ক্যাটাগরি '+
      'অনুযায়ী / By category</h3><div class="table-wrap">'+
      '<table class="table dense pl-table pp-table"><tr><th>'+LB('ক্যাটাগরি','Category')+'</th>'+
      '<th class="num">'+LB('নিট পরিমাণ','Net qty')+'</th><th class="num">'+LB('আয় (VAT বাদে)','Revenue (ex-VAT)')+'</th>'+
      '<th class="num">'+LB('লাভ','Profit')+'</th><th class="num">Margin</th><th>'+LB('অবস্থা','Status')+'</th></tr>'+
      pp.categories.map(function(c){return '<tr><td><b>'+
        esc(c.category)+'</b> <small class="muted">'+c.products+
        LB(' পণ্য',' products')+'</small></td><td class="num">'+fmtQty(c.netQty,'pcs',state.lang)+
        '</td><td class="num">'+money(c.netRevenueExVat)+
        '</td><td class="num"><b>'+money(c.grossProfit)+
        '</b></td><td class="num">'+ppBar(c)+'</td><td>'+
        ppChip(c)+'</td></tr>';}).join('')+'</table></div>':'')+
    (pp.rows.length?'<h3 style="margin-top:14px">'+LB('পণ্য অনুযায়ী','By product')+
      ' <small class="muted">'+LB('(লাভ অনুযায়ী, প্রথম ১৫টি — পুরোটা CSV-তে)','(by profit, first 15 — full list in CSV)')+'</small></h3><div class="table-wrap">'+
      '<table class="table dense pl-table pp-table"><tr><th>'+LB('পণ্য','Product')+'</th>'+
      '<th class="pp-cat">'+LB('ক্যাটাগরি','Category')+'</th><th class="num">'+LB('নিট পরিমাণ','Net qty')+'</th>'+
      '<th class="num">'+LB('আয় (VAT বাদে)','Revenue (ex-VAT)')+'</th><th class="num">'+LB('লাভ','Profit')+'</th>'+
      '<th class="num">Margin</th><th>'+LB('অবস্থা','Status')+'</th></tr>'+
      pp.rows.slice(0,15).map(function(r){return '<tr><td><b>'+
        esc(state.lang==='en'?(r.nameEn||r.nameBn):r.nameBn)+'</b>'+(r.returnQty?' <small class="muted">'+LB('ফেরত ','returns ')+
          fmtQty(r.returnQty)+'</small>':'')+
        (r.unknownCostLines?' <small class="warn">'+LB('cost নেই','no cost')+'</small>':'')+
        '</td><td class="pp-cat">'+esc(r.category)+
        '</td><td class="num">'+fmtQty(r.netQty,r.unit,state.lang)+
        '</td><td class="num">'+
        money(r.netRevenueExVat)+'</td><td class="num"><b>'+
        money(r.grossProfit)+'</b></td><td class="num">'+ppBar(r)+
        '</td><td>'+ppChip(r)+'</td></tr>';}).join('')+
      '</table></div>'
      :'<p class="cf-empty">'+LB('🏷️ এই সময়ে বিক্রি নেই — তারিখ বদলালে পণ্য অনুযায়ী লাভের ছবি আসবে।','🏷️ No sales in this period — change the dates to see product-wise profit.')+'</p>')+
    pp.warnings.map(function(w){return '<p class="bs-warn">⚠️ '+
      esc(w)+'</p>';}).join('')+'</div>';
  var salesTailHtml=
    '<div class="grid-2"><div class="panel"><h3>'+LB('পেমেন্ট অনুযায়ী বিক্রি','Sales by payment')+'</h3>'+kvTable(byPay)+'</div>'+
    '<div class="panel"><h3>'+LB('ক্যাটাগরি অনুযায়ী বিক্রি','Sales by category')+'</h3>'+kvTable(byCat)+'</div></div>'+
    '<div class="panel"><h3>'+LB('বিক্রি ফেরত','Sales returns')+' ('+state.returns.length+') — '+LB('ফেরত দেওয়া','refunded')+' '+money(state.returns.reduce(function(a,r){return a+r.refundTotal;},0))+'</h3>'+
    (state.returns.length?'<div class="table-wrap"><table class="table dense"><tr><th>'+LB('ফেরত','Return')+'</th><th>Invoice</th><th>'+LB('তারিখ','Date')+'</th><th>'+LB('পণ্য','Items')+'</th><th>'+LB('ফেরত টাকা','Refund')+'</th><th>'+LB('মাধ্যম','Method')+'</th><th>'+LB('কারণ','Reason')+'</th></tr>'+
      state.returns.slice(0,20).map(function(r){return '<tr><td>'+esc(r.id)+'</td><td>'+esc(r.invoice)+'</td><td>'+esc(r.date)+'</td><td>'+
        r.items.map(function(l){return esc(state.lang==='en'?l.nameEn:(l.nameBn||l.nameEn))+' ×'+l.qty+(l.restock?'':LB(' (restock নয়)',' (no restock)'));}).join(', ')+'</td><td>'+money(r.refundTotal)+'</td><td>'+esc(r.method)+'</td><td>'+esc(r.reason||'—')+'</td></tr>';}).join('')+'</table></div>'
      :'<p class="muted">'+LB('এখনো কোনো ফেরত নেই — POS পর্দা থেকে invoice নম্বর দিয়ে ফেরত নিন।','No returns yet — take a return from the POS screen with the invoice number.')+'</p>')+'</div>'+
    '<div class="panel"><h3>'+LB('🎟 কুপন','🎟 Coupons')+'</h3>'+((state.coupons||[]).length?'<div class="table-wrap"><table class="table dense"><tr><th>Code</th><th>'+LB('অফার','Offer')+'</th><th>'+LB('সর্বনিম্ন বিল','Min bill')+'</th><th>'+LB('ব্যবহৃত','Used')+'</th><th>'+LB('দেওয়া হয়েছে','Given')+'</th><th>'+LB('অবস্থা','Status')+'</th></tr>'+
      state.coupons.map(function(c){return '<tr><td><b>'+esc(c.code)+'</b></td><td>'+(c.type==='flat'?money(c.value)+' off':c.value+'% off'+(c.maxDiscount?' (max '+money(c.maxDiscount)+')':''))+'</td><td>'+money(c.minBill)+'</td><td>'+(c.usedCount||0)+(c.usageLimit?'/'+c.usageLimit:'')+'</td><td>'+money((c.usage||[]).reduce(function(a,u){return a+(u.amount||0);},0))+'</td><td>'+(c.active===false?LB('বন্ধ','Inactive'):LB('চালু','Active'))+(c.endDate?' · '+LB('মেয়াদ','till')+' '+esc(c.endDate):'')+'</td></tr>';}).join('')+'</table></div>'
      :'<p class="muted">'+LB('এখনো কোনো কুপন নেই — Settings থেকে কুপন বানান।','No coupons yet — make one in Settings.')+'</p>')+'</div>';
  var profitTailHtml=
    '<div class="panel"><h3>'+LB('লাভ (আনুমানিক)','Profit (estimate)')+'</h3><p>'+money(profit)+' · '+state.sales.length+' invoice</p></div>'+
    '<div class="panel"><h3>'+LB('⭐ লয়ালটি পয়েন্ট দায়','⭐ Loyalty points liability')+'</h3><p>'+state.customers.reduce(function(a,c){return a+(c.points||0);},0)+' pts '+LB('বাকি','outstanding')+' = '+money(state.customers.reduce(function(a,c){return a+(c.points||0);},0)*loyaltyCfg(state.settings).pointValue)+' · '+LB('আয়','earn')+' '+loyaltyCfg(state.settings).earnPer100+' pts/৳100 · '+LB('সর্বনিম্ন ভাঙানো','min redeem')+' '+loyaltyCfg(state.settings).minRedeem+' · '+LB('সর্বোচ্চ','max')+' '+loyaltyCfg(state.settings).maxPct+'% '+LB('বিলের','of bill')+'</p><p>'+state.customers.filter(function(c){return (c.points||0)>0;}).map(function(c){return esc(c.name)+' '+(c.points||0)+' pts';}).join(', ')+'</p></div>';
  var dayendTailHtml=
    '<div class="grid-2"><div class="panel"><h3>'+LB('কম স্টক','Low stock')+' ('+low.length+')</h3><p>'+low.map(function(p){return esc(state.lang==='en'?p.nameEn:p.nameBn)+' ('+p.stock+')';}).join(', ')+'</p>'+
    '<h3>'+LB('মেয়াদ ≤৩০ দিন','Expiry ≤30 days')+' ('+exp.length+')</h3><p>'+exp.map(esc).join('<br>')+'</p></div>'+
    '<div class="panel"><h3>'+LB('বাকির বয়স','Baki ageing')+'</h3><table class="table"><tr><th>'+LB('কাস্টমার','Customer')+'</th><th>'+LB('বাকি','Balance')+'</th><th>'+LB('বয়স','Age')+'</th><th>'+LB('দল','Bucket')+'</th></tr>'+(ageing||'<tr><td colspan="4">—</td></tr>')+'</table></div></div>'+
    '<div class="panel"><h3>'+LB('শিফট Z রিপোর্ট','Shift Z report')+' — '+today+'</h3><p>Invoice: '+zSales.length+' · '+LB('মোট','Total')+': '+money(zTotal)+' · '+LB('নগদ','Cash')+': '+money(zCash)+
    ' · Float: '+money(drawer.float)+' · '+LB('নগদ ফেরত','Cash refunds')+': −'+money(drawer.cashRefunds)+' · '+LB('বাকি নগদ','Baki cash')+': +'+money(drawer.bakiCash)+
    ' · '+LB('পেটি ঢুকেছে/বেরিয়েছে','Petty in/out')+': +'+money(drawer.pettyIn)+' / −'+money(drawer.pettyOut)+' · '+LB('নগদ খরচ','Cash expenses')+': −'+money(drawer.cashExpenses)+' · '+LB('গিফট কার্ড নগদ','Gift card cash')+': +'+money(drawer.giftCash)+(drawer.purchaseReturnCash?' · '+LB('সাপ্লায়ার ফেরত নগদ','Supplier return cash')+': +'+money(drawer.purchaseReturnCash):'')+
    ' · <b>'+LB('ড্রয়ারে থাকার কথা','Expected cash in drawer')+': '+money(drawer.expected)+'</b></p></div>'+
    '<div class="panel"><h3>'+LB('📦 ক্রয় অর্ডার ও সাপ্লায়ার বাকি','📦 Purchase orders &amp; supplier due')+'</h3><p>'+LB('খোলা/আংশিক PO','Open/partial POs')+': '+(state.purchaseOrders||[]).filter(function(po){return poStatus(po)==='open'||poStatus(po)==='partial';}).length+
    ' · '+LB('বাকি PO মূল্য','outstanding PO value')+' '+money((state.purchaseOrders||[]).filter(function(po){return poStatus(po)!=='cancelled';}).reduce(function(a,po){return a+Math.max(0,(po.total||0)-(po.receivedValue||0));},0))+
    ' · '+LB('মোট সাপ্লায়ার বাকি','total supplier due')+' '+money(state.suppliers.reduce(function(a,x){return a+(Number(x.due)||0);},0))+
    ' · '+LB('সাপ্লায়ার পরিশোধ হয়েছে','supplier payments made')+' '+money((state.supplierPayments||[]).reduce(function(a,x){return a+(x.amount||0);},0))+'</p><p>'+
    state.suppliers.map(function(x){return esc(x.name)+' '+money(x.due);}).join(' · ')+'</p></div>'+
    (function(){var month=today.slice(0,7);
      var sum=summarizeStockAdjustments(state.stockAdjustments,month+'-01',month+'-31');
      var all=summarizeStockAdjustments(state.stockAdjustments);
      return '<div class="panel"><h3>'+LB('🧮 স্টক গণনা ও বাদ দেওয়া','🧮 Stock count &amp; write-off')+'</h3><p>'+LB('এই মাসে ক্ষতি','Loss this month')+' <b>'+money(sum.totalLoss)+'</b>'+
      ' (write-off '+money(sum.writeOffLoss)+' · '+LB('গণনায় কম','count short')+' '+money(sum.countShortLoss)+') · '+LB('গণনায় বেশি','count over')+' '+money(sum.countOverGain)+
      ' · '+LB('মিলেছে','matched')+' '+sum.verified+LB('টি গণনা',' counts')+' · '+LB('সর্বমোট ক্ষতি','total loss')+' '+money(all.totalLoss)+' ('+all.count+LB('টি adjustment',' adjustments')+')</p>'+
      ((state.stockAdjustments||[]).length?'<div class="table-wrap"><table class="table dense"><tr><th>ID</th><th>'+LB('তারিখ','Date')+'</th><th>'+LB('পণ্য','Product')+'</th><th>'+LB('কারণ','Reason')+'</th><th>'+LB('পরিবর্তন','Change')+'</th><th>'+LB('মূল্য','Value')+'</th></tr>'+
        state.stockAdjustments.slice(0,15).map(function(a){return '<tr><td>'+esc(a.id)+'</td><td>'+esc(a.date)+'</td><td>'+esc(state.lang==='en'?(a.nameEn||a.nameBn):(a.nameBn||a.nameEn))+'</td><td>'+esc(ADJ_REASON_LABEL[a.reason]||a.reason)+'</td><td>'+(a.delta>0?'+':'')+a.delta+' ('+a.systemQty+' → '+a.stockAfter+')</td><td>'+(a.loss?'−'+money(a.loss):(a.gain?'+'+money(a.gain):money(0)))+'</td></tr>';}).join('')+'</table></div>'
        :'<p class="muted">'+LB('এখনো কোনো write-off/count হয়নি — Inventory থেকে করুন।','No write-off/count yet — do it from Inventory.')+'</p>')+'</div>';})()+
    '<div class="panel"><h3>'+LB('অডিট লগ','Audit log')+'</h3><div class="audit">'+state.audit.slice(0,30).map(function(a){
      return '<div><small>'+esc(a.at.slice(0,19).replace('T',' '))+'</small> <b>'+esc(a.action)+'</b> '+esc(a.detail)+(a.by?' <small>— '+esc(pickName(a.by))+'</small>':'')+'</div>';}).join('')+'</div></div>';
  /* Reports groups: each dynamic panel lands in its group slot
     (static panels live in index.html inside the same groups). */
  var slotMoney=$('rep-slot-money'),slotProfit=$('rep-slot-profit'),
      slotSales=$('rep-slot-sales'),slotDayend=$('rep-slot-dayend');
  if(slotMoney)slotMoney.innerHTML=dayBookHtml+cfHtml;
  if(slotProfit)slotProfit.innerHTML=pnlHtml+regHtml+bsHtml+frHtml+ppHtml+profitTailHtml;
  if(slotSales)slotSales.innerHTML=heatHtml+branchHtml+abcHtml+cashierHtml+salesTailHtml;
  if(slotDayend)slotDayend.innerHTML=dayendTailHtml;
  decorateReports();renderPeriodReports();
}
function kvTable(obj){
  var keys=Object.keys(obj);
  if(!keys.length)return '<p class="muted">'+LB('এখনো বিক্রি নেই — POS-এ বিক্রি করুন।','No sales yet — make a sale in POS.')+'</p>';
  return '<table class="table">'+keys.map(function(k){return '<tr><td>'+esc(k)+'</td><td>'+money(obj[k])+'</td></tr>';}).join('')+'</table>';
}
function exportCSV(){
  var rows=[['invoice','date','customer','total','vat','discount','payments']];
  state.sales.forEach(function(s){rows.push([s.invoice,s.date,s.customerName,s.total,s.vat,s.discount,
    s.payments.map(function(p){return p.method+':'+p.amount+(p.txnId?'('+p.txnId+')':'');}).join(' | ')]);});
  var csv=rows.map(function(r){return r.map(function(c){return '"'+String(c).replace(/"/g,'""')+'"';}).join(',');}).join('\n');
  var a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv'}));
  a.download='supershop-sales.csv';a.click();URL.revokeObjectURL(a.href);
}

function exportExcel(){
  var name=state.lang==='bn'?state.settings.shopName:state.settings.shopNameEn;
  var logo=validateLogoDataUrl(state.settings.logo).ok?state.settings.logo:'https://shohanuzzaman-omi.github.io/supershop-pos/logo.png';
  var rows=state.sales.map(function(s){return '<tr><td>'+esc(s.invoice)+'</td><td>'+esc(s.date)+'</td><td>'+esc(s.customerName)+'</td><td>'+s.total+'</td><td>'+s.vat+'</td><td>'+s.discount+'</td><td>'+esc(s.payments.map(function(p){return p.method+':'+p.amount;}).join(' | '))+'</td></tr>';}).join('');
  var html='<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body>'+
    '<table><tr><td colspan="7"><img src="'+logo+'" width="72" height="72" alt="Super Shop POS logo"></td></tr>'+
    '<tr><td colspan="7"><b>'+esc(name)+' — Super Shop POS</b></td></tr>'+
    '<tr><th>Invoice</th><th>Date</th><th>Customer</th><th>Total</th><th>VAT</th><th>Discount</th><th>Payments</th></tr>'+rows+'</table></body></html>';
  var a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+html],{type:'application/vnd.ms-excel'}));
  a.download='supershop-sales.xls';a.click();URL.revokeObjectURL(a.href);
  audit('sales_excel_export',state.sales.length+' sales');save();
}

/* Run 75: Reports hub — big task buttons, ONE group and ONE report
   panel at a time (like the Inventory hub), plain BN/EN purpose line
   on every report. Nothing removed: "show all" reveals every panel,
   all ids/renders/forms keep working while hidden. */
var repPanelSel={};
var REP_PURPOSES=[
 [/দৈনিক রিপোর্ট|Daily Report/i,'এটা কী: এক দিনের পুরো হিসাব এক পাতায় — বিক্রি, পেমেন্ট, খরচ, লাভ। কখন: দিন শেষে ছাপিয়ে রাখতে বা মালিককে দেখাতে।','What: the whole day on one page — sales, payments, expenses, profit. When: print at day-end or show the owner.'],
 [/মাসিক রিপোর্ট|Monthly Report/i,'এটা কী: পুরো মাসের পুরো হিসাব এক পাতায় — বিক্রি, পেমেন্ট, খরচ, লাভ। কখন: মাস শেষে ছাপিয়ে রাখতে বা মালিককে দেখাতে।','What: the whole month on one page — sales, payments, expenses, profit. When: print at month-end or show the owner.'],
 [/ব্যাংক ও মোবাইল|Bank & MFS/i,'এটা কী: ব্যাংক/bKash/Nagad/কার্ড অ্যাকাউন্টের ব্যালান্স। কখন: নতুন অ্যাকাউন্ট যোগ, জমা-তোলা লেখা বা মাস শেষে statement মেলাতে।','What: bank/bKash/Nagad/card balances. When: adding an account, recording deposits/withdrawals, or month-end statement matching.'],
 [/চেক|Cheque/i,'এটা কী: দেওয়া-নেওয়া post-dated চেকের তালিকা ও তারিখ। কখন: চেক পেলে/দিলে লিখুন, তারিখ ঘনালে এখানে দেখুন।','What: post-dated cheques given and received, with dates. When: record a cheque, and check here as its date nears.'],
 [/হিসাব খাতা|Day-Book/i,'এটা কী: তারিখ অনুযায়ী সব টাকা আসা-যাওয়ার খাতা। কখন: কোনো দিনের হিসাব মেলাতে বা খুঁজতে।','What: every money-in and money-out, day by day. When: checking or tracing a particular day.'],
 [/নগদ প্রবাহ|Cash Flow/i,'এটা কী: নগদ টাকা কোথা থেকে এল, কোথায় গেল। কখন: হাতে টাকা কম-বেশি কেন, বুঝতে।','What: where cash came from and where it went. When: understanding why cash is short or surplus.'],
 [/লাভ-ক্ষতি হিসাব|Profit & Loss/i,'এটা কী: বেছে নেওয়া সময়ে বিক্রি, খরচ আর আসল লাভ/ক্ষতি। কখন: মাস শেষে বা মালিককে হিসাব দেখাতে।','What: sales, costs and real profit/loss for the chosen period. When: at month-end or showing the owner.'],
 [/মূসক|Mushak/i,'এটা কী: মূসক ৬.১/৬.২ ধাঁচের ক্রয়-বিক্রয় রেজিস্টার। কখন: VAT হিসাব বা অডিটের সময়।','What: Mushak 6.1/6.2-style purchase and sales registers. When: for VAT accounts or audit.'],
 [/ব্যালান্স শিট|Balance Sheet/i,'এটা কী: দোকানের সম্পদ, দায় আর মালিকের মূলধন এক পাতায়। কখন: মাস/বছর শেষে দোকানের অবস্থা বুঝতে।','What: assets, liabilities and owner capital on one page. When: at month/year-end to see the shop position.'],
 [/আর্থিক স্বাস্থ্য|Financial Ratios/i,'এটা কী: লাভ, তারল্য আর দায়ের সহজ অনুপাত। কখন: দোকান সুস্থ পথে আছে কিনা এক নজরে দেখতে।','What: simple profit, liquidity and debt ratios. When: a quick health check of the shop.'],
 [/পণ্য ও ক্যাটাগরি লাভ|Product & Category Profit/i,'এটা কী: কোন পণ্য/ক্যাটাগরি আসলে লাভ দেয়। কখন: দাম বদল বা কেনাকাটার সিদ্ধান্তের আগে।','What: which products/categories really make profit. When: before price or buying decisions.'],
 [/লাভ \(আনুমানিক\)|Profit \(estimate\)/i,'এটা কী: সব বিক্রি মিলিয়ে আনুমানিক মোট লাভ। কখন: ঝটপট এক নজরে দেখতে।','What: rough total profit across all sales. When: for a quick glance.'],
 [/লয়ালটি|Loyalty/i,'এটা কী: কাস্টমারদের জমা পয়েন্টের টাকার দায়। কখন: পয়েন্ট অফার বদলানোর আগে।','What: the taka value owed in customer points. When: before changing the points offer.'],
 [/বিক্রির ভিড়|Heatmap/i,'এটা কী: কোন দিন ও ঘণ্টায় বিক্রি বেশি। কখন: কর্মীর ডিউটি বা অফারের সময় ঠিক করতে।','What: which days and hours sell most. When: planning staff duty or offer timing.'],
 [/শাখা তুলনা|Branch Comparison/i,'এটা কী: শাখা অনুযায়ী বিক্রি ও লাভের তুলনা। কখন: কোন শাখা পিছিয়ে আছে বুঝতে।','What: sales and profit compared by branch. When: spotting a lagging branch.'],
 [/ABC|ডেড-স্টক|Dead-stock/i,'এটা কী: কোন পণ্য টাকা আনে, কোনটা তাকে আটকে আছে। কখন: কেনাকাটা ও ছাড়ের সিদ্ধান্তে।','What: which products earn, which sit stuck. When: buying and discount decisions.'],
 [/ক্যাশিয়ার পারফরম্যান্স|Staff Performance/i,'এটা কী: কে কত বেচলেন, ফেরত/বাতিল কোথায় বেশি। কখন: কর্মী মূল্যায়ন বা নজরদারিতে।','What: who sold how much, where returns/voids cluster. When: staff review or supervision.'],
 [/পেমেন্ট অনুযায়ী|Sales by payment/i,'এটা কী: নগদ/bKash/কার্ড — মাধ্যমে ভাগ করা বিক্রি। কখন: দিন শেষে মাধ্যম মেলাতে।','What: sales split by cash/bKash/card. When: matching payment methods at day end.'],
 [/ক্যাটাগরি অনুযায়ী|Sales by category/i,'এটা কী: ক্যাটাগরি অনুযায়ী বিক্রির ভাগ। কখন: কোন ধরনের পণ্য বেশি চলে বুঝতে।','What: sales split by category. When: seeing which kinds of products move.'],
 [/বিক্রি ফেরত|Sales returns/i,'এটা কী: ফেরত দেওয়া বিক্রি ও ফেরত টাকা। কখন: ফেরতের হিসাব যাচাই করতে।','What: returned sales and refunded money. When: verifying returns.'],
 [/কুপন|Coupons/i,'এটা কী: কুপন কতবার ব্যবহৃত হয়েছে, কত ছাড় গেছে। কখন: অফার কাজ করছে কিনা দেখতে।','What: coupon use and discount given. When: checking whether an offer works.'],
 [/খরচের খাত|Expenses/i,'এটা কী: ভাড়া, বিল, বেতনসহ সব খরচের খাতা। কখন: খরচ লিখতে ও মাসের খরচ দেখতে।','What: the expense book — rent, bills, salary and more. When: recording and reviewing monthly costs.'],
 [/বেতন ও অগ্রিম|Payroll/i,'এটা কী: কর্মীর অগ্রিম ও মাসের বেতনের হিসাব। কখন: অগ্রিম দিলে বা বেতন দেওয়ার সময়।','What: staff advances and monthly salary. When: giving an advance or paying salary.'],
 [/দিন শেষের হিসাব|Day-End Closing/i,'এটা কী: দিন বন্ধের নগদ মেলানো ও Z হিসাব। কখন: প্রতিদিন দোকান বন্ধের সময়।','What: day-closing cash matching and Z totals. When: every night at closing.'],
 [/সম্পদ ও অবচয়|Fixed Assets/i,'এটা কী: ফ্রিজ, তাক, কম্পিউটারের দাম ও মাসিক অবচয়। কখন: বড় কেনাকাটা যোগ বা মাস শেষে অবচয় বসাতে।','What: fridge, shelves, computer value and monthly depreciation. When: adding a big purchase or posting month-end depreciation.'],
 [/কম স্টক|Low stock/i,'এটা কী: কমে যাওয়া ও মেয়াদ ঘনানো পণ্য। কখন: অর্ডার দেওয়ার আগে।','What: low-stock and near-expiry products. When: before placing an order.'],
 [/বাকির বয়স|Baki ageing/i,'এটা কী: কার বাকি কতদিনের পুরনো। কখন: আদায়ের তাগাদা ঠিক করতে।','What: how old each customer due is. When: deciding whom to chase first.'],
 [/শিফট Z|Shift Z/i,'এটা কী: আজকের শিফটের বিক্রি ও ড্রয়ারে থাকার কথা নগদ। কখন: শিফট বদল বা দিন শেষে।','What: today shift sales and expected drawer cash. When: shift change or day end.'],
 [/ক্রয় অর্ডার|Purchase orders/i,'এটা কী: খোলা ক্রয় অর্ডার ও সাপ্লায়ারের বাকি। কখন: সাপ্লায়ারকে টাকা দেওয়ার আগে।','What: open purchase orders and supplier dues. When: before paying a supplier.'],
 [/স্টক গণনা|Stock count/i,'এটা কী: গণনায় কম-বেশি ও বাদ দেওয়া পণ্যের ক্ষতি। কখন: মাস শেষে স্টক ক্ষতি দেখতে।','What: count differences and write-off loss. When: reviewing stock loss at month-end.'],
 [/অডিট লগ|Audit log/i,'এটা কী: কে কখন কী বদলেছেন তার রেকর্ড। কখন: হিসাবের গরমিল খুঁজতে।','What: who changed what, and when. When: tracing a mismatch.']
];
function repPurposeFor(title){
  for(var i=0;i<REP_PURPOSES.length;i++)
    if(REP_PURPOSES[i][0].test(title))return REP_PURPOSES[i];
  return [null,'এটা কী: এই রিপোর্টের বিস্তারিত হিসাব নিচে। কখন: দরকারমতো যাচাই করতে খুলুন।',
              'What: the detailed figures for this report, below. When: open it whenever you need to check.'];
}
function decorateReports(){
  document.querySelectorAll('.rep-group').forEach(function(g){
    var body=g.querySelector('.rep-group-body');if(!body)return;
    var panels=Array.prototype.slice.call(body.querySelectorAll('.panel'));
    if(!panels.length)return;
    panels.forEach(function(p){
      var h=p.querySelector('h3');if(!h)return;
      var pur=repPurposeFor(h.textContent);
      var line=p.querySelector('.rep-purpose');
      if(!line){line=document.createElement('p');line.className='rep-purpose';
        h.parentNode.insertBefore(line,h.nextSibling);}
      line.textContent=state.lang==='en'?pur[2]:pur[1];});
    var sel=repPanelSel[g.id];
    if(sel===undefined||sel>=panels.length)sel=0;
    repPanelSel[g.id]=sel;
    var nav=body.querySelector('.rep-subnav');
    if(!nav){nav=document.createElement('div');nav.className='rep-subnav';
      nav.setAttribute('role','group');
      var tb=body.querySelector('.rep-toolbar');
      if(tb&&tb.nextSibling)body.insertBefore(nav,tb.nextSibling);
      else body.insertBefore(nav,body.firstChild);}
    nav.setAttribute('aria-label',state.lang==='en'?'Choose a report':'রিপোর্ট বেছে নিন');
    nav.innerHTML='';
    var hint=document.createElement('p');hint.className='rep-subnav-hint';
    hint.textContent=state.lang==='en'?'👇 Tap one report — only that one opens:':'👇 একটি রিপোর্টে চাপুন — শুধু সেটাই খুলবে:';
    nav.appendChild(hint);
    panels.forEach(function(p,i){
      var h=p.querySelector('h3');
      var b=document.createElement('button');b.type='button';b.className='rep-subbtn';
      b.textContent=h?h.textContent.trim().replace(/\s+/g,' ').slice(0,64):('Report '+(i+1));
      b.classList.toggle('is-active',sel===i);
      if(sel===i)b.setAttribute('aria-current','true');
      b.onclick=function(){repPanelSel[g.id]=i;decorateReports();};
      nav.appendChild(b);});
    var all=document.createElement('button');all.type='button';
    all.className='rep-subbtn rep-showall';
    all.textContent=state.lang==='en'?'📚 Show all reports in this group':'📚 এই দলের সব রিপোর্ট একসঙ্গে দেখুন';
    all.classList.toggle('is-active',sel===-1);
    if(sel===-1)all.setAttribute('aria-current','true');
    all.onclick=function(){repPanelSel[g.id]=-1;decorateReports();};
    nav.appendChild(all);
    panels.forEach(function(p,i){p.hidden=!(sel===-1||sel===i);});
    body.querySelectorAll('.grid-2').forEach(function(w){
      var kids=w.querySelectorAll('.panel');
      if(kids.length)w.hidden=Array.prototype.every.call(kids,function(k){return k.hidden;});});
  });
}
function setRepGroupOpen(gid,open){
  var body=$(gid+'-body');if(!body)return;
  body.hidden=!open;
  var btn=document.querySelector('[data-rep-toggle="'+gid+'"]');
  if(btn){btn.setAttribute('aria-expanded',open?'true':'false');
    var lbl=btn.querySelector('[data-bn]');
    if(lbl){lbl.setAttribute('data-bn',open?'গুটিয়ে রাখুন':'খুলুন');
      lbl.setAttribute('data-en',open?'Collapse':'Expand');
      lbl.textContent=state.lang==='en'?lbl.getAttribute('data-en'):lbl.getAttribute('data-bn');}
    btn.classList.toggle('rep-collapsed',!open);}
}
function showRepGroup(gid,scroll){
  document.querySelectorAll('.rep-group').forEach(function(g){
    g.hidden=g.id!==gid;});
  setRepGroupOpen(gid,true);
  document.querySelectorAll('.rep-chip').forEach(function(c){
    var on=c.getAttribute('data-rep-jump')===gid;
    c.classList.toggle('active',on);
    c.classList.toggle('is-active',on);
    if(on)c.setAttribute('aria-current','true');else c.removeAttribute('aria-current');});
  decorateReports();
  var g=$(gid);
  if(scroll&&g&&g.scrollIntoView)g.scrollIntoView({behavior:'smooth',block:'start'});
}

/* Run 78: Daily / Monthly printable report preview + A4 print */
function periodReportRows(rep){
  var p=rep.payments;
  function row(bn,en,val,strong){return '<tr'+(strong?' class="pr-strong"':'')+'><td>'+LB(bn,en)+'</td><td class="pr-num">'+val+'</td></tr>';}
  var h='<div class="pr-grid"><table class="table dense pr-table"><tbody>'+
    row('🧾 মোট বিক্রি ('+rep.invoices+' invoice)','🧾 Sales total ('+rep.invoices+' invoices)',money(rep.salesTotal),1)+
    row('ছাড় দেওয়া','Discount given',money(rep.discount))+
    row('মূসক (VAT) আদায়','VAT collected',money(rep.vatCollected))+
    row('💵 নগদ (Cash)','💵 Cash',money(p.cash))+
    row('📱 bKash','📱 bKash',money(p.bkash))+
    row('📱 Nagad','📱 Nagad',money(p.nagad))+
    row('💳 কার্ড (Card)','💳 Card',money(p.card))+
    row('📒 বাকি (Baki due)','📒 Baki (due)',money(p.baki))+
    ((p.loyalty+p.giftcard+p.other)>0?row('⭐ পয়েন্ট/গিফট কার্ড/অন্যান্য','⭐ Loyalty/gift card/other',money(p.loyalty+p.giftcard+p.other)):'')+
    row('↩️ বিক্রি ফেরত ('+rep.returnsCount+'টি)','↩️ Sales returns ('+rep.returnsCount+')',money(rep.refunds))+
    row('নিট বিক্রি (ফেরত বাদে)','Net sales (after returns)',money(rep.netSales),1)+
    '</tbody></table><table class="table dense pr-table"><tbody>'+
    row('🚚 ক্রয় / স্টক ঢুকেছে ('+rep.stockInQty+'টি)','🚚 Purchases / stock in ('+rep.stockInQty+' pcs)',money(rep.purchaseValue))+
    row('ক্রয় ফেরত','Purchase returns',money(rep.purchaseReturns))+
    row('📦 বিক্রি হয়েছে / স্টক বেরিয়েছে','📦 Sold / stock out',rep.stockOutQty+' '+LB('টি','pcs'))+
    row('🧾 খরচ ('+rep.expenseCount+'টি ভাউচার)','🧾 Expenses ('+rep.expenseCount+' vouchers)',money(rep.expenses))+
    rep.expensesByHead.map(function(x){return row('&nbsp;&nbsp;· '+esc(pickName(x.label)),'&nbsp;&nbsp;· '+esc(pickName(x.label)),money(x.total));}).join('')+
    row('📈 মোট লাভ (Gross profit)','📈 Gross profit',money(rep.grossProfit))+
    row('✅ নিট লাভ (Net profit)','✅ Net profit',money(rep.netProfit),1)+
    row('🏪 এখনকার স্টক ('+rep.closingStockQty+'টি, ক্রয়দামে)','🏪 Closing stock now ('+rep.closingStockQty+' pcs, at cost)',money(rep.closingStockValue),1)+
    '</tbody></table></div>';
  if(rep.topProducts.length){
    h+='<h4>'+LB('🏆 সেরা পণ্য (বিক্রির টাকায়)','🏆 Top products (by sales taka)')+'</h4>'+
      '<div class="table-wrap"><table class="table dense"><thead><tr><th>#</th><th>'+LB('পণ্য','Product')+'</th><th>'+LB('পরিমাণ','Qty')+'</th><th>'+LB('বিক্রি','Sales')+'</th><th>'+LB('লাভ','Profit')+'</th></tr></thead><tbody>'+
      rep.topProducts.map(function(x,i){return '<tr><td>'+(i+1)+'</td><td>'+esc(state.lang==='en'?(x.nameEn||x.nameBn):(x.nameBn||x.nameEn))+'</td><td>'+x.qty+'</td><td>'+money(x.revenue)+'</td><td>'+money(x.profit)+'</td></tr>';}).join('')+
      '</tbody></table></div>';}
  if(rep.kind==='month'&&rep.days.length){
    h+='<h4>'+LB('📆 দিন অনুযায়ী বিক্রি','📆 Sales by day')+'</h4><div class="pr-days">'+
      rep.days.map(function(d){return '<span class="pr-day"><b>'+esc(d.date.slice(8))+'</b> '+money(d.salesTotal)+' <small>('+d.invoices+')</small></span>';}).join('')+'</div>';}
  return h;
}
function periodReportFromUi(kind){
  var el=$(kind==='month'?'monthly-report-month':'daily-report-date');
  return buildPeriodReport(state,kind,el?el.value:'');
}
function renderPeriodReports(){
  var today=new Date().toISOString().slice(0,10);
  var dEl=$('daily-report-date'),mEl=$('monthly-report-month');
  if(dEl&&!dEl.value)dEl.value=today;
  if(mEl&&!mEl.value)mEl.value=today.slice(0,7);
  var db=$('daily-report-body'),mb=$('monthly-report-body');
  if(db)db.innerHTML=periodReportRows(periodReportFromUi('day'));
  if(mb)mb.innerHTML=periodReportRows(periodReportFromUi('month'));
}
function printPeriodReport(kind){
  var rep=periodReportFromUi(kind),s=state.settings;
  var title=kind==='month'?'মাসিক রিপোর্ট / Monthly Report':'দৈনিক রিপোর্ট / Daily Report';
  var period=kind==='month'?rep.label+' ('+rep.from+' → '+rep.to+')':rep.from;
  var savedLang=state.lang;state.lang='bn';
  var body=periodReportRows(rep);state.lang=savedLang;
  var html='<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><title>'+esc(title)+' — '+esc(period)+'</title><style>'+
    '@page{size:A4;margin:12mm}body{font-family:"Hind Siliguri",Inter,sans-serif;color:#111;font-size:13px}'+
    'h1{font-size:21px;margin:0;text-align:center}h2{text-align:center;margin:8px 0 2px}.c{text-align:center}'+
    'table{width:100%;border-collapse:collapse;margin:8px 0}th,td{border-bottom:1px solid #bbb;padding:4px 6px;text-align:left}'+
    '.pr-num,td:nth-child(n+3){text-align:right}.pr-strong{font-weight:700;background:#f3f4f6}'+
    '.pr-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.pr-days{display:flex;flex-wrap:wrap;gap:6px}'+
    '.pr-day{border:1px solid #bbb;border-radius:6px;padding:3px 7px}'+
    '.shop-logo-print{display:block;margin:0 auto 6px;max-width:170px;max-height:90px;object-fit:contain}'+
    '.sig{margin-top:44px;display:flex;justify-content:space-between}.line{border-top:1px solid #111;padding-top:4px;width:40%}'+
    '@media print{.pr-grid{grid-template-columns:1fr 1fr}}</style></head><body>'+
    (s.logo&&validateLogoDataUrl(s.logo).ok?logoImgHtml(s.logo,'shop-logo-print',s.shopName):'<img class="shop-logo-print" src="https://shohanuzzaman-omi.github.io/supershop-pos/logo.png" alt="'+esc(s.shopName)+'">')+
    '<h1>'+esc(s.shopName)+' / '+esc(s.shopNameEn)+'</h1><div class="c">'+esc(s.address)+(s.bin?'<br>BIN: '+esc(s.bin):'')+'</div>'+
    '<h2>'+esc(title)+'</h2><div class="c">সময়কাল / Period: '+esc(period)+
    '<br>ছাপা হয়েছে / Printed: '+new Date().toLocaleString('en-GB')+'</div>'+body+
    '<p><small>নিট লাভ = মূসক বাদে নিট বিক্রি − পণ্যের ক্রয়দাম − খরচ − স্টক ক্ষতি। এখনকার স্টক ছাপার সময়ের হিসাব। / Net profit = net sales excl. VAT − COGS − expenses − stock loss. Closing stock is as at print time.</small></p>'+
    '<div class="sig"><div class="line">প্রস্তুতকারীর স্বাক্ষর / Prepared by</div><div class="line">মালিকের স্বাক্ষর / Owner</div></div>'+
    '<script>window.onload=function(){window.print();}<\/script></body></html>';
  var w=window.open('','_blank');if(!w){toast('Popup blocked — allow popups to print');return;}
  w.document.write(html);w.document.close();
  audit(kind+'_report_printed',period+' sales '+money(rep.salesTotal)+' net profit '+money(rep.netProfit));save();
}
function initPeriodReports(){
  ['daily-report-date','monthly-report-month'].forEach(function(id){
    var el=$(id);if(el)el.addEventListener('change',renderPeriodReports);});
  if($('daily-report-print'))$('daily-report-print').onclick=function(){printPeriodReport('day');};
  if($('monthly-report-print'))$('monthly-report-print').onclick=function(){printPeriodReport('month');};
  [['daily-report-csv','day'],['monthly-report-csv','month']].forEach(function(pair){
    var el=$(pair[0]);if(!el)return;
    el.onclick=function(){var rep=periodReportFromUi(pair[1]);
      downloadTextFile(pair[1]+'ly-report-'+rep.label+'.csv','\ufeff'+periodReportCsv(rep));
      audit(pair[1]+'_report_csv',rep.label+' sales '+money(rep.salesTotal));save();
      toast('⬇ '+LB('রিপোর্ট CSV download হয়েছে','Report CSV downloaded'));};});
  renderPeriodReports();
}

function initReportsNav(){
  document.querySelectorAll('[data-rep-jump]').forEach(function(chip){
    chip.onclick=function(){var gid=chip.getAttribute('data-rep-jump');var pi=chip.getAttribute('data-rep-panel');if(pi!=null)repPanelSel[gid]=+pi;showRepGroup(gid,true);};});
  document.querySelectorAll('[data-rep-toggle]').forEach(function(btn){
    btn.onclick=function(){
      var gid=btn.getAttribute('data-rep-toggle');
      setRepGroupOpen(gid,btn.getAttribute('aria-expanded')!=='true');};});
  showRepGroup('rep-group-money',false);
}

/* settings + sync */
function renderCoupons(){
  var box=$('coupons-list'); if(!box)return;
  box.innerHTML=(state.coupons||[]).length?'<table class="table dense"><tr><th>Code</th><th>Offer</th><th>শর্ত</th><th>Used</th><th></th></tr>'+
    state.coupons.map(function(c,i){return '<tr><td><b>'+esc(c.code)+'</b>'+(c.active===false?' <span class="chip chip-off">off</span>':'')+'</td>'+
      '<td>'+(c.type==='flat'?money(c.value)+' off':c.value+'% off'+(c.maxDiscount?' · max '+money(c.maxDiscount):''))+'</td>'+
      '<td>min '+money(c.minBill)+(c.startDate||c.endDate?' · '+esc(c.startDate||'…')+' → '+esc(c.endDate||'…'):'')+(c.perCustomerLimit?' · per customer '+c.perCustomerLimit:'')+'</td>'+
      '<td>'+(c.usedCount||0)+(c.usageLimit?'/'+c.usageLimit:'')+'</td>'+
      '<td><button class="mini-btn" type="button" data-coupon-toggle="'+i+'">'+(c.active===false?'চালু করুন':'বন্ধ করুন')+'</button></td></tr>';}).join('')+'</table>'
    :'<p class="muted">এখনো কোনো কুপন নেই — নিচে বানান (demo: WELCOME10, FLAT50)।</p>';
  box.querySelectorAll('[data-coupon-toggle]').forEach(function(b){b.onclick=function(){
    var c=state.coupons[+b.dataset.couponToggle];c.active=c.active===false;
    audit(c.active?'coupon_activated':'coupon_deactivated',c.code);save();renderCoupons();
    toast(c.code+(c.active?' চালু হয়েছে':' বন্ধ হয়েছে'));};});
}

function renderPlan(){
  var box=$('plan-summary'); if(!box)return;
  var today=new Date().toISOString().slice(0,10);
  var ps=planSummary(state,today);
  if($('plan-tier'))$('plan-tier').value=ps.plan.tier;
  if($('plan-status'))$('plan-status').value=ps.plan.status;
  if($('plan-cycle'))$('plan-cycle').value=ps.plan.billingCycle;
  if($('plan-renews'))$('plan-renews').value=ps.plan.renewsAt;
  if($('plan-enforcement'))$('plan-enforcement').checked=ps.plan.enforcement;
  var warn=ps.expiryStatus==='expired'?LB('⚠️ Renew তারিখ পেরিয়ে গেছে (','⚠️ Renew date has passed (')+esc(ps.plan.renewsAt)+LB(') — পেমেন্ট/renew ঠিক করুন।',') — sort out payment/renewal.'):
    ps.expiryStatus==='expiring'?LB('⚠️ আর ','⚠️ Renew in ')+ps.daysLeft+LB(' দিনে renew (',' days (')+esc(ps.plan.renewsAt)+').':
    ps.plan.renewsAt?'Renew: '+esc(ps.plan.renewsAt)+' ('+ps.daysLeft+LB(' দিন বাকি',' days left')+')':LB('Renew তারিখ বসানো নেই।','No renew date set.');
  box.innerHTML='<p><b>'+LB('বর্তমান প্ল্যান:','Current plan:')+'</b> '+esc(state.lang==='en'?ps.def.labelEn:ps.def.labelBn)+' · '+esc(ps.plan.status)+
    ' · '+LB('প্রস্তাবিত দাম ৳','Proposed price ৳')+ps.price.toLocaleString('en-IN')+'/'+(ps.plan.billingCycle==='yearly'?LB('বছর (২ মাস ফ্রি)','year (2 months free)'):LB('মাস','month'))+
    ' · '+LB('ব্যবহার অনুযায়ী সাজেস্টেড:','Suggested by usage:')+' <b>'+esc(state.lang==='en'?planDef(ps.recommendedTier).labelEn:planDef(ps.recommendedTier).labelBn)+'</b></p>'+
    '<p class="'+(ps.expiryStatus==='expired'||ps.expiryStatus==='expiring'?'warn':'muted')+'">'+warn+'</p>'+
    '<div class="table-wrap"><table><thead><tr><th>'+LB('ব্যবহার','Usage')+'</th><th>'+LB('ব্যবহৃত','Used')+'</th><th>Limit</th><th>%</th><th>'+LB('অবস্থা','Status')+'</th></tr></thead><tbody>'+
    ps.limits.map(function(x){return '<tr><td>'+esc(state.lang==='en'?x.labelEn:x.labelBn)+'</td><td>'+x.used+'</td><td>'+
      (x.unlimited?LB('সীমাহীন','Unlimited'):x.limit)+'</td><td>'+(x.unlimited?'—':x.pct+'%')+'</td><td>'+
      (x.status==='over'?LB('🔴 limit ছাড়িয়েছে','🔴 Over limit'):x.status==='warn'?LB('🟠 limit-এর কাছে','🟠 Near limit'):x.status==='unlimited'?LB('সীমাহীন','Unlimited'):LB('✅ ঠিক আছে','✅ OK'))+'</td></tr>';}).join('')+
    '</tbody></table></div>'+
    '<h4>'+LB('ফিচার ম্যাট্রিক্স','Feature matrix')+'</h4><div class="table-wrap"><table><thead><tr><th>'+LB('ফিচার','Feature')+'</th><th>'+LB('কোন প্ল্যান থেকে','From which plan')+'</th><th>'+LB('বর্তমান প্ল্যানে','In current plan')+'</th></tr></thead><tbody>'+
    ps.features.map(function(f){return '<tr><td>'+esc(state.lang==='en'?f.labelEn:f.labelBn)+'</td><td>'+
      esc(state.lang==='en'?planDef(f.minTier).labelEn:planDef(f.minTier).labelBn)+'</td><td>'+(f.included?LB('✅ আছে','✅ Included'):LB('🔒 নেই','🔒 Not included'))+'</td></tr>';}).join('')+
    '</tbody></table></div>';
}
/* Run88 setup wizard UI: 5 friendly steps over existing settings.
   Saves only on Finish (validated); jumping to products/staff closes the
   wizard without saving half-typed values. Re-runnable anytime. */
var wizStep=1;
function setupCtx(){return {productCount:(state.products||[]).length,
  userCount:(state.users||[]).filter(function(u){return u.active;}).length};}
function renderSetupPanel(){
  var box=$('setup-checklist'); if(!box)return;
  var c=setupChecklist(state.settings,setupCtx());
  var bar=$('setup-progress-bar'); if(bar)bar.style.width=c.pct+'%';
  var pct=$('setup-progress-pct');
  if(pct)pct.textContent=LB('সেটআপ ','Setup ')+c.pct+'% ('+c.done+'/'+c.total+')'+
    (state.settings.setupDoneAt?LB(' · উইজার্ড শেষ: ',' · Wizard finished: ')+String(state.settings.setupDoneAt).slice(0,10):'');
  box.innerHTML=c.items.map(function(i){
    return '<li class="'+(i.done?'setup-done':'setup-todo')+'">'+(i.done?'✅':'⬜')+' '+i.icon+' '+
      esc(LB(i.bn,i.en))+'</li>';}).join('');
  var bn=$('setup-banner');
  if(bn){var show=!c.complete&&currentUser&&canAccess(currentUser.role,'settings');
    bn.hidden=!show;
    if(show){var t=$('setup-banner-text'); if(t)t.textContent=
      LB('🧭 দোকান সেটআপ '+c.pct+'% হয়েছে — বাকিটা ধাপে ধাপে শেষ করুন।',
         '🧭 Shop setup is '+c.pct+'% done — finish the rest step by step.');}}
}
function wizShow(step){
  wizStep=Math.min(5,Math.max(1,step));
  for(var i=1;i<=5;i++){var el=$('wiz-step-'+i); if(el)el.hidden=i!==wizStep;}
  var dots=$('wiz-dots');
  if(dots)dots.innerHTML=[1,2,3,4,5].map(function(i){
    return '<span class="wiz-dot'+(i===wizStep?' active':i<wizStep?' done':'')+'">'+i+'</span>';}).join('');
  var back=$('wiz-back'),next=$('wiz-next'),fin=$('wiz-finish');
  if(back)back.hidden=wizStep===1;
  if(next)next.hidden=wizStep===5;
  if(fin)fin.hidden=wizStep!==5;
  var err=$('wiz-error'); if(err)err.textContent='';
}
function openSetupWizard(){
  var s=state.settings;
  $('wiz-shop').value=s.shopName||'';$('wiz-shop-en').value=s.shopNameEn||'';
  $('wiz-address').value=s.address||'';$('wiz-bin').value=s.bin||'';
  $('wiz-branch-id').value=s.branchId||'MAIN';$('wiz-branch-name').value=s.branchName||'';
  $('wiz-vat').value=s.vatDefault==null?5:s.vatDefault;
  $('wiz-receipt').value=['58','80','a4'].indexOf(String(s.receiptSize||''))>=0?s.receiptSize:'80';
  $('wiz-lang').value=state.lang;
  var pc=$('wiz-product-count');
  if(pc)pc.textContent=LB('এখন পণ্য আছে: ','Products now: ')+(state.products||[]).length+
    LB('টি · কর্মী: ',' · Staff: ')+setupCtx().userCount+LB(' জন','');
  wizShow(1);
  $('setup-modal').classList.add('open');
}
function closeSetupWizard(){$('setup-modal').classList.remove('open');}
function wizValues(){return {shopName:$('wiz-shop').value,shopNameEn:$('wiz-shop-en').value,
  address:$('wiz-address').value,bin:$('wiz-bin').value,branchId:$('wiz-branch-id').value.trim().toUpperCase(),
  branchName:$('wiz-branch-name').value,vatDefault:$('wiz-vat').value,receiptSize:$('wiz-receipt').value};}
function wizStepOk(){
  var v=wizValues(),err=$('wiz-error');
  if(wizStep===1&&!v.shopName.trim()){err.textContent=LB('দোকানের নাম লিখুন।','Please type the shop name.');return false;}
  if(wizStep===2){var r=validateSetup(v);
    if(r.errors.indexOf('branchId')>=0){err.textContent=LB('শাখা ID ইংরেজি অক্ষর/সংখ্যা/ড্যাশে ২–১২ অক্ষর (যেমন MIRPUR-01)।','Branch ID: 2–12 letters/numbers/dashes (e.g. MIRPUR-01).');return false;}
    if(r.errors.indexOf('vatDefault')>=0){err.textContent=LB('VAT ০ থেকে ১০০-এর মধ্যে দিন (না থাকলে 0)।','VAT must be 0–100 (use 0 if none).');return false;}}
  return true;
}
function finishSetupWizard(){
  var v=wizValues(),r=validateSetup(v);
  if(!r.ok){wizShow(r.errors.indexOf('shopName')>=0?1:2);
    $('wiz-error').textContent=LB('লাল ঘর ঠিক করে আবার চেষ্টা করুন।','Fix the highlighted field and try again.');return;}
  var s=state.settings;
  s.shopName=v.shopName.trim();s.shopNameEn=v.shopNameEn.trim()||v.shopName.trim();
  s.address=v.address.trim();s.bin=v.bin.trim();
  s.branchId=v.branchId;s.branchName=v.branchName.trim()||v.branchId;
  s.vatDefault=Number(v.vatDefault);s.receiptSize=v.receiptSize;
  s.setupDoneAt=new Date().toISOString();
  state.lang=$('wiz-lang').value==='en'?'en':'bn';
  audit('setup_wizard','shop '+s.shopName+' · branch '+s.branchId+' · VAT '+s.vatDefault+'% · receipt '+s.receiptSize);
  save();closeSetupWizard();applyLang();renderSettings();renderSetupPanel();
  toast(LB('🎉 সেটআপ সেভ হয়েছে — এখন বিক্রি শুরু করতে পারেন!','🎉 Setup saved — you can start selling!'));
}

/* Daily auto-backup snapshots: IndexedDB store, localStorage fallback.
   Never blocks login/sale; failures only update the status line. */
var SNAP_DB='supershop-pos-backups',SNAP_LS='supershop-pos-snapshots-v1',snapshotBusy=false;
function snapIdb(){return new Promise(function(resolve){
  if(typeof indexedDB==='undefined')return resolve(null);
  try{var rq=indexedDB.open(SNAP_DB,1);
    rq.onupgradeneeded=function(){rq.result.createObjectStore('snapshots',{keyPath:'date'});};
    rq.onsuccess=function(){resolve(rq.result);};rq.onerror=function(){resolve(null);};
  }catch(e){resolve(null);}});}
function snapLsAll(){try{return JSON.parse(localStorage.getItem(SNAP_LS)||'{}')||{};}catch(e){return {};}}
function snapList(){return snapIdb().then(function(db){
  if(!db){var all=snapLsAll();return Object.keys(all).sort().reverse().map(function(d){
    return {date:d,meta:all[d].meta};});}
  return new Promise(function(resolve){
    var out=[],tx=db.transaction('snapshots','readonly').objectStore('snapshots').openCursor();
    tx.onsuccess=function(){var cur=tx.result;
      if(cur){out.push({date:cur.value.date,meta:cur.value.meta});cur.continue();}
      else resolve(out.sort(function(a,b){return b.date.localeCompare(a.date);}));};
    tx.onerror=function(){resolve(out);};});});}
function snapGet(date){return snapIdb().then(function(db){
  if(!db){var r=snapLsAll()[date];return r?r.json:null;}
  return new Promise(function(resolve){
    var rq=db.transaction('snapshots','readonly').objectStore('snapshots').get(date);
    rq.onsuccess=function(){resolve(rq.result?rq.result.json:null);};
    rq.onerror=function(){resolve(null);};});});}
function snapPut(date,json,meta){return snapIdb().then(function(db){
  if(!db){var all=snapLsAll();all[date]={json:json,meta:meta};
    try{localStorage.setItem(SNAP_LS,JSON.stringify(all));return true;}
    catch(e){return false;}}
  return new Promise(function(resolve){
    var tx=db.transaction('snapshots','readwrite');
    tx.objectStore('snapshots').put({date:date,json:json,meta:meta});
    tx.oncomplete=function(){resolve(true);};tx.onerror=function(){resolve(false);};});});}
function snapDelete(date){return snapIdb().then(function(db){
  if(!db){var all=snapLsAll();delete all[date];
    try{localStorage.setItem(SNAP_LS,JSON.stringify(all));}catch(e){}return true;}
  return new Promise(function(resolve){
    var tx=db.transaction('snapshots','readwrite');
    tx.objectStore('snapshots').delete(date);
    tx.oncomplete=function(){resolve(true);};tx.onerror=function(){resolve(false);};});});}
function takeSnapshot(force,reason){
  if(snapshotBusy||typeof state==='undefined'||!state)return Promise.resolve(false);
  snapshotBusy=true;
  return snapList().then(function(list){
    var dec=dailyBackupDecision({today:new Date(),force:!!force,
      snapshotDates:list.map(function(x){return x.date;})});
    if(!dec.take){snapshotBusy=false;return false;}
    var bk=makeBackup(state);var json=JSON.stringify(bk);
    var meta=snapshotMeta(bk,json.length);
    return snapPut(dec.today,json,meta).then(function(ok){
      if(!ok){snapshotBusy=false;renderSnapshots();return false;}
      state.settings.lastSnapshotAt=bk.exportedAt;
      audit('backup_snapshot',dec.today+' ('+(reason||dec.reason)+') '+meta.products+
        ' products, '+meta.sales+' sales, checksum '+meta.checksum);
      save();
      return Promise.all(dec.prune.map(snapDelete)).then(function(){
        snapshotBusy=false;renderSnapshots();return true;});});
  }).catch(function(){snapshotBusy=false;return false;});}
function maybeAutoSnapshot(){return takeSnapshot(false,'daily-auto');}
function fmtBytes(n){n=Number(n)||0;
  return n>=1048576?(Math.round(n/104857.6)/10)+' MB':Math.max(1,Math.round(n/1024))+' KB';}
function renderSnapshots(){
  var box=$('snapshot-list'),st=$('snapshot-status'); if(!box&&!st)return;
  snapList().then(function(list){
    var today=snapshotDateKey(new Date());
    var hasToday=list.some(function(x){return x.date===today;});
    if(st)st.textContent=hasToday
      ?LB('✅ আজকের অটো ব্যাকআপ রাখা আছে — শেষ '+bnDigits(Math.min(list.length,SNAPSHOT_KEEP))+' দিনের ব্যাকআপ এই ডিভাইসে আছে। সপ্তাহে একবার Export করে Drive/পেনড্রাইভেও রাখুন।',
          '✅ Today’s auto backup is saved — last '+Math.min(list.length,SNAPSHOT_KEEP)+' day(s) kept on this device. Still Export weekly to Drive/pen drive.')
      :LB('📸 আজকের অটো ব্যাকআপ এখনো হয়নি — লগইনেই নিজে হবে, অথবা নিচের বাটনে এখনই রাখুন।',
          '📸 No auto backup yet today — it happens on login, or tap below to save now.');
    if(!box)return;
    if(!list.length){box.innerHTML='<p class="muted">'+LB('এখনো কোনো দৈনিক ব্যাকআপ নেই।','No daily backups yet.')+'</p>';return;}
    box.innerHTML=list.map(function(x){var m=x.meta||{};
      return '<div class="snapshot-row"><div class="snapshot-info"><strong>'+
        (x.date===today?'📸 ':'🗂️ ')+esc(state.lang==='en'?x.date:bnDigits(x.date))+'</strong> '+
        '<span class="muted">'+LB('পণ্য ','products ')+esc(state.lang==='en'?String(m.products||0):bnDigits(m.products||0))+
        ' · '+LB('বিক্রি ','sales ')+esc(state.lang==='en'?String(m.sales||0):bnDigits(m.sales||0))+
        ' · '+esc(fmtBytes(m.bytes))+'</span></div>'+
        '<button class="mini-btn" type="button" data-snap-download="'+esc(x.date)+'">⬇ '+LB('ডাউনলোড','Download')+'</button>'+
        '<button class="mini-btn" type="button" data-snap-restore="'+esc(x.date)+'">↩ '+LB('ফেরত আনুন','Restore')+'</button></div>';}).join('');
    box.querySelectorAll('[data-snap-download]').forEach(function(b){b.onclick=function(){
      if(!requirePin('backup snapshot download (contains baki + staff PIN hashes)'))return;
      snapGet(b.dataset.snapDownload).then(function(json){
        if(!json){toast(LB('ব্যাকআপটা পাওয়া গেল না','Snapshot not found'));return;}
        var blob=new Blob([json],{type:'application/json'});
        var a=document.createElement('a');a.href=URL.createObjectURL(blob);
        a.download='supershop-pos-backup-'+state.settings.branchId+'-'+b.dataset.snapDownload+'.json';
        document.body.appendChild(a);a.click();a.remove();
        setTimeout(function(){URL.revokeObjectURL(a.href);},2000);
        audit('backup_snapshot_download',b.dataset.snapDownload);save();});};});
    box.querySelectorAll('[data-snap-restore]').forEach(function(b){b.onclick=function(){
      snapGet(b.dataset.snapRestore).then(function(json){
        if(!json){toast(LB('ব্যাকআপটা পাওয়া গেল না','Snapshot not found'));return;}
        var res=DataLayer.importBackup(json);
        if(!res.ok){toast('Restore blocked: '+res.errors.join('; '));return;}
        var c=res.counts;
        if(!window.confirm(LB('এই দিনের ব্যাকআপ ফেরত আনবেন? বর্তমান হিসাব বদলে যাবে।','Restore this day’s backup? Current data will be REPLACED.')+'\n'+
          b.dataset.snapRestore+' · '+c.products+' products · '+c.customers+' customers · '+c.sales+' sales'))return;
        if(!guardMembershipWrite('backup snapshot restore'))return;
        if(!requirePin('backup snapshot restore (replaces all data)'))return;
        state=res.state;
        audit('backup_snapshot_restore',b.dataset.snapRestore+' '+c.products+' products, '+c.sales+' sales');
        if(!save()){toast('Could not save restored data — browser storage full');return;}
        clearStoredSession();
        toast(LB('ব্যাকআপ ফেরত এসেছে — আবার PIN দিয়ে লগইন করুন','Backup restored — sign in again with your PIN'));
        setTimeout(function(){location.reload();},600);});};});
  }).catch(function(){});}
/* Run90 data health panel: score + issue rows with jump buttons.
   Read-only — renderDataHealth only reads state via pure dataHealth(). */
function renderDataHealth(){
  var sum=$('data-health-summary'),list=$('data-health-list');
  if(!sum||!list||typeof state==='undefined'||!state)return;
  var h=dataHealth(state,Date.now());
  var num=function(n){return state.lang==='en'?String(n):bnDigits(n);};
  var icon=h.grade==='excellent'?'🟢':(h.grade==='good'?'🟢':(h.grade==='attention'?'🟠':'🔴'));
  sum.innerHTML='<div class="dh-score dh-'+h.grade+'"><strong>'+icon+' '+
    num(h.score)+'/'+num(100)+'</strong> <span>'+esc(LB(h.gradeBn,h.gradeEn))+'</span>'+
    '<span class="muted"> · '+LB('পণ্য ','products ')+num(h.totals.products)+
    ' · '+LB('কাস্টমার ','customers ')+num(h.totals.customers)+
    ' · '+LB('বিক্রি ','sales ')+num(h.totals.sales)+'</span></div>'+
    (h.issues.length?'':'<p class="dh-ok">'+LB('✅ কোনো সমস্যা পাওয়া যায়নি — হিসাব পরিষ্কার আছে।',
      '✅ No problems found — the books are clean.')+'</p>');
  var sevIcon={error:'🔴',warn:'🟠',info:'🔵'};
  list.innerHTML=h.issues.map(function(i){
    return '<div class="dh-row dh-sev-'+i.severity+'"><div class="dh-info"><strong>'+
      sevIcon[i.severity]+' '+esc(LB(i.bn,i.en))+'</strong> '+
      '<span class="dh-count">'+num(i.count)+'</span>'+
      '<div class="muted">'+esc(LB(i.fixBn,i.fixEn))+'</div></div>'+
      '<button class="mini-btn" type="button" data-dh-go="'+esc(i.screen)+'">➡ '+
      LB('ঠিক করতে যান','Go fix it')+'</button></div>';}).join('');
  list.querySelectorAll('[data-dh-go]').forEach(function(b){b.onclick=function(){
    showScreen(b.dataset.dhGo);};});
}
/* Run91 shift handover panel: summary cards + hand-over form + history
   with accept. Lives inside the existing Shift panel (nothing removed). */
function renderHandover(){
  var box=$('handover-box'); if(!box||typeof state==='undefined'||!state)return;
  var sum=shiftHandoverSummary(state,Date.now());
  var num=function(n){return state.lang==='en'?String(n):bnDigits(n);};
  var rows=(state.handovers||[]).slice(0,10).map(function(r){
    var varCls=Math.abs(r.variance)>HANDOVER_VARIANCE_NOTE?'ho-var-bad':
      (r.variance?'ho-var-warn':'ho-var-ok');
    var accept=r.status==='accepted'
      ?'<span class="ho-accepted">✅ '+LB('গ্রহণ করেছেন ','Accepted by ')+esc(r.acceptedBy)+'</span>'
      :'<button class="mini-btn" type="button" data-ho-accept="'+esc(r.id)+'">✅ '+
        LB('গ্রহণ করুন','Accept')+'</button>';
    return '<div class="ho-row"><div class="ho-info"><strong>'+esc(r.id)+'</strong> '+
      esc(r.fromName||'—')+' → '+esc(r.toName)+
      '<div class="muted">'+LB('গোনা ','Counted ')+money(r.counted)+' · '+
      LB('থাকার কথা ','Expected ')+money(r.expected)+' · '+
      '<span class="'+varCls+'">'+LB('গরমিল ','Variance ')+money(r.variance)+'</span>'+
      (r.note?' · '+esc(r.note):'')+'</div></div>'+accept+'</div>';}).join('');
  box.innerHTML=
    '<div class="ho-cards">'+
    '<div class="ho-card"><small>'+LB('আজকের বিক্রি','Sales today')+'</small><b>'+money(sum.salesTotal)+
      '</b><small>'+num(sum.invoices)+' '+LB('টি মেমো','invoices')+'</small></div>'+
    '<div class="ho-card"><small>'+LB('ড্রয়ারে থাকার কথা','Expected in drawer')+'</small><b>'+
      money(sum.expected)+'</b><small>float '+money(sum.float)+'</small></div>'+
    '<div class="ho-card"><small>'+LB('বাকি কাজ','Pending work')+'</small><b>'+
      num(sum.holds+sum.outbox)+'</b><small>'+LB('hold ','holds ')+num(sum.holds)+' · '+
      LB('সিঙ্ক ','sync ')+num(sum.outbox)+' · '+LB('কম স্টক ','low stock ')+num(sum.lowStock)+
      '</small></div></div>'+
    (sum.shiftOpen?'':'<p class="muted">'+LB('শিফট খোলা নেই — আগে উপরে float বসিয়ে শিফট খুলুন, তারপর হ্যান্ডওভার করা যাবে।',
      'Shift is not open — open it above with a float first, then hand over.')+'</p>')+
    (rows?'<h4>'+LB('সাম্প্রতিক হ্যান্ডওভার','Recent handovers')+'</h4>'+rows:
      '<p class="muted">'+LB('এখনো কোনো হ্যান্ডওভার হয়নি।','No handovers yet.')+'</p>');
  box.querySelectorAll('[data-ho-accept]').forEach(function(b){b.onclick=function(){
    var i=(state.handovers||[]).findIndex(function(r){return r.id===b.dataset.hoAccept;});
    if(i<0)return;
    var r=acceptShiftHandover(state.handovers[i],
      currentUser?currentUser.name:'',new Date().toISOString());
    if(!r.ok){toast(r.errors.join('; '));return;}
    state.handovers[i]=r.record;
    emitEvent('SHIFT_HANDOVER_ACCEPTED',r.record.id,r.record);
    audit('shift_handover_accept',r.record.id+' accepted by '+r.record.acceptedBy);
    save();renderSettings();
    toast(LB('✅ হ্যান্ডওভার গ্রহণ হয়েছে: ','✅ Handover accepted: ')+r.record.id);};});
}
function renderSettings(){
  $('set-shop').value=state.settings.shopName;$('set-shop-en').value=state.settings.shopNameEn;
  $('set-address').value=state.settings.address;$('set-bin').value=state.settings.bin;
  $('set-vat').value=state.settings.vatDefault;$('set-sheet').value=state.settings.sheetUrl||'';
  var lc=loyaltyCfg(state.settings);if($('set-loyalty-earn')){$('set-loyalty-earn').value=lc.earnPer100;$('set-loyalty-value').value=lc.pointValue;$('set-loyalty-min').value=lc.minRedeem;$('set-loyalty-max').value=lc.maxPct;}
  $('set-branch-id').value=state.settings.branchId||'MAIN';
  $('set-branch-name').value=state.settings.branchName||'';
  $('set-branch-token').value=state.settings.branchToken||'';
  $('device-id').textContent=state.settings.deviceId+' · event seq '+state.deviceSeq;
  $('set-lang').value=state.lang;
  $('shift-status').textContent=state.shift.open?('Open since '+state.shift.openedAt+' · float '+money(state.shift.float)):'Closed';
  $('queue-status').textContent=state.outbox.length+' event(s) in sync outbox · branch '+state.settings.branchId+
    ' · '+(isOnline()?'Online':'Offline')+' · events clear only when the Sheet acks them (inserted/duplicate); '+
    'conflicts go to the dead-letter below, never silently dropped.';
  $('dead-letter').innerHTML=state.deadLetter.length
    ? '<h4>Sync conflicts / dead-letter ('+state.deadLetter.length+') — HQ review</h4>'+
      state.deadLetter.slice(0,10).map(function(d){
        return '<p class="danger">'+esc(d.event.type)+' '+esc(d.event.entityId)+' — '+esc(d.status)+': '+esc(d.reason)+'</p>';}).join('')
    : '<p class="muted">No sync conflicts.</p>';
  var bs=$('backup-status'); if(bs){var bh2=backupHealth(state.settings.lastBackupAt,Date.now());
    bs.textContent=bh2.status==='never'?'⚠️ এখনো backup নেওয়া হয়নি — আজই একটা export করে নিরাপদ জায়গায় রাখুন।':
      (bh2.labelBn+' · Last backup: '+state.settings.lastBackupAt+' ('+bh2.ageHours+' ঘণ্টা আগে) · branch '+state.settings.branchId+
       (bh2.due?' — দিন শেষে export করে Google Drive/pen-drive-এ রাখুন।':''));}
  renderAutoSyncStatus();
  renderSnapshots();
  renderDataHealth();
  renderHandover();
  renderSetupPanel();
  renderMembershipSettings();renderMembershipBanner();
  renderCashMovements();
  renderInbound();
  var ps=$('pull-status'); if(ps)ps.textContent=state.settings.lastPullAt?('Last catalog pull: '+state.settings.lastPullAt):'এখনো catalog pull হয়নি।';
  updateLogoPreview();
  renderUsers();
  renderCoupons();
  renderPlan();
  renderStatus();
}
var syncAttempt=0,syncInFlight=false,autoSyncTimer=null,autoSyncDebounce=null,autoSyncNextRetryAt=0;
function autoSyncOn(){return membershipMode()==='real'||state.settings.autoSync===true;}
function renderAutoSyncStatus(){
  var tg=$('auto-sync-toggle'),st=$('auto-sync-state'),el=$('auto-sync-status');
  var row=$('auto-sync-row'); if(row)row.style.display=membershipMode()==='real'?'none':'';
  if(tg)tg.checked=autoSyncOn();
  if(st){st.textContent=autoSyncOn()?'ON':'OFF';
    st.className='auto-sync-state '+(autoSyncOn()?'is-on':'is-off');}
  if(!el)return;
  var s=autoSyncStatus({enabled:autoSyncOn(),online:isOnline(),
    outboxLength:state.outbox.length,hasUrl:!!(state.settings.sheetUrl||'').trim(),
    inFlight:syncInFlight,lastSyncAt:state.settings.lastSyncAt||'',
    retryInMs:Math.max(0,autoSyncNextRetryAt-Date.now())});
  el.textContent=state.lang==='en'?s.labelEn:s.labelBn;
  el.className='auto-sync-status auto-sync-'+s.code;
}
function scheduleAutoSyncRetry(){
  if(!autoSyncOn())return;
  var delay=autoSyncRetryMs(Math.max(0,syncAttempt-1)); // first retry 5s, then 10/20/40/60
  autoSyncNextRetryAt=Date.now()+delay;
  clearTimeout(autoSyncTimer);
  autoSyncTimer=setTimeout(function(){autoSyncNextRetryAt=0;attemptAutoSync('retry');},delay);
  renderAutoSyncStatus();
}
function attemptAutoSync(reason){
  var d=autoSyncDecision({enabled:autoSyncOn(),online:isOnline(),
    outboxLength:state.outbox.length,hasUrl:!!(state.settings.sheetUrl||'').trim(),
    inFlight:syncInFlight,now:Date.now(),nextRetryAt:autoSyncNextRetryAt});
  renderAutoSyncStatus();
  if(d.sync)syncNow({auto:true,reason:reason||''});
  return d;
}
function queueAutoSync(){
  renderAutoSyncStatus();
  if(!autoSyncOn())return; // demo default OFF: manual Sync Now only
  clearTimeout(autoSyncDebounce);
  autoSyncDebounce=setTimeout(function(){attemptAutoSync('event');},1500);
}
function syncNow(opts){
  opts=opts||{}; var auto=!!opts.auto;
  if(syncInFlight){if(!auto)toast(LB('সিঙ্ক চলছে — একটু অপেক্ষা করুন','Sync already running — please wait'));return;}
  if(!isOnline()){if(!auto)toast('Offline — outbox kept ('+state.outbox.length+' events)');
    renderAutoSyncStatus();return;}
  if(!state.outbox.length){if(!auto)toast('Outbox empty — nothing to sync');
    renderAutoSyncStatus();return;}
  var url=(state.settings.sheetUrl||'').trim();
  if(!url){if(!auto)toast('Set the Google Sheet sync URL first — events stay safely in the outbox until acked');
    renderAutoSyncStatus();return;}
  var batch=state.outbox.slice(0,200);
  // Legacy sales array included so an old (v1) Apps Script deployment still
  // mirrors sales; the v2 script ignores it when events are present.
  var legacySales=batch.filter(function(e){return e.type==='SALE_CREATED';})
    .map(function(e){return e.payload;});
  syncInFlight=true; renderAutoSyncStatus();
  fetch(url,{method:'POST',headers:{'Content-Type':'text/plain'},
    body:JSON.stringify({type:'events',branchId:state.settings.branchId,
      token: state.settings.branchToken||'',events:batch,sales:legacySales})})
    .then(function(r){return r.text();})
    .then(function(text){
      syncInFlight=false;
      var resp=null; try{resp=JSON.parse(text);}catch(e){}
      if(resp&&resp.ok===false){
        syncAttempt++;
        if(syncAttempt===1)audit('sync_rejected',(resp.error||'unknown')+' · outbox kept '+state.outbox.length);
        save(); renderAutoSyncStatus(); renderStatus();
        if(!auto)toast('Sheet rejected sync: '+(resp.error||'unknown')+' — outbox kept'+
          (autoSyncOn()?' · auto-retry in '+Math.round(autoSyncRetryMs(syncAttempt-1)/1000)+'s':''));
        scheduleAutoSyncRetry(); return;
      }
      var acks=[];
      if(resp&&Array.isArray(resp.acks))acks=resp.acks;
      else if(resp&&(resp.inserted||resp.skippedDuplicates)){
        // v1 script acked sale UUIDs only; map them back to sale events.
        var done={}; (resp.inserted||[]).concat(resp.skippedDuplicates||[])
          .forEach(function(u){done[u]=1;});
        batch.forEach(function(e){
          if(e.type==='SALE_CREATED'&&done[e.payload.uuid])
            acks.push({eventId:e.eventId,status:'inserted'});});
      }
      var res=applyAcks(state.outbox,acks);
      state.outbox=res.queue;
      state.deadLetter=res.deadLetter.concat(state.deadLetter).slice(0,100);
      syncAttempt=0; autoSyncNextRetryAt=0;
      state.settings.lastSyncAt=new Date().toISOString();
      audit('sync_acked',res.cleared.length+' cleared, '+res.deadLetter.length+' conflicts, '+state.outbox.length+' remaining'+(auto?' (auto)':''));
      save();renderSettings();renderStatus();
      if(!auto)toast('Synced: '+res.cleared.length+' event(s) acked'+
        (res.deadLetter.length?' · '+res.deadLetter.length+' conflict(s) — see Settings':'')+
        (state.outbox.length?' · '+state.outbox.length+' still queued':''));
      if(state.outbox.length&&autoSyncOn())
        setTimeout(function(){attemptAutoSync('continue');},500); // next 200-batch / un-acked
    })
    .catch(function(){
      syncInFlight=false;
      syncAttempt++;
      if(syncAttempt===1)audit('sync_failed','network · outbox kept '+state.outbox.length);
      save(); renderAutoSyncStatus(); renderStatus();
      if(!auto)toast('Sheet sync failed — outbox kept'+
        (autoSyncOn()?', auto-retry in '+Math.round(autoSyncRetryMs(syncAttempt-1)/1000)+'s':', press Sync Now to retry'));
      scheduleAutoSyncRetry();
    });
}

function pullNow(){
  if(!isOnline()){toast('Offline — catalog pull needs internet; local prices unchanged');return;}
  var url=(state.settings.sheetUrl||'').trim();
  if(!url){toast('Set the Google Sheet sync URL first — then Pull catalog works');return;}
  var sep=url.indexOf('?')>=0?'&':'?';
  fetch(url+sep+'action=pull&branchId='+encodeURIComponent(state.settings.branchId))
    .then(function(r){return r.text();})
    .then(function(text){
      var resp=null; try{resp=JSON.parse(text);}catch(e){}
      if(!resp||resp.ok===false){toast('Catalog pull failed: '+((resp&&resp.error)||'bad response')+' — local data unchanged');return;}
      var res=mergeCatalog(state.products,resp.catalog||[]);
      state.products=res.products;
      var cres=mergeCustomers(state.customers,resp.customers||[]);
      state.customers=cres.customers;
      state.inboundTransfers=pendingInbound(resp.inboundTransfers||[],state.transfers);
      state.settings.lastPullAt=new Date().toISOString();
      audit('catalog_pulled','added '+res.added+', updated '+res.updated+', skipped(stale) '+res.skipped+', rejected '+res.rejected+', customers added '+cres.added+', inbound pending '+state.inboundTransfers.length);
      save();renderSettings();renderInventory();renderPOS();
      toast('Catalog pulled: '+res.added+' new, '+res.updated+' updated, '+cres.added+' customer(s) added'+(res.skipped?', '+res.skipped+' stale skipped':'')+(state.inboundTransfers.length?' · '+state.inboundTransfers.length+' inbound transfer(s) waiting — see Settings':''));
    })
    .catch(function(){toast('Catalog pull failed (network) — local data unchanged');});
}
function renderInbound(){
  var el=$('inbound-list'); if(!el)return;
  var list=pendingInbound(state.inboundTransfers||[],state.transfers);
  el.innerHTML=list.length?('<h4>'+LB('আসন্ন স্থানান্তর','Inbound waiting')+' ('+list.length+')</h4>'+list.map(function(t,i){
    var items=(t.items||[]).map(function(x){return esc(x.nameBn||x.nameEn||x.productId)+' × '+esc(x.qty);}).join(', ');
    return '<p>'+esc(t.transferId)+' · '+esc(t.fromBranch||'')+' থেকে · '+items+
      ' <button class="btn btn-ghost" type="button" data-inbound="'+i+'">গ্রহণে যান</button></p>';}).join(''))
    :'<p class="muted">'+LB('কোনো আসন্ন স্থানান্তর অপেক্ষায় নেই। তালিকা টানুন চাপলে প্রধান কার্যালয় থেকে আসন্ন স্থানান্তর দেখাবে।','No incoming transfer waiting. Press Pull catalog to show incoming transfers from HQ.')+'</p>';
  el.querySelectorAll('[data-inbound]').forEach(function(b){b.onclick=function(){
    var t=list[Number(b.dataset.inbound)]; if(!t)return;
    showScreen('inventory');
    var first=(t.items||[])[0]||{};
    if($('trf-product')&&first.productId)$('trf-product').value=first.productId;
    if($('trf-qty'))$('trf-qty').value=first.qty||'';
    if($('trf-to'))$('trf-to').value=t.fromBranch||'';
    if($('trf-in-id'))$('trf-in-id').value=t.transferId;
    toast('Transfer '+t.transferId+' বসানো হয়েছে — যাচাই করে গ্রহণ করুন চাপুন');
  };});
}

/* Collapsible sidebar (icon-only / expanded). UI preference only —
   stored apart from shop data, so the DataLayer/server shape is untouched. */
function setSidebarCollapsed(collapsed){
  var layout=document.querySelector('.layout');
  if(layout)layout.classList.toggle('sidebar-collapsed',!!collapsed);
  var btn=$('sidebar-toggle');
  if(btn){btn.setAttribute('aria-expanded',collapsed?'false':'true');
    btn.querySelector('span').textContent=collapsed?'▶':'◀';
    btn.title=collapsed?LB('সাইডবার বড় করুন','Expand sidebar')
                       :LB('সাইডবার ছোট করুন','Collapse sidebar');}
  document.querySelectorAll('.side-nav button').forEach(function(b){
    var label=b.querySelector('span');
    if(collapsed&&label)b.title=label.textContent.trim();
    else b.removeAttribute('title');});
  try{localStorage.setItem('pos-sidebar-collapsed',collapsed?'1':'0');}catch(e){}
}
function initSidebar(){
  var collapsed=false;
  try{collapsed=localStorage.getItem('pos-sidebar-collapsed')==='1';}catch(e){}
  setSidebarCollapsed(collapsed);
  var btn=$('sidebar-toggle');
  if(btn)btn.onclick=function(){
    var layout=document.querySelector('.layout');
    setSidebarCollapsed(!(layout&&layout.classList.contains('sidebar-collapsed')));};
}

/* wire up */
document.addEventListener('DOMContentLoaded',function(){
  initSidebar();
  document.querySelectorAll('[data-nav]').forEach(function(b){b.onclick=function(){showScreen(b.dataset.nav);};});
  function toggleLang(){var repActive=document.querySelector('.rep-chip.active');
    var repJump=repActive?repActive.getAttribute('data-rep-jump'):null;
    /* Keep a half-typed PIN across a language switch on the locked
       card (showScreen re-locks and would wipe it); the 30s wipe
       timer re-arms, so hygiene is unchanged. */
    var lm0=$('login-modal'),keepPin=(lm0&&lm0.classList.contains('open')&&$('login-pin'))?$('login-pin').value:'';
    var keepVerified=(lm0&&lm0.classList.contains('open'))?membershipVerified:null;
    var keepStatus=keepVerified?lastLoginShopStatus:null;
    var keepUser=(keepVerified&&$('login-user'))?$('login-user').value:'';
    state.lang=state.lang==='bn'?'en':'bn';save();applyLang();showScreen(document.querySelector('.screen.active').id.replace('screen-',''));
    if(keepVerified&&$('login-modal').classList.contains('open')){
      membershipVerified=keepVerified;fillLoginStaffOptions(keepVerified.staff);
      if(keepUser&&$('login-user'))$('login-user').value=keepUser;
      updateLoginIdentity();
      if(keepStatus)setLoginShopStatus(keepStatus.text,keepStatus.ok);}
    if(keepPin&&$('login-pin')&&!$('login-pin').disabled){
      $('login-pin').value=keepPin;updatePinDots();armLoginPinClear();}
    if(repJump)document.querySelectorAll('.rep-chip').forEach(function(c){
      var on=c.getAttribute('data-rep-jump')===repJump;
      c.classList.toggle('active',on);
      if(on)c.setAttribute('aria-current','true');else c.removeAttribute('aria-current');});
    var layout=document.querySelector('.layout');
    setSidebarCollapsed(!!(layout&&layout.classList.contains('sidebar-collapsed')));}
  $('lang-toggle').onclick=toggleLang;
  if($('login-lang'))$('login-lang').onclick=toggleLang;
  $('offline-toggle').onchange=function(e){state.onlineOverride=e.target.checked;save();renderStatus();
    toast(isOnline()?'Online':'Offline mode — sales will queue with UUID');
    if(isOnline()){autoSyncNextRetryAt=0;attemptAutoSync('online-mode');}};
  window.addEventListener('online',function(){renderStatus();
    autoSyncNextRetryAt=0;clearTimeout(autoSyncTimer);attemptAutoSync('online');});
  window.addEventListener('offline',function(){renderStatus();renderAutoSyncStatus();});
  /* Auto-sync toggle: visible in Settings, DEMO default OFF — only the
     user turning it ON enables it (persisted). Real build: always auto. */
  if($('auto-sync-toggle'))$('auto-sync-toggle').onchange=function(e){
    state.settings.autoSync=e.target.checked===true;
    audit(state.settings.autoSync?'auto_sync_on':'auto_sync_off','manual toggle in Settings');
    save();renderStatus();
    if(state.settings.autoSync){syncAttempt=0;autoSyncNextRetryAt=0;
      toast(LB('🟢 অটো সিঙ্ক চালু — এখন থেকে নিজে পাঠাবে','🟢 Auto-sync ON — it will send by itself now'));
      attemptAutoSync('toggle-on');}
    else{clearTimeout(autoSyncTimer);clearTimeout(autoSyncDebounce);autoSyncNextRetryAt=0;
      toast(LB('🔘 অটো সিঙ্ক বন্ধ — শুধু “সিঙ্ক করুন” বোতামে পাঠাবে','🔘 Auto-sync OFF — only the Sync Now button sends'));}
    renderAutoSyncStatus();};
  renderAutoSyncStatus();
  setInterval(function(){attemptAutoSync('periodic');},60000);
  if(autoSyncOn())setTimeout(function(){attemptAutoSync('startup');},2000);
  $('pos-search').addEventListener('input',renderPOS);
  $('pos-search').addEventListener('keydown',function(e){
    if(e.key!=='Enter')return;
    var q=e.target.value.trim();
    var exact=state.products.find(function(p){return p.barcode===q;});
    if(exact){addToCart(exact.id,1);e.target.value='';renderPOS();toast('Barcode: '+exact.nameBn);}
    else toast('No exact barcode match: '+q);
  });
  $('pos-customer').onchange=renderCart;
  $('quick-add-customer').onclick=function(){openQuickAdd(true);};
  $('add-customer-btn').onclick=function(){openQuickAdd(false);};
  if($('baki-filter'))$('baki-filter').onchange=renderCustomers;
  ['cust-ins-from','cust-ins-to','cust-ins-sort','cust-ins-segment'].forEach(function(id){
    if($(id))$(id).addEventListener('change',renderCustomerInsights);});
  if($('cust-ins-search'))$('cust-ins-search').addEventListener('input',renderCustomerInsights);
  if($('cust-ins-csv'))$('cust-ins-csv').onclick=function(){
    downloadTextFile('top-customers.csv',customerInsightsCsv(custInsightsFromUi()));
    audit('customer_insights_csv','top customers csv');save();
    toast('CSV download হয়েছে: top-customers.csv');};
  if($('abc-window'))$('abc-window').onchange=renderReports;
  ['cashier-from','cashier-to','branch-from','branch-to','pnl-from','pnl-to','heat-from','heat-to'].forEach(function(id){var el=$(id);
    if(el)el.addEventListener('change',renderReports);});

  if($('bs-csv'))$('bs-csv').onclick=function(){
    var today2=new Date().toISOString().slice(0,10);
    var rep=buildBalanceSheet(state,{asOf:today2,
      drawerCash:todayDrawer().expected});
    downloadTextFile('balance-sheet-'+today2+'.csv',balanceSheetCsv(rep));
    audit('balance_sheet_csv','assets '+rep.totalAssets+
      ' · liabilities '+rep.totalLiabilities+' · equity '+rep.equity);
    save();toast('⚖️ Balance Sheet CSV download হয়েছে');};
  if($('cf-csv'))$('cf-csv').onclick=function(){
    var pf=$('pnl-from'),pt=$('pnl-to');
    var rep=buildCashFlow(state,{from:pf?pf.value:'',to:pt?pt.value:''});
    downloadTextFile('cash-flow-'+(rep.from||'all')+'-'+(rep.to||'all')+'.csv',
      cashFlowCsv(rep));
    audit('cash_flow_csv',(rep.from||'all')+' -> '+(rep.to||'all')+
      ' · operating '+rep.operatingNet+' · net '+rep.netChange);
    save();toast('💧 Cash Flow CSV download হয়েছে');};

  if($('fr-csv'))$('fr-csv').onclick=function(){
    var pf=$('pnl-from'),pt=$('pnl-to');
    var today3=new Date().toISOString().slice(0,10);
    var rep=buildFinancialRatios(state,{from:pf?pf.value:'',
      to:pt?pt.value:'',asOf:today3,drawerCash:todayDrawer().expected});
    downloadTextFile('financial-ratios-'+(rep.from||'all')+'-'+
      (rep.to||'all')+'.csv',financialRatiosCsv(rep));
    audit('financial_ratios_csv',(rep.from||'all')+' -> '+(rep.to||'all')+
      ' · score '+(rep.scorePct==null?'—':rep.scorePct));
    save();toast('🩺 Financial Ratios CSV download হয়েছে');};
  if($('pp-csv'))$('pp-csv').onclick=function(){
    var pf=$('pnl-from'),pt=$('pnl-to');
    var rep=productProfitability(state,{from:pf?pf.value:'',
      to:pt?pt.value:''});
    downloadTextFile('product-profitability-'+(rep.from||'all')+'-'+
      (rep.to||'all')+'.csv',productProfitabilityCsv(rep));
    audit('product_profitability_csv',(rep.from||'all')+' -> '+
      (rep.to||'all')+' · gross profit '+rep.totals.grossProfit+
      ' · loss products '+rep.counts.loss);
    save();toast('🏷️ Product Profitability CSV download হয়েছে');};
  if($('heat-csv'))$('heat-csv').onclick=function(){
    var hf=$('heat-from'),ht=$('heat-to');
    var rep=salesHeatmap(state,{from:hf?hf.value:'',to:ht?ht.value:'',
      tzOffsetMinutes:-new Date().getTimezoneOffset()});
    downloadTextFile('sales-heatmap-'+(rep.from||'all')+'-'+(rep.to||'all')+'.csv',
      salesHeatmapCsv(rep));
    audit('heatmap_csv',(rep.from||'all')+' -> '+(rep.to||'all')+' · '+rep.slots.length+' slots');
    save();toast('🔥 Sales heatmap CSV download হয়েছে');};
  if($('branch-csv'))$('branch-csv').onclick=function(){
    var bf=$('branch-from'),bt3=$('branch-to');
    var rep=branchComparison(state,{from:bf?bf.value:'',to:bt3?bt3.value:''});
    downloadTextFile('branch-comparison-'+(rep.from||'all')+'-'+(rep.to||'all')+'.csv',
      branchComparisonCsv(rep));
    audit('branch_csv',(rep.from||'all')+' -> '+(rep.to||'all')+' · '+rep.rows.length+' branches');
    save();toast('🏪 Branch comparison CSV download হয়েছে');};
  if($('pnl-csv'))$('pnl-csv').onclick=function(){
    var pf=$('pnl-from'),pt=$('pnl-to');
    var rep=buildProfitLoss(state,{from:pf?pf.value:'',to:pt?pt.value:''});
    downloadTextFile('profit-loss-'+(rep.from||'all')+'-'+(rep.to||'all')+'.csv',
      profitLossCsv(rep));
    audit('pnl_csv',(rep.from||'all')+' -> '+(rep.to||'all')+' · net profit '+rep.netProfit);
    save();toast('🧮 Profit & Loss CSV download হয়েছে');};
  if($('mushak-csv'))$('mushak-csv').onclick=function(){
    var pf=$('pnl-from'),pt=$('pnl-to');
    var reg=vatRegisters(state,{from:pf?pf.value:'',to:pt?pt.value:''});
    downloadTextFile('mushak-registers-'+(reg.from||'all')+'-'+(reg.to||'all')+'.csv',
      vatRegisterCsv(reg));
    audit('mushak_csv',(reg.from||'all')+' -> '+(reg.to||'all')+
      ' · net VAT payable '+reg.netVatPayable);
    save();toast('📚 Mushak register CSV download হয়েছে');};
  if($('cashier-csv'))$('cashier-csv').onclick=function(){
    var cf=$('cashier-from'),ct=$('cashier-to');
    var rep=cashierPerformance(state.sales,state.returns,state.audit,state.quotations,
      cf?cf.value:'',ct?ct.value:'');
    downloadTextFile('cashier-performance-'+(rep.from||'all')+'-'+(rep.to||'all')+'.csv',
      cashierCsv(rep));
    audit('cashier_csv',(rep.from||'all')+' -> '+(rep.to||'all')+' · '+rep.rows.length+' staff');
    save();toast('👥 Cashier performance CSV download হয়েছে');};
  if($('dayend-date'))$('dayend-date').addEventListener('change',renderDayEnd);
  if($('dayend-counted'))$('dayend-counted').addEventListener('input',renderDayEnd);
  document.querySelectorAll('.denom-count').forEach(function(el){
    el.addEventListener('input',updateDenomTotal);});
  if($('denom-clear'))$('denom-clear').onclick=function(){
    document.querySelectorAll('.denom-count').forEach(function(el){el.value='';});
    updateDenomTotal();};
  if($('dayend-close'))$('dayend-close').onclick=closeDayFromUi;
  if($('dayend-csv'))$('dayend-csv').onclick=function(){
    downloadTextFile('day-closings.csv',dayClosingsCsv(state.dayClosings));
    audit('day_closing_csv',(state.dayClosings||[]).length+' closings');save();
    toast('🌙 Day-closing CSV download হয়েছে');};
  if($('abc-filter'))$('abc-filter').onchange=renderReports;
  if($('abc-csv'))$('abc-csv').onclick=function(){
    var w=$('abc-window')?Number($('abc-window').value)||90:90;
    downloadTextFile('abc-dead-stock-'+new Date().toISOString().slice(0,10)+'.csv',
      abcCsv(abcAnalysis(state.products,state.sales,state.returns,
        {windowDays:w,today:new Date().toISOString().slice(0,10)})));
    audit('abc_csv',w+'d');save();toast('ABC / dead-stock CSV download হয়েছে');};
  if($('baki-aging-csv'))$('baki-aging-csv').onclick=function(){
    downloadTextFile('baki-aging.csv',bakiAgingCsv(state.customers,new Date().toISOString().slice(0,10)));
    audit('baki_aging_csv','');save();toast('বাকি aging CSV download হয়েছে');};
  $('qc-cancel').onclick=closeQuickAdd;
  $('qc-save').onclick=saveQuickAdd;
  $('qc-use-existing').onclick=function(){
    if(!quickAddDuplicateId)return; closeQuickAdd();
    if(quickAddReturnToPos)selectCustomerInPos(quickAddDuplicateId); else renderCustomers();
    toast('Existing customer selected — no duplicate created');};
  ['qc-name','qc-phone','qc-limit','qc-opening','qc-address'].forEach(function(id){
    $(id).addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();saveQuickAdd();}});});
  $('pos-discount').addEventListener('input',function(){syncDiscountFrom('pct');});
  $('pos-discount-amt').addEventListener('change',function(){syncDiscountFrom('amount');});
  $('pos-payable').addEventListener('change',function(){syncDiscountFrom('total');});
  $('quotation-toggle').onchange=function(e){setPosMode(e.target.checked,true);};
  if($('pos-mode-sale'))$('pos-mode-sale').onclick=function(){if(isQuotation)setPosMode(false,true);};
  if($('pos-mode-quote'))$('pos-mode-quote').onclick=function(){if(!isQuotation)setPosMode(true,true);};
  if($('pos-barcode-btn'))$('pos-barcode-btn').onclick=openCameraScan;
  if($('camera-close'))$('camera-close').onclick=function(){stopCameraScan();
    var s=$('pos-search');if(s)s.focus();};
  if($('camera-torch'))$('camera-torch').onclick=function(){
    if(!cameraStream)return;var track=cameraStream.getVideoTracks()[0];if(!track)return;
    var on=this.dataset.on!=='1';this.dataset.on=on?'1':'0';
    track.applyConstraints({advanced:[{torch:on}]}).catch(function(){});};
  document.addEventListener('keydown',function(e){
    var scr=$('screen-pos');
    if(!scr||!scr.classList.contains('active'))return;
    if(document.querySelector('.modal.open'))return;
    if(e.key==='F2'){e.preventDefault();var s=$('pos-search');if(s){s.focus();s.select();}}
    else if(e.key==='F9'){e.preventDefault();parkCart();}
    else if(e.key==='F8'){e.preventDefault();openCheckout();}
  });
  $('hold-btn').onclick=parkCart;
  if($('hold-search'))$('hold-search').addEventListener('input',renderHolds);
  ['hold-name','hold-note'].forEach(function(id){var el=$(id);if(el)el.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();parkCart();}});});
  $('checkout-btn').onclick=openCheckout;
  $('return-find').onclick=findReturnSale;
  document.querySelectorAll('[data-invpanel]').forEach(function(b){
    b.onclick=function(){showInvPanel(b.dataset.invpanel,true);};});
  if($('lbl-search'))$('lbl-search').addEventListener('input',renderLabels);
  document.querySelectorAll('[data-prod-search]').forEach(function(box){
    box.placeholder=LB('পণ্যের নাম বা বারকোড লিখুন…','Type a product name or barcode…');
    box.addEventListener('input',function(){renderInventory();});});
  if($('ph-product'))$('ph-product').addEventListener('change',renderProductPhoto);
  if($('ph-file'))$('ph-file').addEventListener('change',function(){
    var file=this.files&&this.files[0]; this.value='';
    var p=productById(($('ph-product')||{}).value);
    if(!p){toast(LB('আগে পণ্য বাছুন','Choose a product first'));return;}
    readProductPhotoFile(file,function(dataUrl){saveProductPhoto(p,dataUrl);});});
  if($('ph-remove'))$('ph-remove').onclick=function(){
    var p=productById(($('ph-product')||{}).value);
    if(!p||!p.image){toast(LB('সরানোর মতো ছবি নেই','There is no photo to remove'));return;}
    saveProductPhoto(p,'');};
  if($('np-photo'))$('np-photo').addEventListener('change',function(){
    var file=this.files&&this.files[0]; this.value='';
    readProductPhotoFile(file,function(dataUrl){
      pendingProductPhoto=dataUrl;updateNewProductPhotoPreview();
      toast(LB('📷 ছবি বেছে নেওয়া হয়েছে — পণ্য যোগ করলেই সেভ হবে','📷 Photo chosen — it saves when you add the product'));});});
  if($('np-photo-remove'))$('np-photo-remove').onclick=function(){
    pendingProductPhoto='';updateNewProductPhotoPreview();};
  document.querySelectorAll('[data-lbl-step]').forEach(function(b){
    b.onclick=function(){var q=$('lbl-qty');
      q.value=clampLabelQty(clampLabelQty(q.value)+Number(b.dataset.lblStep));
      renderLabels();};});
  document.querySelectorAll('[data-lbl-qty]').forEach(function(b){
    b.onclick=function(){$('lbl-qty').value=b.dataset.lblQty;renderLabels();};});
  document.querySelectorAll('[data-lbl-size]').forEach(function(b){
    b.onclick=function(){$('lbl-size').value=b.dataset.lblSize;renderLabels();};});
  if($('lbl-qty'))$('lbl-qty').addEventListener('input',renderLabels);
  if($('lbl-add'))$('lbl-add').onclick=addLabelToQueue;
  if($('lbl-generate'))$('lbl-generate').onclick=generateBarcodeForSelected;
  if($('lbl-print'))$('lbl-print').onclick=printLabels;
  if($('lbl-clear'))$('lbl-clear').onclick=function(){labelQueue=[];renderLabels();};
  ['lbl-product','lbl-size','lbl-shop','lbl-price'].forEach(function(id){
    if($(id))$(id).addEventListener('change',renderLabels);});
  if($('adj-apply'))$('adj-apply').onclick=applyStockAdjust;
  if($('prc-apply'))$('prc-apply').onclick=applySinglePriceChange;
  if($('prc-product'))$('prc-product').addEventListener('change',fillPriceControl);
  if($('prc-bulk-apply'))$('prc-bulk-apply').onclick=applyBulkPriceChange;
  ['prc-bulk-category','prc-bulk-pct','prc-bulk-round'].forEach(function(id){
    if($(id))$(id).addEventListener('input',renderBulkPreview);
    if($(id))$(id).addEventListener('change',renderBulkPreview);});
  if($('prc-csv'))$('prc-csv').onclick=function(){
    downloadTextFile('price-history.csv',priceHistoryCsv(state.priceChanges));
    audit('price_csv','price history csv');save();toast('CSV download হয়েছে: price-history.csv');};
  ['adj-product','adj-mode'].forEach(function(id){
    if($(id))$(id).addEventListener('change',renderStockAdjust);});
  if($('trf-send'))$('trf-send').onclick=sendTransfer;
  if($('trf-receive'))$('trf-receive').onclick=receiveTransfer;
  $('return-invoice').addEventListener('keydown',function(e){if(e.key==='Enter')findReturnSale();});
  $('pay-cancel').onclick=function(){$('pay-modal').classList.remove('open');};
  ['cash','bkash','nagad','card','baki'].forEach(function(m){$('pay-'+m).addEventListener('input',function(){
    if(m==='cash')$('pay-tendered').value=$('pay-cash').value;updatePayBalance();});});
  if($('pay-loyalty-points'))$('pay-loyalty-points').addEventListener('input',updatePayBalance);
  ['pay-gift-code','pay-gift-amount'].forEach(function(id){var el=$(id);if(el)el.addEventListener('input',function(){
    var code=normalizeGiftCode($('pay-gift-code').value),hint=$('gift-hint');
    if(hint){if(!code)hint.textContent='Code বসালে balance দেখাবে';
      else{var g=findGiftCard(state.giftCards,code),today=new Date().toISOString().slice(0,10);
        hint.textContent=g?('🎁 '+g.code+' · বাকি '+money(g.balance)+' · '+giftCardStatus(g,today)+' · মেয়াদ '+g.expiryDate):'⚠️ এই code-এর কার্ড পাওয়া যায়নি';}}
    updatePayBalance();});});
  var giftForm=$('gift-form');
  if(giftForm)giftForm.onsubmit=function(e){e.preventDefault();
    state.giftSeq=(state.giftSeq||0)+1;
    var r=makeGiftCard({amount:$('gift-amount').value,method:$('gift-method').value,txnId:$('gift-txn').value,
      buyer:$('gift-buyer').value,recipient:$('gift-recipient').value,phone:$('gift-phone').value,
      expiryMonths:$('gift-months').value,note:$('gift-note').value},
      state.giftCards,state.giftSeq,state.settings.branchId,new Date().toISOString().slice(0,10),existingTxnIds());
    if(!r.ok){state.giftSeq--;toast(r.errors.join('; '));return;}
    if(!guardClosedDate(new Date().toISOString().slice(0,10),'gift card issue')){state.giftSeq--;return;}
    state.giftCards.unshift(r.card);
    emitEvent('GIFT_CARD_ISSUED',r.card.code,r.card);
    audit('gift_issued',r.card.code+' '+money(r.card.amount)+' via '+r.card.method+(r.card.buyer?' · '+r.card.buyer:''));
    save();e.target.reset();renderGiftCards();
    toast('🎁 গিফট কার্ড তৈরি: '+r.card.code+' · '+money(r.card.amount)+' — ছাপিয়ে কাস্টমারকে দিন');};
  if($('gift-csv'))$('gift-csv').onclick=function(){
    downloadTextFile('gift-cards.csv',giftCsv(state.giftCards,new Date().toISOString().slice(0,10)));
    audit('gift_csv','gift cards csv');save();toast('CSV download হয়েছে: gift-cards.csv');};
  $('pay-tendered').addEventListener('input',function(){$('pay-cash').value=$('pay-tendered').value;updatePayBalance();});
  document.querySelectorAll('[data-fill]').forEach(function(b){b.onclick=function(){fillPayRemaining(b.getAttribute('data-fill'));};});
  $('pay-confirm').onclick=confirmCheckout;
  document.querySelectorAll('[data-invfilter]').forEach(function(b){b.onclick=function(){invFilter=b.dataset.invfilter;renderInventory();};});
  /* Run80 View Stock search: live filter, focus stays in the box */
  if($('inv-stock-search')){
    $('inv-stock-search').addEventListener('input',renderInventory);
    $('inv-stock-search').addEventListener('keydown',function(e){
      if(e.key==='Escape'){this.value='';renderInventory();}
      if(e.key==='Enter')e.preventDefault();});}
  if($('inv-stock-clear'))$('inv-stock-clear').onclick=function(){
    var b=$('inv-stock-search');if(b){b.value='';b.focus();}renderInventory();};
  ['inv-stock-category','inv-stock-sort'].forEach(function(id){
    if($(id))$(id).addEventListener('change',renderInventory);});
  $('add-product-form').onsubmit=function(e){
    e.preventDefault();
    var enteredBarcode=String($('np-barcode').value||'').trim();
    if(enteredBarcode&&state.products.some(function(x){return String(x.barcode)===enteredBarcode;})){
      toast('এই barcode অন্য পণ্যে আছে — duplicate barcode চলবে না');return;}
    var id='P'+Date.now().toString().slice(-6);
    var unit=normalizeUnit($('np-unit')?$('np-unit').value:'pcs');
    var stock=round3(Number($('np-stock').value)||0),cost=Number($('np-cost').value)||0;
    if(stock>0&&!validateQtyForUnit(stock,unit).ok){toast(validateQtyForUnit(stock,unit).errors.join('; '));return;}
    var newProduct={id:id,nameBn:$('np-name-bn').value,nameEn:$('np-name-en').value||$('np-name-bn').value,
      barcode:enteredBarcode||makeInternalBarcode(state.products.map(function(x){return x.barcode;}),state.products.length+1),category:$('np-category').value,
      cost:cost,price:Number($('np-price').value)||0,wholesale:Number($('np-wholesale').value)||0,
      vatRate:Number($('np-vat').value)||0,stock:stock,unit:unit,lowAt:Number($('np-low').value)||10,
      supplierId:($('np-supplier')||{}).value||'',parLevel:Number(($('np-par')||{}).value)||0,
      leadDays:Number(($('np-lead')||{}).value)||2,packSize:Number(($('np-pack')||{}).value)||1,
      image:pendingProductPhoto,batches:[{id:id+'-B1',qty:stock,expiry:$('np-expiry').value||new Date(Date.now()+90*864e5).toISOString().slice(0,10),cost:cost}]};
    state.products.unshift(newProduct);
    emitEvent('PRODUCT_UPSERT',newProduct.id,catalogPayload(newProduct),0);
    audit('add_product',$('np-name-en').value);save();e.target.reset();pendingProductPhoto='';updateNewProductPhotoPreview();renderInventory();renderPOS();toast(LB('পণ্য যোগ হয়েছে','Product added'));};
  $('purchase-form').onsubmit=function(e){
    e.preventDefault();
    var sup=state.suppliers.find(function(s){return s.id===$('pur-supplier').value;});
    var p=productById($('pur-product').value);
    var qty=Number($('pur-qty').value)||0,cost=Number($('pur-cost').value)||0;
    var paid=Number($('pur-paid').value)||0,expiry=$('pur-expiry').value;
    if(!p||qty<=0){toast('Enter quantity');return;}
    if(paid>round2(qty*cost)){toast('Paid cannot exceed purchase total '+money(qty*cost));return;}
    var vatRateChk=Number(($('pur-vat-rate')||{}).value);
    if(!isFinite(vatRateChk)||vatRateChk<0||vatRateChk>100){toast('VAT হার ০–১০০% হতে হবে');return;}
    if(!guardClosedDate(new Date().toISOString().slice(0,10),'purchase '+p.nameEn))return;
    var batchId=p.id+'-B'+Date.now().toString().slice(-5);
    qty=round3(qty);
    p.batches.push({id:batchId,qty:qty,expiry:expiry,cost:cost});p.stock=round3(p.stock+qty);p.cost=cost;
    var dueRaw=round2(Math.max(0,qty*cost-paid)),dueAdd=dueRaw,creditUsed=0;
    if(sup){var supIdx=state.suppliers.findIndex(function(x){return x.id===sup.id;});
      var creditRes=applySupplierCredit(sup,dueRaw,new Date().toISOString().slice(0,10));
      if(supIdx>=0)state.suppliers[supIdx]=creditRes.supplier;
      dueAdd=creditRes.dueAdded;creditUsed=creditRes.creditUsed;}
    var paidMethodEl=$('pur-paid-method'),paidMethod=paidMethodEl?paidMethodEl.value:'cash';
    var vatRateIn=Number(($('pur-vat-rate')||{}).value);
    if(!isFinite(vatRateIn)||vatRateIn<0||vatRateIn>100){toast('VAT হার ০–১০০% হতে হবে');return;}
    var ivIn=inputVatCalc(qty*cost,vatRateIn);
    var supInvoice=String(($('pur-supplier-invoice')||{}).value||'').trim();
    state.purchases.unshift({date:new Date().toISOString().slice(0,10),at:new Date().toISOString(),branchId:sanitizeBranchId(state.settings.branchId),supplierId:sup?sup.id:'',supplierName:sup?sup.name:'',productId:p.id,productName:p.nameBn,
      qty:qty,cost:cost,paid:paid,paidMethod:paid>0?paidMethod:'',creditUsed:creditUsed,batchId:batchId,expiry:expiry,
      vatRate:ivIn.rate,vatAmount:ivIn.vatAmount,vatBase:ivIn.baseExVat,supplierInvoice:supInvoice});
    emitEvent('PURCHASE_RECEIVED',batchId,{productId:p.id,qty:qty,cost:cost,supplierName:sup?sup.name:'',batchId:batchId,expiry:expiry,paid:paid,creditUsed:creditUsed,dueAdded:dueAdd,vatRate:ivIn.rate,vatAmount:ivIn.vatAmount,supplierInvoice:supInvoice});
    audit('purchase',p.nameEn+' ×'+qty+(creditUsed>0?' · supplier credit used '+money(creditUsed):''));
    save();renderPurchase();toast('Purchase saved — stock & batch updated, supplier due +'+money(dueAdd)+
      (creditUsed>0?' (credit থেকে কেটেছে '+money(creditUsed)+')':''));};
  document.querySelectorAll('[data-histtab]').forEach(function(b){b.onclick=function(){
    histTab=b.dataset.histtab;$('hist-detail').innerHTML='';renderHistory();};});
  ['hist-search','hist-from','hist-to','hist-status','hist-method'].forEach(function(id){
    $(id).addEventListener('input',renderHistory);$(id).addEventListener('change',renderHistory);});
  $('hist-clear').onclick=function(){
    ['hist-search','hist-from','hist-to'].forEach(function(id){$(id).value='';});
    $('hist-status').value='';$('hist-method').value='';renderHistory();};
  ['pur-qty','pur-cost'].forEach(function(id){var el=$(id);
    if(el)el.addEventListener('input',updatePurVatHint);});
  var purVatEl=$('pur-vat-rate');
  if(purVatEl)purVatEl.addEventListener('input',function(){
    purVatEl.dataset.touched='1';updatePurVatHint();});
  var purProdEl=$('pur-product');
  if(purProdEl)purProdEl.addEventListener('change',function(){
    if(purVatEl)purVatEl.dataset.touched='';updatePurVatHint();});
  ['pur-qty','pur-cost','pur-total','pur-paid','pur-due'].forEach(function(id){
    $(id).addEventListener('change',function(){
      var field={'pur-qty':'qty','pur-cost':'cost','pur-total':'total','pur-paid':'paid','pur-due':'due'}[id];
      var r=purchaseSync($('pur-qty').value,$('pur-cost').value,$('pur-paid').value,field,$(id).value);
      $('pur-qty').value=r.qty||'';$('pur-cost').value=r.unitCost||'';
      $('pur-total').value=r.total||'';$('pur-paid').value=r.paid||'';$('pur-due').value=r.due||'';});});
  var poAdd=$('po-add-line');
  if(poAdd)poAdd.onclick=function(){
    var p=productById($('po-product').value),qty=round3(Number($('po-qty').value)||0),cost=round2($('po-cost').value);
    if(!p||qty<=0){toast('Product ও qty দিন');return;}
    var ex=poLines.find(function(l){return l.productId===p.id;});
    if(ex){ex.qty+=qty;ex.cost=cost;}else poLines.push({productId:p.id,nameBn:p.nameBn,nameEn:p.nameEn,qty:qty,cost:cost});
    renderPoLines();toast('লাইন যোগ হয়েছে: '+p.nameBn+' ×'+qty);};
  var poCreate=$('po-create');
  if(poCreate)poCreate.onclick=function(){
    var sup=state.suppliers.find(function(x){return x.id===$('po-supplier').value;});
    var r=makePurchaseOrder({supplierId:sup?sup.id:'',supplierName:sup?sup.name:'',items:poLines,
      expectedDate:$('po-expected').value,note:$('po-note').value.trim()},
      state.settings.branchId,(state.poSeq||0)+1,new Date().toISOString().slice(0,10));
    if(!r.ok){toast(r.errors.join('; '));return;}
    state.poSeq=(state.poSeq||0)+1;state.purchaseOrders.unshift(r.po);poLines=[];
    emitEvent('PO_CREATED',r.po.id,r.po);
    audit('po_created',r.po.id+' '+r.po.supplierName+' '+money(r.po.total));
    save();renderPurchase();toast('📦 '+r.po.id+' তৈরি — stock এখনো বদলায়নি, গ্রহণের সময় বদলাবে');};
  var rpProd=$('rp-product');if(rpProd)rpProd.addEventListener('change',fillReorderSettings);
  var rpSave=$('rp-save');if(rpSave)rpSave.onclick=saveReorderSettings;
  ['reorder-window','reorder-cover'].forEach(function(id){var el=$(id);if(el)el.addEventListener('change',renderReorder);});
  var reorderCsvBtn=$('reorder-csv');
  if(reorderCsvBtn)reorderCsvBtn.onclick=function(){
    var rows=reorderFromUi();downloadTextFile('reorder-plan-'+new Date().toISOString().slice(0,10)+'.csv',reorderCsv(rows));
    audit('reorder_csv',rows.filter(function(r){return r.suggested>0;}).length+' lines to order');save();toast('Reorder CSV download হয়েছে');};
  var spPay=$('sp-pay');
  if(spPay)spPay.onclick=function(){
    var idx=state.suppliers.findIndex(function(x){return x.id===$('sp-supplier').value;});
    var txns=(state.supplierPayments||[]).map(function(x){return x.txnId;}).filter(Boolean)
      .concat(existingTxnIds());
    var r=applySupplierPayment(state.suppliers[idx],{amount:$('sp-amount').value,method:$('sp-method').value,
      txnId:$('sp-txn').value,note:$('sp-note').value.trim()},
      new Date().toISOString().slice(0,10),txns);
    if(!r.ok){toast(r.errors.join('; '));return;}
    if(!guardClosedDate(new Date().toISOString().slice(0,10),'supplier payment '+r.payment.supplierName))return;
    state.suppliers[idx]=r.supplier;state.supplierPayments.unshift(r.payment);
    emitEvent('SUPPLIER_PAYMENT',r.payment.supplierId+'-'+Date.now(),r.payment);
    audit('supplier_payment',r.payment.supplierName+' '+money(r.payment.amount)+' via '+r.payment.method);
    $('sp-amount').value='';$('sp-txn').value='';$('sp-note').value='';
    save();renderPurchase();toast('💸 পরিশোধ হয়েছে — বাকি due '+money(r.payment.dueAfter));};
  var prtForm=$('prt-form');
  if(prtForm)prtForm.onsubmit=function(e){e.preventDefault();
    var supIdx=state.suppliers.findIndex(function(x){return x.id===$('prt-supplier').value;});
    var sup=supIdx>=0?state.suppliers[supIdx]:null;
    var p=productById($('prt-product').value);
    var r=makePurchaseReturn({qty:$('prt-qty').value,unitCost:$('prt-cost').value,
      reason:$('prt-reason').value,settlement:$('prt-settlement').value,
      txnId:$('prt-txn').value.trim(),note:$('prt-note').value.trim()},
      sup,p,state.settings.branchId,(state.prtSeq||0)+1,
      new Date().toISOString().slice(0,10));
    if(!r.ok){toast(r.errors.join('; '));return;}
    if(r.record.value>5000&&!requirePin('purchase return '+r.record.id+' '+money(r.record.value)+' > ৳5,000'))return;
    if(!guardClosedDate(new Date().toISOString().slice(0,10),'purchase return '+r.record.id))return;
    p.stock=round3(p.stock-r.record.qty);
    p.batches=applyFefoToBatches(p.batches||[],r.record.qty).batches
      .filter(function(b){return (Number(b.qty)||0)>0;});
    state.suppliers[supIdx]=applyPurchaseReturnToSupplier(sup,r.record);
    state.prtSeq=(state.prtSeq||0)+1;
    state.purchaseReturns.unshift(r.record);
    emitEvent('PURCHASE_RETURNED',r.record.id,r.record);
    audit('purchase_return',r.record.id+' '+r.record.supplierName+' · '+p.nameEn+' ×'+r.record.qty+
      ' '+money(r.record.value)+' ('+r.record.reason+', '+r.record.settlement+')'+
      (r.dueReduced?' due −'+money(r.dueReduced):'')+
      (r.creditAdded?' credit +'+money(r.creditAdded):'')+
      (r.refundAmount?' refund '+money(r.refundAmount):''));
    $('prt-qty').value='';$('prt-cost').value='';$('prt-txn').value='';$('prt-note').value='';
    save();renderPurchase();
    toast('↩️ '+r.record.id+' হয়েছে — stock −'+r.record.qty+', '+
      (r.record.settlement==='due_adjust'
        ?('due কমেছে '+money(r.dueReduced)+(r.creditAdded?' · credit জমেছে '+money(r.creditAdded):''))
        :('refund ফেরত এসেছে '+money(r.refundAmount))));};
  if($('prt-product'))$('prt-product').addEventListener('change',function(){
    var p=productById($('prt-product').value);
    if(p)$('prt-cost').value=p.cost;});
  if($('prt-csv'))$('prt-csv').onclick=function(){
    downloadTextFile('purchase-returns.csv',purchaseReturnCsv(state.purchaseReturns));
    audit('purchase_return_csv','purchase returns csv');save();
    toast('CSV download হয়েছে: purchase-returns.csv');};
  if($('spl-template'))$('spl-template').onclick=function(){
    downloadTextFile('supplier-price-list-template.csv',supplierPriceListTemplate());
    toast('Template CSV download হয়েছে — Excel-এ খুলে দাম বসান');};
  if($('spl-preview-btn'))$('spl-preview-btn').onclick=previewSupplierPriceList;
  if($('spl-apply'))$('spl-apply').onclick=applySupplierPriceListFromUi;
  ['spl-text','spl-supplier'].forEach(function(id){var el=$(id);
    if(el){el.addEventListener('input',function(){invalidateSplPreview();});
      el.addEventListener('change',function(){invalidateSplPreview();});}});
  if($('spl-file'))$('spl-file').addEventListener('change',function(e){
    var f=e.target.files&&e.target.files[0]; if(!f)return;
    var reader=new FileReader();
    reader.onload=function(){$('spl-text').value=String(reader.result||'');
      invalidateSplPreview('ফাইল তোলা হয়েছে: '+f.name+' — এখন Preview চাপুন');
      toast('CSV ফাইল তোলা হয়েছে — Preview দেখুন');};
    reader.readAsText(f);});

  if($('imp-template-csv'))$('imp-template-csv').onclick=function(){
    downloadTextFile('product-import-template.csv',productImportTemplate());
    toast(LB('Template CSV download হয়েছে — Excel-এ খুলে পণ্য বসান','Template CSV downloaded — open it in Excel and fill in products'));};
  if($('imp-template-xls'))$('imp-template-xls').onclick=function(){
    downloadTextFile('product-import-template.xls',productImportTemplateXls());
    toast(LB('Template Excel download হয়েছে','Template Excel downloaded'));};
  if($('imp-preview-btn'))$('imp-preview-btn').onclick=previewProductImport;
  if($('imp-apply'))$('imp-apply').onclick=applyProductImportFromUi;
  if($('imp-text'))$('imp-text').addEventListener('input',function(){invalidateImpPreview();});
  if($('imp-mode'))$('imp-mode').addEventListener('change',function(){invalidateImpPreview('',true);});
  if($('imp-file'))$('imp-file').addEventListener('change',function(e){
    var f=e.target.files&&e.target.files[0]; if(!f)return;
    if(/\.xlsx$/i.test(f.name)){
      readXlsxProductRows(f,function(err,parsed){
        if(err||!parsed||!parsed.ok){invalidateImpPreview();
          $('imp-summary').textContent='⚠️ '+LB(
            'Excel ফাইল পড়া যায়নি — ফাইলটি Excel-এ খুলে CSV হিসেবে Save করে আবার তুলুন।',
            'Could not read this Excel file — open it in Excel, save as CSV, and upload again.')+
            (parsed&&parsed.errors?' '+parsed.errors.join('; '):'');
          return;}
        impParsedRows=parsed.rows;impPlan=null;impPlanKey='';
        $('imp-text').value='[Excel: '+f.name+' · '+parsed.rows.length+' rows]';
        $('imp-apply').disabled=true;
        $('imp-summary').textContent=LB('Excel ফাইল তোলা হয়েছে: ','Excel file loaded: ')+
          f.name+' — '+LB('এখন Preview চাপুন','now tap Preview');
        toast(LB('Excel ফাইল তোলা হয়েছে — Preview দেখুন','Excel file loaded — tap Preview'));});
      return;}
    var reader=new FileReader();
    reader.onload=function(){$('imp-text').value=String(reader.result||'');
      invalidateImpPreview(LB('ফাইল তোলা হয়েছে: ','File loaded: ')+f.name+' — '+LB('এখন Preview চাপুন','now tap Preview'));
      toast(LB('ফাইল তোলা হয়েছে — Preview দেখুন','File loaded — tap Preview'));};
    reader.readAsText(f);});
  $('export-csv').onclick=exportCSV;
  if($('export-excel'))$('export-excel').onclick=exportExcel;
  ['daybook-from','daybook-to'].forEach(function(id){var el=$(id);
    if(el){el.addEventListener('change',renderReports);}});
  var dbCsv=$('daybook-csv');
  if(dbCsv)dbCsv.onclick=function(){
    var book=buildDayBook(state,$('daybook-from').value,$('daybook-to').value);
    var a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob(['\ufeff'+dayBookCsv(book)],{type:'text/csv'}));
    a.download='supershop-daybook-'+(book.from||'all')+'-'+(book.to||'all')+'.csv';
    document.body.appendChild(a);a.click();a.remove();
    setTimeout(function(){URL.revokeObjectURL(a.href);},2000);
    audit('daybook_export',book.from+' -> '+book.to+' · '+book.entries.length+' entries · net '+money(book.totals.net));save();
    toast('📒 Day-book CSV downloaded ('+book.entries.length+' entries)');};


  var chqForm=$('cheque-form');
  if(chqForm)chqForm.addEventListener('submit',function(ev){ev.preventDefault();
    var r=makeCheque({direction:$('chq-direction').value,party:$('chq-party').value,
      bank:$('chq-bank').value,chequeNo:$('chq-no').value,amount:$('chq-amount').value,
      issueDate:$('chq-issue').value,chequeDate:$('chq-date').value,
      note:$('chq-note').value,by:currentUser?currentUser.name:'',
      createdAt:new Date().toISOString()},state.cheques,state.chequeSeq+1,
      state.settings.branchId);
    if(!r.ok){toast(r.errors.join(' · '));return;}
    state.chequeSeq++;state.cheques.unshift(r.cheque);
    audit('cheque_added',r.cheque.id+' '+(r.cheque.direction==='out'?'issued to ':'received from ')+
      r.cheque.party+' '+money(r.cheque.amount)+' due '+r.cheque.chequeDate);
    save();chqForm.reset();renderCheques();renderStatus();
    toast('🏦 চেক লেখা হয়েছে: '+r.cheque.id);});
  if($('chq-csv'))$('chq-csv').onclick=function(){
    downloadTextFile('cheques-'+new Date().toISOString().slice(0,10)+'.csv',
      chequeCsv(state.cheques,new Date().toISOString().slice(0,10)));
    audit('cheque_csv',(state.cheques||[]).length+' cheques');save();
    toast('🏦 Cheque CSV download হয়েছে');};

  var advForm=$('advance-form');
  if(advForm)advForm.addEventListener('submit',function(ev){ev.preventDefault();
    var r=makeAdvance({employee:$('adv-employee').value,amount:$('adv-amount').value,
      date:$('adv-date').value,method:$('adv-method').value,txnId:$('adv-txn').value,
      note:$('adv-note').value,by:currentUser?currentUser.name:'',
      createdAt:new Date().toISOString()},state.advanceSeq+1,state.settings.branchId);
    if(!r.ok){toast(r.errors.join(' · '));return;}
    if(r.advance.amount>5000&&!requirePin('advance '+money(r.advance.amount)+' > ৳5,000'))return;
    if(!guardClosedDate(r.advance.date,'advance '+r.advance.id))return;
    state.advanceSeq++;state.staffAdvances.unshift(r.advance);
    if(r.advance.method==='cash'){var m={id:'CM'+Date.now().toString().slice(-6),
      type:'out',amount:r.advance.amount,
      reason:'কর্মী অগ্রিম '+r.advance.id+' '+r.advance.employee,
      date:r.advance.date,at:new Date().toISOString()};
      state.cashMovements.unshift(m);emitEvent('CASH_MOVEMENT',m.id,m);}
    emitEvent('STAFF_ADVANCE',r.advance.id,r.advance);
    audit('advance_added',r.advance.id+' '+r.advance.employee+' '+money(r.advance.amount)+
      ' via '+r.advance.method);
    save();advForm.reset();renderReports();renderStatus();
    toast('💸 অগ্রিম লেখা হয়েছে: '+r.advance.id+' — বেতনের সময় কাটতে পারবেন');});
  if($('adv-csv'))$('adv-csv').onclick=function(){
    downloadTextFile('advances-'+new Date().toISOString().slice(0,10)+'.csv',
      advanceCsv(state.staffAdvances));
    audit('advance_csv',(state.staffAdvances||[]).length+' advances');save();
    toast('💸 Advance CSV download হয়েছে');};
  var payForm=$('payroll-form');
  if(payForm)payForm.addEventListener('submit',function(ev){ev.preventDefault();
    var r=makePayroll({employee:$('pay-employee').value,month:$('pay-month').value,
      basic:$('pay-basic').value,overtimeHours:$('pay-ot-hours').value,
      overtimeRate:$('pay-ot-rate').value,bonus:$('pay-bonus').value,
      absentDays:$('pay-absent').value,advanceDeduct:$('pay-advance').value,
      otherDeduct:$('pay-other').value,payDate:$('pay-date').value,
      method:$('pay-method').value,txnId:$('pay-txn').value,note:$('pay-note').value,
      by:currentUser?currentUser.name:'',createdAt:new Date().toISOString()},
      state.payrolls,state.staffAdvances,state.payrollSeq+1,state.settings.branchId);
    if(!r.ok){toast(r.errors.join(' · '));return;}
    var pay=r.payroll;
    if(!requirePin('payroll '+pay.employee+' '+pay.month+' net '+money(pay.net)))return;
    if(!guardClosedDate(pay.payDate,'payroll '+pay.id))return;
    pay.expenseIds=[];
    if(pay.net>0){var e1=makeExpense({head:'salary',payee:pay.employee,
        amount:pay.net,method:pay.method,txnId:pay.txnId,date:pay.payDate,
        note:'বেতন '+pay.month+' '+pay.id},state.settings.branchId,
        (state.expenseSeq||0)+1,pay.payDate,[]);
      if(e1.ok){e1.expense.at=new Date().toISOString();state.expenseSeq=(state.expenseSeq||0)+1;
        state.expenses.unshift(e1.expense);pay.expenseIds.push(e1.expense.id);
        emitEvent('EXPENSE_RECORDED',e1.expense.id,e1.expense);}}
    if(pay.advanceDeduct>0){var e2=makeExpense({head:'salary',payee:pay.employee,
        amount:pay.advanceDeduct,method:'advance',txnId:'',date:pay.payDate,
        note:'অগ্রিম কাটা (non-cash) বেতন '+pay.month+' '+pay.id},
        state.settings.branchId,(state.expenseSeq||0)+1,pay.payDate,[]);
      if(e2.ok){e2.expense.at=new Date().toISOString();state.expenseSeq=(state.expenseSeq||0)+1;
        state.expenses.unshift(e2.expense);pay.expenseIds.push(e2.expense.id);
        emitEvent('EXPENSE_RECORDED',e2.expense.id,e2.expense);}
      state.staffAdvances=applyAdvanceRecovery(state.staffAdvances,
        pay.employee,pay.advanceDeduct).advances;}
    state.payrollSeq++;state.payrolls.unshift(pay);
    emitEvent('PAYROLL_PAID',pay.id,pay);
    audit('payroll_paid',pay.id+' '+pay.employee+' '+pay.month+' gross '+
      money(pay.gross)+' net '+money(pay.net)+' via '+pay.method);
    save();payForm.reset();renderReports();renderStatus();
    toast('👥 বেতন দেওয়া হয়েছে: '+pay.employee+' net '+money(pay.net)+' — payslip ছাপতে পারবেন');});
  if($('pay-csv'))$('pay-csv').onclick=function(){
    downloadTextFile('payroll-'+new Date().toISOString().slice(0,10)+'.csv',
      payrollCsv(state.payrolls));
    audit('payroll_csv',(state.payrolls||[]).length+' payrolls');save();
    toast('👥 Payroll CSV download হয়েছে');};
  var payMonthEl=$('pay-month');
  if(payMonthEl)payMonthEl.addEventListener('change',renderPayroll);

  var acctForm=$('account-form');
  if(acctForm)acctForm.addEventListener('submit',function(ev){ev.preventDefault();
    var r=makeMoneyAccount({name:$('acct-name').value,type:$('acct-type').value,
      accountNo:$('acct-no').value,openingBalance:$('acct-opening').value,
      openingDate:$('acct-open-date').value,by:currentUser?currentUser.name:'',
      createdAt:new Date().toISOString()},state.moneyAccounts,
      state.accountSeq+1,state.settings.branchId);
    if(!r.ok){toast(r.errors.join(' · '));return;}
    if(!requirePin('add money account '+r.account.name))return;
    state.accountSeq++;state.moneyAccounts.unshift(r.account);
    emitEvent('MONEY_ACCOUNT_ADDED',r.account.id,r.account);
    audit('money_account_added',r.account.id+' '+r.account.name+' ('+r.account.type+
      ') opening '+money(r.account.openingBalance)+' @ '+r.account.openingDate);
    save();acctForm.reset();renderReports();renderStatus();
    toast('🏦 অ্যাকাউন্ট যোগ হয়েছে: '+r.account.name);});
  var atxForm=$('account-txn-form');
  if(atxForm)atxForm.addEventListener('submit',function(ev){ev.preventDefault();
    var balances=accountBalances(state.moneyAccounts,state.accountTxns,state);
    var r=makeAccountTxn({type:$('atx-type').value,fromAccountId:$('atx-from').value,
      toAccountId:$('atx-to').value,amount:$('atx-amount').value,fee:$('atx-fee').value,
      date:$('atx-date').value,ref:$('atx-ref').value,note:$('atx-note').value,
      by:currentUser?currentUser.name:'',createdAt:new Date().toISOString()},
      state.moneyAccounts,state.accountTxns,balances,
      state.accountTxnSeq+1,state.settings.branchId);
    if(!r.ok){toast(r.errors.join(' · '));return;}
    var t=r.txn;
    if(t.amount>5000&&!requirePin('account txn '+t.type+' '+money(t.amount)+' > ৳5,000'))return;
    if(!guardClosedDate(t.date,'account txn '+t.id))return;
    state.accountTxnSeq++;state.accountTxns.unshift(t);
    if(t.type==='deposit'||t.type==='withdraw'){
      var m={id:'CM'+Date.now().toString().slice(-6),
        type:t.type==='deposit'?'out':'in',amount:t.amount,
        reason:(t.type==='deposit'?'ব্যাংক/MFS জমা ':'অ্যাকাউন্ট থেকে তোলা ')+t.id,
        date:t.date,at:new Date().toISOString()};
      state.cashMovements.unshift(m);emitEvent('CASH_MOVEMENT',m.id,m);}
    emitEvent('ACCOUNT_TXN',t.id,t);
    audit('account_txn',t.id+' '+t.type+' '+money(t.amount)+
      (t.fee?' fee '+money(t.fee):'')+(t.ref?' ref '+t.ref:''));
    save();atxForm.reset();renderReports();renderStatus();
    toast('🏦 লেখা হয়েছে: '+t.id+' '+money(t.amount));});
  var stmtForm=$('account-stmt-form');
  if(stmtForm)stmtForm.addEventListener('submit',function(ev){ev.preventDefault();
    var id=$('acct-stmt-account').value;
    var acct=(state.moneyAccounts||[]).find(function(a){return a.id===id;});
    if(!acct){toast('অ্যাকাউন্ট বাছুন');return;}
    var stmtBal=Number($('acct-stmt-balance').value);
    if(!isFinite(stmtBal)||$('acct-stmt-balance').value===''){toast('Statement ব্যালান্স লিখুন');return;}
    var date=$('acct-stmt-date').value||new Date().toISOString().slice(0,10);
    var row=accountBalances(state.moneyAccounts,state.accountTxns,state)
      .find(function(x){return x.id===id;});
    var rec=reconcileAccount(row?row.balance:0,stmtBal);
    acct.lastStatement={date:date,statementBalance:rec.statementBalance,
      bookBalance:rec.bookBalance,diff:rec.diff,status:rec.status,
      by:currentUser?currentUser.name:''};
    audit('account_reconciled',acct.id+' '+acct.name+' book '+money(rec.bookBalance)+
      ' statement '+money(rec.statementBalance)+' diff '+money(rec.diff));
    save();renderReports();renderStatus();
    toast(rec.diff===0?'✅ Statement মিলেছে: '+acct.name:
      '⚠️ গরমিল '+(rec.diff>0?'+':'−')+money(Math.abs(rec.diff))+' — '+acct.name);});
  if($('acct-csv'))$('acct-csv').onclick=function(){
    downloadTextFile('money-accounts-'+new Date().toISOString().slice(0,10)+'.csv',
      moneyAccountsCsv(accountBalances(state.moneyAccounts,state.accountTxns,state)));
    audit('money_accounts_csv',(state.moneyAccounts||[]).length+' accounts');save();
    toast('🏦 Account CSV download হয়েছে');};
  if($('atx-csv'))$('atx-csv').onclick=function(){
    downloadTextFile('account-txns-'+new Date().toISOString().slice(0,10)+'.csv',
      accountTxnsCsv(state.accountTxns,state.moneyAccounts));
    audit('account_txns_csv',(state.accountTxns||[]).length+' txns');save();
    toast('🏦 Account txn CSV download হয়েছে');};

  var assetForm=$('asset-form');
  if(assetForm)assetForm.addEventListener('submit',function(ev){ev.preventDefault();
    var r=makeFixedAsset({name:$('asset-name').value,category:$('asset-cat').value,
      cost:$('asset-cost').value,salvage:$('asset-salvage').value,
      lifeMonths:$('asset-life').value,purchaseDate:$('asset-date').value,
      location:$('asset-location').value,serial:$('asset-serial').value,
      note:$('asset-note').value,by:currentUser?currentUser.name:'',
      createdAt:new Date().toISOString()},state.fixedAssets,
      state.assetSeq+1,state.settings.branchId);
    if(!r.ok){toast(r.errors.join(' · '));return;}
    if(!requirePin('add fixed asset '+r.asset.name))return;
    state.assetSeq++;state.fixedAssets.unshift(r.asset);
    emitEvent('ASSET_ADDED',r.asset.id,r.asset);
    audit('asset_added',r.asset.id+' '+r.asset.name+' cost '+money(r.asset.cost)+
      ' life '+r.asset.lifeMonths+'m monthly '+money(assetMonthlyDepreciation(r.asset)));
    save();assetForm.reset();renderReports();renderStatus();
    toast('🗄️ সম্পদ যোগ হয়েছে: '+r.asset.name+' — মাসিক অবচয় '+
      money(assetMonthlyDepreciation(r.asset)));});
  var depForm=$('asset-post-form');
  if(depForm)depForm.addEventListener('submit',function(ev){ev.preventDefault();
    var month=$('asset-post-month').value;
    var plan=depreciationPlan(state.fixedAssets,month,state.expenses)
      .filter(function(l){return !l.alreadyPosted;});
    if(!plan.length){toast('এই মাসের অবচয় আগেই বসানো আছে / বসানোর কিছু নেই');return;}
    var total=round2(plan.reduce(function(s,l){return s+l.amount;},0));
    if(!requirePin('post depreciation '+month+' '+money(total)))return;
    if(!guardClosedDate(month+'-28','depreciation '+month))return;
    plan.forEach(function(l){
      var r=makeExpense({head:'depreciation',payee:l.name,amount:l.amount,
        method:'depreciation',date:month+'-28',recurringId:l.key,
        note:'মাসিক অবচয় '+month+' · '+l.assetId},
        state.settings.branchId,(state.expenseSeq||0)+1,month+'-28',[]);
      if(r.ok){r.expense.at=new Date().toISOString();
        state.expenseSeq=(state.expenseSeq||0)+1;
        state.expenses.unshift(r.expense);
        emitEvent('EXPENSE_RECORDED',r.expense.id,r.expense);}});
    audit('depreciation_posted',month+' '+plan.length+' assets '+money(total));
    save();renderReports();renderStatus();
    toast('🗄️ '+month+' অবচয় বসেছে: '+money(total)+' — নগদ ড্রয়ারে প্রভাব নেই');});
  var depMonthEl=$('asset-post-month');
  if(depMonthEl)depMonthEl.addEventListener('change',renderFixedAssets);
  if($('asset-csv'))$('asset-csv').onclick=function(){
    downloadTextFile('fixed-assets-'+new Date().toISOString().slice(0,10)+'.csv',
      fixedAssetsCsv(state.fixedAssets,new Date().toISOString().slice(0,7)));
    audit('fixed_assets_csv',(state.fixedAssets||[]).length+' assets');save();
    toast('🗄️ Fixed asset CSV download হয়েছে');};
  var expForm=$('expense-form');
  if(expForm){var ed=$('exp-date'); if(ed&&!ed.value)ed.value=new Date().toISOString().slice(0,10);
    expForm.onsubmit=function(e){e.preventDefault();
    var txns=existingTxnIds()
      .concat((state.supplierPayments||[]).map(function(x){return x.txnId;}).filter(Boolean))
      .concat((state.expenses||[]).filter(function(x){return !x.voided;}).map(function(x){return x.txnId;}).filter(Boolean));
    var r=makeExpense({head:$('exp-head').value,payee:$('exp-payee').value,amount:$('exp-amount').value,
      method:$('exp-method').value,txnId:$('exp-txn').value,date:$('exp-date').value,
      note:$('exp-note').value,recurringId:$('exp-recurring-id').value},
      state.settings.branchId,(state.expenseSeq||0)+1,new Date().toISOString().slice(0,10),txns);
    if(!r.ok){toast(r.errors.join('; '));return;}
    if(r.expense.amount>5000&&!requirePin('expense '+money(r.expense.amount)+' > ৳5,000'))return;
    if(!guardClosedDate(r.expense.date,'expense '+r.expense.id))return;
    r.expense.at=new Date().toISOString();
    state.expenseSeq=(state.expenseSeq||0)+1;state.expenses.unshift(r.expense);
    emitEvent('EXPENSE_RECORDED',r.expense.id,r.expense);
    audit('expense',r.expense.id+' '+expenseHeadLabel(r.expense.head)+' '+money(r.expense.amount)+' → '+r.expense.payee+' via '+r.expense.method);
    save();expForm.reset();$('exp-date').value=new Date().toISOString().slice(0,10);$('exp-recurring-id').value='';
    renderReports();toast('🧾 খরচ লেখা হয়েছে: '+r.expense.id+' '+money(r.expense.amount));};}
  var recForm=$('recurring-expense-form');
  if(recForm)recForm.onsubmit=function(e){e.preventDefault();
    var r=makeRecurringExpense({head:$('rec-head').value,payee:$('rec-payee').value,
      amount:$('rec-amount').value,dueDay:$('rec-due-day').value},
      'REC-'+Date.now().toString(36).toUpperCase());
    if(!r.ok){toast(r.errors.join('; '));return;}
    state.recurringExpenses.push(r.template);
    emitEvent('RECURRING_EXPENSE_CREATED',r.template.id,r.template);
    audit('recurring_expense',expenseHeadLabel(r.template.head)+' '+money(r.template.amount)+' due day '+r.template.dueDay);
    save();recForm.reset();renderReports();toast('🔁 প্রতি মাসে মনে করিয়ে দেবে: '+r.template.payee);};
  var budForm=$('expense-budget-form');
  if(budForm)budForm.onsubmit=function(e){e.preventDefault();
    var head=$('bud-head').value,amt=round2($('bud-amount').value);
    if(!EXPENSE_HEADS[head]||amt<0){toast('খাত ও বাজেট ঠিকমতো দিন');return;}
    state.settings.expenseBudgets[head]=amt;
    audit('expense_budget',expenseHeadLabel(head)+' budget '+money(amt)+'/month');
    save();renderReports();toast('বাজেট বসেছে: '+expenseHeadLabel(head)+' '+money(amt)+'/মাস');};
  var applyCouponBtn=$('coupon-apply');
  if(applyCouponBtn)applyCouponBtn.onclick=function(){
    appliedCouponCode=normalizeCouponCode($('coupon-code').value);
    if(!appliedCouponCode){toast('Coupon code লিখুন');return;}
    var tot=cartTotals();
    if(tot.couponCode)toast('🎟 '+tot.couponCode+' applied: −'+money(tot.couponDiscount));
    else toast(tot.couponError||'Coupon চলবে না এই বিলে');
    renderCart();};
  var removeCouponBtn=$('coupon-remove');
  if(removeCouponBtn)removeCouponBtn.onclick=function(){
    appliedCouponCode='';$('coupon-code').value='';renderCart();toast('Coupon সরানো হয়েছে');};
  var couponForm=$('add-coupon-form');
  if(couponForm)couponForm.onsubmit=function(e){e.preventDefault();
    var r=makeCoupon({code:$('cp-code').value,type:$('cp-type').value,value:$('cp-value').value,
      minBill:$('cp-min').value,maxDiscount:$('cp-cap').value,startDate:$('cp-start').value,
      endDate:$('cp-end').value,usageLimit:$('cp-limit').value,perCustomerLimit:$('cp-per-customer').value},
      state.coupons,'CPN-'+Date.now().toString(36).toUpperCase());
    if(!r.ok){toast(r.errors.join('; '));return;}
    state.coupons.unshift(r.coupon);
    emitEvent('COUPON_CREATED',r.coupon.code,r.coupon);
    audit('coupon_created',r.coupon.code+' '+(r.coupon.type==='flat'?money(r.coupon.value):r.coupon.value+'%'));
    save();e.target.reset();renderCoupons();toast('🎟 Coupon তৈরি: '+r.coupon.code);};
  $('set-logo-file').addEventListener('change',function(){
    var file=this.files&&this.files[0]; if(!file)return;
    if(['image/png','image/jpeg','image/webp','image/gif'].indexOf(file.type)<0){
      toast('Logo must be a PNG, JPG, WebP or GIF image');this.value='';return;}
    if(file.size>5*1024*1024){toast('Logo file is over 5MB — use a smaller image');this.value='';return;}
    var reader=new FileReader();
    reader.onload=function(){
      var img=new Image();
      img.onload=function(){
        // Downscale to max 512px so the saved logo stays light in
        // localStorage and prints crisply on 80mm + A4.
        var scale=Math.min(1,512/Math.max(img.width,img.height));
        var canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.round(img.width*scale));
        canvas.height=Math.max(1,Math.round(img.height*scale));
        canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
        var dataUrl=canvas.toDataURL('image/png');
        if(!validateLogoDataUrl(dataUrl).ok){ // photo-like logo: JPEG on white is far smaller
          var c2=document.createElement('canvas');c2.width=canvas.width;c2.height=canvas.height;
          var ctx=c2.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c2.width,c2.height);
          ctx.drawImage(canvas,0,0);dataUrl=c2.toDataURL('image/jpeg',0.85);
        }
        var v=validateLogoDataUrl(dataUrl);
        if(!v.ok){toast(v.errors.join('; '));return;}
        pendingLogo=dataUrl;logoDirty=true;updateLogoPreview();
        toast('Logo selected — press Save settings to apply');
      };
      img.onerror=function(){toast('Could not read that image file');};
      img.src=reader.result;
    };
    reader.onerror=function(){toast('Could not read that image file');};
    reader.readAsDataURL(file);
  });
  $('set-logo-remove').onclick=function(){
    pendingLogo='';logoDirty=true;$('set-logo-file').value='';updateLogoPreview();
    toast('Logo will be removed — press Save settings to apply');};
  $('settings-form').onsubmit=function(e){e.preventDefault();
    if(!guardMembershipWrite('settings'))return;
    state.settings.shopName=$('set-shop').value;state.settings.shopNameEn=$('set-shop-en').value;
    state.settings.address=$('set-address').value;state.settings.bin=$('set-bin').value;
    state.settings.vatDefault=Number($('set-vat').value)||0;state.settings.sheetUrl=$('set-sheet').value.trim();
    if($('set-loyalty-earn')){state.settings.loyaltyEarnPer100=Math.max(0,Number($('set-loyalty-earn').value)||0);state.settings.loyaltyPointValue=Math.max(0.01,Number($('set-loyalty-value').value)||1);state.settings.loyaltyMinRedeem=Math.max(0,Math.floor(Number($('set-loyalty-min').value)||0));state.settings.loyaltyMaxPct=Math.max(0,Math.min(100,Number($('set-loyalty-max').value)||0));audit('loyalty_settings','earn '+state.settings.loyaltyEarnPer100+'/100 value '+state.settings.loyaltyPointValue+' min '+state.settings.loyaltyMinRedeem+' max '+state.settings.loyaltyMaxPct+'%');}
    state.settings.branchId=sanitizeBranchId($('set-branch-id').value);
    state.settings.branchName=$('set-branch-name').value.trim();
    state.settings.branchToken=$('set-branch-token').value.trim();
    state.lang=$('set-lang').value;
    if(logoDirty){
      var previousLogo=state.settings.logo||'';
      state.settings.logo=pendingLogo;
      if(!save()){state.settings.logo=previousLogo;
        toast('Could not save — browser storage is full. Sync/export, then try a smaller logo.');return;}
      audit(pendingLogo?'logo_set':'logo_removed',
        pendingLogo?'Shop logo updated ('+Math.round(pendingLogo.length*3/4/1024)+'KB)':'Shop logo removed');
      logoDirty=false;pendingLogo='';$('set-logo-file').value='';
    }
    if(!save()){toast('Could not save — browser storage is full');return;}
    applyLang();updateLogoPreview();toast('Settings saved');};
  $('shift-open').onclick=function(){state.shift={open:true,float:Number($('shift-float').value)||0,openedAt:new Date().toISOString(),openedBy:currentUser?currentUser.name:''};
    audit('shift_open','float '+state.shift.float);save();renderSettings();toast('Shift opened');};
  $('shift-close').onclick=function(){
    var counted=Number($('shift-counted').value)||0;
    var expected=todayDrawer().expected,variance=round2(counted-expected);
    audit('shift_close','counted '+counted+' expected '+expected+' variance '+variance);
    state.shift={open:false,float:0,openedAt:null};save();renderSettings();
    toast('Shift closed · Expected '+money(expected)+' · Counted '+money(counted)+' · Variance '+money(variance));};

  $('handover-btn').onclick=function(){
    var r=makeShiftHandover(state,{counted:$('handover-counted').value,
      toName:$('handover-to').value,note:$('handover-note').value,
      fromName:currentUser?currentUser.name:'',fromRole:currentUser?currentUser.role:''},
      (state.handoverSeq||0)+1,new Date().toISOString());
    if(!r.ok){toast(r.errors.join(' · '));return;}
    state.handoverSeq=(state.handoverSeq||0)+1;
    state.handovers.unshift(r.record);
    state.shift=r.newShift; // shop keeps running; counted cash = new float
    emitEvent('SHIFT_HANDOVER',r.record.id,r.record);
    audit('shift_handover',r.record.id+' '+r.record.fromName+' → '+r.record.toName+
      ' counted '+r.record.counted+' expected '+r.record.expected+' variance '+r.record.variance);
    save();renderSettings();
    $('handover-counted').value='';$('handover-to').value='';$('handover-note').value='';
    toast(LB('🤝 হ্যান্ডওভার হয়েছে: ','🤝 Handed over: ')+r.record.id+' → '+r.record.toName+
      LB(' · গরমিল ',' · variance ')+money(r.record.variance));};
  $('handover-csv').onclick=function(){
    if(!(state.handovers||[]).length){toast(LB('কোনো হ্যান্ডওভার নেই','No handovers yet'));return;}
    var blob=new Blob([handoversCsv(state.handovers)],{type:'text/csv'});
    var a=document.createElement('a');a.href=URL.createObjectURL(blob);
    a.download='shift-handovers.csv';a.click();URL.revokeObjectURL(a.href);
    audit('shift_handover_csv',state.handovers.length+' handovers');save();};
  $('cash-move-add').onclick=function(){
    var m={type:$('cash-move-type').value,amount:round2($('cash-move-amount').value),reason:$('cash-move-reason').value.trim()};
    var v=validateCashMovement(m); if(!v.ok){toast(v.errors.join('; '));return;}
    if(m.type==='out'&&m.amount>1000&&!requirePin('petty cash out '+money(m.amount)+' > ৳1,000'))return;
    if(!guardClosedDate(new Date().toISOString().slice(0,10),'petty cash '+m.type))return;
    m.id='CM'+Date.now().toString().slice(-6);m.date=new Date().toISOString().slice(0,10);m.at=new Date().toISOString();
    state.cashMovements.unshift(m);emitEvent('CASH_MOVEMENT',m.id,m);audit('cash_'+m.type,money(m.amount)+' — '+m.reason);save();
    $('cash-move-amount').value='';$('cash-move-reason').value='';renderCashMovements();
    toast('Petty cash '+m.type+' saved: '+money(m.amount));};
  $('backup-export').onclick=function(){
    if(!requirePin('backup export (contains baki + staff PIN hashes)'))return;
    var bk=DataLayer.exportBackup(state);
    state.settings.lastBackupAt=bk.exportedAt;
    audit('backup_export',bk.counts.products+' products, '+bk.counts.sales+' sales, '+bk.counts.customers+' customers, checksum '+bk.checksum);
    save();renderSettings();
    var blob=new Blob([JSON.stringify(bk,null,2)],{type:'application/json'});
    var a=document.createElement('a');a.href=URL.createObjectURL(blob);
    a.download='supershop-pos-backup-'+bk.branchId+'-'+bk.exportedAt.slice(0,10)+'.json';
    document.body.appendChild(a);a.click();a.remove();
    setTimeout(function(){URL.revokeObjectURL(a.href);},2000);
    toast('Backup downloaded — branch token/PIN file-এ নেই, নিরাপদে রাখুন');};
  if($('data-health-run'))$('data-health-run').onclick=function(){renderDataHealth();
    toast(LB('🩺 ডেটা হেলথ চেক হয়ে গেছে','🩺 Data health check done'));};
  if($('snapshot-now'))$('snapshot-now').onclick=function(){
    takeSnapshot(true,'manual').then(function(ok){
      toast(ok?LB('📸 আজকের ব্যাকআপ রাখা হয়েছে','📸 Today’s backup saved')
              :LB('ব্যাকআপ রাখা গেল না — ডিভাইসে জায়গা আছে কিনা দেখুন','Could not save backup — check device storage'));});};
  $('backup-import-file').onchange=function(e){
    var f=e.target.files&&e.target.files[0]; e.target.value=''; if(!f)return;
    if(f.size>20*1024*1024){toast('Backup file too large (max 20MB)');return;}
    var reader=new FileReader();
    reader.onload=function(){
      var res=DataLayer.importBackup(String(reader.result||''));
      if(!res.ok){toast('Restore blocked: '+res.errors.join('; '));return;}
      var c=res.counts;
      if(!window.confirm('Restore backup? Current data will be REPLACED.\n'+
        c.products+' products · '+c.customers+' customers · '+c.sales+' sales · '+c.users+' staff\n'+
        'আগে current data-র একটা backup export করে নেওয়া ভালো।'))return;
      if(!guardMembershipWrite('backup restore'))return;
      if(!requirePin('backup restore (replaces all data)'))return;
      state=res.state;
      audit('backup_restore',c.products+' products, '+c.sales+' sales, '+c.customers+' customers restored');
      if(!save()){toast('Could not save restored data — browser storage full');return;}
      clearStoredSession();
      toast('Backup restored — reloading, PIN দিয়ে login করুন');
      setTimeout(function(){location.reload();},600);};
    reader.readAsText(f);};
  if($('plan-save'))$('plan-save').onclick=function(){
    var v=validatePlanChange({tier:$('plan-tier').value,status:$('plan-status').value,
      billingCycle:$('plan-cycle').value,renewsAt:$('plan-renews').value,
      enforcement:$('plan-enforcement').checked,startedAt:state.plan.startedAt});
    if(!v.ok){toast(v.errors.join('; '));return;}
    if(!requirePin('membership plan change'))return;
    state.plan=v.plan;
    audit('plan_changed',v.plan.tier+' '+v.plan.status+' '+v.plan.billingCycle+
      ' renews '+(v.plan.renewsAt||'-')+' enforcement '+(v.plan.enforcement?'on':'off'));
    save();renderPlan();toast('প্ল্যান save হয়েছে: '+planDef(v.plan.tier).labelBn+' ('+v.plan.status+')');};
  if($('plan-csv'))$('plan-csv').onclick=function(){
    downloadTextFile('membership-plan.csv',
      planCsv(planSummary(state,new Date().toISOString().slice(0,10))));
    audit('plan_csv',state.plan.tier);save();};
  $('sync-btn').onclick=syncNow;
  if($('pull-btn'))$('pull-btn').onclick=pullNow;
  $('reset-demo').onclick=function(){if(window.confirm('Reset demo data?')){localStorage.removeItem(LS_KEY);
    clearStoredSession();location.reload();}};
  if($('mem-save'))$('mem-save').onclick=function(){
    if(!currentUser||currentUser.role!=='owner'){toast(LB('শুধু Owner মেম্বারশিপ সেটিং বদলাতে পারেন','Only the Owner can change membership settings'));return;}
    var M=memCore(),mode=$('mem-mode').value==='real'?'real':'demo';
    var code=M?M.normalizeShopCode($('mem-shop-code').value):$('mem-shop-code').value.trim().toUpperCase();
    var url=$('mem-api-url').value.trim();
    if(mode==='real'&&(!M||!M.validShopCode(code))){toast(LB('আসল মোডে সঠিক shop code লাগবে','Real mode needs a valid shop code'));return;}
    if(mode==='real'&&!/^https:\/\/script\.google\.com\//.test(url)){toast(LB('আসল মোডে Membership Apps Script URL লাগবে','Real mode needs the Membership Apps Script URL'));return;}
    if(!requirePin('membership settings change'))return;
    state.settings.membershipMode=mode;
    state.settings.shopCode=mode==='real'?code:'DEMO';
    state.settings.membershipApiUrl=url;
    if(mode==='demo')state.settings.subscription=null;
    membershipVerified=null;
    audit('membership_settings',mode+' '+state.settings.shopCode);
    save();renderSettings();renderStatus();
    toast(mode==='real'?LB('✅ আসল মোড চালু — পরের লগইনে shop code Verify লাগবে, অটো সিঙ্ক সবসময় চালু','✅ Real mode on — next login verifies the shop code; auto-sync always on')
      :LB('✅ ডেমো মোড — অটো সিঙ্ক টগল বন্ধ থাকে','✅ Demo mode — auto-sync toggle stays OFF'));};
  if($('exit-export-json'))$('exit-export-json').onclick=function(){
    if(!requirePin('full exit export (all data, no PINs)'))return;
    var exp=exitExportObject(); if(!exp){toast('Export unavailable');return;}
    state.settings.lastBackupAt=exp.exportedAt;
    audit('exit_export_json',Object.keys(exp.counts).map(function(k){return k+' '+exp.counts[k];}).join(', '));
    save();renderSettings();
    downloadTextFile('supershop-pos-exit-export-'+exp.exportedAt.slice(0,10)+'.json',
      JSON.stringify(exp,null,2));
    toast(LB('✅ Full exit export ডাউনলোড হয়েছে — PIN/hash/token নেই','✅ Full exit export downloaded — no PINs/hashes/tokens'));};
  if($('exit-export-csv'))$('exit-export-csv').onclick=function(){
    if(!requirePin('full exit export CSV (all data, no PINs)'))return;
    var M=memCore(),exp=exitExportObject(); if(!M||!exp){toast('Export unavailable');return;}
    var bundle=M.exportCsvBundle(exp);
    Object.keys(bundle).forEach(function(name){downloadTextFile(name,'\ufeff'+bundle[name]);});
    state.settings.lastBackupAt=exp.exportedAt;
    audit('exit_export_csv',Object.keys(bundle).length+' tables');
    save();renderSettings();
    toast(LB('✅ প্রতি টেবিলের CSV ডাউনলোড হয়েছে','✅ Per-table CSVs downloaded'));};
  if($('help-search'))$('help-search').addEventListener('input',function(){renderHelp();});
  if($('setup-open'))$('setup-open').onclick=openSetupWizard;
  if($('setup-banner-btn'))$('setup-banner-btn').onclick=function(){showScreen('settings');openSetupWizard();};
  if($('wiz-close'))$('wiz-close').onclick=closeSetupWizard;
  if($('wiz-back'))$('wiz-back').onclick=function(){wizShow(wizStep-1);};
  if($('wiz-next'))$('wiz-next').onclick=function(){if(wizStepOk())wizShow(wizStep+1);};
  if($('wiz-finish'))$('wiz-finish').onclick=finishSetupWizard;
  if($('wiz-go-import'))$('wiz-go-import').onclick=function(){closeSetupWizard();showScreen('inventory');};
  if($('wiz-go-staff'))$('wiz-go-staff').onclick=function(){closeSetupWizard();showScreen('settings');
    var u=$('users-panel'); if(u)u.scrollIntoView({behavior:'smooth'});};
  if($('wiz-go-backup'))$('wiz-go-backup').onclick=function(){finishSetupWizard();
    var b=$('backup-panel'); if(b)b.scrollIntoView({behavior:'smooth'});};
  $('login-btn').onclick=doLogin;
  if($('login-verify'))$('login-verify').onclick=function(){verifyShopCode();};
  if($('login-shop-code'))$('login-shop-code').addEventListener('keydown',function(e){
    if(e.key==='Enter'){e.preventDefault();verifyShopCode();}});
  $('login-user').addEventListener('change',function(){
    clearLoginPin();
    var le=$('login-error');
    if(le)le.textContent=lastLockReason?LB(lastLockReason.bn,lastLockReason.en):'';
    updateLoginIdentity();
    var p=$('login-pin'); if(p&&!p.disabled)p.focus();});
  $('login-pin').addEventListener('input',function(){
    /* Digits only: pasted/typed letters never count toward the PIN. */
    var cleaned=this.value.replace(/[^0-9]/g,'').slice(0,6);
    if(cleaned!==this.value)this.value=cleaned;
    var d=$('login-pin-dots'); if(d)d.classList.remove('is-error');
    loginPinBlockNotice=false;
    $('login-pin').removeAttribute('aria-invalid');updatePinDots();armLoginPinClear();});
  /* Hardening: PIN is typed by hand only — copy/cut/paste into the PIN
     field are blocked with a BN/EN notice, so a clipboard PIN (or one
     copied out) never works on the shared till. Typing clears it. */
  ['paste','copy','cut'].forEach(function(ev){
    $('login-pin').addEventListener(ev,function(e){
      e.preventDefault();loginPinBlockNotice=true;updatePinDots();});});
  /* Same wipe on pagehide (back/forward-cache, tab close) as on hide. */
  window.addEventListener('pagehide',function(){
    var m=$('login-modal'),p=$('login-pin');
    if(m&&m.classList.contains('open')&&p&&p.value)clearLoginPin();});
  /* Focus stays inside the secure card while locked: Tab cycles the
     card controls only, Escape never dismisses the login. */
  $('login-modal').addEventListener('keydown',function(e){
    if(e.key==='Escape'){e.preventDefault();return;}
    if(e.key!=='Tab')return;
    var els=['login-lang','login-shop-code','login-verify','login-user','login-pin','login-btn']
      .map(function(id){return $(id);})
      .filter(function(el){return el&&!el.disabled&&el.offsetParent!==null;});
    if(!els.length)return;
    var first=els[0],last=els[els.length-1];
    if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
    else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
    else if(els.indexOf(document.activeElement)<0){e.preventDefault();first.focus();}
  });
  document.addEventListener('focusin',function(e){
    var m=$('login-modal');
    if(m&&m.classList.contains('open')&&!m.contains(e.target)){
      var p=$('login-pin'); if(p&&!p.disabled)p.focus();
      else{var s=$('login-user'); if(s)s.focus();}}});
  $('login-pin').addEventListener('keydown',function(e){if(e.key==='Enter')doLogin();});
  /* Hardening: if the screen/tab is hidden while locked, wipe any
     half-typed PIN so it never sits in the field unseen. */
  document.addEventListener('visibilitychange',function(){
    var m=$('login-modal');
    if(document.hidden&&m&&m.classList.contains('open'))clearLoginPin();
    if(!document.hidden)checkSessionExpiry();});
  /* Same wipe when the till window itself loses focus (another app
     brought to front) — a typed PIN never sits unseen. */
  window.addEventListener('blur',function(){
    var m=$('login-modal'),p=$('login-pin');
    if(m&&m.classList.contains('open')&&p&&p.value){
      loginPinClearedNotice=true;clearLoginPin();}});
  $('lock-btn').onclick=function(){audit('logout',currentUser?currentUser.name:'');save();lockApp('লক করা হয়েছে — PIN দিয়ে আবার ঢুকুন।','Locked — enter your PIN to sign in again.');};
  var mlb=$('mobile-lock-btn'); if(mlb)mlb.onclick=function(){audit('logout',currentUser?currentUser.name:'');save();lockApp('লক করা হয়েছে — PIN দিয়ে আবার ঢুকুন।','Locked — enter your PIN to sign in again.');};
  $('add-user-form').onsubmit=function(e){e.preventDefault();
    if(!currentUser||!canDo(currentUser.role,'users')){toast('শুধু Owner staff যোগ করতে পারেন');return;}
    var name=$('nu-name').value,role=$('nu-role').value,pin=$('nu-pin').value;
    var v=validateUserInput(name,role,pin,state.users);
    if(!v.ok){toast(v.errors.join('; '));return;}
    var u=makeUser('U'+Date.now().toString(36).toUpperCase(),name,role,pin,
      'salt-'+Date.now().toString(36)+Math.floor(Math.random()*1e6).toString(36));
    state.users.push(u);audit('user_created',u.name+' ('+u.role+')');save();
    e.target.reset();renderUsers();toast('Staff added: '+u.name+' ('+u.role+')');
    if(membershipMode()==='real'){
      var ownerPin=window.prompt(LB('সার্ভারে staff যোগ করতে Owner PIN দিন (বাতিল করলে শুধু এই ডিভাইসে থাকবে)',
        'Enter Owner PIN to add this staff on the server (cancel = this device only)'));
      if(ownerPin){
        membershipFetch('addStaff',{shopCode:state.settings.shopCode,ownerPin:ownerPin,
          name:name,role:role==='cashier'?'salesman':role,pin:pin})
        .then(function(j){u.id=j.staff.id;save();renderUsers();
          toast(LB('✅ সার্ভারেও staff যোগ হয়েছে: ','✅ Staff added on server too: ')+j.staff.name);})
        .catch(function(err){toast('❌ '+err.message);});}}};
  ['click','keydown','touchstart'].forEach(function(ev){
    document.addEventListener(ev,function(){
      if(!currentUser||checkSessionExpiry())return;
      if(Date.now()-lastActiveMs>30000){lastActiveMs=Date.now();persistSession();}
    },{passive:true});});
  setInterval(checkSessionExpiry,30000);
  /* Run69 cross-tab lock sync: manual lock / expiry / PIN-reset clear
     in another tab removes or replaces the stored cashier record —
     this tab locks too instead of staying open on a dead session.
     Lock-only sync: another tab signing in never unlocks this one. */
  window.addEventListener('storage',function(e){
    if(e.key!==CASHIER_SESSION_KEY)return;
    if(!currentUser||currentUser.role!=='cashier')return;
    var ok=false;
    try{var rec=JSON.parse(e.newValue||'null');
      ok=!!(rec&&rec.userId===currentUser.id&&rec.expiresAt===sessionExpiresAt
        &&validateCashierSession(rec,state.users,Date.now()));}catch(err){ok=false;}
    if(!ok){audit('auto_lock','cashier session cleared in another tab');save();
      lockApp('অন্য ট্যাবে লক করা হয়েছে — PIN দিয়ে আবার ঢুকুন।',
        'Locked in another tab — enter your PIN to sign in again.');}});
/* Run86 PWA: register the service worker (app shell offline) and wire
     the Settings install button. Registration failure never blocks POS. */
  var pwaPrompt=null;
  function pwaStandalone(){return (window.matchMedia&&window.matchMedia('(display-mode: standalone)').matches)||window.navigator.standalone===true;}
  function renderPwaStatus(){
    var el=$('pwa-status'),btn=$('pwa-install'); if(!el||!btn)return;
    var d=pwaInstallDecision({standalone:pwaStandalone(),hasPrompt:!!pwaPrompt,
      swSupported:('serviceWorker' in navigator)});
    btn.disabled=!d.canInstall;
    el.textContent=d.state==='installed'
      ?LB('✅ অ্যাপ বসানো আছে — হোম স্ক্রিন থেকে খুলছে, অফলাইনেও চলবে।','✅ App installed — opening from the home screen, works offline.')
      :d.state==='ready'
      ?LB('📲 বসানোর জন্য তৈরি — নিচের বোতাম চাপুন।','📲 Ready to install — tap the button below.')
      :d.state==='unsupported'
      ?LB('এই ব্রাউজারে অ্যাপ বসানো যাবে না — Chrome-এ খুলে আবার চেষ্টা করুন।','This browser cannot install the app — open it in Chrome and try again.')
      :LB('ব্রাউজারের মেনু (⋮) থেকে “হোম স্ক্রিনে যোগ করুন / Install app” বেছে নিন।','Use the browser menu (⋮) → “Add to Home screen / Install app”.');}
  window.addEventListener('beforeinstallprompt',function(e){
    e.preventDefault();pwaPrompt=e;renderPwaStatus();});
  window.addEventListener('appinstalled',function(){pwaPrompt=null;renderPwaStatus();});
  var pwaBtn=$('pwa-install');
  if(pwaBtn)pwaBtn.onclick=function(){
    if(!pwaPrompt){renderPwaStatus();return;}
    pwaPrompt.prompt();
    pwaPrompt.userChoice.then(function(){pwaPrompt=null;renderPwaStatus();});};
  if('serviceWorker' in navigator&&(location.protocol==='https:'||location.hostname==='localhost')){
    window.addEventListener('load',function(){
      navigator.serviceWorker.register('sw.js').catch(function(){});});}
  window.renderPwaStatus=renderPwaStatus;
  renderPwaStatus();
  applyLang();applyRoleUI();initReportsNav();initPeriodReports();
  if(currentUser)showScreen(defaultScreenFor(currentUser.role)); else lockApp();
});
}
