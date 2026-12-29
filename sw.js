/* Super Shop POS service worker (run86 PWA).
   App shell cached so the till opens with no internet. HTML/JS/CSS are
   network-first (a new deploy is picked up immediately when online) with
   cache fallback offline; images are cache-first. Cross-origin requests
   (Apps Script sync/membership, fonts) and non-GET are never intercepted,
   so no shop data or token ever enters this cache. */
var CACHE='supershop-pos-v175';
var SHELL=['./','index.html','styles.css?v=114','app.js?v=173','membership.js?v=11',
  'manifest.webmanifest','logo.svg','logo.png','icon-192.png','icon-512.png',
  'favicon.png','apple-touch-icon.png','USER-MANUAL-BN.pdf'];
self.addEventListener('install',function(e){
  e.waitUntil(caches.open(CACHE).then(function(c){return c.addAll(SHELL);})
    .then(function(){return self.skipWaiting();}));});
self.addEventListener('activate',function(e){
  e.waitUntil(caches.keys().then(function(keys){
    return Promise.all(keys.filter(function(k){return k!==CACHE;})
      .map(function(k){return caches.delete(k);}));})
    .then(function(){return self.clients.claim();}));});
self.addEventListener('fetch',function(e){
  var req=e.request;
  if(req.method!=='GET')return;
  var url=new URL(req.url);
  if(url.origin!==self.location.origin)return;
  var isImage=/\.(png|jpg|jpeg|svg|ico|webp)$/i.test(url.pathname);
  if(isImage){
    e.respondWith(caches.match(req,{ignoreSearch:true}).then(function(hit){
      return hit||fetch(req).then(function(res){
        var copy=res.clone();
        caches.open(CACHE).then(function(c){c.put(req,copy);});
        return res;});}));
    return;}
  e.respondWith(fetch(req,{cache:'no-store'}).then(function(res){
    if(res&&res.ok){var copy=res.clone();
      caches.open(CACHE).then(function(c){c.put(req,copy);});}
    return res;
  }).catch(function(){
    return caches.match(req,{ignoreSearch:true}).then(function(hit){
      return hit||caches.match('index.html');});}));});
