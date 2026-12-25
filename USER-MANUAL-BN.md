# Super Shop POS — ব্যবহারকারীর ম্যানুয়াল (বাংলা)

> দোকানের মালিক/ম্যানেজার/ক্যাশিয়ারের জন্য। সর্বশেষ হালনাগাদ: 2026-12-26
> (Backup & Restore যোগ হয়েছে)। প্রতিটি আপগ্রেডে এই ম্যানুয়াল হালনাগাদ হয়।

## ১. লগইন (Staff PIN)

- অ্যাপ খুললেই Staff Login আসবে। নিজের নাম বেছে PIN দিন।
- Demo PIN: **Owner 1234 · Manager 2222 · Cashier 1111** — আসল দোকানে
  Settings → Staff থেকে অবশ্যই বদলে নিন।
- Cashier শুধু POS, বিক্রি/কোটেশন, কাস্টমার/বাকি দেখবে। Manager সব screen
  (staff বাদে), Owner সবকিছু।
- ৫ বার ভুল PIN দিলে ৫ মিনিট lock। ১৫ মিনিট idle থাকলে auto-lock।
  কাজ শেষে sidebar/mobile header-এর 🔒 Lock চাপুন।

## ২. বিক্রি (POS)

- নাম/বারকোড দিয়ে খুঁজুন; বারকোড লিখে/scan করে **Enter** দিলে সরাসরি কার্টে যাবে।
- কার্টে দাম × পরিমাণ = মোট — তিনটাই edit করা যায়, বাকিগুলো নিজে মিলে যায়।
  কেনা দামের নিচে দাম বসালে manager PIN লাগবে।
- ডিসকাউন্ট %, ডিসকাউন্ট ৳, দেয় মোট — যেকোনো একটা বদলালেই বাকি দুটো মিলে যায়।
  ১০%-এর বেশি ডিসকাউন্টে manager/owner লাগবে (cashier হলে supervisor PIN)।
- নতুন কাস্টমার হলে "+ নতুন কাস্টমার" — কার্ট নষ্ট হবে না, save করলেই select হয়ে যাবে।
  একই মোবাইলে দুই কাস্টমার হবে না।
- Checkout-এ Cash / bKash / Nagad / Card / বাকি ভাগ করে দেওয়া যায়।
  bKash/Nagad/Card-এ Txn ID বাধ্যতামূলক, একই Txn ID দুইবার চলবে না।
  "বাকি → Cash/bKash…" বোতামে বাকি টাকা এক ট্যাপে বসে; কাস্টমার কত দিলেন
  লিখলে ফেরত নিজে হিসাব হয়।
- বাকি শুধু নাম-থাকা কাস্টমারের জন্য; লিমিট পার হলে manager PIN লাগবে।
- **কোটেশন** toggle দিলে স্টক কমবে না; কোটেশন save হয়ে বিক্রি/কোটেশন
  screen-এ থাকে (৭ দিন মেয়াদ), পরে sale-এ convert করা যায়।
- Hold করে কার্ট রেখে অন্য কাস্টমারকে বিক্রি করা যায়, পরে recall করুন।
- বিক্রির পর 80mm receipt বা A4 memo print করুন (popup allow করতে হবে)।

## ৩. ফেরত (Return)

- POS screen-এর নিচে Original invoice নম্বর দিয়ে খুঁজুন।
- যে দামে বিক্রি হয়েছিল (ডিসকাউন্টসহ) সেই দামেই ফেরত; বিক্রির বেশি
  পরিমাণ ফেরত হবে না। নষ্ট পণ্য হলে "restock" বন্ধ রাখুন — টাকা ফেরত
  হবে কিন্তু স্টকে ফিরবে না।
- ফেরত Cash / bKash / Nagad / বাকি-adjust-এ দেওয়া যায়। Manager PIN লাগবে।

## ৪. ইনভেন্টরি ও ক্রয়

- পণ্য যোগ, দাম/VAT, কম-স্টক ও মেয়াদ (expiry) filter। স্টক কমানোর সময়
  আগে মেয়াদ শেষ হওয়া batch (FEFO) থেকে কমে।
- ক্রয় (Purchase): supplier + পণ্য + পরিমাণ/দাম/মেয়াদ দিলে স্টক ও batch
  বাড়ে, না-দেওয়া টাকা supplier due-তে যোগ হয়। পরিমাণ × দাম = মোট,
  paid ↔ due নিজে মিলে যায়; মোটের বেশি paid বসবে না।

## ৫. বিক্রি / কোটেশন তালিকা

- Invoice/কোটেশন নম্বর, কাস্টমার, ফোন, পণ্য, Txn ID দিয়ে search;
  তারিখ, status (paid/partial বাকি/পুরো বাকি; open/converted/expired/
  cancelled) ও payment method filter।
- Detail দেখা, আবার print, return-এ যাওয়া; কোটেশন duplicate/cancel
  (PIN লাগবে)/sale-এ convert (স্টক কম থাকলে আটকাবে, দাম বদলে গেলে জানাবে)।

## ৬. কাস্টমার / বাকি

- বাকি balance বনাম limit, সাম্প্রতিক ledger, বাকি টাকা জমা নেওয়া।
- আগের বাকিসহ নতুন কাস্টমার যোগ করতে manager PIN লাগবে।

## ৭. রিপোর্ট ও শিফট

- Payment method ও category অনুযায়ী বিক্রি, লাভের হিসাব, কম-স্টক/মেয়াদ,
  বাকি ageing (0–7 / 8–30 / 31+ দিন), return তালিকা, audit log, CSV export।
- Shift: opening float দিয়ে খুলুন; petty cash in/out (কারণ বাধ্যতামূলক,
  ৳1,000-এর বেশি out-এ PIN) লিখুন; close-এ গোনা cash বসালে expected
  cash-এর সঙ্গে variance দেখাবে (cash বিক্রি, ফেরত, বাকি জমা, petty — সবসহ)।

## ৮. সেটিংস ও দোকানের লোগো

- দোকানের নাম/ঠিকানা/BIN, default VAT, বাংলা/English ভাষা, branch ID/name।
- লোগো upload (PNG/JPG/WebP/GIF) → preview → **Save settings** চাপলে
  header, mobile header ও 80mm/A4 memo-তে বসবে। Remove + Save করলে উঠে যাবে।

## ৯. Backup & Restore (নতুন — খুব জরুরি)

- Settings → **Backup & Restore** → "⬇ Backup export (JSON)" চাপলে পুরো
  দোকানের data একটা file-এ download হবে (manager/owner PIN লাগবে)।
- **সপ্তাহে অন্তত একবার** backup নিয়ে Google Drive / pen-drive / অন্য
  ফোনে রাখুন। Browser-এর data মুছে গেলে backup ছাড়া সব হারাবে।
- File-এ branch sync token বা plain PIN থাকে না; staff PIN শুধু hashed থাকে।
- Restore: "⬆ Backup restore…" দিয়ে file বেছে নিন। File নষ্ট/বদল করা হলে
  checksum মিলবে না, restore আটকে যাবে। Restore করলে current data বদলে
  যাবে — **আগে একটা export করে নিন**। Restore-এর পর PIN দিয়ে আবার login
  করতে হবে, আর branch token HQ থেকে আবার বসাতে হবে।

## ১০. Sync (multi-branch / Google Sheet)

- প্রতিটি বিক্রি/ফেরত/ক্রয়/cash movement branch-এর outbox-এ জমা হয়
  (online/offline দুটোতেই) — billing কখনো network-এর জন্য আটকায় না।
- Settings → সিঙ্ক করুন: Sheet ack দিলেই event মুছবে; conflict হলে
  dead-letter-এ দেখাবে, হারাবে না। Setup: `SETUP-SHEET.md`।

## সতর্কতা

- A4 memo Mushak 6.3-**style** মাত্র — আইনি/বাণিজ্যিক ব্যবহারের আগে NBR
  EFD/VAT নিয়ম যাচাই করুন। এটি certified EFD system নয়।
- Demo PIN বদলান, নিয়মিত backup নিন, sync করুন।


## ১০. শাখায় মাল পাঠানো / শাখা থেকে গ্রহণ (Branch Transfer)

ইনভেন্টরি স্ক্রিনের নিচে **Branch Transfer** অংশ আছে।

- **পাঠাতে:** পণ্য ও পরিমাণ বেছে অন্য শাখার Branch ID (যেমন `MIRPUR-02`) লিখে
  **পাঠান** চাপুন। আপনার শাখার স্টক সঙ্গে সঙ্গে কমে যাবে। স্ক্রিনে দেখানো
  Transfer ID (যেমন `TRF-MAIN-000001`) গ্রহণকারী শাখাকে জানিয়ে দিন।
  নিজের শাখায় পাঠানো বা স্টকের চেয়ে বেশি পাঠানো যাবে না।
- **গ্রহণ করতে:** পণ্য ও পরিমাণ বেছে, পাঠানো শাখার Branch ID ও তাদের দেওয়া
  Transfer ID লিখে **গ্রহণ করুন** চাপুন। স্টক বেড়ে যাবে। একই Transfer ID
  দুইবার গ্রহণ করা যাবে না — স্টক দ্বিগুণ হয়ে যেত।
- নিচের তালিকায় সব পাঠানো/গ্রহণ ও পথে থাকা (in transit) transfer দেখা যাবে।
  ইন্টারনেট থাকলে দুই শাখার তথ্য HQ Sheet-এ মিলিয়ে দেখা যায়।

## ১১. HQ থেকে দাম/পণ্য আনা (Catalog Pull)

Settings → **HQ থেকে Catalog Pull করুন** চাপলে head office-এর Sheet থেকে
সর্বশেষ পণ্যের তালিকা ও দাম আপনার শাখায় আসবে।

- HQ-তে দাম বদলালে নতুন দাম বসবে; পুরনো (stale) তথ্য কখনো নতুন দাম
  মুছবে না।
- নতুন পণ্য যোগ হবে **স্টক ০** নিয়ে — স্টক শুধু কেনা (Purchase) বা
  অন্য শাখা থেকে গ্রহণের মাধ্যমেই বাড়ে, Pull-এ স্টক বদলায় না।
- অন্য শাখা থেকে আপনার জন্য পাঠানো transfer থাকলে Settings-এ
  **আসন্ন transfer** তালিকায় দেখাবে; **গ্রহণে যান** চাপলে ইনভেন্টরিতে
  Transfer ID, পণ্য ও পরিমাণ বসে যাবে — যাচাই করে **গ্রহণ করুন** চাপুন।
- ইন্টারনেট না থাকলে Pull হবে না, কিন্তু বিক্রি আগের মতোই চলবে।
