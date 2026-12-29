"""Builds public/compare/*.html. Run: python3 tools/compare_pages.py

Competitor figures come from their own public pricing pages on the date in CHECKED.
Update the data below and rerun when prices change."""
import json, html, os, re

ROOT = os.path.join(os.path.dirname(__file__), "..", "public")
CHECKED = "December 28, 2026"
CHECKED_ISO = "2026-12-28"
HOST = "https://inkasaurus.com"

LOGO = re.search(r'<a class="logo" href="index.html" aria-label="Inkasaurus home">.*?</a>', open(os.path.join(ROOT, "privacy.html")).read(), re.S).group(0)
LOGO = LOGO.replace('href="index.html"', 'href="/"')

YES = '<span class="y" aria-label="Yes">✓</span>'

PAGES = {
    "deconetwork": {
        "name": "DecoNetwork",
        "source": "https://www.deconetwork.com/pricing",
        "title": "Inkasaurus vs DecoNetwork: prices and features compared",
        "desc": "Inkasaurus starts at $79 a month and DecoNetwork at $239. Compare plans, staff seats, team and fundraiser stores, add-ons and what each one does better.",
        "lead": "Both give a custom apparel shop an online store, an online designer, proofs and a production board. The biggest difference is price: Inkasaurus costs $160 to $190 less a month at every level, and its extras are included instead of sold as add-ons. DecoNetwork is further ahead on supplier catalogs, shipping labels and purchase orders.",
        "prices": [
            ["Entry plan", "<b>$79</b>/mo, Starter", "<b>$239</b>/mo, Standard"],
            ["Middle plan", "<b>$149</b>/mo, Growth", "<b>$339</b>/mo, Premium"],
            ["Top plan", "<b>$249</b>/mo, Pro", "<b>$439</b>/mo, Enterprise"],
            ["Paying yearly", "2 months free", "Not listed on their pricing page"],
            ["Trying it", "14-day free trial, no card needed", "$1 first month, then the monthly price (offer ends January 8, 2027)"],
            ["Staff seats included", "3, 10 or unlimited", "3, 5 or 25, then $10 a month each"],
        ],
        "features": [
            ["Selling", None, None],
            ["Drag-and-drop store builder", YES + " Every plan", YES + " Every plan"],
            ["Online designer and artwork proofs", YES + " Every plan", YES + " Every plan"],
            ["Bulk pricing by quantity", YES + " Every plan", "Not listed on their pricing page"],
            ["Coupon codes", YES + " Every plan", "Custom codes $10 a month on Standard, included on Premium and up"],
            ["Custom HTML, CSS and code", YES + " Every plan", "$10 a month on Standard, included on Premium and up"],
            ["Team and fundraiser stores", "Pro, $249/mo", "Premium and up, from $339/mo"],
            ["White-label affiliate stores", "Pro, included", "Premium and up, plus $50 a month"],
            ["Number of stores", "One main store, plus team, fundraiser and affiliate stores on Pro", "1 on Standard, 500 on Premium, unlimited on Enterprise"],
            ["Running the shop", None, None],
            ["Quotes", "Growth and Pro: online quotes customers approve and pay", YES + " Every plan"],
            ["Production board", YES + " Every plan", YES + " Every plan"],
            ["Production calendar", "Growth and Pro", YES + " Every plan"],
            ["Supplier catalogs", "S&amp;S Activewear with live stock. SanMar is next.", "Over 17,000 supplier products with live pricing and stock"],
            ["Purchase orders", "Not yet", YES],
            ["Shipping labels", "Coming soon", YES],
            ["Shopify, Etsy and QuickBooks", "Coming soon", "Not listed on their pricing page"],
            ["API", "Not yet", "Enterprise"],
            ["Getting paid", None, None],
            ["Card payments", "Your own Stripe account, no Inkasaurus fee on top", "Not listed on their pricing page"],
        ],
        "ahead_them": [
            "A much bigger supplier catalog today, with live pricing and stock across many suppliers.",
            "Shipping labels and purchase orders are built in now.",
            "An API on the Enterprise plan, and one to three onboarding sessions depending on the plan.",
        ],
        "ahead_us": [
            "$160 to $190 less every month, plan for plan. Starter for a year costs $790 paid yearly, against $2,868 for twelve months of Standard.",
            "Team and fundraiser stores at $249 a month instead of from $339.",
            "Coupon codes, custom code and white-label affiliate stores are included, not sold as add-ons.",
            "No per-seat fees: Pro has unlimited staff seats.",
        ],
        "faq": [
            ["Is Inkasaurus cheaper than DecoNetwork?", "Yes. On the prices both companies published on " + CHECKED + ", Inkasaurus plans cost $79, $149 and $249 a month and DecoNetwork plans cost $239, $339 and $439 a month, so Inkasaurus is $160 to $190 a month less, plan for plan."],
            ["Can I run team stores and fundraisers on Inkasaurus?", "Yes. Team, fundraiser and affiliate stores come with the Pro plan at $249 a month. On DecoNetwork, fundraiser and team sports stores start with the Premium plan at $339 a month, and white-label affiliate stores cost $50 a month more."],
            ["What does DecoNetwork do that Inkasaurus doesn't yet?", "DecoNetwork has a larger supplier catalog with live stock, built-in shipping labels, purchase orders and an API. Inkasaurus connects to S&S Activewear today, with SanMar and shipping labels on the way."],
            ["Can I try Inkasaurus before paying?", "Yes. Every plan starts with a 14-day free trial and no card is needed to start."],
        ],
    },
    "printavo": {
        "name": "Printavo",
        "source": "https://www.printavo.com/pricing",
        "title": "Inkasaurus vs Printavo: prices and features compared",
        "desc": "Inkasaurus starts at $79 a month with an online store on every plan. Printavo starts at $109, and its Merch stores cost $109 a month more. Compare plans side by side.",
        "lead": "Printavo is built around quotes, invoices and the production schedule. Inkasaurus covers the same shop work and adds an online store, an online designer and bulk pricing on every plan. Printavo is ahead on automations at lower plans, purchase orders, barcoding and its QuickBooks and Zapier connections.",
        "prices": [
            ["Entry plan", "<b>$79</b>/mo, Starter", "<b>$109</b>/mo, Lite"],
            ["Middle plan", "<b>$149</b>/mo, Growth", "<b>$244</b>/mo, Standard"],
            ["Top plan", "<b>$249</b>/mo, Pro", "Contact sales, Premium"],
            ["Paying yearly", "2 months free", "Not listed on their pricing page"],
            ["Trying it", "14-day free trial, no card needed", "Not listed on their pricing page"],
            ["Users included", "3, 10 or unlimited", "2, 5 or 20"],
        ],
        "features": [
            ["Selling", None, None],
            ["Online store", YES + " Every plan, with a drag-and-drop builder", "Printavo Merch: $109 a month more on Standard, included in Premium, not on Lite"],
            ["Online designer with mockups", YES + " Every plan", "Not listed on their pricing page"],
            ["Bulk pricing by quantity in your store", YES + " Every plan", "Not listed on their pricing page"],
            ["Team, fundraiser and affiliate stores", "Pro, $249/mo", "Through Printavo Merch"],
            ["Running the shop", None, None],
            ["Quotes and invoices", "Unlimited on every plan. Online quotes customers approve and pay on Growth and Pro.", "20 a month on Lite, unlimited on Standard and Premium"],
            ["Customer and artwork approvals", YES + " Every plan", YES + " Every plan"],
            ["Pricing by number of print colors", "Growth and Pro", "Pricing matrices on every plan"],
            ["Automations", "Pro", "5 on Lite, 15 on Standard, 30 on Premium"],
            ["Packing slips", "Growth and Pro", "Standard and Premium"],
            ["Shipping labels", "Coming soon", "Standard and Premium"],
            ["Purchase orders, receiving and barcoding", "Not yet", "Premium"],
            ["QuickBooks Online", "Coming soon", "Standard and Premium"],
            ["Zapier and API", "Not yet", "Premium"],
            ["Getting paid", None, None],
            ["Card payments", "Your own Stripe account, no Inkasaurus fee on top", "Not listed on their pricing page"],
        ],
        "ahead_them": [
            "Automations start on the entry plan, and Premium adds purchase orders, receiving and barcoding.",
            "QuickBooks Online works today on Standard and Premium, and Premium adds Zapier and an API.",
            "Pricing matrices for quoting come with every plan.",
        ],
        "ahead_us": [
            "An online store, store builder and online designer on every plan, from $79 a month.",
            "A shop with an online store pays $149 a month on Growth, against $353 a month for Printavo Standard with Merch.",
            "No cap on quotes and invoices on the entry plan, and more staff seats at each level.",
            "Published prices on every plan, including the top one.",
        ],
        "faq": [
            ["Is Inkasaurus cheaper than Printavo?", "Yes. On the prices both companies published on " + CHECKED + ", Inkasaurus costs $79, $149 or $249 a month. Printavo costs $109 for Lite and $244 for Standard, Premium is priced by their sales team, and Printavo Merch stores cost $109 a month more on Standard."],
            ["Does Inkasaurus include an online store?", "Yes. Every plan includes a drag-and-drop store builder, an online designer and bulk pricing, with card payments through your own Stripe account and no Inkasaurus fee on top."],
            ["What does Printavo do that Inkasaurus doesn't yet?", "Printavo offers automations on every plan, QuickBooks Online on Standard and Premium, and purchase orders, receiving, barcoding, Zapier and an API on Premium. Inkasaurus has QuickBooks and shipping labels on the way."],
            ["Can I try Inkasaurus before paying?", "Yes. Every plan starts with a 14-day free trial and no card is needed to start."],
        ],
    },
}

CSS = """
body{background:#fff}
.cp-top{border-bottom:1px solid var(--line)}.cp-top .in{width:min(980px,100% - 40px);margin:auto;display:flex;align-items:center;justify-content:space-between;min-height:68px;gap:12px}
.cp-top nav{display:flex;align-items:center;gap:18px;font-size:14.5px;font-weight:600}.cp-top nav a{color:var(--mute);text-decoration:none}.cp-top nav a:hover{color:var(--ink)}
.cp-top nav a.go{background:var(--m);color:#fff;padding:9px 16px;border-radius:10px}.cp-top nav a.go:hover{background:var(--ink);color:#fff}
.cp{width:min(980px,100% - 40px);margin:auto;padding:52px 0 90px}
.crumb{font-size:14px;color:var(--mute);margin:0 0 18px}.crumb a{color:var(--mute)}
.cp h1{font-size:clamp(34px,5.2vw,56px);letter-spacing:-.035em;line-height:1.02;max-width:18ch}
.cp .lead{font-size:clamp(17px,1.6vw,19px);line-height:1.6;color:#3a3940;max-width:66ch;margin:20px 0 8px}
.cp .chk{font-size:14px;color:var(--mute)}
.cp h2{font-size:clamp(24px,2.6vw,30px);letter-spacing:-.025em;margin:56px 0 16px}
.tw{overflow-x:auto;border:1px solid var(--line);border-radius:18px}
table{border-collapse:collapse;width:100%;min-width:620px;font-size:15.5px;line-height:1.45}
th,td{text-align:left;padding:14px 18px;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child>*{border-bottom:0}
thead th{background:var(--soft);font:800 15px Archivo,sans-serif}
thead th:nth-child(2){color:var(--m)}
tbody th{font-weight:600;width:28%}
td:nth-child(2){background:#fff7fa}
tr.sec th{background:var(--soft);font:800 13px Archivo,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--mute);padding:10px 18px}
.y{color:#1f9d63;font-weight:800;margin-right:4px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:18px}
.two section{border:1px solid var(--line);border-radius:18px;padding:22px 24px}
.two h3{font-size:18px;margin:0 0 10px;letter-spacing:-.015em}
.two ul{margin:0;padding-left:20px}.two li{margin:8px 0;color:#3a3940;line-height:1.55}
.faq details{border-bottom:1px solid var(--line)}.faq summary{cursor:pointer;padding:18px 0;font:700 17.5px/1.4 Archivo,sans-serif;list-style:none}.faq summary::-webkit-details-marker{display:none}
.faq p{margin:0 0 20px;color:#3a3940;line-height:1.6;max-width:70ch}
.cta{margin-top:56px;background:var(--m);color:#fff;border-radius:24px;padding:clamp(28px,4vw,44px);display:flex;flex-wrap:wrap;gap:20px;align-items:center;justify-content:space-between}
.cta h2{margin:0;color:#fff;font-size:clamp(24px,3vw,34px)}.cta p{margin:8px 0 0}
.cta a{background:#fff;color:var(--ink);font-weight:700;padding:14px 22px;border-radius:12px;text-decoration:none}.cta a:hover{background:var(--ink);color:#fff}
.note{margin-top:36px;font-size:13.5px;color:var(--mute);line-height:1.6;max-width:80ch}.note a{color:var(--mute)}
.also{margin-top:14px;font-size:15px}.also a{color:var(--ink);font-weight:600}
@media(max-width:640px){.tw{overflow:visible}table{min-width:0}thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
table,tbody,tr,th,td{display:block}tbody tr:not(.sec){padding:14px 16px;border-bottom:1px solid var(--line)}tbody tr:last-child{border-bottom:0}
tbody th,td{padding:0;border:0;width:auto}tbody tr:not(.sec) th{margin-bottom:8px;font-size:16px}
td{display:grid;grid-template-columns:96px 1fr;gap:10px;padding:6px 10px;border-radius:8px;font-size:15px}td::before{content:attr(data-l);font:700 12.5px/1.6 Archivo,sans-serif;color:var(--mute)}
td:nth-child(2)::before{color:var(--m)}tr.sec th{padding:10px 16px}}
@media(max-width:720px){.two{grid-template-columns:1fr}.cp-top nav a:not(.go){display:none}}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.skip{position:absolute;left:12px;top:-60px;background:var(--ink);color:#fff;padding:10px 14px;border-radius:8px;z-index:9}.skip:focus{top:12px}
a:focus-visible,summary:focus-visible{outline:3px solid var(--c);outline-offset:3px;border-radius:4px}
"""

def esc(s):
    return html.escape(s, quote=True)

def build(slug, d):
    url = f"{HOST}/compare/{slug}"
    other = [s for s in PAGES if s != slug][0]
    rows = []
    for k, a, b in d["prices"]:
        rows.append(f"<tr><th scope=\"row\">{k}</th><td data-l=\"Inkasaurus\"><span>{a}</span></td><td data-l=\"{d['name']}\"><span>{b}</span></td></tr>")
    frows = []
    for k, a, b in d["features"]:
        if a is None:
            frows.append(f'<tr class="sec"><th colspan="3" scope="colgroup">{k}</th></tr>')
        else:
            frows.append(f"<tr><th scope=\"row\">{k}</th><td data-l=\"Inkasaurus\"><span>{a}</span></td><td data-l=\"{d['name']}\"><span>{b}</span></td></tr>")
    faq_html = "".join(f"<details><summary>{esc(q)}</summary><p>{esc(a)}</p></details>" for q, a in d["faq"])
    ld = {
        "@context": "https://schema.org",
        "@graph": [
            {"@type": "WebPage", "@id": url + "#page", "url": url, "name": d["title"], "description": d["desc"],
             "dateModified": CHECKED_ISO, "isPartOf": {"@id": HOST + "/#site"}, "about": {"@id": HOST + "/#app"},
             "breadcrumb": {"@id": url + "#crumbs"}},
            {"@type": "BreadcrumbList", "@id": url + "#crumbs", "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": "Inkasaurus", "item": HOST + "/"},
                {"@type": "ListItem", "position": 2, "name": "Inkasaurus vs " + d["name"], "item": url}]},
            {"@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in d["faq"]]},
        ],
    }
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(d['title'])} | Inkasaurus</title>
<meta name="description" content="{esc(d['desc'])}">
<link rel="canonical" href="{url}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Inkasaurus">
<meta property="og:title" content="{esc(d['title'])}">
<meta property="og:description" content="{esc(d['desc'])}">
<meta property="og:url" content="{url}">
<meta property="og:image" content="{HOST}/img/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="preload" href="/fonts/archivo.woff2" as="font" type="font/woff2" crossorigin><style>@font-face{{font-family:Archivo;font-style:normal;font-weight:100 900;font-stretch:62% 125%;font-display:swap;src:url(/fonts/archivo.woff2) format("woff2")}}</style>
<link rel="stylesheet" href="/app/app.css">
<style>{CSS}</style>
<script type="application/ld+json">{json.dumps(ld, ensure_ascii=False)}</script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="cp-top"><div class="in">{LOGO}<nav aria-label="Main"><a href="/#pricing">Pricing</a><a href="/compare/{other}">vs {PAGES[other]['name']}</a><a href="/login">Sign in</a><a class="go" href="/signup">Start free trial</a></nav></div></header>
<main class="cp" id="main">
<p class="crumb"><a href="/">Inkasaurus</a> / Compare</p>
<h1>Inkasaurus vs {d['name']}</h1>
<p class="lead">{d['lead']}</p>
<p class="chk">{d['name']} prices are from their <a href="{d['source']}" rel="nofollow noopener">public pricing page</a>, checked {CHECKED}.</p>

<h2>Prices</h2>
<div class="tw"><table><thead><tr><th scope="col"><span class="sr">Plan</span></th><th scope="col">Inkasaurus</th><th scope="col">{d['name']}</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div>

<h2>Features</h2>
<div class="tw"><table><thead><tr><th scope="col"><span class="sr">Feature</span></th><th scope="col">Inkasaurus</th><th scope="col">{d['name']}</th></tr></thead><tbody>{''.join(frows)}</tbody></table></div>

<h2>Which one fits your shop</h2>
<div class="two">
<section><h3>Inkasaurus is ahead on</h3><ul>{''.join(f'<li>{x}</li>' for x in d['ahead_us'])}</ul></section>
<section><h3>{d['name']} is ahead on</h3><ul>{''.join(f'<li>{x}</li>' for x in d['ahead_them'])}</ul></section>
</div>

<h2>Questions</h2>
<div class="faq">{faq_html}</div>

<div class="cta"><div><h2>Try Inkasaurus free for 14 days</h2><p>No card needed. Bring your own blanks and your own Stripe.</p></div><a href="/signup">Start free trial</a></div>
<p class="also">Also compare: <a href="/compare/{other}">Inkasaurus vs {PAGES[other]['name']}</a></p>
<p class="note">{d['name']} is a trademark of its owner. Inkasaurus isn't affiliated with or endorsed by {d['name']}. "Not listed on their pricing page" means the feature or figure wasn't shown there on {CHECKED}; it may still be offered, so check with {d['name']}. Prices change, so confirm current prices on their site. See something out of date? Email <a href="mailto:hello@inkasaurus.com">hello@inkasaurus.com</a> and we'll fix it.</p>
</main>
<!-- Cloudflare Web Analytics --><script type='module' src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{{"token": "90dcf2fbf3bf49fea490e692a81a44d7"}}'></script><!-- End Cloudflare Web Analytics -->
</body>
</html>
"""

os.makedirs(os.path.join(ROOT, "compare"), exist_ok=True)
for slug, d in PAGES.items():
    open(os.path.join(ROOT, "compare", slug + ".html"), "w").write(build(slug, d))
    print("wrote compare/" + slug + ".html")
