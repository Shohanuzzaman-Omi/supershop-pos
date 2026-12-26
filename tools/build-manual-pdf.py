#!/usr/bin/env python3
"""Build USER-MANUAL-BN.pdf from HELP_TOPICS in app.js (single source of
truth shared with the in-app Help screen). Needs: node, weasyprint,
Noto Sans Bengali + Noto Color Emoji fonts.
Run:  python3 tools/build-manual-pdf.py
"""
import html
import re
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "USER-MANUAL-BN.pdf"

topics = json.loads(subprocess.check_output(
    ["node", "-e",
     "console.log(JSON.stringify(require('./app.js').HELP_TOPICS))"],
    cwd=ROOT, text=True))

# Small flow diagrams (pure HTML/CSS boxes + arrows) per topic.
def flow(steps):
    boxes = "".join(
        f'<div class="fbox">{html.escape(s)}</div>'
        + ('<div class="farrow">➜</div>' if i < len(steps) - 1 else "")
        for i, s in enumerate(steps))
    return f'<div class="flow">{boxes}</div>'

DIAGRAMS = {
    "login": flow(["🏪 Shop code", "✓ Verify", "👤 নিজের নাম", "🔑 PIN", "🔓 ঢুকুন"]),
    "sale": flow(["🛍️ পণ্য বাছুন", "🛒 কার্ট", "💵 পেমেন্ট", "🧾 মেমো"]),
    "barcode": flow(["📷 ক্যামেরা", "🏷️ বারকোড ধরুন", "🛒 কার্টে উঠল", "✅ হয়ে গেছে"]),
    "import": flow(["📄 Excel ফাইল", "👁 Preview", "✔ ভুল ঠিক করুন", "📥 Apply"]),
    "baki": flow(["👤 কাস্টমার", "🧾 বাকি বিক্রি", "📒 খাতায় উঠল", "💵 টাকা এলে জমা"]),
    "reports": flow(["📅 দৈনিক/মাসিক", "💰 টাকা-পয়সা", "📈 লাভ-ক্ষতি",
                     "📊 বিক্রি বিশ্লেষণ", "🧾 খরচ ও বেতন", "🌙 দিন শেষ"]),
    "day-end": flow(["💵 ক্যাশ গুনুন", "📅 দৈনিক রিপোর্ট", "📦 কম স্টক দেখুন",
                     "🌙 দিন বন্ধ", "🔒 লক"]),
    "sync": flow(["🧾 বিক্রি", "📱 ফোনে জমা", "🌐 ইন্টারনেট এলে", "☁️ Sheet-এ গেল"]),
    "membership": flow(["✅ মেয়াদ আছে", "⚠️ শেষ দিন", "👀 ৭ দিন শুধু দেখা",
                        "🔁 রিনিউ করুন"]),
    "setup": flow(["🏪 দোকানের নাম", "🌿 শাখা ও VAT", "🖨️ প্রিন্টার",
                   "📦 পণ্য তুলুন", "🛟 ব্যাকআপ"]),
    "data-health": flow(["🩺 চেক করুন", "🔴🟠🔵 সমস্যার তালিকা",
                         "➡ ঠিক করতে যান", "🔍 আবার চেক", "🟢 স্কোর বাড়ল"]),
    "handover": flow(["💵 ড্রয়ার গুনুন", "👤 পরের জনের নাম",
                      "🤝 হ্যান্ডওভার", "✅ গ্রহণ করুন", "🛍️ বিক্রি চলছে"]),
    "owner": flow(["👑 ড্যাশবোর্ড", "🧾 আজকের সারাংশ",
                   "💬 WhatsApp / 📋 Copy", "👤 মালিক দেখলেন"]),
    "alerts": flow(["🔔 সতর্কতা কেন্দ্র", "🔴 জরুরি আগে",
                    "➡ ঠিক করতে যান", "✅ ঠিক হয়ে গেল"]),
}

def esc(text):
    """Escape, then isolate Latin/code runs so DHK-001 / A4 keep order."""
    out = html.escape(text)
    return re.sub(r"[A-Za-z][A-Za-z0-9]*(?:[-/][A-Za-z0-9]+)*",
                  lambda m: f'<span dir="ltr">{m.group(0)}</span>', out)

BN_DIGITS = str.maketrans("0123456789", "০১২৩৪৫৬৭৮৯")
def bn(n):
    return str(n).translate(BN_DIGITS)

toc = "".join(
    f'<a class="toc-row" href="#{t["id"]}">'
    f'<span class="toc-ico">{t["icon"]}</span>'
    f'<span class="toc-name">{html.escape(t["bn"])}</span>'
    f'<span class="toc-num">{bn(i + 1)}</span></a>'
    for i, t in enumerate(topics))

sections = ""
for i, t in enumerate(topics):
    steps = "".join(
        f'<li><span class="step-num">{bn(j + 1)}</span>'
        f'<span>{esc(s[0])}</span></li>'
        for j, s in enumerate(t["steps"]))
    sections += f"""
    <section class="topic" id="{t['id']}">
      <div class="topic-head">
        <span class="topic-ico">{t['icon']}</span>
        <div>
          <h2>{bn(i + 1)}. {html.escape(t['bn'])}</h2>
          <p class="purpose">{esc(t['purposeBn'])}</p>
        </div>
      </div>
      {DIAGRAMS.get(t['id'], '')}
      <ol class="steps">{steps}</ol>
      <div class="tip">💡 <strong>মনে রাখুন:</strong> {esc(t['tipBn'])}</div>
    </section>"""

doc = f"""<!DOCTYPE html>
<html lang="bn"><head><meta charset="utf-8">
<title>Super Shop POS — ব্যবহারকারীর ম্যানুয়াল</title>
<style>
@page {{
  size: A4; margin: 16mm 15mm 18mm;
  @bottom-center {{ content: "Super Shop POS — ব্যবহারকারীর ম্যানুয়াল · পৃষ্ঠা "
    counter(page) " / " counter(pages);
    font-family: "Noto Sans Bengali", sans-serif; font-size: 9pt; color: #6b7a6e; }}
}}
* {{ box-sizing: border-box; }}
body {{ font-family: "Noto Sans Bengali", "Noto Color Emoji", sans-serif;
  color: #17301f; font-size: 12.5pt; line-height: 1.65; margin: 0; }}
.cover {{ text-align: center; padding: 38mm 6mm 10mm; page-break-after: always; }}
.cover .logo {{ font-size: 64pt; }}
.cover h1 {{ font-size: 30pt; color: #063d22; margin: 6mm 0 2mm; line-height: 1.3; }}
.cover .sub {{ font-size: 15pt; color: #1c7a43; margin: 0 0 8mm; }}
.cover .who {{ display: inline-block; background: #e8f4ec; border: 1.5px solid #1c7a43;
  border-radius: 12px; padding: 5mm 8mm; font-size: 13pt; }}
.cover .note {{ color: #5a6b5f; margin-top: 10mm; font-size: 11.5pt; }}
h2.toc-title {{ color: #063d22; font-size: 20pt; border-bottom: 3px solid #f2b705;
  padding-bottom: 2mm; }}
.toc-row {{ display: flex; align-items: center; gap: 4mm; text-decoration: none;
  color: #17301f; padding: 3mm 2mm; border-bottom: 1px solid #e2ece4; font-size: 13pt; }}
.toc-ico {{ font-size: 17pt; width: 10mm; text-align: center; }}
.toc-name {{ flex: 1; }}
.toc-num {{ background: #063d22; color: #fff; border-radius: 50%; width: 8mm; height: 8mm;
  text-align: center; line-height: 8mm; font-size: 11pt; }}
.topic {{ page-break-inside: avoid; margin: 8mm 0; border: 1.5px solid #dce6dd;
  border-radius: 14px; padding: 6mm 7mm; }}
.topic-head {{ display: flex; gap: 4mm; align-items: flex-start; }}
.topic-ico {{ font-size: 30pt; line-height: 1.2; }}
.topic h2 {{ margin: 0; color: #063d22; font-size: 17pt; line-height: 1.35; }}
.purpose {{ margin: 1mm 0 0; color: #41604a; font-size: 12pt; }}
.flow {{ display: flex; align-items: center; flex-wrap: wrap; gap: 1.5mm;
  margin: 4mm 0 1mm; }}
.fbox {{ background: #e8f4ec; border: 1.5px solid #1c7a43; color: #063d22;
  border-radius: 9px; padding: 1.6mm 3.2mm; font-weight: 600; font-size: 11pt; }}
.farrow {{ color: #f2b705; font-size: 13pt; font-weight: 700; }}
.steps {{ list-style: none; margin: 3mm 0; padding: 0; }}
.steps li {{ display: flex; gap: 3.5mm; margin: 2.6mm 0; align-items: flex-start; }}
.step-num {{ flex: none; background: #1c7a43; color: #fff; border-radius: 50%;
  width: 7.5mm; height: 7.5mm; text-align: center; line-height: 7.5mm;
  font-weight: 700; font-size: 11pt; margin-top: .6mm; }}
.tip {{ background: #fff7e0; border: 1.5px solid #f0d98c; border-radius: 10px;
  padding: 3.5mm 4.5mm; font-size: 11.5pt; }}
.end {{ text-align: center; color: #5a6b5f; margin-top: 10mm; font-size: 11.5pt; }}
</style></head><body>
<div class="cover">
  <div class="logo">🛒</div>
  <h1>Super Shop POS</h1>
  <p class="sub">ব্যবহারকারীর ম্যানুয়াল — সহজ বাংলায়, ধাপে ধাপে</p>
  <div class="who">🏪 দোকানের মালিক · ম্যানেজার · সেলসম্যান — সবার জন্য</div>
  <p class="note">নতুন ব্যবহারকারীও এই বই পড়ে নিজে নিজে কাজ শিখতে পারবেন।<br>
  অ্যাপের ভিতরেও একই সাহায্য আছে: মেনু থেকে ❓ সাহায্য খুলুন।</p>
</div>
<h2 class="toc-title">📑 সূচিপত্র — কোন কাজটা কোথায়</h2>
{toc}
{sections}
<p class="end">— শেষ —<br>কোনো জায়গায় আটকে গেলে অ্যাপের ❓ সাহায্য পর্দায় খুঁজুন,
অথবা provider-এর সঙ্গে যোগাযোগ করুন।</p>
</body></html>"""

from weasyprint import HTML
HTML(string=doc, base_url=str(ROOT)).write_pdf(str(OUT))
print(f"Wrote {OUT} ({OUT.stat().st_size:,} bytes, {len(topics)} topics)")
